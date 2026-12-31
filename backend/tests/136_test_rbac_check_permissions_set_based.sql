-- Comprehensive parity and security tests for the set-based rewrite of
-- public.rbac_check_permissions(p_checks jsonb) and its backing evaluator
-- rbac_internal.check_permissions_batch(p_checks jsonb).
-- Every scenario compares batch output bit-for-bit against the single-check
-- reference functions (rbac_check_permission / rbac_check_permission_direct).
BEGIN;

SELECT plan(38);

-- Deterministic test identities (synthetic only; never real customer data).
SELECT tests.create_supabase_user('rbac_sb_owner', 'rbac-sb-owner@example.test');
SELECT tests.create_supabase_user('rbac_sb_member', 'rbac-sb-member@example.test');
SELECT tests.create_supabase_user('rbac_sb_group_user', 'rbac-sb-group-user@example.test');
SELECT tests.create_supabase_user('rbac_sb_app_only', 'rbac-sb-app-only@example.test');
SELECT tests.create_supabase_user('rbac_sb_channel_only', 'rbac-sb-channel-only@example.test');
SELECT tests.create_supabase_user('rbac_sb_expired', 'rbac-sb-expired@example.test');
SELECT tests.create_supabase_user('rbac_sb_outsider', 'rbac-sb-outsider@example.test');
SELECT tests.create_supabase_user('rbac_sb_mfa_user', 'rbac-sb-mfa-user@example.test');

INSERT INTO public.users (id, email, created_at, updated_at)
VALUES
  (tests.get_supabase_uid('rbac_sb_owner'), 'rbac-sb-owner@example.test', now(), now()),
  (tests.get_supabase_uid('rbac_sb_member'), 'rbac-sb-member@example.test', now(), now()),
  (tests.get_supabase_uid('rbac_sb_group_user'), 'rbac-sb-group-user@example.test', now(), now()),
  (tests.get_supabase_uid('rbac_sb_app_only'), 'rbac-sb-app-only@example.test', now(), now()),
  (tests.get_supabase_uid('rbac_sb_channel_only'), 'rbac-sb-channel-only@example.test', now(), now()),
  (tests.get_supabase_uid('rbac_sb_expired'), 'rbac-sb-expired@example.test', now(), now()),
  (tests.get_supabase_uid('rbac_sb_outsider'), 'rbac-sb-outsider@example.test', now(), now()),
  (tests.get_supabase_uid('rbac_sb_mfa_user'), 'rbac-sb-mfa-user@example.test', now(), now())
ON CONFLICT (id) DO NOTHING;

-- Synthetic orgs:
--   org_main: standard org with apps, channels, groups, overrides, preview keys
--   org_2fa:  enforces 2FA
--   org_pw:   enforces password policy
--   org_hash: enforces hashed API keys
--   org_other: separate org to verify isolation & cross-org group denial
INSERT INTO public.orgs (
  id, created_by, name, management_email,
  enforcing_2fa, password_policy_config, enforce_hashed_api_keys
)
VALUES
  (
    '13600000-0000-4000-8000-000000000001',
    tests.get_supabase_uid('rbac_sb_owner'),
    'RBAC SB Main Org',
    'rbac-sb-main@example.test',
    false,
    NULL,
    false
  ),
  (
    '13600000-0000-4000-8000-000000000002',
    tests.get_supabase_uid('rbac_sb_owner'),
    'RBAC SB 2FA Org',
    'rbac-sb-2fa@example.test',
    true,
    NULL,
    false
  ),
  (
    '13600000-0000-4000-8000-000000000003',
    tests.get_supabase_uid('rbac_sb_owner'),
    'RBAC SB Password Policy Org',
    'rbac-sb-pw@example.test',
    false,
    '{"enabled": true, "minLength": 14, "requireSymbols": true}'::jsonb,
    false
  ),
  (
    '13600000-0000-4000-8000-000000000004',
    tests.get_supabase_uid('rbac_sb_owner'),
    'RBAC SB Hashed Key Org',
    'rbac-sb-hash@example.test',
    false,
    NULL,
    true
  ),
  (
    '13600000-0000-4000-8000-000000000005',
    tests.get_supabase_uid('rbac_sb_outsider'),
    'RBAC SB Other Org',
    'rbac-sb-other@example.test',
    false,
    NULL,
    false
  );

INSERT INTO public.apps (id, app_id, icon_url, user_id, name, owner_org)
VALUES
  (
    '13600000-0000-4000-8001-000000000001',
    'com.example.rbacsb.main',
    '',
    tests.get_supabase_uid('rbac_sb_owner'),
    'RBAC SB Main App',
    '13600000-0000-4000-8000-000000000001'
  ),
  (
    '13600000-0000-4000-8001-000000000002',
    'com.example.rbacsb.second',
    '',
    tests.get_supabase_uid('rbac_sb_owner'),
    'RBAC SB Second App',
    '13600000-0000-4000-8000-000000000001'
  ),
  (
    '13600000-0000-4000-8001-000000000003',
    'com.example.rbacsb.twofa',
    '',
    tests.get_supabase_uid('rbac_sb_owner'),
    'RBAC SB 2FA App',
    '13600000-0000-4000-8000-000000000002'
  ),
  (
    '13600000-0000-4000-8001-000000000004',
    'com.example.rbacsb.pw',
    '',
    tests.get_supabase_uid('rbac_sb_owner'),
    'RBAC SB PW App',
    '13600000-0000-4000-8000-000000000003'
  ),
  (
    '13600000-0000-4000-8001-000000000005',
    'com.example.rbacsb.other',
    '',
    tests.get_supabase_uid('rbac_sb_outsider'),
    'RBAC SB Other App',
    '13600000-0000-4000-8000-000000000005'
  );

INSERT INTO public.channels (id, rbac_id, name, app_id, owner_org, created_by)
VALUES
  (
    1360001,
    '13600000-0000-4000-8002-000000000001',
    'prod',
    'com.example.rbacsb.main',
    '13600000-0000-4000-8000-000000000001',
    tests.get_supabase_uid('rbac_sb_owner')
  ),
  (
    1360002,
    '13600000-0000-4000-8002-000000000002',
    'staging',
    'com.example.rbacsb.main',
    '13600000-0000-4000-8000-000000000001',
    tests.get_supabase_uid('rbac_sb_owner')
  ),
  (
    1360003,
    '13600000-0000-4000-8002-000000000003',
    'twofa-ch',
    'com.example.rbacsb.twofa',
    '13600000-0000-4000-8000-000000000002',
    tests.get_supabase_uid('rbac_sb_owner')
  ),
  (
    1360004,
    '13600000-0000-4000-8002-000000000004',
    'pw-ch',
    'com.example.rbacsb.pw',
    '13600000-0000-4000-8000-000000000003',
    tests.get_supabase_uid('rbac_sb_owner')
  );

