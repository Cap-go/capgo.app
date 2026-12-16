-- Permission containment for role bindings written directly through PostgREST.
-- The priority trigger also requires the request principal to hold every
-- permission of the target role (see migration 20261216095000).
BEGIN;

SELECT plan(12);

CREATE TEMP TABLE containment_ctx ON COMMIT DROP AS
SELECT
    '7a2c1d3e-0b4f-4c5d-8e6f-7a8b9c0d1e2f'::uuid AS org_id,
    tests.get_supabase_uid('test_admin') AS super_admin_id,
    tests.get_supabase_uid('test_user') AS org_admin_id,
    tests.get_supabase_uid('test_user2') AS member_id,
    '8b3d2e4f-1c5a-4d6e-9f7a-8b9c0d1e2f3a'::uuid AS group_id,
    NULL::uuid AS apikey_rbac_id;

GRANT SELECT ON containment_ctx TO authenticated;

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
            SELECT count(*)::integer
            FROM public.role_permissions
            JOIN public.roles ON roles.id = role_permissions.role_id
            JOIN public.permissions ON permissions.id = role_permissions.permission_id
            WHERE roles.is_assignable IS TRUE
                AND permissions.key LIKE 'platform.%'
        ),
        0,
        'no assignable role carries a platform permission'
    );

-- 3) Clients cannot call the helper directly.
SELECT
    ok(
        NOT has_function_privilege('authenticated', 'public.assert_request_principal_holds_role_permissions(uuid, uuid, uuid, uuid)', 'EXECUTE'),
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

-- 8) org_admin can still bind a group to org_member.
SELECT
    lives_ok(
        $$INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by, reason, is_direct)
          SELECT public.rbac_principal_group(), ctx.group_id, roles.id, public.rbac_scope_org(), ctx.org_id, ctx.org_admin_id, 'direct write', true
          FROM containment_ctx AS ctx
          JOIN public.roles ON roles.name = public.rbac_role_org_member() AND roles.scope_type = public.rbac_scope_org()$$,
        'org_admin can still bind a group to org_member directly'
    );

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

SELECT * FROM finish();

ROLLBACK;
