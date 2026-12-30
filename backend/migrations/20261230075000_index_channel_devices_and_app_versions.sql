-- Add composite and partial indexes for public.channel_devices and public.app_versions:
-- 1. idx_channel_devices_app_updated_at_cover:
--    Covering (app_id, updated_at DESC) INCLUDE (device_id, channel_id) index for
--    list_channel_device_overrides_for_counts.sql (Index Only Scan without top-N sort).
-- 2. idx_channel_devices_self_set_expiry:
--    Partial index on (updated_at) WHERE (is_self_set = true) for
--    cleanup_old_channel_devices() so the daily 90-day expiry delete avoids scanning
--    active and console-managed rows. Because public.channel_devices.updated_at is
--    NOT NULL, replacing COALESCE(updated_at, created_at) with updated_at preserves exact
--    semantics while letting PostgreSQL use the real updated_at column histogram instead
--    of falling back to the 33% default inequality selectivity on a partial expression index.
-- 3. idx_app_versions_app_created_at_desc:
--    Composite (app_id, created_at DESC) index for get_latest_cli_bundle.sql so latest-bundle
--    lookups seek directly instead of scanning idx_app_versions_created_at_app_id backwards
--    across other apps.
--
-- On large/busy production tables, skip inline locking builds and build concurrently via
-- scripts/ops/top_queries_concurrent_indexes.sql (automated in apply_concurrent_indexes).

CREATE OR REPLACE FUNCTION public.cleanup_old_channel_devices()
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
    deleted_count bigint;
    purged_count bigint;
    updated_count bigint;
BEGIN
    -- Disable the counter triggers during the bulk delete; the counts are
    -- recomputed below instead of applying queued deltas.
    ALTER TABLE public.channel_devices DISABLE TRIGGER channel_device_count_enqueue;
    ALTER TABLE public.channel_devices DISABLE TRIGGER channel_device_count_enqueue_delete;

    -- Use nested block with exception handler to ensure triggers are re-enabled on any failure
    BEGIN
        -- Only device self-assigned overrides expire, 90 days after the device last
        -- (re)wrote them. Console/API overrides are kept until explicitly removed.
        -- updated_at is NOT NULL, so comparing updated_at directly matches
        -- idx_channel_devices_self_set_expiry with accurate column histogram stats.
        DELETE FROM public.channel_devices
        WHERE is_self_set
          AND updated_at < NOW() - INTERVAL '90 days';

        GET DIAGNOSTICS deleted_count = ROW_COUNT;

        -- Re-enable triggers before any further operations
        ALTER TABLE public.channel_devices ENABLE TRIGGER channel_device_count_enqueue;
        ALTER TABLE public.channel_devices ENABLE TRIGGER channel_device_count_enqueue_delete;

        IF deleted_count > 0 THEN
            RAISE NOTICE 'cleanup_old_channel_devices: Deleted % stale self-set channel device entries', deleted_count;

            -- Purge any pending messages in the channel_device_counts queue before recomputing
            -- This prevents stale deltas from being applied after the full recount
            SELECT pgmq.purge_queue('channel_device_counts') INTO purged_count;
            IF purged_count > 0 THEN
                RAISE NOTICE 'cleanup_old_channel_devices: Purged % pending queue messages', purged_count;
            END IF;

            -- One grouped scan of channel_devices; rewrite only apps whose
            -- stored counter is wrong instead of every apps row.
            UPDATE public.apps AS a
            SET channel_device_count = c.device_count
            FROM (
                SELECT apps.app_id, COALESCE(cd.device_count, 0) AS device_count
                FROM public.apps
                LEFT JOIN (
                    SELECT channel_devices.app_id, count(*) AS device_count
                    FROM public.channel_devices
                    GROUP BY channel_devices.app_id
                ) AS cd ON cd.app_id = apps.app_id
            ) AS c
            WHERE a.app_id = c.app_id
              AND a.channel_device_count IS DISTINCT FROM c.device_count;

            GET DIAGNOSTICS updated_count = ROW_COUNT;
            RAISE NOTICE 'cleanup_old_channel_devices: Recalculated channel_device_count, % apps changed', updated_count;
        END IF;
    EXCEPTION WHEN OTHERS THEN
        -- Ensure triggers are re-enabled even on failure
        ALTER TABLE public.channel_devices ENABLE TRIGGER channel_device_count_enqueue;
        ALTER TABLE public.channel_devices ENABLE TRIGGER channel_device_count_enqueue_delete;
        RAISE;
    END;
