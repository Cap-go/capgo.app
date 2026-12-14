SELECT
  COALESCE(NULLIF(app_versions.name, ''), 'unknown') AS version_name,
  COALESCE(NULLIF(channels.name, ''), 'unknown') AS channel_name,
  deploy_history.deployed_at::text AS deployed_at
FROM public.deploy_history
INNER JOIN public.app_versions ON app_versions.id = deploy_history.version_id
INNER JOIN public.channels ON channels.id = deploy_history.channel_id
WHERE deploy_history.app_id = :appId
  AND deploy_history.deployed_at >= :startAt::timestamptz
  AND deploy_history.deployed_at < :endExclusive::timestamptz
  AND NOT (deploy_history.channel_id = ANY(:deniedChannelIds::bigint[]))
ORDER BY deploy_history.deployed_at DESC
LIMIT 20
