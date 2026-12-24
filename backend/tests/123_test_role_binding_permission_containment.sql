-- Permission containment for role bindings written directly through PostgREST.
-- The priority trigger also requires the request principal to hold every
-- permission of the target role (see migration 20261221100000).
BEGIN;

SELECT plan(100);

SELECT tests.create_supabase_user('containment_second_admin', 'containment-second-admin@test.local');
SELECT tests.create_supabase_user('containment_invitee', 'containment-invitee@test.local');

-- invite_user_to_org_rbac only matches users with a confirmed auth email.
UPDATE auth.users
SET email_confirmed_at = now()
WHERE id = tests.get_supabase_uid('containment_invitee');

INSERT INTO public.users (id, email, created_at, updated_at)
VALUES (tests.get_supabase_uid('containment_invitee'), 'containment-invitee@test.local', now(), now())
ON CONFLICT (id) DO NOTHING;

CREATE TEMP TABLE containment_ctx ON COMMIT DROP AS
SELECT
    '7a2c1d3e-0b4f-4c5d-8e6f-7a8b9c0d1e2f'::uuid AS org_id,
    tests.get_supabase_uid('test_admin') AS super_admin_id,
    tests.get_supabase_uid('test_user') AS org_admin_id,
    tests.get_supabase_uid('test_user2') AS member_id,
    tests.get_supabase_uid('containment_second_admin') AS second_super_admin_id,
    '8b3d2e4f-1c5a-4d6e-9f7a-8b9c0d1e2f3a'::uuid AS group_id,
    NULL::uuid AS apikey_rbac_id,
    NULL::uuid AS app_uuid,
    NULL::text AS public_app_id,
    NULL::uuid AS channel_rbac_id,
    NULL::text AS capgkey_value,
    NULL::uuid AS billing_role_id,
    NULL::uuid AS app_transfer_role_id;

GRANT SELECT ON containment_ctx TO authenticated, anon, service_role;

INSERT INTO public.orgs (id, created_by, name, management_email)
SELECT org_id, super_admin_id, 'Role containment test org', 'role-containment-test@capgo.app'
FROM containment_ctx;

INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by, reason, is_direct)
SELECT public.rbac_principal_user(), ctx.super_admin_id, roles.id, public.rbac_scope_org(), ctx.org_id, ctx.super_admin_id, 'containment test', true
FROM containment_ctx AS ctx
JOIN public.roles ON roles.name = public.rbac_role_org_super_admin() AND roles.scope_type = public.rbac_scope_org()
WHERE NOT EXISTS (
    SELECT 1
    FROM public.role_bindings AS existing
    WHERE existing.principal_type = public.rbac_principal_user()
        AND existing.principal_id = ctx.super_admin_id
        AND existing.org_id = ctx.org_id
        AND existing.scope_type = public.rbac_scope_org()
);

INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by, reason, is_direct)
SELECT public.rbac_principal_user(), ctx.second_super_admin_id, roles.id, public.rbac_scope_org(), ctx.org_id, ctx.super_admin_id, 'containment test', true
FROM containment_ctx AS ctx
JOIN public.roles ON roles.name = public.rbac_role_org_super_admin() AND roles.scope_type = public.rbac_scope_org();

INSERT INTO public.org_users (user_id, org_id, rbac_role_name)
SELECT org_admin_id, org_id, 'org_admin' FROM containment_ctx
UNION ALL
SELECT member_id, org_id, 'org_member' FROM containment_ctx;

DELETE FROM public.role_bindings
WHERE
    principal_type = public.rbac_principal_user()
    AND scope_type = public.rbac_scope_org()
    AND org_id = (SELECT org_id FROM containment_ctx)
    AND principal_id IN (SELECT org_admin_id FROM containment_ctx UNION ALL SELECT member_id FROM containment_ctx);

INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by, reason, is_direct)
SELECT public.rbac_principal_user(), ctx.org_admin_id, roles.id, public.rbac_scope_org(), ctx.org_id, ctx.super_admin_id, 'containment test', true
FROM containment_ctx AS ctx
JOIN public.roles ON roles.name = public.rbac_role_org_admin() AND roles.scope_type = public.rbac_scope_org()
UNION ALL
SELECT public.rbac_principal_user(), ctx.member_id, roles.id, public.rbac_scope_org(), ctx.org_id, ctx.super_admin_id, 'containment test', true
FROM containment_ctx AS ctx
JOIN public.roles ON roles.name = public.rbac_role_org_member() AND roles.scope_type = public.rbac_scope_org();

INSERT INTO public.groups (id, org_id, name, description, created_by)
SELECT group_id, org_id, 'Containment test group', 'containment test', super_admin_id
FROM containment_ctx;

UPDATE containment_ctx
SET apikey_rbac_id = tests.create_v2_apikey(
    987654321,
    (SELECT org_admin_id FROM containment_ctx),
    'containment-test-key-' || gen_random_uuid()::text,
    'containment test key',
    NULL,
    NULL
);

-- App, channel and test-only roles for scoped cases. The custom roles carry
-- app.transfer, which org_admin does not hold, so they must be refused.
UPDATE containment_ctx SET app_uuid = '9c4e3f5a-2d6b-4e7f-8a9b-0c1d2e3f4a5b'::uuid, public_app_id = 'com.test.role.containment';

INSERT INTO public.apps (id, app_id, icon_url, owner_org, name)
SELECT app_uuid, public_app_id, '', org_id, 'Role containment test app' FROM containment_ctx;

INSERT INTO public.channels (app_id, name, owner_org, created_by)
SELECT public_app_id, 'containment', org_id, super_admin_id FROM containment_ctx;

UPDATE containment_ctx
SET channel_rbac_id = (
    SELECT channels.rbac_id FROM public.channels
    WHERE channels.app_id = containment_ctx.public_app_id AND channels.name = 'containment'
);

INSERT INTO public.roles (name, scope_type, description, priority_rank, is_assignable)
VALUES
    ('test_containment_app_transfer', public.rbac_scope_app(), 'pgTAP only', 0, true),
    ('test_containment_channel_transfer', public.rbac_scope_channel(), 'pgTAP only', 0, true),
    ('test_containment_bundle_escalation', public.rbac_scope_bundle(), 'pgTAP only', 0, true);

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT roles.id, permissions.id
FROM public.roles
JOIN public.permissions ON permissions.key = public.rbac_perm_app_transfer()
WHERE roles.name IN (
    'test_containment_app_transfer',
    'test_containment_channel_transfer',
    'test_containment_bundle_escalation'
);

-- The anon role cannot read public.roles, so the API key cases use these ids.
UPDATE containment_ctx
SET
    billing_role_id = (
        SELECT id FROM public.roles
        WHERE name = public.rbac_role_org_billing_admin() AND scope_type = public.rbac_scope_org()
    ),
    app_transfer_role_id = (SELECT id FROM public.roles WHERE name = 'test_containment_app_transfer');

-- An org_admin API key used through the capgkey header (PostgREST anon role).
-- Its owner is the org_super_admin, so the key and its owner hold different
-- permissions and the denials below can only come from the key's bindings.
UPDATE containment_ctx SET capgkey_value = 'containment-capgkey-' || gen_random_uuid()::text;

SELECT tests.create_v2_apikey(
    987654322,
    (SELECT super_admin_id FROM containment_ctx),
    (SELECT capgkey_value FROM containment_ctx),
    'containment capgkey',
    (SELECT org_id FROM containment_ctx),
    public.rbac_role_org_admin()
);

-- 1) The exemption set is pinned: any change to org_member must be reviewed here.
SELECT
    is(
        (
            SELECT array_agg(permissions.key ORDER BY permissions.key)
            FROM public.role_permissions
            JOIN public.roles ON roles.id = role_permissions.role_id
            JOIN public.permissions ON permissions.id = role_permissions.permission_id
            WHERE roles.name = public.rbac_role_org_member()
        ),
        ARRAY['org.create_app', 'org.read', 'org.read_billing', 'org.read_members']::text[],
        'org_member permissions (the containment exemption set) are exactly the reviewed baseline'
    );

-- 2) No assignable role carries a platform permission.
SELECT
    is(
        (
            WITH RECURSIVE assignable_closure AS (
                SELECT
                    roles.id AS root_id,
                    roles.id AS role_id,
                    roles.scope_type AS root_scope_type
                FROM public.roles
                WHERE roles.is_assignable IS TRUE

                UNION

                -- Same traversal as rbac_has_permission: only children in the
                -- root role's scope are inherited.
                SELECT
                    assignable_closure.root_id,
                    role_hierarchy.child_role_id,
                    assignable_closure.root_scope_type
                FROM assignable_closure
                JOIN public.role_hierarchy ON role_hierarchy.parent_role_id = assignable_closure.role_id
                JOIN public.roles AS child
                    ON child.id = role_hierarchy.child_role_id
                    AND child.scope_type = assignable_closure.root_scope_type
            )
            SELECT count(*)::integer
            FROM assignable_closure
            JOIN public.role_permissions ON role_permissions.role_id = assignable_closure.role_id
            JOIN public.permissions ON permissions.id = role_permissions.permission_id
            WHERE permissions.key LIKE 'platform.%'
        ),
        0,
        'no assignable role carries a platform permission, directly or through role_hierarchy'
    );

-- 3) Clients cannot call the helper directly.
SELECT
    ok(
        NOT has_function_privilege('authenticated', 'public.assert_request_principal_holds_role_permissions(uuid, uuid, uuid, uuid, bigint)', 'EXECUTE'),
        'authenticated cannot execute the containment helper'
    );

SELECT tests.authenticate_as('test_user');

-- 4) org_admin cannot insert an API key binding to org_billing_admin.
SELECT
    throws_ok(
        $$INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by, reason, is_direct)
          SELECT public.rbac_principal_apikey(), ctx.apikey_rbac_id, roles.id, public.rbac_scope_org(), ctx.org_id, ctx.org_admin_id, 'direct write', true
          FROM containment_ctx AS ctx
          JOIN public.roles ON roles.name = public.rbac_role_org_billing_admin() AND roles.scope_type = public.rbac_scope_org()$$,
        '42501',
        'Cannot assign a role whose permissions exceed your own',
        'org_admin cannot bind an API key to org_billing_admin directly'
    );

