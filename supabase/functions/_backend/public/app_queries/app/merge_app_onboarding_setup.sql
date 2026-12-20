SELECT public.merge_app_onboarding_setup(
  :currentOnboarding::nullable(jsonb),
  :patch::jsonb
) AS onboarding
