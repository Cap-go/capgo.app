SELECT id, name, deleted, created_at
FROM (
  (
    SELECT id, name, deleted, created_at
    FROM public.app_versions
    WHERE app_id = :appId
      AND deleted = false
    ORDER BY created_at DESC
    LIMIT 1
  )
  UNION ALL
  (
    SELECT id, name, deleted, created_at
    FROM public.app_versions
    WHERE app_id = :appId
      AND deleted = true
    ORDER BY created_at DESC
    LIMIT 1
  )
) AS latest
ORDER BY created_at DESC
LIMIT 1
