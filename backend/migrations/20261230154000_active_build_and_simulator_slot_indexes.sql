-- Partial composite indexes on (owner_org, id) for active native build and
-- cloud simulator slot counting in public/build/concurrency.ts.
--
-- Companion zero-downtime concurrent index rollout for large production tables:
--   scripts/ops/active_build_simulator_slot_concurrent_indexes.sql
--
-- On small/local/CI databases (<= 50,000 rows AND < 4 MiB), these indexes build
-- inline under a 500ms lock_timeout (always restored). On larger or locked
-- tables, or if an INVALID index with the target name already exists, the
-- migration emits a NOTICE and skips without taking an AccessExclusiveLock so
-- deploys never stall writes.

DO $$
DECLARE
  v_prev_lock_timeout text;
  v_item record;
  v_indisvalid boolean;
  v_rows bigint;
  v_bytes bigint;
BEGIN
  v_prev_lock_timeout := pg_catalog.current_setting('lock_timeout', true);
  SET LOCAL lock_timeout = '500ms';

  BEGIN
    FOR v_item IN
      SELECT *
      FROM (
        VALUES
          (
            'build_requests',
            'idx_build_requests_owner_org_active_slot',
            'CREATE INDEX IF NOT EXISTS idx_build_requests_owner_org_active_slot '
            || 'ON public.build_requests USING btree (owner_org, id) '
            || 'WHERE (status NOT IN (''pending'', ''succeeded'', ''failed'', ''expired'', ''released'', ''cancelled'', ''canceled''))'
          ),
          (
            'simulator_sessions',
            'idx_simulator_sessions_owner_org_active_slot',
            'CREATE INDEX IF NOT EXISTS idx_simulator_sessions_owner_org_active_slot '
            || 'ON public.simulator_sessions USING btree (owner_org, id) '
            || 'INCLUDE (started_at, created_at, max_duration_minutes) '
            || 'WHERE (status IN (''new'', ''queued'', ''starting'', ''in-progress''))'
          )
      ) AS t (table_name, index_name, create_sql)
    LOOP
      -- Never drop an existing index (valid or invalid) inline: DROP INDEX
      -- acquires AccessExclusiveLock on the table until transaction commit.
      SELECT i.indisvalid
      INTO v_indisvalid
      FROM pg_catalog.pg_class AS idx
      INNER JOIN pg_catalog.pg_namespace AS ns ON idx.relnamespace = ns.oid
      INNER JOIN pg_catalog.pg_index AS i ON idx.oid = i.indexrelid
      WHERE ns.nspname = 'public'
        AND idx.relname = v_item.index_name;

      IF FOUND THEN
        IF NOT v_indisvalid THEN
          RAISE NOTICE
            'Skipping inline build of %.% because an INVALID index already exists. Drop and rebuild concurrently via scripts/ops/active_build_simulator_slot_concurrent_indexes.sql',
            v_item.table_name, v_item.index_name;
        END IF;
        CONTINUE;
      END IF;

      v_rows := NULL;
      v_bytes := NULL;

      BEGIN
        SELECT
          CASE
            WHEN c.reltuples >= 0 THEN c.reltuples::bigint
            ELSE COALESCE(s.n_live_tup, 0)::bigint
          END,
          pg_catalog.pg_relation_size(c.oid)
        INTO v_rows, v_bytes
        FROM pg_catalog.pg_class AS c
        INNER JOIN pg_catalog.pg_namespace AS n ON c.relnamespace = n.oid
        LEFT JOIN pg_catalog.pg_stat_user_tables AS s ON c.oid = s.relid
        WHERE n.nspname = 'public'
          AND c.relname = v_item.table_name;
      EXCEPTION
        WHEN lock_not_available OR deadlock_detected OR insufficient_privilege THEN
          RAISE NOTICE
            'Skipping inline build of %.% because table size check failed (%). Build concurrently via scripts/ops/active_build_simulator_slot_concurrent_indexes.sql',
            v_item.table_name, v_item.index_name, SQLSTATE;
          CONTINUE;
      END;

      IF v_rows IS NULL THEN
        RAISE NOTICE 'Skipping inline build of %.% because table was not found',
          v_item.table_name, v_item.index_name;
        CONTINUE;
      END IF;

      IF v_rows > 50000 OR COALESCE(v_bytes, 0) >= 4194304 THEN
        RAISE NOTICE
          'Skipping inline build of %.% (% est. rows > 50000 or % bytes >= 4194304). Build concurrently via scripts/ops/active_build_simulator_slot_concurrent_indexes.sql',
          v_item.table_name, v_item.index_name, v_rows, v_bytes;
        CONTINUE;
      END IF;

      BEGIN
        EXECUTE v_item.create_sql;
      EXCEPTION
        WHEN lock_not_available OR deadlock_detected OR insufficient_privilege THEN
          RAISE NOTICE
            'Skipping inline build of %.% (%). Build concurrently via scripts/ops/active_build_simulator_slot_concurrent_indexes.sql',
            v_item.table_name, v_item.index_name, SQLSTATE;
          CONTINUE;
      END;
    END LOOP;
  EXCEPTION
    WHEN OTHERS THEN
      PERFORM pg_catalog.set_config('lock_timeout', COALESCE(v_prev_lock_timeout, '0'), true);
      RAISE;
  END;

  PERFORM pg_catalog.set_config('lock_timeout', COALESCE(v_prev_lock_timeout, '0'), true);
END
$$;
