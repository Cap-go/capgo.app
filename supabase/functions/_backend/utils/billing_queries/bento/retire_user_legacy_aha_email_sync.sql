UPDATE public.users
SET onboarding = CASE
  WHEN jsonb_typeof(onboarding -> 'abtests' -> 'new_emails') = 'object'
    AND COALESCE(onboarding -> 'abtests' -> 'new_emails' ->> 'branch', 'A') <> 'A'
  THEN COALESCE(onboarding, '{}'::jsonb) || '{"abtests_bento_sync":{"retired":true}}'::jsonb
  ELSE COALESCE(onboarding, '{}'::jsonb) - 'abtests_bento_sync'
END
WHERE id = :userId::uuid
  AND lower(btrim(COALESCE(email, ''))) = :expectedEmail::text
  AND COALESCE(
    jsonb_typeof(onboarding -> 'intent') = 'string'
    AND (onboarding ->> 'intent') IN ('ota', 'builder', 'both', 'exploring', 'publish'),
    false
  ) = :expectedEligible::boolean
  AND (COALESCE(onboarding, '{}'::jsonb) ? 'abtests_bento_sync') = :hasExpectedBentoSync::boolean
  AND (
    NOT :hasExpectedBentoSync::boolean
    OR (onboarding -> 'abtests_bento_sync') = COALESCE(:expectedBentoSync::nullable(jsonb), 'null'::jsonb)
  )
RETURNING id::text AS id
