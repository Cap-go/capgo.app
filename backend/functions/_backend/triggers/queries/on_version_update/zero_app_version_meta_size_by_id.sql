UPDATE public.app_versions_meta
SET size = 0
WHERE id = :versionId
