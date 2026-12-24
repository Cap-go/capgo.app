SELECT id, name, native_packages
FROM public.app_versions
WHERE id = :versionId
