-- Serialize global-permission changes with org-create and bootstrap binding writes.

CREATE OR REPLACE FUNCTION public.lock_rbac_apikey_principal_on_global_permission() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $fn$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM public.lock_rbac_apikey_principal(OLD.apikey_rbac_id);
    RETURN OLD;
  END IF;

  PERFORM public.lock_rbac_apikey_principal(NEW.apikey_rbac_id);
  RETURN NEW;
END;
$fn$;

REVOKE ALL ON FUNCTION public.lock_rbac_apikey_principal_on_global_permission() FROM PUBLIC, anon, authenticated;
GRANT ALL ON FUNCTION public.lock_rbac_apikey_principal_on_global_permission() TO service_role;

CREATE TRIGGER lock_rbac_apikey_principal_on_global_permission
  BEFORE INSERT OR DELETE OR UPDATE ON public.apikey_global_permissions
  FOR EACH ROW
  EXECUTE FUNCTION public.lock_rbac_apikey_principal_on_global_permission();
