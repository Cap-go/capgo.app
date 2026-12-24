SELECT id
FROM public.app_versions
WHERE app_id = :appId AND name = :version AND deleted = false
