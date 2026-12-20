BEGIN;

SELECT plan(63);

INSERT INTO public.apps (owner_org, app_id, icon_url, name, user_id)
VALUES (
  '046a36ac-e03c-4590-9257-bd6c9dba9ee8',
  'com.test.terminal.session',
  '',
  'Terminal session',
  '6aa76066-55ef-4238-ade6-0b32334a4097'
);

-- The demo org pays for Maker (2 sessions, 60 minute sessions, 1000 minutes) and has no
-- usage credits, so the plan alone decides the terminal limits.
DELETE FROM public.usage_credit_grants WHERE org_id = '046a36ac-e03c-4590-9257-bd6c9dba9ee8';

UPDATE public.stripe_info
SET status = 'succeeded',
    is_good_plan = true,
    subscription_anchor_end = now() + interval '30 days',
    trial_at = now() - interval '30 days',
    product_id = (SELECT stripe_id FROM public.plans WHERE name = 'Maker')
WHERE customer_id = (SELECT customer_id FROM public.orgs WHERE id = '046a36ac-e03c-4590-9257-bd6c9dba9ee8');

SELECT tests.authenticate_as_service_role();

SELECT is(
  (SELECT jsonb_build_object('t', terminal_time_unit, 'c', terminal_concurrency, 'm', terminal_max_session_minutes)
   FROM public.plans WHERE name = 'Team'),
  jsonb_build_object('t', 300000, 'c', 5, 'm', 120),
  'Team includes 5000 terminal minutes, 5 sessions, 120 minute sessions'
);

SELECT is(
  public.terminal_org_limits('046a36ac-e03c-4590-9257-bd6c9dba9ee8') - 'used_seconds',
  jsonb_build_object('ok', true, 'concurrency', 2, 'max_session_minutes', 60, 'included_seconds', 60000, 'has_credits', false),
  'paying Maker org gets the Maker terminal limits'
);

UPDATE public.stripe_info SET subscription_anchor_end = now()
WHERE customer_id = (SELECT customer_id FROM public.orgs WHERE id = '046a36ac-e03c-4590-9257-bd6c9dba9ee8');
SELECT is(public.terminal_org_limits('046a36ac-e03c-4590-9257-bd6c9dba9ee8', now())->>'error',
  'terminal_not_entitled', 'paid access ends exactly at the paid-through deadline even with succeeded status');

-- A running trial is capped at 1 session, 30 minute sessions and 60 minutes.
UPDATE public.stripe_info
SET status = NULL, trial_at = now() + interval '7 days'
WHERE customer_id = (SELECT customer_id FROM public.orgs WHERE id = '046a36ac-e03c-4590-9257-bd6c9dba9ee8');

SELECT is(
  public.terminal_org_limits('046a36ac-e03c-4590-9257-bd6c9dba9ee8') - 'used_seconds',
  jsonb_build_object('ok', true, 'concurrency', 1, 'max_session_minutes', 30, 'included_seconds', 3600, 'has_credits', false),
  'trial org gets the trial terminal limits'
);

-- No plan, no trial and no credits: no terminal.
UPDATE public.stripe_info
SET status = 'canceled', trial_at = now() - interval '30 days'
WHERE customer_id = (SELECT customer_id FROM public.orgs WHERE id = '046a36ac-e03c-4590-9257-bd6c9dba9ee8');

SELECT is(
  public.terminal_org_limits('046a36ac-e03c-4590-9257-bd6c9dba9ee8')->>'error',
  'terminal_not_entitled',
  'org without plan, trial or credits is not entitled'
);

SELECT is(
  public.terminal_session_reserve(
    '046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:refused',
    '046a36ac-e03c-4590-9257-bd6c9dba9ee8',
    'com.test.terminal.session',
    NULL::bigint,
    120,
    10
  )->>'error',
  'terminal_not_entitled',
  'reserve refuses an org without plan, trial or credits'
);