-- Groups: one valid group in org_main, one foreign group in org_other.
INSERT INTO public.groups (id, org_id, name, created_by)
VALUES
  (
    '13600000-0000-4000-8003-000000000001',
    '13600000-0000-4000-8000-000000000001',
    'RBAC SB Main Group',
    tests.get_supabase_uid('rbac_sb_owner')
  ),
  (
    '13600000-0000-4000-8003-000000000002',
    '13600000-0000-4000-8000-000000000005',
    'RBAC SB Foreign Group',
    tests.get_supabase_uid('rbac_sb_outsider')
  );

INSERT INTO public.group_members (group_id, user_id, added_by)
VALUES
  (
    '13600000-0000-4000-8003-000000000001',
    tests.get_supabase_uid('rbac_sb_group_user'),
    tests.get_supabase_uid('rbac_sb_owner')
  ),
  (
    '13600000-0000-4000-8003-000000000002',
    tests.get_supabase_uid('rbac_sb_outsider'),
    tests.get_supabase_uid('rbac_sb_outsider')
  );

-- Role bindings across org, app, channel, group, expired, future-expiry, and preview scopes.
-- Use replica role briefly so we can also seed edge-case bindings (expired parent preview, foreign group).
SET LOCAL session_replication_role = replica;

INSERT INTO public.role_bindings (
  id, principal_type, principal_id, role_id, scope_type,
  org_id, app_id, channel_id, granted_by, expires_at, is_direct
)
SELECT
  gen_random_uuid(),
  b.principal_type,
  b.principal_id,
  r.id,
  b.scope_type,
  b.org_id,
  b.app_id,
  b.channel_id,
  tests.get_supabase_uid('rbac_sb_owner'),
  b.expires_at,
  true
FROM (
  VALUES
    -- owner: org_super_admin in org_main, org_2fa, org_pw, org_hash
    ('user', tests.get_supabase_uid('rbac_sb_owner'), 'org_super_admin', 'org', '13600000-0000-4000-8000-000000000001'::uuid, NULL::uuid, NULL::uuid, NULL::timestamptz),
    ('user', tests.get_supabase_uid('rbac_sb_owner'), 'org_super_admin', 'org', '13600000-0000-4000-8000-000000000002'::uuid, NULL::uuid, NULL::uuid, NULL::timestamptz),
    ('user', tests.get_supabase_uid('rbac_sb_owner'), 'org_super_admin', 'org', '13600000-0000-4000-8000-000000000003'::uuid, NULL::uuid, NULL::uuid, NULL::timestamptz),
    ('user', tests.get_supabase_uid('rbac_sb_owner'), 'org_super_admin', 'org', '13600000-0000-4000-8000-000000000004'::uuid, NULL::uuid, NULL::uuid, NULL::timestamptz),
    -- member: org_member in org_main (future expiry) + org_admin in org_pw + org_admin in org_2fa
    ('user', tests.get_supabase_uid('rbac_sb_member'), 'org_member', 'org', '13600000-0000-4000-8000-000000000001'::uuid, NULL::uuid, NULL::uuid, now() + interval '1 day'),
    ('user', tests.get_supabase_uid('rbac_sb_member'), 'org_admin', 'org', '13600000-0000-4000-8000-000000000002'::uuid, NULL::uuid, NULL::uuid, NULL::timestamptz),
    ('user', tests.get_supabase_uid('rbac_sb_member'), 'org_admin', 'org', '13600000-0000-4000-8000-000000000003'::uuid, NULL::uuid, NULL::uuid, NULL::timestamptz),
    -- mfa_user: org_admin in org_2fa and org_pw (has verified MFA and valid password compliance)
    ('user', tests.get_supabase_uid('rbac_sb_mfa_user'), 'org_admin', 'org', '13600000-0000-4000-8000-000000000002'::uuid, NULL::uuid, NULL::uuid, NULL::timestamptz),
    ('user', tests.get_supabase_uid('rbac_sb_mfa_user'), 'org_admin', 'org', '13600000-0000-4000-8000-000000000003'::uuid, NULL::uuid, NULL::uuid, NULL::timestamptz),
    -- app_only: app_developer on app main only (NO org-level org.read!)
    ('user', tests.get_supabase_uid('rbac_sb_app_only'), 'app_developer', 'app', '13600000-0000-4000-8000-000000000001'::uuid, '13600000-0000-4000-8001-000000000001'::uuid, NULL::uuid, NULL::timestamptz),
    -- channel_only: channel_developer on channel 1360001 only
    ('user', tests.get_supabase_uid('rbac_sb_channel_only'), 'channel_developer', 'channel', '13600000-0000-4000-8000-000000000001'::uuid, '13600000-0000-4000-8001-000000000001'::uuid, '13600000-0000-4000-8002-000000000001'::uuid, NULL::timestamptz),
    -- expired: EXPIRED org_super_admin in org_main
    ('user', tests.get_supabase_uid('rbac_sb_expired'), 'org_super_admin', 'org', '13600000-0000-4000-8000-000000000001'::uuid, NULL::uuid, NULL::uuid, now() - interval '1 hour'),
    -- group bindings: valid org_admin + app_uploader on main group; stale foreign-org group binding
    ('group', '13600000-0000-4000-8003-000000000001'::uuid, 'org_member', 'org', '13600000-0000-4000-8000-000000000001'::uuid, NULL::uuid, NULL::uuid, NULL::timestamptz),
    ('group', '13600000-0000-4000-8003-000000000001'::uuid, 'app_uploader', 'app', '13600000-0000-4000-8000-000000000001'::uuid, '13600000-0000-4000-8001-000000000001'::uuid, NULL::uuid, NULL::timestamptz),
    ('group', '13600000-0000-4000-8003-000000000002'::uuid, 'org_super_admin', 'org', '13600000-0000-4000-8000-000000000001'::uuid, NULL::uuid, NULL::uuid, NULL::timestamptz),
    -- outsider in org_other
    ('user', tests.get_supabase_uid('rbac_sb_outsider'), 'org_super_admin', 'org', '13600000-0000-4000-8000-000000000005'::uuid, NULL::uuid, NULL::uuid, NULL::timestamptz)
) AS b (principal_type, principal_id, role_name, scope_type, org_id, app_id, channel_id, expires_at)
INNER JOIN public.roles AS r
  ON r.name = b.role_name
  AND r.scope_type = b.scope_type
