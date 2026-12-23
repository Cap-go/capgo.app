SELECT
  id,
  lower(btrim(email)) AS normalized_email,
  onboarding
FROM public.users
WHERE email IS NOT NULL
  AND lower(btrim(email)) = ANY(:emails::text[])
