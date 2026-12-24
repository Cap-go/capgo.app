SELECT v.id
FROM public.app_versions v
WHERE v.app_id = :appId
  AND v.deleted = false
  AND NOT (v.name IN ('builtin', 'unknown'))
  AND v.storage_provider <> 'revert_to_builtin'
  AND EXISTS (
    SELECT 1
    FROM public.app_versions_meta m
    WHERE m.id = v.id AND m.size > 0
  )
LIMIT 1
