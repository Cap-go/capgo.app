-- Capgo's RBAC catalog: every permission, and which role holds which. The roles
-- themselves come from the migrations; a few are repeated here with their settings.
--
-- A new database gets most of these rows from here, not from the migrations:
--   - self-host: the capgo-setup image runs this file (scripts/selfhost-setup.ts);
--   - local development and CI: supabase/seed.sql holds the same statements, because the
--     seed cannot include a file. tests/rbac-reference.unit.test.ts fails if they differ.
-- Capgo Cloud never runs this file: there, migrations change these tables.
--
-- Safe to run again: every statement skips or updates rows that exist.

-- RBAC catalog: begin (same statements as supabase/reference/rbac.sql; tests/rbac-reference.unit.test.ts compares them)
INSERT INTO public.permissions (key, scope_type, description)
VALUES
  (public.rbac_perm_org_read(), public.rbac_scope_org(), 'Read org level settings and metadata'),
  (public.rbac_perm_org_create_app(), public.rbac_scope_org(), 'Create a new app within an organization'),
  (public.rbac_perm_org_update_settings(), public.rbac_scope_org(), 'Update org configuration/settings'),
  (public.rbac_perm_org_delete(), public.rbac_scope_org(), 'Delete an organization'),
  (public.rbac_perm_org_read_members(), public.rbac_scope_org(), 'Read org membership list'),
  (public.rbac_perm_org_invite_user(), public.rbac_scope_org(), 'Invite or add members to org'),
  (public.rbac_perm_org_update_user_roles(), public.rbac_scope_org(), 'Change org/member roles'),
  (public.rbac_perm_org_manage_apikeys(), public.rbac_scope_org(), 'Manage API keys for the org without assigning user roles'),
  (public.rbac_perm_app_manage_apikeys(), public.rbac_scope_app(), 'Create, update and delete API keys limited to this app'),
  (public.rbac_perm_org_read_billing(), public.rbac_scope_org(), 'Read org billing settings'),
  (public.rbac_perm_org_update_billing(), public.rbac_scope_org(), 'Update org billing settings'),
  (public.rbac_perm_org_read_invoices(), public.rbac_scope_org(), 'Read invoices'),
  (public.rbac_perm_org_read_audit(), public.rbac_scope_org(), 'Read org-level audit trail'),
  (public.rbac_perm_org_read_billing_audit(), public.rbac_scope_org(), 'Read billing/audit details'),
  (public.rbac_perm_app_read(), public.rbac_scope_app(), 'Read app metadata'),
  (public.rbac_perm_app_update_settings(), public.rbac_scope_app(), 'Update app settings'),
  (public.rbac_perm_app_delete(), public.rbac_scope_app(), 'Delete an app'),
  (public.rbac_perm_app_read_bundles(), public.rbac_scope_app(), 'Read app bundle metadata'),
  (public.rbac_perm_app_upload_bundle(), public.rbac_scope_app(), 'Upload a bundle'),
  (public.rbac_perm_app_create_channel(), public.rbac_scope_app(), 'Create channels'),
  (public.rbac_perm_app_read_channels(), public.rbac_scope_app(), 'List/read channels'),
  (public.rbac_perm_app_read_logs(), public.rbac_scope_app(), 'Read app logs/metrics'),
  ('app.manage_notifications', public.rbac_scope_app(), 'Manage notification campaigns, badge updates, recipient lookup, and delivery stats for an app'),
  (public.rbac_perm_app_manage_devices(), public.rbac_scope_app(), 'Manage devices at app scope'),
  (public.rbac_perm_app_read_devices(), public.rbac_scope_app(), 'Read devices at app scope'),
  (public.rbac_perm_app_build_native(), public.rbac_scope_app(), 'Trigger native builds'),
  (public.rbac_perm_app_read_audit(), public.rbac_scope_app(), 'Read app-level audit trail'),
  (public.rbac_perm_app_update_user_roles(), public.rbac_scope_app(), 'Update user roles for this app'),
  (public.rbac_perm_app_transfer(), public.rbac_scope_app(), 'Transfer app to another organization'),
  (public.rbac_perm_bundle_delete(), public.rbac_scope_app(), 'Delete a bundle'),
  (public.rbac_perm_channel_read(), public.rbac_scope_channel(), 'Read channel metadata'),
  (public.rbac_perm_channel_update_settings(), public.rbac_scope_channel(), 'Update channel settings'),
  (public.rbac_perm_channel_delete(), public.rbac_scope_channel(), 'Delete a channel'),
  (public.rbac_perm_channel_read_history(), public.rbac_scope_channel(), 'Read deploy history'),
  (public.rbac_perm_channel_promote_bundle(), public.rbac_scope_channel(), 'Promote bundle to channel'),
  (public.rbac_perm_channel_rollback_bundle(), public.rbac_scope_channel(), 'Rollback bundle on channel'),
  (public.rbac_perm_channel_manage_forced_devices(), public.rbac_scope_channel(), 'Manage forced devices'),
  (public.rbac_perm_channel_read_forced_devices(), public.rbac_scope_channel(), 'Read forced devices'),
  (public.rbac_perm_channel_read_audit(), public.rbac_scope_channel(), 'Read channel-level audit')
