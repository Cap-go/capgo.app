SELECT
  extract(epoch FROM date_bin(make_interval(mins => :bucketMinutes::int), vu.timestamp, TIMESTAMP '1970-01-01'))::bigint AS bucket,
  count(*) FILTER (WHERE vu.action = 'get') AS get,
  count(*) FILTER (WHERE vu.action = 'install') AS install,
  count(*) FILTER (WHERE vu.action = 'fail') AS fail
FROM public.version_usage vu
WHERE vu.app_id = :appId
  AND vu.version_name = :versionName
  AND vu.timestamp >= (:startAt::timestamptz AT TIME ZONE 'UTC')
  AND vu.timestamp < (:endAt::timestamptz AT TIME ZONE 'UTC')
  AND (
    vu.channel_id = :channelId::nullable(int8)
    OR (vu.channel_id IS NULL AND vu.channel_name = :channelName::nullable(text))
    OR (vu.action = 'get' AND vu.channel_id IS NULL AND vu.channel_name IS NULL)
  )
GROUP BY bucket
ORDER BY bucket
