WITH input AS (
  SELECT :expectedUserId::nullable(uuid) AS expected_user_id
)
SELECT a.*
FROM public.apikeys a
CROSS JOIN input
WHERE a.id = :id
  AND (input.expected_user_id IS NULL OR a.user_id = input.expected_user_id)
