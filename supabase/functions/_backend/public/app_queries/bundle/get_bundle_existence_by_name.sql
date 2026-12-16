SELECT id, deleted
FROM public.app_versions
WHERE app_id = :appId AND name = :version
