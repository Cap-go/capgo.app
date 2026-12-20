WITH input AS (
  SELECT :versionNames::nullable(text[]) AS version_names
)
SELECT dv.version_name, dv.install, dv.fail
FROM public.daily_version dv
CROSS JOIN input
WHERE dv.app_id = :appId
  AND dv.date >= :startDate::date
  AND dv.date <= :endDate::date
  AND (input.version_names IS NULL OR dv.version_name = ANY(input.version_names))
LIMIT 1000
