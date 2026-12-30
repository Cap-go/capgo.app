-- Parity, security, and performance tests for set-based
-- public.role_bindings_readable_ids(),
-- public.channel_forced_devices_manageable_scopes(),
-- guarded force_valid_owner_org_* triggers, and guarded
-- aggregate_build_log_to_daily_* triggers.
BEGIN;

SELECT plan(67);

-- =============================================================================
-- 1. Function metadata, grants, and set-based implementation assertions
-- =============================================================================

SELECT
    ok(
        (
            SELECT
                p.prosecdef
                AND p.provolatile = 's'
                AND p.proconfig = ARRAY['search_path=""']
                AND pg_catalog.pg_get_userbyid(p.proowner)::text = 'postgres'
            FROM pg_catalog.pg_proc AS p
            WHERE p.oid = 'public.role_bindings_readable_ids()'::regprocedure
        ),
        'role_bindings_readable_ids metadata preserved'
    );

SELECT
    ok(
        pg_catalog.has_function_privilege(
            'authenticated', 'public.role_bindings_readable_ids()', 'EXECUTE'
        )
        AND pg_catalog.has_function_privilege(
            'service_role', 'public.role_bindings_readable_ids()', 'EXECUTE'
        )
        AND NOT pg_catalog.has_function_privilege(
            'anon', 'public.role_bindings_readable_ids()', 'EXECUTE'
        )
        AND NOT pg_catalog.has_function_privilege(
            'public', 'public.role_bindings_readable_ids()', 'EXECUTE'
        ),
        'role_bindings_readable_ids grants preserved'
    );

SELECT
    ok(
        (
            SELECT
                p.prosrc NOT ILIKE '%rbac_check_permission_direct%'
                AND p.prosrc NOT ILIKE '%rbac_check_permission_request%'
            FROM pg_catalog.pg_proc AS p
            WHERE p.oid = 'public.role_bindings_readable_ids()'::regprocedure
        ),
        'role_bindings_readable_ids has no per-row RBAC helper calls'
    );

SELECT
    ok(
        (
            SELECT
                p.prosecdef
                AND p.provolatile = 's'
                AND p.proconfig = ARRAY['search_path=""']
                AND pg_catalog.pg_get_userbyid(p.proowner)::text = 'postgres'
            FROM pg_catalog.pg_proc AS p
            WHERE
                p.oid
                = 'public.channel_forced_devices_manageable_scopes()'
                ::regprocedure
        ),
        'channel_forced_devices_manageable_scopes metadata preserved'
    );

SELECT
    ok(
        pg_catalog.has_function_privilege(
            'anon',
            'public.channel_forced_devices_manageable_scopes()',
            'EXECUTE'
        )
        AND pg_catalog.has_function_privilege(
            'authenticated',
            'public.channel_forced_devices_manageable_scopes()',
            'EXECUTE'
        )
        AND pg_catalog.has_function_privilege(
            'service_role',
            'public.channel_forced_devices_manageable_scopes()',
            'EXECUTE'
        )
        AND NOT pg_catalog.has_function_privilege(
            'public',
            'public.channel_forced_devices_manageable_scopes()',
            'EXECUTE'
        ),
        'channel_forced_devices_manageable_scopes grants preserved'
    );

SELECT
    ok(
        (
            SELECT
                p.prosrc NOT ILIKE '%rbac_check_permission_request%'
                AND p.prosrc NOT ILIKE '%rbac_check_permission_direct%'
                AND p.prosrc NOT ILIKE '%rbac_org_ids_for_permission%'
                AND p.prosrc
                NOT ILIKE '%rbac_direct_channel_ids_for_permission%'
            FROM pg_catalog.pg_proc AS p
            WHERE
                p.oid
                = 'public.channel_forced_devices_manageable_scopes()'
                ::regprocedure
        ),
        'channel_forced_devices_manageable_scopes has no per-app RBAC loops'
    );

SELECT
    ok(
        (
            SELECT
                p.prosecdef
                AND p.proconfig = ARRAY['search_path=""']
                AND pg_catalog.pg_get_userbyid(p.proowner)::text = 'postgres'
            FROM pg_catalog.pg_proc AS p
            WHERE p.oid = 'public.auto_owner_org_by_app_id()'::regprocedure
        )
        AND pg_catalog.has_function_privilege(
            'service_role', 'public.auto_owner_org_by_app_id()', 'EXECUTE'
        )
        AND NOT pg_catalog.has_function_privilege(
            'anon', 'public.auto_owner_org_by_app_id()', 'EXECUTE'
        )
        AND NOT pg_catalog.has_function_privilege(
            'authenticated', 'public.auto_owner_org_by_app_id()', 'EXECUTE'
        ),
        'auto_owner_org_by_app_id metadata and grants preserved'
    );

SELECT
    ok(
        (
            SELECT
                p.prosecdef
                AND p.proconfig = ARRAY['search_path=""']
                AND pg_catalog.pg_get_userbyid(p.proowner)::text = 'postgres'
            FROM pg_catalog.pg_proc AS p
            WHERE p.oid = 'public.aggregate_build_log_to_daily()'::regprocedure
        )
        AND pg_catalog.has_function_privilege(
            'service_role', 'public.aggregate_build_log_to_daily()', 'EXECUTE'
        )
        AND NOT pg_catalog.has_function_privilege(
            'anon', 'public.aggregate_build_log_to_daily()', 'EXECUTE'
        )
        AND NOT pg_catalog.has_function_privilege(
            'authenticated', 'public.aggregate_build_log_to_daily()', 'EXECUTE'
        ),
        'aggregate_build_log_to_daily metadata and grants preserved'
    );

