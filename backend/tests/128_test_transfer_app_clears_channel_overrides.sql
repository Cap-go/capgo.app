-- transfer_app removes channel_permission_overrides and old-org app-scoped role_bindings,
-- and keeps denies of destination-org principals.
BEGIN;

SELECT plan(60);

SELECT tests.authenticate_as_service_role();
SELECT tests.create_supabase_user('transfer_override_admin', 'transfer_override_admin@test.local');
SELECT tests.create_supabase_user('transfer_override_member', 'transfer_override_member@test.local');
SELECT tests.create_supabase_user('transfer_override_only', 'transfer_override_only@test.local');
SELECT tests.create_supabase_user('transfer_override_dual', 'transfer_override_dual@test.local');

INSERT INTO public.users (id, email, created_at, updated_at)
VALUES
  (tests.get_supabase_uid('transfer_override_admin'), 'transfer_override_admin@test.local', NOW(), NOW()),
  (tests.get_supabase_uid('transfer_override_member'), 'transfer_override_member@test.local', NOW(), NOW()),
  (tests.get_supabase_uid('transfer_override_only'), 'transfer_override_only@test.local', NOW(), NOW()),
  (tests.get_supabase_uid('transfer_override_dual'), 'transfer_override_dual@test.local', NOW(), NOW())
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.orgs (id, created_by, name, management_email)
VALUES
  (
    '12400000-0000-4000-8000-000000000124',
    tests.get_supabase_uid('transfer_override_admin'),
    'Transfer override source org',
    'transfer-override-source@test.local'
  ),
  (
    '12400000-0000-4000-8000-000000000125',
    tests.get_supabase_uid('transfer_override_admin'),
    'Transfer override destination org',
    'transfer-override-dest@test.local'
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
  tests.get_supabase_uid('transfer_override_admin'),
  roles.id,
  public.rbac_scope_org(),
  orgs.id,
  tests.get_supabase_uid('transfer_override_admin'),
  'pgTAP transfer channel overrides',
  true
FROM public.roles
CROSS JOIN (
  VALUES
    ('12400000-0000-4000-8000-000000000124'::uuid),
    ('12400000-0000-4000-8000-000000000125'::uuid)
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
  tests.get_supabase_uid('transfer_override_member'),
  roles.id,
  public.rbac_scope_org(),
  '12400000-0000-4000-8000-000000000124'::uuid,
  tests.get_supabase_uid('transfer_override_admin'),
  'pgTAP transfer channel overrides member',
  true
FROM public.roles
WHERE roles.name = public.rbac_role_org_member()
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
  tests.get_supabase_uid('transfer_override_only'),
  roles.id,
  public.rbac_scope_org(),
  '12400000-0000-4000-8000-000000000124'::uuid,
  tests.get_supabase_uid('transfer_override_admin'),
  'pgTAP transfer override-only principal',
  true
FROM public.roles
WHERE roles.name = public.rbac_role_org_member()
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
  tests.get_supabase_uid('transfer_override_dual'),
  roles.id,
  public.rbac_scope_org(),
  orgs.id,
  tests.get_supabase_uid('transfer_override_admin'),
  'pgTAP transfer dual-org member',
  true
FROM public.roles
CROSS JOIN (
  VALUES
    ('12400000-0000-4000-8000-000000000124'::uuid),
    ('12400000-0000-4000-8000-000000000125'::uuid)
) AS orgs(id)
WHERE roles.name = public.rbac_role_org_member()
  AND roles.scope_type = public.rbac_scope_org()
ON CONFLICT DO NOTHING;

INSERT INTO public.apps (app_id, icon_url, user_id, name, owner_org)
VALUES (
  'com.test.transfer.channel.overrides',
  '',
  tests.get_supabase_uid('transfer_override_admin'),
  'Transfer channel overrides app',
  '12400000-0000-4000-8000-000000000124'
)
ON CONFLICT (app_id) DO NOTHING;

INSERT INTO public.channels (id, name, app_id, owner_org, created_by)
VALUES
  (
    1240401,
    'transfer-overrides-a',
    'com.test.transfer.channel.overrides',
    '12400000-0000-4000-8000-000000000124',
    tests.get_supabase_uid('transfer_override_admin')
  ),
  (
    1240402,
    'transfer-overrides-b',
    'com.test.transfer.channel.overrides',
    '12400000-0000-4000-8000-000000000124',
    tests.get_supabase_uid('transfer_override_admin')
  )
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.app_versions (id, app_id, name, owner_org, user_id)
VALUES (
  12409901,
  'com.test.transfer.channel.overrides',
  '12409901',
  '12400000-0000-4000-8000-000000000124',
  tests.get_supabase_uid('transfer_override_admin')
)
ON CONFLICT (id) DO NOTHING;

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
  tests.get_supabase_uid('transfer_override_member'),
  roles.id,
  public.rbac_scope_channel(),
  '12400000-0000-4000-8000-000000000124'::uuid,
  apps.id,
  channels.rbac_id,
  tests.get_supabase_uid('transfer_override_admin'),
  'pgTAP transfer channel overrides channel developer',
  true
FROM public.roles
CROSS JOIN public.apps
CROSS JOIN public.channels
WHERE roles.name = public.rbac_role_channel_developer()
  AND roles.scope_type = public.rbac_scope_channel()
  AND apps.app_id = 'com.test.transfer.channel.overrides'
  AND channels.id = 1240402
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
  tests.get_supabase_uid('transfer_override_member'),
  roles.id,
  public.rbac_scope_bundle(),
  '12400000-0000-4000-8000-000000000124'::uuid,
  apps.id,
  12409901,
  tests.get_supabase_uid('transfer_override_admin'),
  'pgTAP transfer channel overrides bundle reader',
  true
FROM public.roles
CROSS JOIN public.apps
WHERE roles.name = public.rbac_role_bundle_reader()
  AND roles.scope_type = public.rbac_scope_bundle()
  AND apps.app_id = 'com.test.transfer.channel.overrides'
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
  tests.get_supabase_uid('transfer_override_admin'),
  roles.id,
  public.rbac_scope_app(),
  '12400000-0000-4000-8000-000000000125'::uuid,
  apps.id,
  tests.get_supabase_uid('transfer_override_admin'),
  'pgTAP transfer destination org app binding',
  true
FROM public.roles
CROSS JOIN public.apps
WHERE roles.name = public.rbac_role_app_reader()
  AND roles.scope_type = public.rbac_scope_app()
  AND apps.app_id = 'com.test.transfer.channel.overrides'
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
  tests.get_supabase_uid('transfer_override_member'),
  roles.id,
  public.rbac_scope_app(),
  '12400000-0000-4000-8000-000000000124'::uuid,
  apps.id,
  tests.get_supabase_uid('transfer_override_admin'),
  'pgTAP transfer old-org app-scoped binding',
  true
FROM public.roles
CROSS JOIN public.apps
WHERE roles.name = public.rbac_role_app_reader()
  AND roles.scope_type = public.rbac_scope_app()
  AND apps.app_id = 'com.test.transfer.channel.overrides'
ON CONFLICT DO NOTHING;

INSERT INTO public.orgs (id, created_by, name, management_email)
VALUES (
  '12499999-0000-4000-8000-000000000098',
  tests.get_supabase_uid('transfer_override_admin'),
  'Transfer override prior owner org',
  'transfer-override-prior@test.local'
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
  tests.get_supabase_uid('transfer_override_admin'),
  roles.id,
  public.rbac_scope_app(),
  '12499999-0000-4000-8000-000000000098'::uuid,
  apps.id,
  tests.get_supabase_uid('transfer_override_admin'),
  'pgTAP transfer prior-owner org app binding',
  true
FROM public.roles
CROSS JOIN public.apps
WHERE roles.name = public.rbac_role_app_reader()
  AND roles.scope_type = public.rbac_scope_app()
  AND apps.app_id = 'com.test.transfer.channel.overrides'
ON CONFLICT DO NOTHING;

INSERT INTO public.apps (app_id, icon_url, user_id, name, owner_org)
VALUES (
  'com.test.transfer.channel.overrides.control',
  '',
  tests.get_supabase_uid('transfer_override_admin'),
  'Transfer channel overrides control app',
  '12400000-0000-4000-8000-000000000124'
)
ON CONFLICT (app_id) DO NOTHING;

INSERT INTO public.channels (id, name, app_id, owner_org, created_by)
VALUES (
  1240499,
  'transfer-overrides-control',
  'com.test.transfer.channel.overrides.control',
  '12400000-0000-4000-8000-000000000124',
  tests.get_supabase_uid('transfer_override_admin')
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.apps (app_id, icon_url, user_id, name, owner_org)
VALUES (
  'com.test.transfer.channel.overrides.fails',
  '',
  tests.get_supabase_uid('transfer_override_admin'),
  'Transfer channel overrides fails app',
  '12400000-0000-4000-8000-000000000124'
)
ON CONFLICT (app_id) DO NOTHING;

INSERT INTO public.channels (id, name, app_id, owner_org, created_by)
VALUES (
  1240488,
  'transfer-overrides-fails',
  'com.test.transfer.channel.overrides.fails',
  '12400000-0000-4000-8000-000000000124',
  tests.get_supabase_uid('transfer_override_admin')
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.apps (app_id, icon_url, user_id, name, owner_org)
VALUES (
  'com.test.transfer.channel.overrides.sameorg',
  '',
  tests.get_supabase_uid('transfer_override_admin'),
  'Transfer channel overrides same-org app',
  '12400000-0000-4000-8000-000000000124'
)
ON CONFLICT (app_id) DO NOTHING;

INSERT INTO public.channels (id, name, app_id, owner_org, created_by)
VALUES (
  1240477,
  'transfer-overrides-sameorg',
  'com.test.transfer.channel.overrides.sameorg',
  '12400000-0000-4000-8000-000000000124',
  tests.get_supabase_uid('transfer_override_admin')
)
ON CONFLICT (id) DO NOTHING;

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
    tests.get_supabase_uid('transfer_override_member'),
    1240401,
    public.rbac_perm_channel_update_settings(),
    false
  ),
  (
    public.rbac_principal_user(),
    tests.get_supabase_uid('transfer_override_member'),
    1240402,
    public.rbac_perm_channel_update_settings(),
    true
  ),
  (
    public.rbac_principal_user(),
    tests.get_supabase_uid('transfer_override_only'),
    1240401,
    public.rbac_perm_channel_update_settings(),
    true
  ),
  (
    public.rbac_principal_user(),
    tests.get_supabase_uid('transfer_override_dual'),
    1240402,
    public.rbac_perm_channel_update_settings(),
    true
  );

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
    tests.get_supabase_uid('transfer_override_member'),
    1240499,
    public.rbac_perm_channel_read_history(),
    false
  ),
  (
    public.rbac_principal_user(),
    tests.get_supabase_uid('transfer_override_member'),
    1240488,
    public.rbac_perm_channel_read_history(),
    false
  ),
  (
    public.rbac_principal_user(),
    tests.get_supabase_uid('transfer_override_member'),
    1240477,
    public.rbac_perm_channel_read_history(),
    false
  );

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.channel_permission_overrides AS overrides
    INNER JOIN public.channels AS channels ON channels.id = overrides.channel_id
    WHERE channels.app_id = 'com.test.transfer.channel.overrides'
  ),
  4,
  'fixture has channel permission overrides on the transfer app'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.role_bindings AS bindings
    INNER JOIN public.apps AS apps ON apps.id = bindings.app_id
    INNER JOIN public.channels AS channels ON channels.rbac_id = bindings.channel_id
    WHERE apps.app_id = 'com.test.transfer.channel.overrides'
      AND bindings.principal_id = tests.get_supabase_uid('transfer_override_member')
      AND bindings.scope_type = public.rbac_scope_channel()
      AND channels.id = 1240402
  ),
  1,
  'fixture inserted one channel-scoped role_binding'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.role_bindings AS bindings
    INNER JOIN public.apps AS apps ON apps.id = bindings.app_id
    WHERE apps.app_id = 'com.test.transfer.channel.overrides'
      AND bindings.principal_id = tests.get_supabase_uid('transfer_override_member')
      AND bindings.scope_type = public.rbac_scope_bundle()
  ),
  1,
  'fixture inserted one bundle-scoped role_binding'
);

