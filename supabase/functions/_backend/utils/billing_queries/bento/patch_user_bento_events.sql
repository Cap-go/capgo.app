UPDATE public.users
SET onboarding = jsonb_set(
  onboarding,
  '{bento_events}',
  CASE
    WHEN jsonb_typeof(onboarding -> 'bento_events') = 'object'
      THEN onboarding -> 'bento_events'
    ELSE '{}'::jsonb
  END || :eventsPatch::jsonb,
  true
)
WHERE id = :userId::uuid
