-- Parity, security, and volatility suite for Round 4 10WH PR R4-9:
-- set-based RBAC RLS helpers and STABLE volatility on strictly read-only helpers.
BEGIN;

SELECT plan(44);

SET LOCAL session_replication_role = replica;

CREATE FUNCTION pg_temp.tid(p_name text) RETURNS uuid
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT md5('rls-set-based-r4-9-' || p_name)::uuid
$$;

-- =============================================================================
-- Fixtures: orgs (normal, 2FA, password policy, other), apps (incl. moved),
-- channels (incl. mismatched owner_org), custom hierarchy roles, groups, keys.
-- =============================================================================

INSERT INTO public.users (id, email, created_at, updated_at)
SELECT pg_temp.tid(u), u || '@example.test', now(), now()
FROM unnest(ARRAY[
    'user_main',
    'user_2fa',
    'user_pw_ok',
    'user_group',
    'user_foreign_group',
    'user_org_users_only',
    'user_app_mgr',
    'user_app_reader',
    'user_custom_hier',
    'user_stale_override',
    'user_expired',
    'user_super_admin'
]) AS u;

INSERT INTO auth_cf.mfa_factors (id, user_id, factor_type, status, created_at, updated_at)
VALUES (
    pg_temp.tid('mfa_user_2fa'),
    pg_temp.tid('user_2fa'),
    'totp',
    'verified',
    now(),
    now()
);

INSERT INTO public.orgs (id, created_by, name, management_email, enforcing_2fa, password_policy_config)
VALUES
(pg_temp.tid('org_a'), pg_temp.tid('user_main'), 'Org A', 'org-a@example.test', false, NULL),
(pg_temp.tid('org_2fa'), pg_temp.tid('user_main'), 'Org 2FA', 'org-2fa@example.test', true, NULL),
(
    pg_temp.tid('org_pw'),
    pg_temp.tid('user_main'),
    'Org PW',
    'org-pw@example.test',
    false,
    '{"enabled": true, "minLength": 12}'::jsonb
),
(pg_temp.tid('org_b'), pg_temp.tid('user_main'), 'Org B', 'org-b@example.test', false, NULL);

INSERT INTO public.user_password_compliance (user_id, org_id, policy_hash)
VALUES (
    pg_temp.tid('user_pw_ok'),
    pg_temp.tid('org_pw'),
    public.get_password_policy_hash('{"enabled": true, "minLength": 12}'::jsonb)
);

INSERT INTO public.org_users (user_id, org_id, rbac_role_name, is_invite)
SELECT pg_temp.tid(m.u), pg_temp.tid(m.o), 'org_member', false
FROM (VALUES
    ('user_main', 'org_a'),
    ('user_main', 'org_2fa'),
    ('user_main', 'org_pw'),
    ('user_2fa', 'org_2fa'),
    ('user_pw_ok', 'org_pw'),
    ('user_group', 'org_a'),
    ('user_org_users_only', 'org_a'),
    ('user_app_mgr', 'org_a'),
    ('user_app_reader', 'org_a'),
    ('user_custom_hier', 'org_a'),
    ('user_expired', 'org_a'),
    ('user_super_admin', 'org_a')
) AS m (u, o);

-- Apps: app_a1, app_a2 in org_a; app_2fa in org_2fa; app_pw in org_pw; app_moved now in org_b
INSERT INTO public.apps (id, app_id, icon_url, user_id, name, owner_org)
VALUES
(pg_temp.tid('app_a1'), 'com.r49.app.a1', '', pg_temp.tid('user_main'), 'App A1', pg_temp.tid('org_a')),
(pg_temp.tid('app_a2'), 'com.r49.app.a2', '', pg_temp.tid('user_main'), 'App A2', pg_temp.tid('org_a')),
(pg_temp.tid('app_2fa'), 'com.r49.app.2fa', '', pg_temp.tid('user_main'), 'App 2FA', pg_temp.tid('org_2fa')),
(pg_temp.tid('app_pw'), 'com.r49.app.pw', '', pg_temp.tid('user_main'), 'App PW', pg_temp.tid('org_pw')),
(pg_temp.tid('app_moved'), 'com.r49.app.moved', '', pg_temp.tid('user_main'), 'App Moved', pg_temp.tid('org_b'));

-- Channels with explicit deterministic ids in high range (949001..949008)
INSERT INTO public.channels (id, rbac_id, name, app_id, version, owner_org, created_by)
VALUES
(949001, pg_temp.tid('ch_a1_1'), 'ch_a1_1', 'com.r49.app.a1', 1, pg_temp.tid('org_a'), pg_temp.tid('user_main')),
(949002, pg_temp.tid('ch_a1_2'), 'ch_a1_2', 'com.r49.app.a1', 1, pg_temp.tid('org_a'), pg_temp.tid('user_main')),
(949003, pg_temp.tid('ch_a2_1'), 'ch_a2_1', 'com.r49.app.a2', 1, pg_temp.tid('org_a'), pg_temp.tid('user_main')),
(949004, pg_temp.tid('ch_2fa_1'), 'ch_2fa_1', 'com.r49.app.2fa', 1, pg_temp.tid('org_2fa'), pg_temp.tid('user_main')),
(949005, pg_temp.tid('ch_pw_1'), 'ch_pw_1', 'com.r49.app.pw', 1, pg_temp.tid('org_pw'), pg_temp.tid('user_main')),
(949006, pg_temp.tid('ch_moved'), 'ch_moved', 'com.r49.app.moved', 1, pg_temp.tid('org_b'), pg_temp.tid('user_main')),
-- Stale channel whose owner_org still points at org_a while its app moved to org_b
(949007, pg_temp.tid('ch_mismatch'), 'ch_mismatch', 'com.r49.app.moved', 1, pg_temp.tid('org_a'), pg_temp.tid('user_main'));

-- Groups
INSERT INTO public.groups (id, org_id, name)
VALUES
(pg_temp.tid('group_a'), pg_temp.tid('org_a'), 'Group A'),
(pg_temp.tid('group_b'), pg_temp.tid('org_b'), 'Group B');

