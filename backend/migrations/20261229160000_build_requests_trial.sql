-- Trial builds: a first native build without signing credentials, free of charge.
-- is_trial is only ever set by the backend (POST /build/request), never from request data.
ALTER TABLE public.build_requests
  ADD COLUMN is_trial boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.build_requests.is_trial IS 'Trial build: requested without signing credentials, not billed. Set by the backend only.';

-- At most one trial build that is in progress or has succeeded, per app and platform.
-- Only an attempt that failed, expired or was cancelled frees the slot, so two requests
-- cannot both pass the attempt count, and none passes once a trial has succeeded.
CREATE UNIQUE INDEX build_requests_one_live_trial
  ON public.build_requests (app_id, platform)
  WHERE is_trial
    AND status NOT IN ('failed', 'expired', 'cancelled', 'canceled');

-- Trial attempts a user made on an app and platform of an org. Kept apart from
-- build_requests and without any foreign key on purpose: deleting an app deletes its build
-- requests, and neither a recreated app nor a new org may bring the trial limits back.
-- succeeded records that a trial of that app and platform succeeded, for the same reason.
CREATE TABLE public.build_trial_attempts (
  owner_org uuid NOT NULL,
  app_id character varying NOT NULL,
  platform character varying NOT NULL,
  user_id uuid NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  succeeded boolean NOT NULL DEFAULT false,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_org, app_id, platform, user_id),
  CONSTRAINT build_trial_attempts_platform_check CHECK (platform IN ('ios', 'android'))
);

CREATE INDEX build_trial_attempts_user_idx ON public.build_trial_attempts (user_id);
-- Attempts and success of an app id are read across orgs.
CREATE INDEX build_trial_attempts_app_idx ON public.build_trial_attempts (app_id, platform);

ALTER TABLE public.build_trial_attempts OWNER TO postgres;

COMMENT ON TABLE public.build_trial_attempts IS 'Trial build attempts per org, app, platform and user. Written by the backend only; survives app and org deletion.';

ALTER TABLE public.build_trial_attempts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.build_trial_attempts FROM PUBLIC;
REVOKE ALL ON TABLE public.build_trial_attempts FROM anon;
REVOKE ALL ON TABLE public.build_trial_attempts FROM authenticated;
GRANT ALL ON TABLE public.build_trial_attempts TO service_role;

CREATE POLICY "Deny all direct access"
ON public.build_trial_attempts
AS RESTRICTIVE
FOR ALL
TO PUBLIC
USING (false)
WITH CHECK (false);

-- A trial that succeeds marks the attempts of its app and platform, whichever code path
-- writes the status, so the success is still known after the app and its requests are gone.
CREATE FUNCTION public.record_trial_build_success() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  UPDATE public.build_trial_attempts
  SET succeeded = true, updated_at = now()
  WHERE app_id = NEW.app_id AND platform = NEW.platform
    AND NOT succeeded;
  RETURN NULL;
END;
$$;

ALTER FUNCTION public.record_trial_build_success() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.record_trial_build_success() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.record_trial_build_success() FROM anon;
REVOKE ALL ON FUNCTION public.record_trial_build_success() FROM authenticated;

CREATE TRIGGER record_trial_build_success
AFTER UPDATE OF status ON public.build_requests
FOR EACH ROW
WHEN (NEW.is_trial AND NEW.status IN ('succeeded', 'released', 'completed'))
EXECUTE FUNCTION public.record_trial_build_success();