-- =============================================================================
-- 2. Helper functions and fixtures for RBAC parity
-- =============================================================================

CREATE FUNCTION pg_temp.r6_id(p_name text) RETURNS uuid
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT pg_catalog.md5('r6-3-parity-' || p_name)::uuid
$$;

CREATE FUNCTION pg_temp.r6_rb_labels(p_user text) RETURNS text[]
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  PERFORM pg_catalog.set_config('request.headers', '{}', true);
  PERFORM pg_catalog.set_config(
    'request.jwt.claims',
    CASE
      WHEN p_user IS NULL THEN ''
      ELSE pg_catalog.json_build_object(
        'sub',
        CASE
          WHEN p_user = 'platform_admin'
            THEN 'c591b04e-cf29-4945-b9a0-776d0672061a'::uuid
          ELSE pg_temp.r6_id(p_user)
        END,
        'role',
        'authenticated'
      )::text
    END,
    true
  );
  RETURN (
    SELECT COALESCE(
      pg_catalog.array_agg(
        COALESCE(b.reason, ids.id::text) ORDER BY b.reason COLLATE "C"
      ),
      '{}'::text[]
    )
    FROM pg_catalog.unnest(public.role_bindings_readable_ids()) AS ids (id)
    LEFT JOIN public.role_bindings AS b ON b.id = ids.id
    WHERE b.reason LIKE 'r6:%'
  );
END;
$$;

CREATE FUNCTION pg_temp.r6_cd_channel_names(
    p_user text, p_apikey text DEFAULT NULL
) RETURNS text[]
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF p_user IS NOT NULL THEN
    PERFORM pg_catalog.set_config('request.headers', '{}', true);
    PERFORM pg_catalog.set_config(
      'request.jwt.claims',
      pg_catalog.json_build_object(
        'sub',
        CASE
          WHEN p_user = 'platform_admin'
            THEN 'c591b04e-cf29-4945-b9a0-776d0672061a'::uuid
          ELSE pg_temp.r6_id(p_user)
        END,
        'role',
        'authenticated'
      )::text,
      true
    );
  ELSIF p_apikey IS NOT NULL THEN
    PERFORM pg_catalog.set_config('request.jwt.claims', '', true);
    PERFORM pg_catalog.set_config(
      'request.headers',
      pg_catalog.json_build_object('capgkey', p_apikey)::text,
      true
    );
  ELSE
    PERFORM pg_catalog.set_config('request.jwt.claims', '', true);
    PERFORM pg_catalog.set_config('request.headers', '{}', true);
  END IF;

  RETURN (
    SELECT COALESCE(
      pg_catalog.array_agg(c.name ORDER BY c.name COLLATE "C"),
      '{}'::text[]
    )
    FROM pg_catalog.unnest(
      public.channel_forced_devices_manageable_scopes()
    ) AS s (scope)
    INNER JOIN public.channels AS c
      ON (c.id::text || '|' || c.owner_org::text || '|' || c.app_id::text)
        = s.scope
    WHERE c.app_id LIKE 'com.r6parity.%'
  );
END;
$$;

CREATE FUNCTION pg_temp.r6_explain_triggers(p_sql text) RETURNS text[]
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_plan json;
BEGIN
  EXECUTE 'EXPLAIN (ANALYZE, FORMAT JSON) ' || p_sql INTO v_plan;
  RETURN COALESCE(
    (
      SELECT pg_catalog.array_agg(t ->> 'Trigger Name')
      FROM pg_catalog.json_array_elements(v_plan -> 0 -> 'Triggers') AS t
    ),
    '{}'::text[]
  );
END;
$$;

