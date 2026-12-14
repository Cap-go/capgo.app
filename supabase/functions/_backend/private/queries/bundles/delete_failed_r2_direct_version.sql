WITH input AS (
  SELECT
    :r2Path::nullable(text) AS r2_path,
    :expectedUpdatedAt::nullable(timestamptz) AS expected_updated_at
)
DELETE FROM public.app_versions av
USING input
WHERE av.id = :versionId::int8
  AND av.storage_provider = 'r2-direct'
  AND av.deleted = false
  AND av.r2_path IS NOT DISTINCT FROM input.r2_path
  AND (input.expected_updated_at IS NULL OR av.updated_at = input.expected_updated_at)
RETURNING av.id
