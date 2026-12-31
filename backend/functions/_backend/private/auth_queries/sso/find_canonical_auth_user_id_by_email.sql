SELECT au.id
FROM auth_cf.users au
LEFT JOIN public.users pu
  ON pu.id = au.id
WHERE lower(au.email) = lower(:email)
  AND au.id <> :excludedUserId
  AND au.email_confirmed_at IS NOT NULL
  -- email_confirmed_at alone is not a mailbox verification check, because signups
  -- are auto-confirmed. The account needs a mailbox verification, or an accepted
  -- membership in an organization that uses the SSO provider of the email domain:
  -- the one that connected it, or one linked to it. Most members never ran
  -- the email verification, which only gates MFA and deletion.
  AND (
    EXISTS (
      SELECT 1
      FROM public.user_security us
      WHERE us.user_id = au.id
        AND us.email_otp_verified_at IS NOT NULL
    )
    OR (
      EXISTS (
        SELECT 1
        FROM public.sso_providers sp
        INNER JOIN public.org_users ou
          ON ou.org_id = sp.org_id
          OR ou.org_id IN (
            SELECT link.org_id
            FROM public.sso_provider_org_links link
            WHERE link.sso_provider_id = sp.id
          )
        WHERE sp.status = 'active'
          AND lower(sp.domain) = lower(split_part(:email, '@', 2))
          AND ou.user_id = au.id
          AND ou.is_invite IS NOT TRUE
      )
      -- An SSO account that already belongs to an organization stays separate.
      AND NOT EXISTS (
        SELECT 1
        FROM public.org_users ou
        WHERE ou.user_id = :excludedUserId
          AND ou.is_invite IS NOT TRUE
      )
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