DO $$
BEGIN
  SET LOCAL session_replication_role = replica;

  INSERT INTO public.roles (id, name, scope_type, priority_rank) VALUES
    (pg_temp.r6_id('role_org_parent'), 'r6_org_parent', 'org', 1),
    (pg_temp.r6_id('role_app_parent'), 'r6_app_parent', 'app', 1),
    (pg_temp.r6_id('role_ch_parent'), 'r6_ch_parent', 'channel', 1);

  INSERT INTO public.role_hierarchy (parent_role_id, child_role_id)
  SELECT pg_temp.r6_id('role_org_parent'), r.id
  FROM public.roles AS r WHERE r.name = 'org_admin'
  UNION ALL
  SELECT pg_temp.r6_id('role_app_parent'), r.id
  FROM public.roles AS r WHERE r.name = 'app_admin'
  UNION ALL
  SELECT pg_temp.r6_id('role_ch_parent'), r.id
  FROM public.roles AS r WHERE r.name = 'channel_admin';

  INSERT INTO auth.users (
    id, email, aud, role, email_confirmed_at, created_at, updated_at
  )
  SELECT
    pg_temp.r6_id(u),
    'r6-' || u || '@example.com',
    'authenticated',
    'authenticated',
    now(),
    now(),
    now()
  FROM unnest(ARRAY[
    'org_admin', 'org_member', 'app_admin', 'app_reader', 'ch_admin',
    'ch_reader', 'grp_org_admin', 'grp_app_admin', 'foreign_grp',
    'hier_org_user', 'hier_app_user', 'hier_ch_user', 'user_2fa_fail',
    'user_2fa_ok', 'user_pwd_fail', 'user_pwd_ok', 'non_member'
  ]) AS u;

  INSERT INTO public.users (id, email)
  SELECT pg_temp.r6_id(u), 'r6-' || u || '@example.com'
  FROM unnest(ARRAY[
    'org_admin', 'org_member', 'app_admin', 'app_reader', 'ch_admin',
    'ch_reader', 'grp_org_admin', 'grp_app_admin', 'foreign_grp',
    'hier_org_user', 'hier_app_user', 'hier_ch_user', 'user_2fa_fail',
    'user_2fa_ok', 'user_pwd_fail', 'user_pwd_ok', 'non_member'
  ]) AS u;

  INSERT INTO auth_cf.mfa_factors (
    id, user_id, factor_type, status, created_at, updated_at, secret
  ) VALUES (
    gen_random_uuid(),
    pg_temp.r6_id('user_2fa_ok'),
    'totp',
    'verified',
    now(),
    now(),
    'r6-secret'
  );

  INSERT INTO public.orgs (
    id, created_by, name, management_email, enforcing_2fa,
    password_policy_config
  ) VALUES
    (
      pg_temp.r6_id('org_main'), pg_temp.r6_id('org_admin'),
      'r6-main', 'r6-main@example.com', false, NULL
    ),
    (
      pg_temp.r6_id('org_other'), pg_temp.r6_id('org_admin'),
      'r6-other', 'r6-other@example.com', false, NULL
    ),
    (
      pg_temp.r6_id('org_2fa'), pg_temp.r6_id('user_2fa_ok'),
      'r6-2fa', 'r6-2fa@example.com', true, NULL
    ),
    (
      pg_temp.r6_id('org_pwd'), pg_temp.r6_id('user_pwd_ok'),
      'r6-pwd', 'r6-pwd@example.com', false,
      '{"enabled": true, "min_length": 12}'::jsonb
    );

  INSERT INTO public.user_password_compliance (id, user_id, org_id, policy_hash)
  VALUES
    (
      940101, pg_temp.r6_id('user_pwd_ok'), pg_temp.r6_id('org_pwd'),
      public.get_password_policy_hash(
        '{"enabled": true, "min_length": 12}'::jsonb
      )
    ),
    (
      940102, pg_temp.r6_id('user_pwd_fail'), pg_temp.r6_id('org_pwd'),
      public.get_password_policy_hash(
        '{"enabled": true, "min_length": 8}'::jsonb
      )
    );

  INSERT INTO public.apps (id, app_id, icon_url, user_id, name, owner_org)
  VALUES
    (
      pg_temp.r6_id('app_m1'), 'com.r6parity.m1', '',
      pg_temp.r6_id('org_admin'), 'm1', pg_temp.r6_id('org_main')
    ),
    (
      pg_temp.r6_id('app_m2'), 'com.r6parity.m2', '',
      pg_temp.r6_id('org_admin'), 'm2', pg_temp.r6_id('org_main')
    ),
    (
      pg_temp.r6_id('app_o1'), 'com.r6parity.o1', '',
      pg_temp.r6_id('org_admin'), 'o1', pg_temp.r6_id('org_other')
    ),
    (
      pg_temp.r6_id('app_2fa'), 'com.r6parity.2fa', '',
      pg_temp.r6_id('user_2fa_ok'), '2fa', pg_temp.r6_id('org_2fa')
    ),
    (
      pg_temp.r6_id('app_pwd'), 'com.r6parity.pwd', '',
      pg_temp.r6_id('user_pwd_ok'), 'pwd', pg_temp.r6_id('org_pwd')
    );

  INSERT INTO public.channels (
    rbac_id, name, app_id, owner_org, created_by, public, ios, android, electron
  ) VALUES
    (
      pg_temp.r6_id('ch_m1a'), 'r6-m1-a', 'com.r6parity.m1',
      pg_temp.r6_id('org_main'), pg_temp.r6_id('org_admin'),
      false, true, true, true
    ),
    (
      pg_temp.r6_id('ch_m1b'), 'r6-m1-b', 'com.r6parity.m1',
      pg_temp.r6_id('org_main'), pg_temp.r6_id('org_admin'),
      false, true, true, true
    ),
    (
      pg_temp.r6_id('ch_m2a'), 'r6-m2-a', 'com.r6parity.m2',
      pg_temp.r6_id('org_main'), pg_temp.r6_id('org_admin'),
      false, true, true, true
    ),
    (
      pg_temp.r6_id('ch_o1a'), 'r6-o1-a', 'com.r6parity.o1',
      pg_temp.r6_id('org_other'), pg_temp.r6_id('org_admin'),
      false, true, true, true
    ),
    (
      pg_temp.r6_id('ch_2fa'), 'r6-2fa-a', 'com.r6parity.2fa',
      pg_temp.r6_id('org_2fa'), pg_temp.r6_id('user_2fa_ok'),
      false, true, true, true
    ),
    (
      pg_temp.r6_id('ch_pwd'), 'r6-pwd-a', 'com.r6parity.pwd',
      pg_temp.r6_id('org_pwd'), pg_temp.r6_id('user_pwd_ok'),
      false, true, true, true
    );

  INSERT INTO public.groups (id, org_id, name) VALUES
    (pg_temp.r6_id('grp_main_org'), pg_temp.r6_id('org_main'), 'r6 grp org'),
    (pg_temp.r6_id('grp_main_app'), pg_temp.r6_id('org_main'), 'r6 grp app'),
    (pg_temp.r6_id('grp_other'), pg_temp.r6_id('org_other'), 'r6 grp other');

  INSERT INTO public.group_members (group_id, user_id) VALUES
    (pg_temp.r6_id('grp_main_org'), pg_temp.r6_id('grp_org_admin')),
    (pg_temp.r6_id('grp_main_app'), pg_temp.r6_id('grp_app_admin')),
    (pg_temp.r6_id('grp_other'), pg_temp.r6_id('foreign_grp'));

  INSERT INTO public.apikeys (id, user_id, key, name, rbac_id, expires_at)
  VALUES
    (
      940201, pg_temp.r6_id('org_admin'), 'r6-key-org-admin',
      'r6 org key', pg_temp.r6_id('key_org'), NULL
    ),
    (
      940202, pg_temp.r6_id('org_admin'), 'r6-key-app-admin',
      'r6 app key', pg_temp.r6_id('key_app'), NULL
    ),
    (
      940203, pg_temp.r6_id('org_admin'), 'r6-key-ch-admin',
      'r6 ch key', pg_temp.r6_id('key_ch'), NULL
    ),
    (
      940204, pg_temp.r6_id('user_2fa_fail'), 'r6-key-2fa-org',
      'r6 2fa key', pg_temp.r6_id('key_2fa'), NULL
    ),
    (
      940205, pg_temp.r6_id('user_pwd_fail'), 'r6-key-pwd-org',
      'r6 pwd key', pg_temp.r6_id('key_pwd'), NULL
    ),
    (
      940206, pg_temp.r6_id('org_admin'), 'r6-key-no-bind',
      'r6 nobind key', pg_temp.r6_id('key_nobind'), NULL
    ),
    (
      940207, pg_temp.r6_id('org_admin'), 'r6-key-expired',
      'r6 exp key', pg_temp.r6_id('key_exp'), now() - interval '1 hour'
    );

  INSERT INTO public.role_bindings (
    id, reason, principal_type, principal_id, role_id, scope_type,
    org_id, app_id, channel_id, granted_by, expires_at
  )
  SELECT
    pg_temp.r6_id('rb_' || b.label),
    'r6:' || b.label,
    b.ptype,
    pg_temp.r6_id(b.principal),
    (SELECT r.id FROM public.roles AS r WHERE r.name = b.role_name),
    b.scope_type,
    pg_temp.r6_id(b.org_name),
    CASE WHEN b.app_name IS NOT NULL THEN pg_temp.r6_id(b.app_name) END,
    CASE WHEN b.ch_name IS NOT NULL THEN pg_temp.r6_id(b.ch_name) END,
    pg_temp.r6_id('org_admin'),
    CASE WHEN b.expired THEN now() - interval '1 hour' END
  FROM (VALUES
    (
      'org_admin', 'user', 'org_admin', 'org_super_admin',
      'org', 'org_main', NULL, NULL, false
    ),
    (
      'org_member', 'user', 'org_member', 'org_member',
      'org', 'org_main', NULL, NULL, false
    ),
    (
      'app_admin_m1', 'user', 'app_admin', 'app_admin',
      'app', 'org_main', 'app_m1', NULL, false
    ),
    (
      'app_reader_m1', 'user', 'app_reader', 'app_reader',
      'app', 'org_main', 'app_m1', NULL, false
    ),
    (
      'ch_admin_m1a', 'user', 'ch_admin', 'channel_admin',
      'channel', 'org_main', 'app_m1', 'ch_m1a', false
    ),
    (
      'ch_reader_m1a', 'user', 'ch_reader', 'channel_reader',
      'channel', 'org_main', 'app_m1', 'ch_m1a', false
    ),
    (
      'grp_org_admin', 'group', 'grp_main_org', 'org_admin',
      'org', 'org_main', NULL, NULL, false
    ),
    (
      'grp_app_admin_m2', 'group', 'grp_main_app', 'app_admin',
      'app', 'org_main', 'app_m2', NULL, false
    ),
    (
      'foreign_grp_m2', 'group', 'grp_other', 'app_admin',
      'app', 'org_main', 'app_m2', NULL, false
    ),
    (
      'hier_org_admin', 'user', 'hier_org_user', 'r6_org_parent',
      'org', 'org_main', NULL, NULL, false
    ),
    (
      'hier_app_admin_m2', 'user', 'hier_app_user', 'r6_app_parent',
      'app', 'org_main', 'app_m2', NULL, false
    ),
    (
      'hier_ch_admin_m2a', 'user', 'hier_ch_user', 'r6_ch_parent',
      'channel', 'org_main', 'app_m2', 'ch_m2a', false
    ),
    (
      '2fa_fail_org', 'user', 'user_2fa_fail', 'org_admin',
      'org', 'org_2fa', NULL, NULL, false
    ),
    (
      '2fa_ok_org', 'user', 'user_2fa_ok', 'org_admin',
      'org', 'org_2fa', NULL, NULL, false
    ),
    (
      'pwd_fail_org', 'user', 'user_pwd_fail', 'org_admin',
      'org', 'org_pwd', NULL, NULL, false
    ),
    (
      'pwd_ok_org', 'user', 'user_pwd_ok', 'org_admin',
      'org', 'org_pwd', NULL, NULL, false
    ),
    (
      'key_org_main', 'apikey', 'key_org', 'org_admin',
      'org', 'org_main', NULL, NULL, false
    ),
    (
      'key_app_m1', 'apikey', 'key_app', 'app_admin',
      'app', 'org_main', 'app_m1', NULL, false
    ),
    (
      'key_ch_m2a', 'apikey', 'key_ch', 'channel_admin',
      'channel', 'org_main', 'app_m2', 'ch_m2a', false
    ),
    (
      'key_2fa_org', 'apikey', 'key_2fa', 'org_admin',
      'org', 'org_2fa', NULL, NULL, false
    ),
    (
      'key_pwd_org', 'apikey', 'key_pwd', 'org_admin',
      'org', 'org_pwd', NULL, NULL, false
    ),
    (
      'key_exp_org', 'apikey', 'key_exp', 'org_admin',
      'org', 'org_main', NULL, NULL, false
    ),
    (
      'stale_moved_m1', 'user', 'non_member', 'app_reader',
      'app', 'org_other', 'app_m1', NULL, false
    ),
    (
      'other_org_m', 'user', 'org_member', 'org_member',
      'org', 'org_other', NULL, NULL, false
    )
  ) AS b (
    label, ptype, principal, role_name, scope_type, org_name,
    app_name, ch_name, expired
  );

  INSERT INTO public.channel_permission_overrides (
    principal_type, principal_id, channel_id, permission_key, is_allowed
  )
  SELECT
    v.ptype,
    pg_temp.r6_id(v.principal),
    c.id,
    public.rbac_perm_channel_manage_forced_devices(),
    v.is_allowed
  FROM (VALUES
    ('user', 'org_admin', 'r6-m1-b', false),
    ('user', 'app_admin', 'r6-m1-b', false),
    ('user', 'app_admin', 'r6-m2-a', true),
    ('user', 'ch_reader', 'r6-m2-a', true),
    ('apikey', 'key_org', 'r6-m2-a', false),
    ('apikey', 'key_app', 'r6-m2-a', true),
    ('apikey', 'key_nobind', 'r6-m1-a', true)
  ) AS v (ptype, principal, ch_name, is_allowed)
  INNER JOIN public.channels AS c ON c.name = v.ch_name;

  SET LOCAL session_replication_role = origin;