SELECT ok(
  public.rbac_check_permission_direct(
    public.rbac_perm_channel_update_settings(),
    tests.get_supabase_uid('transfer_override_only'),
    '12400000-0000-4000-8000-000000000124'::uuid,
    'com.test.transfer.channel.overrides',
    1240401,
    NULL::text
  ),
  'override-only principal has channel update_settings before transfer'
);

SELECT ok(
  public.rbac_check_permission_direct(
    public.rbac_perm_channel_update_settings(),
    tests.get_supabase_uid('transfer_override_member'),
    '12400000-0000-4000-8000-000000000124'::uuid,
    'com.test.transfer.channel.overrides',
    1240402,
    NULL::text
  ),
  'member has channel update_settings on the channel under test before transfer'
);

SELECT ok(
  public.rbac_check_permission_direct(
    public.rbac_perm_channel_update_settings(),
    tests.get_supabase_uid('transfer_override_admin'),
    '12400000-0000-4000-8000-000000000124'::uuid,
    'com.test.transfer.channel.overrides',
    1240402,
    NULL::text
  ),
  'org admin has channel access when the permission check uses the source org id before transfer'
);

SELECT ok(
  public.rbac_check_permission_direct(
    public.rbac_perm_channel_update_settings(),
    tests.get_supabase_uid('transfer_override_dual'),
    '12400000-0000-4000-8000-000000000124'::uuid,
    'com.test.transfer.channel.overrides',
    1240402,
    NULL::text
  ),
  'dual-org member keeps source-org allow override access before transfer'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.role_bindings AS bindings
    INNER JOIN public.apps AS apps ON apps.id = bindings.app_id
    WHERE apps.app_id = 'com.test.transfer.channel.overrides'
      AND bindings.org_id = '12400000-0000-4000-8000-000000000124'::uuid
      AND bindings.scope_type = public.rbac_scope_app()
  ),
  1,
  'fixture has one old-org app-scoped role_binding before transfer'
);

