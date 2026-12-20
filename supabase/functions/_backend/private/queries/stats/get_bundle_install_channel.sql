SELECT
  ch.name,
  (SELECT pg_catalog.json_build_object('name', av.name) FROM public.app_versions av WHERE av.id = ch.version) AS version
FROM public.channels ch
WHERE ch.id = :channelId::int8 AND ch.app_id = :appId
