SELECT id
FROM public.app_versions
WHERE app_id = :appId
  AND name = ANY(:versionNames::text[])
  AND storage_provider <> 'revert_to_builtin'
LIMIT 1