END;
$$;

-- =============================================================================
-- 3. role_bindings_readable_ids() exact parity assertions
-- =============================================================================

SELECT
    is(
        pg_temp.r6_rb_labels('org_admin'),
        ARRAY[
            'r6:app_admin_m1', 'r6:app_reader_m1', 'r6:ch_admin_m1a',
            'r6:ch_reader_m1a', 'r6:foreign_grp_m2', 'r6:grp_app_admin_m2',
            'r6:grp_org_admin', 'r6:hier_app_admin_m2',
            'r6:hier_ch_admin_m2a', 'r6:hier_org_admin', 'r6:key_app_m1',
            'r6:key_ch_m2a', 'r6:key_exp_org', 'r6:key_org_main',
            'r6:org_admin', 'r6:org_member', 'r6:stale_moved_m1'
        ],
        'org_admin reads org_main and stale moved-app bindings'
    );

SELECT
    is(
        pg_temp.r6_rb_labels('org_member'),
        '{}'::text[],
        'org_member reads no bindings'
    );

SELECT
    is(
        pg_temp.r6_rb_labels('app_admin'),
        ARRAY[
            'r6:app_admin_m1', 'r6:app_reader_m1', 'r6:ch_admin_m1a',
            'r6:ch_reader_m1a', 'r6:key_app_m1', 'r6:stale_moved_m1'
        ],
        'app_admin reads app and channel bindings for its app'
    );

