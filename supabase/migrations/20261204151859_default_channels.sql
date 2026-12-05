-- Default channel: every app created in a new org starts with a `production`
-- channel, set as the default (public) channel.
--
-- Existing orgs are not affected: the flag defaults to false and only the org
-- creation endpoint (POST /organization, used by the dashboard and the CLI)
-- sets it to true.
-- Upgrade path: more default channels, or a per-plan cap on extra channels,
-- can key off the same flag.

ALTER TABLE public.orgs
  ADD COLUMN default_channels_enabled boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.orgs.default_channels_enabled IS
  'When true, apps created in this org get a default production channel. Set for orgs created after default channels shipped.';

CREATE OR REPLACE FUNCTION public.create_default_app_channels()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.orgs AS o
    WHERE o.id = NEW.owner_org AND o.default_channels_enabled
  ) THEN
    RETURN NEW;
  END IF;

  -- No bundle yet (version NULL): devices keep their builtin bundle until the
  -- first upload.
  INSERT INTO public.channels (app_id, owner_org, created_by, name, public)
  SELECT NEW.app_id, NEW.owner_org, COALESCE(auth.uid(), NEW.user_id), 'production', true
  WHERE NOT EXISTS (
    SELECT 1 FROM public.channels AS c
    WHERE c.app_id = NEW.app_id AND c.name = 'production'
  );

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.create_default_app_channels() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.create_default_app_channels() FROM PUBLIC;
GRANT ALL ON FUNCTION public.create_default_app_channels() TO service_role;

CREATE TRIGGER create_default_app_channels
AFTER INSERT ON public.apps
FOR EACH ROW EXECUTE FUNCTION public.create_default_app_channels();
