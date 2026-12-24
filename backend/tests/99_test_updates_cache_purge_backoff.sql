BEGIN;

SELECT plan(10);

-- Start from an empty queue and a claim throttle that allows a claim now.
DELETE FROM public.updates_cache_purge_pending;
UPDATE public.updates_cache_purge_state SET last_claim_at = now() - interval '1 hour' WHERE id;

INSERT INTO public.updates_cache_purge_pending (app_id, scope, due_at, initial)
VALUES
  ('com.test.purge.backoff.a', 'app', now() - interval '1 second', true),
  ('com.test.purge.backoff.b', 'app', now() - interval '1 second', true);

CREATE TEMP TABLE claim_result AS
SELECT public.claim_updates_cache_purge(1) AS result;

SELECT is(
  (SELECT result->>'status' FROM claim_result),
  'ok',
  'a claim succeeds while the throttle allows it'
);

-- Clear the 1 second throttle the claim set, so only the ack can block the next claim.
UPDATE public.updates_cache_purge_state SET last_claim_at = now() - interval '1 hour' WHERE id;

SELECT lives_ok(
  $$ SELECT public.ack_updates_cache_purge((SELECT (result->>'lease_token')::uuid FROM claim_result), false, 30) $$,
  'a failed batch is acked with its Retry-After'
);

SELECT ok(
  (SELECT due_at > now() + interval '25 seconds' FROM public.updates_cache_purge_pending
   WHERE lease_token IS NULL AND app_id = (SELECT result->'apps'->0->>'app_id' FROM claim_result)),
  'the failed app is requeued at its Retry-After'
);

SELECT ok(
  (SELECT last_claim_at > now() + interval '25 seconds' FROM public.updates_cache_purge_state WHERE id),
  'a failed ack moves the shared claim throttle to the end of the Retry-After window'
);

SELECT is(
  (SELECT public.claim_updates_cache_purge(10)->>'status'),
  'throttled',
  'no drain can claim another batch (the other app is due) until the window ends'
);

-- A successful ack must not pause the queue.
UPDATE public.updates_cache_purge_state SET last_claim_at = now() - interval '1 hour' WHERE id;
UPDATE public.updates_cache_purge_pending SET due_at = now() - interval '1 second' WHERE app_id LIKE 'com.test.purge.backoff.%';
DROP TABLE claim_result;
CREATE TEMP TABLE claim_result AS
SELECT public.claim_updates_cache_purge(1) AS result;
CREATE TEMP TABLE throttle_before AS
SELECT last_claim_at FROM public.updates_cache_purge_state WHERE id;
SELECT public.ack_updates_cache_purge((SELECT (result->>'lease_token')::uuid FROM claim_result), true, 30);

SELECT is(
  (SELECT last_claim_at FROM public.updates_cache_purge_state WHERE id),
  (SELECT last_claim_at FROM throttle_before),
  'a successful ack leaves the claim throttle alone'
);

-- A backlog of scheduled repeats must not hide a new assignment. Include
-- a duplicate and a future row for the same key to check lease boundaries.
DELETE FROM public.updates_cache_purge_pending;
UPDATE public.updates_cache_purge_state SET last_claim_at = '-infinity' WHERE id;
INSERT INTO public.updates_cache_purge_pending (app_id, scope, due_at, initial)
SELECT 'repeat.' || i, 'plugin_state_snippet', now() - i * interval '1 second', false
FROM generate_series(1, 6114) AS i;
INSERT INTO public.updates_cache_purge_pending (app_id, scope, due_at, initial)
VALUES
  ('assignment', 'app', now(), true),
  ('assignment', 'app', now(), false),
  ('assignment', 'app', now() + interval '1 hour', false),
  ('assignment', 'plugin_state', now(), false);

CREATE TEMP TABLE priority_claim AS
SELECT public.claim_updates_cache_purge(100) AS result;

SELECT is(
  (SELECT count(*) FROM public.updates_cache_purge_pending WHERE lease_token IS NOT NULL AND app_id = 'assignment'),
  3::bigint,
  'both publication and initial purge land in the first batch with all due duplicates'
);
SELECT is(
  (SELECT count(*) FROM public.updates_cache_purge_pending WHERE lease_token IS NOT NULL AND scope = 'plugin_state_snippet'),
  98::bigint,
  'unused priority capacity goes to repeats'
);
SELECT ok(
  (SELECT max(due_at) FILTER (WHERE lease_token IS NOT NULL)
        < min(due_at) FILTER (WHERE lease_token IS NULL)
   FROM public.updates_cache_purge_pending
   WHERE scope = 'plugin_state_snippet'),
  'the oldest repeats are claimed first'
);

-- Even with enough fresh work to fill a batch, repeats keep moving.
UPDATE public.updates_cache_purge_state SET last_claim_at = '-infinity' WHERE id;
INSERT INTO public.updates_cache_purge_pending (app_id, scope, due_at, initial)
SELECT 'new.' || i, 'app', now(), true FROM generate_series(1, 100) AS i;
CREATE TEMP TABLE mixed_claim AS
SELECT public.claim_updates_cache_purge(100) AS result;
SELECT is(
  (SELECT count(*) FROM public.updates_cache_purge_pending
   WHERE lease_token = (SELECT (result->>'lease_token')::uuid FROM mixed_claim) AND initial),
  50::bigint,
  'a full priority lane leaves half the batch for older repeats'
);

SELECT * FROM finish();

ROLLBACK;
