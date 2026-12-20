UPDATE public.users
SET onboarding = COALESCE(onboarding, '{}'::jsonb)
  || pg_catalog.jsonb_build_object(
    'abtests_bento_sync',
    :state::jsonb
  )
WHERE id = :userId::uuid
