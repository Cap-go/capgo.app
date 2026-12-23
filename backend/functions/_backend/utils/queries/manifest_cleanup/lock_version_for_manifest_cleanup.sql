SELECT deleted, deleted_at
FROM public.app_versions
WHERE id = :versionId
FOR UPDATE
