-- 1. Push org_id filters into usage_credit_transactions,
--    usage_credit_consumptions, and usage_credit_grants inside
--    public.usage_credit_ledger so per-org ledger queries use org_id indexes
--    instead of cross-tenant sequential scans.
-- 2. Fix public.cleanup_frequent_job_details() comparing
--    cron.job_run_details.job_pid (OS PID) against cron.job.jobid instead of
--    cron.job_run_details.jobid.
-- 3. Add a guarded inline expression index idx_tmp_users_last_activity on
--    public.tmp_users (GREATEST(updated_at, created_at)) for
--    cleanup_tmp_users(), with companion concurrent rollout script
--    scripts/ops/tmp_users_concurrent_index.sql.

-- =============================================================================
-- 1. public.usage_credit_ledger: add org_id join predicates for pushdown
-- =============================================================================

CREATE OR REPLACE VIEW public.usage_credit_ledger
WITH (security_invoker = 'true', security_barrier = 'true') AS
WITH overage_allocations AS (
    SELECT
        e.id AS overage_event_id,
        e.org_id,
        e.metric,
        e.overage_amount,
        e.credits_estimated,
        e.credits_debited,
        e.billing_cycle_start,
        e.billing_cycle_end,
        e.created_at,
        e.details,
        COALESCE(SUM(c.credits_used), 0::numeric) AS credits_applied,
        JSONB_AGG(
            JSONB_BUILD_OBJECT(
                'grant_id', c.grant_id,
                'credits_used', c.credits_used,
                'grant_source', g.source,
                'grant_expires_at', g.expires_at,
                'grant_notes', g.notes
            )
            ORDER BY g.expires_at, g.granted_at
        ) FILTER (WHERE c.grant_id IS NOT NULL) AS grant_allocations
    FROM public.usage_overage_events AS e
    LEFT JOIN public.usage_credit_consumptions AS c
        ON
            e.id = c.overage_event_id
            AND e.org_id = c.org_id
    LEFT JOIN public.usage_credit_grants AS g
        ON
            c.grant_id = g.id
            AND c.org_id = g.org_id
    GROUP BY
        e.id,
        e.org_id,
        e.metric,
        e.overage_amount,
        e.credits_estimated,
        e.credits_debited,
        e.billing_cycle_start,
        e.billing_cycle_end,
        e.created_at,
        e.details
),

aggregated_deductions AS (
    SELECT
        a.org_id,
        'deduction'::public.credit_transaction_type AS transaction_type,
        a.overage_event_id,
        a.metric,
        a.overage_amount,
        a.billing_cycle_start,
        a.billing_cycle_end,
        a.grant_allocations,
        a.details,
        MIN(t.id) AS id,
        SUM(t.amount) AS amount,
        MIN(t.balance_after) AS balance_after,
        MAX(t.occurred_at) AS occurred_at,
        MIN(t.description) AS description_raw,
        COALESCE(
            NULLIF(a.details ->> 'note', ''),
            NULLIF(a.details ->> 'description', ''),
            MIN(t.description),
            FORMAT('Overage %s', a.metric::text)
        ) AS description,
        JSONB_BUILD_OBJECT(
            'overage_event_id', a.overage_event_id,
            'metric', a.metric::text,
            'overage_amount', a.overage_amount,
            'grant_allocations', a.grant_allocations
        ) AS source_ref
    FROM public.usage_credit_transactions AS t
    INNER JOIN overage_allocations AS a
        ON
            (t.source_ref ->> 'overage_event_id')::uuid = a.overage_event_id
            AND t.org_id = a.org_id
    WHERE
        t.transaction_type = 'deduction'::public.credit_transaction_type
        AND t.source_ref ? 'overage_event_id'
    GROUP BY
        a.overage_event_id,
        a.metric,
        a.overage_amount,
        a.billing_cycle_start,
        a.billing_cycle_end,
        a.grant_allocations,
        a.details,
        a.org_id
),

other_transactions AS (
    SELECT
        t.id,
        t.org_id,
        t.transaction_type,
        t.amount,
        t.balance_after,
        t.occurred_at,
        t.description,
        t.source_ref,
        NULL::uuid AS overage_event_id,
        NULL::public.credit_metric_type AS metric,
        NULL::numeric AS overage_amount,
        NULL::date AS billing_cycle_start,
        NULL::date AS billing_cycle_end,
        NULL::jsonb AS grant_allocations
    FROM public.usage_credit_transactions AS t
    WHERE
        t.transaction_type <> 'deduction'::public.credit_transaction_type
        OR t.source_ref IS NULL
        OR NOT (t.source_ref ? 'overage_event_id')
)

SELECT
    aggregated_deductions.id,
    aggregated_deductions.org_id,
    aggregated_deductions.transaction_type,
    aggregated_deductions.amount,
    aggregated_deductions.balance_after,
    aggregated_deductions.occurred_at,
    aggregated_deductions.description,
    aggregated_deductions.source_ref,
    aggregated_deductions.overage_event_id,
    aggregated_deductions.metric,
    aggregated_deductions.overage_amount,
    aggregated_deductions.billing_cycle_start,
    aggregated_deductions.billing_cycle_end,
    aggregated_deductions.grant_allocations,
    NULL::jsonb AS details
