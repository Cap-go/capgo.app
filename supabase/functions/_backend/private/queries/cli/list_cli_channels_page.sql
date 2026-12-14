WITH input AS (
  SELECT
    :name::nullable(text) AS name,
    :linkedVersionId::nullable(int8) AS linked_version_id
)
SELECT
  ch.*,
  (SELECT pg_catalog.to_json(v) FROM (SELECT av.id, av.name, av.deleted FROM public.app_versions av WHERE av.id = ch.version) v) AS version_info,
  (SELECT pg_catalog.to_json(v) FROM (SELECT av.id, av.name, av.deleted FROM public.app_versions av WHERE av.id = ch.rollout_version) v) AS rollout_version_info
FROM public.channels ch
CROSS JOIN input
WHERE ch.app_id = :appId
  AND (input.name IS NULL OR ch.name = input.name)
  AND (input.linked_version_id IS NULL OR ch.version = input.linked_version_id OR ch.rollout_version = input.linked_version_id)
ORDER BY ch.name, ch.id
LIMIT :limit::int
OFFSET :offset::int