INSERT INTO public.group_members (group_id, user_id)
VALUES
(pg_temp.tid('group_a'), pg_temp.tid('user_group')),
(pg_temp.tid('group_b'), pg_temp.tid('user_foreign_group'));

-- Custom multi-level role hierarchy:
--   org scope: custom_org_grandparent -> custom_org_parent -> org.read_audit & channel.read_history
--   app scope: custom_app_parent -> custom_app_child -> app.update_user_roles & channel.read_history
--   channel scope: custom_ch_parent -> custom_ch_child -> channel.read & channel.read_history
INSERT INTO public.roles (id, name, scope_type, priority_rank, is_assignable)
VALUES
(pg_temp.tid('r_org_gp'), 'r49_org_gp', 'org', 1, false),
(pg_temp.tid('r_org_p'), 'r49_org_p', 'org', 1, false),
(pg_temp.tid('r_app_p'), 'r49_app_p', 'app', 1, false),
(pg_temp.tid('r_app_c'), 'r49_app_c', 'app', 1, false),
(pg_temp.tid('r_ch_p'), 'r49_ch_p', 'channel', 1, false),
(pg_temp.tid('r_ch_c'), 'r49_ch_c', 'channel', 1, false);

INSERT INTO public.role_hierarchy (parent_role_id, child_role_id)
VALUES
(pg_temp.tid('r_org_gp'), pg_temp.tid('r_org_p')),
(pg_temp.tid('r_app_p'), pg_temp.tid('r_app_c')),
(pg_temp.tid('r_ch_p'), pg_temp.tid('r_ch_c'));

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT pg_temp.tid(rp.role_key), p.id
FROM (VALUES
    ('r_org_p', 'org.read_audit'),
    ('r_org_p', 'channel.read_history'),
    ('r_app_c', 'app.update_user_roles'),
    ('r_app_c', 'channel.read_history'),
    ('r_ch_c', 'channel.read'),
    ('r_ch_c', 'channel.read_history')
) AS rp (role_key, perm_key)
INNER JOIN public.permissions AS p ON p.key = rp.perm_key;

-- API keys
INSERT INTO public.apikeys (id, user_id, key, name, rbac_id, expires_at)
VALUES
(949101, pg_temp.tid('user_main'), 'r49-key-org', 'r49 org key', pg_temp.tid('key_org'), NULL),
(949102, pg_temp.tid('user_main'), 'r49-key-ch-preview-ok', 'r49 preview ok', pg_temp.tid('key_preview_ok'), NULL),
(949103, pg_temp.tid('user_main'), 'r49-key-ch-preview-orphan', 'r49 preview orphan', pg_temp.tid('key_preview_orphan'), NULL),
(949104, pg_temp.tid('user_main'), 'r49-key-expired', 'r49 expired key', pg_temp.tid('key_expired'), now() - interval '1 hour'),
(949105, pg_temp.tid('user_main'), 'r49-key-stale-ov', 'r49 stale override key', pg_temp.tid('key_stale_ov'), NULL);

-- Role bindings
INSERT INTO public.role_bindings (id, principal_type, principal_id, role_id, scope_type, org_id, app_id, channel_id, granted_by, expires_at, is_direct, parent_binding_id)
VALUES
-- user_main: org_admin in org_a, org_2fa, org_pw (no 2FA, no pw compliance -> only org_a should pass!)
(pg_temp.tid('b_main_org_a'), 'user', pg_temp.tid('user_main'), (SELECT id FROM public.roles WHERE name = 'org_admin' AND scope_type = 'org'), 'org', pg_temp.tid('org_a'), NULL, NULL, pg_temp.tid('user_main'), NULL, true, NULL),
(pg_temp.tid('b_super_org_a'), 'user', pg_temp.tid('user_super_admin'), (SELECT id FROM public.roles WHERE name = 'org_super_admin' AND scope_type = 'org'), 'org', pg_temp.tid('org_a'), NULL, NULL, pg_temp.tid('user_main'), NULL, true, NULL),
(pg_temp.tid('b_main_org_2fa'), 'user', pg_temp.tid('user_main'), (SELECT id FROM public.roles WHERE name = 'org_admin' AND scope_type = 'org'), 'org', pg_temp.tid('org_2fa'), NULL, NULL, pg_temp.tid('user_main'), NULL, true, NULL),
(pg_temp.tid('b_main_org_pw'), 'user', pg_temp.tid('user_main'), (SELECT id FROM public.roles WHERE name = 'org_admin' AND scope_type = 'org'), 'org', pg_temp.tid('org_pw'), NULL, NULL, pg_temp.tid('user_main'), NULL, true, NULL),
-- user_main also has channel-scoped bindings on ch_a1_1, ch_a1_2, ch_2fa_1, ch_pw_1, ch_mismatch
(pg_temp.tid('b_main_ch1'), 'user', pg_temp.tid('user_main'), (SELECT id FROM public.roles WHERE name = 'channel_reader' AND scope_type = 'channel'), 'channel', pg_temp.tid('org_a'), pg_temp.tid('app_a1'), pg_temp.tid('ch_a1_1'), pg_temp.tid('user_main'), NULL, true, NULL),
(pg_temp.tid('b_main_ch2'), 'user', pg_temp.tid('user_main'), (SELECT id FROM public.roles WHERE name = 'channel_reader' AND scope_type = 'channel'), 'channel', pg_temp.tid('org_a'), pg_temp.tid('app_a1'), pg_temp.tid('ch_a1_2'), pg_temp.tid('user_main'), NULL, true, NULL),
(pg_temp.tid('b_main_ch_2fa'), 'user', pg_temp.tid('user_main'), (SELECT id FROM public.roles WHERE name = 'channel_reader' AND scope_type = 'channel'), 'channel', pg_temp.tid('org_2fa'), pg_temp.tid('app_2fa'), pg_temp.tid('ch_2fa_1'), pg_temp.tid('user_main'), NULL, true, NULL),
(pg_temp.tid('b_main_ch_pw'), 'user', pg_temp.tid('user_main'), (SELECT id FROM public.roles WHERE name = 'channel_reader' AND scope_type = 'channel'), 'channel', pg_temp.tid('org_pw'), pg_temp.tid('app_pw'), pg_temp.tid('ch_pw_1'), pg_temp.tid('user_main'), NULL, true, NULL),
(pg_temp.tid('b_main_ch_mismatch'), 'user', pg_temp.tid('user_main'), (SELECT id FROM public.roles WHERE name = 'channel_reader' AND scope_type = 'channel'), 'channel', pg_temp.tid('org_a'), pg_temp.tid('app_moved'), pg_temp.tid('ch_mismatch'), pg_temp.tid('user_main'), NULL, true, NULL),
-- user_main stale app binding on moved app pointing to old org_a
(pg_temp.tid('b_main_app_moved'), 'user', pg_temp.tid('user_main'), (SELECT id FROM public.roles WHERE name = 'app_admin' AND scope_type = 'app'), 'app', pg_temp.tid('org_a'), pg_temp.tid('app_moved'), NULL, pg_temp.tid('user_main'), NULL, true, NULL),

