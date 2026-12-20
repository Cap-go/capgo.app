SELECT s.action::text AS action, count(*) AS count
FROM public.stats s
WHERE s.app_id = :appId
  AND s.version_name = :versionName
  AND s.created_at >= :startAt::timestamptz
  AND s.created_at < :endAt::timestamptz
  AND s.action::text LIKE '%fail%'
  AND EXISTS (
    SELECT 1 FROM public.devices d
    WHERE d.app_id = s.app_id
      AND d.device_id = s.device_id
      AND d.default_channel = :channelName::text
  )
GROUP BY s.action
ORDER BY count DESC
LIMIT :limit::int
