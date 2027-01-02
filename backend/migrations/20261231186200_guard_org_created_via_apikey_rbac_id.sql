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
