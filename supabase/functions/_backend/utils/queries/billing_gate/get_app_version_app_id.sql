SELECT av.app_id
FROM public.app_versions AS av
WHERE av.id = :versionId::bigint
