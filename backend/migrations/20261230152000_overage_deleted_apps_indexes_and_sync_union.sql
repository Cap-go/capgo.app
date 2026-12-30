-- Round 6 10WH PR R6-11: Live PlanetScale Production Telemetry DB Trio
--
-- 1. Plugin sync stale-app selection (public.plugin_state_sync_tick):
--    Split the OR predicate on nullable vs expired app_synced_at into two
--    bounded UNION ALL branches (each ordered by app_synced_at NULLS FIRST
--    LIMIT v_batch, then outer ORDER BY app_synced_at NULLS FIRST LIMIT
--    v_batch) so both branches use plugin_state_sync_apps_app_synced_at_idx
--    cleanly even when table stats lag.
-- 2. Overage billing lookups (public.apply_usage_overage +
--    idx_usage_overage_events_org_metric_cycle_created):
--    Add composite index on (org_id, metric, billing_cycle_start,
--    billing_cycle_end, created_at DESC) and use plain B-tree equality (=)
--    when billing cycle bounds are non-null while preserving the exact
--    IS NOT DISTINCT FROM fallback when either bound is NULL.
-- 3. Deleted-app ownership lookups (idx_deleted_apps_owner_org_app_id):
--    Add composite index on public.deleted_apps (owner_org, app_id) so
--    owner_org lookups (calculate_org_metrics_cache_entry,
--    get_org_storage_billable_bytes, refresh_org_chart_data) use an index
--    scan instead of sequentially scanning deleted_apps.
--
-- For large/busy production tables, build the two indexes concurrently without
-- blocking writes via:
--   scripts/ops/overage_and_deleted_apps_concurrent_indexes.sql

-- =============================================================================
-- 1. Plugin sync stale-app selection: bounded UNION ALL
-- =============================================================================

CREATE OR REPLACE FUNCTION public.plugin_state_sync_tick()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_batch constant integer := 25;
  v_max_pending constant integer := 200;
  v_ids text[];
  v_pending integer;
BEGIN
  BEGIN
    PERFORM public.serving_policy_sync_tick();
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'serving policy sync tick failed: %', SQLERRM;
  END;
  IF NOT public.plugin_state_sync_enabled() THEN
    RETURN;
  END IF;

  -- A crash on the fifth lease must not cause a sixth attempt. Archive
  -- only a bounded batch and preserve the original key for later repair.
  WITH exhausted AS (
    SELECT id FROM public.plugin_state_sync_pending
    WHERE attempts >= 5 AND (lease_token IS NULL OR leased_until <= pg_catalog.clock_timestamp())
    ORDER BY id LIMIT 200 FOR UPDATE SKIP LOCKED
  ), removed AS (
    DELETE FROM public.plugin_state_sync_pending AS p USING exhausted AS e
    WHERE p.id = e.id RETURNING p.app_id, p.kind, p.ref
  )
  INSERT INTO public.plugin_state_sync_failed (app_id, kind, ref, repair_at)
  SELECT DISTINCT app_id, kind, CASE WHEN kind = 'full' THEN '' ELSE ref END, pg_catalog.now() + interval '1 day'
  FROM removed
  ON CONFLICT (app_id, kind, ref) DO NOTHING;

  SELECT pg_catalog.count(*) INTO v_pending
  FROM (SELECT 1 FROM public.plugin_state_sync_pending LIMIT v_max_pending) AS limited;

  IF v_pending < v_max_pending THEN
    SELECT pg_catalog.array_agg(stale.app_id)
    INTO v_ids
    FROM (
      SELECT candidates.app_id
      FROM (
        (
          SELECT s.app_id, s.app_synced_at
          FROM public.plugin_state_sync_apps AS s
          WHERE s.app_synced_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM public.plugin_state_sync_pending AS p WHERE p.app_id = s.app_id)
            AND NOT EXISTS (SELECT 1 FROM public.plugin_state_sync_failed AS f WHERE f.app_id = s.app_id)
          ORDER BY s.app_synced_at NULLS FIRST
          LIMIT v_batch
        )
        UNION ALL
        (
          SELECT s.app_id, s.app_synced_at
          FROM public.plugin_state_sync_apps AS s
          WHERE s.app_synced_at < pg_catalog.now() - interval '1 day'
            AND NOT EXISTS (SELECT 1 FROM public.plugin_state_sync_pending AS p WHERE p.app_id = s.app_id)
            AND NOT EXISTS (SELECT 1 FROM public.plugin_state_sync_failed AS f WHERE f.app_id = s.app_id)
          ORDER BY s.app_synced_at NULLS FIRST
          LIMIT v_batch
        )
      ) AS candidates
      ORDER BY candidates.app_synced_at NULLS FIRST
      LIMIT v_batch
    ) AS stale;
    IF v_ids IS NOT NULL THEN
      PERFORM public.notify_plugin_state_sync('app', v_ids);
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.plugin_state_sync_pending
    WHERE due_at <= pg_catalog.clock_timestamp()
      AND (lease_token IS NULL OR leased_until <= pg_catalog.clock_timestamp())
  ) OR EXISTS (SELECT 1 FROM public.plugin_state_sync_state WHERE id AND backfill_done_at IS NULL)
  OR EXISTS (
    SELECT 1 FROM public.plugin_state_sync_state WHERE id
      AND gc_due_at <= pg_catalog.clock_timestamp()
      AND (gc_lease_token IS NULL OR gc_leased_until <= pg_catalog.clock_timestamp())
  ) THEN
    PERFORM public.wake_plugin_state_sync();
  END IF;