-- Credits alone (credit-only org): 1 session of 30 minutes, every minute paid from credits.
INSERT INTO public.usage_credit_grants (org_id, credits_total, credits_consumed, granted_at, expires_at, source)
VALUES ('046a36ac-e03c-4590-9257-bd6c9dba9ee8', 20, 0, now(), now() + interval '1 year', 'manual');

SELECT is(
  public.terminal_org_limits('046a36ac-e03c-4590-9257-bd6c9dba9ee8') - 'used_seconds',
  jsonb_build_object('ok', true, 'concurrency', 1, 'max_session_minutes', 30, 'included_seconds', 0, 'has_credits', true),
  'credit-only org gets 1 session of 30 minutes and no included minutes'
);

UPDATE public.stripe_info SET status = 'succeeded'
WHERE customer_id = (SELECT customer_id FROM public.orgs WHERE id = '046a36ac-e03c-4590-9257-bd6c9dba9ee8');
SELECT is(public.terminal_org_limits('046a36ac-e03c-4590-9257-bd6c9dba9ee8') - 'used_seconds',
  jsonb_build_object('ok', true, 'concurrency', 1, 'max_session_minutes', 30, 'included_seconds', 0, 'has_credits', true),
  'expired paid subscription with credits uses only credit-based limits');

DELETE FROM public.usage_credit_grants WHERE org_id = '046a36ac-e03c-4590-9257-bd6c9dba9ee8';

UPDATE public.stripe_info
SET status = 'succeeded', subscription_anchor_end = now() + interval '30 days'
WHERE customer_id = (SELECT customer_id FROM public.orgs WHERE id = '046a36ac-e03c-4590-9257-bd6c9dba9ee8');

SELECT is(
  (public.terminal_session_reserve(
    '046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s1',
    '046a36ac-e03c-4590-9257-bd6c9dba9ee8',
    'com.test.terminal.session',
    NULL::bigint,
    60,
    2
  )->>'ok')::boolean,
  true,
  'first session reserves'
);

SELECT is(
  public.terminal_count_active_sessions('046a36ac-e03c-4590-9257-bd6c9dba9ee8', clock_timestamp()),
  1,
  'one active session counted'
);

SELECT is(
  (public.terminal_session_reserve(
    '046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s2',
    '046a36ac-e03c-4590-9257-bd6c9dba9ee8',
    'com.test.terminal.session',
    NULL::bigint,
    60,
    2
  )->>'ok')::boolean,
  true,
  'second session reserves'
);

SELECT is(
  (public.terminal_session_reserve(
    '046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s3',
    '046a36ac-e03c-4590-9257-bd6c9dba9ee8',
    'com.test.terminal.session',
    NULL::bigint,
    60,
    2
  )->>'error'),
  'concurrency_limit',
  'third session hits concurrency cap'
);

SELECT ok(
  public.terminal_session_finish(
    '046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s1',
    'test'
  ) >= 1,
  'finish bills at least one minute'
);

SELECT is(
  (SELECT status FROM public.terminal_sessions
   WHERE session_key = '046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s1'),
  'ended',
  'finished session is ended'
);

SELECT ok(
  (SELECT billed_minutes FROM public.terminal_sessions
   WHERE session_key = '046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s1') >= 1,
  'billed_minutes persisted'
);

-- Floor billing: 119.7s elapsed is 1 whole minute, not 2.
UPDATE public.terminal_sessions
SET started_at = now() - interval '119.7 seconds'
WHERE session_key = '046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s2';

SELECT is(
  public.terminal_session_finish(
    '046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s2',
    'test',
    now()
  ),
  1,
  'finish floors 119.7s to 1 billed minute'
);

SELECT is(
  (public.terminal_session_reserve(
    '046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s4',
    '046a36ac-e03c-4590-9257-bd6c9dba9ee8',
    'com.test.terminal.session',
    NULL::bigint,
    60,
    2
  )->>'ok')::boolean,
  true,
  'fourth session reserves after earlier sessions end'
);

UPDATE public.terminal_sessions
SET started_at = now() - interval '59 seconds'
WHERE session_key = '046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s4';

SELECT is(
  public.terminal_session_finish(
    '046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s4',
    'test',
    now()
  ),
  1,
  'finish bills the 1 minute minimum for 59s'
);

