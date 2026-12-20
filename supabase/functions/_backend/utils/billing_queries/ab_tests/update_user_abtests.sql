UPDATE public.users
SET onboarding = COALESCE(onboarding, '{}'::jsonb)
  || pg_catalog.jsonb_build_object(
    'abtests',
    :abtests::jsonb,
    'abtests_enrolled',
    :abtestsEnrolled::jsonb,
    'abtests_bento_sync',
    :abtestsBentoSync::jsonb
  )
WHERE id = :userId::uuid
RETURNING onboarding->'abtests' AS abtests