ON CONFLICT DO NOTHING;

-- MFA factors: rbac_sb_mfa_user has verified factor; rbac_sb_member has unverified only.
INSERT INTO auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at)
VALUES
  (gen_random_uuid(), tests.get_supabase_uid('rbac_sb_mfa_user'), 'verified-totp', 'totp', 'verified', now(), now()),
  (gen_random_uuid(), tests.get_supabase_uid('rbac_sb_member'), 'unverified-totp', 'totp', 'unverified', now(), now());

-- Password compliance: rbac_sb_mfa_user matches current hash; rbac_sb_member has stale hash.
INSERT INTO public.user_password_compliance (user_id, org_id, policy_hash)
VALUES
  (
    tests.get_supabase_uid('rbac_sb_mfa_user'),
    '13600000-0000-4000-8000-000000000003',
    public.get_password_policy_hash('{"enabled": true, "minLength": 14, "requireSymbols": true}'::jsonb)
  ),
  (
    tests.get_supabase_uid('rbac_sb_member'),
    '13600000-0000-4000-8000-000000000003',
    'stale-hash-does-not-match'
  );

-- API keys:
--   13601: active plaintext key bound as app_reader on app main + org_member on org_2fa/org_pw
--   13602: hashed-only key on org_hash (enforces hashed keys)
--   13603: plaintext key on org_hash (must be rejected by check_apikey_hashed_key_enforcement)
--   13604: expired key
--   13605: preview key with valid app_preview parent + channel_preview child on channel 1360001
--   13606: preview key with EXPIRED app_preview parent + channel_preview child on channel 1360001
INSERT INTO public.apikeys (id, user_id, key, key_hash, name, rbac_id, expires_at)
VALUES
  (
    13601,
    tests.get_supabase_uid('rbac_sb_owner'),
    'rbac-sb-plain-key-13601',
    NULL,
    'rbac-sb-plain',
    '13600000-0000-4000-8004-000000000001',
    now() + interval '1 day'
  ),
  (
    13602,
    tests.get_supabase_uid('rbac_sb_owner'),
    NULL,
    encode(extensions.digest('rbac-sb-hashed-key-13602', 'sha256'), 'hex'),
    'rbac-sb-hashed',
    '13600000-0000-4000-8004-000000000002',
    NULL
  ),
  (
    13603,
    tests.get_supabase_uid('rbac_sb_owner'),
    'rbac-sb-unhashed-rejected-13603',
    NULL,
    'rbac-sb-unhashed-rejected',
    '13600000-0000-4000-8004-000000000003',
    NULL
  ),
  (
    13604,
    tests.get_supabase_uid('rbac_sb_owner'),
    'rbac-sb-expired-key-13604',
    NULL,
    'rbac-sb-expired',
    '13600000-0000-4000-8004-000000000004',
    now() - interval '1 hour'
  ),
  (
    13605,
    tests.get_supabase_uid('rbac_sb_owner'),
    'rbac-sb-preview-valid-13605',
    NULL,
    'rbac-sb-preview-valid',
    '13600000-0000-4000-8004-000000000005',
    NULL
  ),
  (
    13606,
    tests.get_supabase_uid('rbac_sb_owner'),
    'rbac-sb-preview-expired-parent-13606',
    NULL,
    'rbac-sb-preview-expired-parent',
    '13600000-0000-4000-8004-000000000006',
    NULL
  );

INSERT INTO public.role_bindings (
  id, principal_type, principal_id, role_id, scope_type,
  org_id, app_id, channel_id, granted_by, expires_at, is_direct, parent_binding_id
)
SELECT
  b.binding_id,
  'apikey',
  b.principal_id,
  r.id,
  b.scope_type,
  b.org_id,
  b.app_id,
  b.channel_id,
  tests.get_supabase_uid('rbac_sb_owner'),
  b.expires_at,
  b.is_direct,
  b.parent_binding_id
FROM (
  VALUES
    (
      gen_random_uuid(), '13600000-0000-4000-8004-000000000001'::uuid, 'app_reader', 'app',
      '13600000-0000-4000-8000-000000000001'::uuid, '13600000-0000-4000-8001-000000000001'::uuid, NULL::uuid,
      NULL::timestamptz, true, NULL::uuid
    ),
    (
      gen_random_uuid(), '13600000-0000-4000-8004-000000000001'::uuid, 'org_member', 'org',
      '13600000-0000-4000-8000-000000000002'::uuid, NULL::uuid, NULL::uuid,
      NULL::timestamptz, true, NULL::uuid
    ),
    (
      gen_random_uuid(), '13600000-0000-4000-8004-000000000001'::uuid, 'org_member', 'org',
      '13600000-0000-4000-8000-000000000003'::uuid, NULL::uuid, NULL::uuid,
      NULL::timestamptz, true, NULL::uuid
    ),
    (
      gen_random_uuid(), '13600000-0000-4000-8004-000000000002'::uuid, 'org_admin', 'org',
      '13600000-0000-4000-8000-000000000004'::uuid, NULL::uuid, NULL::uuid,
      NULL::timestamptz, true, NULL::uuid
    ),
    (
      gen_random_uuid(), '13600000-0000-4000-8004-000000000003'::uuid, 'org_admin', 'org',
      '13600000-0000-4000-8000-000000000004'::uuid, NULL::uuid, NULL::uuid,
      NULL::timestamptz, true, NULL::uuid
    ),
    (
      gen_random_uuid(), '13600000-0000-4000-8004-000000000004'::uuid, 'org_super_admin', 'org',
      '13600000-0000-4000-8000-000000000001'::uuid, NULL::uuid, NULL::uuid,
      NULL::timestamptz, true, NULL::uuid
    ),
    (
      '13600000-0000-4000-8005-000000000001'::uuid, '13600000-0000-4000-8004-000000000005'::uuid, 'app_preview', 'app',
      '13600000-0000-4000-8000-000000000001'::uuid, '13600000-0000-4000-8001-000000000001'::uuid, NULL::uuid,
      NULL::timestamptz, true, NULL::uuid
    ),
    (
      gen_random_uuid(), '13600000-0000-4000-8004-000000000005'::uuid, 'channel_preview', 'channel',
      '13600000-0000-4000-8000-000000000001'::uuid, '13600000-0000-4000-8001-000000000001'::uuid, '13600000-0000-4000-8002-000000000001'::uuid,
      NULL::timestamptz, false, '13600000-0000-4000-8005-000000000001'::uuid
    ),
    (
      '13600000-0000-4000-8005-000000000002'::uuid, '13600000-0000-4000-8004-000000000006'::uuid, 'app_preview', 'app',
      '13600000-0000-4000-8000-000000000001'::uuid, '13600000-0000-4000-8001-000000000001'::uuid, NULL::uuid,
      now() - interval '1 minute', true, NULL::uuid
    ),
    (
      gen_random_uuid(), '13600000-0000-4000-8004-000000000006'::uuid, 'channel_preview', 'channel',
      '13600000-0000-4000-8000-000000000001'::uuid, '13600000-0000-4000-8001-000000000001'::uuid, '13600000-0000-4000-8002-000000000001'::uuid,
      NULL::timestamptz, false, '13600000-0000-4000-8005-000000000002'::uuid
    )
) AS b (binding_id, principal_id, role_name, scope_type, org_id, app_id, channel_id, expires_at, is_direct, parent_binding_id)
INNER JOIN public.roles AS r
  ON r.name = b.role_name
  AND r.scope_type = b.scope_type