-- Retried finish: p_ended_at (original teardown time) drives ended_at and billing, not now().
INSERT INTO public.terminal_sessions (session_key, owner_org, app_id, status, started_at)
VALUES
  ('046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s5', '046a36ac-e03c-4590-9257-bd6c9dba9ee8', 'com.test.terminal.session', 'active', now() - interval '50 minutes'),
  ('046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s6', '046a36ac-e03c-4590-9257-bd6c9dba9ee8', 'com.test.terminal.session', 'active', now() - interval '10 minutes'),
  ('046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s7', '046a36ac-e03c-4590-9257-bd6c9dba9ee8', 'com.test.terminal.session', 'active', now() - interval '10 minutes');

SELECT is(
  public.terminal_session_finish('046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s5', 'client_end', now() - interval '45 minutes'),
  5,
  'finish with an earlier p_ended_at bills from that time, not now()'
);

SELECT is(
  (SELECT ended_at FROM public.terminal_sessions WHERE session_key = '046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s5'),
  now() - interval '45 minutes',
  'finish with p_ended_at records ended_at at the original teardown time'
);

SELECT is(
  public.terminal_session_finish('046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s6', 'client_end', now() + interval '1 hour'),
  10,
  'p_ended_at after now() is clamped to now()'
);

SELECT is(
  public.terminal_session_finish('046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s7', 'client_end', now() - interval '20 minutes'),
  1,
  'p_ended_at before started_at is clamped to started_at (1 minute minimum)'
);

SELECT is(
  (SELECT ended_at FROM public.terminal_sessions WHERE session_key = '046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s7'),
  now() - interval '10 minutes',
  'p_ended_at before started_at records ended_at = started_at'
);

-- Reservation returns DB started_at so the DO clock matches the DB expiry.
CREATE TEMP TABLE terminal_s8_reserve ON COMMIT DROP AS
SELECT public.terminal_session_reserve(
  '046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s8',
  '046a36ac-e03c-4590-9257-bd6c9dba9ee8',
  'com.test.terminal.session',
  NULL::bigint,
  60,
  2
) AS result;

SELECT is(
  (SELECT (result->>'started_at_ms')::bigint FROM terminal_s8_reserve),
  (SELECT floor(extract(epoch FROM started_at) * 1000)::bigint
   FROM public.terminal_sessions WHERE session_key = '046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s8'),
  'reserve returns started_at_ms of the created session'
);

UPDATE public.terminal_sessions
SET started_at = now() - interval '7 minutes'
WHERE session_key = '046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s8';

SELECT is(
  (public.terminal_session_reserve(
    '046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s8',
    '046a36ac-e03c-4590-9257-bd6c9dba9ee8',
    'com.test.terminal.session',
    NULL::bigint,
    60,
    2
  )->>'started_at_ms')::bigint,
  floor(extract(epoch FROM now() - interval '7 minutes') * 1000)::bigint,
  'reused reserve returns the original started_at_ms'
);

-- A reused reservation returns the key it was made with, so only that key can take over a
-- session whose first arm was lost.
UPDATE public.terminal_sessions
SET apikey_id = (SELECT min(id) FROM public.apikeys)
WHERE session_key = '046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s8';

SELECT is(
  (public.terminal_session_reserve(
    '046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s8',
    '046a36ac-e03c-4590-9257-bd6c9dba9ee8',
    'com.test.terminal.session',
    NULL::bigint,
    60,
    2
  )->>'apikey_id')::bigint,
  (SELECT min(id) FROM public.apikeys),
  'reused reserve returns the apikey_id the reservation was made with'
);

SELECT is(
  public.terminal_session_finish('046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:never-reserved', 'client_end'),
  NULL::integer,
  'finish returns NULL for a key with no session'
);

-- Single-use WebSocket connect token.
SELECT is(
  public.terminal_session_set_ws_token('046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s8', 'hash-one', 300),
  true,
  'set_ws_token stores a token on an active session'
);

