SELECT DISTINCT ON (ou.user_id)
  ou.user_id,
  au.email,
  ai.id AS email_identity_id
FROM public.org_users ou
INNER JOIN auth_cf.users au
  ON au.id = ou.user_id
INNER JOIN auth_cf.identities ai
  ON ai.user_id = au.id
 AND ai.provider = 'email'
WHERE ou.org_id = :orgId
  AND au.email IS NOT NULL
  AND lower(split_part(au.email, '@', 2)) = :domain
ORDER BY ou.user_id, ai.created_at DESC NULLS LAST, ai.id
