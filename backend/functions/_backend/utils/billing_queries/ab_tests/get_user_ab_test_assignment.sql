SELECT id, created_at, created_via_invite,
       email,
       onboarding->'abtests_bento_sync' AS abtests_bento_sync,
       onboarding->'abtests_enrolled' AS abtests_enrolled,
       onboarding->>'intent' AS intent,
       onboarding->'abtests' AS abtests
FROM public.users
WHERE id = :userId::uuid
LIMIT 1
