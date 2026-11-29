-- Bandwidth the files worker never counted: Workers cache hits skipped its
-- createStatsBandwidth (2026-07-07 to the Logpush cutover). The historical
-- repair (scripts/repair-files-bandwidth-history.ts) reconstructs each app's
-- full daily total from the zone's HTTP analytics and stores it here, per app
-- and UTC day.
--
-- DISPLAY ONLY (owner decision): the repaired history shows in dashboards
-- and usage trends (seed_get_app_metrics_caches -> get_app_metrics ->
-- /statistics and the console charts), and never in billing. daily_bandwidth
-- keeps exactly what Analytics Engine / Logpush counted, and every billing or
-- limit reader (calculate_org_metrics_cache_entry -> get_total_metrics,
-- get_plan_usage_percent_detailed, plan and exceeded checks, overage and
-- credits, usage emails, Stripe sync) reads daily_bandwidth only. The repair
-- writes this table only; nothing here is ever copied into daily_bandwidth.
-- Internal: no client access.
CREATE TABLE IF NOT EXISTS public.daily_bandwidth_adjustment (
    app_id character varying(255) NOT NULL,
    -- The org that owned the app when the repair was applied. The display read
    -- filters on it (like daily_storage_hourly), so an app_id deleted and then
    -- recreated by another org never shows the former owner's repair.
    owner_org uuid NOT NULL,
    date date NOT NULL,
    -- Reconstructed full total of the day, in bytes: every billable GET the zone saw on the
    -- read and upload routes (REPAIR_PATH_PREFIXES). Shown as GREATEST(daily_bandwidth, this).
    repaired_bandwidth bigint NOT NULL CHECK (repaired_bandwidth >= 0),
    -- Where the bytes come from, for audits (e.g. 'zone-http-analytics').
    source text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (app_id, owner_org, date)
);

ALTER TABLE public.daily_bandwidth_adjustment OWNER TO postgres;
ALTER TABLE public.daily_bandwidth_adjustment ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.daily_bandwidth_adjustment FROM PUBLIC, anon, authenticated;
CREATE POLICY "Deny all direct access"
ON public.daily_bandwidth_adjustment
AS RESTRICTIVE
FOR ALL
TO PUBLIC
USING (false)
WITH CHECK (false);
GRANT ALL ON TABLE public.daily_bandwidth_adjustment TO service_role;

COMMENT ON TABLE public.daily_bandwidth_adjustment IS
    'Display-only repaired daily file download totals (historical repair). Charts show GREATEST(daily_bandwidth, repaired_bandwidth); billing reads daily_bandwidth only.';

-- The app metrics behind get_app_metrics (charts, /statistics): the only
-- reader of the repair. Same body as 20261117152120 except the bandwidth CTE.
-- Runs once per org metrics cache refresh; the repair lookup is the
-- (app_id, date) primary key of daily_bandwidth_adjustment over the org's
-- apps and the requested range, like the daily_bandwidth lookup next to it.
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
    -- Display only: the historical repair (daily_bandwidth_adjustment) shows
    -- in charts and the statistics API as the larger of the counted day and
    -- its repaired total. Billing (calculate_org_metrics_cache_entry,
    -- get_total_metrics) keeps reading daily_bandwidth alone.
    counted_bandwidth AS (
        SELECT db.app_id, db.date, db.bandwidth
        FROM public.daily_bandwidth db
        WHERE db.app_id IN (SELECT all_apps.app_id FROM all_apps)
          AND db.date BETWEEN p_start_date AND p_end_date
    ),
    repaired_bandwidth AS (
        -- Owner-scoped: only the repair this org's apps were given.
        SELECT dba.app_id, dba.date, dba.repaired_bandwidth
        FROM public.daily_bandwidth_adjustment dba
        WHERE dba.owner_org = p_org_id
          AND dba.app_id IN (SELECT all_apps.app_id FROM all_apps)
          AND dba.date BETWEEN p_start_date AND p_end_date
    ),
    bandwidth AS (
        SELECT
            COALESCE(cb.app_id, rb.app_id) AS app_id,
            COALESCE(cb.date, rb.date) AS date,
            GREATEST(COALESCE(cb.bandwidth, 0), COALESCE(rb.repaired_bandwidth, 0)) AS bandwidth
        FROM counted_bandwidth cb
        FULL JOIN repaired_bandwidth rb ON rb.app_id = cb.app_id AND rb.date = cb.date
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

-- CREATE OR REPLACE keeps the function's existing owner and grants (get_app_metrics calls it).
ALTER FUNCTION public.seed_get_app_metrics_caches(uuid, date, date) OWNER TO postgres;

-- Cached app metrics were built without the repair: rebuild on next read.
DELETE FROM public.app_metrics_cache;

-- Retention: daily_bandwidth_adjustment rows are purged with the
-- daily_bandwidth rows they repair. delete_old_deleted_apps is the only purge
-- of daily_bandwidth (app delete keeps usage rows through deleted_apps for
-- 35 days, docs/billing-usage-retention.md; demo apps go the same way). Same
-- body as 20261117152120 plus the adjustment delete.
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

  -- Display-only repaired totals go with the counted bandwidth they repair.
  DELETE FROM public.daily_bandwidth_adjustment dba
  WHERE dba.app_id = ANY (v_purged_app_ids)
    AND NOT EXISTS (SELECT 1 FROM public.apps a WHERE a.app_id = dba.app_id)
    AND NOT EXISTS (SELECT 1 FROM public.deleted_apps da WHERE da.app_id = dba.app_id);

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
'daily_mau, daily_bandwidth, daily_bandwidth_adjustment and daily_storage_hourly rows of those app_ids '
'when the app_id is not live and not retained by another deleted_apps row. '
'Until then the usage stays billable through calculate_org_metrics_cache_entry.';
