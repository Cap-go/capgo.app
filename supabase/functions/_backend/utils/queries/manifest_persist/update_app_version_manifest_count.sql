UPDATE public.app_versions
SET manifest_count = :manifestCount, updated_at = now()
WHERE id = :versionId
