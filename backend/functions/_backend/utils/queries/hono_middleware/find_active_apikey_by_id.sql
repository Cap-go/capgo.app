WITH input AS (
  SELECT :expectedUserId::nullable(uuid) AS expected_user_id
)
SELECT a.id, a.created_at, a.user_id, a.key, a.key_hash, a.updated_at, a.name, a.expires_at, a.rbac_id
FROM public.apikeys a
CROSS JOIN input
WHERE a.id = :id
  AND (a.expires_at IS NULL OR a.expires_at > now())
  AND (input.expected_user_id IS NULL OR a.user_id = input.expected_user_id)
LIMIT 1
