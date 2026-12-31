-- Stamp created_via_apikey_rbac_id on trusted API-key org INSERT paths.
-- BEFORE triggers fire in name order: guard_org_created_via_apikey_rbac_id checks the
-- value the client sent, then this trigger sets the trusted one.
-- Migrations deploy before the API worker: a worker that does not send the column yet
-- still gets its orgs stamped here.

CREATE OR REPLACE FUNCTION public.stamp_org_created_via_apikey_on_insert() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $fn$
DECLARE
  api_key_text text;
  api_key public.apikeys%ROWTYPE;
  v_request_role text := public.current_request_role();
BEGIN
  IF NEW.created_via_apikey_rbac_id IS NOT NULL THEN
    RETURN NEW;
  END IF;

  -- POST /organization inserts on a direct backend connection that only sets the key
  -- header, so its request role is 'none': is_internal_request_role() covers it.
  IF v_request_role IS DISTINCT FROM 'anon'
     AND NOT public.is_internal_request_role(v_request_role) THEN
    RETURN NEW;
  END IF;

  SELECT public.get_apikey_header() INTO api_key_text;
  IF api_key_text IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT *
  INTO api_key
  FROM public.find_apikey_by_value(api_key_text)
  LIMIT 1;

  IF api_key.id IS NULL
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

  NEW.created_via_apikey_rbac_id := api_key.rbac_id;

  RETURN NEW;
END;
$fn$;

CREATE TRIGGER stamp_org_created_via_apikey_on_insert
  BEFORE INSERT ON public.orgs
  FOR EACH ROW
  EXECUTE FUNCTION public.stamp_org_created_via_apikey_on_insert();

REVOKE ALL ON FUNCTION public.stamp_org_created_via_apikey_on_insert() FROM PUBLIC, anon, authenticated;
GRANT ALL ON FUNCTION public.stamp_org_created_via_apikey_on_insert() TO service_role;

-- The binding gets the key's expiry only now. Every migration is applied on its own, so
-- an org created between two of them must never get an expiring binding without a stamp:
-- the sync in 20261231186100 would skip that binding when the key is renewed.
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