-- 5) org_admin cannot insert a group binding to org_billing_admin.
SELECT
    throws_ok(
        $$INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by, reason, is_direct)
          SELECT public.rbac_principal_group(), ctx.group_id, roles.id, public.rbac_scope_org(), ctx.org_id, ctx.org_admin_id, 'direct write', true
          FROM containment_ctx AS ctx
          JOIN public.roles ON roles.name = public.rbac_role_org_billing_admin() AND roles.scope_type = public.rbac_scope_org()$$,
        '42501',
        'Cannot assign a role whose permissions exceed your own',
        'org_admin cannot bind a group to org_billing_admin directly'
    );

-- 6) org_admin cannot update a member binding to org_billing_admin.
SELECT
    throws_ok(
        $$UPDATE public.role_bindings
          SET role_id = (SELECT id FROM public.roles WHERE name = public.rbac_role_org_billing_admin() AND scope_type = public.rbac_scope_org())
          WHERE principal_type = public.rbac_principal_user()
            AND principal_id = (SELECT member_id FROM containment_ctx)
            AND org_id = (SELECT org_id FROM containment_ctx)
            AND scope_type = public.rbac_scope_org()$$,
        '42501',
        'Cannot assign a role whose permissions exceed your own',
        'org_admin cannot move a member binding to org_billing_admin directly'
    );

-- 7) org_admin can still bind an API key to org_member.
SELECT
    lives_ok(
        $$INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by, reason, is_direct)
          SELECT public.rbac_principal_apikey(), ctx.apikey_rbac_id, roles.id, public.rbac_scope_org(), ctx.org_id, ctx.org_admin_id, 'direct write', true
          FROM containment_ctx AS ctx
          JOIN public.roles ON roles.name = public.rbac_role_org_member() AND roles.scope_type = public.rbac_scope_org()$$,
        'org_admin can still bind an API key to org_member directly'
    );

SELECT tests.clear_authentication();
RESET ROLE;

SELECT
    ok(
        EXISTS (
            SELECT 1
            FROM public.role_bindings AS rb
            JOIN public.roles ON roles.id = rb.role_id AND roles.scope_type = rb.scope_type
            CROSS JOIN containment_ctx AS ctx
            WHERE rb.org_id = ctx.org_id
                AND rb.principal_type = public.rbac_principal_apikey()
                AND rb.principal_id = ctx.apikey_rbac_id
                AND rb.scope_type = public.rbac_scope_org()
                AND roles.name = public.rbac_role_org_member()
        ),
        'the API key org_member binding was written'
    );

SELECT tests.authenticate_as('test_user');

-- 8) org_admin can still bind a group to org_member.
SELECT
    lives_ok(
        $$INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by, reason, is_direct)
          SELECT public.rbac_principal_group(), ctx.group_id, roles.id, public.rbac_scope_org(), ctx.org_id, ctx.org_admin_id, 'direct write', true
          FROM containment_ctx AS ctx
          JOIN public.roles ON roles.name = public.rbac_role_org_member() AND roles.scope_type = public.rbac_scope_org()$$,
        'org_admin can still bind a group to org_member directly'
    );

SELECT tests.clear_authentication();
RESET ROLE;

SELECT
    ok(
        EXISTS (
            SELECT 1
            FROM public.role_bindings AS rb
            JOIN public.roles ON roles.id = rb.role_id AND roles.scope_type = rb.scope_type
            CROSS JOIN containment_ctx AS ctx
            WHERE rb.org_id = ctx.org_id
                AND rb.principal_type = public.rbac_principal_group()
                AND rb.principal_id = ctx.group_id
                AND rb.scope_type = public.rbac_scope_org()
                AND roles.name = public.rbac_role_org_member()
        ),
        'the group org_member binding was written'
    );

SELECT tests.authenticate_as('test_user');

-- 9) org_admin can still promote a member to org_admin (a role it fully holds).
SELECT
    lives_ok(
        $$UPDATE public.role_bindings
          SET role_id = (SELECT id FROM public.roles WHERE name = public.rbac_role_org_admin() AND scope_type = public.rbac_scope_org())
          WHERE principal_type = public.rbac_principal_user()
            AND principal_id = (SELECT member_id FROM containment_ctx)
            AND org_id = (SELECT org_id FROM containment_ctx)
            AND scope_type = public.rbac_scope_org()$$,
        'org_admin can still move a member binding to org_admin directly'
    );

SELECT tests.clear_authentication();
RESET ROLE;

SELECT
    is(
        (
            SELECT roles.name
            FROM public.role_bindings
            JOIN public.roles ON roles.id = role_bindings.role_id
            WHERE role_bindings.principal_type = public.rbac_principal_user()
                AND role_bindings.principal_id = (SELECT member_id FROM containment_ctx)
                AND role_bindings.org_id = (SELECT org_id FROM containment_ctx)
                AND role_bindings.scope_type = public.rbac_scope_org()
        ),
        'org_admin',
        'the allowed update was applied'
    );

-- 11) The super admin, who holds org.update_billing, can bind org_billing_admin.
SELECT tests.authenticate_as('test_admin');

SELECT
    lives_ok(
        $$UPDATE public.role_bindings
          SET role_id = (SELECT id FROM public.roles WHERE name = public.rbac_role_org_billing_admin() AND scope_type = public.rbac_scope_org())
          WHERE principal_type = public.rbac_principal_user()
            AND principal_id = (SELECT member_id FROM containment_ctx)
            AND org_id = (SELECT org_id FROM containment_ctx)
            AND scope_type = public.rbac_scope_org()$$,
        'org_super_admin can still bind org_billing_admin directly'
    );

SELECT tests.clear_authentication();
RESET ROLE;

SELECT
    is(
        (
            SELECT roles.name
            FROM public.role_bindings
            JOIN public.roles ON roles.id = role_bindings.role_id
            WHERE role_bindings.principal_type = public.rbac_principal_user()
                AND role_bindings.principal_id = (SELECT member_id FROM containment_ctx)
                AND role_bindings.org_id = (SELECT org_id FROM containment_ctx)
                AND role_bindings.scope_type = public.rbac_scope_org()
        ),
        'org_billing_admin',
        'the super admin update was applied'
    );

-- Scoped direct writes (app and channel) by the org_admin JWT caller.
SELECT tests.authenticate_as('test_user');

SELECT
    throws_ok(
        $$INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, granted_by, reason, is_direct)
          SELECT public.rbac_principal_group(), ctx.group_id, roles.id, public.rbac_scope_app(), ctx.org_id, ctx.app_uuid, ctx.org_admin_id, 'direct write', true
          FROM containment_ctx AS ctx
          JOIN public.roles ON roles.name = 'test_containment_app_transfer'$$,
        '42501',
        'Cannot assign a role whose permissions exceed your own',
        'org_admin cannot bind an app role carrying a permission it lacks'
    );

SELECT
    lives_ok(
        $$INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, granted_by, reason, is_direct)
          SELECT public.rbac_principal_group(), ctx.group_id, roles.id, public.rbac_scope_app(), ctx.org_id, ctx.app_uuid, ctx.org_admin_id, 'direct write', true
          FROM containment_ctx AS ctx
          JOIN public.roles ON roles.name = public.rbac_role_app_developer() AND roles.scope_type = public.rbac_scope_app()$$,
        'org_admin can still bind app_developer at app scope'
    );

SELECT tests.clear_authentication();
RESET ROLE;

SELECT
    ok(
        EXISTS (
            SELECT 1
            FROM public.role_bindings AS rb
            JOIN public.roles ON roles.id = rb.role_id AND roles.scope_type = rb.scope_type
            CROSS JOIN containment_ctx AS ctx
            WHERE rb.org_id = ctx.org_id
                AND rb.principal_type = public.rbac_principal_group()
                AND rb.principal_id = ctx.group_id
                AND rb.scope_type = public.rbac_scope_app()
                AND rb.app_id = ctx.app_uuid
                AND roles.name = public.rbac_role_app_developer()
        ),
        'the app_developer app binding was written'
    );

SELECT tests.authenticate_as('test_user');

SELECT
    throws_ok(
        $$INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, channel_id, granted_by, reason, is_direct)
          SELECT public.rbac_principal_group(), ctx.group_id, roles.id, public.rbac_scope_channel(), ctx.org_id, ctx.app_uuid, ctx.channel_rbac_id, ctx.org_admin_id, 'direct write', true
          FROM containment_ctx AS ctx
          JOIN public.roles ON roles.name = 'test_containment_channel_transfer'$$,
        '42501',
        'Cannot assign a role whose permissions exceed your own',
        'org_admin cannot bind a channel role carrying a permission it lacks'
    );

SELECT
    lives_ok(
        $$INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, channel_id, granted_by, reason, is_direct)
          SELECT public.rbac_principal_group(), ctx.group_id, roles.id, public.rbac_scope_channel(), ctx.org_id, ctx.app_uuid, ctx.channel_rbac_id, ctx.org_admin_id, 'direct write', true
          FROM containment_ctx AS ctx
          JOIN public.roles ON roles.name = public.rbac_role_channel_developer() AND roles.scope_type = public.rbac_scope_channel()$$,
        'org_admin can still bind channel_developer at channel scope'
    );

SELECT tests.clear_authentication();
RESET ROLE;

SELECT
    ok(
        EXISTS (
            SELECT 1
            FROM public.role_bindings AS rb
            JOIN public.roles ON roles.id = rb.role_id AND roles.scope_type = rb.scope_type
            CROSS JOIN containment_ctx AS ctx
            WHERE rb.org_id = ctx.org_id
                AND rb.principal_type = public.rbac_principal_group()
                AND rb.principal_id = ctx.group_id
                AND rb.scope_type = public.rbac_scope_channel()
                AND rb.channel_id = ctx.channel_rbac_id
                AND roles.name = public.rbac_role_channel_developer()
        ),
        'the channel_developer channel binding was written'
    );