SELECT is(
  public.terminal_session_consume_ws_token('046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s8', 'hash-wrong'),
  NULL::bigint,
  'consume_ws_token rejects a wrong hash'
);

SELECT is(
  public.terminal_session_consume_ws_token('046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s8', 'hash-one'),
  (SELECT floor(extract(epoch FROM started_at) * 1000)::bigint FROM public.terminal_sessions WHERE session_key = '046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s8'),
  'consume_ws_token accepts the stored hash once and returns the session start'
);

SELECT is(
  public.terminal_session_consume_ws_token('046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s8', 'hash-one'),
  NULL::bigint,
  'consume_ws_token rejects a replay of the same hash'
);

SELECT is(
  public.terminal_session_set_ws_token('046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s8', 'hash-two', 300),
  true,
  'set_ws_token stores a second token'
);

UPDATE public.terminal_sessions
SET ws_connect_token_expires_at = now() - interval '1 second'
WHERE session_key = '046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s8';

SELECT is(
  public.terminal_session_consume_ws_token('046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s8', 'hash-two'),
  NULL::bigint,
  'consume_ws_token rejects an expired token'
);

-- The plan sets the session length: a Maker session gets 60 minutes under a 120 ceiling.
SELECT is(
  (public.terminal_session_reserve(
    '046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:plan-length',
    '046a36ac-e03c-4590-9257-bd6c9dba9ee8',
    'com.test.terminal.session',
    NULL::bigint,
    120,
    10
  )->>'max_duration_minutes')::integer,
  60,
  'reserve uses the plan session length and returns it'
);

SELECT is(
  (SELECT max_duration_minutes FROM public.terminal_sessions
   WHERE session_key = '046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:plan-length'),
  60,
  'the reserved row stores the plan session length'
);

SELECT public.terminal_session_finish('046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:plan-length', 'test');

-- Usage is the billed minutes of ended sessions, in seconds.
SELECT is(
  public.get_org_terminal_time_unit('046a36ac-e03c-4590-9257-bd6c9dba9ee8', now() - interval '1 day', now() + interval '1 day'),
  (SELECT SUM(billed_minutes)::bigint * 60 FROM public.terminal_sessions
   WHERE owner_org = '046a36ac-e03c-4590-9257-bd6c9dba9ee8' AND status = 'ended'),
  'get_org_terminal_time_unit sums billed minutes of ended sessions in seconds'
);

-- A completed reservation can release its slot before the finish reaches Postgres.
INSERT INTO public.terminal_sessions (session_key, owner_org, app_id, status, started_at, max_duration_minutes)
VALUES ('pending-finish-test', '046a36ac-e03c-4590-9257-bd6c9dba9ee8', 'com.test.terminal.session', 'active', now() - interval '61 minutes', 60);
SELECT is(
  (public.terminal_org_limits('046a36ac-e03c-4590-9257-bd6c9dba9ee8')->>'used_seconds')::bigint,
  (SELECT COALESCE(SUM(billed_minutes), 0)::bigint * 60 + 3600 FROM public.terminal_sessions
   WHERE owner_org = '046a36ac-e03c-4590-9257-bd6c9dba9ee8' AND status = 'ended'
     AND billed_at >= (SELECT cycle_start FROM public.get_org_billing_cycle('046a36ac-e03c-4590-9257-bd6c9dba9ee8'))),
  'expired unfinished reservation counts toward admission usage'
);
UPDATE public.terminal_sessions SET started_at = now() - interval '8 days' WHERE session_key = 'pending-finish-test';
SELECT is(
  (public.terminal_org_limits('046a36ac-e03c-4590-9257-bd6c9dba9ee8')->>'used_seconds')::bigint,
  (SELECT COALESCE(SUM(billed_minutes), 0)::bigint * 60 FROM public.terminal_sessions
   WHERE owner_org = '046a36ac-e03c-4590-9257-bd6c9dba9ee8' AND status = 'ended'
     AND billed_at >= (SELECT cycle_start FROM public.get_org_billing_cycle('046a36ac-e03c-4590-9257-bd6c9dba9ee8'))),
  'unfinished reservation beyond the retry window releases its usage'
);
DELETE FROM public.terminal_sessions WHERE session_key = 'pending-finish-test';

