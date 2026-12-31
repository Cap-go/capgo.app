SELECT (manifest IS NOT NULL) AS has_manifest
FROM public.app_versions
WHERE id = :versionId
