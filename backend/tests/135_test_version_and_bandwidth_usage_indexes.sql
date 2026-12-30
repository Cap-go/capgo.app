BEGIN;

SELECT plan(14);

-- 1. All four indexes exist on the expected columns and are valid.
SELECT has_index(
  'public',
  'version_usage',
  'idx_version_usage_app_version_time',
  ARRAY['app_id', 'version_name', '"timestamp"'],
  'version_usage has composite (app_id, version_name, timestamp) index'
);

SELECT has_index(
  'public',
  'version_usage',
  'idx_version_usage_app_time_version',
  ARRAY['app_id', '"timestamp"', 'version_name'],
  'version_usage has composite (app_id, timestamp, version_name) index'
);

SELECT has_index(
  'public',
  'version_usage',
  'idx_version_usage_timestamp',
  ARRAY['"timestamp"'],
  'version_usage has (timestamp) index'
);

SELECT has_index(
  'public',
  'bandwidth_usage',
  'idx_bandwidth_usage_app_time',
  ARRAY['app_id', '"timestamp"'],
  'bandwidth_usage has composite (app_id, timestamp) index'
);

SELECT is(
  (SELECT count(*)::integer
   FROM pg_catalog.pg_index AS i
   JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
   JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public'
     AND i.indisvalid
     AND c.relname IN (
       'idx_version_usage_app_version_time',
       'idx_version_usage_app_time_version',
       'idx_version_usage_timestamp',
       'idx_bandwidth_usage_app_time'
     )),
  4,
  'all four version_usage and bandwidth_usage indexes are valid'
);

-- 2. Seed enough rows across multiple apps, versions, and 90 days so the
--    cost-based planner naturally picks the new indexes without disabling Seq Scan.
SET LOCAL TimeZone = 'UTC';

INSERT INTO public.version_usage ("timestamp", app_id, version_id, action, version_name, channel_name, channel_id)
SELECT
  CASE
    WHEN g <= 60 THEN (date_trunc('minute', now() AT TIME ZONE 'UTC') - INTERVAL '9 minutes 30 seconds') + ((g % 40) * INTERVAL '1 second')
    ELSE (now() AT TIME ZONE 'UTC') - ((g::numeric / 5000.0) * INTERVAL '90 days')
  END,
  'com.pgtap.idx.app' || lpad(((g % 50) + 1)::text, 2, '0'),
  NULL,
  (ARRAY['get', 'install', 'fail', 'uninstall'])[1 + (g % 4)]::public.version_action,
  (ARRAY['1.0.0', '1.0.1', '1.0.2', '2.0.0', '2.1.0'])[1 + ((g / 50) % 5)],
  CASE WHEN g % 3 = 0 THEN NULL ELSE 'production' END,
  CASE WHEN g % 3 = 0 THEN NULL ELSE 100 + (g % 5) END
FROM generate_series(1, 5000) AS g;

INSERT INTO public.bandwidth_usage (device_id, app_id, file_size, "timestamp")
SELECT
  'dev-' || (g % 2000),
  'com.pgtap.idx.app' || lpad(((g % 50) + 1)::text, 2, '0'),
  1024 * (1 + (g % 5000)),
  (now() AT TIME ZONE 'UTC') - ((g::numeric / 5000.0) * INTERVAL '90 days')
FROM generate_series(1, 5000) AS g;

ANALYZE public.version_usage;
ANALYZE public.bandwidth_usage;

CREATE TEMP TABLE usage_plan_lines (query_tag text NOT NULL, line text NOT NULL) ON COMMIT DROP;

DO $$
DECLARE
  r record;