SELECT
    is(
        pg_temp.r6_rb_labels('app_reader'),
        ARRAY[
            'r6:app_admin_m1', 'r6:app_reader_m1',
            'r6:key_app_m1', 'r6:stale_moved_m1'
        ],
        'app_reader reads app bindings only'
    );

SELECT
    is(
        pg_temp.r6_rb_labels('ch_admin'),
        '{}'::text[],
        'channel-only user reads no role_bindings'
    );

SELECT
    is(
        pg_temp.r6_rb_labels('grp_org_admin'),
        pg_temp.r6_rb_labels('org_admin'),
        'group-inherited org_admin matches direct org_admin'
    );

SELECT
    is(
        pg_temp.r6_rb_labels('grp_app_admin'),
        ARRAY[
            'r6:foreign_grp_m2', 'r6:grp_app_admin_m2',
            'r6:hier_app_admin_m2', 'r6:hier_ch_admin_m2a', 'r6:key_ch_m2a'
        ],
        'group-inherited app_admin reads m2 app and channel bindings'
    );

SELECT
    is(
        pg_temp.r6_rb_labels('foreign_grp'),
        '{}'::text[],
        'foreign-org group binding grants no visibility'
    );

SELECT
    is(
        pg_temp.r6_rb_labels('hier_org_user'),
        pg_temp.r6_rb_labels('org_admin'),
        'role_hierarchy parent org role inherits org_admin visibility'
    );

SELECT
    is(
        pg_temp.r6_rb_labels('hier_app_user'),
        pg_temp.r6_rb_labels('grp_app_admin'),
        'role_hierarchy parent app role inherits app_admin visibility'
    );

SELECT
    is(
        pg_temp.r6_rb_labels('user_2fa_fail'),
        '{}'::text[],
        'user without MFA reads no bindings in enforcing_2fa org'
    );

SELECT
    is(
        pg_temp.r6_rb_labels('user_2fa_ok'),
        ARRAY['r6:2fa_fail_org', 'r6:2fa_ok_org', 'r6:key_2fa_org'],
        'user with verified MFA reads bindings in enforcing_2fa org'
    );

SELECT
    is(
        pg_temp.r6_rb_labels('user_pwd_fail'),
        '{}'::text[],
        'user failing password policy reads no bindings'
    );

SELECT
    is(
        pg_temp.r6_rb_labels('user_pwd_ok'),
        ARRAY['r6:key_pwd_org', 'r6:pwd_fail_org', 'r6:pwd_ok_org'],
        'user passing password policy reads bindings'
    );

SELECT
    is(
        pg_temp.r6_rb_labels('platform_admin'),
        '{}'::text[],
        'platform admin without membership reads no isolated org bindings'
    );

SELECT
    is(
        pg_temp.r6_rb_labels('non_member'),
        '{}'::text[],
        'non-member reads no bindings'
    );