SELECT tests.authenticate_as('test_user');

-- DELETE: a binding ranked above the caller cannot be removed, a lower one can.
SELECT
    throws_ok(
        $$DELETE FROM public.role_bindings
          WHERE principal_type = public.rbac_principal_user()
            AND principal_id = (SELECT super_admin_id FROM containment_ctx)
            AND org_id = (SELECT org_id FROM containment_ctx)
            AND scope_type = public.rbac_scope_org()$$,
        'P0001',
        'Admins cannot elevate privileges!',
        'org_admin cannot delete the org_super_admin binding'
    );

SELECT
    lives_ok(
        $$DELETE FROM public.role_bindings
          WHERE principal_type = public.rbac_principal_group()
            AND principal_id = (SELECT group_id FROM containment_ctx)
            AND org_id = (SELECT org_id FROM containment_ctx)
            AND scope_type = public.rbac_scope_org()$$,
        'org_admin can delete an org_member group binding'
    );

SELECT tests.clear_authentication();
RESET ROLE;

SELECT
    is(
        (
            SELECT count(*)::integer
            FROM public.role_bindings
            WHERE principal_type = public.rbac_principal_user()
                AND principal_id = (SELECT super_admin_id FROM containment_ctx)
                AND org_id = (SELECT org_id FROM containment_ctx)
                AND scope_type = public.rbac_scope_org()
        ),
        1,
        'the org_super_admin binding is still there'
    );

SELECT
    is(
        (
            SELECT count(*)::integer
            FROM public.role_bindings
            WHERE principal_type = public.rbac_principal_group()
                AND principal_id = (SELECT group_id FROM containment_ctx)
                AND org_id = (SELECT org_id FROM containment_ctx)
                AND scope_type = public.rbac_scope_org()
        ),
        0,
        'the org_member group binding was deleted'
    );

-- expires_at: extending or clearing it is rechecked, shortening it is not.
-- The member binding is org_billing_admin since case 11; expire it first.
UPDATE public.role_bindings
SET expires_at = now() - interval '1 day'
WHERE principal_type = public.rbac_principal_user()
    AND principal_id = (SELECT member_id FROM containment_ctx)
    AND org_id = (SELECT org_id FROM containment_ctx)
    AND scope_type = public.rbac_scope_org();

SELECT tests.authenticate_as('test_user');

SELECT
    throws_ok(
        $$UPDATE public.role_bindings
          SET expires_at = NULL
          WHERE principal_type = public.rbac_principal_user()
            AND principal_id = (SELECT member_id FROM containment_ctx)
            AND org_id = (SELECT org_id FROM containment_ctx)
            AND scope_type = public.rbac_scope_org()$$,
        '42501',
        'Cannot assign a role whose permissions exceed your own',
        'org_admin cannot reactivate an expired org_billing_admin binding'
    );

SELECT
    lives_ok(
        $$UPDATE public.role_bindings
          SET expires_at = now() - interval '2 days'
          WHERE principal_type = public.rbac_principal_user()
            AND principal_id = (SELECT member_id FROM containment_ctx)
            AND org_id = (SELECT org_id FROM containment_ctx)
            AND scope_type = public.rbac_scope_org()$$,
        'org_admin can still shorten an org_billing_admin binding'
    );

SELECT tests.clear_authentication();
RESET ROLE;

SELECT
    is(
        (SELECT expires_at FROM public.role_bindings WHERE principal_type = public.rbac_principal_user() AND principal_id = (SELECT member_id FROM containment_ctx) AND org_id = (SELECT org_id FROM containment_ctx) AND scope_type = public.rbac_scope_org()),
        now() - interval '2 days',
        'the shortened org_billing_admin binding stores the new expiry'
    );

-- Bundle scoped bindings require a non-expired org-scope membership on the target user.
UPDATE public.role_bindings
SET
    role_id = (
        SELECT roles.id
        FROM public.roles
        WHERE roles.name = public.rbac_role_org_member()
            AND roles.scope_type = public.rbac_scope_org()
    ),
    expires_at = NULL
WHERE principal_type = public.rbac_principal_user()
    AND principal_id = (SELECT member_id FROM containment_ctx)
    AND org_id = (SELECT org_id FROM containment_ctx)
    AND scope_type = public.rbac_scope_org();

-- Pointing a bundle binding at another bundle is rechecked like a role or scope change.
INSERT INTO public.app_versions (id, app_id, name, owner_org, user_id, storage_provider, deleted)
SELECT 12399001, ctx.public_app_id, 'containment-bundle-a', ctx.org_id, ctx.super_admin_id, 'r2', false
FROM containment_ctx AS ctx
UNION ALL
SELECT 12399002, ctx.public_app_id, 'containment-bundle-b', ctx.org_id, ctx.super_admin_id, 'r2', false
FROM containment_ctx AS ctx;

SELECT tests.clear_authentication();
RESET ROLE;

INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, bundle_id, granted_by, reason, is_direct)
SELECT public.rbac_principal_user(), ctx.member_id, roles.id, public.rbac_scope_bundle(), ctx.org_id, ctx.app_uuid, 12399001, ctx.super_admin_id, 'containment test', true
FROM containment_ctx AS ctx
JOIN public.roles ON roles.name = 'test_containment_bundle_escalation' AND roles.scope_type = public.rbac_scope_bundle();

SELECT tests.authenticate_as('test_user');

SELECT
    throws_ok(
        $$UPDATE public.role_bindings
          SET bundle_id = 12399002
          WHERE principal_type = public.rbac_principal_user()
            AND principal_id = (SELECT member_id FROM containment_ctx)
            AND org_id = (SELECT org_id FROM containment_ctx)
            AND scope_type = public.rbac_scope_bundle()
            AND bundle_id = 12399001$$,
        '42501',
        'Cannot assign a role whose permissions exceed your own',
        'org_admin cannot retarget a bundle binding to another bundle'
    );

-- Super-admin reactivation recheck runs against an expired org_billing_admin binding.
SELECT tests.clear_authentication();
RESET ROLE;

UPDATE public.role_bindings
SET
    role_id = (
        SELECT roles.id
        FROM public.roles
        WHERE roles.name = public.rbac_role_org_billing_admin()
            AND roles.scope_type = public.rbac_scope_org()
    ),
    expires_at = now() - interval '2 days'
WHERE principal_type = public.rbac_principal_user()
    AND principal_id = (SELECT member_id FROM containment_ctx)
    AND org_id = (SELECT org_id FROM containment_ctx)
    AND scope_type = public.rbac_scope_org();

SELECT tests.authenticate_as('test_admin');

SELECT
    lives_ok(
        $$UPDATE public.role_bindings
          SET expires_at = NULL
          WHERE principal_type = public.rbac_principal_user()
            AND principal_id = (SELECT member_id FROM containment_ctx)
            AND org_id = (SELECT org_id FROM containment_ctx)
            AND scope_type = public.rbac_scope_org()$$,
        'org_super_admin can reactivate an org_billing_admin binding'
    );

SELECT tests.clear_authentication();
RESET ROLE;

SELECT
    is(
        (SELECT expires_at FROM public.role_bindings WHERE principal_type = public.rbac_principal_user() AND principal_id = (SELECT member_id FROM containment_ctx) AND org_id = (SELECT org_id FROM containment_ctx) AND scope_type = public.rbac_scope_org()),
        NULL::timestamptz,
        'the reactivated org_billing_admin binding stores no expiry'
    );

-- API key caller through the capgkey header: the key's own bindings decide.
SELECT tests.clear_authentication();
SELECT set_config('request.headers', json_build_object('capgkey', (SELECT capgkey_value FROM containment_ctx))::text, true);

SELECT
    throws_ok(
        $$INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by, reason, is_direct)
          SELECT public.rbac_principal_group(), ctx.group_id, ctx.billing_role_id, public.rbac_scope_org(), ctx.org_id, ctx.org_admin_id, 'direct write', true
          FROM containment_ctx AS ctx$$,
        '42501',
        'Cannot assign a role whose permissions exceed your own',
        'an org_admin API key cannot bind org_billing_admin directly'
    );

SELECT
    throws_ok(
        $$INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, granted_by, reason, is_direct)
          SELECT public.rbac_principal_group(), ctx.group_id, ctx.app_transfer_role_id, public.rbac_scope_app(), ctx.org_id, ctx.app_uuid, ctx.org_admin_id, 'direct write', true
          FROM containment_ctx AS ctx$$,
        '42501',
        'Cannot assign a role whose permissions exceed your own',
        'an org_admin API key cannot bind an app role carrying a permission it lacks'
    );

-- A permitted key-only grant of a non-exempt role: the key holds org_admin, so
-- it can invite a user as org_admin, and the key owner is the recorded sponsor.
-- Key-only callers reach this RPC through the backend connection, not as anon.
RESET ROLE;

SELECT
    is(
        public.invite_user_to_org_rbac(
            'containment-invitee@test.local',
            (SELECT org_id FROM containment_ctx),
            public.rbac_role_org_admin()
        )::text,
        'OK',
        'an org_admin API key can invite a user as org_admin'
    );

SELECT
    is(
        (
            SELECT rb.granted_by
            FROM public.role_bindings AS rb
            JOIN public.roles ON roles.id = rb.role_id AND roles.scope_type = rb.scope_type
            WHERE rb.principal_type = public.rbac_principal_user()
                AND rb.principal_id = tests.get_supabase_uid('containment_invitee')
                AND rb.org_id = (SELECT org_id FROM containment_ctx)
                AND rb.scope_type = public.rbac_scope_org()
                AND rb.reason = 'Pending invitation'
                AND roles.name = public.rbac_role_org_admin()
        ),
        (SELECT super_admin_id FROM containment_ctx),
        'the key invitation is pending as org_admin and sponsored by the key owner'
    );

-- Non-internal request role with no JWT user and the same key: the trigger runs the
-- containment check against the key, which holds org_admin, so the write is allowed.
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

