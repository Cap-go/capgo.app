WITH input AS (
  SELECT :versionIds::bigint[] AS version_ids
)
SELECT 1 AS ok
FROM public.channels c
CROSS JOIN input
WHERE c.app_id = :appId
  AND c.id <> :excludeChannelId::bigint
  AND (
    c.version = ANY(input.version_ids)
    OR c.rollout_version = ANY(input.version_ids)
  )
LIMIT 1