SELECT
    is(
        pg_temp.r6_rb_labels(NULL),
        '{}'::text[],
        'unauthenticated session reads no bindings'
    );

-- =============================================================================
-- 4. channel_forced_devices_manageable_scopes() exact parity assertions
-- =============================================================================

SELECT
    is(
        pg_temp.r6_cd_channel_names('org_admin'),
        ARRAY['r6-m1-a', 'r6-m2-a'],
        'org_admin scopes exclude deny override on r6-m1-b'
    );

SELECT
    is(
        pg_temp.r6_cd_channel_names('org_member'),
        '{}'::text[],
        'org_member has no forced-device scopes'
    );

SELECT
    is(
        pg_temp.r6_cd_channel_names('app_admin'),
        ARRAY['r6-m1-a', 'r6-m2-a'],
        'app_admin scopes apply deny on r6-m1-b and allow on r6-m2-a'
    );

SELECT
    is(
        pg_temp.r6_cd_channel_names('app_reader'),
        '{}'::text[],
        'app_reader has no forced-device scopes'
    );

SELECT
    is(
        pg_temp.r6_cd_channel_names('ch_admin'),
        ARRAY['r6-m1-a'],
        'direct channel_admin gets bound channel only'
    );

SELECT
    is(
        pg_temp.r6_cd_channel_names('ch_reader'),
        ARRAY['r6-m2-a'],
        'channel_reader with org binding gets allow override'
    );

SELECT
    is(
        pg_temp.r6_cd_channel_names('grp_org_admin'),
        ARRAY['r6-m1-a', 'r6-m1-b', 'r6-m2-a'],
        'group-inherited org_admin gets all org_main channels'
    );

SELECT
    is(
        pg_temp.r6_cd_channel_names('grp_app_admin'),
        ARRAY['r6-m2-a'],
        'group-inherited app_admin gets m2 channels only'
    );

SELECT
    is(
        pg_temp.r6_cd_channel_names('foreign_grp'),
        '{}'::text[],
        'foreign-org group gets no channel scopes'
    );

SELECT
    is(
        pg_temp.r6_cd_channel_names('hier_org_user'),
        ARRAY['r6-m1-a', 'r6-m1-b', 'r6-m2-a'],
        'role_hierarchy parent org role inherits forced-device scopes'
    );

SELECT
    is(
        pg_temp.r6_cd_channel_names('hier_app_user'),
        ARRAY['r6-m2-a'],
        'role_hierarchy parent app role inherits forced-device scopes'
    );

SELECT
    is(
        pg_temp.r6_cd_channel_names('hier_ch_user'),
        ARRAY['r6-m2-a'],
        'role_hierarchy parent channel role inherits forced-device scopes'
    );

SELECT
    is(
        pg_temp.r6_cd_channel_names('user_2fa_fail'),
        '{}'::text[],
        'JWT user without 2FA gets empty scopes in enforcing_2fa org'
    );

SELECT
    is(
        pg_temp.r6_cd_channel_names('user_2fa_ok'),
        ARRAY['r6-2fa-a'],
        'JWT user with verified MFA gets scopes in enforcing_2fa org'
    );

SELECT
    is(
        pg_temp.r6_cd_channel_names('user_pwd_fail'),
        '{}'::text[],
        'JWT user failing password policy gets empty scopes'
    );

SELECT
    is(
        pg_temp.r6_cd_channel_names('user_pwd_ok'),
        ARRAY['r6-pwd-a'],
        'JWT user passing password policy gets scopes'
    );

SELECT
    is(
        pg_temp.r6_cd_channel_names('platform_admin'),
        '{}'::text[],
        'platform admin without membership gets no isolated channel scopes'
    );

SELECT
    is(
        pg_temp.r6_cd_channel_names('non_member'),
        '{}'::text[],
        'non-member gets empty scopes'
    );

SELECT
    is(
        pg_temp.r6_cd_channel_names(NULL, NULL),
        '{}'::text[],
        'unauthenticated request gets empty scopes'
    );

SELECT
    is(
        pg_temp.r6_cd_channel_names(NULL, 'r6-key-org-admin'),
        ARRAY['r6-m1-a', 'r6-m1-b'],
        'org_admin API key excludes deny override on r6-m2-a'
    );

SELECT
    is(
        pg_temp.r6_cd_channel_names(NULL, 'r6-key-app-admin'),
        ARRAY['r6-m1-a', 'r6-m1-b', 'r6-m2-a'],
        'app_admin API key includes allow override on r6-m2-a'
    );

SELECT
    is(
        pg_temp.r6_cd_channel_names(NULL, 'r6-key-ch-admin'),
        ARRAY['r6-m2-a'],
        'channel_admin API key gets bound channel only'
    );

SELECT
    is(
        pg_temp.r6_cd_channel_names(NULL, 'r6-key-2fa-org'),
        ARRAY['r6-2fa-a'],
        'API key in enforcing_2fa org bypasses user 2FA gate'
    );

SELECT
    is(
        pg_temp.r6_cd_channel_names(NULL, 'r6-key-pwd-org'),
        ARRAY['r6-pwd-a'],
        'API key in password-policy org bypasses user password gate'
    );

SELECT
    is(
        pg_temp.r6_cd_channel_names(NULL, 'r6-key-no-bind'),
        '{}'::text[],
        'API key with allow override but no org binding gets empty scopes'
    );

SELECT
    is(
        pg_temp.r6_cd_channel_names(NULL, 'r6-key-expired'),
        '{}'::text[],
        'expired API key gets empty scopes'
    );

-- =============================================================================
-- 5. force_valid_owner_org_* trigger split, behavior, transfer_app, & no-op
-- =============================================================================