-- user_2fa: org_admin in org_2fa WITH verified MFA
(pg_temp.tid('b_2fa_org'), 'user', pg_temp.tid('user_2fa'), (SELECT id FROM public.roles WHERE name = 'org_admin' AND scope_type = 'org'), 'org', pg_temp.tid('org_2fa'), NULL, NULL, pg_temp.tid('user_main'), NULL, true, NULL),
(pg_temp.tid('b_2fa_ch'), 'user', pg_temp.tid('user_2fa'), (SELECT id FROM public.roles WHERE name = 'channel_reader' AND scope_type = 'channel'), 'channel', pg_temp.tid('org_2fa'), pg_temp.tid('app_2fa'), pg_temp.tid('ch_2fa_1'), pg_temp.tid('user_main'), NULL, true, NULL),

-- user_pw_ok: org_admin in org_pw WITH password compliance
(pg_temp.tid('b_pw_org'), 'user', pg_temp.tid('user_pw_ok'), (SELECT id FROM public.roles WHERE name = 'org_admin' AND scope_type = 'org'), 'org', pg_temp.tid('org_pw'), NULL, NULL, pg_temp.tid('user_main'), NULL, true, NULL),
(pg_temp.tid('b_pw_ch'), 'user', pg_temp.tid('user_pw_ok'), (SELECT id FROM public.roles WHERE name = 'channel_reader' AND scope_type = 'channel'), 'channel', pg_temp.tid('org_pw'), pg_temp.tid('app_pw'), pg_temp.tid('ch_pw_1'), pg_temp.tid('user_main'), NULL, true, NULL),

-- group_a in org_a: org_member + app_admin on app_a2 + channel_reader on ch_a1_1
(pg_temp.tid('b_grp_org'), 'group', pg_temp.tid('group_a'), (SELECT id FROM public.roles WHERE name = 'org_member' AND scope_type = 'org'), 'org', pg_temp.tid('org_a'), NULL, NULL, pg_temp.tid('user_main'), NULL, true, NULL),
(pg_temp.tid('b_grp_app'), 'group', pg_temp.tid('group_a'), (SELECT id FROM public.roles WHERE name = 'app_admin' AND scope_type = 'app'), 'app', pg_temp.tid('org_a'), pg_temp.tid('app_a2'), NULL, pg_temp.tid('user_main'), NULL, true, NULL),
(pg_temp.tid('b_grp_ch'), 'group', pg_temp.tid('group_a'), (SELECT id FROM public.roles WHERE name = 'channel_reader' AND scope_type = 'channel'), 'channel', pg_temp.tid('org_a'), pg_temp.tid('app_a1'), pg_temp.tid('ch_a1_1'), pg_temp.tid('user_main'), NULL, true, NULL),

-- group_b (belongs to org_b!) has a malformed binding pointing at org_a: MUST NOT grant!
(pg_temp.tid('b_fgrp_org'), 'group', pg_temp.tid('group_b'), (SELECT id FROM public.roles WHERE name = 'org_admin' AND scope_type = 'org'), 'org', pg_temp.tid('org_a'), NULL, NULL, pg_temp.tid('user_main'), NULL, true, NULL),

-- user_app_mgr: org_member + app_admin on app_a1 only
(pg_temp.tid('b_mgr_org'), 'user', pg_temp.tid('user_app_mgr'), (SELECT id FROM public.roles WHERE name = 'org_member' AND scope_type = 'org'), 'org', pg_temp.tid('org_a'), NULL, NULL, pg_temp.tid('user_main'), NULL, true, NULL),
(pg_temp.tid('b_mgr_app'), 'user', pg_temp.tid('user_app_mgr'), (SELECT id FROM public.roles WHERE name = 'app_admin' AND scope_type = 'app'), 'app', pg_temp.tid('org_a'), pg_temp.tid('app_a1'), NULL, pg_temp.tid('user_main'), NULL, true, NULL),

-- user_app_reader: org_member + app_reader on app_a1 (cannot manage overrides, CAN read deploy history for app_a1)
(pg_temp.tid('b_rdr_org'), 'user', pg_temp.tid('user_app_reader'), (SELECT id FROM public.roles WHERE name = 'org_member' AND scope_type = 'org'), 'org', pg_temp.tid('org_a'), NULL, NULL, pg_temp.tid('user_main'), NULL, true, NULL),
(pg_temp.tid('b_rdr_app'), 'user', pg_temp.tid('user_app_reader'), (SELECT id FROM public.roles WHERE name = 'app_reader' AND scope_type = 'app'), 'app', pg_temp.tid('org_a'), pg_temp.tid('app_a1'), NULL, pg_temp.tid('user_main'), NULL, true, NULL),

