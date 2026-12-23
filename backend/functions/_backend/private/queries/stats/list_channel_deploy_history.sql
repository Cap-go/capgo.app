SELECT
  dh.version_id,
  dh.deployed_at,
  (SELECT pg_catalog.json_build_object('name', av.name) FROM public.app_versions av WHERE av.id = dh.version_id) AS app_versions
FROM public.deploy_history dh
WHERE dh.channel_id = :channelId::int8 AND dh.app_id = :appId
ORDER BY dh.deployed_at ASC
LIMIT 1000
