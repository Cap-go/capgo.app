-- Backfill of orgs.created_via_apikey_rbac_id (migration 20261231186700).
BEGIN;

SELECT plan(35);

SELECT tests.authenticate_as_service_role();
SELECT tests.create_supabase_user('backfill_key_creator', 'backfill_key_creator@test.local');
SELECT tests.create_supabase_user('backfill_key_other', 'backfill_key_other@test.local');

INSERT INTO public.users (id, email, created_at, updated_at)
VALUES
  (tests.get_supabase_uid('backfill_key_creator'), 'backfill_key_creator@test.local', pg_catalog.now(), pg_catalog.now()),
  (tests.get_supabase_uid('backfill_key_other'), 'backfill_key_other@test.local', pg_catalog.now(), pg_catalog.now())
ON CONFLICT (id) DO NOTHING;

CREATE FUNCTION pg_temp.org_id(p_case integer) RETURNS uuid LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT ('13500000-0000-4000-8000-0000000000' || pg_catalog.lpad(p_case::text, 2, '0'))::uuid
$$;
CREATE FUNCTION pg_temp.key_id(p_case integer) RETURNS uuid LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT ('13500000-0000-4000-8000-0000000001' || pg_catalog.lpad(p_case::text, 2, '0'))::uuid
$$;

-- One org and one key per case; the comments name what differs from a match.
CREATE TEMP TABLE cases (
  n integer PRIMARY KEY,
  key_owner text NOT NULL DEFAULT 'backfill_key_creator',
  has_key boolean NOT NULL DEFAULT true,
  key_expires_at timestamptz DEFAULT pg_catalog.now() + interval '7 days',
  binding_expires_at timestamptz,
  granted_after interval NOT NULL DEFAULT interval '0',
  reason text NOT NULL DEFAULT 'Auto-granted to API key on org creation',
  role_name text NOT NULL DEFAULT public.rbac_role_org_super_admin(),
  is_direct boolean NOT NULL DEFAULT true
) ON COMMIT DROP;

INSERT INTO cases (n) VALUES
  (1), -- match
  (2), -- a second bootstrap binding is added below
  (6); -- column already set below
INSERT INTO cases (n, key_owner) VALUES (3, 'backfill_key_other');
INSERT INTO cases (n, granted_after) VALUES (4, interval '1 hour'), (13, interval '1 microsecond');
INSERT INTO cases (n, has_key) VALUES (5, false);
INSERT INTO cases (n, reason) VALUES (7, 'Granted by an admin');
INSERT INTO cases (n, key_expires_at) VALUES
  (8, NULL), -- the org requires an expiry
  (9, pg_catalog.now() + interval '90 days'), -- the org allows 30 days
  (10, pg_catalog.now() - interval '1 day'), -- match, key already expired
  (14, NULL); -- match, key without expiry
INSERT INTO cases (n, binding_expires_at) VALUES
  (15, pg_catalog.now() + interval '2 days'), -- match, binding ends before the key
  (16, pg_catalog.now() + interval '30 days'), -- match, binding ends after the key
  (17, pg_catalog.now() - interval '2 days'); -- match, binding already expired
INSERT INTO cases (n, key_expires_at, binding_expires_at) VALUES
  (18, NULL, pg_catalog.now() + interval '3 days'); -- match, only the binding ends
INSERT INTO cases (n, role_name) VALUES (11, public.rbac_role_org_admin());
INSERT INTO cases (n, is_direct) VALUES (12, false);

INSERT INTO public.orgs (id, created_by, name, management_email, created_at)
SELECT pg_temp.org_id(n), tests.get_supabase_uid('backfill_key_creator'), 'Backfill case ' || n, 'backfill-case@test.local', '2026-01-02 03:04:05.678901+00'
FROM cases;

INSERT INTO public.apikeys (user_id, key, name, rbac_id, expires_at)
SELECT tests.get_supabase_uid(key_owner), pg_catalog.gen_random_uuid()::text, 'Backfill case ' || n, pg_temp.key_id(n), key_expires_at
FROM cases
WHERE has_key;

INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by, granted_at, expires_at, reason, is_direct)
SELECT
  public.rbac_principal_apikey(), pg_temp.key_id(cases.n), roles.id, public.rbac_scope_org(), pg_temp.org_id(cases.n),
  tests.get_supabase_uid('backfill_key_creator'), '2026-01-02 03:04:05.678901+00'::timestamptz + cases.granted_after, cases.binding_expires_at, cases.reason, cases.is_direct
FROM cases
INNER JOIN public.roles AS roles ON roles.name = cases.role_name AND roles.scope_type = public.rbac_scope_org();

-- Case 2: the key of case 1 also has a bootstrap binding on this org.
INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by, granted_at, reason, is_direct)
SELECT principal_type, pg_temp.key_id(1), role_id, scope_type, org_id, granted_by, granted_at, reason, is_direct
FROM public.role_bindings
WHERE org_id = pg_temp.org_id(2) AND principal_id = pg_temp.key_id(2);

UPDATE public.orgs SET created_via_apikey_rbac_id = pg_temp.key_id(1) WHERE id = pg_temp.org_id(6);
UPDATE public.orgs SET require_apikey_expiration = true WHERE id = pg_temp.org_id(8);
UPDATE public.orgs SET max_apikey_expiration_days = 30 WHERE id = pg_temp.org_id(9);

CREATE FUNCTION pg_temp.stamp(p_case integer) RETURNS uuid LANGUAGE sql SET search_path = '' AS $$
  SELECT created_via_apikey_rbac_id FROM public.orgs WHERE id = ('13500000-0000-4000-8000-0000000000' || pg_catalog.lpad(p_case::text, 2, '0'))::uuid
$$;
CREATE FUNCTION pg_temp.binding_expiry(p_case integer) RETURNS timestamptz LANGUAGE sql SET search_path = '' AS $$
  SELECT expires_at FROM public.role_bindings
  WHERE org_id = ('13500000-0000-4000-8000-0000000000' || pg_catalog.lpad(p_case::text, 2, '0'))::uuid
    AND principal_id = ('13500000-0000-4000-8000-0000000001' || pg_catalog.lpad(p_case::text, 2, '0'))::uuid
$$;

SELECT ok(public.apikey_has_current_org_create_capability(pg_temp.key_id(14)), 'before the backfill the bootstrap binding counts for org.create');

CREATE TEMP TABLE bindings_before ON COMMIT DROP AS
SELECT * FROM public.role_bindings WHERE org_id IN (SELECT pg_temp.org_id(n) FROM cases);

-- Run it like a migration: session user postgres, no role, no claims.
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);
SELECT set_config('request.jwt.claim.role', '', true);
SELECT set_config('request.jwt.claim.sub', '', true);
SELECT is(public.current_request_role(), 'none', 'the backfill runs without a request role');

DO $backfill$
DECLARE
  v_principals uuid[];
  v_orgs uuid[];