ON CONFLICT DO NOTHING;

-- Channel overrides:
--   owner: explicit DENY on channel 1360001 channel.delete (overrides org_super_admin)
--   member: explicit ALLOW on channel 1360001 channel.promote_bundle (member has org_member binding)
--   group_user: explicit ALLOW on channel 1360001 channel.delete (group_user has group org binding)
--   expired: explicit ALLOW on channel 1360001 channel.read (must be IGNORED: no active org binding!)
--   outsider: explicit ALLOW on channel 1360001 channel.read (must be IGNORED: foreign group binding in org_main?)
--     Note: outsider has a foreign-group role_binding with org_id = org_main; rbac_principal_has_org_binding
--     counts group_binding.org_id = p_org_id, so batch MUST match rbac_check_permission_direct on this too!
--   apikey 13601: explicit ALLOW on channel 1360001 channel.promote_bundle, explicit DENY on channel.read
--   member on org_2fa channel 1360003: explicit ALLOW (still denied by 2FA gate!)
--   member on org_pw channel 1360004: explicit ALLOW (still denied by password policy gate!)
INSERT INTO public.channel_permission_overrides (
  principal_type, principal_id, channel_id, permission_key, is_allowed
)
VALUES
  ('user', tests.get_supabase_uid('rbac_sb_owner'), 1360001, 'channel.delete', false),
  ('user', tests.get_supabase_uid('rbac_sb_member'), 1360001, 'channel.promote_bundle', true),
  ('user', tests.get_supabase_uid('rbac_sb_group_user'), 1360001, 'channel.delete', true),
  ('user', tests.get_supabase_uid('rbac_sb_expired'), 1360001, 'channel.read', true),
  ('user', tests.get_supabase_uid('rbac_sb_outsider'), 1360001, 'channel.read', true),
  ('apikey', '13600000-0000-4000-8004-000000000001', 1360001, 'channel.promote_bundle', true),
  ('apikey', '13600000-0000-4000-8004-000000000001', 1360001, 'channel.read', false),
  ('user', tests.get_supabase_uid('rbac_sb_member'), 1360003, 'channel.read', true),
  ('user', tests.get_supabase_uid('rbac_sb_member'), 1360004, 'channel.read', true);

SET LOCAL session_replication_role = origin;

