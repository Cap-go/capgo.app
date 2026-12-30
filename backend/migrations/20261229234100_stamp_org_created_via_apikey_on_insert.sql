-- Stamp created_via_apikey_rbac_id on trusted API-key org INSERT paths.

CREATE OR REPLACE FUNCTION public.stamp_org_created_via_apikey_on_insert() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $fn$
DECLARE
  api_key_text text;
  api_key public.apikeys%ROWTYPE;
BEGIN
  IF NEW.created_via_apikey_rbac_id IS NOT NULL THEN
    RETURN NEW;
  END IF;

  IF public.current_request_role() IS DISTINCT FROM 'anon'
     AND public.current_request_role() IS DISTINCT FROM 'service_role' THEN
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
  PERFORM pg_catalog.set_config(
    'capgo.org_created_via_apikey_rbac_id',
    api_key.rbac_id::text,
    true
  );

  RETURN NEW;
END;
$fn$;

CREATE TRIGGER stamp_org_created_via_apikey_on_insert
  BEFORE INSERT ON public.orgs
  FOR EACH ROW
  EXECUTE FUNCTION public.stamp_org_created_via_apikey_on_insert();

REVOKE ALL ON FUNCTION public.stamp_org_created_via_apikey_on_insert() FROM PUBLIC;
GRANT ALL ON FUNCTION public.stamp_org_created_via_apikey_on_insert() TO service_role;

CREATE OR REPLACE FUNCTION public.guard_org_created_via_apikey_rbac_id() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $fn$
DECLARE
  v_request_role text := public.current_request_role();
  v_stamp text := pg_catalog.current_setting('capgo.org_created_via_apikey_rbac_id', true);
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.created_via_apikey_rbac_id IS NOT NULL
       AND NOT public.is_internal_request_role(v_request_role)
       AND v_stamp IS DISTINCT FROM NEW.created_via_apikey_rbac_id::text THEN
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