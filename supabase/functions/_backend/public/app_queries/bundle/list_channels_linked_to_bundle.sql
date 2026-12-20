WITH input AS (
  SELECT :versionId::bigint AS version_id
)
SELECT c.name
FROM public.channels c
CROSS JOIN input
WHERE c.app_id = :appId AND (c.version = input.version_id OR c.rollout_version = input.version_id)
ORDER BY c.name
