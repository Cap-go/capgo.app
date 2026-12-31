SELECT totals.install, totals.fail
FROM ROWS FROM (
  pg_catalog.unnest(:channelIds::bigint[]),
  pg_catalog.unnest(:periodStarts::timestamp[]),
  pg_catalog.unnest(:versionNames::text[]),
  pg_catalog.unnest(:channelNames::text[])
) WITH ORDINALITY AS w(channel_id, period_start, version_name, channel_name, ord)
CROSS JOIN LATERAL (
  SELECT COALESCE(SUM(u.install), 0)::bigint AS install,
         COALESCE(SUM(u.fail), 0)::bigint AS fail
  FROM public.read_version_usage(
    :appId::varchar, w.period_start, :periodEnd::timestamp,
    CASE WHEN w.channel_id = 0 THEN w.channel_name END, w.channel_id
  ) AS u
  WHERE u.version_name COLLATE "C" = w.version_name
) AS totals
ORDER BY w.ord
