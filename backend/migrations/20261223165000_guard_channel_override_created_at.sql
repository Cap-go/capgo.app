-- created_at of a channel permission override is the date the database first
-- saved it: clients can no longer choose it on INSERT or change it on UPDATE.
-- The transfer backfills compare this date with the last transfer. This runs
-- before them, so that every row written from now on has a true date. Rows
-- saved earlier keep the date they have.
--
-- A client value is replaced, not rejected, so that a caller that sends back a
-- whole row still works. An upsert of an existing row keeps its created_at, as
-- before. Same internal roles as public.guard_apps_ownership_history.
CREATE FUNCTION public.guard_channel_override_created_at() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF public.is_internal_request_role(public.current_request_role()) THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.created_at := pg_catalog.now();
  ELSE
    NEW.created_at := OLD.created_at;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.guard_channel_override_created_at() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.guard_channel_override_created_at() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.guard_channel_override_created_at() TO service_role;

COMMENT ON FUNCTION public.guard_channel_override_created_at() IS 'Trigger: channel_permission_overrides.created_at is set by the database for client writes. Internal roles can still set it.';

CREATE TRIGGER guard_channel_override_created_at
BEFORE INSERT OR UPDATE OF created_at ON public.channel_permission_overrides
FOR EACH ROW EXECUTE FUNCTION public.guard_channel_override_created_at();