FROM aggregated_deductions
UNION ALL
SELECT
    other_transactions.id,
    other_transactions.org_id,
    other_transactions.transaction_type,
    other_transactions.amount,
    other_transactions.balance_after,
    other_transactions.occurred_at,
    other_transactions.description,
    other_transactions.source_ref,
    other_transactions.overage_event_id,
    other_transactions.metric,
    other_transactions.overage_amount,
    other_transactions.billing_cycle_start,
    other_transactions.billing_cycle_end,
    other_transactions.grant_allocations,
    NULL::jsonb AS details
FROM other_transactions;

ALTER VIEW public.usage_credit_ledger OWNER TO postgres;

-- =============================================================================
-- 2. public.cleanup_frequent_job_details(): match cron.job_run_details.jobid
-- =============================================================================

CREATE OR REPLACE FUNCTION public.cleanup_frequent_job_details()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  DELETE FROM cron.job_run_details
  WHERE jobid IN (
    SELECT j.jobid
    FROM cron.job AS j
    WHERE j.schedule = '5 seconds'
      OR j.schedule = '1 seconds'
      OR j.schedule = '10 seconds'
  )
    AND end_time < pg_catalog.now() - INTERVAL '1 hour';
END;
$$;

ALTER FUNCTION public.cleanup_frequent_job_details() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.cleanup_frequent_job_details() FROM public,
anon,
authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_frequent_job_details() TO service_role;

-- =============================================================================
-- 3. public.tmp_users: guarded inline expression index for cleanup_tmp_users()
-- =============================================================================

DO $$
DECLARE
  v_prev_lock_timeout text;
  v_rows bigint;
  v_bytes bigint;
  v_valid boolean;
  v_drop_skipped boolean := false;
BEGIN
  v_prev_lock_timeout := pg_catalog.current_setting('lock_timeout');
  SET LOCAL lock_timeout = '500ms';

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class AS idx
    INNER JOIN pg_catalog.pg_namespace AS ns ON ns.oid = idx.relnamespace
    INNER JOIN pg_catalog.pg_index AS i ON i.indexrelid = idx.oid
    WHERE ns.nspname = 'public'
      AND idx.relname = 'idx_tmp_users_last_activity'
      AND NOT i.indisvalid
  ) THEN
    BEGIN
      DROP INDEX public.idx_tmp_users_last_activity;
    EXCEPTION
      WHEN lock_not_available OR deadlock_detected OR insufficient_privilege THEN
        RAISE NOTICE 'Skipping inline drop of invalid index tmp_users.idx_tmp_users_last_activity (%); handle via scripts/ops/tmp_users_concurrent_index.sql', SQLERRM;
        v_drop_skipped := true;
    END;
  END IF;

  IF NOT v_drop_skipped THEN
    SELECT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_class AS idx
      INNER JOIN pg_catalog.pg_namespace AS ns ON ns.oid = idx.relnamespace
      INNER JOIN pg_catalog.pg_index AS i ON i.indexrelid = idx.oid
      WHERE ns.nspname = 'public'
        AND idx.relname = 'idx_tmp_users_last_activity'
        AND i.indisvalid
    ) INTO v_valid;

    IF NOT v_valid THEN
      BEGIN
        SELECT
          CASE
            WHEN c.reltuples >= 0 THEN c.reltuples::bigint
            ELSE COALESCE(s.n_live_tup, 0)::bigint
          END,
          pg_catalog.pg_relation_size(c.oid)
        INTO v_rows, v_bytes
        FROM pg_catalog.pg_class AS c
        INNER JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
        LEFT JOIN pg_catalog.pg_stat_user_tables AS s ON s.relid = c.oid
        WHERE n.nspname = 'public'
          AND c.relname = 'tmp_users';

        IF COALESCE(v_rows, 0) > 50000 OR COALESCE(v_bytes, 0) >= 4194304 THEN
          RAISE NOTICE 'Skipping inline build of tmp_users.idx_tmp_users_last_activity (% est. rows > 50000 or % bytes >= 4194304). Build concurrently via scripts/ops/tmp_users_concurrent_index.sql',
            v_rows, v_bytes;
        ELSE
          CREATE INDEX IF NOT EXISTS idx_tmp_users_last_activity
            ON public.tmp_users USING btree (GREATEST(updated_at, created_at));

          BEGIN
            ANALYZE public.tmp_users;
          EXCEPTION
            WHEN lock_not_available OR deadlock_detected OR insufficient_privilege THEN
              RAISE NOTICE 'Skipping ANALYZE public.tmp_users (%)', SQLERRM;
          END;
        END IF;
      EXCEPTION
        WHEN lock_not_available OR deadlock_detected OR insufficient_privilege THEN
          RAISE NOTICE 'Skipping inline build of tmp_users.idx_tmp_users_last_activity (%); build concurrently via scripts/ops/tmp_users_concurrent_index.sql', SQLERRM;
      END;
    END IF;
  END IF;

  PERFORM pg_catalog.set_config('lock_timeout', v_prev_lock_timeout, true);
END
$$;
