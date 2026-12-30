BEGIN;

SELECT plan(27);

SELECT ok(
  NOT pg_catalog.has_function_privilege('anon', 'private.wake_manual_stat_app_refresh()', 'EXECUTE')
  AND NOT pg_catalog.has_function_privilege('authenticated', 'private.wake_manual_stat_app_refresh()', 'EXECUTE')
  AND NOT pg_catalog.has_function_privilege('service_role', 'private.wake_manual_stat_app_refresh()', 'EXECUTE'),
  'no API role can call the wake directly'
);

SELECT ok(
  (
    SELECT bool_and(
      p.prosecdef AND p.proconfig @> ARRAY['search_path=""'] AND p.proowner = 'postgres'::regrole
      AND NOT pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
      AND pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
      AND pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') = (p.proname <> 'wake_org_stats_refresh')
    )
    FROM pg_catalog.pg_proc p
    WHERE p.oid IN (
      'public.request_org_chart_refresh(uuid)'::regprocedure,
      'public.request_app_chart_refresh(character varying)'::regprocedure,
      'public.wake_org_stats_refresh(character varying)'::regprocedure
    )
  ),
  'owner, grants, SECURITY DEFINER and empty search_path are as expected'
);

DELETE FROM pgmq.q_cron_stat_app;
DELETE FROM pgmq.q_cron_stat_org;
DELETE FROM public.http_dispatch_outbox;
UPDATE private.manual_stat_app_refresh_cursor
SET slot_minute = pg_catalog.to_timestamp(0), slot_used = 0
WHERE id = true;
-- This minute's tick has run. Not a date: the test may cross a minute.
INSERT INTO public.cron_scheduler_state (id, last_minute_run) VALUES (true, 'infinity')
ON CONFLICT (id) DO UPDATE SET last_minute_run = EXCLUDED.last_minute_run;
-- Nothing else counts as done this minute, whatever the seed did.
UPDATE public.app_stats_refresh_state SET stats_updated_at = NULL;

CREATE TEMP TABLE wake_orgs AS
SELECT * FROM (VALUES
  ('00000000-0000-4000-8000-000000001371'::uuid, 'com.test.wake137.big', 25),
  ('00000000-0000-4000-8000-000000001372'::uuid, 'com.test.wake137.two', 2),
  ('00000000-0000-4000-8000-000000001373'::uuid, 'com.test.wake137.app', 4),
  ('00000000-0000-4000-8000-000000001374'::uuid, 'com.test.wake137.backlog', 30),
  ('00000000-0000-4000-8000-000000001375'::uuid, 'com.test.wake137.late', 1),
  ('00000000-0000-4000-8000-000000001376'::uuid, 'com.test.wake137.empty', 0)
) AS o(org_id, prefix, app_count);

INSERT INTO public.orgs (id, created_by, name, management_email)
SELECT org_id, '6aa76066-55ef-4238-ade6-0b32334a4097', prefix, 'wake137@example.com'
FROM wake_orgs;

INSERT INTO public.apps (owner_org, app_id, icon_url, name, user_id)
SELECT o.org_id, o.prefix || '.a' || gs, '', 'Wake', '6aa76066-55ef-4238-ade6-0b32334a4097'
FROM wake_orgs o
CROSS JOIN LATERAL pg_catalog.generate_series(1, o.app_count) AS gs;

CREATE TEMP VIEW wakes AS
SELECT target, count(*)::int AS requests, sum(calls)::int AS calls, max((body->>'batch_size')::int) AS batch_size
FROM public.http_dispatch_outbox
WHERE target IN ('cron_stat_app', 'cron_stat_org')
GROUP BY target;

-- An organization with nothing to refresh.
SELECT is(
  (SELECT queued_count FROM public.request_org_chart_refresh('00000000-0000-4000-8000-000000001376')),
  0, 'an organization without apps queues nothing'
);
SELECT is_empty('SELECT * FROM wakes', 'nothing queued: no wake');

