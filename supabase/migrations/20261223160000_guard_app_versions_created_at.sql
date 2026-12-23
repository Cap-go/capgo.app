CREATE OR REPLACE FUNCTION public.guard_app_versions_created_at() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $$
DECLARE
  v_request_role text := public.current_request_role();
BEGIN
  IF NEW.created_at IS NOT DISTINCT FROM OLD.created_at THEN
    RETURN NEW;
  END IF;

  IF public.is_internal_request_role(v_request_role) THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'APP_VERSION_CREATED_AT_CLIENT_WRITE_DENIED'
    USING ERRCODE = '42501',
      DETAIL = 'app_versions.created_at is set at insert time and cannot be changed by API clients.';
END;
$$;

ALTER FUNCTION public.guard_app_versions_created_at() OWNER TO postgres;

COMMENT ON FUNCTION public.guard_app_versions_created_at() IS
  'Rejects client-context updates to app_versions.created_at (anon/authenticated, including API keys).';

CREATE TRIGGER guard_app_versions_created_at
  BEFORE UPDATE OF created_at ON public.app_versions
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_app_versions_created_at();

REVOKE ALL ON FUNCTION public.guard_app_versions_created_at() FROM PUBLIC;
GRANT ALL ON FUNCTION public.guard_app_versions_created_at() TO anon;
GRANT ALL ON FUNCTION public.guard_app_versions_created_at() TO authenticated;
GRANT ALL ON FUNCTION public.guard_app_versions_created_at() TO service_role;