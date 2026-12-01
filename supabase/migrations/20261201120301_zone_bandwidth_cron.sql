-- File download bandwidth from the zone HTTP analytics (docs/files-bandwidth.md).
--
-- Bandwidth is display only (unlimited). On the hosted deployment no request
-- counts it any more (FILES_BANDWIDTH_ZONE_TAGS on the workers): an hourly
-- cron reads each app's daily bytes from the Cloudflare zones' HTTP analytics
-- (triggers/cron_bandwidth_zone.ts) and writes them to daily_bandwidth.
--
-- 1. Queue + producer + cron rows for cron_bandwidth_zone.
-- 2. Drop daily_bandwidth_adjustment (the never-applied historical repair):
--    the zone cron writes the full totals into daily_bandwidth itself, and the
--    backfill below replaces the repair script.

-- ---------------------------------------------------------------------------
-- 1. cron_bandwidth_zone
-- ---------------------------------------------------------------------------
SELECT pgmq.create('cron_bandwidth_zone');

-- One message per UTC day and chunk of at most 40 (owner_org, app_id) pairs
-- (APPS_PER_REQUEST: one GraphQL request per zone, two zones, inside the
-- 15-second queue dispatch timeout).
--
-- No arguments (hourly cron): today (UTC), plus yesterday during hours 0-2 so
-- each day gets a final pass after it ends. A day that still has messages in
-- the queue is skipped, so a backlog never doubles.
-- With arguments: every day in [p_from, p_to), the history backfill, clipped
-- to the 90 days the longest-kept zone (capgo.app) still has and to today:
--   SELECT public.enqueue_zone_bandwidth_jobs('2026-09-02', CURRENT_DATE);
--
-- Candidates of a day: every (app_id, owner_org) pair of apps, deleted_apps and
-- apps.transfer_history (former owners keep their storage prefix)
-- whose app has a daily_mau or daily_bandwidth row on that day or the day
-- before. Pairs are looked up per app through the (app_id, date) primary keys.
--
-- Messages become visible 10 per minute (send_batch delays): 20 GraphQL
-- requests a minute, well inside the Cloudflare GraphQL rate limit (300
-- queries per 5 minutes), also while a backfill runs next to the hourly pass.
CREATE OR REPLACE FUNCTION public.enqueue_zone_bandwidth_jobs(
  p_from date DEFAULT NULL,
  p_to date DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  c_apps_per_message CONSTANT integer := 40;
  c_messages_per_minute CONSTANT integer := 10;
  c_retention_days CONSTANT integer := 90;
  v_now timestamp without time zone := pg_catalog.timezone('UTC', pg_catalog.now());
  v_today date := (pg_catalog.timezone('UTC', pg_catalog.now()))::date;
  v_from date;
  v_to date;
  v_skip_queued boolean := p_from IS NULL AND p_to IS NULL;
  v_slot record;
  v_sent integer := 0;
BEGIN
  IF v_skip_queued THEN
    v_to := v_today + 1;
    v_from := CASE WHEN EXTRACT(HOUR FROM v_now) < 3 THEN v_today - 1 ELSE v_today END;
  ELSIF p_from IS NULL OR p_to IS NULL THEN
    RAISE EXCEPTION 'enqueue_zone_bandwidth_jobs: pass both p_from and p_to, or neither';
  ELSE
    v_from := GREATEST(p_from, v_today - c_retention_days);
    v_to := LEAST(p_to, v_today + 1);
  END IF;

  IF v_from >= v_to THEN
    RETURN 0;
  END IF;

  FOR v_slot IN
    WITH owners AS (
      SELECT apps.app_id, apps.owner_org FROM public.apps
      UNION
      SELECT deleted_apps.app_id, deleted_apps.owner_org FROM public.deleted_apps
      UNION
      -- transfer_app does not move objects: bundles uploaded before a
      -- transfer stay under the former owner's prefix and are still read.
      SELECT transferred.app_id, (transfer.entry->>'transferred_from')::uuid
      FROM (
        SELECT apps.app_id, apps.transfer_history FROM public.apps
        UNION ALL
        -- A deleted app keeps its transfer history in deleted_apps.
        SELECT deleted_apps.app_id, deleted_apps.transfer_history FROM public.deleted_apps
      ) AS transferred
      CROSS JOIN LATERAL pg_catalog.unnest(transferred.transfer_history) AS transfer(entry)
      WHERE transfer.entry->>'transferred_from' ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    ),
    usage_days AS (
      SELECT owners.app_id, owners.owner_org, used.date
      FROM owners
      CROSS JOIN LATERAL (
        SELECT dm.date FROM public.daily_mau dm
        WHERE dm.app_id = owners.app_id AND dm.date >= v_from - 1 AND dm.date < v_to
        UNION
        SELECT db.date FROM public.daily_bandwidth db
        WHERE db.app_id = owners.app_id AND db.date >= v_from - 1 AND db.date < v_to
      ) AS used
    ),
    -- A usage row on day d makes d and d + 1 candidates ([day - 1, day + 1)).
    candidates AS (
      SELECT DISTINCT usage_days.app_id, usage_days.owner_org, candidate.day
      FROM usage_days
      CROSS JOIN LATERAL (VALUES (usage_days.date), (usage_days.date + 1)) AS candidate(day)
      WHERE candidate.day >= v_from AND candidate.day < v_to
        AND (NOT v_skip_queued OR NOT EXISTS (
          SELECT 1 FROM pgmq.q_cron_bandwidth_zone queued_job
          WHERE queued_job.message->'payload'->>'date' = candidate.day::text
        ))
    ),
    numbered AS (
      SELECT candidates.*,
        -- Chunks are cut by app, never inside one: every owner pair of an app
        -- (live and deleted owners of a recreated app_id) lands in the same
        -- job, which sums them before overwriting the app's daily total.
        (pg_catalog.dense_rank() OVER (PARTITION BY candidates.day ORDER BY candidates.app_id) - 1) / c_apps_per_message AS chunk
      FROM candidates
    ),
    messages AS (
      SELECT
        pg_catalog.row_number() OVER (ORDER BY numbered.day DESC, numbered.chunk) AS position,
        pg_catalog.jsonb_build_object(
          'function_name', 'cron_bandwidth_zone',
          'function_type', 'cloudflare',
          'payload', pg_catalog.jsonb_build_object(
            'date', numbered.day::text,
            'apps', pg_catalog.jsonb_agg(
              pg_catalog.jsonb_build_object('app_id', numbered.app_id, 'owner_org', numbered.owner_org)
              ORDER BY numbered.app_id, numbered.owner_org
            )
          )
        ) AS message
      FROM numbered
      GROUP BY numbered.day, numbered.chunk
    )
    SELECT
      ((messages.position - 1) / c_messages_per_minute)::integer AS slot,
      pg_catalog.array_agg(messages.message ORDER BY messages.position) AS messages
    FROM messages
    GROUP BY 1
    ORDER BY 1
  LOOP
    PERFORM pgmq.send_batch('cron_bandwidth_zone', v_slot.messages, v_slot.slot * 60);
    v_sent := v_sent + pg_catalog.cardinality(v_slot.messages);
  END LOOP;

  RETURN v_sent;
END;
$$;

ALTER FUNCTION public.enqueue_zone_bandwidth_jobs(date, date) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.enqueue_zone_bandwidth_jobs(date, date) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.enqueue_zone_bandwidth_jobs(date, date) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_zone_bandwidth_jobs(date, date) TO service_role;

COMMENT ON FUNCTION public.enqueue_zone_bandwidth_jobs(date, date) IS
'Queues cron_bandwidth_zone jobs (one per UTC day and 40 apps). No arguments: today, plus yesterday '
'during hours 0-2 UTC. With [p_from, p_to): history backfill, clipped to the last 90 days. '
'Returns the number of messages sent. docs/files-bandwidth.md.';

INSERT INTO public.cron_tasks (name, description, task_type, target, batch_size, hour_interval, run_at_minute, minute_interval, enabled)
VALUES
  ('zone_bandwidth', 'Queue file download bandwidth reads from the zone HTTP analytics', 'function', 'public.enqueue_zone_bandwidth_jobs()', NULL, 1, 7, NULL, true),
  ('zone_bandwidth_queue', 'Process file download bandwidth reads from the zone HTTP analytics', 'function_queue', '["cron_bandwidth_zone"]', 10, NULL, NULL, 1, true)
ON CONFLICT (name) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Drop daily_bandwidth_adjustment
-- ---------------------------------------------------------------------------
-- Same body as 20261117152120_storage_gb_hours_billing (before
-- 20261129191006_daily_bandwidth_adjustment): bandwidth is daily_bandwidth.
CREATE OR REPLACE FUNCTION public.seed_get_app_metrics_caches(p_org_id uuid, p_start_date date, p_end_date date)
RETURNS public.app_metrics_cache
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
    metrics_json jsonb;
    cache_record public.app_metrics_cache%ROWTYPE;
BEGIN
    WITH DateSeries AS (
        SELECT generate_series(p_start_date, p_end_date, '1 day'::interval)::date AS date
    ),
    all_apps AS MATERIALIZED (
        SELECT apps.app_id, apps.owner_org
        FROM public.apps
        WHERE apps.owner_org = p_org_id
        UNION
        SELECT deleted_apps.app_id, deleted_apps.owner_org
        FROM public.deleted_apps
        WHERE deleted_apps.owner_org = p_org_id
    ),
    mau AS (
        SELECT dm.app_id, dm.date, dm.mau
        FROM public.daily_mau dm
        WHERE dm.app_id IN (SELECT all_apps.app_id FROM all_apps)
          AND dm.date BETWEEN p_start_date AND p_end_date
    ),
    storage AS (
        -- A cycle boundary day has one row per cycle: the day is their sum.
        SELECT dsh.app_id, dsh.date, pg_catalog.round(SUM(dsh.storage_byte_hours))::bigint AS storage
        FROM public.daily_storage_hourly dsh
        WHERE dsh.owner_org = p_org_id
          AND dsh.app_id IN (SELECT all_apps.app_id FROM all_apps)
          AND dsh.date BETWEEN p_start_date AND p_end_date
        GROUP BY dsh.app_id, dsh.date
    ),
    bandwidth AS (
        SELECT db.app_id, db.date, db.bandwidth
        FROM public.daily_bandwidth db
        WHERE db.app_id IN (SELECT all_apps.app_id FROM all_apps)
          AND db.date BETWEEN p_start_date AND p_end_date
    ),
    build_time AS (
        SELECT dbt.app_id, dbt.date, dbt.build_time_unit
        FROM public.daily_build_time dbt
        WHERE dbt.app_id IN (SELECT all_apps.app_id FROM all_apps)
          AND dbt.date BETWEEN p_start_date AND p_end_date
    ),
    versions AS (
        SELECT
            dv.app_id,
            dv.date,
            SUM(dv.get)::bigint AS get,
            SUM(dv.fail)::bigint AS fail,
            SUM(dv.install)::bigint AS install,
            SUM(dv.uninstall)::bigint AS uninstall
        FROM public.daily_version dv
        WHERE dv.app_id IN (SELECT all_apps.app_id FROM all_apps)
          AND dv.date BETWEEN p_start_date AND p_end_date
        GROUP BY dv.app_id, dv.date
    ),
    metrics AS (
        SELECT
            aa.app_id,
            ds.date::date,
            COALESCE(dm.mau, 0) AS mau,
            COALESCE(dst.storage, 0) AS storage,
            COALESCE(db.bandwidth, 0) AS bandwidth,
            COALESCE(dbt.build_time_unit, 0) AS build_time_unit,
            COALESCE(dv.get, 0) AS get,
            COALESCE(dv.fail, 0) AS fail,
            COALESCE(dv.install, 0) AS install,
            COALESCE(dv.uninstall, 0) AS uninstall
        FROM
            all_apps aa
        CROSS JOIN
            DateSeries ds
        LEFT JOIN
            mau dm ON aa.app_id = dm.app_id AND ds.date = dm.date
        LEFT JOIN
            storage dst ON aa.app_id = dst.app_id AND ds.date = dst.date
        LEFT JOIN
            bandwidth db ON aa.app_id = db.app_id AND ds.date = db.date
        LEFT JOIN
            build_time dbt ON aa.app_id = dbt.app_id AND ds.date = dbt.date
        LEFT JOIN
            versions dv ON aa.app_id = dv.app_id AND ds.date = dv.date
    )
    SELECT COALESCE(
        jsonb_agg(row_to_json(metrics) ORDER BY metrics.app_id, metrics.date),
        '[]'::jsonb
    )
    INTO metrics_json
    FROM metrics;

    INSERT INTO public.app_metrics_cache (org_id, start_date, end_date, response, cached_at)
    VALUES (p_org_id, p_start_date, p_end_date, metrics_json, clock_timestamp())
    ON CONFLICT (org_id) DO UPDATE
        SET start_date = EXCLUDED.start_date,
            end_date = EXCLUDED.end_date,
            response = EXCLUDED.response,
            cached_at = EXCLUDED.cached_at
    RETURNING * INTO cache_record;

    RETURN cache_record;
END;
$$;

ALTER FUNCTION public.seed_get_app_metrics_caches(uuid, date, date) OWNER TO postgres;

CREATE OR REPLACE FUNCTION public.delete_old_deleted_apps()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_purged_app_ids character varying[];
BEGIN
  WITH purged AS (
    DELETE FROM public.deleted_apps
    WHERE deleted_at < now() - interval '35 days'
    RETURNING app_id
  )
  SELECT COALESCE(array_agg(DISTINCT purged.app_id), '{}')
  INTO v_purged_app_ids
  FROM purged;

  IF cardinality(v_purged_app_ids) = 0 THEN
    RETURN;
  END IF;

  DELETE FROM public.daily_build_time dbt
  WHERE dbt.app_id = ANY (v_purged_app_ids)
    AND NOT EXISTS (SELECT 1 FROM public.apps a WHERE a.app_id = dbt.app_id)
    AND NOT EXISTS (SELECT 1 FROM public.deleted_apps da WHERE da.app_id = dbt.app_id);

  DELETE FROM public.daily_mau dm
  WHERE dm.app_id = ANY (v_purged_app_ids)
    AND NOT EXISTS (SELECT 1 FROM public.apps a WHERE a.app_id = dm.app_id)
    AND NOT EXISTS (SELECT 1 FROM public.deleted_apps da WHERE da.app_id = dm.app_id);

  DELETE FROM public.daily_bandwidth db
  WHERE db.app_id = ANY (v_purged_app_ids)
    AND NOT EXISTS (SELECT 1 FROM public.apps a WHERE a.app_id = db.app_id)
    AND NOT EXISTS (SELECT 1 FROM public.deleted_apps da WHERE da.app_id = db.app_id);

  DELETE FROM public.daily_storage_hourly dsh
  WHERE dsh.app_id = ANY (v_purged_app_ids)
    AND NOT EXISTS (SELECT 1 FROM public.apps a WHERE a.app_id = dsh.app_id)
    AND NOT EXISTS (SELECT 1 FROM public.deleted_apps da WHERE da.app_id = dsh.app_id);

  DELETE FROM public.daily_storage_hourly_refreshes refresh
  WHERE refresh.app_id = ANY (v_purged_app_ids)
    AND NOT EXISTS (SELECT 1 FROM public.apps a WHERE a.app_id = refresh.app_id)
    AND NOT EXISTS (SELECT 1 FROM public.deleted_apps da WHERE da.app_id = refresh.app_id);
END;
$$;

COMMENT ON FUNCTION public.delete_old_deleted_apps() IS
'Purges deleted_apps rows older than 35 days and the daily_build_time, '
'daily_mau, daily_bandwidth and daily_storage_hourly rows of those app_ids '
'when the app_id is not live and not retained by another deleted_apps row. '
'Until then the usage stays billable through calculate_org_metrics_cache_entry.';

-- The table was deployed empty (the repair was never applied).
DROP TABLE IF EXISTS public.daily_bandwidth_adjustment;