ON CONFLICT (key) DO NOTHING;

-- Attach permissions to roles
-- org_super_admin: full org + app + channel control
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM public.roles r
JOIN public.permissions p ON p.key IN (
  public.rbac_perm_org_read(), public.rbac_perm_org_create_app(), public.rbac_perm_org_update_settings(), public.rbac_perm_org_delete(), public.rbac_perm_org_read_members(), public.rbac_perm_org_invite_user(), public.rbac_perm_org_update_user_roles(), public.rbac_perm_org_manage_apikeys(),
  public.rbac_perm_org_read_billing(), public.rbac_perm_org_update_billing(), public.rbac_perm_org_read_invoices(), public.rbac_perm_org_read_audit(), public.rbac_perm_org_read_billing_audit(),
  public.rbac_perm_app_read(), public.rbac_perm_app_update_settings(), public.rbac_perm_app_delete(), public.rbac_perm_app_read_bundles(), public.rbac_perm_app_upload_bundle(),
  public.rbac_perm_app_create_channel(), public.rbac_perm_app_read_channels(), public.rbac_perm_app_read_logs(), public.rbac_perm_app_manage_devices(), public.rbac_perm_app_read_devices(),
  'app.manage_notifications',
  public.rbac_perm_app_build_native(), public.rbac_perm_app_read_audit(), public.rbac_perm_app_update_user_roles(), public.rbac_perm_app_manage_apikeys(), public.rbac_perm_app_transfer(), public.rbac_perm_bundle_delete(),
  public.rbac_perm_channel_read(), public.rbac_perm_channel_update_settings(), public.rbac_perm_channel_delete(), public.rbac_perm_channel_read_history(),
  public.rbac_perm_channel_promote_bundle(), public.rbac_perm_channel_rollback_bundle(), public.rbac_perm_channel_manage_forced_devices(), public.rbac_perm_channel_read_forced_devices(), public.rbac_perm_channel_read_audit()
)
WHERE r.name = public.rbac_role_org_super_admin()
ON CONFLICT DO NOTHING;

