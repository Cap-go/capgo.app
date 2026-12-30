-- Keep org-creation bootstrap bindings aligned when apikeys.expires_at changes.

UPDATE public.role_bindings AS rb
SET expires_at = ak.expires_at
FROM public.orgs AS o,
     public.apikeys AS ak
WHERE rb.principal_type = public.rbac_principal_apikey()
  AND rb.scope_type = public.rbac_scope_org()
  AND rb.principal_id = ak.rbac_id
  AND rb.org_id = o.id
  AND o.created_via_apikey_rbac_id = ak.rbac_id
  AND rb.reason = 'Auto-granted to API key on org creation'
  AND rb.is_direct = true
  AND EXISTS (
    SELECT 1
    FROM public.roles AS r
    WHERE r.id = rb.role_id
      AND r.name = public.rbac_role_org_super_admin()
  )
  AND rb.expires_at IS DISTINCT FROM ak.expires_at;

CREATE OR REPLACE FUNCTION public.sync_apikey_org_create_bootstrap_binding_expiry() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $fn$
BEGIN
  IF NEW.expires_at IS NOT DISTINCT FROM OLD.expires_at THEN
    RETURN NEW;
  END IF;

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

REVOKE ALL ON FUNCTION public.sync_apikey_org_create_bootstrap_binding_expiry() FROM PUBLIC;
GRANT ALL ON FUNCTION public.sync_apikey_org_create_bootstrap_binding_expiry() TO service_role;

CREATE TRIGGER apikeys_sync_org_create_bootstrap_binding_expiry
  AFTER UPDATE OF expires_at ON public.apikeys
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_apikey_org_create_bootstrap_binding_expiry();