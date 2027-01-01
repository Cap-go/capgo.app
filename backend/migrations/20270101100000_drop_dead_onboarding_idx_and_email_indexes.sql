-- Drop the unused public.app_onboarding_refresh_schedule_idx index (0 scans,
-- 1.3M updates, 0% HOT updates in prod) so queued_refresh_at / refreshed_at
-- updates use HOT updates via app_onboarding_pkey alone, and add
-- case-insensitive email expression indexes on public.orgs and public.users.
--
-- Companion zero-downtime rollout for large/busy production tables:
--   scripts/ops/top_queries_concurrent_indexes.sql
--
-- Table lock order: orgs -> users -> app_onboarding.
-- Inline DDL uses a bounded 500ms lock_timeout (restored cleanly before exit)
-- and catches lock_not_available / deadlock_detected so release deploys never
-- stall behind live traffic.

DO $$
DECLARE
    v_prev_lock_timeout text := pg_catalog.current_setting('lock_timeout');
    v_rows bigint;
    v_bytes bigint;
    v_valid boolean;
    v_item record;
BEGIN
    SET LOCAL lock_timeout = '500ms';

    BEGIN
        -- 1-2. Expression email indexes on public.orgs and public.users.
        -- Guarded at 5,000 rows / 4 MiB so local/CI/small DBs build inline while
        -- production (~22k rows) skips inline build and rolls out CONCURRENTLY.
        FOR v_item IN
            SELECT
                t.table_name,
                t.index_name,
                t.max_inline_rows,
                t.max_inline_bytes,
                t.create_sql
            FROM (
                VALUES
                    (
                        1,
                        'orgs',
                        'idx_orgs_lower_management_email',
                        5000::bigint,
                        4194304::bigint,
                        'CREATE INDEX IF NOT EXISTS idx_orgs_lower_management_email ON public.orgs USING btree (pg_catalog.lower(management_email))'
                    ),
                    (
                        2,
                        'users',
                        'idx_users_lower_email',
                        5000::bigint,
                        4194304::bigint,
                        'CREATE INDEX IF NOT EXISTS idx_users_lower_email ON public.users USING btree (pg_catalog.lower(email::text))'
                    )
            ) AS t (ord, table_name, index_name, max_inline_rows, max_inline_bytes, create_sql)
            ORDER BY t.ord
        LOOP
            -- Remove any INVALID leftover from an interrupted concurrent build.
            IF EXISTS (
                SELECT 1
                FROM pg_catalog.pg_class AS idx
                INNER JOIN pg_catalog.pg_namespace AS ns ON idx.relnamespace = ns.oid
                INNER JOIN pg_catalog.pg_index AS i ON idx.oid = i.indexrelid
                WHERE
                    ns.nspname = 'public'
                    AND idx.relname = v_item.index_name
                    AND NOT i.indisvalid
            ) THEN
                BEGIN
                    EXECUTE pg_catalog.format('DROP INDEX IF EXISTS public.%I', v_item.index_name);
                EXCEPTION
                    WHEN lock_not_available OR deadlock_detected THEN
                        RAISE NOTICE 'Skipping inline drop of invalid index %.% due to lock contention; handle via scripts/ops/top_queries_concurrent_indexes.sql',
                            v_item.table_name, v_item.index_name;
                        CONTINUE;
                END;
            END IF;

            SELECT EXISTS (
                SELECT 1
                FROM pg_catalog.pg_class AS idx
                INNER JOIN pg_catalog.pg_namespace AS ns ON idx.relnamespace = ns.oid
                INNER JOIN pg_catalog.pg_index AS i ON idx.oid = i.indexrelid
                WHERE
                    ns.nspname = 'public'
                    AND idx.relname = v_item.index_name
                    AND i.indisvalid
            ) INTO v_valid;

            IF v_valid THEN
                CONTINUE;
            END IF;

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
            WHERE
                n.nspname = 'public'
                AND c.relname = v_item.table_name;

            IF
                COALESCE(v_rows, 0) > v_item.max_inline_rows
                OR COALESCE(v_bytes, 0) > v_item.max_inline_bytes
            THEN
                RAISE NOTICE 'Skipping inline build of %.% (% est. rows > % or % bytes > %). Build concurrently via scripts/ops/top_queries_concurrent_indexes.sql',
                    v_item.table_name, v_item.index_name, v_rows, v_item.max_inline_rows, v_bytes, v_item.max_inline_bytes;
            ELSE
                BEGIN
                    EXECUTE v_item.create_sql;
                EXCEPTION
                    WHEN lock_not_available OR deadlock_detected THEN
                        RAISE NOTICE 'Skipping inline build of %.% due to lock contention; build concurrently via scripts/ops/top_queries_concurrent_indexes.sql',
                            v_item.table_name, v_item.index_name;
                        CONTINUE;
                END;

                BEGIN
                    EXECUTE pg_catalog.format('ANALYZE public.%I', v_item.table_name);
                EXCEPTION
                    WHEN lock_not_available OR deadlock_detected THEN
                        RAISE NOTICE 'Skipping ANALYZE public.% due to lock contention',
                            v_item.table_name;
                END;
            END IF;
        END LOOP;

        -- 3. Drop dead public.app_onboarding_refresh_schedule_idx (0 scans in prod,
        --    blocks HOT updates on queued_refresh_at / refreshed_at).
        IF EXISTS (
            SELECT 1
            FROM pg_catalog.pg_class AS idx
            INNER JOIN pg_catalog.pg_namespace AS ns ON idx.relnamespace = ns.oid
            WHERE
                ns.nspname = 'public'
                AND idx.relkind = 'i'
                AND idx.relname = 'app_onboarding_refresh_schedule_idx'
        ) THEN
            BEGIN
                DROP INDEX IF EXISTS public.app_onboarding_refresh_schedule_idx;
            EXCEPTION
                WHEN lock_not_available OR deadlock_detected THEN
                    RAISE NOTICE 'Skipping inline drop of app_onboarding.app_onboarding_refresh_schedule_idx due to lock contention; drop concurrently via scripts/ops/top_queries_concurrent_indexes.sql';
            END;
        END IF;
    EXCEPTION
        WHEN OTHERS THEN
            PERFORM pg_catalog.set_config('lock_timeout', v_prev_lock_timeout, true);
            RAISE;
    END;

    PERFORM pg_catalog.set_config('lock_timeout', v_prev_lock_timeout, true);
END
$$;
