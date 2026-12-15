SELECT
  a.app_id,
  a.owner_org,
  COALESCE(SUM(dv.install), 0) AS all_updates,
  COALESCE(SUM(dv.fail), 0) AS failed_updates,
  COALESCE(SUM(dv.get), 0) AS update_checks
FROM public.apps a
LEFT JOIN public.daily_version dv
  ON dv.app_id = a.app_id AND dv.date >= :startDate::date AND dv.date < :endDate::date
WHERE a.app_id = ANY(:appIds::text[]) AND a.owner_org IS NOT NULL
GROUP BY a.app_id, a.owner_org