SELECT
    is(
        (
            SELECT count(*)::int
            FROM pg_catalog.pg_trigger AS t
            INNER JOIN pg_catalog.pg_class AS c ON t.tgrelid = c.oid
            INNER JOIN pg_catalog.pg_namespace AS n ON c.relnamespace = n.oid
            WHERE
                n.nspname = 'public'
                AND NOT t.tgisinternal
                AND c.relname IN (
                    'app_versions', 'app_versions_meta',
                    'channel_devices', 'channels'
                )
                AND (
                    (
                        t.tgname = 'force_valid_owner_org_' || c.relname
                        AND pg_catalog.pg_get_triggerdef(t.oid)
                        LIKE '%BEFORE INSERT ON%'
                    )
                    OR (
                        t.tgname
                        = 'force_valid_owner_org_' || c.relname || '_on_update'
                        AND pg_catalog.pg_get_triggerdef(t.oid)
                        LIKE '%BEFORE UPDATE ON%'
                        AND pg_catalog.pg_get_triggerdef(t.oid)
                        LIKE '%WHEN (%'
                    )
                )
        ),
        8,
        'all four force_valid_owner_org_* triggers are split and guarded'
    );

DO $$
BEGIN
  INSERT INTO public.apps (app_id, owner_org, name, icon_url, user_id)
  VALUES (
    'com.r6parity.trg', pg_temp.r6_id('org_main'),
    'Trg App', '', pg_temp.r6_id('org_admin')
  );

  INSERT INTO public.channels (
    name, app_id, owner_org, created_by, public, ios, android, electron
  ) VALUES (
    'r6-trg-ch', 'com.r6parity.trg', pg_temp.r6_id('org_other'),
    pg_temp.r6_id('org_admin'), false, true, true, true
  );

  INSERT INTO public.app_versions (app_id, owner_org, name, manifest_count)
  VALUES ('com.r6parity.trg', pg_temp.r6_id('org_other'), '1.0.0', 3);

  INSERT INTO public.app_versions_meta (id, app_id, owner_org, checksum, size)
  SELECT id, 'com.r6parity.trg', pg_temp.r6_id('org_other'), 'abc123', 123
  FROM public.app_versions
  WHERE app_id = 'com.r6parity.trg' AND name = '1.0.0';

  INSERT INTO public.channel_devices (channel_id, app_id, owner_org, device_id)
  SELECT id, 'com.r6parity.trg', pg_temp.r6_id('org_other'), 'r6-dev-1'
  FROM public.channels
  WHERE app_id = 'com.r6parity.trg' AND name = 'r6-trg-ch';
END;
$$;

SELECT
    is(
        (
            SELECT owner_org
            FROM public.channels
            WHERE app_id = 'com.r6parity.trg' AND name = 'r6-trg-ch'
        ),
        pg_temp.r6_id('org_main'),
        'BEFORE INSERT force_valid_owner_org_channels sets owner_org'
    );

SELECT
    is(
        (
            SELECT owner_org
            FROM public.app_versions
            WHERE app_id = 'com.r6parity.trg' AND name = '1.0.0'
        ),
        pg_temp.r6_id('org_main'),
        'BEFORE INSERT force_valid_owner_org_app_versions sets owner_org'
    );

SELECT
    is(
        (
            SELECT owner_org
            FROM public.app_versions_meta
            WHERE app_id = 'com.r6parity.trg'
            ORDER BY id
            LIMIT 1
        ),
        pg_temp.r6_id('org_main'),
        'BEFORE INSERT force_valid_owner_org_app_versions_meta sets owner_org'
    );

SELECT
    is(
        (
            SELECT owner_org
            FROM public.channel_devices
            WHERE app_id = 'com.r6parity.trg' AND device_id = 'r6-dev-1'
        ),
        pg_temp.r6_id('org_main'),
        'BEFORE INSERT force_valid_owner_org_channel_devices sets owner_org'
    );

SELECT
    throws_ok(
        $$UPDATE public.channel_devices
          SET app_id = 'com.r6parity.m1'
          WHERE app_id = 'com.r6parity.trg' AND device_id = 'r6-dev-1'$$,
        'P0001',
        'changing the app_id is not allowed',
        'guarded BEFORE UPDATE still rejects app_id change'
    );

UPDATE public.channel_devices
SET owner_org = pg_temp.r6_id('org_other')
WHERE app_id = 'com.r6parity.trg' AND device_id = 'r6-dev-1';

SELECT
    is(
        (
            SELECT owner_org
            FROM public.channel_devices
            WHERE app_id = 'com.r6parity.trg' AND device_id = 'r6-dev-1'
        ),
        pg_temp.r6_id('org_main'),
        'guarded BEFORE UPDATE snaps spoofed owner_org back to apps.owner_org'
    );

SELECT
    ok(
        NOT (
            'force_valid_owner_org_channel_devices_on_update' = any(
                pg_temp.r6_explain_triggers(
                    $$UPDATE public.channel_devices
                      SET updated_at = now() + interval '1 second'
                      WHERE app_id = 'com.r6parity.trg'
                        AND device_id = 'r6-dev-1'$$
                )
            )
        ),
        'unchanged-owner channel_devices UPDATE skips owner_org trigger'
    );

SELECT
    ok(
        NOT (
            'force_valid_owner_org_app_versions_on_update' = any(
                pg_temp.r6_explain_triggers(
                    $$UPDATE public.app_versions
                      SET manifest_count = 4
                      WHERE app_id = 'com.r6parity.trg' AND name = '1.0.0'$$
                )
            )
        ),
        'unchanged-owner app_versions UPDATE skips owner_org trigger'
    );

