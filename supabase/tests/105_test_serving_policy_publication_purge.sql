BEGIN;
SELECT plan(23);
SELECT pg_catalog.set_config('capgo.plugin_state_wake_sent', 'on', true);
DELETE FROM private.settings WHERE name IN ('CAPGO_SERVING_REGIONS_READER_EPOCH','CAPGO_SERVING_REGIONS_ACTIVE_EPOCH');
DELETE FROM public.serving_policy_sync_pending;
DELETE FROM public.updates_cache_purge_pending;
UPDATE public.serving_policy_sync_progress SET done_at=now();
-- Count purge wakes without network I/O.
CREATE TEMP SEQUENCE policy_purge_wakes;
CREATE OR REPLACE FUNCTION public.wake_updates_cache_purge() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM pg_catalog.nextval('pg_temp.policy_purge_wakes');
END;
$$;
CREATE TEMP TABLE policy_claim AS SELECT * FROM public.claim_serving_policy_sync() WHERE false;

-- An unchanged publication settles without evicting any cache.
INSERT INTO public.serving_policy_sync_pending(app_id) VALUES('com.demo.app');
INSERT INTO policy_claim SELECT * FROM public.claim_serving_policy_sync();
SELECT public.ack_serving_policy_sync((SELECT token FROM policy_claim), true, false);
SELECT is((SELECT count(*)::int FROM public.serving_policy_sync_pending),0,'unchanged publication settles its job');
SELECT is((SELECT count(*)::int FROM public.updates_cache_purge_pending),0,'unchanged publication queues no purge');

-- A changed publication queues the app purge with re-purges in the same transaction.
DELETE FROM policy_claim;
INSERT INTO public.serving_policy_sync_pending(app_id) VALUES('com.demo.app');
INSERT INTO policy_claim SELECT * FROM public.claim_serving_policy_sync();
SELECT public.ack_serving_policy_sync((SELECT token FROM policy_claim), true, true);
SELECT is((SELECT count(*)::int FROM public.serving_policy_sync_pending),0,'changed publication settles its job');
SELECT is((SELECT count(*)::int FROM public.updates_cache_purge_pending
  WHERE app_id='com.demo.app' AND scope='app' AND initial AND due_at <= pg_catalog.clock_timestamp()),1,
  'changed publication durably queues an immediate app-tag purge with re-purges');
SELECT is((SELECT last_value::int FROM pg_temp.policy_purge_wakes),1,'changed publication wakes the purge drain');

-- A stale lease cannot settle or purge.
DELETE FROM public.updates_cache_purge_pending;
DELETE FROM policy_claim;
INSERT INTO public.serving_policy_sync_pending(app_id) VALUES('com.demo.app');
INSERT INTO policy_claim SELECT * FROM public.claim_serving_policy_sync();
UPDATE public.serving_policy_sync_pending SET leased_until=now()-interval '1 second';
SELECT public.ack_serving_policy_sync((SELECT token FROM policy_claim), true, true);
SELECT is((SELECT count(*)::int FROM public.serving_policy_sync_pending),1,'expired lease keeps the job');
SELECT is((SELECT count(*)::int FROM public.updates_cache_purge_pending),0,'expired lease queues no purge');

-- A failed publication releases with cooldown and purges nothing.
DELETE FROM public.serving_policy_sync_pending;
DELETE FROM policy_claim;
INSERT INTO public.serving_policy_sync_pending(app_id) VALUES('com.demo.app');
INSERT INTO policy_claim SELECT * FROM public.claim_serving_policy_sync();
SELECT public.ack_serving_policy_sync((SELECT token FROM policy_claim), false, true);
SELECT ok((SELECT token IS NULL AND due_at > now() FROM public.serving_policy_sync_pending),'failed publication releases with cooldown');
SELECT is((SELECT count(*)::int FROM public.updates_cache_purge_pending),0,'failed publication queues no purge');

-- The source claim reports its attempt, so a reclaimed job purges conservatively.
DELETE FROM public.serving_policy_sync_pending;
INSERT INTO public.serving_policy_sync_pending(app_id) VALUES('com.demo.app');
SELECT is((SELECT attempts FROM public.claim_serving_policy_sync_source()),1,'a first source claim reports attempt 1');
UPDATE public.serving_policy_sync_pending SET leased_until=now()-interval '1 second';
SELECT is((SELECT attempts FROM public.claim_serving_policy_sync_source()),2,'a reclaim after a lost lease reports attempt 2');

