SELECT deleted, deleted_at, storage_provider,
  GREATEST(created_at, updated_at) > now() - interval '1 day' AS upload_in_progress
FROM public.app_versions
WHERE id = :versionId
FOR UPDATE
