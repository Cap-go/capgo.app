-- Scope API-key org-creation bootstrap bindings to key lifetime and stop
-- self-created org bindings from satisfying org.create capability checks.

ALTER TABLE public.orgs
  ADD COLUMN IF NOT EXISTS created_via_apikey_rbac_id uuid;

COMMENT ON COLUMN public.orgs.created_via_apikey_rbac_id IS
  'When set, the org was created through POST /organization with this API-key rbac principal; such orgs do not count toward org.create capability.';

UPDATE public.orgs AS o
SET created_via_apikey_rbac_id = rb.principal_id
FROM public.role_bindings AS rb
WHERE rb.org_id = o.id
  AND rb.principal_type = public.rbac_principal_apikey()
  AND rb.scope_type = public.rbac_scope_org()
  AND rb.reason = 'Auto-granted to API key on org creation'
  AND rb.is_direct = true
  AND o.created_via_apikey_rbac_id IS NULL;

CREATE OR REPLACE FUNCTION public.apikey_has_current_org_create_capability(p_apikey_rbac_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $fn$
  SELECT EXISTS (
    SELECT 1
    FROM public.role_bindings AS rb
    INNER JOIN public.roles AS r ON r.id = rb.role_id
    INNER JOIN public.orgs AS o ON o.id = rb.org_id
    WHERE rb.principal_type = public.rbac_principal_apikey()
      AND rb.principal_id = p_apikey_rbac_id
      AND rb.scope_type = public.rbac_scope_org()
      AND r.scope_type = public.rbac_scope_org()
      AND (
        rb.expires_at IS NULL
        OR rb.expires_at > pg_catalog.now()
      )
      AND r.name IN (
        public.rbac_role_org_super_admin(),
        public.rbac_role_org_admin()
      )
      AND o.created_via_apikey_rbac_id IS DISTINCT FROM p_apikey_rbac_id
  )
$fn$;

COMMENT ON FUNCTION public.apikey_has_current_org_create_capability(uuid) IS
  'True when the API key still has a current org-scoped admin binding outside orgs it created via org.create.';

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