SELECT
    lives_ok(
        $$INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by, reason, is_direct)
          SELECT public.rbac_principal_group(), ctx.group_id, roles.id, public.rbac_scope_org(), ctx.org_id, ctx.org_admin_id, 'key-only write', true
          FROM containment_ctx AS ctx
          JOIN public.roles ON roles.name = public.rbac_role_org_admin() AND roles.scope_type = public.rbac_scope_org()$$,
        'an org_admin API key can bind org_admin directly under a non-internal request role'
    );

SELECT set_config('request.jwt.claim.role', NULL, true);

SELECT
    is(
        (
            SELECT count(*)::integer
            FROM public.role_bindings
            JOIN public.roles ON roles.id = role_bindings.role_id AND roles.scope_type = role_bindings.scope_type
            WHERE role_bindings.principal_type = public.rbac_principal_group()
                AND role_bindings.principal_id = (SELECT group_id FROM containment_ctx)
                AND role_bindings.org_id = (SELECT org_id FROM containment_ctx)
                AND role_bindings.scope_type = public.rbac_scope_org()
                AND role_bindings.reason = 'key-only write'
                AND roles.name = public.rbac_role_org_admin()
        ),
        1,
        'the key-only org_admin group binding was written'
    );

DELETE FROM public.role_bindings
WHERE principal_type = public.rbac_principal_group()
    AND principal_id = (SELECT group_id FROM containment_ctx)
    AND org_id = (SELECT org_id FROM containment_ctx)
    AND scope_type = public.rbac_scope_org();

SELECT set_config('request.headers', NULL, true);
RESET ROLE;

-- Pending invitation bindings: granted_by is the inviter that acceptance checks,
-- so it can only be set to the requesting user, and a same-role save keeps it.
-- The invite is org_billing_admin, which the saving org_admin does not fully
-- hold, so a recheck of the unchanged role would fail the save.
UPDATE public.role_bindings
SET role_id = (SELECT id FROM public.roles WHERE name = public.rbac_role_org_billing_admin() AND scope_type = public.rbac_scope_org()),
    reason = 'Pending invitation',
    granted_by = (SELECT org_admin_id FROM containment_ctx),
    expires_at = now() - interval '1 second'
WHERE principal_type = public.rbac_principal_user()
    AND principal_id = (SELECT member_id FROM containment_ctx)
    AND org_id = (SELECT org_id FROM containment_ctx)
    AND scope_type = public.rbac_scope_org();

SELECT tests.authenticate_as('test_user');

SELECT
    throws_ok(
        $$UPDATE public.role_bindings
          SET granted_by = (SELECT super_admin_id FROM containment_ctx)
          WHERE principal_type = public.rbac_principal_user()
            AND principal_id = (SELECT member_id FROM containment_ctx)
            AND org_id = (SELECT org_id FROM containment_ctx)
            AND scope_type = public.rbac_scope_org()$$,
        '42501',
        'Cannot attribute an invitation to another user',
        'org_admin cannot attribute a pending invitation to another user'
    );

SELECT tests.authenticate_as('test_admin');

SELECT
    lives_ok(
        $$UPDATE public.role_bindings
          SET granted_by = (SELECT super_admin_id FROM containment_ctx)
          WHERE principal_type = public.rbac_principal_user()
            AND principal_id = (SELECT member_id FROM containment_ctx)
            AND org_id = (SELECT org_id FROM containment_ctx)
            AND scope_type = public.rbac_scope_org()$$,
        'org_super_admin can attribute a pending invitation to itself'
    );

SELECT tests.clear_authentication();
RESET ROLE;

SELECT
    is(
        (
            SELECT granted_by FROM public.role_bindings
            WHERE principal_type = public.rbac_principal_user()
                AND principal_id = (SELECT member_id FROM containment_ctx)
                AND org_id = (SELECT org_id FROM containment_ctx)
                AND scope_type = public.rbac_scope_org()
        ),
        (SELECT super_admin_id FROM containment_ctx),
        'the pending invitation is attributed to the saving super admin'
    );

UPDATE public.org_users
SET is_invite = true, rbac_role_name = 'org_billing_admin'
WHERE user_id = (SELECT member_id FROM containment_ctx)
    AND org_id = (SELECT org_id FROM containment_ctx);

SELECT tests.authenticate_as('test_user');

SELECT
    is(
        public.update_org_invite_role_rbac(
            (SELECT org_id FROM containment_ctx),
            (SELECT member_id FROM containment_ctx),
            public.rbac_role_org_billing_admin()
        )::text,
        'OK',
        'org_admin can save a pending org_billing_admin invitation without changing its role'
    );

SELECT tests.clear_authentication();
RESET ROLE;

SELECT
    is(
        (
            SELECT granted_by FROM public.role_bindings
            WHERE principal_type = public.rbac_principal_user()
                AND principal_id = (SELECT member_id FROM containment_ctx)
                AND org_id = (SELECT org_id FROM containment_ctx)
                AND scope_type = public.rbac_scope_org()
        ),
        (SELECT super_admin_id FROM containment_ctx),
        'a same-role save keeps the original inviter'
    );

-- Invitations: the same containment rule applies to tmp_users role updates and
-- to acceptance (the inviter is checked at acceptance time).
SELECT tests.clear_authentication();
RESET ROLE;

SELECT
    ok(
        NOT has_function_privilege('authenticated', 'public.user_holds_org_role_permissions(uuid, uuid, uuid)', 'EXECUTE'),
        'authenticated cannot execute the inviter containment helper'
    );

INSERT INTO public.tmp_users (email, org_id, first_name, last_name, rbac_role_name, invited_by_user_id, invite_magic_string)
SELECT 'tmp-containment@capgo.app', org_id, 'Tmp', 'Invitee', 'org_member', org_admin_id, 'containment-tmp-invite-magic'
FROM containment_ctx;

SELECT tests.authenticate_as('test_user');

SELECT
    throws_ok(
        $$SELECT public.update_tmp_invite_role_rbac(
            (SELECT org_id FROM containment_ctx),
            'tmp-containment@capgo.app',
            public.rbac_role_org_billing_admin()
        )$$,
        '42501',
        'Cannot assign a role whose permissions exceed your own',
        'org_admin cannot raise a pending tmp_users invite to org_billing_admin'
    );

SELECT tests.clear_authentication();
RESET ROLE;

SELECT
    is(
        (SELECT rbac_role_name FROM public.tmp_users WHERE email = 'tmp-containment@capgo.app'),
        'org_member',
        'the refused tmp_users role update left the invite unchanged'
    );

SELECT tests.authenticate_as('test_user');

SELECT
    is(
        public.update_tmp_invite_role_rbac(
            (SELECT org_id FROM containment_ctx),
            'tmp-containment@capgo.app',
            public.rbac_role_org_admin()
        )::text,
        'OK',
        'org_admin can still raise a pending tmp_users invite to org_admin'
    );

SELECT tests.clear_authentication();
RESET ROLE;

SELECT
    is(
        (SELECT rbac_role_name FROM public.tmp_users WHERE email = 'tmp-containment@capgo.app'),
        'org_admin',
        'the allowed tmp_users role update was saved'
    );

-- A save that keeps the role keeps the sponsor and is not rechecked, even when
-- the saving org_admin does not hold the role permissions.
UPDATE public.tmp_users
SET rbac_role_name = 'org_billing_admin',
    invited_by_user_id = (SELECT super_admin_id FROM containment_ctx)
WHERE email = 'tmp-containment@capgo.app';

SELECT tests.authenticate_as('test_user');

SELECT
    is(
        public.update_tmp_invite_role_rbac(
            (SELECT org_id FROM containment_ctx),
            'tmp-containment@capgo.app',
            public.rbac_role_org_billing_admin()
        )::text,
        'OK',
        'org_admin can save a pending tmp_users invite without changing its role'
    );

SELECT tests.clear_authentication();
RESET ROLE;

SELECT
    is(
        (SELECT invited_by_user_id FROM public.tmp_users WHERE email = 'tmp-containment@capgo.app'),
        (SELECT super_admin_id FROM containment_ctx),
        'a same-role tmp_users save keeps the original sponsor'
    );

-- Acceptance: an invite whose inviter does not hold the role permissions is
-- refused even though the inviter rank is high enough (90 >= 80).
UPDATE public.tmp_users
SET rbac_role_name = 'org_billing_admin',
    invited_by_user_id = (SELECT org_admin_id FROM containment_ctx)
WHERE email = 'tmp-containment@capgo.app';

SELECT
    throws_ok(
        $$SELECT public.accept_tmp_user_invitation(
            'containment-tmp-invite-magic',
            (SELECT member_id FROM containment_ctx)
        )$$,
        'P0001',
        'Admins cannot elevate privileges!',
        'accept_tmp_user_invitation refuses when the inviter lacks the invited role permissions'
    );

SELECT
    throws_ok(
        $$SELECT public.assert_principal_can_grant_org_role(
            (SELECT org_id FROM containment_ctx),
            (SELECT org_admin_id FROM containment_ctx),
            'org_billing_admin',
            'pgtap'
        )$$,
        'P0001',
        'Admins cannot elevate privileges!',
        'assert_principal_can_grant_org_role refuses an org_admin granting org_billing_admin'
    );

SELECT
    lives_ok(
        $$SELECT public.assert_principal_can_grant_org_role(
            (SELECT org_id FROM containment_ctx),
            (SELECT org_admin_id FROM containment_ctx),
            'org_admin',
            'pgtap'
        )$$,
        'assert_principal_can_grant_org_role still allows an org_admin granting org_admin'
    );

SELECT
    lives_ok(
        $$SELECT public.assert_principal_can_grant_org_role(
            (SELECT org_id FROM containment_ctx),
            (SELECT super_admin_id FROM containment_ctx),
            'org_billing_admin',
            'pgtap'
        )$$,
        'assert_principal_can_grant_org_role still allows an org_super_admin granting org_billing_admin'
    );

