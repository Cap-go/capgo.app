UPDATE public.app_versions
SET manifest_count = :manifestCount, manifest_checksum = NULLIF(:manifestChecksum::text, ''), updated_at = now()
WHERE id = :versionId
