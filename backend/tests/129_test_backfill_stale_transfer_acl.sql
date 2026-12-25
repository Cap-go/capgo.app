-- Backfill migration pattern for apps with transfer_history.
BEGIN;

SELECT plan(28);

SELECT tests.authenticate_as_service_role();
SELECT tests.create_supabase_user('backfill_transfer_admin', 'backfill_transfer_admin@test.local');
SELECT tests.create_supabase_user('backfill_transfer_member', 'backfill_transfer_member@test.local');

INSERT INTO public.users (id, email, created_at, updated_at)
VALUES
  (tests.get_supabase_uid('backfill_transfer_admin'), 'backfill_transfer_admin@test.local', NOW(), NOW()),
  (tests.get_supabase_uid('backfill_transfer_member'), 'backfill_transfer_member@test.local', NOW(), NOW())
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.orgs (id, created_by, name, management_email)
VALUES
  (
    '12500000-0000-4000-8000-000000000124',
    tests.get_supabase_uid('backfill_transfer_admin'),
    'Backfill transfer source org',
    'backfill-transfer-source@test.local'
  ),
  (
    '12500000-0000-4000-8000-000000000125',
    tests.get_supabase_uid('backfill_transfer_admin'),
    'Backfill transfer destination org',
    'backfill-transfer-dest@test.local'
  )
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.role_bindings (
  principal_type,
  principal_id,
  role_id,
  scope_type,
  org_id,
  granted_by,
  reason,
  is_direct
)
SELECT
  public.rbac_principal_user(),
  tests.get_supabase_uid('backfill_transfer_admin'),
  roles.id,
  public.rbac_scope_org(),
  orgs.id,
  tests.get_supabase_uid('backfill_transfer_admin'),
  'pgTAP backfill transfer acl',
  true
FROM public.roles
CROSS JOIN (
  VALUES
    ('12500000-0000-4000-8000-000000000124'::uuid),
    ('12500000-0000-4000-8000-000000000125'::uuid)
) AS orgs(id)
WHERE roles.name = public.rbac_role_org_super_admin()
  AND roles.scope_type = public.rbac_scope_org()
ON CONFLICT DO NOTHING;

INSERT INTO public.role_bindings (
  principal_type,
  principal_id,
  role_id,
  scope_type,
  org_id,
  granted_by,
  reason,
  is_direct
)
SELECT
  public.rbac_principal_user(),
  tests.get_supabase_uid('backfill_transfer_member'),
  roles.id,
  public.rbac_scope_org(),
  '12500000-0000-4000-8000-000000000124'::uuid,
  tests.get_supabase_uid('backfill_transfer_admin'),
  'pgTAP backfill transfer member source only',
  true
FROM public.roles
WHERE roles.name = public.rbac_role_org_member()
  AND roles.scope_type = public.rbac_scope_org()
ON CONFLICT DO NOTHING;

