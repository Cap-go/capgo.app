SELECT DISTINCT ou.user_id, i.provider
FROM public.org_users ou
JOIN auth_cf.identities i ON i.user_id = ou.user_id
WHERE ou.org_id = :orgId
  AND i.provider = ANY(:providers::text[])