SELECT tests.authenticate_as('transfer_override_member');
SELECT throws_ok(
  $$
    SELECT public.transfer_app(
      'com.test.transfer.channel.overrides.fails',
      '12400000-0000-4000-8000-000000000125'::uuid
    )
  $$,
  'P0001',
  'Unable to process transfer request.',
  'unauthorized transfer_app leaves overrides in place'
);

SELECT tests.authenticate_as_service_role();
SELECT is(
  (
    SELECT count(*)::integer
    FROM public.channel_permission_overrides AS overrides
    INNER JOIN public.channels AS channels ON channels.id = overrides.channel_id
    WHERE channels.app_id = 'com.test.transfer.channel.overrides.fails'
  ),
  1,
  'failed transfer_app keeps channel permission overrides'
);

SELECT tests.authenticate_as_service_role();
SELECT is(
  (
    SELECT coalesce(array_length(transfer_history, 1), 0)
    FROM public.apps
    WHERE app_id = 'com.test.transfer.channel.overrides.sameorg'
  ),
  0,
  'same-org fixture app starts with empty transfer_history'
);

SELECT tests.authenticate_as('transfer_override_member');
SELECT throws_ok(
  $$
    SELECT public.transfer_app(
      'com.test.transfer.channel.overrides.sameorg',
      '12400000-0000-4000-8000-000000000124'::uuid
    )
  $$,
  'P0001',
  'Unable to process transfer request.',
  'same-org transfer_app is rejected for a caller without transfer rights'
);

SELECT throws_ok(
  $$
    SELECT public.transfer_app(
      'com.test.transfer.channel.overrides.sameorg',
      '12400000-0000-4000-8000-000000000125'::uuid
    )
  $$,
  'P0001',
  'Unable to process transfer request.',
  'cross-org transfer_app is rejected with the same error'
);

SELECT tests.clear_authentication();
SELECT set_config('role', 'postgres', true);
SELECT throws_ok(
  $$
    SELECT public.transfer_app(
      'com.test.transfer.channel.overrides.sameorg',
      '12400000-0000-4000-8000-000000000124'::uuid
    )
  $$,
  'P0001',
  'Unable to process transfer request.',
  'same-org transfer_app is rejected without authentication'
);

SELECT tests.authenticate_as('transfer_override_admin');
SELECT lives_ok(
  $$
    SELECT public.transfer_app(
      'com.test.transfer.channel.overrides.sameorg',
      '12400000-0000-4000-8000-000000000124'::uuid
    )
  $$,
  'transfer_app same-org is a no-op'
);

SELECT tests.authenticate_as_service_role();
SELECT is(
  (
    SELECT coalesce(array_length(transfer_history, 1), 0)
    FROM public.apps
    WHERE app_id = 'com.test.transfer.channel.overrides.sameorg'
  ),
  0,
  'same-org transfer leaves transfer_history length unchanged'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.channel_permission_overrides AS overrides
    INNER JOIN public.channels AS channels ON channels.id = overrides.channel_id
    WHERE channels.app_id = 'com.test.transfer.channel.overrides.sameorg'
  ),
  1,
  'same-org transfer keeps channel permission overrides'
);