BEGIN
  SELECT
    pg_catalog.array_agg(DISTINCT rb.principal_id),
    pg_catalog.array_agg(DISTINCT rb.org_id)
  INTO v_principals, v_orgs
  FROM public.role_bindings AS rb
  INNER JOIN public.orgs AS o ON o.id = rb.org_id
  WHERE rb.principal_type = public.rbac_principal_apikey()
    AND rb.scope_type = public.rbac_scope_org()
    AND rb.is_direct = true
    AND rb.reason = 'Auto-granted to API key on org creation'
    AND rb.granted_at = o.created_at
    AND o.created_via_apikey_rbac_id IS NULL;

  -- Usual lock order: API-key principals, then orgs, each in UUID order.
  PERFORM public.lock_rbac_apikey_principals(v_principals);
  PERFORM public.lock_rbac_orgs(ids.org_id)
  FROM (
    SELECT locked.org_id
    FROM pg_catalog.unnest(v_orgs) AS locked (org_id)
    ORDER BY locked.org_id
  ) AS ids;

  -- Read again under the locks.
  WITH bootstrap AS (
    SELECT
      rb.id AS binding_id,
      rb.org_id,
      rb.principal_id,
      rb.granted_at,
      pg_catalog.count(*) OVER (PARTITION BY rb.org_id) AS org_bootstrap_count
    FROM public.role_bindings AS rb
    INNER JOIN public.roles AS r ON r.id = rb.role_id
    WHERE rb.org_id = ANY(v_orgs)
      AND rb.principal_type = public.rbac_principal_apikey()
      AND rb.scope_type = public.rbac_scope_org()
      AND rb.is_direct = true
      AND rb.reason = 'Auto-granted to API key on org creation'
      AND r.scope_type = public.rbac_scope_org()
      AND r.name = public.rbac_role_org_super_admin()
  ),
  stamped AS (
    UPDATE public.orgs AS o
    SET created_via_apikey_rbac_id = b.principal_id
    FROM bootstrap AS b
    INNER JOIN public.apikeys AS ak ON ak.rbac_id = b.principal_id
    WHERE o.id = b.org_id
      AND b.org_bootstrap_count = 1
      AND b.principal_id = ANY(v_principals)
      AND ak.user_id = o.created_by
      AND b.granted_at = o.created_at
      AND o.created_via_apikey_rbac_id IS NULL
    RETURNING
      b.binding_id,
      ak.expires_at AS key_expires_at,
      o.require_apikey_expiration,
      o.max_apikey_expiration_days
  )
  UPDATE public.role_bindings AS rb
  SET expires_at = LEAST(rb.expires_at, s.key_expires_at)
  FROM stamped AS s
  WHERE rb.id = s.binding_id
    -- LEAST ignores NULL (no end): an expiry already set never moves later or goes away.
    AND rb.expires_at IS DISTINCT FROM LEAST(rb.expires_at, s.key_expires_at)
    -- role_bindings_enforce_apikey_expiration_policy rejects these keys.
    AND NOT (s.require_apikey_expiration AND s.key_expires_at IS NULL)
    AND NOT COALESCE(
      s.key_expires_at > pg_catalog.clock_timestamp() + pg_catalog.make_interval(days => s.max_apikey_expiration_days),
      false
    );
END;
$backfill$;

SELECT is(pg_temp.stamp(1), pg_temp.key_id(1), 'a matching org records its creating key');
SELECT is(pg_temp.binding_expiry(1), pg_catalog.now() + interval '7 days', 'its bootstrap binding gets the expiry of the key');
SELECT is(pg_temp.stamp(14), pg_temp.key_id(14), 'an org created by a key without expiry records that key');
SELECT is(pg_temp.binding_expiry(14), NULL::timestamptz, 'a key without expiry keeps a binding without expiry');
SELECT ok(NOT public.apikey_has_current_org_create_capability(pg_temp.key_id(14)), 'after the backfill the bootstrap binding no longer counts for org.create');

SELECT is(pg_temp.stamp(2), NULL::uuid, 'an org with two bootstrap bindings is left alone');
SELECT is(pg_temp.stamp(3), NULL::uuid, 'an org whose creator does not own the key is left alone');
SELECT is(pg_temp.stamp(4), NULL::uuid, 'a binding granted an hour after creation is left alone');
SELECT is(pg_temp.stamp(13), NULL::uuid, 'a binding granted in another transaction is left alone');
SELECT is(pg_temp.stamp(5), NULL::uuid, 'an org whose key row is missing is left alone');
SELECT is(pg_temp.stamp(6), pg_temp.key_id(1), 'a column that is already set is kept');
SELECT is(pg_temp.stamp(7), NULL::uuid, 'a binding with another reason is left alone');
SELECT is(pg_temp.stamp(11), NULL::uuid, 'a binding with another role is left alone');
SELECT is(pg_temp.stamp(12), NULL::uuid, 'an indirect binding is left alone');

SELECT is(pg_temp.stamp(8), pg_temp.key_id(8), 'an org that requires an expiry still records a key without one');
SELECT is(pg_temp.stamp(9), pg_temp.key_id(9), 'an org with a maximum expiry still records a key beyond it');

SELECT is(pg_temp.stamp(10), pg_temp.key_id(10), 'an org created by a now expired key records that key');
SELECT is(pg_temp.binding_expiry(10), pg_catalog.now() - interval '1 day', 'the binding of an expired key gets the past expiry of the key');