-- Parity helper running as the current role (compares every row to single checks).
CREATE OR REPLACE FUNCTION tests.rbac_sb_parity(p_checks jsonb)
RETURNS TABLE (
  total integer,
  mismatches integer,
  allowed_count integer,
  ordered boolean
)
LANGUAGE sql
SET search_path = ''
AS $$
  WITH batch AS (
    SELECT
      b.idx,
      b.key,
      b.allowed,
      (row_number() OVER () - 1)::integer AS pos
    FROM public.rbac_check_permissions(p_checks) AS b
  ),
  expected AS (
    SELECT
      b.idx,
      b.allowed,
      (b.pos = b.idx AND b.key IS NOT DISTINCT FROM (
        CASE WHEN jsonb_typeof(p_checks -> b.idx) = 'object' THEN p_checks -> b.idx ->> 'key' END
      )) AS in_order,
      CASE
        WHEN jsonb_typeof(p_checks -> b.idx) <> 'object' THEN false
        WHEN NOT (
          (NULLIF(p_checks -> b.idx ->> 'org_id', '') IS NULL OR NULLIF(p_checks -> b.idx ->> 'org_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
          AND (NULLIF(p_checks -> b.idx ->> 'user_id', '') IS NULL OR NULLIF(p_checks -> b.idx ->> 'user_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
          AND (NULLIF(p_checks -> b.idx ->> 'channel_id', '') IS NULL OR NULLIF(p_checks -> b.idx ->> 'channel_id', '') ~ '^-?[0-9]{1,18}$')
        ) THEN false
        WHEN (p_checks -> b.idx) ? 'user_id' OR (p_checks -> b.idx) ? 'apikey' THEN
          COALESCE(public.rbac_check_permission_direct(
            p_checks -> b.idx ->> 'permission_key',
            NULLIF(p_checks -> b.idx ->> 'user_id', '')::uuid,
            NULLIF(p_checks -> b.idx ->> 'org_id', '')::uuid,
            NULLIF(p_checks -> b.idx ->> 'app_id', '')::character varying,
            NULLIF(p_checks -> b.idx ->> 'channel_id', '')::bigint,
            p_checks -> b.idx ->> 'apikey'
          ), false)
        ELSE
          COALESCE(public.rbac_check_permission(
            p_checks -> b.idx ->> 'permission_key',
            NULLIF(p_checks -> b.idx ->> 'org_id', '')::uuid,
            NULLIF(p_checks -> b.idx ->> 'app_id', '')::character varying,
            NULLIF(p_checks -> b.idx ->> 'channel_id', '')::bigint
          ), false)
      END AS single_allowed
    FROM batch AS b
  )
  SELECT
    count(*)::integer,
    (count(*) FILTER (WHERE e.allowed IS DISTINCT FROM e.single_allowed))::integer,
    (count(*) FILTER (WHERE e.allowed))::integer,
    COALESCE(bool_and(e.in_order), true)
  FROM expected AS e;
$$;
GRANT EXECUTE ON FUNCTION tests.rbac_sb_parity(jsonb) TO authenticated, service_role;

-- Helper building a rich scope x permission matrix over the synthetic fixtures.
CREATE OR REPLACE FUNCTION tests.rbac_sb_matrix(
  p_user_id uuid DEFAULT NULL,
  p_apikey text DEFAULT NULL,
  p_with_principal boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH perms(perm) AS (
    VALUES
      ('org.read'),
      ('org.update_settings'),
      ('org.delete'),
      ('app.read'),
      ('app.upload_bundle'),
      ('app.update_settings'),
      ('channel.read'),
      ('channel.promote_bundle'),
      ('channel.update_settings'),
      ('channel.delete'),
      ('nonexistent.permission')
  ),
  scopes(org_id, app_id, channel_id) AS (
    VALUES
      ('13600000-0000-4000-8000-000000000001'::text, NULL::text, NULL::bigint),
      ('13600000-0000-4000-8000-000000000002', NULL, NULL),
      ('13600000-0000-4000-8000-000000000003', NULL, NULL),
      ('13600000-0000-4000-8000-000000000004', NULL, NULL),
      ('13600000-0000-4000-8000-000000000005', NULL, NULL),
      ('13600000-0000-4000-8000-000000000099', NULL, NULL),
      (NULL, 'com.example.rbacsb.main', NULL),
      ('13600000-0000-4000-8000-000000000001', 'com.example.rbacsb.main', NULL),
      ('13600000-0000-4000-8000-000000000005', 'com.example.rbacsb.main', NULL),
      (NULL, 'com.example.rbacsb.second', NULL),
      (NULL, 'com.example.rbacsb.nonexistent', NULL),
      (NULL, NULL, 1360001),
      (NULL, 'com.example.rbacsb.main', 1360001),
      (NULL, 'com.example.rbacsb.second', 1360001),
      ('13600000-0000-4000-8000-000000000005', NULL, 1360001),
      (NULL, NULL, 1360002),
      (NULL, NULL, 1360003),
      (NULL, NULL, 1360004),
      (NULL, NULL, 99999999),
      (NULL, NULL, NULL)
  )
  SELECT jsonb_agg(
    jsonb_strip_nulls(jsonb_build_object(
      'key', p.perm || '@' || COALESCE(s.org_id, '-') || '/' || COALESCE(s.app_id, '-') || '/' || COALESCE(s.channel_id::text, '-'),
      'permission_key', p.perm,
      'org_id', s.org_id,
      'app_id', s.app_id,
      'channel_id', s.channel_id
    ))
    || CASE WHEN p_with_principal THEN jsonb_build_object('user_id', p_user_id, 'apikey', p_apikey) ELSE '{}'::jsonb END
    ORDER BY p.perm, s.org_id, s.app_id, s.channel_id
  )
  FROM perms AS p
  CROSS JOIN scopes AS s;
$$;
GRANT EXECUTE ON FUNCTION tests.rbac_sb_matrix(uuid, text, boolean) TO authenticated, service_role;

-- 1-6: User self parity across owner (with channel deny override), member (with channel allow override + 2FA/pw fail),
-- group_user (group org + app + channel override), app_only, channel_only, expired, mfa_user (passes 2FA + pw).
SELECT tests.authenticate_as('rbac_sb_owner');
SELECT is((SELECT mismatches FROM tests.rbac_sb_parity(tests.rbac_sb_matrix())), 0, 'owner self: 0 mismatches (includes channel deny override)');
SELECT is(
  (SELECT allowed FROM public.rbac_check_permissions(jsonb_build_array(
    jsonb_build_object('permission_key', 'channel.delete', 'channel_id', 1360001)
  ))),
  false,
  'owner explicit channel deny override blocks org_super_admin'
);

SELECT tests.authenticate_as('rbac_sb_member');
SELECT is((SELECT mismatches FROM tests.rbac_sb_parity(tests.rbac_sb_matrix())), 0, 'member self: 0 mismatches (future expiry, allow override, unverified 2FA, stale pw)');
SELECT is(
  (SELECT array_agg(allowed ORDER BY idx) FROM public.rbac_check_permissions(jsonb_build_array(
    jsonb_build_object('permission_key', 'channel.promote_bundle', 'channel_id', 1360001),
    jsonb_build_object('permission_key', 'channel.read', 'channel_id', 1360003),
    jsonb_build_object('permission_key', 'channel.read', 'channel_id', 1360004)
  ))),
  ARRAY[true, false, false],
  'member channel allow override works on main org, but 2FA and password policy still block org_2fa and org_pw'
);

SELECT tests.authenticate_as('rbac_sb_mfa_user');
SELECT is((SELECT mismatches FROM tests.rbac_sb_parity(tests.rbac_sb_matrix())), 0, 'mfa_user self: 0 mismatches (verified 2FA + matching password policy hash)');
SELECT is(
  (SELECT array_agg(allowed ORDER BY idx) FROM public.rbac_check_permissions(jsonb_build_array(
    jsonb_build_object('permission_key', 'org.read', 'org_id', '13600000-0000-4000-8000-000000000002'),
    jsonb_build_object('permission_key', 'org.read', 'org_id', '13600000-0000-4000-8000-000000000003')
  ))),
  ARRAY[true, true],
  'mfa_user passes both 2FA and password policy orgs'
);

SELECT tests.authenticate_as('rbac_sb_group_user');
SELECT is((SELECT mismatches FROM tests.rbac_sb_parity(tests.rbac_sb_matrix())), 0, 'group_user self: 0 mismatches (group org + app roles + channel override)');
SELECT is(
  (SELECT array_agg(allowed ORDER BY idx) FROM public.rbac_check_permissions(jsonb_build_array(
    jsonb_build_object('permission_key', 'org.read', 'org_id', '13600000-0000-4000-8000-000000000001'),
    jsonb_build_object('permission_key', 'channel.promote_bundle', 'app_id', 'com.example.rbacsb.main'),
    jsonb_build_object('permission_key', 'channel.delete', 'channel_id', 1360001)
  ))),
  ARRAY[true, true, true],
  'group_user inherits org/app group roles and channel allow override'
);

SELECT tests.authenticate_as('rbac_sb_app_only');
SELECT is((SELECT mismatches FROM tests.rbac_sb_parity(tests.rbac_sb_matrix())), 0, 'app_only self: 0 mismatches');

SELECT tests.authenticate_as('rbac_sb_channel_only');
SELECT is((SELECT mismatches FROM tests.rbac_sb_parity(tests.rbac_sb_matrix())), 0, 'channel_only self: 0 mismatches');

SELECT tests.authenticate_as('rbac_sb_expired');
SELECT is((SELECT mismatches FROM tests.rbac_sb_parity(tests.rbac_sb_matrix())), 0, 'expired user self: 0 mismatches');
SELECT is(
  (SELECT allowed_count FROM tests.rbac_sb_parity(tests.rbac_sb_matrix())),
  0,
  'expired user is denied everything including stale channel allow override'
);

SELECT tests.authenticate_as('rbac_sb_outsider');
SELECT is((SELECT mismatches FROM tests.rbac_sb_parity(tests.rbac_sb_matrix())), 0, 'outsider with foreign group binding: 0 mismatches');

-- Cross-user caller permission gates (JWT caller checking another user).
-- 1) group_user holds org.read via group in org_main -> can inspect member in org_main, not in org_other.
SELECT tests.authenticate_as('rbac_sb_group_user');
SELECT is(
  (SELECT mismatches FROM tests.rbac_sb_parity(
    tests.rbac_sb_matrix(tests.get_supabase_uid('rbac_sb_member'), NULL, true)
  )),
  0,
  'cross-user check: group_user checking member matches single checks'
);

-- 2) app_only has NO org-level org.read -> must be denied inspecting owner even on app main!
SELECT tests.authenticate_as('rbac_sb_app_only');
SELECT is(
  (SELECT mismatches FROM tests.rbac_sb_parity(
    tests.rbac_sb_matrix(tests.get_supabase_uid('rbac_sb_owner'), NULL, true)
  )),
  0,
  'cross-user check: app_only caller without org.read matches single checks'
);
SELECT is(
  (SELECT allowed_count FROM tests.rbac_sb_parity(
    tests.rbac_sb_matrix(tests.get_supabase_uid('rbac_sb_owner'), NULL, true)
  )),
  0,
  'cross-user check: app_only caller without org.read sees 0 grants on another user'
);

-- 3) member fails 2FA on org_2fa and password policy on org_pw -> cannot inspect mfa_user on org_2fa / org_pw!
SELECT tests.authenticate_as('rbac_sb_member');
SELECT is(
  (SELECT mismatches FROM tests.rbac_sb_parity(
    tests.rbac_sb_matrix(tests.get_supabase_uid('rbac_sb_mfa_user'), NULL, true)
  )),
  0,
  'cross-user check: caller failing 2FA/pw policy cannot inspect compliant target user'
);
SELECT is(
  (SELECT allowed_count FROM tests.rbac_sb_parity(
    tests.rbac_sb_matrix(tests.get_supabase_uid('rbac_sb_mfa_user'), NULL, true)
  )),
  0,
  'cross-user check: caller failing 2FA/pw policy sees 0 grants for mfa_user'
);

-- 4) mfa_user passes 2FA & pw policy, checking member who fails both -> target still denied!
SELECT tests.authenticate_as('rbac_sb_mfa_user');
SELECT is(
  (SELECT mismatches FROM tests.rbac_sb_parity(
    tests.rbac_sb_matrix(tests.get_supabase_uid('rbac_sb_member'), NULL, true)
  )),
  0,
  'cross-user check: compliant caller checking non-compliant target matches single checks'
);
SELECT is(
  (SELECT allowed_count FROM tests.rbac_sb_parity(
    tests.rbac_sb_matrix(tests.get_supabase_uid('rbac_sb_member'), NULL, true)
  )),
  0,
  'cross-user check: target failing 2FA/pw policy still gets 0 grants'
);

-- 5) JWT + capgkey header preference (rbac_should_use_apikey_principal).
SELECT tests.authenticate_as('rbac_sb_owner');
SELECT set_config('request.headers', '{"capgkey":"rbac-sb-plain-key-13601"}', true);
SELECT is(
  (SELECT mismatches FROM tests.rbac_sb_parity(jsonb_build_array(
    -- Same user_id as JWT and same apikey as header -> prefer JWT (owner has org.delete, apikey does not)
    jsonb_build_object('key', 'prefer-jwt', 'permission_key', 'org.delete', 'org_id', '13600000-0000-4000-8000-000000000001', 'user_id', tests.get_supabase_uid('rbac_sb_owner'), 'apikey', 'rbac-sb-plain-key-13601'),
    -- Different apikey from header -> use API key principal (cannot org.delete, can channel.promote_bundle override)
    jsonb_build_object('key', 'use-other-key', 'permission_key', 'org.read', 'org_id', '13600000-0000-4000-8000-000000000004', 'user_id', tests.get_supabase_uid('rbac_sb_owner'), 'apikey', 'rbac-sb-hashed-key-13602'),
    -- NULL user_id with same apikey as header -> use API key principal
    jsonb_build_object('key', 'null-user-key', 'permission_key', 'channel.promote_bundle', 'channel_id', 1360001, 'apikey', 'rbac-sb-plain-key-13601'),
    -- Whitespace-only apikey -> user path
    jsonb_build_object('key', 'blank-key', 'permission_key', 'org.delete', 'org_id', '13600000-0000-4000-8000-000000000001', 'user_id', tests.get_supabase_uid('rbac_sb_owner'), 'apikey', '   ')
  ))),
  0,
  'JWT + capgkey header preference matches rbac_check_permission_direct'
);
SELECT is(
  (SELECT array_agg(allowed ORDER BY idx) FROM public.rbac_check_permissions(jsonb_build_array(
    jsonb_build_object('permission_key', 'org.delete', 'org_id', '13600000-0000-4000-8000-000000000001', 'user_id', tests.get_supabase_uid('rbac_sb_owner'), 'apikey', 'rbac-sb-plain-key-13601'),
    jsonb_build_object('permission_key', 'channel.read', 'channel_id', 1360001, 'apikey', 'rbac-sb-plain-key-13601')
  ))),
  ARRAY[true, false],
  'JWT preferred when user_id=auth.uid() and apikey=capgkey; apikey deny override applies when user_id omitted'
);
-- Malformed request.headers JSON must not fail the batch.
SELECT set_config('request.headers', '{not valid json', true);
SELECT is(
  (SELECT mismatches FROM tests.rbac_sb_parity(jsonb_build_array(
    jsonb_build_object('permission_key', 'org.read', 'org_id', '13600000-0000-4000-8000-000000000001', 'user_id', tests.get_supabase_uid('rbac_sb_owner'), 'apikey', 'rbac-sb-plain-key-13601')
  ))),
  0,
  'malformed request.headers JSON is tolerated identically'
);
SELECT set_config('request.headers', '{}', true);

