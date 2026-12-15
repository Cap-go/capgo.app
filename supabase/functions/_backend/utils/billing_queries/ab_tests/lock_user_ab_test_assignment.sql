SELECT id, created_at, created_via_invite,
       onboarding->'abtests_bento_sync' AS abtests_bento_sync,
       onboarding->'abtests_enrolled' AS abtests_enrolled,
       email,
       onboarding->>'intent' AS intent,
       onboarding->'abtests' AS abtests
FROM public.users
WHERE id = :userId::uuid
FOR UPDATE
