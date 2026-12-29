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

-- Trial attempts an org used on an app and platform. Kept apart from build_requests on
-- purpose: deleting an app deletes its build requests, and the trial limits must not
-- come back with a recreated app. No foreign key to apps for the same reason.
CREATE TABLE public.build_trial_attempts (
  owner_org uuid NOT NULL REFERENCES public.orgs (id) ON DELETE CASCADE,
  app_id character varying NOT NULL,
  platform character varying NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_org, app_id, platform),
  CONSTRAINT build_trial_attempts_platform_check CHECK (platform IN ('ios', 'android'))
);

ALTER TABLE public.build_trial_attempts OWNER TO postgres;

COMMENT ON TABLE public.build_trial_attempts IS 'Trial build attempts per org, app and platform. Written by the backend only; survives app deletion.';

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
