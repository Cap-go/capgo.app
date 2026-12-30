-- Block client writes to orgs.created_via_apikey_rbac_id (legacy REST / console SQL).

CREATE OR REPLACE FUNCTION public.guard_org_created_via_apikey_rbac_id() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $fn$
DECLARE
  v_request_role text := public.current_request_role();
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.created_via_apikey_rbac_id IS NOT NULL
       AND NOT public.is_internal_request_role(v_request_role) THEN
      RAISE EXCEPTION 'ORG_CREATED_VIA_APIKEY_CLIENT_WRITE_DENIED'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.created_via_apikey_rbac_id IS DISTINCT FROM OLD.created_via_apikey_rbac_id THEN
    IF NOT public.is_internal_request_role(v_request_role) THEN
      RAISE EXCEPTION 'ORG_CREATED_VIA_APIKEY_CLIENT_WRITE_DENIED'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$fn$;

CREATE TRIGGER guard_org_created_via_apikey_rbac_id
  BEFORE INSERT OR UPDATE ON public.orgs
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_org_created_via_apikey_rbac_id();

REVOKE ALL ON FUNCTION public.guard_org_created_via_apikey_rbac_id() FROM PUBLIC, anon, authenticated;
GRANT ALL ON FUNCTION public.guard_org_created_via_apikey_rbac_id() TO service_role;

CREATE OR REPLACE FUNCTION public.bind_creating_apikey_to_org_on_create() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $fn$
DECLARE
  api_key_text text;
  api_key public.apikeys%ROWTYPE;
  org_super_admin_role_id uuid;
BEGIN
  SELECT public.get_apikey_header() INTO api_key_text;
  IF api_key_text IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT *
  INTO api_key
  FROM public.find_apikey_by_value(api_key_text)
  LIMIT 1;

  IF api_key.id IS NULL
    OR public.is_apikey_expired(api_key.expires_at)
    OR api_key.user_id IS DISTINCT FROM NEW.created_by
  THEN
    RETURN NEW;
  END IF;

  PERFORM public.lock_rbac_apikey_principal(api_key.rbac_id);

  SELECT ak.expires_at
  INTO api_key.expires_at
  FROM public.apikeys AS ak
  WHERE ak.rbac_id = api_key.rbac_id;

  IF public.is_apikey_expired(api_key.expires_at) THEN
    RETURN NEW;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.apikey_global_permissions AS agp
    WHERE agp.apikey_rbac_id = api_key.rbac_id
      AND agp.permission_key = public.rbac_perm_org_create()
  )
  OR NOT public.apikey_has_current_org_create_capability(api_key.rbac_id) THEN
    RETURN NEW;
  END IF;

  SELECT roles.id
  INTO org_super_admin_role_id
  FROM public.roles
  WHERE roles.name = public.rbac_role_org_super_admin()
    AND roles.scope_type = public.rbac_scope_org()
  LIMIT 1;

  IF org_super_admin_role_id IS NULL THEN
    RAISE EXCEPTION 'org_super_admin role not found';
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
    api_key.rbac_id,
    org_super_admin_role_id,
    public.rbac_scope_org(),
    NEW.id,
    NEW.created_by,
    pg_catalog.now(),
    api_key.expires_at,
    'Auto-granted to API key on org creation',
    true
  )
  ON CONFLICT DO NOTHING;

  RETURN NEW;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.sync_apikey_org_create_bootstrap_binding_expiry() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $fn$
BEGIN
  IF NEW.expires_at IS NOT DISTINCT FROM OLD.expires_at THEN
    RETURN NEW;
  END IF;

  PERFORM public.lock_rbac_apikey_principal(NEW.rbac_id);

  UPDATE public.role_bindings AS rb
  SET expires_at = NEW.expires_at
  FROM public.orgs AS o
  WHERE rb.principal_type = public.rbac_principal_apikey()
    AND rb.principal_id = NEW.rbac_id
    AND rb.scope_type = public.rbac_scope_org()
    AND rb.org_id = o.id
    AND o.created_via_apikey_rbac_id = NEW.rbac_id
    AND rb.reason = 'Auto-granted to API key on org creation'
    AND rb.is_direct = true
    AND EXISTS (
      SELECT 1
      FROM public.roles AS r
      WHERE r.id = rb.role_id
        AND r.name = public.rbac_role_org_super_admin()
    );

  RETURN NEW;
END;
$fn$;
