UPDATE public.apps
SET need_onboarding = false
WHERE app_id = :appId
  AND need_onboarding = true
RETURNING *