END;
$$;

-- =============================================================================
-- 2. Overage billing lookup: indexable equality for non-null cycle bounds
-- =============================================================================

CREATE OR REPLACE FUNCTION public.apply_usage_overage(
    p_org_id uuid,
    p_metric public.credit_metric_type,
    p_overage_amount numeric,
    p_billing_cycle_start timestamp with time zone,
    p_billing_cycle_end timestamp with time zone,
    p_details jsonb DEFAULT NULL::jsonb,
    p_included_amount numeric DEFAULT 0
)
RETURNS TABLE (
    overage_amount numeric,
    credits_required numeric,
    credits_applied numeric,
    credits_remaining numeric,
    credit_step_id bigint,
    overage_covered numeric,
    overage_unpaid numeric,
    overage_event_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_calc RECORD;
  v_event_id uuid;
  v_remaining numeric := 0;
  v_applied numeric := 0;
  v_per_unit numeric := 0;
  v_available numeric;
  v_use numeric;
  v_balance numeric;
  v_overage_paid numeric := 0;
  v_existing_credits_debited numeric := 0;
  v_required numeric := 0;
  v_credits_to_apply numeric := 0;
  v_latest_event_id uuid;
  v_latest_overage_amount numeric;
  v_needs_new_record boolean := false;
  v_budget numeric;
  v_start numeric;
  v_end numeric;
  v_slice numeric;
  v_slice_cost numeric;
  v_unit_factor numeric;
  v_cycle_start date := p_billing_cycle_start::date;
  v_cycle_end date := p_billing_cycle_end::date;
  step_rec public.capgo_credits_steps%ROWTYPE;
  grant_rec public.usage_credit_grants%ROWTYPE;
BEGIN
  -- Bandwidth is unlimited on every plan: it never creates an overage
  -- event and never debits credits.
  IF p_metric = 'bandwidth'::public.credit_metric_type THEN
    RETURN QUERY SELECT 0::numeric, 0::numeric, 0::numeric, 0::numeric, NULL::bigint, 0::numeric, 0::numeric, NULL::uuid;
    RETURN;
  END IF;

  -- Early exit for invalid input
  IF p_overage_amount IS NULL OR p_overage_amount <= 0 THEN
    RETURN QUERY SELECT 0::numeric, 0::numeric, 0::numeric, 0::numeric, NULL::bigint, 0::numeric, 0::numeric, NULL::uuid;
    RETURN;
  END IF;

  -- Serialize concurrent calls for the same org + metric so the debited total
  -- read below always reflects committed debits from other callers.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('apply_usage_overage:' || p_org_id::text || ':' || p_metric::text, 0)
  );

  -- Price the overage at the tiers of the total volume it sits in:
  -- [p_included_amount, p_included_amount + p_overage_amount).
  SELECT *
  INTO v_calc
  FROM public.calculate_credit_cost(p_metric, p_overage_amount, COALESCE(p_included_amount, 0))
  LIMIT 1;

  -- If no pricing step found, create a single record and exit
  IF v_calc.credit_step_id IS NULL THEN
    -- Check if we already have a record for this cycle with NULL step
    IF v_cycle_start IS NOT NULL AND v_cycle_end IS NOT NULL THEN
      SELECT uoe.id, uoe.overage_amount
      INTO v_latest_event_id, v_latest_overage_amount
      FROM public.usage_overage_events AS uoe
      WHERE uoe.org_id = p_org_id
        AND uoe.metric = p_metric
        AND uoe.credit_step_id IS NULL
        AND uoe.billing_cycle_start = v_cycle_start
        AND uoe.billing_cycle_end = v_cycle_end
      ORDER BY uoe.created_at DESC
      LIMIT 1;
    ELSE
      SELECT uoe.id, uoe.overage_amount
      INTO v_latest_event_id, v_latest_overage_amount
      FROM public.usage_overage_events AS uoe
      WHERE uoe.org_id = p_org_id
        AND uoe.metric = p_metric
        AND uoe.credit_step_id IS NULL
        AND (uoe.billing_cycle_start IS NOT DISTINCT FROM v_cycle_start)
        AND (uoe.billing_cycle_end IS NOT DISTINCT FROM v_cycle_end)
      ORDER BY uoe.created_at DESC
      LIMIT 1;
    END IF;

    -- Only create new record if overage amount changed significantly (more than 1% or first record)
    IF v_latest_event_id IS NULL OR pg_catalog.abs(v_latest_overage_amount - p_overage_amount) / NULLIF(v_latest_overage_amount, 0) > 0.01 THEN
      INSERT INTO public.usage_overage_events (
        org_id,
        metric,
        overage_amount,
        credits_estimated,
        credits_debited,
        credit_step_id,
        billing_cycle_start,
        billing_cycle_end,
        details
      )
      VALUES (
        p_org_id,
        p_metric,
        p_overage_amount,
        0,
        0,
        NULL,
        p_billing_cycle_start,
        p_billing_cycle_end,
        p_details
      )
      RETURNING id INTO v_event_id;
    ELSE
      -- Reuse existing event
      v_event_id := v_latest_event_id;
    END IF;

    RETURN QUERY SELECT p_overage_amount, 0::numeric, 0::numeric, 0::numeric, NULL::bigint, 0::numeric, p_overage_amount, v_event_id;
    RETURN;
  END IF;

  v_per_unit := v_calc.credit_cost_per_unit;
  v_required := v_calc.credits_required;

  -- Use plain equality on billing_cycle_start/end when non-null so Postgres can
  -- perform a full B-tree lookup on idx_usage_overage_events_org_metric_cycle_created.
  -- Preserve exact null-safe IS NOT DISTINCT FROM semantics when either bound is NULL.
  IF v_cycle_start IS NOT NULL AND v_cycle_end IS NOT NULL THEN
    -- Get the most recent event for this cycle
    SELECT uoe.id, uoe.overage_amount
    INTO v_latest_event_id, v_latest_overage_amount
    FROM public.usage_overage_events AS uoe
    WHERE uoe.org_id = p_org_id
      AND uoe.metric = p_metric
      AND uoe.billing_cycle_start = v_cycle_start
      AND uoe.billing_cycle_end = v_cycle_end
    ORDER BY uoe.created_at DESC
    LIMIT 1;

    -- Calculate how many credits we can still try to apply
    -- Use credits_debited for this since it reflects actual consumption
    SELECT COALESCE(pg_catalog.sum(uoe.credits_debited), 0)
    INTO v_existing_credits_debited
    FROM public.usage_overage_events AS uoe
    WHERE uoe.org_id = p_org_id
      AND uoe.metric = p_metric
      AND uoe.billing_cycle_start = v_cycle_start
      AND uoe.billing_cycle_end = v_cycle_end;
  ELSE
    -- Get the most recent event for this cycle
    SELECT uoe.id, uoe.overage_amount
    INTO v_latest_event_id, v_latest_overage_amount
    FROM public.usage_overage_events AS uoe
    WHERE uoe.org_id = p_org_id
      AND uoe.metric = p_metric
      AND (uoe.billing_cycle_start IS NOT DISTINCT FROM v_cycle_start)
      AND (uoe.billing_cycle_end IS NOT DISTINCT FROM v_cycle_end)
    ORDER BY uoe.created_at DESC
    LIMIT 1;

    -- Calculate how many credits we can still try to apply
    -- Use credits_debited for this since it reflects actual consumption
    SELECT COALESCE(pg_catalog.sum(uoe.credits_debited), 0)
    INTO v_existing_credits_debited
    FROM public.usage_overage_events AS uoe
    WHERE uoe.org_id = p_org_id
      AND uoe.metric = p_metric
      AND (uoe.billing_cycle_start IS NOT DISTINCT FROM v_cycle_start)
      AND (uoe.billing_cycle_end IS NOT DISTINCT FROM v_cycle_end);
  END IF;

  v_credits_to_apply := GREATEST(v_required - v_existing_credits_debited, 0);
  v_remaining := v_credits_to_apply;

  -- Determine if we need a new record:
  -- 1. No existing record for this cycle (first overage)
  -- 2. Overage amount changed significantly (more than 1%)
  -- 3. Unpaid credits remain AND a grant row can actually be consumed
  --    (same predicate as the apply loop: unexpired and not fully consumed)
  v_needs_new_record := v_latest_event_id IS NULL
    OR (v_latest_overage_amount IS NOT NULL
        AND pg_catalog.abs(v_latest_overage_amount - p_overage_amount) / NULLIF(v_latest_overage_amount, 0) > 0.01)
    OR (
      v_credits_to_apply > 0
      AND EXISTS (
        SELECT 1
        FROM public.usage_credit_grants
        WHERE org_id = p_org_id
          AND expires_at >= pg_catalog.now()
          AND credits_consumed < credits_total
      )
    );

  -- Only create new record if needed
  IF v_needs_new_record THEN
    INSERT INTO public.usage_overage_events (
      org_id,
      metric,
      overage_amount,
      credits_estimated,
      credits_debited,
      credit_step_id,
      billing_cycle_start,
      billing_cycle_end,
      details
    )
    VALUES (
      p_org_id,
      p_metric,
      p_overage_amount,
      v_required,
      0,
      v_calc.credit_step_id,
      p_billing_cycle_start,
      p_billing_cycle_end,
      p_details
    )
    RETURNING id INTO v_event_id;

    -- Apply credits from available grants if any
    IF v_credits_to_apply > 0 THEN
      FOR grant_rec IN
        SELECT *
        FROM public.usage_credit_grants
        WHERE org_id = p_org_id
          AND expires_at >= pg_catalog.now()
          AND credits_consumed < credits_total
        ORDER BY expires_at ASC, granted_at ASC
        FOR UPDATE
      LOOP
        EXIT WHEN v_remaining <= 0;

        v_available := grant_rec.credits_total - grant_rec.credits_consumed;
        IF v_available <= 0 THEN
          CONTINUE;
        END IF;

        v_use := LEAST(v_available, v_remaining);
        v_remaining := v_remaining - v_use;
        v_applied := v_applied + v_use;

        UPDATE public.usage_credit_grants
        SET credits_consumed = credits_consumed + v_use
        WHERE id = grant_rec.id;

        INSERT INTO public.usage_credit_consumptions (
          grant_id,
          org_id,
          overage_event_id,
          metric,
          credits_used
        )
        VALUES (
          grant_rec.id,
          p_org_id,
          v_event_id,
          p_metric,
          v_use
        );

        SELECT COALESCE(pg_catalog.sum(GREATEST(credits_total - credits_consumed, 0)), 0)
        INTO v_balance
        FROM public.usage_credit_grants
        WHERE org_id = p_org_id
          AND expires_at >= pg_catalog.now();

        INSERT INTO public.usage_credit_transactions (
          org_id,
          grant_id,
          transaction_type,
          amount,
          balance_after,
          occurred_at,
          description,
          source_ref
        )
        VALUES (
          p_org_id,
          grant_rec.id,
          'deduction',
          -v_use,
          v_balance,
          pg_catalog.now(),
          pg_catalog.format('Overage deduction for %s usage', p_metric::text),
          pg_catalog.jsonb_build_object('overage_event_id', v_event_id, 'metric', p_metric::text)
        );
      END LOOP;

      -- Update the event with actual credits applied
      UPDATE public.usage_overage_events
      SET credits_debited = v_applied
      WHERE id = v_event_id;
    END IF;
  ELSE
    -- Reuse latest event ID, no new record needed
    v_event_id := v_latest_event_id;
  END IF;

  -- Calculate how much overage is covered by credits. Walk the same tier
  -- slices as calculate_credit_cost: a blended rate would overstate the
  -- usage partial credits cover, since the cheaper tiers come last.
  v_budget := v_applied + v_existing_credits_debited;
  IF v_per_unit <= 0 OR v_budget >= v_required THEN
    v_overage_paid := p_overage_amount;
  ELSE
    v_start := GREATEST(COALESCE(p_included_amount, 0), 0);
    v_end := v_start + p_overage_amount;
    FOR step_rec IN
      SELECT *
      FROM public.capgo_credits_steps
      WHERE type = p_metric::text
        AND org_id IS NULL
        AND step_max > v_start
        AND step_min < v_end
      ORDER BY step_min ASC
    LOOP
      EXIT WHEN v_budget <= 0;

      v_slice := LEAST(v_end, step_rec.step_max::numeric) - GREATEST(v_start, step_rec.step_min::numeric);
      CONTINUE WHEN v_slice <= 0 OR step_rec.price_per_unit <= 0;

      v_unit_factor := GREATEST(NULLIF(step_rec.unit_factor, 0), 1)::numeric;
      v_slice_cost := pg_catalog.ceil(v_slice / v_unit_factor) * step_rec.price_per_unit::numeric;

      IF v_budget >= v_slice_cost THEN
        v_overage_paid := v_overage_paid + v_slice;
        v_budget := v_budget - v_slice_cost;
      ELSE
        v_overage_paid := v_overage_paid
          + pg_catalog.floor(v_budget / step_rec.price_per_unit::numeric) * v_unit_factor;
        v_budget := 0;
      END IF;
    END LOOP;
    v_overage_paid := LEAST(v_overage_paid, p_overage_amount);
  END IF;

  RETURN QUERY SELECT
    p_overage_amount,
    v_required,
    v_applied,
    GREATEST(v_required - v_existing_credits_debited - v_applied, 0),
    v_calc.credit_step_id,
    v_overage_paid,
    GREATEST(p_overage_amount - v_overage_paid, 0),
    v_event_id;