END;
$function$;

DO $$
DECLARE
  v_item record;
  v_rows bigint;
  v_bytes bigint;
  v_valid boolean;
BEGIN
  SET LOCAL lock_timeout = '5s';

  FOR v_item IN
    SELECT *
    FROM (VALUES
      (
        'channel_devices',
        'idx_channel_devices_app_updated_at_cover',
        250000::bigint,
        33554432::bigint,
        'CREATE INDEX IF NOT EXISTS idx_channel_devices_app_updated_at_cover ON public.channel_devices USING btree (app_id, updated_at DESC) INCLUDE (device_id, channel_id)'
      ),
      (
        'channel_devices',
        'idx_channel_devices_self_set_expiry',
        250000::bigint,
        33554432::bigint,
        'CREATE INDEX IF NOT EXISTS idx_channel_devices_self_set_expiry ON public.channel_devices USING btree (updated_at) WHERE (is_self_set = true)'
      ),
      (
        'app_versions',
        'idx_app_versions_app_created_at_desc',
        100000::bigint,
        16777216::bigint,
        'CREATE INDEX IF NOT EXISTS idx_app_versions_app_created_at_desc ON public.app_versions USING btree (app_id, created_at DESC)'
      )
    ) AS t(table_name, index_name, max_inline_rows, max_inline_bytes, create_sql)
  LOOP
    -- Remove any INVALID leftover from a failed concurrent build before checking.
    IF EXISTS (
      SELECT 1
      FROM pg_catalog.pg_class AS idx
      JOIN pg_catalog.pg_namespace AS ns ON ns.oid = idx.relnamespace
      JOIN pg_catalog.pg_index AS i ON i.indexrelid = idx.oid
      WHERE ns.nspname = 'public'
        AND idx.relname = v_item.index_name
        AND NOT i.indisvalid
    ) THEN
      BEGIN
        EXECUTE pg_catalog.format('DROP INDEX public.%I', v_item.index_name);
      EXCEPTION WHEN lock_not_available THEN
        RAISE NOTICE 'Skipping inline drop of invalid index %.% because lock acquisition timed out; handle via scripts/ops/top_queries_concurrent_indexes.sql',
          v_item.table_name, v_item.index_name;
        CONTINUE;
      END;
    END IF;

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

    SELECT
      CASE
        WHEN c.reltuples >= 0 THEN c.reltuples::bigint
        ELSE COALESCE(s.n_live_tup, 0)::bigint
      END,
      pg_catalog.pg_relation_size(c.oid)
    INTO v_rows, v_bytes
    FROM pg_catalog.pg_class AS c
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    LEFT JOIN pg_catalog.pg_stat_user_tables AS s ON s.relid = c.oid
    WHERE n.nspname = 'public'
      AND c.relname = v_item.table_name;

    IF COALESCE(v_rows, 0) > v_item.max_inline_rows
       OR COALESCE(v_bytes, 0) > v_item.max_inline_bytes THEN
      RAISE NOTICE 'Skipping inline build of %.% (% est. rows > % or % bytes > %). Build concurrently via scripts/ops/top_queries_concurrent_indexes.sql',
        v_item.table_name, v_item.index_name, v_rows, v_item.max_inline_rows, v_bytes, v_item.max_inline_bytes;
    ELSE
      BEGIN
        EXECUTE v_item.create_sql;
      EXCEPTION WHEN lock_not_available THEN
        RAISE NOTICE 'Skipping inline build of %.% because lock acquisition timed out; build concurrently via scripts/ops/top_queries_concurrent_indexes.sql',
          v_item.table_name, v_item.index_name;
      END;
    END IF;
  END LOOP;
END
$$;
