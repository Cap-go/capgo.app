SELECT name
FROM public.app_versions
WHERE id = :versionId::bigint
  AND app_id = :appId
  AND deleted = false
FOR UPDATE