-- user_custom_hier: multi-level custom roles across org, app, channel
(pg_temp.tid('b_hier_org'), 'user', pg_temp.tid('user_custom_hier'), pg_temp.tid('r_org_gp'), 'org', pg_temp.tid('org_a'), NULL, NULL, pg_temp.tid('user_main'), NULL, true, NULL),
(pg_temp.tid('b_hier_app'), 'user', pg_temp.tid('user_custom_hier'), pg_temp.tid('r_app_p'), 'app', pg_temp.tid('org_a'), pg_temp.tid('app_a2'), NULL, pg_temp.tid('user_main'), NULL, true, NULL),
(pg_temp.tid('b_hier_ch'), 'user', pg_temp.tid('user_custom_hier'), pg_temp.tid('r_ch_p'), 'channel', pg_temp.tid('org_a'), pg_temp.tid('app_a1'), pg_temp.tid('ch_a1_1'), pg_temp.tid('user_main'), NULL, true, NULL),

-- user_expired: expired org_admin on org_a + malformed scope (app_admin bound at org scope on org_b)
(pg_temp.tid('b_exp_org'), 'user', pg_temp.tid('user_expired'), (SELECT id FROM public.roles WHERE name = 'org_admin' AND scope_type = 'org'), 'org', pg_temp.tid('org_a'), NULL, NULL, pg_temp.tid('user_main'), now() - interval '1 hour', true, NULL),
(pg_temp.tid('b_malformed'), 'user', pg_temp.tid('user_expired'), (SELECT id FROM public.roles WHERE name = 'app_admin' AND scope_type = 'app'), 'org', pg_temp.tid('org_b'), NULL, NULL, pg_temp.tid('user_main'), NULL, true, NULL),

-- API key bindings:
-- key_org has org_admin on org_a, org_2fa, org_pw (API keys bypass user 2FA & password policy!)
(pg_temp.tid('b_korg_a'), 'apikey', pg_temp.tid('key_org'), (SELECT id FROM public.roles WHERE name = 'org_admin' AND scope_type = 'org'), 'org', pg_temp.tid('org_a'), NULL, NULL, pg_temp.tid('user_main'), NULL, true, NULL),
(pg_temp.tid('b_korg_2fa'), 'apikey', pg_temp.tid('key_org'), (SELECT id FROM public.roles WHERE name = 'org_admin' AND scope_type = 'org'), 'org', pg_temp.tid('org_2fa'), NULL, NULL, pg_temp.tid('user_main'), NULL, true, NULL),
(pg_temp.tid('b_korg_pw'), 'apikey', pg_temp.tid('key_org'), (SELECT id FROM public.roles WHERE name = 'org_admin' AND scope_type = 'org'), 'org', pg_temp.tid('org_pw'), NULL, NULL, pg_temp.tid('user_main'), NULL, true, NULL),
(pg_temp.tid('b_korg_ch1'), 'apikey', pg_temp.tid('key_org'), (SELECT id FROM public.roles WHERE name = 'channel_reader' AND scope_type = 'channel'), 'channel', pg_temp.tid('org_a'), pg_temp.tid('app_a1'), pg_temp.tid('ch_a1_1'), pg_temp.tid('user_main'), NULL, true, NULL),
(pg_temp.tid('b_korg_ch2'), 'apikey', pg_temp.tid('key_org'), (SELECT id FROM public.roles WHERE name = 'channel_reader' AND scope_type = 'channel'), 'channel', pg_temp.tid('org_a'), pg_temp.tid('app_a1'), pg_temp.tid('ch_a1_2'), pg_temp.tid('user_main'), NULL, true, NULL),
(pg_temp.tid('b_korg_ch_2fa'), 'apikey', pg_temp.tid('key_org'), (SELECT id FROM public.roles WHERE name = 'channel_reader' AND scope_type = 'channel'), 'channel', pg_temp.tid('org_2fa'), pg_temp.tid('app_2fa'), pg_temp.tid('ch_2fa_1'), pg_temp.tid('user_main'), NULL, true, NULL),

-- key_preview_ok: valid app_preview parent + non-direct channel_preview child
(pg_temp.tid('b_kprev_parent'), 'apikey', pg_temp.tid('key_preview_ok'), (SELECT id FROM public.roles WHERE name = 'app_preview' AND scope_type = 'app'), 'app', pg_temp.tid('org_a'), pg_temp.tid('app_a1'), NULL, pg_temp.tid('user_main'), NULL, true, NULL),
(pg_temp.tid('b_kprev_child'), 'apikey', pg_temp.tid('key_preview_ok'), (SELECT id FROM public.roles WHERE name = 'channel_preview' AND scope_type = 'channel'), 'channel', pg_temp.tid('org_a'), pg_temp.tid('app_a1'), pg_temp.tid('ch_a1_1'), pg_temp.tid('user_main'), NULL, false, pg_temp.tid('b_kprev_parent')),

-- key_preview_orphan: direct channel_preview without valid app_preview parent -> MUST NOT grant!
(pg_temp.tid('b_kprev_orphan'), 'apikey', pg_temp.tid('key_preview_orphan'), (SELECT id FROM public.roles WHERE name = 'channel_preview' AND scope_type = 'channel'), 'channel', pg_temp.tid('org_a'), pg_temp.tid('app_a1'), pg_temp.tid('ch_a1_1'), pg_temp.tid('user_main'), NULL, true, NULL),

-- key_expired: binding exists, but API key itself is expired
(pg_temp.tid('b_kexp_org'), 'apikey', pg_temp.tid('key_expired'), (SELECT id FROM public.roles WHERE name = 'org_admin' AND scope_type = 'org'), 'org', pg_temp.tid('org_a'), NULL, NULL, pg_temp.tid('user_main'), NULL, true, NULL);