DELETE FROM public.serving_policy_sync_pending;
DELETE FROM public.serving_policy_sync_failed;
DELETE FROM public.updates_cache_purge_pending;
-- Empty queue: this only captures the claim's row type.
CREATE TEMP TABLE source_claim AS SELECT * FROM public.claim_serving_policy_sync_source() WHERE false;
INSERT INTO public.serving_policy_sync_pending(app_id) VALUES('com.demo.app');
SELECT is((SELECT purge_required FROM public.claim_serving_policy_sync_source()),false,'a fresh job owes no purge');

-- Regression: a fifth attempt writes, loses its ACK, is archived, then repaired.
DELETE FROM public.serving_policy_sync_pending;
INSERT INTO public.serving_policy_sync_pending(app_id, attempts, token, leased_until)
VALUES('com.demo.app', 5, pg_catalog.gen_random_uuid(), now()-interval '1 second');
SELECT public.serving_policy_sync_tick();
SELECT is((SELECT count(*)::int FROM public.serving_policy_sync_failed WHERE app_id='com.demo.app'),1,'the expired fifth lease is archived');
-- A job re-created by an app change while the archive is unrepaired owes it too.
INSERT INTO public.serving_policy_sync_pending(app_id) VALUES('com.demo.app');
SELECT is((SELECT purge_required FROM public.claim_serving_policy_sync_source()),true,'a new job of an archived app owes the purge');
DELETE FROM public.serving_policy_sync_pending;
SELECT is(public.repair_serving_policy_sync(1),1,'repair re-creates the job');
INSERT INTO source_claim SELECT * FROM public.claim_serving_policy_sync_source();
SELECT ok((SELECT attempts = 1 AND purge_required FROM source_claim),'the repaired first claim still owes the archived purge');
-- The worker settles with changed = attempts > 1 OR purge_required.
SELECT public.ack_serving_policy_sync((SELECT token FROM source_claim), true, (SELECT attempts > 1 OR purge_required FROM source_claim));
SELECT is((SELECT count(*)::int FROM public.updates_cache_purge_pending WHERE app_id='com.demo.app' AND scope='app' AND initial),1,'the repaired publication purges');

SELECT ok(has_function_privilege('service_role','public.ack_serving_policy_sync(uuid,boolean,boolean)','EXECUTE'),'the publisher can settle with purge');
SELECT ok(NOT has_function_privilege('anon','public.ack_serving_policy_sync(uuid,boolean,boolean)','EXECUTE')
  AND NOT has_function_privilege('authenticated','public.ack_serving_policy_sync(uuid,boolean,boolean)','EXECUTE'),'clients cannot settle policy work');
SELECT ok(pg_catalog.pg_get_functiondef('public.activate_serving_policy_publication(text,jsonb)'::regprocedure) LIKE '%"purge_zones":true%','activation requires the purge-zone attestation');
-- Old builds' two-argument ACK settles only before activation.
DELETE FROM public.serving_policy_sync_pending;
DELETE FROM public.serving_policy_sync_failed;
DELETE FROM policy_claim;
INSERT INTO public.serving_policy_sync_pending(app_id) VALUES('com.demo.app');
INSERT INTO policy_claim SELECT * FROM public.claim_serving_policy_sync();
SELECT public.ack_serving_policy_sync((SELECT token FROM policy_claim), true);
SELECT is((SELECT count(*)::int FROM public.serving_policy_sync_pending),0,'before activation the legacy ACK still settles for old builds');
INSERT INTO private.settings(name,value) VALUES
  ('CAPGO_SERVING_REGIONS_READER_EPOCH','purge-gate-epoch'),
  ('CAPGO_SERVING_REGIONS_ACTIVE_EPOCH','purge-gate-epoch')
ON CONFLICT(name) DO UPDATE SET value=EXCLUDED.value;
DELETE FROM policy_claim;
INSERT INTO public.serving_policy_sync_pending(app_id) VALUES('com.demo.app');
INSERT INTO policy_claim SELECT * FROM public.claim_serving_policy_sync();
SELECT throws_ok(format('SELECT public.ack_serving_policy_sync(%L::uuid, true)', (SELECT token FROM policy_claim)),'P0001',NULL,'after activation the legacy ACK refuses to settle without its purge');
SELECT is((SELECT count(*)::int FROM public.serving_policy_sync_pending WHERE token IS NOT NULL),1,'the refused job stays leased for a current build to reclaim');
SELECT * FROM finish();
ROLLBACK;