INSERT INTO public.apikeys (id, user_id, key, name)
VALUES (
  45125,
  tests.get_supabase_uid('backfill_transfer_admin'),
  'backfill-transfer-apikey',
  'backfill-transfer-apikey'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.role_bindings (
  principal_type,
  principal_id,
  role_id,
  scope_type,
  org_id,
  granted_by,
  reason,
  is_direct
)
SELECT
  public.rbac_principal_apikey(),
  ak.rbac_id,
  roles.id,
  public.rbac_scope_org(),
  '12500000-0000-4000-8000-000000000125'::uuid,
  tests.get_supabase_uid('backfill_transfer_admin'),
  'pgTAP backfill transfer apikey dest org',
  true
FROM public.roles
CROSS JOIN public.apikeys AS ak
WHERE roles.name = public.rbac_role_org_member()
  AND roles.scope_type = public.rbac_scope_org()
  AND ak.id = 45125
ON CONFLICT DO NOTHING;

INSERT INTO public.groups (id, org_id, name, created_by)
VALUES (
  '12500000-0000-4000-8000-000000000126',
  '12500000-0000-4000-8000-000000000125',
  'Backfill transfer dest group',
  tests.get_supabase_uid('backfill_transfer_admin')
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.apps (app_id, icon_url, user_id, name, owner_org, transfer_history)
VALUES (
  'com.test.backfill.transfer.acl',
  '',
  tests.get_supabase_uid('backfill_transfer_admin'),
  'Backfill transfer ACL app',
  '12500000-0000-4000-8000-000000000125',
  ARRAY[
    jsonb_build_object(
      'transferred_at', '2020-01-01T00:00:00Z',
      'transferred_from', '12500000-0000-4000-8000-000000000124',
      'transferred_to', '12500000-0000-4000-8000-000000000125'
    )
  ]
)
ON CONFLICT (app_id) DO NOTHING;

INSERT INTO public.apps (app_id, icon_url, user_id, name, owner_org, transfer_history)
VALUES (
  'com.test.backfill.transfer.acl.undated',
  '',
  tests.get_supabase_uid('backfill_transfer_admin'),
  'Backfill transfer ACL app without a transfer date',
  '12500000-0000-4000-8000-000000000125',
  ARRAY[jsonb_build_object('transferred_to', '12500000-0000-4000-8000-000000000125')]
)
ON CONFLICT (app_id) DO NOTHING;

INSERT INTO public.apps (app_id, icon_url, user_id, name, owner_org, transfer_history)
VALUES (
  'com.test.backfill.transfer.acl.malformed',
  '',
  tests.get_supabase_uid('backfill_transfer_admin'),
  'Backfill transfer ACL app with a malformed transfer date',
  '12500000-0000-4000-8000-000000000125',
  ARRAY[
    jsonb_build_object(
      'transferred_at', 'not-a-date',
      'transferred_to', '12500000-0000-4000-8000-000000000125'
    )
  ]
)
ON CONFLICT (app_id) DO NOTHING;

INSERT INTO public.apps (app_id, icon_url, user_id, name, owner_org)
VALUES (
  'com.test.backfill.transfer.acl.control',
  '',
  tests.get_supabase_uid('backfill_transfer_admin'),
  'Backfill transfer ACL control app',
  '12500000-0000-4000-8000-000000000125'
)
ON CONFLICT (app_id) DO NOTHING;

INSERT INTO public.channels (id, name, app_id, owner_org, created_by)
VALUES
  (
    1250501,
    'backfill-transfer-main',
    'com.test.backfill.transfer.acl',
    '12500000-0000-4000-8000-000000000125',
    tests.get_supabase_uid('backfill_transfer_admin')
  ),
  (
    1250502,
    'backfill-transfer-undated',
    'com.test.backfill.transfer.acl.undated',
    '12500000-0000-4000-8000-000000000125',
    tests.get_supabase_uid('backfill_transfer_admin')
  ),
  (
    1250503,
    'backfill-transfer-dates',
    'com.test.backfill.transfer.acl',
    '12500000-0000-4000-8000-000000000125',
    tests.get_supabase_uid('backfill_transfer_admin')
  ),
  (
    1250504,
    'backfill-transfer-malformed',
    'com.test.backfill.transfer.acl.malformed',
    '12500000-0000-4000-8000-000000000125',
    tests.get_supabase_uid('backfill_transfer_admin')
  ),
  (
    1250599,
    'backfill-transfer-control',
    'com.test.backfill.transfer.acl.control',
    '12500000-0000-4000-8000-000000000125',
    tests.get_supabase_uid('backfill_transfer_admin')
  )
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.app_versions (id, app_id, name, owner_org, user_id)
VALUES (
  12509901,
  'com.test.backfill.transfer.acl',
  '12509901',
  '12500000-0000-4000-8000-000000000125',
  tests.get_supabase_uid('backfill_transfer_admin')
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.role_bindings (
  principal_type,
  principal_id,
  role_id,
  scope_type,
  org_id,
  app_id,
  granted_by,
  reason,
  is_direct
)
SELECT
  public.rbac_principal_user(),
  tests.get_supabase_uid('backfill_transfer_member'),
  roles.id,
  public.rbac_scope_app(),
  '12500000-0000-4000-8000-000000000124'::uuid,
  apps.id,
  tests.get_supabase_uid('backfill_transfer_admin'),
  'pgTAP stale source app binding',
  true
FROM public.roles
CROSS JOIN public.apps
WHERE roles.name = public.rbac_role_app_reader()
  AND roles.scope_type = public.rbac_scope_app()
  AND apps.app_id = 'com.test.backfill.transfer.acl'
ON CONFLICT DO NOTHING;

INSERT INTO public.role_bindings (
  principal_type,
  principal_id,
  role_id,
  scope_type,
  org_id,
  app_id,
  bundle_id,
  granted_by,
  reason,
  is_direct
)
SELECT
  public.rbac_principal_user(),
  tests.get_supabase_uid('backfill_transfer_member'),
  roles.id,
  public.rbac_scope_bundle(),
  '12500000-0000-4000-8000-000000000124'::uuid,
  apps.id,
  12509901,
  tests.get_supabase_uid('backfill_transfer_admin'),
  'pgTAP stale source bundle binding',
  true
FROM public.roles
CROSS JOIN public.apps
WHERE roles.name = public.rbac_role_bundle_reader()
  AND roles.scope_type = public.rbac_scope_bundle()
  AND apps.app_id = 'com.test.backfill.transfer.acl'
ON CONFLICT DO NOTHING;

INSERT INTO public.role_bindings (
  principal_type,
  principal_id,
  role_id,
  scope_type,
  org_id,
  app_id,
  channel_id,
  granted_by,
  reason,
  is_direct
)
SELECT
  public.rbac_principal_user(),
  tests.get_supabase_uid('backfill_transfer_member'),
  roles.id,
  public.rbac_scope_channel(),
  '12500000-0000-4000-8000-000000000124'::uuid,
  apps.id,
  channels.rbac_id,
  tests.get_supabase_uid('backfill_transfer_admin'),
  'pgTAP stale source channel binding',
  true
FROM public.roles
CROSS JOIN public.apps
CROSS JOIN public.channels
WHERE roles.name = public.rbac_role_channel_reader()
  AND roles.scope_type = public.rbac_scope_channel()
  AND apps.app_id = 'com.test.backfill.transfer.acl'
  AND channels.id = 1250501
ON CONFLICT DO NOTHING;

INSERT INTO public.role_bindings (
  principal_type,
  principal_id,
  role_id,
  scope_type,
  org_id,
  app_id,
  channel_id,
  granted_by,
  reason,
  is_direct
)
SELECT
  public.rbac_principal_user(),
  tests.get_supabase_uid('backfill_transfer_member'),
  roles.id,
  public.rbac_scope_channel(),
  '12500000-0000-4000-8000-000000000124'::uuid,
  apps.id,
  channels.rbac_id,
  tests.get_supabase_uid('backfill_transfer_admin'),
  'pgTAP stale source channel binding on control app',
  true
FROM public.roles
CROSS JOIN public.apps
CROSS JOIN public.channels
WHERE roles.name = public.rbac_role_channel_reader()
  AND roles.scope_type = public.rbac_scope_channel()
  AND apps.app_id = 'com.test.backfill.transfer.acl.control'
  AND channels.id = 1250599
ON CONFLICT DO NOTHING;

INSERT INTO public.role_bindings (
  principal_type,
  principal_id,
  role_id,
  scope_type,
  org_id,
  app_id,
  granted_by,
  reason,
  is_direct
)
SELECT
  public.rbac_principal_user(),
  tests.get_supabase_uid('backfill_transfer_admin'),
  roles.id,
  public.rbac_scope_app(),
  '12500000-0000-4000-8000-000000000125'::uuid,
  apps.id,
  tests.get_supabase_uid('backfill_transfer_admin'),
  'pgTAP current dest app binding',
  true
FROM public.roles
CROSS JOIN public.apps
WHERE roles.name = public.rbac_role_app_admin()
  AND roles.scope_type = public.rbac_scope_app()
  AND apps.app_id = 'com.test.backfill.transfer.acl'
ON CONFLICT DO NOTHING;

INSERT INTO public.channel_permission_overrides (
  principal_type,
  principal_id,
  channel_id,
  permission_key,
  is_allowed
)
VALUES
  (
    public.rbac_principal_user(),
    tests.get_supabase_uid('backfill_transfer_member'),
    1250501,
    public.rbac_perm_channel_update_settings(),
    false
  ),
  (
    public.rbac_principal_user(),
    tests.get_supabase_uid('backfill_transfer_admin'),
    1250501,
    public.rbac_perm_channel_update_settings(),
    false
  ),
  (
    public.rbac_principal_group(),
    '12500000-0000-4000-8000-000000000126',
    1250501,
    public.rbac_perm_channel_read_history(),
    true
  ),
  (
    public.rbac_principal_apikey(),
    (SELECT rbac_id FROM public.apikeys WHERE id = 45125),
    1250501,
    public.rbac_perm_channel_read_history(),
    true
  ),
  (
    public.rbac_principal_user(),
    tests.get_supabase_uid('backfill_transfer_member'),
    1250599,
    public.rbac_perm_channel_update_settings(),
    false
  );

-- backfill_transfer_admin belongs to both orgs. These rows predate the transfer.
INSERT INTO public.channel_permission_overrides (
  principal_type,
  principal_id,
  channel_id,
  permission_key,
  is_allowed,
  created_at
)
SELECT
  public.rbac_principal_user(),
  tests.get_supabase_uid('backfill_transfer_admin'),
  fixture.channel_id,
  fixture.permission_key,
  fixture.is_allowed,
  '2019-01-01T00:00:00Z'::timestamptz
FROM (
  VALUES
    (1250501, public.rbac_perm_channel_read_history(), true),
    (1250501, public.rbac_perm_channel_promote_bundle(), false),
    (1250502, public.rbac_perm_channel_read_history(), true),
    (1250504, public.rbac_perm_channel_read_history(), true),
    (1250599, public.rbac_perm_channel_read_history(), true)
) AS fixture(channel_id, permission_key, is_allowed);

-- Same principal, dates around the last transfer (2020-01-01) and in the future.
-- clock_timestamp() is later than now(), like an allow that another session saved
-- while the migration waited for an org lock.
INSERT INTO public.channel_permission_overrides (
  principal_type,
  principal_id,
  channel_id,
  permission_key,
  is_allowed,
  created_at
)
SELECT
  public.rbac_principal_user(),
  tests.get_supabase_uid('backfill_transfer_admin'),
  1250503,
  fixture.permission_key,
  fixture.is_allowed,
  fixture.created_at
FROM (
  VALUES
    (public.rbac_perm_channel_read_history(), true, NOW() + interval '1 year'),
    (public.rbac_perm_channel_promote_bundle(), true, '2020-01-01T00:04:00Z'::timestamptz),
    (public.rbac_perm_channel_update_settings(), true, '2020-01-01T00:06:00Z'::timestamptz),
    (public.rbac_perm_channel_rollback_bundle(), false, NOW() + interval '1 year'),
    (public.rbac_perm_channel_read(), true, clock_timestamp())
) AS fixture(permission_key, is_allowed, created_at);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.role_bindings AS bindings
    INNER JOIN public.apps AS apps ON apps.id = bindings.app_id
    WHERE apps.app_id = 'com.test.backfill.transfer.acl'
      AND bindings.org_id = '12500000-0000-4000-8000-000000000124'::uuid
  ),
  3,
  'fixture has three stale source-org role_bindings on the transferred app'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.role_bindings AS bindings
    INNER JOIN public.apps AS apps ON apps.id = bindings.app_id
    WHERE apps.app_id = 'com.test.backfill.transfer.acl'
      AND bindings.org_id = '12500000-0000-4000-8000-000000000125'::uuid
  ),
  1,
  'fixture has one current owner-org app role_binding'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.role_bindings AS bindings
    INNER JOIN public.apps AS apps ON apps.id = bindings.app_id
    WHERE apps.app_id = 'com.test.backfill.transfer.acl.control'
      AND bindings.org_id = '12500000-0000-4000-8000-000000000124'::uuid
  ),
  1,
  'fixture has one stale source-org channel role_binding on the control app'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.channel_permission_overrides
    WHERE channel_id = 1250501
  ),
  6,
  'fixture has six overrides on the transferred app channel'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.channel_permission_overrides
    WHERE channel_id = 1250599
  ),
  2,
  'fixture has two overrides on the control app channel'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.channel_permission_overrides
    WHERE channel_id = 1250503
  ),
  5,
  'fixture has five overrides on the transferred app dates channel'
);