SELECT is(pg_temp.stamp(15), pg_temp.key_id(15), 'an org whose binding ends before the key records that key');
SELECT is(pg_temp.binding_expiry(15), pg_catalog.now() + interval '2 days', 'a binding that ends before the key keeps its expiry');
SELECT is(pg_temp.stamp(16), pg_temp.key_id(16), 'an org whose binding ends after the key records that key');
SELECT is(pg_temp.binding_expiry(16), pg_catalog.now() + interval '7 days', 'a binding that ends after the key gets the expiry of the key');
SELECT is(pg_temp.stamp(17), pg_temp.key_id(17), 'an org whose binding already expired records that key');
SELECT is(pg_temp.binding_expiry(17), pg_catalog.now() - interval '2 days', 'a binding that already expired stays expired');
SELECT is(pg_temp.stamp(18), pg_temp.key_id(18), 'an org whose binding ends while the key does not records that key');
SELECT is(pg_temp.binding_expiry(18), pg_catalog.now() + interval '3 days', 'a key without expiry does not clear the expiry of the binding');

SELECT results_eq(
  $$SELECT * FROM public.role_bindings WHERE org_id IN (SELECT org_id FROM bindings_before) ORDER BY id$$,
  $$SELECT id, principal_type, principal_id, role_id, scope_type, org_id, app_id, bundle_id, channel_id, granted_by, granted_at,
      CASE
        WHEN principal_id = pg_temp.key_id(1) AND org_id = pg_temp.org_id(1) THEN pg_catalog.now() + interval '7 days'
        WHEN principal_id = pg_temp.key_id(16) THEN pg_catalog.now() + interval '7 days'
        WHEN principal_id = pg_temp.key_id(10) THEN pg_catalog.now() - interval '1 day'
        ELSE expires_at
      END,
      reason, is_direct, parent_binding_id
    FROM bindings_before ORDER BY id$$,
  'no binding is removed and only the expiry of the matching ones changes'
);

UPDATE public.apikeys SET expires_at = pg_catalog.now() + interval '14 days' WHERE rbac_id IN (pg_temp.key_id(1), pg_temp.key_id(9), pg_temp.key_id(10));
SELECT is(pg_temp.binding_expiry(1), pg_catalog.now() + interval '14 days', 'renewing the key renews the backfilled binding');
SELECT is(pg_temp.binding_expiry(10), pg_catalog.now() + interval '14 days', 'renewing an expired key makes its backfilled binding current again');
SELECT is(pg_temp.binding_expiry(9), pg_catalog.now() + interval '14 days', 'a key brought within the org maximum gets its binding aligned');

-- The guard judges the request role, whatever the table grants and policies allow.
SELECT set_config('request.jwt.claim.role', 'anon', true);
SELECT throws_ok(
  $$UPDATE public.orgs SET created_via_apikey_rbac_id = NULL WHERE id = pg_temp.org_id(1)$$,
  '42501', 'ORG_CREATED_VIA_APIKEY_CLIENT_WRITE_DENIED', 'anon cannot clear the backfilled column'
);
SELECT set_config('request.jwt.claim.role', '', true);

INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by, reason, is_direct)
SELECT public.rbac_principal_user(), tests.get_supabase_uid('backfill_key_other'), roles.id, public.rbac_scope_org(), pg_temp.org_id(n),
  tests.get_supabase_uid('backfill_key_creator'), 'pgTAP backfill org admin', true
FROM public.roles AS roles
CROSS JOIN (VALUES (1), (7)) AS targets (n)
WHERE roles.name = public.rbac_role_org_admin() AND roles.scope_type = public.rbac_scope_org();

SELECT tests.authenticate_as('backfill_key_other');
SELECT throws_ok(
  $$UPDATE public.orgs SET created_via_apikey_rbac_id = NULL WHERE id = '13500000-0000-4000-8000-000000000001'$$,
  '42501', 'ORG_CREATED_VIA_APIKEY_CLIENT_WRITE_DENIED', 'an authenticated org admin cannot clear the backfilled column'
);
SELECT throws_ok(
  $$UPDATE public.orgs SET created_via_apikey_rbac_id = '13500000-0000-4000-8000-000000000107' WHERE id = '13500000-0000-4000-8000-000000000007'$$,
  '42501', 'ORG_CREATED_VIA_APIKEY_CLIENT_WRITE_DENIED', 'an authenticated org admin cannot set the column on an org left alone'
);

SELECT * FROM finish();

ROLLBACK;