-- Included minutes used up and no credits: no new session.
UPDATE public.plans SET terminal_time_unit = 60 WHERE name = 'Maker';

SELECT is(
  public.terminal_session_reserve(
    '046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:over',
    '046a36ac-e03c-4590-9257-bd6c9dba9ee8',
    'com.test.terminal.session',
    NULL::bigint,
    120,
    10
  )->>'error',
  'terminal_time_exceeded',
  'reserve refuses a new session past the included minutes without credits'
);

SELECT is(
  public.terminal_session_reserve(
    '046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s8',
    '046a36ac-e03c-4590-9257-bd6c9dba9ee8',
    'com.test.terminal.session',
    NULL::bigint,
    120,
    10
  )->>'reused',
  'true',
  'a running session is still reused past the included minutes'
);

-- With usage credits, minutes past the plan are allowed (charged from credits).
INSERT INTO public.usage_credit_grants (org_id, credits_total, credits_consumed, granted_at, expires_at, source)
VALUES ('046a36ac-e03c-4590-9257-bd6c9dba9ee8', 20, 0, now(), now() + interval '1 year', 'manual');

SELECT is(
  (public.terminal_session_reserve(
    '046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:over',
    '046a36ac-e03c-4590-9257-bd6c9dba9ee8',
    'com.test.terminal.session',
    NULL::bigint,
    120,
    10
  )->>'ok')::boolean,
  true,
  'reserve allows a new session past the included minutes with credits'
);

SELECT public.terminal_session_finish('046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:over', 'test');
SELECT ok(EXISTS (
  SELECT 1 FROM public.usage_overage_events e JOIN public.terminal_sessions t ON t.owner_org = e.org_id
  WHERE t.session_key = '046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:over'
    AND e.metric = 'terminal_time' AND e.credits_debited > 0
    AND t.billed_at::date >= e.billing_cycle_start
    AND t.billed_at::date < e.billing_cycle_end
), 'finish records the cycle debit before commit');
CREATE TEMP TABLE terminal_credit_before_retry AS SELECT SUM(credits_consumed) AS consumed
FROM public.usage_credit_grants WHERE org_id = '046a36ac-e03c-4590-9257-bd6c9dba9ee8';
SELECT public.terminal_session_finish('046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:over', 'test');
SELECT is((SELECT SUM(credits_consumed) FROM public.usage_credit_grants WHERE org_id = '046a36ac-e03c-4590-9257-bd6c9dba9ee8'),
  (SELECT consumed FROM terminal_credit_before_retry), 'replaying the finish does not debit credits again');
DELETE FROM public.usage_credit_grants WHERE org_id = '046a36ac-e03c-4590-9257-bd6c9dba9ee8';
UPDATE public.plans SET terminal_time_unit = 1000 * 60 WHERE name = 'Maker';

-- Terminal overage is a credit metric priced at $0.01 per minute.
SELECT is(
  (SELECT jsonb_build_object('price', price_per_unit, 'factor', unit_factor)
   FROM public.capgo_credits_steps WHERE type = 'terminal_time' AND org_id IS NULL),
  jsonb_build_object('price', 0.01, 'factor', 60),
  'terminal_time credit step is $0.01 per minute'
);

-- An ended session key cannot be reserved again.
SELECT is(
  public.terminal_session_reserve(
    '046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s1',
    '046a36ac-e03c-4590-9257-bd6c9dba9ee8',
    'com.test.terminal.session',
    NULL::bigint,
    60,
    2
  )->>'error',
  'session_ended',
  'reserve of an ended session key returns session_ended'
);

-- A key whose session is still active but past max_duration_minutes cannot be reserved again.
SELECT public.terminal_session_reserve(
  '046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s9',
  '046a36ac-e03c-4590-9257-bd6c9dba9ee8',
  'com.test.terminal.session',
  NULL::bigint,
  60,
  100
);

