UPDATE public.app_versions
SET
  storage_provider = 'r2',
  r2_path = :bundlePath,
  checksum = CASE WHEN :setChecksum::boolean THEN :checksum::nullable(text) ELSE checksum END,
  min_update_version = CASE WHEN :setMinUpdateVersion::boolean THEN :minUpdateVersion::nullable(text) ELSE min_update_version END
WHERE id = :versionId::bigint
  AND storage_provider = 'r2-direct'
  AND deleted = false
  AND r2_path IS NULL
RETURNING id, checksum