-- Same block as in 20261224210000 and 20261224230000.
DO $$
DECLARE
  v_org_ids uuid[];
  v_org_id uuid;
BEGIN
  SELECT pg_catalog.array_agg(DISTINCT bindings.org_id ORDER BY bindings.org_id)
  INTO v_org_ids
  FROM public.role_bindings AS bindings
  INNER JOIN public.apps AS apps ON apps.id = bindings.app_id
  WHERE bindings.scope_type IN (
      public.rbac_scope_app(),
      public.rbac_scope_channel(),
      public.rbac_scope_bundle()
    )
    AND bindings.org_id <> apps.owner_org
    AND COALESCE(pg_catalog.array_length(apps.transfer_history, 1), 0) > 0;

  FOREACH v_org_id IN ARRAY COALESCE(v_org_ids, '{}'::uuid[]) LOOP
    PERFORM public.lock_rbac_orgs(v_org_id);
  END LOOP;

  PERFORM apps.id
  FROM public.apps AS apps
  WHERE COALESCE(pg_catalog.array_length(apps.transfer_history, 1), 0) > 0
  ORDER BY apps.id
  FOR SHARE;

  DELETE FROM public.role_bindings AS bindings
  USING public.apps AS apps
  WHERE bindings.app_id = apps.id
    AND bindings.org_id = ANY (v_org_ids)
    AND bindings.scope_type IN (
      public.rbac_scope_app(),
      public.rbac_scope_channel(),
      public.rbac_scope_bundle()
    )
    AND bindings.org_id <> apps.owner_org
    AND COALESCE(pg_catalog.array_length(apps.transfer_history, 1), 0) > 0;

  DELETE FROM public.channel_permission_overrides AS overrides
  USING public.channels AS channels
  INNER JOIN public.apps AS apps ON apps.app_id = channels.app_id
  CROSS JOIN LATERAL (
    SELECT apps.transfer_history[pg_catalog.array_length(apps.transfer_history, 1)] ->> 'transferred_at' AS transferred_at
  ) AS last_transfer
  WHERE overrides.channel_id = channels.id
    AND COALESCE(pg_catalog.array_length(apps.transfer_history, 1), 0) > 0
    AND (
      NOT rbac_internal.channel_override_principal_in_org(
        overrides.principal_type,
        overrides.principal_id,
        apps.owner_org
      )
      OR (
        overrides.is_allowed
        AND (
          overrides.created_at <= COALESCE(
            CASE
              WHEN pg_catalog.pg_input_is_valid(last_transfer.transferred_at, 'timestamptz')
                THEN last_transfer.transferred_at::timestamptz + interval '5 minutes'
            END,
            'infinity'::timestamptz
          )
          OR overrides.created_at > pg_catalog.clock_timestamp()
        )
      )
    );
