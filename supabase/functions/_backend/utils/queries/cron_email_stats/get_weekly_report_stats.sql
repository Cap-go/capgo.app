SELECT
  COALESCE(SUM(install), 0) AS all_updates,
  COALESCE(SUM(fail), 0) AS failed_updates,
  COALESCE(SUM(get), 0) AS update_checks
FROM public.daily_version
WHERE app_id = :appId AND date >= :startDate::date AND date < :endDate::date