SELECT tests.authenticate_as('transfer_override_admin');

SELECT lives_ok(
  $$
    SELECT public.transfer_app(
      'com.test.transfer.channel.overrides',
      '12400000-0000-4000-8000-000000000125'::uuid
    )
  $$,
  'transfer_app succeeds for authorized caller'
);

SELECT tests.authenticate_as_service_role();
SELECT is(
  (
    SELECT count(*)::integer
    FROM public.channel_permission_overrides AS overrides
    INNER JOIN public.channels AS channels ON channels.id = overrides.channel_id
    WHERE channels.app_id = 'com.test.transfer.channel.overrides'
  ),
  0,
  'channel permission overrides are removed after transfer'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.role_bindings AS bindings
    INNER JOIN public.apps AS apps ON apps.id = bindings.app_id
    WHERE apps.app_id = 'com.test.transfer.channel.overrides'
      AND bindings.org_id = '12400000-0000-4000-8000-000000000124'::uuid
      AND bindings.scope_type IN (
        public.rbac_scope_app(),
        public.rbac_scope_channel(),
        public.rbac_scope_bundle()
      )
  ),
  0,
  'old-org app-scoped role_bindings are cleared after transfer'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.role_bindings AS bindings
    INNER JOIN public.apps AS apps ON apps.id = bindings.app_id
    WHERE apps.app_id = 'com.test.transfer.channel.overrides'
      AND bindings.org_id = '12400000-0000-4000-8000-000000000125'::uuid
      AND bindings.scope_type = public.rbac_scope_app()
  ),
  1,
  'destination org app-scoped role_bindings are kept after transfer'
);

SELECT ok(
  NOT public.rbac_check_permission_direct(
    public.rbac_perm_channel_update_settings(),
    tests.get_supabase_uid('transfer_override_member'),
    '12400000-0000-4000-8000-000000000125'::uuid,
    'com.test.transfer.channel.overrides',
    1240402,
    NULL::text
  ),
  'former org member loses channel update_settings after transfer'
);

SELECT ok(
  NOT public.rbac_check_permission_direct(
    public.rbac_perm_channel_update_settings(),
    tests.get_supabase_uid('transfer_override_only'),
    '12400000-0000-4000-8000-000000000125'::uuid,
    'com.test.transfer.channel.overrides',
    1240401,
    NULL::text
  ),
  'override-only principal loses channel update_settings after transfer'
);

SELECT tests.authenticate_as_service_role();

SELECT ok(
  NOT public.rbac_check_permission_direct(
    public.rbac_perm_channel_update_settings(),
    tests.get_supabase_uid('transfer_override_admin'),
    '12400000-0000-4000-8000-000000000124'::uuid,
    'com.test.transfer.channel.overrides',
    1240402,
    NULL::text
  ),
  'service role sees org admin denied when the permission check uses the old org id after transfer'
);

SELECT ok(
  NOT public.rbac_check_permission_direct(
    public.rbac_perm_channel_update_settings(),
    tests.get_supabase_uid('transfer_override_dual'),
    '12400000-0000-4000-8000-000000000125'::uuid,
    'com.test.transfer.channel.overrides',
    1240402,
    NULL::text
  ),
  'dual-org member loses prior allow override access after transfer'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.role_bindings AS bindings
    INNER JOIN public.apps AS apps ON apps.id = bindings.app_id
    WHERE apps.app_id = 'com.test.transfer.channel.overrides'
      AND bindings.org_id IS DISTINCT FROM '12400000-0000-4000-8000-000000000125'::uuid
      AND bindings.scope_type IN (
        public.rbac_scope_app(),
        public.rbac_scope_channel(),
        public.rbac_scope_bundle()
      )
  ),
  0,
  'no non-destination app-scoped role_bindings remain after transfer'
);

SELECT tests.authenticate_as('transfer_override_admin');

SELECT is(
  (
    SELECT array_length(transfer_history, 1)
    FROM public.apps
    WHERE app_id = 'com.test.transfer.channel.overrides'
  ),
  1,
  'transferred app has one transfer_history entry before cooldown same-org call'
);

SELECT lives_ok(
  $$
    SELECT public.transfer_app(
      'com.test.transfer.channel.overrides',
      '12400000-0000-4000-8000-000000000125'::uuid
    )
  $$,
  'same-org transfer succeeds during cooldown window'
);

SELECT tests.authenticate_as_service_role();

SELECT is(
  (
    SELECT array_length(transfer_history, 1)
    FROM public.apps
    WHERE app_id = 'com.test.transfer.channel.overrides'
  ),
  1,
  'cooldown-window same-org transfer does not append transfer_history'
);

SELECT tests.authenticate_as_service_role();
SELECT is(
  (
    SELECT count(*)::integer
    FROM public.channel_permission_overrides AS overrides
    INNER JOIN public.channels AS channels ON channels.id = overrides.channel_id
    WHERE channels.app_id = 'com.test.transfer.channel.overrides.control'
  ),
  1,
  'channel permission overrides on other apps are kept'
);

SELECT is(
  (
    SELECT owner_org::text
    FROM public.apps
    WHERE app_id = 'com.test.transfer.channel.overrides'
  ),
  '12400000-0000-4000-8000-000000000125',
  'app owner_org moves to the destination org'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.channels
    WHERE app_id = 'com.test.transfer.channel.overrides'
      AND owner_org = '12400000-0000-4000-8000-000000000125'::uuid
  ),
  2,
  'transferred app keeps its two channels under the destination org'
);

