UPDATE auth_cf.users u
SET is_sso_user = :isSsoOnly
WHERE u.email IS NOT NULL
  AND lower(split_part(u.email, '@', 2)) = lower(:domain)
  -- Only one account per email can sign in with a password. Accounts sharing an
  -- email keep one: the one without an SSO identity, then the oldest.
  AND (
    :isSsoOnly
    OR u.id IN (
      SELECT DISTINCT ON (lower(au.email)) au.id
      FROM auth_cf.users au
      WHERE lower(split_part(au.email, '@', 2)) = lower(:domain)
      ORDER BY
        lower(au.email),
        au.is_sso_user,
        EXISTS (
          SELECT 1
          FROM auth_cf.identities ai
          WHERE ai.user_id = au.id
            AND ai.provider LIKE 'sso:%'
        ),
        au.created_at,
        au.id
    )
  )