BEGIN
  -- Query 1: get_release_live_series.sql
  FOR r IN EXPLAIN
    SELECT
      extract(epoch FROM date_bin(make_interval(mins => 15), vu.timestamp, TIMESTAMP '1970-01-01'))::bigint AS bucket,
      count(*) FILTER (WHERE vu.action = 'get') AS get,
      count(*) FILTER (WHERE vu.action = 'install') AS install,
      count(*) FILTER (WHERE vu.action = 'fail') AS fail
    FROM public.version_usage vu
    WHERE vu.app_id = 'com.pgtap.idx.app07'
      AND vu.version_name = '1.0.0'
      AND vu.timestamp >= ((now() - INTERVAL '24 hours') AT TIME ZONE 'UTC')
      AND vu.timestamp < (now() AT TIME ZONE 'UTC')
      AND (
        vu.channel_id = 101
        OR (vu.channel_id IS NULL AND vu.channel_name = 'production')
        OR (vu.action = 'get' AND vu.channel_id IS NULL AND vu.channel_name IS NULL)
      )
    GROUP BY bucket
    ORDER BY bucket
  LOOP
    INSERT INTO usage_plan_lines VALUES ('live_series', r."QUERY PLAN");
  END LOOP;

  -- Query 2: read_version_usage (p_channel_id = NULL, p_channel_name = NULL)
  FOR r IN EXPLAIN
    SELECT
      vu.app_id,
      COALESCE(vu.version_name, av.name)::character varying AS version_name,
      DATE_TRUNC('day', vu.timestamp) AS date,
      SUM(CASE WHEN vu.action = 'get' THEN 1 ELSE 0 END) AS "get",
      SUM(CASE WHEN vu.action = 'fail' THEN 1 ELSE 0 END) AS fail,
      SUM(CASE WHEN vu.action = 'install' THEN 1 ELSE 0 END) AS install,
      SUM(CASE WHEN vu.action = 'uninstall' THEN 1 ELSE 0 END) AS uninstall
    FROM public.version_usage AS vu
    LEFT JOIN public.app_versions AS av ON vu.version_id = av.id AND vu.version_name IS NULL
    WHERE vu.app_id = 'com.pgtap.idx.app07'
      AND vu.timestamp >= ((now() - INTERVAL '2 days') AT TIME ZONE 'UTC')
      AND vu.timestamp < (now() AT TIME ZONE 'UTC')
    GROUP BY date, vu.app_id, COALESCE(vu.version_name, av.name)
    ORDER BY date
  LOOP
    INSERT INTO usage_plan_lines VALUES ('read_version_usage', r."QUERY PLAN");
  END LOOP;

  -- Query 3: get_update_stats (1-min window)
  FOR r IN EXPLAIN
    SELECT
      version_usage.app_id,
      COALESCE(SUM(CASE WHEN action = 'fail' THEN 1 ELSE 0 END), 0) AS failed,
      COALESCE(SUM(CASE WHEN action = 'install' THEN 1 ELSE 0 END), 0) AS install,
      COALESCE(SUM(CASE WHEN action = 'get' THEN 1 ELSE 0 END), 0) AS get
    FROM public.version_usage
    WHERE timestamp >= (date_trunc('minute', now()) - INTERVAL '10 minutes')
      AND timestamp < (date_trunc('minute', now()) - INTERVAL '9 minutes')
    GROUP BY version_usage.app_id
  LOOP
    INSERT INTO usage_plan_lines VALUES ('get_update_stats', r."QUERY PLAN");
  END LOOP;

  -- Query 4: read_bandwidth_usage
  FOR r IN EXPLAIN
    SELECT
      DATE_TRUNC('day', timestamp) AS date,
      SUM(file_size) AS bandwidth,
      bandwidth_usage.app_id
    FROM public.bandwidth_usage
    WHERE timestamp >= ((now() - INTERVAL '2 days') AT TIME ZONE 'UTC')
      AND timestamp < (now() AT TIME ZONE 'UTC')
      AND bandwidth_usage.app_id = 'com.pgtap.idx.app07'
    GROUP BY bandwidth_usage.app_id, date
    ORDER BY date
  LOOP
    INSERT INTO usage_plan_lines VALUES ('read_bandwidth_usage', r."QUERY PLAN");
  END LOOP;
