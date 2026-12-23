SELECT install_source, COUNT(*)::text AS total
FROM public.devices
WHERE app_id = :appId
  AND install_source IS NOT NULL
  AND install_source != ''
GROUP BY install_source
