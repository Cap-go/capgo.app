WITH input AS (
  SELECT :onboarding::jsonb AS onboarding
)
UPDATE public.apps
SET onboarding = input.onboarding,
    updated_at = now()
FROM input
WHERE public.apps.app_id = :appId
  AND public.apps.onboarding IS DISTINCT FROM input.onboarding