END;
$$;

-- Assert each query picks a targeted composite/time index and avoids Seq Scan on the target table.
-- On small seeded datasets, the planner cost of idx_version_usage_app_version_time and
-- idx_version_usage_app_time_version can tie; accept either app-scoped composite index.
SELECT ok(
  EXISTS (
    SELECT 1 FROM usage_plan_lines
    WHERE query_tag = 'live_series'
      AND (
        line LIKE '%idx_version_usage_app_version_time%'
        OR line LIKE '%idx_version_usage_app_time_version%'
      )
  ),
  'get_release_live_series uses an app-scoped composite version_usage index'
);

SELECT ok(
  NOT EXISTS (
    SELECT 1 FROM usage_plan_lines
    WHERE query_tag = 'live_series'
      AND (line LIKE '%Seq Scan on version_usage%' OR line LIKE '%idx_version_usage_version_name%')
  ),
  'get_release_live_series avoids Seq Scan and cross-app idx_version_usage_version_name'
);

SELECT ok(
  EXISTS (
    SELECT 1 FROM usage_plan_lines
    WHERE query_tag = 'read_version_usage'
      AND (
        line LIKE '%idx_version_usage_app_time_version%'
        OR line LIKE '%idx_version_usage_app_version_time%'
      )
  ),
  'read_version_usage (default channel NULL) uses an app-scoped composite version_usage index'
);

SELECT ok(
  NOT EXISTS (
    SELECT 1 FROM usage_plan_lines
    WHERE query_tag = 'read_version_usage'
      AND line LIKE '%Seq Scan on version_usage%'
  ),
  'read_version_usage avoids Seq Scan on version_usage'
);

SELECT ok(
  EXISTS (
    SELECT 1 FROM usage_plan_lines
    WHERE query_tag = 'get_update_stats'
      AND line LIKE '%idx_version_usage_timestamp%'
  ),
  'get_update_stats uses idx_version_usage_timestamp'
);

SELECT ok(
  NOT EXISTS (
    SELECT 1 FROM usage_plan_lines
    WHERE query_tag = 'get_update_stats'
      AND line LIKE '%Seq Scan on version_usage%'
  ),
  'get_update_stats avoids Seq Scan on version_usage'
);

SELECT ok(
  EXISTS (
    SELECT 1 FROM usage_plan_lines
    WHERE query_tag = 'read_bandwidth_usage'
      AND line LIKE '%idx_bandwidth_usage_app_time%'
  ),
  'read_bandwidth_usage uses idx_bandwidth_usage_app_time'
);

SELECT ok(
  NOT EXISTS (
    SELECT 1 FROM usage_plan_lines
    WHERE query_tag = 'read_bandwidth_usage'
      AND line LIKE '%Seq Scan on bandwidth_usage%'
  ),
  'read_bandwidth_usage avoids Seq Scan on bandwidth_usage'
);

-- Smoke-check RPC execution still returns rows with the new indexes active.
SELECT ok(
  EXISTS (
    SELECT 1
    FROM public.read_version_usage(
      'com.pgtap.idx.app07',
      ((now() - INTERVAL '2 days') AT TIME ZONE 'UTC')::timestamp,
      (now() AT TIME ZONE 'UTC')::timestamp
    )
  )
  AND EXISTS (
    SELECT 1
    FROM public.get_update_stats()
  )
  AND EXISTS (
    SELECT 1
    FROM public.read_bandwidth_usage(
      'com.pgtap.idx.app07',
      ((now() - INTERVAL '2 days') AT TIME ZONE 'UTC')::timestamp,
      (now() AT TIME ZONE 'UTC')::timestamp
    )
  ),
  'read_version_usage, get_update_stats, and read_bandwidth_usage return expected rows'
);

SELECT * FROM finish();

ROLLBACK;
