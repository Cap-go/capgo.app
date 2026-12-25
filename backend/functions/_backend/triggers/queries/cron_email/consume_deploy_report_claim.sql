UPDATE public.deploy_history dh
SET install_stats_email_sent_at = clock_timestamp()
FROM public.apps a, public.channels c, public.app_versions v
WHERE dh.id = :deployId AND dh.app_id = :appId
  AND dh.install_stats_email_sent_at = :reportClaimedAt::timestamptz
  AND dh.deployed_at <= now() - interval '24 hours'
  AND dh.deployed_at > now() - interval '48 hours'
  AND a.app_id = dh.app_id AND a.owner_org = dh.owner_org
  AND c.id = dh.channel_id AND c.app_id = dh.app_id AND c.owner_org = dh.owner_org
  AND c.public AND (c.ios OR c.android) AND c.paused_at IS NULL
  AND c.version = dh.version_id
  AND v.id = dh.version_id AND v.app_id = dh.app_id AND v.owner_org = dh.owner_org
  AND NOT v.deleted AND v.deleted_at IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM public.deploy_history newer
    JOIN public.channels nc ON nc.id = newer.channel_id
    WHERE newer.app_id = dh.app_id
      AND (newer.deployed_at, newer.id) > (dh.deployed_at, dh.id)
      AND nc.public AND (nc.ios OR nc.android)
      AND CASE WHEN nc.ios AND NOT nc.android THEN 'ios' WHEN nc.android AND NOT nc.ios THEN 'android' ELSE 'all' END
        = CASE WHEN c.ios AND NOT c.android THEN 'ios' WHEN c.android AND NOT c.ios THEN 'android' ELSE 'all' END
  )
  AND dh.version_id = :versionId AND v.name = :versionName AND dh.owner_org = :ownerOrg::uuid
  AND dh.deployed_at = :deployedAt::timestamptz
RETURNING
  dh.id, dh.app_id, dh.owner_org, dh.version_id, dh.channel_id,
  dh.deployed_at, v.name AS version_name, c.name AS channel_name,
  a.name AS app_name,
  CASE WHEN c.ios AND NOT c.android THEN 'ios' WHEN c.android AND NOT c.ios THEN 'android' ELSE 'all' END AS platform
