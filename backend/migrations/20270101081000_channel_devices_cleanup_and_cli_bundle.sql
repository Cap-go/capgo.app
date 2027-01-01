-- Top-query cleanups for public.channel_devices and public.app_versions without new
-- write-path indexes.
--
-- 1. cleanup_old_channel_devices(): compare updated_at directly instead of
--    COALESCE(updated_at, created_at). public.channel_devices.updated_at is NOT NULL, so
--    semantics are unchanged and the planner uses the real updated_at column statistics.
--
-- No index on public.channel_devices includes updated_at on purpose: the plugin's
-- same-channel self-set refresh (upsert_channel_device.sql, plus the moddatetime trigger)
-- only bumps updated_at, which stays a HOT update as long as no index references that
-- column. The daily 90-day cleanup and list_channel_device_overrides_for_counts.sql
-- (app_id filter via channel_devices_app_id_device_id_key + bounded top-N sort) do not
-- justify turning every device refresh into a non-HOT write touching all indexes.
--
-- 2. get_latest_cli_bundle.sql is optimized via a two-branch UNION ALL query against the
--    existing idx_app_versions_app_deleted_created_at (app_id, deleted, created_at DESC)
--    index, avoiding any extra index on public.app_versions.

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
        -- updated_at is NOT NULL, so comparing it directly keeps the same semantics
        -- while letting the planner use the real updated_at column statistics.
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