-- A large organization: only the first slot of 10 runs now.
SELECT is(
  (SELECT queued_count FROM public.request_org_chart_refresh('00000000-0000-4000-8000-000000001371')),
  25, 'all 25 apps are queued'
);
SELECT results_eq(
  'SELECT target, requests, calls, batch_size FROM wakes',
  $$VALUES ('cron_stat_app'::text, 1, 4, 3)$$,
  'one wake with 4 batches of 3 for the 10 apps of the first slot'
);
SELECT is(
  (SELECT count(*)::int FROM pgmq.q_cron_stat_app WHERE vt > pg_catalog.clock_timestamp()),
  15, 'the other apps keep their later slots'
);
SELECT is(
  (SELECT sum(r.queued_count)::int FROM pg_catalog.generate_series(1, 5) AS gs,
    LATERAL public.request_org_chart_refresh(CASE WHEN gs > 0 THEN '00000000-0000-4000-8000-000000001371'::uuid END) AS r),
  0, 'repeats within 5 minutes queue nothing'
);
SELECT is((SELECT requests FROM wakes), 1, 'repeats do not wake the queue');

-- 30 apps per minute in total, the tick and the wakes together.
DELETE FROM pgmq.q_cron_stat_app;
DELETE FROM public.http_dispatch_outbox;
SELECT pgmq.send('cron_stat_app', pg_catalog.jsonb_build_object('payload', pg_catalog.jsonb_build_object('appId', 'com.test.wake137.backlog.a' || gs)))
FROM pg_catalog.generate_series(1, 28) AS gs;
SELECT is(
  (SELECT count(*)::int FROM pgmq.read('cron_stat_app', 120, 28)), 28, 'the tick reads 28 apps'
);
SELECT is(
  (SELECT sum(queued_count)::int FROM pg_catalog.generate_series(1, 2) AS gs,
    LATERAL public.request_app_chart_refresh('com.test.wake137.app.a' || gs)),
  2, 'two apps are refreshed in the same minute'
);
SELECT is((SELECT requests FROM wakes), 2, 'both fit in the 30 and wake the queue');
SELECT is(
  (SELECT queued_count FROM public.request_app_chart_refresh('com.test.wake137.app.a3')),
  1, 'a 31st app is still queued'
);
SELECT is((SELECT requests FROM wakes), 2, 'but waits for the next tick');

-- The apps of a full tick are done: their messages are deleted, they still count.
DELETE FROM pgmq.q_cron_stat_app;
DELETE FROM public.http_dispatch_outbox;
UPDATE public.app_stats_refresh_state
SET stats_updated_at = pg_catalog.timezone('UTC', pg_catalog.clock_timestamp()) + INTERVAL '1 minute'
WHERE app_id LIKE 'com.test.wake137.backlog.%';
UPDATE private.manual_stat_app_refresh_cursor SET slot_minute = pg_catalog.to_timestamp(0), slot_used = 0 WHERE id = true;
SELECT is(
  (SELECT queued_count FROM public.request_org_chart_refresh('00000000-0000-4000-8000-000000001375')),
  1, 'a refresh after a full tick is queued'
);
SELECT is(
  (SELECT queued_count FROM public.request_app_chart_refresh('com.test.wake137.app.a4')),
  1, 'and so is an app refresh'
);
SELECT is_empty('SELECT * FROM wakes', 'neither starts a 31st app in that minute');
SELECT is(
  (SELECT count(*)::int FROM pgmq.q_cron_stat_app WHERE vt <= pg_catalog.clock_timestamp()),
  2, 'both jobs are ready for the next tick'
);

-- Before this minute's tick, which can still read 30 apps itself.
DELETE FROM pgmq.q_cron_stat_app;
UPDATE public.app_stats_refresh_state SET stats_refresh_requested_at = NULL, stats_updated_at = NULL;
UPDATE public.cron_scheduler_state SET last_minute_run = '-infinity' WHERE id = true;
SELECT is(
  (SELECT queued_count FROM public.request_app_chart_refresh('com.test.wake137.app.a1')),
  1, 'a refresh before the tick is queued'
);
SELECT is_empty('SELECT * FROM wakes', 'and left to the tick');
UPDATE public.cron_scheduler_state SET last_minute_run = 'infinity' WHERE id = true;