SELECT is(
  (
    SELECT owner_org::text
    FROM public.channels
    WHERE id = 1240499
  ),
  '12400000-0000-4000-8000-000000000124',
  'control app channel stays in the source org'
);

SELECT is(
  (
    SELECT (transfer_history[array_length(transfer_history, 1)]->>'transferred_to')
    FROM public.apps
    WHERE app_id = 'com.test.transfer.channel.overrides'
  ),
  '12400000-0000-4000-8000-000000000125',
  'transfer_history records the destination org'
);

-- Leftover bindings of a third org where the transferring admin has no role.
SELECT tests.clear_authentication();
SELECT tests.authenticate_as_service_role();
SELECT tests.create_supabase_user('transfer_override_third', 'transfer_override_third@test.local');

INSERT INTO public.users (id, email, created_at, updated_at)
VALUES (tests.get_supabase_uid('transfer_override_third'), 'transfer_override_third@test.local', NOW(), NOW())
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.orgs (id, created_by, name, management_email)
VALUES (
  '12499999-0000-4000-8000-000000000097',
  tests.get_supabase_uid('transfer_override_third'),
  'Transfer override third org',
  'transfer-override-third-org@test.local'
);

INSERT INTO public.apps (app_id, icon_url, user_id, name, owner_org)
VALUES
  (
    'com.test.transfer.channel.overrides.thirdorg',
    '',
    tests.get_supabase_uid('transfer_override_admin'),
    'Transfer channel overrides third-org app',
    '12400000-0000-4000-8000-000000000124'
  ),
  (
    'com.test.transfer.channel.overrides.thirdowned',
    '',
    tests.get_supabase_uid('transfer_override_third'),
    'Transfer channel overrides app owned by the third org',
    '12499999-0000-4000-8000-000000000097'
  );

INSERT INTO public.channels (id, name, app_id, owner_org, created_by)
VALUES (
  1240466,
  'transfer-overrides-thirdorg',
  'com.test.transfer.channel.overrides.thirdorg',
  '12400000-0000-4000-8000-000000000124',
  tests.get_supabase_uid('transfer_override_admin')
);

INSERT INTO public.app_versions (id, app_id, name, owner_org, user_id)
VALUES (
  12409902,
  'com.test.transfer.channel.overrides.thirdorg',
  '12409902',
  '12400000-0000-4000-8000-000000000124',
  tests.get_supabase_uid('transfer_override_admin')
);

INSERT INTO public.role_bindings (
  principal_type,
  principal_id,
  role_id,
  scope_type,
  org_id,
  app_id,
  channel_id,
  bundle_id,
  granted_by,
  reason,
  is_direct
)
SELECT
  public.rbac_principal_user(),
  tests.get_supabase_uid('transfer_override_third'),
  roles.id,
  roles.scope_type,
  '12499999-0000-4000-8000-000000000097'::uuid,
  apps.id,
  CASE WHEN roles.scope_type = public.rbac_scope_channel() THEN channels.rbac_id END,
  CASE WHEN roles.scope_type = public.rbac_scope_bundle() THEN 12409902 END,
  tests.get_supabase_uid('transfer_override_third'),
  'pgTAP transfer third-org binding',
  true
FROM public.roles
INNER JOIN public.apps
  ON apps.app_id = 'com.test.transfer.channel.overrides.thirdorg'
  OR (
    apps.app_id = 'com.test.transfer.channel.overrides.thirdowned'
    AND roles.scope_type = public.rbac_scope_app()
  )
LEFT JOIN public.channels ON channels.app_id = apps.app_id
WHERE (roles.name, roles.scope_type) IN (
  (public.rbac_role_app_reader(), public.rbac_scope_app()),
  (public.rbac_role_channel_developer(), public.rbac_scope_channel()),
  (public.rbac_role_bundle_reader(), public.rbac_scope_bundle())
);

SELECT is(
  (
    SELECT array_agg(bindings.scope_type ORDER BY bindings.scope_type)
    FROM public.role_bindings AS bindings
    INNER JOIN public.apps AS apps ON apps.id = bindings.app_id
    WHERE apps.app_id = 'com.test.transfer.channel.overrides.thirdorg'
      AND bindings.org_id = '12499999-0000-4000-8000-000000000097'::uuid
  ),
  ARRAY['app', 'bundle', 'channel'],
  'fixture has third-org bindings on every app-level scope'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.role_bindings AS bindings
    WHERE bindings.org_id = '12499999-0000-4000-8000-000000000097'::uuid
      AND bindings.principal_id = tests.get_supabase_uid('transfer_override_admin')
  ),
  0,
  'transferring admin has no role in the third org'
);

-- Keep the admin JWT but bypass RLS, so the trigger itself is under test.
SELECT tests.authenticate_as('transfer_override_admin');
SELECT set_config('role', 'postgres', true);

SELECT throws_ok(
  $$
    DELETE FROM public.role_bindings AS bindings
    USING public.apps AS apps
    WHERE apps.id = bindings.app_id
      AND apps.app_id = 'com.test.transfer.channel.overrides.thirdorg'
      AND bindings.org_id = '12499999-0000-4000-8000-000000000097'::uuid
  $$,
  'P0001',
  'Admins cannot elevate privileges!',
  'deleting third-org bindings outside a transfer still checks the caller rank'
);

