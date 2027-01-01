WITH params AS (
  SELECT :creatorUserId::uuid AS user_id, :creatorApikeyRbacId::nullable(uuid) AS apikey_rbac_id
),
new_app AS (
  INSERT INTO public.apps (
    owner_org,
    app_id,
    icon_url,
    name,
    retention,
    default_upload_channel,
    need_onboarding,
    created_from_onboarding,
    existing_app,
    ios_store_url,
    android_store_url,
    onboarding
  )
  VALUES (
    :ownerOrg::uuid,
    :appId,
    :iconUrl,
    :name,
    :retention::bigint,
    :defaultUploadChannel,
    :needOnboarding::boolean,
    :createdFromOnboarding::boolean,
    :existingApp::boolean,
    :iosStoreUrl::nullable(text),
    :androidStoreUrl::nullable(text),
    :onboarding::jsonb
  )
  RETURNING *
),
creator_binding AS (
  INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, granted_by, reason, is_direct)
  SELECT public.rbac_principal_user(), params.user_id, r.id, public.rbac_scope_app(), new_app.owner_org, new_app.id, params.user_id, 'App creator', true
  FROM new_app
  CROSS JOIN params
  JOIN public.roles r ON r.name = public.rbac_role_app_admin() AND r.scope_type = public.rbac_scope_app()
  WHERE NOT public.rbac_check_permission_direct(public.rbac_perm_app_update_settings(), params.user_id, new_app.owner_org, new_app.app_id, NULL::bigint, NULL::text)
  ON CONFLICT DO NOTHING
),
-- An API key acts with its own bindings, never its owner's: a key that may create apps
-- without an org-wide app role (org_member) would otherwise have no right on the app it
-- just created. It gets app_developer, the most an app admin can give a key by hand.
creator_key_binding AS (
  INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, granted_by, reason, is_direct)
  SELECT public.rbac_principal_apikey(), params.apikey_rbac_id, r.id, public.rbac_scope_app(), new_app.owner_org, new_app.id, params.user_id, 'App creator key', true
  FROM new_app
  CROSS JOIN params
  JOIN public.roles r ON r.name = public.rbac_role_app_developer() AND r.scope_type = public.rbac_scope_app()
  WHERE params.apikey_rbac_id IS NOT NULL
    AND NOT public.rbac_has_permission(public.rbac_principal_apikey(), params.apikey_rbac_id, public.rbac_perm_app_build_native(), new_app.owner_org, new_app.app_id, NULL::bigint)
  ON CONFLICT DO NOTHING
)
SELECT * FROM new_app
