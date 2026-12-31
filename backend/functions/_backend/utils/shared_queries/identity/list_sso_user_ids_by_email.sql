SELECT DISTINCT au.id
FROM auth_cf.users au
INNER JOIN auth_cf.identities ai
  ON ai.user_id = au.id
WHERE lower(au.email) = lower(:email)
  AND ai.provider LIKE 'sso:%'
