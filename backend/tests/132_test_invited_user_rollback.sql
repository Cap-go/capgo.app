-- Rollback tombstones for invited accounts: access, leases, and accounts that come back.
BEGIN;

SELECT plan(30);

SELECT tests.create_supabase_user('rollback_inviter', 'rollback_inviter@test.local');
SELECT tests.create_supabase_user('rollback_invitee', 'rollback_invitee@test.local');

INSERT INTO public.users (id, email)
VALUES (tests.get_supabase_uid('rollback_inviter'), 'rollback_inviter@test.local')
ON CONFLICT (id) DO NOTHING;

CREATE TEMP TABLE ctx AS
SELECT tests.get_supabase_uid('rollback_invitee') AS user_id, NULL::text AS token;

-- Access ---------------------------------------------------------------------
SELECT ok(
  (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.invited_user_rollbacks'::regclass),
  'RLS is enabled on invited_user_rollbacks'
);
SELECT policies_are(
  'public', 'invited_user_rollbacks',
  ARRAY['Deny direct access to invited_user_rollbacks'],
  'the deny policy is the only policy'
);
SELECT table_privs_are('public', 'invited_user_rollbacks', 'anon', ARRAY[]::text[], 'anon has no table access');
SELECT table_privs_are('public', 'invited_user_rollbacks', 'authenticated', ARRAY[]::text[], 'authenticated has no table access');
SELECT ok(
  has_table_privilege('service_role', 'public.invited_user_rollbacks', 'SELECT')
  AND has_table_privilege('service_role', 'public.invited_user_rollbacks', 'INSERT')
  AND has_table_privilege('service_role', 'public.invited_user_rollbacks', 'UPDATE')
  AND has_table_privilege('service_role', 'public.invited_user_rollbacks', 'DELETE'),
  'service_role can use the table'
);

SELECT function_privs_are('public', fn.name, fn.args, role.name, ARRAY[]::text[], role.name || ' cannot execute ' || fn.name)
FROM (VALUES
  ('lock_invited_user_rollback', ARRAY['uuid']),
  ('mark_invited_user_rollback_pending', ARRAY['uuid']),
  ('delete_rolled_back_invited_user', ARRAY['uuid', 'uuid'])
) AS fn (name, args)
CROSS JOIN (VALUES ('anon'), ('authenticated')) AS role (name);

-- Someone uses the account again: it is kept ------------------------------------
SELECT is(public.lock_invited_user_rollback(user_id), 'NONE', 'no tombstone: nothing blocks the user') FROM ctx;

UPDATE ctx SET token = public.mark_invited_user_rollback_pending(user_id);
SELECT is(public.lock_invited_user_rollback(user_id), 'PENDING', 'a fresh tombstone blocks adoption') FROM ctx;
SELECT is(public.delete_rolled_back_invited_user(user_id, gen_random_uuid()), 'EXPIRED', 'another token has no lease') FROM ctx;
SELECT is(public.lock_invited_user_rollback(user_id), 'PENDING', 'and does not end the rollback') FROM ctx;

INSERT INTO public.users (id, email) SELECT user_id, 'rollback_invitee@test.local' FROM ctx;
SELECT is(public.lock_invited_user_rollback(user_id), 'PENDING', 'a fresh tombstone still blocks a recreated account') FROM ctx;
SELECT is(public.delete_rolled_back_invited_user(user_id, token::uuid), 'ADOPTED', 'an account with a profile is kept') FROM ctx;
SELECT is(public.lock_invited_user_rollback(user_id), 'NONE', 'and its tombstone is gone') FROM ctx;
DELETE FROM public.users WHERE id = (SELECT user_id FROM ctx);

UPDATE ctx SET token = public.mark_invited_user_rollback_pending(user_id);
UPDATE auth_cf.users SET last_sign_in_at = now() WHERE id = (SELECT user_id FROM ctx);
SELECT is(public.delete_rolled_back_invited_user(user_id, token::uuid), 'ADOPTED', 'an account with a login since the rollback started is kept') FROM ctx;
SELECT is((SELECT count(*)::int FROM auth_cf.users WHERE id = user_id), 1, 'the GoTrue account is still there') FROM ctx;

-- A rollback that died loses its lease ------------------------------------------
UPDATE ctx SET token = public.mark_invited_user_rollback_pending(user_id);
UPDATE public.invited_user_rollbacks SET created_at = now() - interval '6 minutes' WHERE user_id = (SELECT user_id FROM ctx);
SELECT is(public.lock_invited_user_rollback(user_id), 'NONE', 'a stale tombstone does not block') FROM ctx;
SELECT is(public.delete_rolled_back_invited_user(user_id, token::uuid), 'EXPIRED', 'its owner can no longer delete the account') FROM ctx;

UPDATE ctx SET token = public.mark_invited_user_rollback_pending(user_id);
SELECT isnt(public.mark_invited_user_rollback_pending(user_id), token, 'a new rollback rotates the token') FROM ctx;
SELECT is(public.delete_rolled_back_invited_user(user_id, token::uuid), 'EXPIRED', 'the previous owner lost the lease') FROM ctx;

-- Accepting the invitation with a recreated account -----------------------------
INSERT INTO public.users (id, email) SELECT user_id, 'rollback_invitee@test.local' FROM ctx;
INSERT INTO public.orgs (id, created_by, name, management_email)
VALUES ('13200000-0000-4000-8000-000000000132', tests.get_supabase_uid('rollback_inviter'), 'Rollback org', 'rollback@test.local');
INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by, reason, is_direct)
SELECT public.rbac_principal_user(), tests.get_supabase_uid('rollback_inviter'), roles.id, public.rbac_scope_org(),
  '13200000-0000-4000-8000-000000000132', tests.get_supabase_uid('rollback_inviter'), 'pgTAP rollback', true