-- Pending invitations: a recipient, organization, scope or role change is a new
-- sponsorship, so the saving user must be recorded as the sponsor; an unrelated
-- change keeps the original sponsor. Each case below runs the trigger as a
-- non-internal request principal (JWT claims with the backend connection, so RLS
-- does not mask the trigger).
SELECT tests.create_supabase_user('containment_recip_a', 'containment-recip-a@test.local');
SELECT tests.create_supabase_user('containment_recip_b', 'containment-recip-b@test.local');
SELECT tests.create_supabase_user('containment_acceptee', 'containment-acceptee@test.local');
SELECT tests.create_supabase_user('containment_manager', 'containment-manager@test.local');
SELECT tests.create_supabase_user('containment_app_holder', 'containment-app-holder@test.local');

INSERT INTO public.users (id, email, created_at, updated_at)
VALUES
    (tests.get_supabase_uid('containment_recip_a'), 'containment-recip-a@test.local', now(), now()),
    (tests.get_supabase_uid('containment_recip_b'), 'containment-recip-b@test.local', now(), now()),
    (tests.get_supabase_uid('containment_acceptee'), 'containment-acceptee@test.local', now(), now()),
    (tests.get_supabase_uid('containment_manager'), 'containment-manager@test.local', now(), now()),
    (tests.get_supabase_uid('containment_app_holder'), 'containment-app-holder@test.local', now(), now())
ON CONFLICT (id) DO NOTHING;

-- A caller that can manage bindings but holds none of the org_member permissions,
-- ranked like org_admin so only the containment rule decides.
INSERT INTO public.roles (name, scope_type, description, priority_rank, is_assignable)
SELECT 'test_containment_org_manager', public.rbac_scope_org(), 'pgTAP only', roles.priority_rank, true
FROM public.roles
WHERE roles.name = public.rbac_role_org_admin() AND roles.scope_type = public.rbac_scope_org();

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT roles.id, permissions.id
FROM public.roles
JOIN public.permissions ON permissions.key = public.rbac_perm_org_update_user_roles()
WHERE roles.name = 'test_containment_org_manager';

INSERT INTO public.apps (id, app_id, icon_url, owner_org, name)
SELECT '4a6b7c8d-5e9f-4a0b-9c2d-3e4f5a6b7c8d'::uuid, 'com.test.role.containment.b', '', org_id, 'Role containment test app B'
FROM containment_ctx;

INSERT INTO public.groups (id, org_id, name, description, created_by)
SELECT '2e4f5a6b-3c7d-4e8f-9a0b-1c2d3e4f5a6b'::uuid, org_id, 'Containment exempt group', 'containment test', super_admin_id
FROM containment_ctx
UNION ALL
SELECT '3f5a6b7c-4d8e-4f9a-8b1c-2d3e4f5a6b7c'::uuid, org_id, 'Containment scoped group', 'containment test', super_admin_id
FROM containment_ctx;

INSERT INTO public.org_users (user_id, org_id, rbac_role_name)
SELECT tests.get_supabase_uid('containment_manager'), org_id, 'org_member' FROM containment_ctx
UNION ALL
SELECT tests.get_supabase_uid('containment_app_holder'), org_id, 'org_member' FROM containment_ctx;

DELETE FROM public.role_bindings
WHERE principal_type = public.rbac_principal_user()
    AND scope_type = public.rbac_scope_org()
    AND org_id = (SELECT org_id FROM containment_ctx)
    AND principal_id IN (tests.get_supabase_uid('containment_manager'), tests.get_supabase_uid('containment_app_holder'));

INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by, reason, is_direct)
SELECT public.rbac_principal_user(), tests.get_supabase_uid('containment_manager'), roles.id, public.rbac_scope_org(), ctx.org_id, ctx.super_admin_id, 'containment test', true
FROM containment_ctx AS ctx
JOIN public.roles ON roles.name = 'test_containment_org_manager' AND roles.scope_type = public.rbac_scope_org()
UNION ALL
SELECT public.rbac_principal_user(), tests.get_supabase_uid('containment_app_holder'), roles.id, public.rbac_scope_org(), ctx.org_id, ctx.super_admin_id, 'containment test', true
FROM containment_ctx AS ctx
JOIN public.roles ON roles.name = public.rbac_role_org_member() AND roles.scope_type = public.rbac_scope_org();

-- The app holder has app.transfer on app A only.
INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, granted_by, reason, is_direct)
SELECT public.rbac_principal_user(), tests.get_supabase_uid('containment_app_holder'), roles.id, public.rbac_scope_app(), ctx.org_id, ctx.app_uuid, ctx.super_admin_id, 'containment test', true
FROM containment_ctx AS ctx
JOIN public.roles ON roles.name = 'test_containment_app_transfer' AND roles.scope_type = public.rbac_scope_app();

INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by, granted_at, expires_at, reason, is_direct)
SELECT public.rbac_principal_user(), tests.get_supabase_uid('containment_recip_a'), roles.id, public.rbac_scope_org(), ctx.org_id, ctx.super_admin_id, now(), now() - interval '1 second', 'Pending invitation', true
FROM containment_ctx AS ctx
JOIN public.roles ON roles.name = public.rbac_role_org_admin() AND roles.scope_type = public.rbac_scope_org();

-- A recipient change under the previous sponsor is refused.
SELECT tests.authenticate_as('test_user');
RESET ROLE;

SELECT
    throws_ok(
        $$UPDATE public.role_bindings
          SET principal_id = tests.get_supabase_uid('containment_recip_b')
          WHERE principal_type = public.rbac_principal_user()
            AND principal_id = tests.get_supabase_uid('containment_recip_a')
            AND org_id = (SELECT org_id FROM containment_ctx)
            AND scope_type = public.rbac_scope_org()$$,
        '42501',
        'Cannot attribute an invitation to another user',
        'a pending invitation cannot move to another recipient under the previous sponsor'
    );

-- Recorded as the saving user, the same move is allowed.
SELECT
    lives_ok(
        $$UPDATE public.role_bindings
          SET principal_id = tests.get_supabase_uid('containment_recip_b'),
              granted_by = (SELECT org_admin_id FROM containment_ctx)
          WHERE principal_type = public.rbac_principal_user()
            AND principal_id = tests.get_supabase_uid('containment_recip_a')
            AND org_id = (SELECT org_id FROM containment_ctx)
            AND scope_type = public.rbac_scope_org()$$,
        'a pending invitation can move to another recipient when the saving user is the sponsor'
    );

SELECT tests.clear_authentication();
RESET ROLE;

SELECT
    is(
        (
            SELECT granted_by FROM public.role_bindings
            WHERE principal_type = public.rbac_principal_user()
                AND principal_id = tests.get_supabase_uid('containment_recip_b')
                AND org_id = (SELECT org_id FROM containment_ctx)
                AND scope_type = public.rbac_scope_org()
        ),
        (SELECT org_admin_id FROM containment_ctx),
        'the moved invitation is sponsored by the saving user'
    );

-- A role change under the previous sponsor is refused, even to a role the
-- saving user fully holds.
UPDATE public.role_bindings
SET granted_by = (SELECT super_admin_id FROM containment_ctx)
WHERE principal_type = public.rbac_principal_user()
    AND principal_id = tests.get_supabase_uid('containment_recip_b')
    AND org_id = (SELECT org_id FROM containment_ctx)
    AND scope_type = public.rbac_scope_org();

SELECT tests.authenticate_as('test_user');
RESET ROLE;

SELECT
    throws_ok(
        $$UPDATE public.role_bindings
          SET role_id = (SELECT id FROM public.roles WHERE name = public.rbac_role_org_member() AND scope_type = public.rbac_scope_org())
          WHERE principal_type = public.rbac_principal_user()
            AND principal_id = tests.get_supabase_uid('containment_recip_b')
            AND org_id = (SELECT org_id FROM containment_ctx)
            AND scope_type = public.rbac_scope_org()$$,
        '42501',
        'Cannot attribute an invitation to another user',
        'a pending invitation cannot change role under the previous sponsor'
    );

-- An unrelated change keeps the sponsor.
SELECT
    lives_ok(
        $$UPDATE public.role_bindings
          SET expires_at = now() - interval '1 day'
          WHERE principal_type = public.rbac_principal_user()
            AND principal_id = tests.get_supabase_uid('containment_recip_b')
            AND org_id = (SELECT org_id FROM containment_ctx)
            AND scope_type = public.rbac_scope_org()$$,
        'an unrelated change to a pending invitation is allowed'
    );

SELECT tests.clear_authentication();
RESET ROLE;

SELECT
    is(
        (
            -- now() is fixed for the test transaction, so a missed UPDATE
            -- leaves the old expires_at and fails this check.
            SELECT
                granted_by::text || ':'
                || (expires_at = now() - interval '1 day')::text
            FROM public.role_bindings
            WHERE principal_type = public.rbac_principal_user()
                AND principal_id = tests.get_supabase_uid('containment_recip_b')
                AND org_id = (SELECT org_id FROM containment_ctx)
                AND scope_type = public.rbac_scope_org()
        ),
        (SELECT super_admin_id::text || ':true' FROM containment_ctx),
        'an unrelated change is saved and keeps the original sponsor'
    );

-- Acceptance reads the role from the pending binding and rejects an org_users
-- role that disagrees with it, so a changed org_users role is never granted
-- under a sponsor who authorized another role.
INSERT INTO public.org_users (user_id, org_id, rbac_role_name, is_invite)
SELECT tests.get_supabase_uid('containment_acceptee'), org_id, 'org_billing_admin', true
FROM containment_ctx;

DELETE FROM public.role_bindings
WHERE principal_type = public.rbac_principal_user()
    AND principal_id = tests.get_supabase_uid('containment_acceptee')
    AND org_id = (SELECT org_id FROM containment_ctx);

INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by, granted_at, expires_at, reason, is_direct)
SELECT public.rbac_principal_user(), tests.get_supabase_uid('containment_acceptee'), roles.id, public.rbac_scope_org(), ctx.org_id, ctx.super_admin_id, now(), now() - interval '1 second', 'Pending invitation', true
FROM containment_ctx AS ctx
JOIN public.roles ON roles.name = public.rbac_role_org_member() AND roles.scope_type = public.rbac_scope_org();

SELECT tests.authenticate_as('containment_acceptee');

