SELECT id, name, deleted, created_at
FROM public.app_versions
WHERE app_id = :appId
ORDER BY created_at DESC
LIMIT 1
