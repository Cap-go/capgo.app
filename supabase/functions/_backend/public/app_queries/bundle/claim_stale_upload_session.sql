UPDATE public.app_versions
SET r2_path = NULL
WHERE id = :versionId::bigint
  AND storage_provider = 'r2-direct'
  AND deleted = false
  AND r2_path IS NULL
  AND updated_at = :updatedAt::timestamptz
RETURNING id