-- Service-role API key parity: plaintext, hashed, rejected plaintext on hash-enforcing org,
-- expired key, owner mismatch, channel_preview valid vs expired parent, and API key 2FA/pw bypass.
SELECT tests.authenticate_as_service_role();
SELECT is(
  (SELECT mismatches FROM tests.rbac_sb_parity(
    tests.rbac_sb_matrix(tests.get_supabase_uid('rbac_sb_owner'), 'rbac-sb-plain-key-13601', true)
  )),
  0,
  'apikey plain (with channel allow/deny overrides + 2FA/pw bypass): 0 mismatches'
);
SELECT is(
  (SELECT array_agg(allowed ORDER BY idx) FROM public.rbac_check_permissions(jsonb_build_array(
    jsonb_build_object('permission_key', 'channel.promote_bundle', 'channel_id', 1360001, 'user_id', tests.get_supabase_uid('rbac_sb_owner'), 'apikey', 'rbac-sb-plain-key-13601'),
    jsonb_build_object('permission_key', 'channel.read', 'channel_id', 1360001, 'user_id', tests.get_supabase_uid('rbac_sb_owner'), 'apikey', 'rbac-sb-plain-key-13601'),
    jsonb_build_object('permission_key', 'org.read', 'org_id', '13600000-0000-4000-8000-000000000002', 'user_id', tests.get_supabase_uid('rbac_sb_owner'), 'apikey', 'rbac-sb-plain-key-13601'),
    jsonb_build_object('permission_key', 'org.read', 'org_id', '13600000-0000-4000-8000-000000000003', 'user_id', tests.get_supabase_uid('rbac_sb_owner'), 'apikey', 'rbac-sb-plain-key-13601')
  ))),
  ARRAY[true, false, true, true],
  'apikey applies channel allow/deny overrides and bypasses org 2FA and password policy'
);
SELECT is(
  (SELECT mismatches FROM tests.rbac_sb_parity(
    tests.rbac_sb_matrix(tests.get_supabase_uid('rbac_sb_owner'), 'rbac-sb-hashed-key-13602', true)
  )),
  0,
  'hashed apikey on enforce_hashed_api_keys org: 0 mismatches'
);
SELECT is(
  (SELECT mismatches FROM tests.rbac_sb_parity(
    tests.rbac_sb_matrix(tests.get_supabase_uid('rbac_sb_owner'), 'rbac-sb-unhashed-rejected-13603', true)
  )),
  0,
  'plaintext apikey rejected on enforce_hashed_api_keys org: 0 mismatches'
);
SELECT is(
  (SELECT allowed_count FROM tests.rbac_sb_parity(
    tests.rbac_sb_matrix(tests.get_supabase_uid('rbac_sb_owner'), 'rbac-sb-unhashed-rejected-13603', true)
  )),
  0,
  'plaintext apikey on enforce_hashed_api_keys org gets 0 grants'
);
SELECT is(
  (SELECT mismatches FROM tests.rbac_sb_parity(
    tests.rbac_sb_matrix(tests.get_supabase_uid('rbac_sb_owner'), 'rbac-sb-preview-valid-13605', true)
  )),
  0,
  'channel_preview apikey with active app_preview parent: 0 mismatches'
);
SELECT is(
  (SELECT mismatches FROM tests.rbac_sb_parity(
    tests.rbac_sb_matrix(tests.get_supabase_uid('rbac_sb_owner'), 'rbac-sb-preview-expired-parent-13606', true)
  )),
  0,
  'channel_preview apikey with expired app_preview parent: 0 mismatches'
);
SELECT is(
  (SELECT array_agg(allowed ORDER BY idx) FROM public.rbac_check_permissions(jsonb_build_array(
    jsonb_build_object('permission_key', 'channel.read', 'channel_id', 1360001, 'apikey', 'rbac-sb-preview-valid-13605'),
    jsonb_build_object('permission_key', 'channel.read', 'channel_id', 1360001, 'apikey', 'rbac-sb-preview-expired-parent-13606')
  ))),
  ARRAY[true, false],
  'channel_preview allowed with active app_preview parent and denied with expired parent'
);