-- org_admin: org management without billing updates or org/app deletion.
-- Channel and bundle delete are included so Admin keys can create and clean
-- up channels (CI preview lifecycle) without needing Super Admin.
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM public.roles r
JOIN public.permissions p ON p.key IN (
  public.rbac_perm_org_read(), public.rbac_perm_org_create_app(), public.rbac_perm_org_update_settings(), public.rbac_perm_org_read_members(), public.rbac_perm_org_invite_user(), public.rbac_perm_org_update_user_roles(), public.rbac_perm_org_manage_apikeys(),
  public.rbac_perm_org_read_billing(), public.rbac_perm_org_read_invoices(), public.rbac_perm_org_read_audit(), public.rbac_perm_org_read_billing_audit(),
  public.rbac_perm_app_read(), public.rbac_perm_app_update_settings(), public.rbac_perm_app_read_bundles(), public.rbac_perm_app_upload_bundle(),
  public.rbac_perm_app_create_channel(), public.rbac_perm_app_read_channels(), public.rbac_perm_app_read_logs(), public.rbac_perm_app_manage_devices(), public.rbac_perm_app_read_devices(),
  'app.manage_notifications',
  public.rbac_perm_app_build_native(), public.rbac_perm_app_read_audit(), public.rbac_perm_app_update_user_roles(), public.rbac_perm_app_manage_apikeys(),
  public.rbac_perm_bundle_delete(),
  public.rbac_perm_channel_read(), public.rbac_perm_channel_update_settings(), public.rbac_perm_channel_delete(), public.rbac_perm_channel_read_history(),
  public.rbac_perm_channel_promote_bundle(), public.rbac_perm_channel_rollback_bundle(), public.rbac_perm_channel_manage_forced_devices(), public.rbac_perm_channel_read_forced_devices(), public.rbac_perm_channel_read_audit()
)
WHERE r.name = public.rbac_role_org_admin()
ON CONFLICT DO NOTHING;

-- org_billing_admin: billing only
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM public.roles r
JOIN public.permissions p ON p.key IN (
  public.rbac_perm_org_read(), public.rbac_perm_org_create_app(), public.rbac_perm_org_read_billing(), public.rbac_perm_org_update_billing(), public.rbac_perm_org_read_invoices(), public.rbac_perm_org_read_billing_audit()
)
WHERE r.name = public.rbac_role_org_billing_admin()
ON CONFLICT DO NOTHING;

-- org_member: org-only access (no app permissions).
-- org.read_billing is default so members can see plan/usage; orgs can revoke it.
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM public.roles r
JOIN public.permissions p ON p.key IN (
  public.rbac_perm_org_read(), public.rbac_perm_org_create_app(), public.rbac_perm_org_read_members(),
  public.rbac_perm_org_read_billing()
)
WHERE r.name = public.rbac_role_org_member()
ON CONFLICT DO NOTHING;

-- Legacy non-assignable billing-read role used by the backfill migration.
INSERT INTO public.roles (name, scope_type, description, priority_rank, is_assignable, created_by)
VALUES (
  'org_billing_reader',
  public.rbac_scope_org(),
  'Legacy billing read access preserved for users who already saw plan/usage before org.read_billing was enforced',
  5,
  false,
  NULL
)
ON CONFLICT (name) DO UPDATE
SET
  scope_type = EXCLUDED.scope_type,
  description = EXCLUDED.description,
  priority_rank = EXCLUDED.priority_rank,
  is_assignable = EXCLUDED.is_assignable;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM public.roles r
JOIN public.permissions p ON p.key = public.rbac_perm_org_read_billing()
WHERE r.name = 'org_billing_reader'
ON CONFLICT DO NOTHING;

-- apikey_org_reader: compatibility org metadata read without org-wide app access
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM public.roles r
JOIN public.permissions p ON p.key = public.rbac_perm_org_read()
WHERE r.name = public.rbac_role_apikey_org_reader()
ON CONFLICT DO NOTHING;

