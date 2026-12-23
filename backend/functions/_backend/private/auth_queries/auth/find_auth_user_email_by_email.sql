SELECT email
FROM auth_cf.users
WHERE email IS NOT NULL
  AND lower(email) = lower(:email)
ORDER BY created_at ASC, id ASC
LIMIT 1
