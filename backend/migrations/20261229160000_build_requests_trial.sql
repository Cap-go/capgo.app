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