-- app_admin: full app control
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM public.roles r
JOIN public.permissions p ON p.key IN (
  public.rbac_perm_app_read(), public.rbac_perm_app_update_settings(), public.rbac_perm_app_read_bundles(), public.rbac_perm_app_upload_bundle(),
  public.rbac_perm_app_create_channel(), public.rbac_perm_app_read_channels(), public.rbac_perm_app_read_logs(), public.rbac_perm_app_manage_devices(),
  'app.manage_notifications',
  public.rbac_perm_app_read_devices(), public.rbac_perm_app_build_native(), public.rbac_perm_app_read_audit(), public.rbac_perm_app_update_user_roles(), public.rbac_perm_app_manage_apikeys(), public.rbac_perm_bundle_delete(),
  public.rbac_perm_channel_read(), public.rbac_perm_channel_update_settings(), public.rbac_perm_channel_delete(), public.rbac_perm_channel_read_history(),
  public.rbac_perm_channel_promote_bundle(), public.rbac_perm_channel_rollback_bundle(), public.rbac_perm_channel_manage_forced_devices(), public.rbac_perm_channel_read_forced_devices(), public.rbac_perm_channel_read_audit()
)
WHERE r.name = public.rbac_role_app_admin()
ON CONFLICT DO NOTHING;

-- app_developer: upload/promote bundles and manage devices, but no direct channel setting updates
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM public.roles r
JOIN public.permissions p ON p.key IN (
  public.rbac_perm_app_read(), public.rbac_perm_app_read_bundles(), public.rbac_perm_app_upload_bundle(), public.rbac_perm_app_create_channel(), public.rbac_perm_app_read_channels(), public.rbac_perm_app_read_logs(),
  'app.manage_notifications',
  public.rbac_perm_app_manage_devices(), public.rbac_perm_app_read_devices(), public.rbac_perm_app_build_native(), public.rbac_perm_app_read_audit(),
  public.rbac_perm_channel_read(), public.rbac_perm_channel_read_history(),
  public.rbac_perm_channel_promote_bundle(), public.rbac_perm_channel_rollback_bundle(), public.rbac_perm_channel_manage_forced_devices(), public.rbac_perm_channel_read_forced_devices(), public.rbac_perm_channel_read_audit()
)
WHERE r.name = public.rbac_role_app_developer()
ON CONFLICT DO NOTHING;

-- app_notifications: notification send, recipient lookup, badge, campaign, and stats access only
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM public.roles r
JOIN public.permissions p ON p.key = 'app.manage_notifications'
WHERE r.name = 'app_notifications'
ON CONFLICT DO NOTHING;

-- app_uploader: upload only plus channel promote without settings writes
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM public.roles r
JOIN public.permissions p ON p.key IN (
  public.rbac_perm_app_read(), public.rbac_perm_app_read_bundles(), public.rbac_perm_app_upload_bundle(), public.rbac_perm_app_read_channels(), public.rbac_perm_app_read_logs(), public.rbac_perm_app_read_devices(), public.rbac_perm_app_read_audit(),
  public.rbac_perm_channel_read(), public.rbac_perm_channel_promote_bundle()
)
WHERE r.name = public.rbac_role_app_uploader()
ON CONFLICT DO NOTHING;

-- app_preview: app-scoped bootstrap permissions. Channel lifecycle access is
-- granted only through a system-managed channel_preview binding after creation.
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM public.roles r
JOIN public.permissions p ON p.key IN (
  public.rbac_perm_app_read(), public.rbac_perm_app_read_bundles(), public.rbac_perm_app_upload_bundle(),
  public.rbac_perm_app_create_channel()
)
WHERE r.name = 'app_preview'
ON CONFLICT DO NOTHING;

INSERT INTO public.roles (name, scope_type, description, priority_rank, is_assignable, created_by)
VALUES (
  public.rbac_role_apikey_manager(),
  public.rbac_scope_org(),
  'Manage API keys for CI/CD without org role assignment rights',
  78,
  true,
  NULL
)
ON CONFLICT (name) DO UPDATE
SET
  scope_type = EXCLUDED.scope_type,
  description = EXCLUDED.description,
  priority_rank = EXCLUDED.priority_rank,
  is_assignable = EXCLUDED.is_assignable;

-- apikey_manager: manage API keys and read org policy metadata without role assignment rights
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM public.roles r
JOIN public.permissions p ON p.key IN (
  public.rbac_perm_org_manage_apikeys(),
  public.rbac_perm_org_read()
)
WHERE r.name = public.rbac_role_apikey_manager()
ON CONFLICT DO NOTHING;

