-- Verifies idx_deleted_account_email, STABLE SQL NOT EXISTS rewrite of
-- public.is_not_deleted(character varying), exact edge-case semantics,
-- authenticated public.users RLS enforcement, and index-backed query plans.
BEGIN;

SELECT plan(22);

-- 1. Index presence and validity.
SELECT has_index(
  'public',
  'deleted_account',
  'idx_deleted_account_email',
  ARRAY['email'],
  'deleted_account has a leading btree index on email'
);

SELECT ok(
  EXISTS (
    SELECT 1
    FROM pg_catalog.pg_index AS i
    JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'idx_deleted_account_email'
      AND i.indisvalid
  ),
  'idx_deleted_account_email is valid'
);

-- 2. Function metadata, volatility, security, and grants.
SELECT is(
  (SELECT provolatile::text || ':' || proparallel::text || ':' || proisstrict::text || ':' || prosecdef::text || ':' || l.lanname
   FROM pg_catalog.pg_proc AS p
   JOIN pg_catalog.pg_language AS l ON l.oid = p.prolang
   WHERE p.oid = 'public.is_not_deleted(character varying)'::regprocedure),
  's:s:false:true:sql',
  'is_not_deleted is STABLE PARALLEL SAFE non-STRICT SECURITY DEFINER SQL'
);

SELECT is(
  (SELECT proconfig FROM pg_catalog.pg_proc WHERE oid = 'public.is_not_deleted(character varying)'::regprocedure),
  ARRAY['search_path=""']::text[],
  'is_not_deleted keeps an empty search_path'
);

SELECT is(
  (SELECT pg_catalog.pg_get_userbyid(proowner)::text
   FROM pg_catalog.pg_proc
   WHERE oid = 'public.is_not_deleted(character varying)'::regprocedure),
  'postgres',
  'is_not_deleted stays owned by postgres'
);

SELECT ok(
  (SELECT prosrc ILIKE '%NOT EXISTS%' AND prosrc NOT ILIKE '%count(%'
   FROM pg_catalog.pg_proc
   WHERE oid = 'public.is_not_deleted(character varying)'::regprocedure),
  'is_not_deleted uses NOT EXISTS instead of count(*)'
);

SELECT ok(
  pg_catalog.has_function_privilege('anon', 'public.is_not_deleted(character varying)', 'EXECUTE')
  AND pg_catalog.has_function_privilege('authenticated', 'public.is_not_deleted(character varying)', 'EXECUTE')
  AND pg_catalog.has_function_privilege('service_role', 'public.is_not_deleted(character varying)', 'EXECUTE')
  AND NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc AS p
    CROSS JOIN LATERAL pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) AS acl
    WHERE p.oid = 'public.is_not_deleted(character varying)'::regprocedure
      AND acl.grantee = 0
      AND acl.privilege_type = 'EXECUTE'
  ),
  'is_not_deleted preserves anon, authenticated, and service_role EXECUTE without PUBLIC grant'
);

-- 3. Exact semantics: NULL, empty string, miss, hit, duplicates, case sensitivity.
DELETE FROM public.deleted_account
WHERE email IN (
  '',
  'pgtap-135-active@example.com',
  'pgtap-135-deleted@example.com',
  'pgtap-135-blocked-deleted@example.com',
  'pgtap-135-dup@example.com',
  'PgTap-135-MixedCase@example.com',
  'pgtap-135-mixedcase@example.com'
);

INSERT INTO public.deleted_account (id, email) VALUES
  (gen_random_uuid(), 'pgtap-135-deleted@example.com'),
  (gen_random_uuid(), 'pgtap-135-blocked-deleted@example.com'),
  (gen_random_uuid(), 'pgtap-135-dup@example.com'),
  (gen_random_uuid(), 'pgtap-135-dup@example.com'),
  (gen_random_uuid(), 'PgTap-135-MixedCase@example.com');

SELECT is(
  public.is_not_deleted(NULL::character varying),
  true,
  'NULL input returns true (matches prior count(*) = 0 behavior)'
);

SELECT is(
  public.is_not_deleted(''::character varying),
  true,
  'empty string returns true when absent from deleted_account'
);

INSERT INTO public.deleted_account (id, email) VALUES (gen_random_uuid(), '');
SELECT is(
  public.is_not_deleted(''::character varying),
  false,
  'empty string returns false when present in deleted_account'
);
DELETE FROM public.deleted_account WHERE email = '';

SELECT is(
  public.is_not_deleted('pgtap-135-active@example.com'::character varying),
  true,
  'non-deleted email returns true'
);

SELECT is(
  public.is_not_deleted('pgtap-135-deleted@example.com'::character varying),
  false,
  'deleted email returns false'
);

SELECT is(
  public.is_not_deleted('pgtap-135-dup@example.com'::character varying),
  false,
  'duplicate email rows in deleted_account return false'
);

SELECT is(
  public.is_not_deleted('PgTap-135-MixedCase@example.com'::character varying),
  false,
  'exact-case match in deleted_account returns false'
);

SELECT is(
  public.is_not_deleted('pgtap-135-mixedcase@example.com'::character varying),
  true,
  'different-case email remains case-sensitive and returns true'
);