UPDATE public.terminal_sessions
SET started_at = now() - interval '2 hours'
WHERE session_key = '046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s9';

SELECT is(
  public.terminal_session_reserve(
    '046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s9',
    '046a36ac-e03c-4590-9257-bd6c9dba9ee8',
    'com.test.terminal.session',
    NULL::bigint,
    60,
    100
  )->>'error',
  'session_ended',
  'reserve of an active but expired session key returns session_ended'
);

-- A non-reusable key reports session_ended even when the org quota is full.
SELECT is(
  public.terminal_session_reserve(
    '046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s1',
    '046a36ac-e03c-4590-9257-bd6c9dba9ee8',
    'com.test.terminal.session',
    NULL::bigint,
    60,
    0
  )->>'error',
  'session_ended',
  'ended session key returns session_ended before the concurrency check'
);

-- A connect token cannot be issued for a session past its max duration.
SELECT is(
  public.terminal_session_set_ws_token('046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s9', 'hash-late', 300),
  false,
  'set_ws_token rejects an expired session'
);

-- The quota is evaluated at the time passed in (sampled once after the org lock):
-- a session 1 second before its max duration counts, one at its max duration does not.
-- In an org with no other session, so only this row can count at the sampled times.
INSERT INTO public.terminal_sessions (session_key, owner_org, app_id, status, started_at, max_duration_minutes)
VALUES (
  '34a8c55d-2d0f-4652-a43f-684c7a9403ac:com.test.terminal.session:boundary',
  '34a8c55d-2d0f-4652-a43f-684c7a9403ac',
  'com.test.terminal.session',
  'active',
  '2030-01-01 00:00:00+00',
  60
);

SELECT is(
  public.terminal_count_active_sessions('34a8c55d-2d0f-4652-a43f-684c7a9403ac', '2030-01-01 00:59:59+00'),
  1,
  'count includes a session 1 second before its max duration at the sampled time'
);

SELECT is(
  public.terminal_count_active_sessions('34a8c55d-2d0f-4652-a43f-684c7a9403ac', '2030-01-01 01:00:00+00'),
  0,
  'count excludes a session at its max duration at the sampled time'
);

-- With a large history of active rows the count scans only the last 120 minutes of the
-- (owner_org, started_at) index.
INSERT INTO public.terminal_sessions (session_key, owner_org, app_id, status, started_at, max_duration_minutes)
SELECT
  '046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:old' || g,
  '046a36ac-e03c-4590-9257-bd6c9dba9ee8',
  'com.test.terminal.session',
  'active',
  -- Fixed cutoff (the EXPLAIN below uses the same instant), so the rows never drift into its window.
  '2026-12-03 00:00:00+00'::timestamptz - interval '2 days' - make_interval(secs => g),
  60
FROM generate_series(1, 5000) AS g;
ANALYZE public.terminal_sessions;

-- The function is SECURITY DEFINER (never inlined), so check the plan of its query
-- with a fixed time, as the function receives it. The copy must stay the function's
-- query: this fails if the function loses the started_at lower bound.
SELECT ok(
  (SELECT pg_catalog.strpos(p.prosrc, 'AND started_at > p_now - interval ''120 minutes''') > 0
   FROM pg_catalog.pg_proc p
   WHERE p.oid = 'public.terminal_count_active_sessions(uuid, timestamptz)'::regprocedure),
  'terminal_count_active_sessions still bounds started_at like the EXPLAIN copy below'
);

CREATE TEMP TABLE terminal_count_plan (line text);
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN EXPLAIN
    SELECT COUNT(*)::integer
    FROM public.terminal_sessions
    WHERE owner_org = '046a36ac-e03c-4590-9257-bd6c9dba9ee8'
      AND status = 'active'
      AND started_at > '2026-12-03 00:00:00+00'::timestamptz - interval '120 minutes'
      AND started_at + make_interval(mins => max_duration_minutes) > '2026-12-03 00:00:00+00'::timestamptz
  LOOP
    INSERT INTO terminal_count_plan VALUES (r."QUERY PLAN");
  END LOOP;