-- Service-role mixed batch: auth.uid() NULL non-direct entries + direct user + multiple apikeys +
-- duplicates + malformed/edge inputs in a single RPC call.
SELECT is(
  (SELECT mismatches FROM tests.rbac_sb_parity(jsonb_build_array(
    -- Non-direct with auth.uid() NULL -> denied even under service_role
    jsonb_build_object('key', 'sr-non-direct', 'permission_key', 'org.read', 'org_id', '13600000-0000-4000-8000-000000000001'),
    -- Direct user under service_role -> allowed
    jsonb_build_object('key', 'sr-user-1', 'permission_key', 'org.read', 'org_id', '13600000-0000-4000-8000-000000000001', 'user_id', tests.get_supabase_uid('rbac_sb_owner')),
    -- Duplicate of previous entry -> must keep 1-to-1 row count and order
    jsonb_build_object('key', 'sr-user-1-dup', 'permission_key', 'org.read', 'org_id', '13600000-0000-4000-8000-000000000001', 'user_id', tests.get_supabase_uid('rbac_sb_owner')),
    -- Direct user with explicit NULL user_id -> denied
    jsonb_build_object('key', 'sr-null-user', 'permission_key', 'org.read', 'org_id', '13600000-0000-4000-8000-000000000001', 'user_id', NULL),
    -- Apikey without user_id -> allowed
    jsonb_build_object('key', 'sr-key-no-user', 'permission_key', 'org.read', 'org_id', '13600000-0000-4000-8000-000000000004', 'apikey', 'rbac-sb-hashed-key-13602'),
    -- Apikey with mismatched user_id -> denied
    jsonb_build_object('key', 'sr-key-mismatch', 'permission_key', 'org.read', 'org_id', '13600000-0000-4000-8000-000000000004', 'user_id', tests.get_supabase_uid('rbac_sb_member'), 'apikey', 'rbac-sb-hashed-key-13602'),
    -- Expired apikey -> denied
    jsonb_build_object('key', 'sr-key-expired', 'permission_key', 'org.read', 'org_id', '13600000-0000-4000-8000-000000000001', 'apikey', 'rbac-sb-expired-key-13604'),
    -- Non-hyphenated 32-hex UUID (pg_input_is_valid accepts it, original regex rejects it!)
    jsonb_build_object('key', 'bad-uuid-nodash', 'permission_key', 'org.read', 'org_id', '13600000000040008000000000000001', 'user_id', tests.get_supabase_uid('rbac_sb_owner')),
    -- Braced UUID (original regex rejects it!)
    jsonb_build_object('key', 'bad-uuid-braces', 'permission_key', 'org.read', 'org_id', '{13600000-0000-4000-8000-000000000001}', 'user_id', tests.get_supabase_uid('rbac_sb_owner')),
    -- Channel id with leading plus / space / 19 digits (original regex rejects!)
    jsonb_build_object('key', 'bad-ch-plus', 'permission_key', 'channel.read', 'channel_id', '+1360001', 'user_id', tests.get_supabase_uid('rbac_sb_owner')),
    jsonb_build_object('key', 'bad-ch-space', 'permission_key', 'channel.read', 'channel_id', ' 1360001', 'user_id', tests.get_supabase_uid('rbac_sb_owner')),
    jsonb_build_object('key', 'bad-ch-19dig', 'permission_key', 'channel.read', 'channel_id', '1234567890123456789', 'user_id', tests.get_supabase_uid('rbac_sb_owner')),
    -- Empty permission_key & non-object items
    jsonb_build_object('key', 'empty-perm', 'permission_key', '', 'org_id', '13600000-0000-4000-8000-000000000001', 'user_id', tests.get_supabase_uid('rbac_sb_owner')),
    'null'::jsonb,
    '123'::jsonb,
    '[]'::jsonb,
    'true'::jsonb,
    -- Channel deny + allow in same mixed batch
    jsonb_build_object('key', 'ch-deny', 'permission_key', 'channel.delete', 'channel_id', 1360001, 'user_id', tests.get_supabase_uid('rbac_sb_owner')),
    jsonb_build_object('key', 'ch-allow', 'permission_key', 'channel.promote_bundle', 'channel_id', 1360001, 'user_id', tests.get_supabase_uid('rbac_sb_member'))
  ))),
  0,
  'mixed service_role batch (multi-principal, duplicates, malformed UUIDs/channels, non-objects): 0 mismatches'
);

