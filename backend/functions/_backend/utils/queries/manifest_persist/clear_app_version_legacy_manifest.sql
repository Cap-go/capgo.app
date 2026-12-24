UPDATE public.app_versions
SET manifest = NULL
WHERE id = :versionId
