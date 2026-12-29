-- Trial builds: a first native build without signing credentials, free of charge.
-- is_trial is only ever set by the backend (POST /build/request), never from request data.
ALTER TABLE public.build_requests
  ADD COLUMN is_trial boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.build_requests.is_trial IS 'Trial build: requested without signing credentials, not billed. Set by the backend only.';

-- At most one trial build in progress per app and platform. This makes the attempt
-- count checked when a trial is inserted exact: two requests cannot both pass it.
CREATE UNIQUE INDEX build_requests_one_active_trial
  ON public.build_requests (app_id, platform)
  WHERE is_trial
    AND status NOT IN ('succeeded', 'failed', 'expired', 'released', 'cancelled');