END;
$$;

-- =============================================================================
-- 3. Guarded inline index creation (small/fresh DBs only; prod uses ops script)
-- =============================================================================

DO $$
DECLARE
  v_prev_lock_timeout text;
  v_item record;
  v_rows bigint;
  v_bytes bigint;
  v_valid boolean;
  v_built boolean;
BEGIN
  v_prev_lock_timeout := pg_catalog.current_setting('lock_timeout', true);
  SET LOCAL lock_timeout = '500ms';

  FOR v_item IN
    SELECT *
    FROM (VALUES
      (
        'usage_overage_events',
        'idx_usage_overage_events_org_metric_cycle_created',
        50000::bigint,
        4194304::bigint,
        'CREATE INDEX IF NOT EXISTS idx_usage_overage_events_org_metric_cycle_created ON public.usage_overage_events USING btree (org_id, metric, billing_cycle_start, billing_cycle_end, created_at DESC)'
      ),
      (
        'deleted_apps',
        'idx_deleted_apps_owner_org_app_id',
        50000::bigint,
        4194304::bigint,
        'CREATE INDEX IF NOT EXISTS idx_deleted_apps_owner_org_app_id ON public.deleted_apps USING btree (owner_org, app_id)'
      )
    ) AS t (table_name, index_name, max_inline_rows, max_inline_bytes, create_sql)
  LOOP
    SELECT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_class AS idx
      JOIN pg_catalog.pg_namespace AS ns ON ns.oid = idx.relnamespace
      JOIN pg_catalog.pg_index AS i ON i.indexrelid = idx.oid
      WHERE ns.nspname = 'public'
        AND idx.relname = v_item.index_name
        AND i.indisvalid
    ) INTO v_valid;

    IF v_valid THEN
      CONTINUE;
    END IF;

    IF EXISTS (
      SELECT 1
      FROM pg_catalog.pg_class AS idx
      JOIN pg_catalog.pg_namespace AS ns ON ns.oid = idx.relnamespace
      JOIN pg_catalog.pg_index AS i ON i.indexrelid = idx.oid
      WHERE ns.nspname = 'public'
        AND idx.relname = v_item.index_name
        AND NOT i.indisvalid
    ) THEN
      RAISE NOTICE 'Skipping inline build of %.% because an invalid index exists; drop and rebuild concurrently via scripts/ops/overage_and_deleted_apps_concurrent_indexes.sql',
        v_item.table_name, v_item.index_name;
      CONTINUE;
    END IF;

    BEGIN
      SELECT
        GREATEST(
          CASE
            WHEN c.reltuples >= 0 THEN c.reltuples::bigint
            ELSE 0::bigint
          END,
          COALESCE(s.n_live_tup, 0)::bigint
        ),
        pg_catalog.pg_relation_size(c.oid)
      INTO v_rows, v_bytes
      FROM pg_catalog.pg_class AS c
      JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
      LEFT JOIN pg_catalog.pg_stat_user_tables AS s ON s.relid = c.oid
      WHERE n.nspname = 'public'
        AND c.relname = v_item.table_name;
    EXCEPTION
      WHEN lock_not_available OR deadlock_detected OR insufficient_privilege THEN
        RAISE NOTICE 'Skipping inline size check and build of %.% (%): build concurrently via scripts/ops/overage_and_deleted_apps_concurrent_indexes.sql',
          v_item.table_name, v_item.index_name, SQLERRM;
        CONTINUE;
    END;

    IF COALESCE(v_rows, 0) > v_item.max_inline_rows
       OR COALESCE(v_bytes, 0) >= v_item.max_inline_bytes THEN
      RAISE NOTICE 'Skipping inline build of %.% (% est. rows > % or % bytes >= %). Build concurrently via scripts/ops/overage_and_deleted_apps_concurrent_indexes.sql',
        v_item.table_name, v_item.index_name, v_rows, v_item.max_inline_rows, v_bytes, v_item.max_inline_bytes;
    ELSE
      v_built := false;
      BEGIN
        EXECUTE v_item.create_sql;
        v_built := true;
      EXCEPTION
        WHEN lock_not_available OR deadlock_detected OR insufficient_privilege THEN
          RAISE NOTICE 'Skipping inline build of %.% (%): build concurrently via scripts/ops/overage_and_deleted_apps_concurrent_indexes.sql',
            v_item.table_name, v_item.index_name, SQLERRM;
      END;

      IF v_built THEN
        BEGIN
          EXECUTE pg_catalog.format('ANALYZE public.%I', v_item.table_name);
        EXCEPTION
          WHEN lock_not_available OR deadlock_detected OR insufficient_privilege THEN
            RAISE NOTICE 'Skipping ANALYZE public.% (%): planner stats will refresh on next autoanalyze',
              v_item.table_name, SQLERRM;
        END;
      END IF;
    END IF;
  END LOOP;

  PERFORM pg_catalog.set_config('lock_timeout', COALESCE(v_prev_lock_timeout, '0'), true);
END;
$$;