END;
$$;

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.role_bindings AS bindings
    INNER JOIN public.apps AS apps ON apps.id = bindings.app_id
    WHERE apps.app_id = 'com.test.backfill.transfer.acl'
      AND bindings.org_id = '12500000-0000-4000-8000-000000000124'::uuid
  ),
  0,
  'backfill removes stale source-org role_bindings on transferred app'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.role_bindings AS bindings
    INNER JOIN public.apps AS apps ON apps.id = bindings.app_id
    WHERE apps.app_id = 'com.test.backfill.transfer.acl'
      AND bindings.scope_type = public.rbac_scope_channel()
      AND bindings.org_id = '12500000-0000-4000-8000-000000000124'::uuid
  ),
  0,
  'backfill removes stale source-org channel role_bindings on transferred app'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.role_bindings AS bindings
    INNER JOIN public.apps AS apps ON apps.id = bindings.app_id
    WHERE apps.app_id = 'com.test.backfill.transfer.acl'
      AND bindings.org_id = '12500000-0000-4000-8000-000000000125'::uuid
      AND bindings.scope_type = public.rbac_scope_app()
  ),
  1,
  'backfill keeps current owner_org app role_bindings'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.channel_permission_overrides
    WHERE channel_id = 1250501
      AND principal_type = public.rbac_principal_user()
      AND principal_id = tests.get_supabase_uid('backfill_transfer_member')
  ),
  0,
  'backfill removes override for principal outside owner org'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.channel_permission_overrides
    WHERE channel_id = 1250501
      AND principal_id = tests.get_supabase_uid('backfill_transfer_admin')
      AND is_allowed
  ),
  0,
  'backfill removes an allow that predates the transfer for a principal in both orgs'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.channel_permission_overrides
    WHERE channel_id = 1250501
      AND principal_id = tests.get_supabase_uid('backfill_transfer_admin')
      AND permission_key = public.rbac_perm_channel_promote_bundle()
      AND NOT is_allowed
  ),
  1,
  'backfill keeps a deny that predates the transfer for a principal in the owner org'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.channel_permission_overrides
    WHERE channel_id = 1250503
      AND permission_key = public.rbac_perm_channel_read_history()
      AND is_allowed
  ),
  0,
  'backfill removes an allow dated in the future for a principal in both orgs'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.channel_permission_overrides
    WHERE channel_id = 1250503
      AND permission_key = public.rbac_perm_channel_promote_bundle()
      AND is_allowed
  ),
  0,
  'backfill removes an allow created 4 minutes after the last transfer'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.channel_permission_overrides
    WHERE channel_id = 1250503
      AND permission_key = public.rbac_perm_channel_update_settings()
      AND is_allowed
  ),
  1,
  'backfill keeps an allow created 6 minutes after the last transfer'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.channel_permission_overrides
    WHERE channel_id = 1250503
      AND permission_key = public.rbac_perm_channel_read()
      AND is_allowed
      AND created_at > now()
  ),
  1,
  'backfill keeps an allow created after its transaction started'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.channel_permission_overrides
    WHERE channel_id = 1250503
      AND permission_key = public.rbac_perm_channel_rollback_bundle()
      AND NOT is_allowed
  ),
  1,
  'backfill keeps a deny dated in the future for a principal in the owner org'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.channel_permission_overrides
    WHERE channel_id = 1250502
  ),
  0,
  'backfill removes an allow when the last transfer has no date'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.channel_permission_overrides
    WHERE channel_id = 1250504
  ),
  0,
  'backfill completes and removes an allow when the last transfer date is malformed'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.channel_permission_overrides
    WHERE channel_id = 1250599
      AND principal_id = tests.get_supabase_uid('backfill_transfer_admin')
      AND is_allowed
  ),
  1,
  'backfill keeps an old allow on an app without transfer_history'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.channel_permission_overrides
    WHERE channel_id = 1250501
      AND principal_type = public.rbac_principal_user()
      AND principal_id = tests.get_supabase_uid('backfill_transfer_admin')
      AND permission_key = public.rbac_perm_channel_update_settings()
  ),
  1,
  'backfill keeps override for principal in owner org'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.channel_permission_overrides
    WHERE channel_id = 1250501
      AND principal_type = public.rbac_principal_group()
  ),
  1,
  'backfill keeps a group allow granted after the transfer'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.channel_permission_overrides
    WHERE channel_id = 1250501
      AND principal_type = public.rbac_principal_apikey()
  ),
  1,
  'backfill keeps an apikey allow granted after the transfer'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.channel_permission_overrides
    WHERE channel_id = 1250599
  ),
  2,
  'backfill does not touch control app without transfer_history'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.role_bindings AS bindings
    INNER JOIN public.apps AS apps ON apps.id = bindings.app_id
    WHERE apps.app_id = 'com.test.backfill.transfer.acl.control'
      AND bindings.scope_type = public.rbac_scope_channel()
      AND bindings.org_id = '12500000-0000-4000-8000-000000000124'::uuid
  ),
  1,
  'backfill keeps stale channel role_bindings on control app without transfer_history'
);

SELECT ok(
  rbac_internal.channel_override_principal_in_org(
    public.rbac_principal_group(),
    '12500000-0000-4000-8000-000000000126',
    '12500000-0000-4000-8000-000000000125'::uuid
  ),
  'channel_override_principal_in_org is true for group in owner org'
);

SELECT ok(
  rbac_internal.channel_override_principal_in_org(
    public.rbac_principal_apikey(),
    (SELECT rbac_id FROM public.apikeys WHERE id = 45125),
    '12500000-0000-4000-8000-000000000125'::uuid
  ),
  'channel_override_principal_in_org is true for apikey with org binding'
);

SELECT ok(
  NOT rbac_internal.channel_override_principal_in_org(
    public.rbac_principal_user(),
    tests.get_supabase_uid('backfill_transfer_member'),
    '12500000-0000-4000-8000-000000000125'::uuid
  ),
  'channel_override_principal_in_org is false for user with only source-org membership'
);

SELECT tests.clear_authentication();

SELECT * FROM finish();

ROLLBACK;
