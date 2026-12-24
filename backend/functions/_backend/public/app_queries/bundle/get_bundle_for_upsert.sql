SELECT id, deleted, session_key, key_id
FROM public.app_versions
WHERE app_id = :appId AND name = :name
