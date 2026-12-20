SELECT
  ch.id,
  ch.name,
  ch.public,
  ch.rollout_enabled,
  ch.rollout_percentage_bps,
  ch.rollout_paused_at,
  ch.rollout_pause_reason,
  (SELECT pg_catalog.json_build_object('id', av.id, 'name', av.name, 'created_at', av.created_at) FROM public.app_versions av WHERE av.id = ch.version) AS version,
  (SELECT pg_catalog.json_build_object('id', av.id, 'name', av.name, 'created_at', av.created_at) FROM public.app_versions av WHERE av.id = ch.rollout_version) AS rollout_version_info,
  COALESCE((
    SELECT pg_catalog.json_agg(pg_catalog.json_build_object(
      'deployed_at', d.deployed_at,
      'app_versions', (SELECT pg_catalog.json_build_object('id', av.id, 'name', av.name) FROM public.app_versions av WHERE av.id = d.version_id)
    ) ORDER BY d.deployed_at DESC)
    FROM (
      SELECT dh.deployed_at, dh.version_id FROM public.deploy_history dh
      WHERE dh.channel_id = ch.id
      ORDER BY dh.deployed_at DESC
      LIMIT :deployHistoryLimit::int
    ) d
  ), '[]'::json) AS deploy_history
FROM public.channels ch
WHERE ch.app_id = :appId
ORDER BY ch.name ASC, ch.id ASC
LIMIT 1000
