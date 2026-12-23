CREATE OR REPLACE FUNCTION public.guard_app_versions_created_at() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $$
DECLARE
  v_request_role text := public.current_request_role();
BEGIN
  IF public.is_internal_request_role(v_request_role) THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.created_at := pg_catalog.now();
    RETURN NEW;
  END IF;

  IF NEW.created_at IS NULL AND OLD.created_at IS NOT NULL THEN
    RAISE EXCEPTION 'APP_VERSION_CREATED_AT_CLIENT_WRITE_DENIED'
      USING ERRCODE = '42501',
        DETAIL = 'app_versions.created_at cannot be cleared by API clients.';
  END IF;

  IF OLD.created_at IS NOT NULL
    AND NEW.created_at IS NOT NULL
    AND pg_catalog.date_trunc('milliseconds', NEW.created_at)
      IS NOT DISTINCT FROM pg_catalog.date_trunc('milliseconds', OLD.created_at) THEN
    NEW.created_at := OLD.created_at;
    RETURN NEW;
  END IF;

  IF NEW.created_at IS NOT DISTINCT FROM OLD.created_at THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'APP_VERSION_CREATED_AT_CLIENT_WRITE_DENIED'
    USING ERRCODE = '42501',
      DETAIL = 'app_versions.created_at is set at insert time and cannot be changed by API clients.';
END;
$$;

ALTER FUNCTION public.guard_app_versions_created_at() OWNER TO postgres;

COMMENT ON FUNCTION public.guard_app_versions_created_at() IS
  'For API clients, sets app_versions.created_at on insert and rejects updates that change it.';

DROP TRIGGER IF EXISTS guard_app_versions_created_at ON public.app_versions;

CREATE TRIGGER guard_app_versions_created_at
  BEFORE INSERT OR UPDATE ON public.app_versions
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_app_versions_created_at();

REVOKE ALL ON FUNCTION public.guard_app_versions_created_at() FROM PUBLIC;