SELECT au.id
FROM auth_cf.users au
LEFT JOIN public.users pu
  ON pu.id = au.id
WHERE lower(au.email) = lower(:email)
  AND au.id <> :excludedUserId
  AND au.email_confirmed_at IS NOT NULL
ORDER BY
  CASE WHEN pu.id IS NOT NULL THEN 0 ELSE 1 END,
  CASE WHEN EXISTS (
    SELECT 1
    FROM auth_cf.identities ai
    WHERE ai.user_id = au.id
      AND ai.provider = ANY(:trustedProviders::text[])
  ) THEN 0 ELSE 1 END,
  au.created_at ASC,
  au.id ASC
LIMIT 1
