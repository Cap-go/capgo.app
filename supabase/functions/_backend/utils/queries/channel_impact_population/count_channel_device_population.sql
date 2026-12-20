SELECT count(*)::int AS total
FROM public.devices d
WHERE d.app_id = :appId
  AND d.updated_at > :windowStart::timestamptz
  AND (
    (
      (d.default_channel = :channelName OR ((d.default_channel IS NULL OR d.default_channel = '') AND d.platform::text = ANY(:defaultPlatforms::text[])))
      AND NOT (lower(d.device_id) = ANY(:elsewhere::text[]))
    )
    OR lower(d.device_id) = ANY(:into::text[])
  )
