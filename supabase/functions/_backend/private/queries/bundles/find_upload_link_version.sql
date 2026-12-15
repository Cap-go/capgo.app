SELECT id, name
FROM public.app_versions
WHERE name = :name
  AND app_id = :appId
  AND storage_provider = 'r2-direct'
  AND user_id = :userId::uuid
LIMIT 2