SELECT
    throws_ok(
        $$SELECT public.accept_invitation_to_org((SELECT org_id FROM containment_ctx))$$,
        'P0001',
        'Admins cannot elevate privileges!',
        'acceptance rejects an org_users role that differs from the pending binding role'
    );

SELECT tests.clear_authentication();
RESET ROLE;

SELECT
    is(
        (
            SELECT is_invite FROM public.org_users
            WHERE user_id = tests.get_supabase_uid('containment_acceptee')
                AND org_id = (SELECT org_id FROM containment_ctx)
        ),
        true,
        'the rejected acceptance left the invitation pending'
    );

UPDATE public.org_users
SET rbac_role_name = 'org_member'
WHERE user_id = tests.get_supabase_uid('containment_acceptee')
    AND org_id = (SELECT org_id FROM containment_ctx);

SELECT tests.authenticate_as('containment_acceptee');

SELECT
    is(
        public.accept_invitation_to_org(
            (SELECT org_id FROM containment_ctx)
        )::text,
        'OK',
        'acceptance succeeds when the org_users role matches the binding role'
    );

SELECT tests.clear_authentication();
RESET ROLE;

SELECT
    is(
        (
            SELECT is_invite FROM public.org_users
            WHERE user_id = tests.get_supabase_uid('containment_acceptee')
                AND org_id = (SELECT org_id FROM containment_ctx)
        ),
        false,
        'the accepted invitation is no longer pending'
    );

SELECT
    is(
        (
            SELECT count(*)::integer
            FROM public.role_bindings AS rb
            JOIN public.roles
                ON roles.id = rb.role_id
                AND roles.scope_type = rb.scope_type
            WHERE rb.principal_type = public.rbac_principal_user()
                AND rb.principal_id
                = tests.get_supabase_uid('containment_acceptee')
                AND rb.org_id = (SELECT org_id FROM containment_ctx)
                AND rb.scope_type = public.rbac_scope_org()
                AND (rb.expires_at IS NULL OR rb.expires_at > now())
                AND roles.name = public.rbac_role_org_member()
        ),
        1,
        'the accepted invitee has an active org_member binding'
    );

-- Baseline exemption: a caller that manages bindings but holds none of the
-- org_member permissions can still grant org_member, while a role beyond its
-- permissions is refused.
SELECT tests.authenticate_as('containment_manager');
RESET ROLE;

SELECT
    throws_ok(
        $$INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by, reason, is_direct)
          SELECT public.rbac_principal_group(), '2e4f5a6b-3c7d-4e8f-9a0b-1c2d3e4f5a6b'::uuid, roles.id, public.rbac_scope_org(), ctx.org_id, ctx.org_admin_id, 'direct write', true
          FROM containment_ctx AS ctx
          JOIN public.roles ON roles.name = public.rbac_role_org_billing_admin() AND roles.scope_type = public.rbac_scope_org()$$,
        '42501',
        'Cannot assign a role whose permissions exceed your own',
        'a caller without the permissions cannot bind org_billing_admin'
    );

SELECT
    lives_ok(
        $$INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by, reason, is_direct)
          SELECT public.rbac_principal_group(), '2e4f5a6b-3c7d-4e8f-9a0b-1c2d3e4f5a6b'::uuid, roles.id, public.rbac_scope_org(), ctx.org_id, ctx.org_admin_id, 'direct write', true
          FROM containment_ctx AS ctx
          JOIN public.roles ON roles.name = public.rbac_role_org_member() AND roles.scope_type = public.rbac_scope_org()$$,
        'a caller without the org_member permissions can still bind org_member'
    );

SELECT tests.clear_authentication();
RESET ROLE;

SELECT
    is(
        (
            SELECT count(*)::integer
            FROM public.role_bindings
            JOIN public.roles ON roles.id = role_bindings.role_id AND roles.scope_type = role_bindings.scope_type
            WHERE role_bindings.principal_type = public.rbac_principal_group()
                AND role_bindings.principal_id = '2e4f5a6b-3c7d-4e8f-9a0b-1c2d3e4f5a6b'::uuid
                AND role_bindings.scope_type = public.rbac_scope_org()
                AND roles.name = public.rbac_role_org_member()
        ),
        1,
        'the org_member binding for the caller without org_member permissions was written'
    );

-- Permissions that differ by resource: the app holder has app.transfer on app A
-- only, so the same role binds at app A and is refused at app B.
SELECT tests.authenticate_as('containment_app_holder');
RESET ROLE;

SELECT
    lives_ok(
        $$INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, granted_by, reason, is_direct)
          SELECT public.rbac_principal_group(), '3f5a6b7c-4d8e-4f9a-8b1c-2d3e4f5a6b7c'::uuid, roles.id, public.rbac_scope_app(), ctx.org_id, ctx.app_uuid, ctx.org_admin_id, 'direct write', true
          FROM containment_ctx AS ctx
          JOIN public.roles ON roles.name = 'test_containment_app_transfer' AND roles.scope_type = public.rbac_scope_app()$$,
        'a caller holding app.transfer on app A can bind the role at app A'
    );

SELECT
    throws_ok(
        $$INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, granted_by, reason, is_direct)
          SELECT public.rbac_principal_group(), '3f5a6b7c-4d8e-4f9a-8b1c-2d3e4f5a6b7c'::uuid, roles.id, public.rbac_scope_app(), ctx.org_id, '4a6b7c8d-5e9f-4a0b-9c2d-3e4f5a6b7c8d'::uuid, ctx.org_admin_id, 'direct write', true
          FROM containment_ctx AS ctx
          JOIN public.roles ON roles.name = 'test_containment_app_transfer' AND roles.scope_type = public.rbac_scope_app()$$,
        '42501',
        'Cannot assign a role whose permissions exceed your own',
        'the same caller cannot bind the role at app B'
    );

SELECT tests.clear_authentication();
RESET ROLE;

SELECT
    is(
        (
            SELECT
                count(*)::text || ':' || count(*) FILTER (
                    WHERE role_bindings.app_id = ctx.app_uuid
                        AND roles.name = 'test_containment_app_transfer'
                )::text
            FROM public.role_bindings
            JOIN public.roles ON roles.id = role_bindings.role_id
            CROSS JOIN containment_ctx AS ctx
            WHERE role_bindings.principal_type = public.rbac_principal_group()
                AND role_bindings.principal_id
                = '3f5a6b7c-4d8e-4f9a-8b1c-2d3e4f5a6b7c'::uuid
                AND role_bindings.scope_type = public.rbac_scope_app()
        ),
        '1:1',
        'only the app A binding was written, with the app.transfer role'
    );


-- invite_user_to_org_rbac checks the sponsor like acceptance does. The key holds
-- org_admin, but its owner (the binding manager above) does not hold the
-- org_admin permissions, so the invitation is refused and nothing is written.
-- The backend connection skips the role_bindings trigger, so only this check runs.
SELECT tests.create_supabase_user('containment_invitee2', 'containment-invitee2@test.local');

UPDATE auth.users
SET email_confirmed_at = now()
WHERE id = tests.get_supabase_uid('containment_invitee2');

INSERT INTO public.users (id, email, created_at, updated_at)
VALUES (tests.get_supabase_uid('containment_invitee2'), 'containment-invitee2@test.local', now(), now())
ON CONFLICT (id) DO NOTHING;

SELECT tests.create_v2_apikey(
    987654323,
    tests.get_supabase_uid('containment_manager'),
    'containment-sponsor-key',
    'containment sponsor key',
    (SELECT org_id FROM containment_ctx),
    public.rbac_role_org_admin()
);

SELECT set_config('request.headers', json_build_object('capgkey', 'containment-sponsor-key')::text, true);

SELECT
    throws_ok(
        $$SELECT public.invite_user_to_org_rbac(
            'containment-invitee2@test.local',
            (SELECT org_id FROM containment_ctx),
            public.rbac_role_org_admin()
        )$$,
        '42501',
        'Cannot assign a role whose permissions exceed your own',
        'invite_user_to_org_rbac refuses a sponsor that lacks the invited role permissions'
    );

SELECT set_config('request.headers', NULL, true);

SELECT
    is(
        (
            SELECT count(*)::integer FROM public.org_users
            WHERE user_id = tests.get_supabase_uid('containment_invitee2')
        ) + (
            SELECT count(*)::integer FROM public.role_bindings
            WHERE principal_type = public.rbac_principal_user()
                AND principal_id = tests.get_supabase_uid('containment_invitee2')
        ),
        0,
        'the refused invitation wrote no membership and no binding'
    );


-- A binding-only pending org_member invitation already exists, so a second
-- invitation as org_admin reports it instead of adding a mismatched org_users
-- invite.
INSERT INTO public.role_bindings (
    principal_type, principal_id, role_id, scope_type, org_id, granted_by,
    granted_at, expires_at, reason, is_direct
)
SELECT
    public.rbac_principal_user(),
    tests.get_supabase_uid('containment_invitee2'),
    roles.id,
    public.rbac_scope_org(),
    ctx.org_id,
    ctx.super_admin_id,
    now(),
    now() - interval '1 second',
    'Pending invitation',
    true
FROM containment_ctx AS ctx
JOIN public.roles
    ON roles.name = public.rbac_role_org_member()
    AND roles.scope_type = public.rbac_scope_org();

SELECT tests.authenticate_as('test_admin');

SELECT
    is(
        public.invite_user_to_org_rbac(
            'containment-invitee2@test.local',
            (SELECT org_id FROM containment_ctx),
            public.rbac_role_org_admin()
        )::text,
        'ALREADY_INVITED',
        'an invitation over a pending org_member binding reports a conflict'
    );

SELECT tests.clear_authentication();
RESET ROLE;

SELECT
    is(
        (
            SELECT count(*)::integer FROM public.org_users
            WHERE user_id = tests.get_supabase_uid('containment_invitee2')
        ),
        0,
        'the conflicting invitation added no org_users invite'
    );


-- update_org_invite_role_rbac: a pending org_users invite with no pending
-- binding is refused and the org_users row is left unchanged.
INSERT INTO public.org_users (user_id, org_id, rbac_role_name, is_invite)
SELECT tests.get_supabase_uid('containment_recip_a'), org_id, 'org_member', true
FROM containment_ctx;

