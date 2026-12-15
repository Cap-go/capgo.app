SELECT org_id, user_id
FROM public.org_users
WHERE user_id = :userId::uuid
  AND org_id = :orgId::uuid
  AND app_id IS NULL
  AND channel_id IS NULL
LIMIT 1
