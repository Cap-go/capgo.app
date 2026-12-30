-- Verify composite pagination/scope indexes on public.webhook_deliveries and
-- public.deploy_history exist, are valid, keep existing indexes intact, and are
-- chosen by the query planner for their target queries.
BEGIN;

SELECT plan(17);

-- 1. All five new composite indexes exist, are valid, and match expected definitions.
SELECT ok(
  EXISTS (
    SELECT 1
    FROM pg_catalog.pg_index AS i
    JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND i.indrelid = 'public.webhook_deliveries'::regclass
      AND c.relname = 'idx_webhook_deliveries_webhook_created_at'
      AND i.indisvalid
      AND pg_catalog.pg_get_indexdef(i.indexrelid) LIKE '%(webhook_id, created_at DESC)%'
  ),
  'idx_webhook_deliveries_webhook_created_at exists and is valid on (webhook_id, created_at DESC)'
);

SELECT ok(
  EXISTS (
    SELECT 1
    FROM pg_catalog.pg_index AS i
    JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND i.indrelid = 'public.webhook_deliveries'::regclass
      AND c.relname = 'idx_webhook_deliveries_webhook_status_created_at'
      AND i.indisvalid
      AND pg_catalog.pg_get_indexdef(i.indexrelid) LIKE '%(webhook_id, status, created_at DESC)%'
  ),
  'idx_webhook_deliveries_webhook_status_created_at exists and is valid on (webhook_id, status, created_at DESC)'
);

SELECT ok(
  EXISTS (
    SELECT 1
    FROM pg_catalog.pg_index AS i
    JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND i.indrelid = 'public.deploy_history'::regclass
      AND c.relname = 'idx_deploy_history_channel_deployed_at_id'
      AND i.indisvalid
      AND pg_catalog.pg_get_indexdef(i.indexrelid) LIKE '%(channel_id, deployed_at DESC, id DESC)%'
  ),
  'idx_deploy_history_channel_deployed_at_id exists and is valid on (channel_id, deployed_at DESC, id DESC)'
);

SELECT ok(
  EXISTS (
    SELECT 1
    FROM pg_catalog.pg_index AS i
    JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND i.indrelid = 'public.deploy_history'::regclass
      AND c.relname = 'idx_deploy_history_app_deployed_at_id'
      AND i.indisvalid
      AND pg_catalog.pg_get_indexdef(i.indexrelid) LIKE '%(app_id, deployed_at DESC, id DESC)%'
  ),
  'idx_deploy_history_app_deployed_at_id exists and is valid on (app_id, deployed_at DESC, id DESC)'
);

SELECT ok(
  EXISTS (
    SELECT 1
    FROM pg_catalog.pg_index AS i
    JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND i.indrelid = 'public.deploy_history'::regclass
      AND c.relname = 'idx_deploy_history_channel_app_created_at_id'
      AND i.indisvalid
      AND pg_catalog.pg_get_indexdef(i.indexrelid) LIKE '%(channel_id, app_id, created_at DESC, id DESC)%'
  ),
  'idx_deploy_history_channel_app_created_at_id exists and is valid on (channel_id, app_id, created_at DESC, id DESC)'
);

-- 2. Existing indexes are preserved (purely additive migration).
SELECT ok(
  EXISTS (
    SELECT 1 FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'webhook_deliveries_webhook_id_idx' AND i.indisvalid
  )
  AND EXISTS (
    SELECT 1 FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'deploy_history_app_id_idx' AND i.indisvalid
  )
  AND EXISTS (
    SELECT 1 FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'deploy_history_channel_app_idx' AND i.indisvalid
  )
  AND EXISTS (
    SELECT 1 FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'deploy_history_deployed_at_idx' AND i.indisvalid
  ),
  'existing webhook_deliveries and deploy_history indexes remain valid'
);

-- 3. Seed realistic multi-tenant volume so the planner exercises index selection.
CREATE FUNCTION pg_temp.plan_text(p_sql text) RETURNS text
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_line text;
  v_out text := '';
BEGIN
  FOR v_line IN EXECUTE 'EXPLAIN (FORMAT TEXT) ' || p_sql LOOP
    v_out := v_out || v_line || E'\n';
  END LOOP;
  RETURN v_out;
END;
$$;

SET LOCAL session_replication_role = replica;