SELECT set_config('capgo.allow_owner_org_transfer', 'true', true);
SELECT throws_ok(
  $$
    DELETE FROM public.role_bindings AS bindings
    USING public.apps AS apps
    WHERE apps.id = bindings.app_id
      AND apps.app_id = 'com.test.transfer.channel.overrides.thirdowned'
  $$,
  'P0001',
  'Admins cannot elevate privileges!',
  'transfer cleanup cannot delete bindings of the org that owns the app'
);
SELECT throws_ok(
  $$
    DELETE FROM public.role_bindings AS bindings
    WHERE bindings.org_id = '12499999-0000-4000-8000-000000000097'::uuid
      AND bindings.scope_type = public.rbac_scope_org()
  $$,
  'P0001',
  NULL,
  'transfer cleanup cannot delete org-scoped bindings'
);
SELECT set_config('capgo.allow_owner_org_transfer', 'false', true);

SELECT tests.authenticate_as('transfer_override_admin');
SELECT lives_ok(
  $$
    SELECT public.transfer_app(
      'com.test.transfer.channel.overrides.thirdorg',
      '12400000-0000-4000-8000-000000000125'::uuid
    )
  $$,
  'transfer_app succeeds when a third org still has bindings on the app'
);

SELECT tests.authenticate_as_service_role();

SELECT is(
  (
    SELECT owner_org::text
    FROM public.apps
    WHERE app_id = 'com.test.transfer.channel.overrides.thirdorg'
  ),
  '12400000-0000-4000-8000-000000000125',
  'app with third-org bindings moves to the destination org'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.role_bindings AS bindings
    INNER JOIN public.apps AS apps ON apps.id = bindings.app_id
    WHERE apps.app_id = 'com.test.transfer.channel.overrides.thirdorg'
      AND bindings.org_id = '12499999-0000-4000-8000-000000000097'::uuid
  ),
  0,
  'third-org app, channel and bundle bindings are removed after transfer'
);

SELECT is(
  (
    SELECT array_agg(bindings.scope_type ORDER BY bindings.scope_type)
    FROM public.role_bindings AS bindings
    WHERE bindings.org_id = '12499999-0000-4000-8000-000000000097'::uuid
      AND bindings.principal_id = tests.get_supabase_uid('transfer_override_third')
  ),
  ARRAY['app', 'org'],
  'third-org bindings outside the transferred app are kept'
);

-- A live transfer keeps denies of destination-org principals. The kept
-- principals are org admins in both orgs, so only the deny can refuse the
-- permission on channel 1240455. Channel 1240456 is the control without a deny.
SELECT tests.clear_authentication();
SELECT tests.authenticate_as_service_role();
SELECT tests.create_supabase_user('transfer_override_deny', 'transfer_override_deny@test.local');

INSERT INTO public.users (id, email, created_at, updated_at)
VALUES (tests.get_supabase_uid('transfer_override_deny'), 'transfer_override_deny@test.local', NOW(), NOW())
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.apikeys (id, user_id, key, name)
VALUES
  (45124, tests.get_supabase_uid('transfer_override_deny'), 'transfer-override-dual-key', 'transfer-override-dual-key'),
  (45126, tests.get_supabase_uid('transfer_override_deny'), 'transfer-override-source-key', 'transfer-override-source-key');

INSERT INTO public.groups (id, org_id, name, created_by)
VALUES
  (
    '12400000-0000-4000-8000-000000000126',
    '12400000-0000-4000-8000-000000000124',
    'Transfer override source group',
    tests.get_supabase_uid('transfer_override_admin')
  ),
  (
    '12400000-0000-4000-8000-000000000127',
    '12400000-0000-4000-8000-000000000125',
    'Transfer override destination group',
    tests.get_supabase_uid('transfer_override_admin')
  );

CREATE TEMPORARY TABLE transfer_deny_principals ON COMMIT DROP AS
SELECT
  principals.label,
  principals.principal_type,
  principals.principal_id
FROM (
  VALUES
    ('dual user', public.rbac_principal_user(), tests.get_supabase_uid('transfer_override_deny')),
    ('dual apikey', public.rbac_principal_apikey(), (SELECT rbac_id FROM public.apikeys WHERE id = 45124)),
    ('source user', public.rbac_principal_user(), tests.get_supabase_uid('transfer_override_member')),
    ('source apikey', public.rbac_principal_apikey(), (SELECT rbac_id FROM public.apikeys WHERE id = 45126)),
    ('source group', public.rbac_principal_group(), '12400000-0000-4000-8000-000000000126'::uuid),
    ('destination group', public.rbac_principal_group(), '12400000-0000-4000-8000-000000000127'::uuid)
) AS principals (label, principal_type, principal_id);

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
  principals.principal_type,
  principals.principal_id,
  roles.id,
  public.rbac_scope_org(),
  orgs.id,
  tests.get_supabase_uid('transfer_override_admin'),
  'pgTAP transfer kept deny principal',
  true
FROM transfer_deny_principals AS principals
CROSS JOIN public.roles
CROSS JOIN (
  VALUES
    ('12400000-0000-4000-8000-000000000124'::uuid),
    ('12400000-0000-4000-8000-000000000125'::uuid)
) AS orgs (id)
WHERE roles.name = public.rbac_role_org_admin()
  AND roles.scope_type = public.rbac_scope_org()
  AND (
    principals.label IN ('dual user', 'dual apikey')
    OR (
      principals.label = 'source apikey'
      AND orgs.id = '12400000-0000-4000-8000-000000000124'::uuid
    )
  );

INSERT INTO public.apps (app_id, icon_url, user_id, name, owner_org)
VALUES (
  'com.test.transfer.channel.overrides.denies',
  '',
  tests.get_supabase_uid('transfer_override_admin'),
  'Transfer channel overrides denies app',
  '12400000-0000-4000-8000-000000000124'
);

INSERT INTO public.channels (id, name, app_id, owner_org, created_by)
VALUES
  (
    1240455,
    'transfer-overrides-denies',
    'com.test.transfer.channel.overrides.denies',
    '12400000-0000-4000-8000-000000000124',
    tests.get_supabase_uid('transfer_override_admin')
  ),
  (
    1240456,
    'transfer-overrides-allows',
    'com.test.transfer.channel.overrides.denies',
    '12400000-0000-4000-8000-000000000124',
    tests.get_supabase_uid('transfer_override_admin')
  );

