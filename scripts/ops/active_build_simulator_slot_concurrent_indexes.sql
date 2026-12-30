-- Zero-downtime production index rollout for migration
-- 20261230154000_active_build_and_simulator_slot_indexes.sql.
-- That migration skips inline index creation on tables exceeding 50,000 rows
-- or 4 MiB (or when lock acquisition exceeds 500ms) so automated release
-- deploys never take a write-blocking lock.
--
-- Requires a direct/session-mode DATABASE_URL (not a transaction pooler).
-- Run each statement individually (NOT wrapped in a transaction) via psql:
--   PGSSLROOTCERT=system psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 \
--     -f scripts/ops/active_build_simulator_slot_concurrent_indexes.sql
--
-- Only missing or invalid indexes are built, so steady-state runs take zero
-- table locks. Any INVALID index left behind by an earlier interrupted
-- concurrent build is dropped concurrently before retrying.

SET statement_timeout = 0;
SET lock_timeout = '90s';

DO $$
BEGIN
    IF NOT pg_catalog.pg_try_advisory_lock(
        pg_catalog.hashtextextended(
            'capgo:active_build_simulator_slot_concurrent_indexes',
            0
        )
    ) THEN
        RAISE EXCEPTION
            'Another active_build_simulator_slot_concurrent_indexes maintenance session is already running';
    END IF;
END
$$;

SELECT pg_catalog.format('DROP INDEX CONCURRENTLY public.%I;', c.relname)
FROM pg_catalog.pg_index AS i
INNER JOIN pg_catalog.pg_class AS c ON i.indexrelid = c.oid
INNER JOIN pg_catalog.pg_namespace AS n ON c.relnamespace = n.oid
WHERE
    n.nspname = 'public'
    AND NOT i.indisvalid
    AND c.relname IN (
        'idx_build_requests_owner_org_active_slot',
        'idx_simulator_sessions_owner_org_active_slot'
    )
ORDER BY c.relname
\gexec

SELECT items.sql_stmt
FROM (
    VALUES
        (
            1,
            'idx_build_requests_owner_org_active_slot',
            'CREATE INDEX CONCURRENTLY IF NOT EXISTS '
            || 'idx_build_requests_owner_org_active_slot '
            || 'ON public.build_requests USING btree (owner_org, id) '
            || 'WHERE (status NOT IN ('
            || '''pending'', ''succeeded'', ''failed'', ''expired'', '
            || '''released'', ''cancelled'', ''canceled''));'
        ),
        (
            2,
            'idx_simulator_sessions_owner_org_active_slot',
            'CREATE INDEX CONCURRENTLY IF NOT EXISTS '
            || 'idx_simulator_sessions_owner_org_active_slot '
            || 'ON public.simulator_sessions USING btree (owner_org, id) '
            || 'INCLUDE (started_at, created_at, max_duration_minutes) '
            || 'WHERE (status IN ('
            || '''new'', ''queued'', ''starting'', ''in-progress''));'
        )
) AS items (ord, index_name, sql_stmt)
WHERE
    NOT EXISTS (
        SELECT 1
        FROM pg_catalog.pg_index AS i
        INNER JOIN pg_catalog.pg_class AS c ON i.indexrelid = c.oid
        INNER JOIN pg_catalog.pg_namespace AS n ON c.relnamespace = n.oid
        WHERE
            n.nspname = 'public'
            AND c.relname = items.index_name
            AND i.indisvalid
    )
ORDER BY items.ord
\gexec

SELECT pg_catalog.pg_advisory_unlock(
    pg_catalog.hashtextextended(
        'capgo:active_build_simulator_slot_concurrent_indexes',
        0
    )
);