INSERT INTO public.roles (name, scope_type, description, priority_rank, is_assignable, created_by)
VALUES
  (
    'channel_preview',
    public.rbac_scope_channel(),
    'Preview deployment lifecycle for a channel created by an app-preview API key',
    68,
    false,
    NULL
  ),
  (
    public.rbac_role_channel_developer(),
    public.rbac_scope_channel(),
    'Developer access to a channel: promote and rollback bundles without settings writes',
    58,
    true,
    NULL
  ),
  (
    public.rbac_role_channel_uploader(),
    public.rbac_scope_channel(),
    'Upload-only access to a channel: read metadata and promote bundles',
    57,
    true,
    NULL
  )
ON CONFLICT (name) DO UPDATE
SET
  scope_type = EXCLUDED.scope_type,
  description = EXCLUDED.description,
  priority_rank = EXCLUDED.priority_rank,
  is_assignable = EXCLUDED.is_assignable;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM public.roles r
JOIN public.permissions p ON p.key IN (
  public.rbac_perm_channel_read(), public.rbac_perm_channel_read_history(), public.rbac_perm_channel_promote_bundle(),
  public.rbac_perm_channel_rollback_bundle(), public.rbac_perm_channel_manage_forced_devices(), public.rbac_perm_channel_read_forced_devices(), public.rbac_perm_channel_read_audit()
)
WHERE r.name = public.rbac_role_channel_developer()
ON CONFLICT DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM public.roles r
JOIN public.permissions p ON p.key IN (
  public.rbac_perm_channel_read(), public.rbac_perm_channel_promote_bundle()
)
WHERE r.name = public.rbac_role_channel_uploader()
ON CONFLICT DO NOTHING;

-- channel_preview: system-managed access for the channel its app_preview key created
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM public.roles r
JOIN public.permissions p ON p.key IN (
  public.rbac_perm_channel_read(), public.rbac_perm_channel_promote_bundle(), public.rbac_perm_channel_delete()
)
WHERE r.name = 'channel_preview'
ON CONFLICT DO NOTHING;

-- app_reader: read-only app access plus read-only access to every channel in the app
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM public.roles r
JOIN public.permissions p ON p.key IN (
  public.rbac_perm_app_read(), public.rbac_perm_app_read_bundles(), public.rbac_perm_app_read_channels(), public.rbac_perm_app_read_logs(), public.rbac_perm_app_read_devices(), public.rbac_perm_app_read_audit(),
  public.rbac_perm_channel_read(), public.rbac_perm_channel_read_history(), public.rbac_perm_channel_read_forced_devices(), public.rbac_perm_channel_read_audit()
)
WHERE r.name = public.rbac_role_app_reader()
ON CONFLICT DO NOTHING;

-- channel_admin: full channel control
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM public.roles r
JOIN public.permissions p ON p.key IN (
  public.rbac_perm_channel_read(), public.rbac_perm_channel_update_settings(), public.rbac_perm_channel_delete(), public.rbac_perm_channel_read_history(),
  public.rbac_perm_channel_promote_bundle(), public.rbac_perm_channel_rollback_bundle(), public.rbac_perm_channel_manage_forced_devices(),
  public.rbac_perm_channel_read_forced_devices(), public.rbac_perm_channel_read_audit()
)
WHERE r.name = public.rbac_role_channel_admin()
ON CONFLICT DO NOTHING;

-- channel_reader: read-only
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM public.roles r
JOIN public.permissions p ON p.key IN (
  public.rbac_perm_channel_read(), public.rbac_perm_channel_read_history(), public.rbac_perm_channel_read_forced_devices(), public.rbac_perm_channel_read_audit()
)
WHERE r.name = public.rbac_role_channel_reader()
ON CONFLICT DO NOTHING;
-- RBAC catalog: end
