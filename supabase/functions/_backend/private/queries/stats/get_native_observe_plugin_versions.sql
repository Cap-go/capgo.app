SELECT
  COALESCE(NULLIF(plugin_version, ''), 'unknown') AS plugin_version,
  count(*)::integer AS devices,
  sum(count(*)) OVER ()::integer AS total_devices
FROM public.devices
WHERE app_id = :appId
  AND is_prod IS TRUE
  AND is_emulator IS NOT TRUE
GROUP BY COALESCE(NULLIF(plugin_version, ''), 'unknown')
ORDER BY devices DESC, plugin_version ASC
LIMIT 12
