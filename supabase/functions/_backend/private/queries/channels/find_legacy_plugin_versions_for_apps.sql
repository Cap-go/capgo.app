SELECT target.app_id, hit.plugin_version
FROM unnest(:appIds::varchar[]) AS target(app_id)
CROSS JOIN unnest(ARRAY[5, 6, 7]::int[]) AS majors(major)
CROSS JOIN generate_series(0, 33) AS minors(minor)
CROSS JOIN LATERAL (
  SELECT d.plugin_version
  FROM public.devices d
  WHERE d.app_id = target.app_id
    AND d.is_prod IS TRUE
    AND d.is_emulator IS NOT TRUE
    AND d.plugin_version >= (majors.major::text || '.' || minors.minor::text)
    AND d.plugin_version < (majors.major::text || '.' || minors.minor::text || '/')
  ORDER BY d.plugin_version
  LIMIT 1
) hit