DO $$
BEGIN
  INSERT INTO public.role_bindings (
    principal_type, principal_id, role_id, scope_type, org_id, granted_by
  )
  SELECT
    'user', pg_temp.r6_id('org_admin'), r.id, 'org',
    pg_temp.r6_id('org_other'), pg_temp.r6_id('org_admin')
  FROM public.roles AS r
  WHERE r.name = 'org_super_admin';

  PERFORM pg_catalog.set_config('request.headers', '{}', true);
  PERFORM pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.json_build_object(
      'sub', pg_temp.r6_id('org_admin'), 'role', 'authenticated'
    )::text,
    true
  );
  PERFORM public.transfer_app('com.r6parity.trg', pg_temp.r6_id('org_other'));
END;
$$;

SELECT
    ok(
        (
            SELECT owner_org
            FROM public.apps
            WHERE app_id = 'com.r6parity.trg'
        ) = pg_temp.r6_id('org_other')
        AND (
            SELECT owner_org
            FROM public.channels
            WHERE app_id = 'com.r6parity.trg' AND name = 'r6-trg-ch'
        ) = pg_temp.r6_id('org_other')
        AND (
            SELECT owner_org
            FROM public.app_versions
            WHERE app_id = 'com.r6parity.trg' AND name = '1.0.0'
        ) = pg_temp.r6_id('org_other')
        AND (
            SELECT owner_org
            FROM public.app_versions_meta
            WHERE app_id = 'com.r6parity.trg'
            ORDER BY id
            LIMIT 1
        ) = pg_temp.r6_id('org_other')
        AND (
            SELECT owner_org
            FROM public.channel_devices
            WHERE app_id = 'com.r6parity.trg' AND device_id = 'r6-dev-1'
        ) = pg_temp.r6_id('org_other'),
        'transfer_app propagates new owner_org to all child tables'
    );

-- =============================================================================
-- 6. aggregate_build_log_to_daily_trigger split, behavior, & no-op skip
-- =============================================================================

SELECT
    is(
        (
            SELECT count(*)::int
            FROM pg_catalog.pg_trigger AS t
            INNER JOIN pg_catalog.pg_class AS c ON t.tgrelid = c.oid
            INNER JOIN pg_catalog.pg_namespace AS n ON c.relnamespace = n.oid
            WHERE
                n.nspname = 'public'
                AND NOT t.tgisinternal
                AND c.relname = 'build_logs'
                AND (
                    (
                        t.tgname = 'aggregate_build_log_to_daily_trigger'
                        AND pg_catalog.pg_get_triggerdef(t.oid)
                        LIKE '%AFTER INSERT OR DELETE ON%'
                    )
                    OR (
                        t.tgname
                        = 'aggregate_build_log_to_daily_on_update_trigger'
                        AND pg_catalog.pg_get_triggerdef(t.oid)
                        LIKE '%AFTER UPDATE ON%'
                        AND pg_catalog.pg_get_triggerdef(t.oid)
                        LIKE '%WHEN (%'
                    )
                )
        ),
        2,
        'aggregate_build_log_to_daily_trigger is split and guarded'
    );

INSERT INTO public.build_logs (
    org_id, user_id, build_id, platform, billable_seconds,
    build_time_unit, app_id, created_at
) VALUES (
    pg_temp.r6_id('org_other'),
    pg_temp.r6_id('org_admin'),
    'r6-build-1',
    'ios',
    120,
    120,
    'com.r6parity.trg',
    '2026-12-29 10:00:00+00'::timestamptz
);

SELECT
    is(
        (
            SELECT build_time_unit
            FROM public.daily_build_time
            WHERE app_id = 'com.r6parity.trg' AND date = '2026-12-29'::date
        ),
        120::bigint,
        'INSERT on build_logs aggregates into daily_build_time'
    );

SELECT
    ok(
        NOT (
            'aggregate_build_log_to_daily_on_update_trigger' = any(
                pg_temp.r6_explain_triggers(
                    $$UPDATE public.build_logs
                      SET build_time_unit = 180,
                          created_at = '2026-12-29 15:30:00+00'::timestamptz
                      WHERE build_id = 'r6-build-1'$$
                )
            )
        ),
        'same-UTC-date non-billable build_logs UPDATE skips trigger'
    );

UPDATE public.build_logs
SET billable_seconds = 300
WHERE build_id = 'r6-build-1';

SELECT
    is(
        (
            SELECT build_time_unit
            FROM public.daily_build_time
            WHERE app_id = 'com.r6parity.trg' AND date = '2026-12-29'::date
        ),
        300::bigint,
        'UPDATE changing billable_seconds adjusts daily_build_time'
    );

UPDATE public.build_logs
SET created_at = '2026-12-30 01:00:00+00'::timestamptz
WHERE build_id = 'r6-build-1';

SELECT
    ok(
        (
            SELECT build_time_unit
            FROM public.daily_build_time
            WHERE app_id = 'com.r6parity.trg' AND date = '2026-12-29'::date
        ) = 0
        AND (
            SELECT build_time_unit
            FROM public.daily_build_time
            WHERE app_id = 'com.r6parity.trg' AND date = '2026-12-30'::date
        ) = 300,
        'UPDATE changing created_at UTC date moves daily_build_time bucket'
    );

DELETE FROM public.build_logs
WHERE build_id = 'r6-build-1';

SELECT
    is(
        (
            SELECT build_time_unit
            FROM public.daily_build_time
            WHERE app_id = 'com.r6parity.trg' AND date = '2026-12-30'::date
        ),
        0::bigint,
        'DELETE on build_logs subtracts from daily_build_time'
    );

SELECT finish();

ROLLBACK;
