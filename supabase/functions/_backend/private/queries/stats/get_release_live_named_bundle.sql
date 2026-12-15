SELECT id, name, created_at
FROM public.app_versions
WHERE app_id = :appId
  AND name = :versionName
  AND deleted = false
  AND name NOT IN ('builtin', 'unknown')
LIMIT 1
