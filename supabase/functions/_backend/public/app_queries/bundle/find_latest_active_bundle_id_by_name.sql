SELECT id
FROM public.app_versions
WHERE app_id = :appId AND name = :name AND deleted = false
ORDER BY id DESC
LIMIT 1