FROM public.roles
WHERE roles.name = public.rbac_role_org_super_admin() AND roles.scope_type = public.rbac_scope_org()
ON CONFLICT DO NOTHING;
INSERT INTO public.tmp_users (email, org_id, rbac_role_name, invite_magic_string, first_name, last_name, invited_by_user_id)
VALUES (
  'rollback_invitee@test.local', '13200000-0000-4000-8000-000000000132', public.rbac_role_org_member(),
  'pgtap-rollback-magic', 'Rollback', 'Invitee', tests.get_supabase_uid('rollback_inviter')
);

SELECT public.mark_invited_user_rollback_pending(user_id) FROM ctx;
SELECT is(public.accept_tmp_user_invitation('pgtap-rollback-magic', user_id), 'USER_ROLLBACK_IN_PROGRESS', 'a rollback in flight blocks the invitation') FROM ctx;
UPDATE public.invited_user_rollbacks SET created_at = now() - interval '30 days' WHERE user_id = (SELECT user_id FROM ctx);
SELECT is(public.accept_tmp_user_invitation('pgtap-rollback-magic', user_id), 'OK', 'an old tombstone does not lock the user out') FROM ctx;
SELECT is((SELECT count(*)::int FROM public.invited_user_rollbacks r JOIN ctx USING (user_id)), 0, 'accepting drops the old tombstone');

-- Nobody uses the account: it is deleted -----------------------------------------
SELECT tests.create_supabase_user('rollback_unused', 'rollback_unused@test.local');
UPDATE auth_cf.users SET last_sign_in_at = now() WHERE id = tests.get_supabase_uid('rollback_unused');
CREATE TEMP TABLE unused AS
SELECT id AS user_id, public.mark_invited_user_rollback_pending(id) AS token
FROM (SELECT tests.get_supabase_uid('rollback_unused') AS id) AS account;
SELECT is(public.delete_rolled_back_invited_user(user_id, token::uuid), 'DELETED', 'a login from before the rollback does not keep the account') FROM unused;
SELECT is((SELECT count(*)::int FROM auth_cf.users WHERE id = user_id), 0, 'the GoTrue account is gone') FROM unused;
SELECT is(public.lock_invited_user_rollback(user_id), 'NONE', 'and so is the tombstone') FROM unused;

SELECT * FROM finish();
ROLLBACK;
