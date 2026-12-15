SELECT EXISTS (
  SELECT 1 FROM public.version_files WHERE app_version_id = :versionId
) AS present
