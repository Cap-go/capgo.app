SELECT av.native_packages, av.cli_version
FROM public.app_versions av
WHERE av.app_id = :appId
  AND COALESCE(av.deleted, false) = false
ORDER BY av.id DESC
LIMIT 1