-- Every principal has a deny on one channel and an allow on the other.
INSERT INTO public.channel_permission_overrides (
  principal_type,
  principal_id,
  channel_id,
  permission_key,
  is_allowed
)
SELECT
  principals.principal_type,
  principals.principal_id,
  targets.channel_id,
  public.rbac_perm_channel_update_settings(),
  targets.is_allowed
FROM transfer_deny_principals AS principals
CROSS JOIN (
  VALUES
    (1240455, false),
    (1240456, true)
) AS targets (channel_id, is_allowed);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.channel_permission_overrides
    WHERE channel_id IN (1240455, 1240456)
  ),
  12,
  'fixture has a deny and an allow for each principal'
);

SELECT tests.authenticate_as('transfer_override_admin');
SELECT lives_ok(
  $$
    SELECT public.transfer_app(
      'com.test.transfer.channel.overrides.denies',
      '12400000-0000-4000-8000-000000000125'::uuid
    )
  $$,
  'transfer_app succeeds for an app with deny overrides'
);

SELECT tests.authenticate_as_service_role();

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.channel_permission_overrides AS overrides
    INNER JOIN transfer_deny_principals AS principals
      ON principals.principal_type = overrides.principal_type
      AND principals.principal_id = overrides.principal_id
    WHERE overrides.channel_id = 1240455
      AND overrides.is_allowed IS FALSE
      AND principals.label = 'dual user'
  ),
  1,
  'deny of a dual-org user is kept after transfer'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.channel_permission_overrides AS overrides
    INNER JOIN transfer_deny_principals AS principals
      ON principals.principal_type = overrides.principal_type
      AND principals.principal_id = overrides.principal_id
    WHERE overrides.channel_id = 1240455
      AND overrides.is_allowed IS FALSE
      AND principals.label = 'dual apikey'
  ),
  1,
  'deny of a dual-org API key is kept after transfer'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.channel_permission_overrides AS overrides
    INNER JOIN transfer_deny_principals AS principals
      ON principals.principal_type = overrides.principal_type
      AND principals.principal_id = overrides.principal_id
    WHERE overrides.channel_id = 1240455
      AND overrides.is_allowed IS FALSE
      AND principals.label = 'destination group'
  ),
  1,
  'deny of a destination-org group is kept after transfer'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.channel_permission_overrides AS overrides
    INNER JOIN transfer_deny_principals AS principals
      ON principals.principal_type = overrides.principal_type
      AND principals.principal_id = overrides.principal_id
    WHERE overrides.channel_id = 1240455
      AND principals.label IN ('source user', 'source apikey', 'source group')
  ),
  0,
  'denies of source-only principals are deleted after transfer'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.channel_permission_overrides
    WHERE channel_id = 1240456
  ),
  0,
  'every allow is deleted after transfer, also for dual-org principals'
);

SELECT ok(
  NOT public.rbac_check_permission_direct(
    public.rbac_perm_channel_update_settings(),
    tests.get_supabase_uid('transfer_override_deny'),
    '12400000-0000-4000-8000-000000000125'::uuid,
    'com.test.transfer.channel.overrides.denies',
    1240455,
    NULL::text
  ),
  'kept deny still refuses the dual-org user after transfer'
);

SELECT ok(
  public.rbac_check_permission_direct(
    public.rbac_perm_channel_update_settings(),
    tests.get_supabase_uid('transfer_override_deny'),
    '12400000-0000-4000-8000-000000000125'::uuid,
    'com.test.transfer.channel.overrides.denies',
    1240456,
    NULL::text
  ),
  'dual-org user has the permission on the channel without a deny'
);

SELECT ok(
  NOT public.rbac_check_permission_direct(
    public.rbac_perm_channel_update_settings(),
    tests.get_supabase_uid('transfer_override_deny'),
    '12400000-0000-4000-8000-000000000125'::uuid,
    'com.test.transfer.channel.overrides.denies',
    1240455,
    'transfer-override-dual-key'
  ),
  'kept deny still refuses the dual-org API key after transfer'
);

SELECT ok(
  public.rbac_check_permission_direct(
    public.rbac_perm_channel_update_settings(),
    tests.get_supabase_uid('transfer_override_deny'),
    '12400000-0000-4000-8000-000000000125'::uuid,
    'com.test.transfer.channel.overrides.denies',
    1240456,
    'transfer-override-dual-key'
  ),
  'dual-org API key has the permission on the channel without a deny'
);

-- An app deleted and recreated under the same app_id and owner while transfer_app
-- waits for the org locks is another app: the transfer must not move it.
-- pgTAP has one session, so lock_rbac_orgs is wrapped for this transaction: its
-- first call replaces the app, which is what a session that held the lock would
-- have committed. tests/app-transfer-acl-writes.test.ts does it with two sessions.
-- The rejected call rolls the replacement back, so the wrapper reports through
-- sequences, which are not rolled back.
INSERT INTO public.apps (app_id, icon_url, user_id, name, owner_org)
VALUES (
  'com.test.transfer.channel.overrides.recreated',
  '',
  tests.get_supabase_uid('transfer_override_admin'),
  'Transfer channel overrides recreated app',
  '12400000-0000-4000-8000-000000000124'
);

SELECT tests.clear_authentication();
RESET ROLE;
CREATE SEQUENCE public.transfer_recreate_calls;
CREATE SEQUENCE public.transfer_recreate_new_ids;

