SELECT id, name, created_at
FROM public.app_versions
WHERE app_id = :appId AND deleted = false
ORDER BY created_at DESC, id DESC