-- 4. Authenticated public.users RLS behavior.
CREATE TEMP TABLE rls_fx ON COMMIT DROP AS
SELECT
  gen_random_uuid() AS active_uid,
  gen_random_uuid() AS deleted_uid,
  gen_random_uuid() AS blocked_insert_uid;

INSERT INTO auth.users (id, email, aud, role, email_confirmed_at, created_at, updated_at)
SELECT active_uid, 'pgtap-135-active@example.com', 'authenticated', 'authenticated', now(), now(), now() FROM rls_fx
UNION ALL
SELECT deleted_uid, 'pgtap-135-deleted@example.com', 'authenticated', 'authenticated', now(), now(), now() FROM rls_fx
UNION ALL
SELECT blocked_insert_uid, 'pgtap-135-blocked-deleted@example.com', 'authenticated', 'authenticated', now(), now(), now() FROM rls_fx;

INSERT INTO public.users (id, email, first_name)
SELECT active_uid, 'pgtap-135-active@example.com', 'Active' FROM rls_fx
UNION ALL
SELECT deleted_uid, 'pgtap-135-deleted@example.com', 'Deleted' FROM rls_fx
ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, first_name = EXCLUDED.first_name;

DELETE FROM public.users WHERE id = (SELECT blocked_insert_uid FROM rls_fx);

SELECT set_config('tests.active_uid', (SELECT active_uid::text FROM rls_fx), true);
SELECT set_config('tests.deleted_uid', (SELECT deleted_uid::text FROM rls_fx), true);
SELECT set_config('tests.blocked_insert_uid', (SELECT blocked_insert_uid::text FROM rls_fx), true);

SET LOCAL ROLE authenticated;

SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', current_setting('tests.active_uid'), 'role', 'authenticated')::text,
  true
);
SELECT is(
  (SELECT email::text FROM public.users WHERE id = auth.uid()),
  'pgtap-135-active@example.com',
  'authenticated active user can SELECT own public.users row'
);

SELECT lives_ok(
  $$UPDATE public.users SET first_name = 'Updated' WHERE id = auth.uid()$$,
  'authenticated active user can UPDATE own public.users row'
);

SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', current_setting('tests.deleted_uid'), 'role', 'authenticated')::text,
  true
);
SELECT is(
  (SELECT count(*)::int FROM public.users WHERE id = auth.uid()),
  0,
  'authenticated deleted user is hidden from public.users SELECT by RLS'
);

SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', current_setting('tests.blocked_insert_uid'), 'role', 'authenticated')::text,
  true
);
SELECT throws_ok(
  $$INSERT INTO public.users (id, email)
    VALUES (current_setting('tests.blocked_insert_uid')::uuid, 'pgtap-135-blocked-deleted@example.com')$$,
  '42501',
  NULL,
  'authenticated INSERT into public.users with deleted email is rejected by RLS'
);

RESET ROLE;

-- 5. Query plan verification with enough rows to prefer an index lookup over Seq Scan.
INSERT INTO public.deleted_account (id, email)
SELECT
  gen_random_uuid(),
  pg_catalog.md5('pgtap-135-bulk-' || g::text) || pg_catalog.md5('pad-' || g::text)
FROM pg_catalog.generate_series(1, 5000) AS g;

ANALYZE public.deleted_account;

CREATE FUNCTION pg_temp.explain_text(p_sql text) RETURNS text
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_line text;
  v_out text := '';
BEGIN
  FOR v_line IN EXECUTE 'EXPLAIN (COSTS OFF) ' || p_sql LOOP
    v_out := v_out || v_line || E'\n';
  END LOOP;
  RETURN v_out;
END;
$$;

SELECT ok(
  pg_temp.explain_text(
    $$SELECT NOT EXISTS (SELECT 1 FROM public.deleted_account WHERE email = 'pgtap-135-deleted@example.com'::character varying)$$
  ) LIKE '%idx_deleted_account_email%',
  'NOT EXISTS lookup on deleted_account.email uses idx_deleted_account_email'
);

SELECT ok(
  pg_temp.explain_text(
    $$DELETE FROM public.deleted_account WHERE email = 'pgtap-135-deleted@example.com'::text$$
  ) LIKE '%idx_deleted_account_email%',
  'DELETE on deleted_account.email (restore_deleted_account path) uses idx_deleted_account_email'
);

CREATE FUNCTION pg_temp.is_not_deleted_buffers(p_email character varying) RETURNS integer
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_plan json;
  v_node json;
BEGIN
  EXECUTE 'EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT public.is_not_deleted($1)'
  INTO v_plan
  USING p_email;

  v_node := v_plan -> 0 -> 'Plan';
  RETURN COALESCE((v_node ->> 'Shared Hit Blocks')::integer, 0)
       + COALESCE((v_node ->> 'Shared Read Blocks')::integer, 0);
END;
$$;

-- Warm up once, then assert buffer reads stay O(log N) (single-digit blocks vs ~80+ for a 5k-row Seq Scan).
SELECT public.is_not_deleted('pgtap-135-deleted@example.com'::character varying);
SELECT cmp_ok(
  pg_temp.is_not_deleted_buffers('pgtap-135-deleted@example.com'::character varying),
  '<',
  20,
  'is_not_deleted() touches fewer than 20 shared buffers across 5k deleted_account rows (index lookup)'
);

SELECT * FROM finish();

ROLLBACK;