-- Full 500-check batch parity and exact ordering.
SELECT tests.authenticate_as('rbac_sb_owner');
WITH base AS (
  SELECT tests.rbac_sb_matrix() AS arr
),
batch500 AS (
  SELECT jsonb_agg(
    (base.arr -> ((gs - 1) % jsonb_array_length(base.arr)))
    || jsonb_build_object('key', 'k-' || gs::text)
    ORDER BY gs
  ) AS payload
  FROM base
  CROSS JOIN generate_series(1, 500) AS gs
),
res AS (
  SELECT * FROM tests.rbac_sb_parity((SELECT payload FROM batch500))
)
SELECT is(
  (SELECT row(total, mismatches, ordered) FROM res),
  row(500, 0, true),
  '500-check batch returns all 500 rows in order with 0 mismatches'
);

-- Security / privilege / volatility / search_path invariants.
SELECT tests.clear_authentication();
SELECT throws_ok(
  $$SELECT * FROM rbac_internal.check_permissions_batch('[]'::jsonb)$$,
  '42501',
  NULL,
  'anon cannot execute rbac_internal.check_permissions_batch'
);

SET LOCAL ROLE postgres;
SELECT ok(
  (
    SELECT
      NOT prosecdef
      AND provolatile = 's'
      AND proconfig = ARRAY['search_path=""']
      AND pg_get_userbyid(proowner)::text = 'postgres'
    FROM pg_proc
    WHERE oid = 'public.rbac_check_permissions(jsonb)'::regprocedure
  ),
  'public.rbac_check_permissions stays SECURITY INVOKER, STABLE, search_path="", owned by postgres'
);
SELECT ok(
  (
    SELECT
      prosecdef
      AND provolatile = 's'
      AND proconfig = ARRAY['search_path=""']
      AND pg_get_userbyid(proowner)::text = 'postgres'
    FROM pg_proc
    WHERE oid = 'rbac_internal.check_permissions_batch(jsonb)'::regprocedure
  ),
  'rbac_internal.check_permissions_batch is SECURITY DEFINER, STABLE, search_path="", owned by postgres'
);
SELECT ok(
  has_function_privilege('authenticated', 'rbac_internal.check_permissions_batch(jsonb)', 'EXECUTE')
  AND has_function_privilege('service_role', 'rbac_internal.check_permissions_batch(jsonb)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'rbac_internal.check_permissions_batch(jsonb)', 'EXECUTE')
  AND NOT has_function_privilege('public', 'rbac_internal.check_permissions_batch(jsonb)', 'EXECUTE'),
  'rbac_internal.check_permissions_batch grants match authenticated + service_role only'
);
SELECT throws_ok(
  $$SELECT * FROM rbac_internal.check_permissions_batch(
    (SELECT jsonb_agg(jsonb_build_object('permission_key', 'org.read')) FROM generate_series(1, 501))
  )$$,
  '22023',
  'p_checks accepts at most 500 entries',
  'rbac_internal.check_permissions_batch enforces the 500-entry limit directly too'
);

SELECT * FROM finish();

ROLLBACK;