INSERT INTO auth.users (id, email, aud, role, email_confirmed_at, created_at, updated_at)
VALUES ('a1350000-0000-4000-8000-000000000001', 'pgtap-135@example.com', 'authenticated', 'authenticated', now(), now(), now())
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.users (id, email)
VALUES ('a1350000-0000-4000-8000-000000000001', 'pgtap-135@example.com')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.orgs (id, created_by, name, management_email)
VALUES ('b1350000-0000-4000-8000-000000000001', 'a1350000-0000-4000-8000-000000000001', 'pgtap-135-org', 'pgtap-135@example.com')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.webhooks (id, org_id, name, url, enabled, events, created_by)
SELECT
  ('c1350000-0000-4000-8000-' || pg_catalog.lpad(g::text, 12, '0'))::uuid,
  'b1350000-0000-4000-8000-000000000001'::uuid,
  'pgtap-135-hook-' || g,
  'https://example.com/pgtap-135/' || g,
  true,
  ARRAY['channels'],
  'a1350000-0000-4000-8000-000000000001'::uuid
FROM pg_catalog.generate_series(1, 21) AS g;

INSERT INTO public.webhook_deliveries (
  webhook_id, org_id, event_type, status, request_payload, attempt_count, max_attempts, created_at
)
SELECT
  ('c1350000-0000-4000-8000-' || pg_catalog.lpad((1 + ((g - 1) % 20))::text, 12, '0'))::uuid,
  'b1350000-0000-4000-8000-000000000001'::uuid,
  'channels.update',
  CASE WHEN ((g - 1) / 20) % 20 = 0 THEN 'failed' ELSE 'delivered' END,
  '{"event":"channels.update"}'::jsonb,
  1,
  5,
  now() - (g * interval '1 minute')
FROM pg_catalog.generate_series(1, 20000) AS g;

-- Busy webhook (>1,000 deliveries in 24h, 10% failed spread evenly across time)
-- to guard get_webhook_delivery_stats_24h against status-ordered sampling skew.
-- Insert in status order so an unordered LIMIT 1000 would deterministically
-- over-count failures even inside a single transaction without VACUUM.
INSERT INTO public.webhook_deliveries (
  webhook_id, org_id, event_type, status, request_payload, attempt_count, max_attempts, created_at
)
SELECT
  'c1350000-0000-4000-8000-000000000021'::uuid,
  'b1350000-0000-4000-8000-000000000001'::uuid,
  'channels.update',
  s.status,
  '{"event":"channels.update"}'::jsonb,
  1,
  5,
  s.created_at
FROM (
  SELECT
    CASE WHEN g % 10 = 0 THEN 'failed' ELSE 'success' END AS status,
    now() - (g * interval '1 minute') AS created_at
  FROM pg_catalog.generate_series(1, 1200) AS g
) AS s
ORDER BY s.status ASC, s.created_at DESC;

INSERT INTO public.apps (app_id, owner_org, name, icon_url)
SELECT
  'com.pgtap135.app' || pg_catalog.lpad(a::text, 2, '0'),
  'b1350000-0000-4000-8000-000000000001'::uuid,
  'pgtap-135-app-' || a,
  ''
FROM pg_catalog.generate_series(1, 60) AS a;

INSERT INTO public.app_versions (id, app_id, owner_org, name, storage_provider)
SELECT
  -1350000 - (a - 1) * 5 - v,
  'com.pgtap135.app' || pg_catalog.lpad(a::text, 2, '0'),
  'b1350000-0000-4000-8000-000000000001'::uuid,
  '1.0.' || v,
  'r2-direct'
FROM pg_catalog.generate_series(1, 60) AS a
CROSS JOIN pg_catalog.generate_series(1, 5) AS v;

INSERT INTO public.channels (id, app_id, owner_org, created_by, name, public, version)
SELECT
  -1351000 - (a - 1) * 5 - c,
  'com.pgtap135.app' || pg_catalog.lpad(a::text, 2, '0'),
  'b1350000-0000-4000-8000-000000000001'::uuid,
  'a1350000-0000-4000-8000-000000000001'::uuid,
  'ch-' || c,
  (c = 1),
  -1350000 - (a - 1) * 5 - 1
FROM pg_catalog.generate_series(1, 60) AS a
CROSS JOIN pg_catalog.generate_series(1, 2) AS c
WHERE a = 1 OR c = 1;

