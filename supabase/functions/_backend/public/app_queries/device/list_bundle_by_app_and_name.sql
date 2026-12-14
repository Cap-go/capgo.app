SELECT id, name
FROM public.app_versions
WHERE app_id = :appId AND name = :name
LIMIT 2
