UPDATE auth_cf.users
SET is_sso_user = :isSsoOnly
WHERE email IS NOT NULL
  AND lower(split_part(email, '@', 2)) = lower(:domain)
