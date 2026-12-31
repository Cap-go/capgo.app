-- One free cloud simulator session per trial build: the trial ends in a running app, not in
-- a file to download. trial_build_request_id is set by the backend only, from a trial build
-- of the same app that succeeded.
ALTER TABLE public.simulator_sessions
  ADD COLUMN trial_build_request_id uuid;

COMMENT ON COLUMN public.simulator_sessions.trial_build_request_id IS 'Set when the session is the free one of a trial build: it is not billed. Set by the backend only.';

-- A session that failed to start frees the slot; any other one uses it for good.
CREATE UNIQUE INDEX simulator_sessions_one_per_trial_build
  ON public.simulator_sessions (trial_build_request_id)
  WHERE trial_build_request_id IS NOT NULL AND status <> 'errored';

-- Simulator time is written to build_logs from several places (explicit stop, the expiry
-- sweep, app deletion). Refusing the row here keeps a trial session free on all of them.
CREATE FUNCTION public.skip_trial_simulator_build_log() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF NEW.build_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    IF EXISTS (
      SELECT 1 FROM public.simulator_sessions
      WHERE id = NEW.build_id::uuid AND trial_build_request_id IS NOT NULL
    ) THEN
      RETURN NULL;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.skip_trial_simulator_build_log() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.skip_trial_simulator_build_log() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.skip_trial_simulator_build_log() FROM anon;
REVOKE ALL ON FUNCTION public.skip_trial_simulator_build_log() FROM authenticated;

CREATE TRIGGER skip_trial_simulator_build_log
BEFORE INSERT ON public.build_logs
FOR EACH ROW
EXECUTE FUNCTION public.skip_trial_simulator_build_log();