-- The org step: only after the last app, and only when somebody waits.
DELETE FROM pgmq.q_cron_stat_app;
DELETE FROM public.http_dispatch_outbox;
UPDATE private.manual_stat_app_refresh_cursor SET slot_minute = pg_catalog.to_timestamp(0), slot_used = 0 WHERE id = true;
UPDATE public.app_stats_refresh_state SET stats_refresh_requested_at = NULL, stats_updated_at = NULL;
SELECT public.request_org_chart_refresh('00000000-0000-4000-8000-000000001372');
DELETE FROM public.http_dispatch_outbox;
SELECT public.mark_app_stats_refreshed('com.test.wake137.two.a1');
SELECT public.wake_org_stats_refresh('com.test.wake137.two.a1');
SELECT is(
  (SELECT count(*)::int FROM pgmq.q_cron_stat_org), 0,
  'no org job while an app of the refresh is still running'
);
SELECT public.mark_app_stats_refreshed('com.test.wake137.two.a2');
SELECT public.wake_org_stats_refresh('com.test.wake137.two.a2');
SELECT results_eq(
  'SELECT target, requests, calls, batch_size FROM wakes',
  $$VALUES ('cron_stat_org'::text, 1, 1, 100)$$,
  'the last app queues the org job and wakes its consumer'
);
SELECT is(
  (SELECT (message->'payload'->>'statsTargetAt')::timestamp FROM pgmq.q_cron_stat_org),
  (SELECT max(stats_updated_at) FROM public.app_stats_refresh_state WHERE owner_org = '00000000-0000-4000-8000-000000001372'),
  'the org job has the same target as one queued by the minute producer'
);

DELETE FROM pgmq.q_cron_stat_org;
DELETE FROM public.http_dispatch_outbox;
UPDATE public.app_stats_refresh_state
SET stats_refresh_requested_at = pg_catalog.timezone('UTC', pg_catalog.clock_timestamp()) - INTERVAL '30 minutes', stats_updated_at = NULL
WHERE owner_org = '00000000-0000-4000-8000-000000001373';
SELECT public.mark_app_stats_refreshed(app_id) FROM public.apps WHERE owner_org = '00000000-0000-4000-8000-000000001373';
SELECT public.wake_org_stats_refresh(app_id) FROM public.apps WHERE owner_org = '00000000-0000-4000-8000-000000001373';
SELECT is(
  (SELECT count(*)::int FROM pgmq.q_cron_stat_org) + (SELECT count(*)::int FROM wakes),
  0, 'a scheduled refresh leaves the org job to the ticks'
);

-- A wake that fails must not fail the refresh.
CREATE FUNCTION pg_temp.refuse_wake() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'outbox unavailable';
END;
$$;
CREATE TRIGGER refuse_wake BEFORE INSERT ON public.http_dispatch_outbox
FOR EACH ROW EXECUTE FUNCTION pg_temp.refuse_wake();
DELETE FROM pgmq.q_cron_stat_app;
UPDATE public.app_stats_refresh_state
SET stats_refresh_requested_at = NULL, stats_updated_at = NULL
WHERE owner_org IN ('00000000-0000-4000-8000-000000001375', '00000000-0000-4000-8000-000000001373');
SELECT is(
  (SELECT queued_count FROM public.request_org_chart_refresh('00000000-0000-4000-8000-000000001375')),
  1, 'the org refresh succeeds when its wake fails'
);
SELECT is(
  (SELECT queued_count FROM public.request_app_chart_refresh('com.test.wake137.app.a1')),
  1, 'the app refresh succeeds when its wake fails'
);
SELECT is(
  (SELECT count(*)::int FROM pgmq.q_cron_stat_app), 2,
  'both jobs stay queued for the tick'
);
SELECT * FROM finish();
ROLLBACK;