END;
$$;

SELECT ok(
  EXISTS (
    SELECT 1 FROM terminal_count_plan
    WHERE line LIKE '%Index Cond:%started_at >%'
  ),
  'count bounds started_at as an index condition with a large history'
);

SELECT tests.authenticate_as('test_user');

SELECT throws_ok(
  $$ SELECT * FROM public.terminal_sessions $$,
  '42501',
  NULL,
  'authenticated cannot read terminal_sessions'
);

SELECT tests.authenticate_as_service_role();

-- A finish retried after a cycle rollover bills to the teardown time but counts in the
-- cycle where it was recorded (billed_at), whose overage is still applied.
SELECT ok(
  (SELECT billed_at > ended_at FROM public.terminal_sessions
   WHERE session_key = '046a36ac-e03c-4590-9257-bd6c9dba9ee8:com.test.terminal.session:s5'),
  'a finish with an earlier p_ended_at records billed_at at the finish, after ended_at'
);

-- An expired connect token is refused and stays unconsumed.
INSERT INTO public.terminal_sessions (session_key, owner_org, app_id, status, started_at, ws_connect_token_hash, ws_connect_token_expires_at)
VALUES (
  '34a8c55d-2d0f-4652-a43f-684c7a9403ac:com.test.terminal.session:token',
  '34a8c55d-2d0f-4652-a43f-684c7a9403ac',
  'com.test.terminal.session',
  'active',
  now(),
  'hash-expired',
  clock_timestamp() - interval '1 second'
);

SELECT is(
  public.terminal_session_consume_ws_token('34a8c55d-2d0f-4652-a43f-684c7a9403ac:com.test.terminal.session:token', 'hash-expired'),
  NULL::bigint,
  'consume_ws_token refuses a token past its expiry'
);

UPDATE public.terminal_sessions
SET ws_connect_token_hash = 'hash-ok', ws_connect_token_expires_at = clock_timestamp() + interval '5 minutes'
WHERE session_key = '34a8c55d-2d0f-4652-a43f-684c7a9403ac:com.test.terminal.session:token';

SELECT ok(
  public.terminal_session_consume_ws_token('34a8c55d-2d0f-4652-a43f-684c7a9403ac:com.test.terminal.session:token', 'hash-ok') IS NOT NULL,
  'consume_ws_token accepts a live token once'
);

SELECT is(
  public.terminal_session_consume_ws_token('34a8c55d-2d0f-4652-a43f-684c7a9403ac:com.test.terminal.session:token', 'hash-ok'),
  NULL::bigint,
  'consume_ws_token refuses the same token a second time'
);

-- Minutes of an app that no longer exists stay billed to the session's org: the stats
-- cron refreshes that org directly.
INSERT INTO public.terminal_sessions (session_key, owner_org, app_id, status, started_at, ended_at, billed_at, billed_minutes)
VALUES (
  '34a8c55d-2d0f-4652-a43f-684c7a9403ac:com.test.terminal.deleted:gone',
  '34a8c55d-2d0f-4652-a43f-684c7a9403ac',
  'com.test.terminal.deleted',
  'ended',
  now() - interval '10 minutes',
  now() - interval '5 minutes',
  now() - interval '5 minutes',
  5
);
-- The cron and its queue run as postgres.
RESET ROLE;
DELETE FROM pgmq.q_cron_stat_org WHERE message->'payload'->>'orgId' = '34a8c55d-2d0f-4652-a43f-684c7a9403ac';
DELETE FROM public.org_stats_refresh_state WHERE org_id = '34a8c55d-2d0f-4652-a43f-684c7a9403ac';
SELECT public.process_cron_stats_jobs();

SELECT ok(
  EXISTS (
    SELECT 1 FROM pgmq.q_cron_stat_org
    WHERE message->'payload'->>'orgId' = '34a8c55d-2d0f-4652-a43f-684c7a9403ac'
  ),
  'stats cron queues an org job for terminal minutes of an app that no longer exists'
);

