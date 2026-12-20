SELECT t.id, public.lock_channel_bundle_lifecycle(t.id, NULL)
FROM (
  SELECT id FROM public.app_versions
  WHERE app_id = :appId AND deleted = false AND id > :afterId
  ORDER BY id
  LIMIT :batchLimit
) AS t
ORDER BY t.id