INSERT INTO public.deploy_history (
  id, created_at, updated_at, channel_id, app_id, version_id, deployed_at, created_by, owner_org
)
SELECT
  -13520000 - g,
  now() - (g * interval '5 minutes'),
  now() - (g * interval '5 minutes'),
  CASE
    WHEN (g - 1) % 5 = 0 THEN -1351001 - (((g - 1) / 5) % 2)
    ELSE -1351001 - ((1 + ((g - 1) % 59)) * 5)
  END,
  CASE
    WHEN (g - 1) % 5 = 0 THEN 'com.pgtap135.app01'
    ELSE 'com.pgtap135.app' || pg_catalog.lpad((2 + ((g - 1) % 59))::text, 2, '0')
  END,
  CASE
    WHEN (g - 1) % 5 = 0 THEN -1350001 - (((g - 1) / 10) % 5)
    ELSE -1350001 - ((1 + ((g - 1) % 59)) * 5) - (((g - 1) / 59) % 5)
  END,
  now() - (g * interval '5 minutes'),
  'a1350000-0000-4000-8000-000000000001'::uuid,
  'b1350000-0000-4000-8000-000000000001'::uuid
FROM pg_catalog.generate_series(1, 25000) AS g;

SET LOCAL session_replication_role = origin;

ANALYZE public.webhook_deliveries;
ANALYZE public.channels;
ANALYZE public.app_versions;
ANALYZE public.deploy_history;

-- 4. Planner selects each new composite index on its target query.
SELECT ok(
  pg_temp.plan_text($q$
    SELECT *
    FROM public.webhook_deliveries
    WHERE webhook_id = 'c1350000-0000-4000-8000-000000000001'::uuid
    ORDER BY created_at DESC
    LIMIT 20 OFFSET 0
  $q$) LIKE '%idx_webhook_deliveries_webhook_created_at%',
  'list_webhook_deliveries chooses idx_webhook_deliveries_webhook_created_at'
);

SELECT ok(
  pg_temp.plan_text($q$
    SELECT *
    FROM public.webhook_deliveries
    WHERE webhook_id = 'c1350000-0000-4000-8000-000000000001'::uuid
    ORDER BY created_at DESC
    LIMIT 20 OFFSET 0
  $q$) NOT LIKE '%Sort%',
  'list_webhook_deliveries avoids Sort via ordered index scan'
);

SELECT ok(
  pg_temp.plan_text($q$
    SELECT *
    FROM public.webhook_deliveries
    WHERE webhook_id = 'c1350000-0000-4000-8000-000000000001'::uuid
      AND status = 'failed'
    ORDER BY created_at DESC
    LIMIT 20 OFFSET 0
  $q$) LIKE '%idx_webhook_deliveries_webhook_status_created_at%',
  'list_webhook_deliveries_by_status chooses idx_webhook_deliveries_webhook_status_created_at'
);

SELECT ok(
  pg_temp.plan_text($q$
    SELECT *
    FROM public.webhook_deliveries
    WHERE webhook_id = 'c1350000-0000-4000-8000-000000000001'::uuid
      AND status = 'failed'
    ORDER BY created_at DESC
    LIMIT 20 OFFSET 0
  $q$) NOT LIKE '%Sort%',
  'list_webhook_deliveries_by_status avoids Sort via ordered index scan'
);

SELECT ok(
  pg_temp.plan_text($q$
    SELECT count(*)::int AS count
    FROM public.webhook_deliveries
    WHERE webhook_id = 'c1350000-0000-4000-8000-000000000001'::uuid
      AND status = 'failed'
  $q$) LIKE '%idx_webhook_deliveries_webhook_status_created_at%',
  'count_webhook_deliveries_by_status chooses idx_webhook_deliveries_webhook_status_created_at'
);

SELECT ok(
  pg_temp.plan_text($q$
    SELECT
      count(*) FILTER (WHERE status = 'success')::int AS success,
      count(*) FILTER (WHERE status = 'failed')::int AS failed,
      count(*) FILTER (WHERE status = 'pending')::int AS pending
    FROM (
      SELECT status
      FROM public.webhook_deliveries
      WHERE webhook_id = 'c1350000-0000-4000-8000-000000000021'::uuid
        AND created_at >= now() - interval '24 hours'
      ORDER BY created_at DESC
      LIMIT 1000
    ) recent
  $q$) LIKE '%idx_webhook_deliveries_webhook_created_at%',
  'get_webhook_delivery_stats_24h chooses idx_webhook_deliveries_webhook_created_at'
);