-- Channel permission overrides:
INSERT INTO public.channel_permission_overrides (principal_type, principal_id, channel_id, permission_key, is_allowed)
VALUES
-- Deny ch_a1_2 for user_main (even though user_main is org_admin + channel_reader!)
('user', pg_temp.tid('user_main'), 949002, 'channel.read', false),
('user', pg_temp.tid('user_main'), 949002, 'channel.read_history', false),
-- Allow ch_a2_1 for user_app_reader via explicit override (has org_a binding)
('user', pg_temp.tid('user_app_reader'), 949003, 'channel.read', true),
('user', pg_temp.tid('user_app_reader'), 949003, 'channel.read_history', true),
-- Stale allow override for user_stale_override (NO active binding in org_a -> MUST NOT grant!)
('user', pg_temp.tid('user_stale_override'), 949001, 'channel.read', true),
-- Deny ch_a1_2 for key_org, allow ch_a2_1 for key_org
('apikey', pg_temp.tid('key_org'), 949002, 'channel.read', false),
('apikey', pg_temp.tid('key_org'), 949003, 'channel.read', true),
-- Stale allow override for key_stale_ov (NO active binding in org_a -> MUST NOT grant!)
('apikey', pg_temp.tid('key_stale_ov'), 949001, 'channel.read', true);

SET LOCAL session_replication_role = origin;