CREATE FUNCTION public.transfer_recreate_access_rows() RETURNS void
LANGUAGE sql
SET search_path TO ''
AS $$
  INSERT INTO public.channels (id, name, app_id, owner_org, created_by)
  VALUES
    (
      1240457,
      'transfer-overrides-recreated-allow',
      'com.test.transfer.channel.overrides.recreated',
      '12400000-0000-4000-8000-000000000124',
      tests.get_supabase_uid('transfer_override_admin')
    ),
    (
      1240458,
      'transfer-overrides-recreated-deny',
      'com.test.transfer.channel.overrides.recreated',
      '12400000-0000-4000-8000-000000000124',
      tests.get_supabase_uid('transfer_override_admin')
    );

  INSERT INTO public.channel_permission_overrides (
    principal_type,
    principal_id,
    channel_id,
    permission_key,
    is_allowed
  )
  SELECT
    public.rbac_principal_user(),
    tests.get_supabase_uid('transfer_override_dual'),
    channels.id,
    public.rbac_perm_channel_update_settings(),
    channels.id = 1240457
  FROM public.channels
  WHERE channels.id IN (1240457, 1240458);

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
    tests.get_supabase_uid('transfer_override_dual'),
    roles.id,
    public.rbac_scope_app(),
    apps.owner_org,
    apps.id,
    tests.get_supabase_uid('transfer_override_admin'),
    'pgTAP transfer recreated app',
    true
  FROM public.roles
  CROSS JOIN public.apps
  WHERE roles.name = public.rbac_role_app_reader()
    AND roles.scope_type = public.rbac_scope_app()
    AND apps.app_id = 'com.test.transfer.channel.overrides.recreated';
$$;

SELECT public.transfer_recreate_access_rows();

ALTER FUNCTION public.lock_rbac_orgs(uuid, uuid) RENAME TO lock_rbac_orgs_before_wrap;

CREATE FUNCTION public.lock_rbac_orgs(
  p_first_org_id uuid,
  p_second_org_id uuid DEFAULT NULL::uuid
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_request_role text := pg_catalog.current_setting('request.jwt.claim.role', true);
  v_old_id uuid;
BEGIN
  PERFORM public.lock_rbac_orgs_before_wrap(p_first_org_id, p_second_org_id);

  -- The triggers of the writes below call this function again.
  IF pg_catalog.nextval('public.transfer_recreate_calls') > 1 THEN
    RETURN;
  END IF;

  PERFORM pg_catalog.set_config('request.jwt.claim.role', 'service_role', true);

  SELECT apps.id INTO v_old_id
  FROM public.apps
  WHERE apps.app_id = 'com.test.transfer.channel.overrides.recreated';

  DELETE FROM public.apps
  WHERE apps.app_id = 'com.test.transfer.channel.overrides.recreated';

  INSERT INTO public.apps (app_id, icon_url, user_id, name, owner_org)
  VALUES (
    'com.test.transfer.channel.overrides.recreated',
    '',
    tests.get_supabase_uid('transfer_override_admin'),
    'Transfer channel overrides recreated app',
    '12400000-0000-4000-8000-000000000124'
  );

  PERFORM public.transfer_recreate_access_rows();

  PERFORM pg_catalog.nextval('public.transfer_recreate_new_ids')
  FROM public.apps
  WHERE apps.app_id = 'com.test.transfer.channel.overrides.recreated'
    AND apps.owner_org = '12400000-0000-4000-8000-000000000124'
    AND apps.id <> v_old_id;

  PERFORM pg_catalog.set_config('request.jwt.claim.role', v_request_role, true);
END;
$$;

SELECT tests.authenticate_as('transfer_override_admin');
SELECT throws_ok(
  $$
    SELECT public.transfer_app(
      'com.test.transfer.channel.overrides.recreated',
      '12400000-0000-4000-8000-000000000125'::uuid
    )
  $$,
  'P0001',
  'Unable to process transfer request.',
  'transfer_app rejects an app recreated while it waited for the org locks'
);

SELECT tests.authenticate_as_service_role();

RESET ROLE;
SELECT ok(
  (SELECT is_called AND last_value = 1 FROM public.transfer_recreate_new_ids),
  'the app was recreated with another id under the same app_id and owner'
);

DROP FUNCTION public.lock_rbac_orgs(uuid, uuid);
ALTER FUNCTION public.lock_rbac_orgs_before_wrap(uuid, uuid) RENAME TO lock_rbac_orgs;
SELECT tests.authenticate_as_service_role();

SELECT is(
  (
    SELECT owner_org
    FROM public.apps
    WHERE app_id = 'com.test.transfer.channel.overrides.recreated'
  ),
  '12400000-0000-4000-8000-000000000124'::uuid,
  'app is not moved by the rejected transfer'
);

SELECT results_eq(
  $$
    SELECT channel_id, is_allowed
    FROM public.channel_permission_overrides
    WHERE channel_id IN (1240457, 1240458)
    ORDER BY channel_id
  $$,
  $$ VALUES (1240457::bigint, true), (1240458::bigint, false) $$,
  'rejected transfer keeps the allow and the deny of the app'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.role_bindings AS bindings
    INNER JOIN public.apps ON apps.id = bindings.app_id
    WHERE apps.app_id = 'com.test.transfer.channel.overrides.recreated'
      AND bindings.org_id = '12400000-0000-4000-8000-000000000124'
      AND bindings.reason = 'pgTAP transfer recreated app'
  ),
  1,
  'rejected transfer keeps the source org app binding'
);

SELECT tests.authenticate_as('transfer_override_admin');
SELECT lives_ok(
  $$
    SELECT public.transfer_app(
      'com.test.transfer.channel.overrides.recreated',
      '12400000-0000-4000-8000-000000000125'::uuid
    )
  $$,
  'transfer_app moves the app when nothing replaces it'
);

SELECT tests.clear_authentication();

SELECT * FROM finish();

ROLLBACK;