SELECT ok(
  pg_temp.plan_text($q$
    SELECT
      count(*) FILTER (WHERE status = 'success')::int AS success,
      count(*) FILTER (WHERE status = 'failed')::int AS failed,
      count(*) FILTER (WHERE status = 'pending')::int AS pending
    FROM (
      SELECT status
      FROM public.webhook_deliveries
      WHERE webhook_id = 'c1350000-0000-4000-8000-000000000021'::uuid
        AND created_at >= now() - interval '24 hours'
      ORDER BY created_at DESC
      LIMIT 1000
    ) recent
  $q$) NOT LIKE '%idx_webhook_deliveries_webhook_status_created_at%',
  'get_webhook_delivery_stats_24h does not scan idx_webhook_deliveries_webhook_status_created_at'
);

SELECT results_eq(
  $q$
    SELECT
      count(*) FILTER (WHERE status = 'success')::int AS success,
      count(*) FILTER (WHERE status = 'failed')::int AS failed,
      count(*) FILTER (WHERE status = 'pending')::int AS pending
    FROM (
      SELECT status
      FROM public.webhook_deliveries
      WHERE webhook_id = 'c1350000-0000-4000-8000-000000000021'::uuid
        AND created_at >= now() - interval '24 hours'
      ORDER BY created_at DESC
      LIMIT 1000
    ) recent
  $q$,
  $$VALUES (900::int, 100::int, 0::int)$$,
  'get_webhook_delivery_stats_24h samples the newest 1000 deliveries without status skew'
);

SELECT ok(
  pg_temp.plan_text($q$
    SELECT
      ch.id,
      COALESCE((
        SELECT pg_catalog.json_agg(pg_catalog.json_build_object(
          'deployed_at', d.deployed_at,
          'app_versions', (SELECT pg_catalog.json_build_object('id', av.id, 'name', av.name) FROM public.app_versions av WHERE av.id = d.version_id)
        ) ORDER BY d.deployed_at DESC)
        FROM (
          SELECT dh.deployed_at, dh.version_id FROM public.deploy_history dh
          WHERE dh.channel_id = ch.id
          ORDER BY dh.deployed_at DESC
          LIMIT 20
        ) d
      ), '[]'::json) AS deploy_history
    FROM public.channels ch
    WHERE ch.app_id = 'com.pgtap135.app01'
    ORDER BY ch.name ASC, ch.id ASC
    LIMIT 1000
  $q$) LIKE '%idx_deploy_history_channel_deployed_at_id%',
  'list_release_live_candidates chooses idx_deploy_history_channel_deployed_at_id'
);

SELECT ok(
  pg_temp.plan_text($q$
    SELECT
      ch.channel_id,
      d.version_id,
      d.created_at,
      d.deployed_at
    FROM unnest(
      ARRAY[-1351001, -1351002]::bigint[],
      ARRAY[NULL, NULL]::timestamptz[]
    ) WITH ORDINALITY AS ch(channel_id, cutoff, position)
    CROSS JOIN LATERAL (
      SELECT h.id, h.version_id, h.created_at, h.deployed_at
      FROM public.deploy_history h
      WHERE h.app_id = 'com.pgtap135.app01'
        AND h.channel_id = ch.channel_id
        AND (-1350001::bigint IS NULL OR h.version_id <> -1350001::bigint)
        AND (ch.cutoff IS NULL OR h.created_at < ch.cutoff)
      ORDER BY h.created_at DESC, h.id DESC
      LIMIT 5
    ) d
    ORDER BY ch.position, d.created_at DESC, d.id DESC
  $q$) LIKE '%idx_deploy_history_channel_app_created_at_id%',
  'get_channels_previous_deploys chooses idx_deploy_history_channel_app_created_at_id'
);

SELECT ok(
  pg_temp.plan_text($q$
    SELECT
      COALESCE(NULLIF(app_versions.name, ''), 'unknown') AS version_name,
      COALESCE(NULLIF(channels.name, ''), 'unknown') AS channel_name,
      deploy_history.deployed_at::text AS deployed_at
    FROM public.deploy_history
    INNER JOIN public.app_versions ON app_versions.id = deploy_history.version_id
    INNER JOIN public.channels ON channels.id = deploy_history.channel_id
    WHERE deploy_history.app_id = 'com.pgtap135.app02'
      AND deploy_history.deployed_at >= now() - interval '90 days'
      AND deploy_history.deployed_at < now()
      AND NOT (deploy_history.channel_id = ANY('{}'::bigint[]))
    ORDER BY deploy_history.deployed_at DESC
    LIMIT 20
  $q$) LIKE '%idx_deploy_history_app_deployed_at_id%',
  'list_native_observe_release_markers chooses idx_deploy_history_app_deployed_at_id'
);

SELECT * FROM finish();

ROLLBACK;
