SELECT date, app_id, version_name, get, install, uninstall
FROM public.daily_version
WHERE app_id = :appId
  AND date >= :fromDate::date
  AND date <= :toDate::date
  AND version_name IS NOT NULL
ORDER BY date ASC
LIMIT 1000