SELECT tests.authenticate_as('test_admin');

SELECT
    throws_ok(
        $$SELECT public.update_org_invite_role_rbac(
            (SELECT org_id FROM containment_ctx),
            tests.get_supabase_uid('containment_recip_a'),
            public.rbac_role_org_admin()
        )$$,
        'P0001',
        'NO_INVITATION',
        'an org_users invite without a pending binding cannot change role'
    );

SELECT tests.clear_authentication();
RESET ROLE;

SELECT
    is(
        (
            SELECT rbac_role_name FROM public.org_users
            WHERE user_id = tests.get_supabase_uid('containment_recip_a')
                AND org_id = (SELECT org_id FROM containment_ctx)
        ),
        'org_member',
        'the refused invite role change left org_users unchanged'
    );


-- A binding that becomes a pending invitation is rechecked even when granted_by
-- stays the same: org_admin cannot turn an org_billing_admin binding it holds
-- the grant for into an invitation, since it lacks those permissions.
SELECT tests.create_supabase_user(
    'containment_pending_entry', 'containment-pending-entry@test.local'
);

INSERT INTO public.role_bindings (
    principal_type, principal_id, role_id, scope_type, org_id, granted_by,
    reason, is_direct
)
SELECT
    public.rbac_principal_user(),
    tests.get_supabase_uid('containment_pending_entry'),
    ctx.billing_role_id,
    public.rbac_scope_org(),
    ctx.org_id,
    ctx.org_admin_id,
    'direct write',
    true
FROM containment_ctx AS ctx;

SELECT tests.authenticate_as('test_user');
RESET ROLE;

SELECT
    throws_ok(
        $$UPDATE public.role_bindings SET reason = 'Pending invitation'
          WHERE principal_id
              = tests.get_supabase_uid('containment_pending_entry')
            AND org_id = (SELECT org_id FROM containment_ctx)$$,
        '42501',
        'Cannot assign a role whose permissions exceed your own',
        'a binding entering the pending invitation state is rechecked'
    );

SELECT tests.clear_authentication();
RESET ROLE;

SELECT
    is(
        (
            SELECT reason FROM public.role_bindings
            WHERE principal_id
                = tests.get_supabase_uid('containment_pending_entry')
                AND org_id = (SELECT org_id FROM containment_ctx)
        ),
        'direct write',
        'the refused change left the binding as it was'
    );


-- invite_user_to_org_rbac rechecks the API key itself: the org_admin capgkey
-- passes the invite permission and rank checks for org_billing_admin, and its
-- owner (the super admin) would pass the sponsor check, but the key does not
-- hold the billing permissions, so nothing is written.
SELECT tests.create_supabase_user(
    'containment_invitee3', 'containment-invitee3@test.local'
);

UPDATE auth.users
SET email_confirmed_at = now()
WHERE id = tests.get_supabase_uid('containment_invitee3');

INSERT INTO public.users (id, email, created_at, updated_at)
VALUES (
    tests.get_supabase_uid('containment_invitee3'),
    'containment-invitee3@test.local',
    now(),
    now()
)
ON CONFLICT (id) DO NOTHING;

SELECT
    set_config(
        'request.headers',
        json_build_object(
            'capgkey', (SELECT capgkey_value FROM containment_ctx)
        )::text,
        true
    );

SELECT
    throws_ok(
        $$SELECT public.invite_user_to_org_rbac(
            'containment-invitee3@test.local',
            (SELECT org_id FROM containment_ctx),
            public.rbac_role_org_billing_admin()
        )$$,
        '42501',
        'Cannot assign a role whose permissions exceed your own',
        'invite_user_to_org_rbac refuses a key lacking the role permissions'
    );

SELECT set_config('request.headers', NULL, true);

SELECT
    is(
        (
            SELECT count(*)::integer FROM public.org_users
            WHERE user_id = tests.get_supabase_uid('containment_invitee3')
        ) + (
            SELECT count(*)::integer FROM public.role_bindings
            WHERE principal_type = public.rbac_principal_user()
                AND principal_id
                = tests.get_supabase_uid('containment_invitee3')
        ),
        0,
        'the refused key invitation wrote no membership and no binding'
    );

-- This second channel is covered only by the app_developer binding.
INSERT INTO public.channels (app_id, name, owner_org, created_by)
SELECT public_app_id, 'other', org_id, super_admin_id FROM containment_ctx;

INSERT INTO public.channel_permission_overrides (principal_type, principal_id, channel_id, permission_key, is_allowed)
SELECT public.rbac_principal_user(), ctx.org_admin_id, ch.id, 'channel.promote_bundle', false
FROM containment_ctx AS ctx
JOIN public.channels AS ch ON ch.app_id = ctx.public_app_id AND ch.name = 'other';

SELECT tests.authenticate_as('test_user');
SELECT ok(
    public.rbac_check_permission_request('channel.promote_bundle', org_id, public_app_id, NULL)
    AND NOT public.rbac_check_permission_request('channel.promote_bundle', org_id, public_app_id, ch.id),
    'the caller can promote at app scope but not on the second channel'
)
FROM containment_ctx AS ctx
JOIN public.channels AS ch ON ch.app_id = ctx.public_app_id AND ch.name = 'other';
SELECT throws_ok(
    $$INSERT INTO public.group_members (group_id, user_id, added_by)
      SELECT group_id, member_id, org_admin_id FROM containment_ctx$$,
    '42501',
    'Cannot assign a role whose permissions exceed your own',
    'an app role cannot grant a permission denied on a single channel'
);
SELECT tests.clear_authentication();
RESET ROLE;

-- The same denial applies to a key independently of its owner.
INSERT INTO public.channel_permission_overrides (principal_type, principal_id, channel_id, permission_key, is_allowed)
SELECT public.rbac_principal_apikey(), k.rbac_id, ch.id, 'channel.promote_bundle', false
FROM containment_ctx AS ctx
JOIN public.channels AS ch ON ch.app_id = ctx.public_app_id AND ch.name = 'other'
CROSS JOIN LATERAL public.find_apikey_by_value(ctx.capgkey_value) AS k;

SELECT tests.clear_authentication();
SELECT set_config('request.headers', json_build_object('capgkey', (SELECT capgkey_value FROM containment_ctx))::text, true);
SELECT throws_ok(
    $$INSERT INTO public.group_members (group_id, user_id, added_by)
      SELECT group_id, member_id, super_admin_id FROM containment_ctx$$,
    '42501',
    'Cannot assign a role whose permissions exceed your own',
    'an app role respects the channel denial on the key'
);
SELECT set_config('request.headers', NULL, true);

SELECT tests.authenticate_as('test_admin');
SELECT lives_ok(
    $$INSERT INTO public.group_members (group_id, user_id, added_by)
      SELECT group_id, member_id, super_admin_id FROM containment_ctx$$,
    'the key owner can still add a member with a valid channel binding'
);
SELECT tests.clear_authentication();
RESET ROLE;

DELETE FROM public.channel_permission_overrides
WHERE channel_id = (SELECT id FROM public.channels WHERE app_id = (SELECT public_app_id FROM containment_ctx) AND name = 'other');

-- Recheck a group grant even when only its expiry changes after a member joins.
INSERT INTO
    public.role_bindings (
        principal_type, principal_id, role_id, scope_type, org_id, granted_by,
        expires_at, is_direct
    )
SELECT
    public.rbac_principal_group() AS principal_type,
    group_id,
    billing_role_id,
    public.rbac_scope_org() AS scope_type,
    org_id,
    super_admin_id,
    now() - interval '1 day' AS expires_at,
    TRUE AS is_direct
FROM containment_ctx;

SELECT tests.authenticate_as('test_user');
SELECT lives_ok(
    $$INSERT INTO public.group_members (group_id, user_id, added_by)
      SELECT group_id, org_admin_id, org_admin_id FROM containment_ctx$$,
    'org_admin can join while the group billing role is expired'
);
SELECT throws_ok(
    $$UPDATE public.role_bindings SET expires_at = now() + interval '1 day'
      WHERE principal_type = public.rbac_principal_group()
        AND principal_id = (SELECT group_id FROM containment_ctx)
        AND role_id = (SELECT billing_role_id FROM containment_ctx)$$,
    '42501',
    'Cannot assign a role whose permissions exceed your own',
    'org_admin cannot reactivate a group billing role by extending its expiry'
);
SELECT tests.clear_authentication();
RESET ROLE;

DELETE FROM public.group_members
WHERE
    group_id = (SELECT group_id FROM containment_ctx)
    AND user_id = (SELECT org_admin_id FROM containment_ctx);

UPDATE public.role_bindings SET expires_at = NULL
WHERE
    principal_type = public.rbac_principal_group()
    AND principal_id = (SELECT group_id FROM containment_ctx)
    AND role_id = (SELECT billing_role_id FROM containment_ctx);

SELECT tests.authenticate_as('test_user');
SELECT throws_ok(
    $$UPDATE public.group_members
      SET user_id = (SELECT org_admin_id FROM containment_ctx)
      WHERE group_id = (SELECT group_id FROM containment_ctx)
        AND user_id = (SELECT member_id FROM containment_ctx)$$,
    '42501',
    'Cannot assign a role whose permissions exceed your own',
    'an authenticated org admin cannot retarget a billing group membership'
);
SELECT tests.clear_authentication();
RESET ROLE;
SELECT results_eq(
    $$SELECT user_id, added_by FROM public.group_members
      WHERE group_id = (SELECT group_id FROM containment_ctx)$$,
    $$SELECT member_id, super_admin_id FROM containment_ctx$$,
    'retargeting left the original member and grantor unchanged'
);

