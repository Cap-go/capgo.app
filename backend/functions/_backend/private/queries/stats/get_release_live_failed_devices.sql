SELECT
  count(*) FILTER (WHERE d.last_set >= d.first_fail) AS recovered,
  count(*) FILTER (WHERE d.last_set IS NULL OR d.last_set < d.first_fail) AS stuck
FROM (
  SELECT
    s.device_id,
    min(date_trunc('second', s.created_at)) FILTER (WHERE s.action <> 'set') AS first_fail,
    max(date_trunc('second', s.created_at)) FILTER (WHERE s.action = 'set') AS last_set
  FROM public.stats s
  WHERE s.app_id = :appId
    AND s.version_name = :versionName
    AND s.created_at >= :startAt::timestamptz
    AND s.created_at < :endAt::timestamptz
    AND (
      s.action = 'set'
      OR (
        (s.action::text LIKE '%\_fail' OR s.action::text = ANY(:extraFailureActions::text[]))
        AND EXISTS (
          SELECT 1 FROM public.devices dv
          WHERE dv.app_id = s.app_id
            AND dv.device_id = s.device_id
            AND dv.default_channel = :channelName::text
        )
      )
    )
  GROUP BY s.device_id
) d
WHERE d.first_fail IS NOT NULL
