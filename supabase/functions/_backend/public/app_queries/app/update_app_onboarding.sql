UPDATE public.apps
SET onboarding = :onboarding::jsonb,
    updated_at = now()
WHERE app_id = :appId
RETURNING *