CREATE FUNCTION pg_temp.set_ctx(p_user text, p_apikey text DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  PERFORM set_config(
    'request.headers',
    CASE WHEN p_apikey IS NULL THEN '{}' ELSE json_build_object('capgkey', p_apikey)::text END,
    true
  );
  PERFORM set_config(
    'request.jwt.claims',
    CASE WHEN p_user IS NULL THEN '' ELSE json_build_object('sub', pg_temp.tid(p_user), 'role', 'authenticated')::text END,
    true
  );
END;
$$;

-- =============================================================================
-- 1. Volatility & set-based structural invariants (tests 1-11)
-- =============================================================================

SELECT is_empty(
  $$SELECT p.oid::regprocedure::text
    FROM pg_catalog.pg_proc AS p
    WHERE p.oid = ANY(ARRAY[
      'public.get_apikey_header()'::regprocedure,
      'public.has_2fa_enabled()'::regprocedure,
      'public.has_2fa_enabled(uuid)'::regprocedure,
      'public.is_apikey_expired(timestamp with time zone)'::regprocedure,
      'public.user_meets_password_policy(uuid,uuid)'::regprocedure,
      'public.rbac_should_use_apikey_principal(uuid,text)'::regprocedure,
      'public.rbac_check_permissions(jsonb)'::regprocedure,
      'public.readable_group_ids()'::regprocedure,
      'public.request_actor_user_id()'::regprocedure,
      'public.request_actor_email_adress()'::regprocedure,
      'public.request_has_org_read_access(uuid)'::regprocedure,
      'public.request_has_app_read_access(uuid,character varying)'::regprocedure,
      'public.request_has_org_or_app_read_access(uuid,character varying)'::regprocedure,
      'public.is_platform_admin()'::regprocedure,
      'public.is_platform_admin(uuid)'::regprocedure,
      'public.is_member_of_org(uuid,uuid)'::regprocedure,
      'public.is_account_disabled(uuid)'::regprocedure,
      'public.is_not_deleted(character varying)'::regprocedure,
      'public.user_has_app_update_user_roles(uuid,uuid)'::regprocedure,
      'public.cli_check_permission(text,text,uuid,text,bigint)'::regprocedure,
      'public.get_user_id(text)'::regprocedure,
      'public.get_user_id(text,text)'::regprocedure,
      'public.get_org_perm_for_apikey(text,text)'::regprocedure,
      'public.get_org_perm_for_apikey_v2(text,text)'::regprocedure,
      'public.get_user_main_org_id(uuid)'::regprocedure,
      'public.get_user_main_org_id_by_app_id(text)'::regprocedure,
      'public.get_user_org_ids()'::regprocedure,
      'public.get_app_access_rbac(uuid)'::regprocedure,
      'public.get_org_user_access_rbac(uuid,uuid)'::regprocedure,
      'public.reject_access_due_to_2fa_for_app(character varying)'::regprocedure,
      'public.reject_access_due_to_2fa_for_org(uuid)'::regprocedure
    ])
    AND p.provolatile <> 's'$$,
  'all 31 strictly read-only RBAC/auth helpers are STABLE'
);

SELECT is_empty(
  $$SELECT p.oid::regprocedure::text
    FROM pg_catalog.pg_proc AS p
    WHERE p.oid = ANY(ARRAY[
      'public.reject_access_due_to_2fa(uuid,uuid)'::regprocedure,
      'public.reject_access_due_to_password_policy(uuid,uuid)'::regprocedure,
      'public.groups_is_insert_returning_row(uuid,uuid)'::regprocedure,
      'public.rbac_has_permission(text,uuid,text,uuid,character varying,bigint)'::regprocedure,
      'public.rbac_resolve_permission_scope(uuid,character varying,bigint)'::regprocedure,
      'public.rbac_caller_can_check_user_permission(uuid,uuid,boolean)'::regprocedure,
      'public.rbac_check_permission_direct_no_password_policy(text,uuid,uuid,character varying,bigint,text)'::regprocedure,
      'public.rbac_check_permission_no_password_policy(text,uuid,character varying,bigint)'::regprocedure,
      'rbac_internal.channel_override_delete_allowed(bigint)'::regprocedure,
      'rbac_internal.channel_override_principal_allowed_for_org(text,uuid,bigint,uuid)'::regprocedure,
      'rbac_internal.channel_override_write_allowed(text,uuid,bigint)'::regprocedure,
      'rbac_internal.channel_owner_unchanged_for_org(bigint,uuid)'::regprocedure,
      'rbac_internal.role_binding_principal_allowed_for_org(text,uuid,uuid,text)'::regprocedure,
      'rbac_internal.role_binding_write_principal_allowed(text,uuid,uuid,text,uuid,uuid,bigint)'::regprocedure
    ])
    AND p.provolatile <> 'v'$$,
  'side-effecting / lock / trigger-GUC / DML-CTE permission helpers remain VOLATILE'
);

SELECT is_empty(
  $$SELECT p.oid::regprocedure::text
    FROM pg_catalog.pg_proc AS p
    WHERE p.oid = ANY(ARRAY[
      'public.rbac_org_ids_for_permission(text)'::regprocedure,
      'public.rbac_direct_channel_ids_for_permission(text)'::regprocedure,
      'public.channel_permission_override_readable_channel_ids()'::regprocedure,
      'rbac_internal.deploy_history_allowed_org_ids()'::regprocedure,
      'rbac_internal.deploy_history_allowed_app_ids()'::regprocedure,
      'rbac_internal.deploy_history_channel_candidates()'::regprocedure
    ])
    AND (
      p.prosrc ILIKE '%rbac_check_permission_direct%'
      OR NOT p.prosecdef
      OR p.provolatile <> 's'
      OR p.proconfig IS DISTINCT FROM ARRAY['search_path=""']
      OR pg_catalog.pg_get_userbyid(p.proowner)::text <> 'postgres'
    )$$,
  'all 6 rewritten RLS helpers are set-based, STABLE, SECURITY DEFINER, search_path="", owned by postgres'
);

SELECT ok(
  NOT has_function_privilege('anon', 'public.channel_permission_override_readable_channel_ids()', 'EXECUTE')
  AND has_function_privilege('authenticated', 'public.channel_permission_override_readable_channel_ids()', 'EXECUTE'),
  'channel_permission_override_readable_channel_ids keeps authenticated-only EXECUTE'
);

SELECT ok(
  NOT has_function_privilege('anon', 'rbac_internal.deploy_history_allowed_org_ids()', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'rbac_internal.deploy_history_allowed_app_ids()', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'rbac_internal.deploy_history_channel_candidates()', 'EXECUTE')
  AND has_function_privilege('authenticated', 'rbac_internal.deploy_history_allowed_org_ids()', 'EXECUTE')
  AND has_function_privilege('authenticated', 'rbac_internal.deploy_history_allowed_app_ids()', 'EXECUTE')
  AND has_function_privilege('authenticated', 'rbac_internal.deploy_history_channel_candidates()', 'EXECUTE'),
  'deploy_history helpers keep authenticated-only EXECUTE'
);

-- =============================================================================
-- 2. rbac_org_ids_for_permission parity & security (tests 6-16)
-- =============================================================================

SELECT pg_temp.set_ctx('user_main');
SELECT is(
  public.rbac_org_ids_for_permission('org.read'),
  ARRAY[pg_temp.tid('org_a')],
  'user_main: 2FA and password-policy orgs are blocked when non-compliant'
);

SELECT pg_temp.set_ctx('user_2fa');
SELECT is(
  public.rbac_org_ids_for_permission('org.read'),
  ARRAY[pg_temp.tid('org_2fa')],
  'user_2fa: verified MFA passes enforcing_2fa org'
);

SELECT pg_temp.set_ctx('user_pw_ok');
SELECT is(
  public.rbac_org_ids_for_permission('org.read'),
  ARRAY[pg_temp.tid('org_pw')],
  'user_pw_ok: matching password compliance passes password-policy org'
);

SELECT pg_temp.set_ctx('user_group');
SELECT is(
  public.rbac_org_ids_for_permission('org.read'),
  ARRAY[pg_temp.tid('org_a')],
  'user_group: org binding through same-org group grants org.read'
);

SELECT pg_temp.set_ctx('user_foreign_group');
SELECT is(
  public.rbac_org_ids_for_permission('org.read'),
  '{}'::uuid[],
  'user_foreign_group: group from another org grants nothing'
);

SELECT pg_temp.set_ctx('user_org_users_only');
SELECT is(
  public.rbac_org_ids_for_permission('org.read'),
  '{}'::uuid[],
  'user_org_users_only: org_users metadata row without role_bindings grants nothing'
);

SELECT pg_temp.set_ctx('user_expired');
SELECT is(
  public.rbac_org_ids_for_permission('org.read'),
  '{}'::uuid[],
  'user_expired: expired binding and mismatched-scope role binding grant nothing'
);

SELECT pg_temp.set_ctx('user_custom_hier');
SELECT is(
  public.rbac_org_ids_for_permission('org.read_audit'),
  ARRAY[pg_temp.tid('org_a')],
  'user_custom_hier: transitive custom org role hierarchy grants org.read_audit'
);

SELECT pg_temp.set_ctx(NULL, 'r49-key-org');
SELECT is(
  (SELECT array_agg(x ORDER BY x) FROM unnest(public.rbac_org_ids_for_permission('org.read')) AS x),
  (SELECT array_agg(x ORDER BY x) FROM unnest(ARRAY[pg_temp.tid('org_a'), pg_temp.tid('org_2fa'), pg_temp.tid('org_pw')]) AS x),
  'API key bypasses user 2FA and password policy just like rbac_check_permission_direct'
);

-- JWT wins when both JWT and capgkey header are present
SELECT pg_temp.set_ctx('user_org_users_only', 'r49-key-org');
SELECT is(
  public.rbac_org_ids_for_permission('org.read'),
  '{}'::uuid[],
  'when JWT and capgkey are both sent, JWT principal wins'
);

SELECT pg_temp.set_ctx(NULL, 'r49-key-expired');
SELECT is(
  public.rbac_org_ids_for_permission('org.read'),
  '{}'::uuid[],
  'expired API key gets empty org set'
);

SELECT pg_temp.set_ctx(NULL, NULL);
SELECT is(
  public.rbac_org_ids_for_permission('org.read'),
  '{}'::uuid[],
  'anon without session or API key gets empty org set'
);

-- =============================================================================
-- 3. rbac_direct_channel_ids_for_permission parity & security (tests 18-27)
-- =============================================================================

SELECT pg_temp.set_ctx('user_main');
SELECT is(
  public.rbac_direct_channel_ids_for_permission('channel.read'),
  ARRAY[949001::bigint],
  'user_main: ch_a1_1 allowed; ch_a1_2 denied by override; 2FA/pw/mismatched-owner channels excluded'
);

SELECT pg_temp.set_ctx('user_2fa');
SELECT is(
  public.rbac_direct_channel_ids_for_permission('channel.read'),
  ARRAY[949004::bigint],
  'user_2fa: channel in enforcing_2fa org allowed with MFA'
);

SELECT pg_temp.set_ctx('user_pw_ok');
SELECT is(
  public.rbac_direct_channel_ids_for_permission('channel.read'),
  ARRAY[949005::bigint],
  'user_pw_ok: channel in password-policy org allowed when compliant'
);

SELECT pg_temp.set_ctx('user_app_reader');
SELECT is(
  public.rbac_direct_channel_ids_for_permission('channel.read'),
  ARRAY[949003::bigint],
  'user_app_reader: explicit allow override grants channel when user has org binding'
);

SELECT pg_temp.set_ctx('user_stale_override');
SELECT is(
  public.rbac_direct_channel_ids_for_permission('channel.read'),
  '{}'::bigint[],
  'user_stale_override: allow override without active org binding grants nothing'
);

SELECT pg_temp.set_ctx('user_custom_hier');
SELECT is(
  public.rbac_direct_channel_ids_for_permission('channel.read'),
  ARRAY[949001::bigint],
  'user_custom_hier: transitive custom channel role hierarchy grants channel.read'
);

SELECT pg_temp.set_ctx(NULL, 'r49-key-org');
SELECT is(
  (SELECT array_agg(x ORDER BY x) FROM unnest(public.rbac_direct_channel_ids_for_permission('channel.read')) AS x),
  ARRAY[949001::bigint, 949003::bigint, 949004::bigint],
  'API key channel helper honors allow/deny overrides and bypasses user 2FA'
);

SELECT pg_temp.set_ctx(NULL, 'r49-key-ch-preview-ok');
SELECT is(
  public.rbac_direct_channel_ids_for_permission('channel.read'),
  ARRAY[949001::bigint],
  'API key with channel_preview and valid app_preview parent grants channel.read'
);

SELECT pg_temp.set_ctx(NULL, 'r49-key-ch-preview-orphan');
SELECT is(
  public.rbac_direct_channel_ids_for_permission('channel.read'),
  '{}'::bigint[],
  'API key with direct/orphan channel_preview without app_preview parent is denied'
);

SELECT pg_temp.set_ctx(NULL, 'r49-key-stale-ov');
SELECT is(
  public.rbac_direct_channel_ids_for_permission('channel.read'),
  '{}'::bigint[],
  'API key with stale allow override and no active org binding is denied'
);

-- =============================================================================
-- 4. channel_permission_override_readable_channel_ids parity (tests 28-34)
-- =============================================================================

SELECT pg_temp.set_ctx('user_main');
SELECT is(
  (SELECT array_agg(x ORDER BY x) FROM unnest(public.channel_permission_override_readable_channel_ids()) AS x),
  ARRAY[949001::bigint, 949002::bigint, 949003::bigint],
  'user_main: sees org_a app channels only; 2FA/pw/moved-app channels excluded'
);

SELECT pg_temp.set_ctx('user_app_mgr');
SELECT is(
  (SELECT array_agg(x ORDER BY x) FROM unnest(public.channel_permission_override_readable_channel_ids()) AS x),
  ARRAY[949001::bigint, 949002::bigint],
  'user_app_mgr: app_admin sees only channels of its managed app'
);

SELECT pg_temp.set_ctx('user_group');
SELECT is(
  public.channel_permission_override_readable_channel_ids(),
  ARRAY[949003::bigint],
  'user_group: group app_admin sees only channels of the group-managed app'
);

SELECT pg_temp.set_ctx('user_app_reader');
SELECT is(
  public.channel_permission_override_readable_channel_ids(),
  '{}'::bigint[],
  'user_app_reader: app_reader without app.update_user_roles sees no override channels'
);

SELECT pg_temp.set_ctx('user_custom_hier');
SELECT is(
  public.channel_permission_override_readable_channel_ids(),
  ARRAY[949003::bigint],
  'user_custom_hier: transitive custom app role grants override readability on app_a2'
);

SELECT pg_temp.set_ctx('user_org_users_only');
SELECT is(
  public.channel_permission_override_readable_channel_ids(),
  '{}'::bigint[],
  'user_org_users_only: org_users without role_bindings grants no override channels'
);

SELECT pg_temp.set_ctx(NULL, 'r49-key-org');
SELECT is(
  public.channel_permission_override_readable_channel_ids(),
  '{}'::bigint[],
  'API key without JWT sees no override channels'
);

-- =============================================================================
-- 5. deploy_history_* helpers parity vs rbac_check_permission_direct (tests 35-41)
-- =============================================================================

SELECT pg_temp.set_ctx('user_main');
SELECT is(
  rbac_internal.deploy_history_allowed_org_ids(),
  ARRAY[pg_temp.tid('org_a')],
  'deploy_history_allowed_org_ids blocks 2FA and password-policy orgs for user_main'
);

SELECT is(
  rbac_internal.deploy_history_allowed_app_ids(),
  '{}'::character varying[],
  'deploy_history_allowed_app_ids excludes moved app whose owner_org is no longer org_a'
);

SELECT results_eq(
  $$SELECT channel_id, allowed
    FROM rbac_internal.deploy_history_channel_candidates()
    ORDER BY channel_id$$,
  $$VALUES
    (949001::bigint, true),
    (949002::bigint, false),
    (949004::bigint, false),
    (949005::bigint, false),
    (949007::bigint, false)$$,
  'deploy_history_channel_candidates preserves denied rows (override, 2FA, pw policy, owner mismatch) with allowed=false'
);

SELECT pg_temp.set_ctx('user_app_reader');
SELECT is(
  rbac_internal.deploy_history_allowed_app_ids(),
  ARRAY['com.r49.app.a1']::character varying[],
  'deploy_history_allowed_app_ids grants app_a1 to app_reader'
);

SELECT results_eq(
  $$SELECT channel_id, allowed
    FROM rbac_internal.deploy_history_channel_candidates()
    ORDER BY channel_id$$,
  $$VALUES (949003::bigint, true)$$,
  'deploy_history_channel_candidates grants explicit allow override on ch_a2_1'
);

SELECT pg_temp.set_ctx('user_custom_hier');
SELECT ok(
  rbac_internal.deploy_history_allowed_org_ids() = ARRAY[pg_temp.tid('org_a')]
  AND rbac_internal.deploy_history_allowed_app_ids() = ARRAY['com.r49.app.a2']::character varying[]
  AND EXISTS (
    SELECT 1
    FROM rbac_internal.deploy_history_channel_candidates() AS c
    WHERE c.channel_id = 949001 AND c.allowed
  ),
  'deploy_history helpers resolve transitive custom role hierarchies across org, app, and channel scopes'
);

SELECT pg_temp.set_ctx(NULL, 'r49-key-org');
SELECT ok(
  rbac_internal.deploy_history_allowed_org_ids() = '{}'::uuid[]
  AND rbac_internal.deploy_history_allowed_app_ids() = '{}'::character varying[]
  AND NOT EXISTS (SELECT 1 FROM rbac_internal.deploy_history_channel_candidates()),
  'deploy_history helpers return empty when auth.uid() is NULL'
);

-- Exhaustive parity matrix: set-based helpers must match rbac_check_permission_direct
-- for every fixture user across every fixture org (org.read), evaluated in separate
-- statements so STABLE InitPlans reflect each user's JWT context.
CREATE FUNCTION pg_temp.verify_org_parity() RETURNS boolean
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_user text;
  v_all_orgs uuid[] := ARRAY[
    pg_temp.tid('org_a'), pg_temp.tid('org_2fa'), pg_temp.tid('org_pw'), pg_temp.tid('org_b')
  ];
  v_set_based uuid[];
  v_direct uuid[];
BEGIN
  FOREACH v_user IN ARRAY ARRAY[
    'user_main',
    'user_2fa',
    'user_pw_ok',
    'user_group',
    'user_foreign_group',
    'user_org_users_only',
    'user_app_mgr',
    'user_app_reader',
    'user_custom_hier',
    'user_stale_override',
    'user_expired'
  ]
  LOOP
    PERFORM pg_temp.set_ctx(v_user);

    SELECT COALESCE(array_agg(o_id ORDER BY o_id), '{}'::uuid[])
    INTO v_set_based
    FROM unnest(public.rbac_org_ids_for_permission('org.read')) AS o_id
    WHERE o_id = ANY(v_all_orgs);

    SELECT COALESCE(array_agg(o_id ORDER BY o_id), '{}'::uuid[])
    INTO v_direct
    FROM unnest(v_all_orgs) AS o_id
    WHERE public.rbac_check_permission_direct(
      'org.read', pg_temp.tid(v_user), o_id, NULL::character varying, NULL::bigint, NULL::text
    );

    IF v_set_based IS DISTINCT FROM v_direct THEN
      RAISE NOTICE 'parity mismatch for %: set_based=% direct=%', v_user, v_set_based, v_direct;
      RETURN false;
    END IF;
  END LOOP;

  RETURN true;
END;
$$;

SELECT ok(
  pg_temp.verify_org_parity(),
  'rbac_org_ids_for_permission matches rbac_check_permission_direct across all 11 fixture users x 4 orgs'
);

-- =============================================================================
-- 6. Same-statement DML CTE visibility regression (create_app_with_creator_binding)
-- =============================================================================
-- Mirrors backend/functions/_backend/public/app_queries/app/create_app_with_creator_binding.sql:
-- rbac_check_permission_direct must see the newly inserted public.apps row from
-- the preceding new_app CTE (requires rbac_resolve_permission_scope &
-- rbac_has_permission to remain VOLATILE so SPI takes a fresh snapshot).

CREATE FUNCTION pg_temp.create_app_with_creator_binding_count(
  p_creator_key text,
  p_app_id character varying
) RETURNS bigint
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_creator_id uuid := pg_temp.tid(p_creator_key);
  v_org_id uuid := pg_temp.tid('org_a');
  v_app_uuid uuid;
  v_binding_count bigint;
BEGIN
  WITH params AS (
    SELECT v_creator_id AS user_id
  ),
  new_app AS (
    INSERT INTO public.apps (owner_org, app_id, icon_url, name)
    VALUES (v_org_id, p_app_id, '', 'CTE App ' || p_creator_key)
    RETURNING *
  ),
  creator_binding AS (
    INSERT INTO public.role_bindings (
      principal_type, principal_id, role_id, scope_type, org_id, app_id, granted_by, reason, is_direct
    )
    SELECT
      public.rbac_principal_user(),
      params.user_id,
      r.id,
      public.rbac_scope_app(),
      new_app.owner_org,
      new_app.id,
      params.user_id,
      'App creator',
      true
    FROM new_app
    CROSS JOIN params
    INNER JOIN public.roles AS r
      ON r.name = public.rbac_role_app_admin()
      AND r.scope_type = public.rbac_scope_app()
    WHERE NOT public.rbac_check_permission_direct(
      public.rbac_perm_app_update_settings(),
      params.user_id,
      new_app.owner_org,
      new_app.app_id,
      NULL::bigint,
      NULL::text
    )
    ON CONFLICT DO NOTHING
  )
  SELECT new_app.id INTO v_app_uuid FROM new_app;

  SELECT pg_catalog.count(*)
  INTO v_binding_count
  FROM public.role_bindings AS rb
  INNER JOIN public.roles AS r ON r.id = rb.role_id
  WHERE rb.principal_type = public.rbac_principal_user()
    AND rb.principal_id = v_creator_id
    AND rb.scope_type = public.rbac_scope_app()
    AND rb.app_id = v_app_uuid
    AND r.name = public.rbac_role_app_admin();

  RETURN v_binding_count;
END;
$$;

SELECT pg_temp.set_ctx(NULL, NULL);

SELECT is(
  pg_temp.create_app_with_creator_binding_count('user_super_admin', 'com.r49.cte.superadmin'),
  0::bigint,
  'create_app_with_creator_binding CTE: org_super_admin gets 0 redundant app_admin bindings'
);

SELECT is(
  pg_temp.create_app_with_creator_binding_count('user_app_reader', 'com.r49.cte.member'),
  1::bigint,
  'create_app_with_creator_binding CTE: org_member gets 1 app_admin creator binding'
);

SELECT * FROM finish();

ROLLBACK;
