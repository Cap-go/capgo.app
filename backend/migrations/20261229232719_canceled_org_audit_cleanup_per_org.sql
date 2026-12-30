-- cleanup_audit_logs_for_long_canceled_orgs() recomputed the canceled-org list
-- (every canceled org's activity) and walked the rows it had already deleted for
-- each batch of 1,000 rows, so the nightly task used its whole 60 s budget while
-- holding the cron scheduler lock. List the orgs once, resume each batch after
-- the previous one, and re-check only the orgs of the batch before deleting.
--
-- The budget no longer limits how much one night deletes, so the default
-- max_batches does: 50,000 rows a night. That is above the audit rows all orgs
-- write in a day, and a larger backlog clears over several nights instead of
-- in one burst of WAL.
CREATE OR REPLACE FUNCTION public.cleanup_audit_logs_for_long_canceled_orgs(max_batches integer DEFAULT 50, batch_size integer DEFAULT 1000, max_runtime_ms integer DEFAULT 60000) RETURNS bigint
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  batch_no integer := 0;
  deleted_batch integer;
  deleted_total bigint := 0;
  v_max_batches integer := GREATEST(1, COALESCE(max_batches, 50));
  v_batch_size integer := GREATEST(1, COALESCE(batch_size, 1000));
  v_max_runtime_ms integer := GREATEST(1000, COALESCE(max_runtime_ms, 60000));
  started_at timestamptz := pg_catalog.clock_timestamp();
  remaining_ms bigint;
  -- Orgs left to purge, and the last audit row handled for the first of them.
  v_org_ids uuid[];
  v_after_at timestamptz := '-infinity'::timestamptz;
  v_after_id bigint := 0;
  v_last_org bigint;
  v_last_org_kept boolean;
BEGIN
  LOOP
    batch_no := batch_no + 1;
    EXIT WHEN batch_no > v_max_batches;

    remaining_ms := v_max_runtime_ms
      - (EXTRACT(EPOCH FROM (pg_catalog.clock_timestamp() - started_at)) * 1000)::bigint;
    EXIT WHEN remaining_ms <= 0;

    -- Bound each batch to the remaining runtime budget so one slow delete
    -- cannot overrun the cron tick / hold the scheduler lock.
    PERFORM pg_catalog.set_config('statement_timeout', remaining_ms::text || 'ms', true);
    PERFORM pg_catalog.set_config('lock_timeout', '5s', true);

    BEGIN
      -- Listing the orgs reads every canceled org's activity: do it once.
      IF v_org_ids IS NULL THEN
        SELECT COALESCE(pg_catalog.array_agg(org.id ORDER BY org.id), '{}'::uuid[])
        INTO v_org_ids
        FROM public.long_canceled_org_ids() AS org(id);
      END IF;

      -- Rows deleted by earlier batches stay in the index until commit, so each
      -- batch starts after the last row handled instead of walking over them.
      WITH picked AS MATERIALIZED (
        SELECT org.id AS org_id, org.ord, oldest.ctid AS row_ctid, oldest.created_at, oldest.id
        FROM pg_catalog.unnest(v_org_ids) WITH ORDINALITY AS org(id, ord)
        CROSS JOIN LATERAL (
          SELECT audit.ctid, audit.created_at, audit.id
          FROM public.audit_logs AS audit
          WHERE audit.org_id = org.id
            AND (audit.created_at, audit.id) > (
              CASE WHEN org.ord = 1 THEN v_after_at ELSE '-infinity'::timestamptz END,
              CASE WHEN org.ord = 1 THEN v_after_id ELSE 0 END
            )
          ORDER BY audit.created_at, audit.id
          LIMIT v_batch_size
        ) AS oldest
        ORDER BY org.ord, oldest.created_at, oldest.id
        LIMIT v_batch_size
      ),
      -- The list can be stale by now: an org that resubscribed, bought credits
      -- or became active since then keeps its logs.
      still_canceled AS MATERIALIZED (
        SELECT batch_org.org_id
        FROM (SELECT DISTINCT picked.org_id FROM picked) AS batch_org
        WHERE public.canceled_org_may_receive_retention_deletion(batch_org.org_id, 90)
      ),
      deleted AS (
        DELETE FROM public.audit_logs AS al
        WHERE al.ctid IN (
          SELECT picked.row_ctid
          FROM picked
          INNER JOIN still_canceled ON still_canceled.org_id = picked.org_id
        )
        RETURNING 1
      ),
      last_picked AS (
        SELECT picked.*
        FROM picked
        ORDER BY picked.ord DESC, picked.created_at DESC, picked.id DESC
        LIMIT 1
      )
      SELECT
        (SELECT count(*) FROM deleted),
        last_picked.ord,
        last_picked.created_at,
        last_picked.id,
        last_picked.org_id NOT IN (SELECT still_canceled.org_id FROM still_canceled)
      INTO deleted_batch, v_last_org, v_after_at, v_after_id, v_last_org_kept
      FROM last_picked;
    EXCEPTION
      WHEN query_canceled OR lock_not_available THEN
        EXIT;
    END;

    EXIT WHEN v_last_org IS NULL;
    deleted_total := deleted_total + deleted_batch;

    IF v_last_org_kept THEN
      v_last_org := v_last_org + 1;
      v_after_at := '-infinity'::timestamptz;
      v_after_id := 0;
    END IF;
    v_org_ids := v_org_ids[v_last_org:];
  END LOOP;

  PERFORM pg_catalog.set_config('statement_timeout', '0', true);
  PERFORM pg_catalog.set_config('lock_timeout', '0', true);

  IF deleted_total > 0 THEN
    RAISE NOTICE
      'cleanup_audit_logs_for_long_canceled_orgs: deleted=% batches=%/% batch_size=% runtime_ms=% budget_ms=%',
      deleted_total,
      LEAST(batch_no, v_max_batches),
      v_max_batches,
      v_batch_size,
      (EXTRACT(EPOCH FROM (pg_catalog.clock_timestamp() - started_at)) * 1000)::bigint,
      v_max_runtime_ms;
  END IF;

  RETURN deleted_total;
END;
$$;
