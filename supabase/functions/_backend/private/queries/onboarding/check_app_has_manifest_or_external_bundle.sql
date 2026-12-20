SELECT v.id
FROM public.app_versions v
WHERE v.app_id = :appId
  AND v.deleted = false
  AND NOT (v.name IN ('builtin', 'unknown'))
  AND v.storage_provider <> 'revert_to_builtin'
  AND (v.manifest_count > 0 OR v.external_url <> '')
LIMIT 1
