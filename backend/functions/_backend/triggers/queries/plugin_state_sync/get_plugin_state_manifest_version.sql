SELECT av.id, av.app_id, av.deleted, vf.app_version_id IS NOT NULL AS has_version_files
FROM public.app_versions av
LEFT JOIN public.version_files vf ON vf.app_version_id = av.id
WHERE av.id = :versionId::bigint
