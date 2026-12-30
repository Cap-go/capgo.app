-- Serialize explicit API-key org-create grants with renewal and recheck gates under lock.

CREATE OR REPLACE FUNCTION public.grant_apikey_org_super_admin_on_org_create(
  p_apikey_rbac_id uuid,
  p_role_id uuid,
  p_org_id uuid,
  p_granted_by uuid
) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $fn$
DECLARE
  v_expires_at timestamptz;
BEGIN
  PERFORM public.lock_rbac_apikey_principal(p_apikey_rbac_id);

  SELECT ak.expires_at
  INTO v_expires_at
  FROM public.apikeys AS ak
  WHERE ak.rbac_id = p_apikey_rbac_id;

  IF NOT FOUND OR public.is_apikey_expired(v_expires_at) THEN
    RAISE EXCEPTION 'apikey_expired';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.apikey_global_permissions AS agp
    WHERE agp.apikey_rbac_id = p_apikey_rbac_id
      AND agp.permission_key = public.rbac_perm_org_create()
  )
  OR NOT public.apikey_has_current_org_create_capability(p_apikey_rbac_id) THEN
    RAISE EXCEPTION 'permission_denied';
  END IF;

  INSERT INTO public.role_bindings (
    principal_type,
    principal_id,
    role_id,
    scope_type,
    org_id,
    granted_by,
    granted_at,
    expires_at,
    reason,
    is_direct
  )
  VALUES (
    public.rbac_principal_apikey(),
    p_apikey_rbac_id,
    p_role_id,
    public.rbac_scope_org(),
    p_org_id,
    p_granted_by,
    pg_catalog.now(),
    v_expires_at,
    'Auto-granted to API key on org creation',
    true
  )
  ON CONFLICT DO NOTHING;
END;
$fn$;

REVOKE ALL ON FUNCTION public.grant_apikey_org_super_admin_on_org_create(uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT ALL ON FUNCTION public.grant_apikey_org_super_admin_on_org_create(uuid, uuid, uuid, uuid) TO service_role;
