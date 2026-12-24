SELECT
  version_name,
  COALESCE(SUM(install), 0)::bigint AS install,
  COALESCE(SUM(fail), 0)::bigint AS fail
FROM public.daily_version
WHERE app_id = :appId
  AND date >= :startDate::date
  AND date <= :endDate::date
  AND version_name = ANY(:versionNames::text[])
GROUP BY version_name
