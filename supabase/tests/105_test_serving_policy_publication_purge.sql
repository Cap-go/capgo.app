BEGIN;
SELECT plan(13);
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

SELECT ok(has_function_privilege('service_role','public.ack_serving_policy_sync(uuid,boolean,boolean)','EXECUTE'),'the publisher can settle with purge');
SELECT ok(NOT has_function_privilege('anon','public.ack_serving_policy_sync(uuid,boolean,boolean)','EXECUTE')
  AND NOT has_function_privilege('authenticated','public.ack_serving_policy_sync(uuid,boolean,boolean)','EXECUTE'),'clients cannot settle policy work');
SELECT * FROM finish();
ROLLBACK;
