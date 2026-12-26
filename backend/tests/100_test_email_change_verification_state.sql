BEGIN;

SELECT plan(10);

SELECT has_column(
    'public', 'user_security', 'sessions_valid_after',
    'user_security stores the session reset time'
);

SELECT ok(
    NOT has_function_privilege('anon', 'public.reset_email_verification_on_change()', 'execute')
    AND NOT has_function_privilege('authenticated', 'public.reset_email_verification_on_change()', 'execute'),
    'clients cannot execute the verification reset trigger function'
);

SELECT tests.create_supabase_user('email_state_changed', 'email-state-old@example.com');
SELECT tests.create_supabase_user('email_state_other', 'email-state-other@example.com');
SELECT public.record_email_otp_verified(tests.get_supabase_uid('email_state_changed'));
SELECT public.record_email_otp_verified(tests.get_supabase_uid('email_state_other'));
UPDATE public.user_security
SET sessions_valid_after = '2026-01-01T00:00:00Z'
WHERE user_id = tests.get_supabase_uid('email_state_changed');

UPDATE auth.users
SET updated_at = now(), email = 'Email-State-Old@example.com'
WHERE id = tests.get_supabase_uid('email_state_changed');

SELECT ok(
    public.is_recent_email_otp_verified(tests.get_supabase_uid('email_state_changed')),
    'an update that keeps the address keeps the verification state'
);

UPDATE auth.users
SET email = 'email-state-new@example.com'
WHERE id = tests.get_supabase_uid('email_state_changed');

SELECT is(
    (
        SELECT email_otp_verified_at FROM public.user_security
        WHERE user_id = tests.get_supabase_uid('email_state_changed')
    ),
    NULL,
    'changing the auth email clears the verification state'
);

SELECT is(
    (
        SELECT sessions_valid_after FROM public.user_security
        WHERE user_id = tests.get_supabase_uid('email_state_changed')
    ),
    '2026-01-01T00:00:00Z'::timestamptz,
    'changing the auth email keeps the session reset time'
);

SELECT ok(
    public.is_recent_email_otp_verified(tests.get_supabase_uid('email_state_other')),
    'other accounts keep their verification state'
);

-- Two confirmed accounts share an email: a password account created first and
-- an SSO account.
-- GoTrue allows this: its unique email index leaves SSO accounts out. The auth
-- stub used without a local GoTrue has a plain unique constraint instead.
ALTER TABLE auth.users DROP CONSTRAINT IF EXISTS users_email_key;
SELECT tests.create_supabase_user('shared_password', 'shared@example.com');
SELECT tests.create_supabase_user('shared_sso', 'shared-sso@example.com');
UPDATE auth.users
SET is_sso_user = true, email = 'shared@example.com'
WHERE id = tests.get_supabase_uid('shared_sso');
UPDATE auth.users
SET email_confirmed_at = now(),
    created_at = CASE
        WHEN id = tests.get_supabase_uid('shared_sso') THEN now()
        ELSE now() - INTERVAL '1 day'
    END
WHERE id IN (tests.get_supabase_uid('shared_password'), tests.get_supabase_uid('shared_sso'));
INSERT INTO public.users (id, email)
VALUES
(tests.get_supabase_uid('shared_password'), 'shared@example.com'),
(tests.get_supabase_uid('shared_sso'), 'shared@example.com')
ON CONFLICT (id) DO UPDATE SET email = excluded.email;

-- auth.identities has fewer columns without a local GoTrue.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'auth' AND table_name = 'identities' AND column_name = 'provider_id'
  ) THEN
    EXECUTE $q$
      INSERT INTO auth.identities (id, user_id, provider, provider_id, identity_data, created_at, updated_at)
      VALUES (gen_random_uuid(), tests.get_supabase_uid('shared_sso'), 'sso:test-provider', 'shared-name-id', '{"sub":"shared-name-id"}', now(), now())
    $q$;
  ELSE
    INSERT INTO auth.identities (id, user_id, provider, created_at, updated_at)
    VALUES (gen_random_uuid(), tests.get_supabase_uid('shared_sso'), 'sso:test-provider', now(), now());
  END IF;
END
$$;

SELECT tests.create_supabase_user('shared_org_owner', 'shared-owner@example.com');
INSERT INTO public.users (id, email)
VALUES (tests.get_supabase_uid('shared_org_owner'), 'shared-owner@example.com')
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.orgs (id, created_by, name, management_email)
VALUES (
    '4b3d2f0a-6f0b-4f7c-9d0e-3c1f5a7b9e01',
    tests.get_supabase_uid('shared_org_owner'),
    'Shared email org',
    'shared-owner@example.com'
);

SELECT tests.authenticate_as('shared_org_owner');
SELECT is(
    public.invite_user_to_org_rbac(
        'shared@example.com', '4b3d2f0a-6f0b-4f7c-9d0e-3c1f5a7b9e01', 'org_member'
    ),
    'OK',
    'the shared email can be invited'
);
SELECT tests.clear_authentication();
RESET ROLE;

SELECT is(
    (
        SELECT count(*)::int FROM public.org_users
        WHERE org_id = '4b3d2f0a-6f0b-4f7c-9d0e-3c1f5a7b9e01'
          AND user_id = tests.get_supabase_uid('shared_sso')
    ),
    1,
    'the invitation goes to the SSO account'
);

SELECT is(
    (
        SELECT count(*)::int FROM public.org_users
        WHERE org_id = '4b3d2f0a-6f0b-4f7c-9d0e-3c1f5a7b9e01'
          AND user_id = tests.get_supabase_uid('shared_password')
    ),
    0,
    'the password account is not invited'
);

SELECT ok(
    EXISTS (
        SELECT 1 FROM pg_trigger
        WHERE tgname = 'reset_email_verification_on_change'
          AND tgenabled <> 'D'
    ),
    'the verification reset trigger is enabled'
);

SELECT * FROM finish();

ROLLBACK;