-- A trial with an unmapped product can reserve against credits; finish must debit that same cycle.
-- Model a legacy mapping; new product assignments are validated on write.
ALTER TABLE public.stripe_info DISABLE TRIGGER validate_stripe_info_product_id;
UPDATE public.stripe_info SET status = NULL, product_id = 'unmapped_trial_fixture', trial_at = now() + interval '7 days'
WHERE customer_id = (SELECT customer_id FROM public.orgs WHERE id = '046a36ac-e03c-4590-9257-bd6c9dba9ee8');
ALTER TABLE public.stripe_info ENABLE TRIGGER validate_stripe_info_product_id;
INSERT INTO public.usage_credit_grants (org_id, credits_total, credits_consumed, granted_at, expires_at, source)
VALUES ('046a36ac-e03c-4590-9257-bd6c9dba9ee8', 20, 0, now(), now() + interval '1 year', 'manual');
UPDATE public.terminal_sessions SET status = 'ended' WHERE owner_org = '046a36ac-e03c-4590-9257-bd6c9dba9ee8' AND status = 'active';
SELECT is((public.terminal_session_reserve('trial-credits-only', '046a36ac-e03c-4590-9257-bd6c9dba9ee8',
  'com.test.terminal.session', NULL::bigint, 120, 10)->>'ok')::boolean, true, 'trial with credits and no matching plan can reserve');
UPDATE public.terminal_sessions SET started_at = now() - interval '20 minutes' WHERE session_key = 'trial-credits-only';
SELECT public.terminal_session_finish('trial-credits-only', 'test');
SELECT ok(EXISTS (SELECT 1 FROM public.usage_credit_grants WHERE org_id = '046a36ac-e03c-4590-9257-bd6c9dba9ee8'
  AND credits_consumed > 0), 'finish debits credits for a trial without a matching plan');

SELECT is((public.terminal_session_reserve('trial-credits-spent', '046a36ac-e03c-4590-9257-bd6c9dba9ee8',
  'com.test.terminal.session', NULL::bigint, 120, 10)->>'ok')::boolean, true, 'second session reserves before credits run out');
UPDATE public.usage_credit_grants SET credits_consumed = credits_total WHERE org_id = '046a36ac-e03c-4590-9257-bd6c9dba9ee8';
UPDATE public.terminal_sessions SET started_at = now() - interval '20 minutes' WHERE session_key = 'trial-credits-spent';
SELECT public.terminal_session_finish('trial-credits-spent', 'test');
CREATE TEMP TABLE terminal_unpaid_events AS
SELECT id, overage_amount, credits_debited FROM public.usage_overage_events
WHERE org_id = '046a36ac-e03c-4590-9257-bd6c9dba9ee8' AND metric = 'terminal_time';
SELECT ok(EXISTS (SELECT 1 FROM public.usage_overage_events e JOIN public.terminal_sessions t ON t.owner_org = e.org_id
  WHERE t.session_key = 'trial-credits-spent' AND e.metric = 'terminal_time'
    AND e.credits_estimated > e.credits_debited AND t.billed_at::date >= e.billing_cycle_start
    AND t.billed_at::date < e.billing_cycle_end AND e.overage_amount = (
      SELECT SUM(s.billed_minutes) * 60 FROM public.terminal_sessions s WHERE s.owner_org = e.org_id
        AND s.billed_at >= (SELECT cycle_start FROM public.get_org_billing_cycle(e.org_id))
        AND s.billed_at < (SELECT cycle_end FROM public.get_org_billing_cycle(e.org_id))
    )), 'finish records cumulative unpaid usage against the billed cycle after credits run out');
SELECT public.terminal_session_finish('trial-credits-spent', 'test');
SELECT set_eq('SELECT id, overage_amount, credits_debited FROM terminal_unpaid_events',
  $$SELECT id, overage_amount, credits_debited FROM public.usage_overage_events
    WHERE org_id = '046a36ac-e03c-4590-9257-bd6c9dba9ee8' AND metric = 'terminal_time'$$,
  'replaying the finish preserves the same ledger records');

SELECT * FROM finish();
ROLLBACK;