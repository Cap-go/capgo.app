SELECT name, left(comment, 500) AS comment, min_update_version
FROM public.app_versions
WHERE app_id = :appId
ORDER BY id DESC
LIMIT 30
