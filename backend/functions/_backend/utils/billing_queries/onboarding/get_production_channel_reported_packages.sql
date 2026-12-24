SELECT av.native_packages, av.cli_version
FROM public.channels ch
INNER JOIN public.app_versions av ON av.id = ch.version
WHERE ch.app_id = :appId
  AND ch.name = 'production'
  AND ch.version IS NOT NULL
  AND COALESCE(av.deleted, false) = false
LIMIT 1
