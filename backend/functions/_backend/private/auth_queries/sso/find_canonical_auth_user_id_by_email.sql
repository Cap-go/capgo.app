SELECT au.id
FROM auth_cf.users au
LEFT JOIN public.users pu
  ON pu.id = au.id
LEFT JOIN public.user_security us
  ON us.user_id = au.id
WHERE lower(au.email) = lower(:email)
  AND au.id <> :excludedUserId
  AND au.email_confirmed_at IS NOT NULL
  -- email_confirmed_at alone is not a mailbox verification check (signups are
  -- auto-confirmed): an SSO account that already belongs to an organization is
  -- never folded into an account without one.
  AND (
    us.email_otp_verified_at IS NOT NULL
    OR NOT EXISTS (
      SELECT 1
      FROM public.org_users ou
      WHERE ou.user_id = :excludedUserId
        AND ou.is_invite IS NOT TRUE
    )
  )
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
