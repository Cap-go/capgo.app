SELECT
  disable_auto_update,
  public AND (ios OR android OR electron) AS default_download,
  bundle_alert_enabled
FROM public.channels
WHERE app_id = :appId
  AND name = :channelName::nullable(text)
LIMIT 2