-- The key has org_admin while its owner has org_super_admin. INSERT runs
-- the membership trigger, whereas anon has no UPDATE policy to select rows.
SELECT tests.clear_authentication();
SELECT set_config(
    'request.headers',
    json_build_object(
        'capgkey', (SELECT capgkey_value FROM containment_ctx)
    )::text,
    TRUE
);
SELECT throws_ok(
    $$INSERT INTO public.group_members (group_id, user_id, added_by)
      SELECT group_id, org_admin_id, super_admin_id FROM containment_ctx$$,
    '42501',
    'Cannot assign a role whose permissions exceed your own',
    'a direct group insert checks the API key rather than its owner'
);
SELECT is_empty(
    $$UPDATE public.group_members
      SET user_id = (SELECT org_admin_id FROM containment_ctx)
      WHERE group_id = (SELECT group_id FROM containment_ctx)
        AND user_id = (SELECT member_id FROM containment_ctx)
      RETURNING user_id$$,
    'an anonymous API key cannot retarget an existing membership'
);
SELECT set_config('request.headers', NULL, TRUE);

SELECT tests.authenticate_as_service_role();
SELECT results_eq(
    $$INSERT INTO public.group_members (group_id, user_id, added_by)
      SELECT group_id, org_admin_id, super_admin_id FROM containment_ctx
      RETURNING user_id$$,
    $$SELECT org_admin_id FROM containment_ctx$$,
    'service_role can directly insert a member without a caller binding'
);
SELECT results_eq(
    $$UPDATE public.group_members
      SET user_id = (SELECT super_admin_id FROM containment_ctx)
      WHERE group_id = (SELECT group_id FROM containment_ctx)
        AND user_id = (SELECT org_admin_id FROM containment_ctx)
      RETURNING user_id$$,
    $$SELECT super_admin_id FROM containment_ctx$$,
    'service_role can directly retarget a membership without a caller binding'
);
SELECT tests.clear_authentication();
RESET ROLE;

-- A privileged write can pair an existing channel with the wrong app.
UPDATE public.role_bindings AS rb
SET app_id = (SELECT id FROM public.apps WHERE app_id = 'com.test.role.containment.b')
FROM containment_ctx AS ctx
WHERE rb.principal_type = public.rbac_principal_group()
    AND rb.principal_id = ctx.group_id
    AND rb.channel_id = ctx.channel_rbac_id;

SELECT tests.authenticate_as('test_admin');
SELECT throws_ok(
    $$INSERT INTO public.group_members (group_id, user_id, added_by)
      SELECT group_id, org_admin_id, super_admin_id FROM containment_ctx$$,
    '42501',
    'This group has a role binding whose scope no longer exists in this organization. Remove the role on the group page before adding members.',
    'an unresolved channel binding denies a new group grant even for the super admin'
);
SELECT tests.clear_authentication();
RESET ROLE;

-- Moving a membership between groups is a grant of the target group's roles.
-- The billing group does not outrank org_admin, so only the containment check
-- can refuse the move.
INSERT INTO public.groups (id, org_id, name, description, created_by)
SELECT
    'c1d2e3f4-5a6b-4c7d-8e9f-0a1b2c3d4e5f'::uuid AS id,
    org_id,
    'Containment move source' AS name,
    'containment test' AS description,
    super_admin_id
FROM containment_ctx
UNION ALL
SELECT
    'd2e3f4a5-6b7c-4d8e-9f0a-1b2c3d4e5f6a'::uuid AS id,
    org_id,
    'Containment move billing target' AS name,
    'containment test' AS description,
    super_admin_id
FROM containment_ctx;

INSERT INTO
    public.role_bindings (
        principal_type, principal_id, role_id, scope_type, org_id, granted_by,
        is_direct
    )
SELECT
    public.rbac_principal_group() AS principal_type,
    'd2e3f4a5-6b7c-4d8e-9f0a-1b2c3d4e5f6a'::uuid AS principal_id,
    billing_role_id,
    public.rbac_scope_org() AS scope_type,
    org_id,
    super_admin_id,
    TRUE AS is_direct
FROM containment_ctx;

INSERT INTO public.group_members (group_id, user_id, added_by)
SELECT
    'c1d2e3f4-5a6b-4c7d-8e9f-0a1b2c3d4e5f'::uuid AS group_id,
    org_admin_id,
    super_admin_id
FROM containment_ctx;

SELECT
    ok(
        public.group_max_role_priority(
            'd2e3f4a5-6b7c-4d8e-9f0a-1b2c3d4e5f6a'::uuid
        ) <= (
            SELECT priority_rank FROM public.roles
            WHERE
                name = public.rbac_role_org_admin()
                AND scope_type = public.rbac_scope_org()
        ),
        'the billing group does not outrank org_admin'
    );

SELECT tests.authenticate_as('test_user');
SELECT throws_ok(
    $$UPDATE public.group_members
      SET group_id = 'd2e3f4a5-6b7c-4d8e-9f0a-1b2c3d4e5f6a'::uuid
      WHERE group_id = 'c1d2e3f4-5a6b-4c7d-8e9f-0a1b2c3d4e5f'::uuid
        AND user_id = (SELECT org_admin_id FROM containment_ctx)$$,
    '42501',
    'Cannot assign a role whose permissions exceed your own',
    'org_admin cannot move a membership into an org_billing_admin group'
);
SELECT tests.clear_authentication();
RESET ROLE;

SELECT
    results_eq(
        $$SELECT group_id FROM public.group_members
          WHERE user_id = (SELECT org_admin_id FROM containment_ctx)
            AND group_id IN (
              'c1d2e3f4-5a6b-4c7d-8e9f-0a1b2c3d4e5f'::uuid,
              'd2e3f4a5-6b7c-4d8e-9f0a-1b2c3d4e5f6a'::uuid
            )$$,
        $$VALUES ('c1d2e3f4-5a6b-4c7d-8e9f-0a1b2c3d4e5f'::uuid)$$,
        'the refused move left the membership in its original group'
    );

-- Leave the old group's app binding behind when its app moves to another organization.
DELETE FROM public.role_bindings
WHERE principal_id = (SELECT group_id FROM containment_ctx)
    AND channel_id = (SELECT channel_rbac_id FROM containment_ctx);

-- Isolate the bundle binding so an app binding cannot mask its outcome.
INSERT INTO public.groups (id, org_id, name, created_by)
SELECT '78ccd7ce-b194-4559-8036-101fb95646a9', org_id, 'Bundle group', super_admin_id
FROM containment_ctx;

INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, bundle_id, granted_by, is_direct)
SELECT public.rbac_principal_group(), '78ccd7ce-b194-4559-8036-101fb95646a9', rb.role_id,
    rb.scope_type, ctx.org_id, ctx.app_uuid, rb.bundle_id, ctx.super_admin_id, true
FROM containment_ctx AS ctx
JOIN public.role_bindings AS rb ON rb.principal_id = ctx.member_id AND rb.bundle_id = 12399001;

SELECT tests.authenticate_as('test_user');
SELECT throws_ok(
    $$INSERT INTO public.group_members (group_id, user_id, added_by)
      SELECT '78ccd7ce-b194-4559-8036-101fb95646a9', org_admin_id, org_admin_id FROM containment_ctx$$,
    '42501',
    'Cannot assign a role whose permissions exceed your own',
    'org_admin lacks the bundle role permissions before transfer'
);
SELECT tests.clear_authentication();
RESET ROLE;

INSERT INTO public.orgs (id, created_by, name, management_email)
SELECT 'd30fe3bf-204b-42da-aee6-edc5fe040b59', super_admin_id, 'Transfer destination', 'transfer@example.com'
FROM containment_ctx;

-- transfer_app deletes these group bindings. Put them back to cover rows left by
-- transfers that ran before that cleanup existed.
CREATE TEMP TABLE leftover_bindings AS
SELECT rb.* FROM public.role_bindings AS rb
JOIN containment_ctx AS ctx ON rb.org_id = ctx.org_id AND rb.app_id = ctx.app_uuid
WHERE rb.principal_id IN (ctx.group_id, '78ccd7ce-b194-4559-8036-101fb95646a9');

SELECT tests.authenticate_as('test_admin');
SELECT public.transfer_app(public_app_id, 'd30fe3bf-204b-42da-aee6-edc5fe040b59') FROM containment_ctx;
SELECT tests.clear_authentication();
RESET ROLE;
INSERT INTO public.role_bindings SELECT * FROM leftover_bindings;

SELECT tests.authenticate_as('test_admin');
SELECT ok(
    EXISTS (
        SELECT 1 FROM public.role_bindings AS rb
        JOIN containment_ctx AS ctx ON rb.principal_id = ctx.group_id AND rb.org_id = ctx.org_id
        WHERE rb.app_id = ctx.app_uuid AND rb.scope_type = public.rbac_scope_app()
    ),
    'the old group has a leftover app binding after the transfer'
);
SELECT throws_ok(
    $$INSERT INTO public.group_members (group_id, user_id, added_by)
      SELECT group_id, org_admin_id, super_admin_id FROM containment_ctx$$,
    '42501',
    'This group has a role binding whose scope no longer exists in this organization. Remove the role on the group page before adding members.',
    'an unresolved app binding denies a new group grant even for the super admin'
);
SELECT tests.clear_authentication();
RESET ROLE;

SELECT ok(
    EXISTS (
        SELECT 1 FROM public.role_bindings AS rb
        JOIN containment_ctx AS ctx ON rb.org_id = ctx.org_id AND rb.app_id = ctx.app_uuid
        WHERE rb.principal_id = '78ccd7ce-b194-4559-8036-101fb95646a9'
          AND rb.scope_type = public.rbac_scope_bundle() AND rb.bundle_id = 12399001
    ),
    'the bundle group has a leftover binding in the former organization'
);
SELECT tests.authenticate_as('test_user');
SELECT throws_ok(
    $$INSERT INTO public.group_members (group_id, user_id, added_by)
      SELECT '78ccd7ce-b194-4559-8036-101fb95646a9', org_admin_id, org_admin_id FROM containment_ctx$$,
    '42501',
    'This group has a role binding whose scope no longer exists in this organization. Remove the role on the group page before adding members.',
    'org_admin cannot join a group with an unresolved bundle after transfer'
);
SELECT tests.clear_authentication();
RESET ROLE;

SELECT * FROM finish();

ROLLBACK;
