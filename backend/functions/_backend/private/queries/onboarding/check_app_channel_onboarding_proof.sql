SELECT (NOT :preset::boolean OR ch.version IS NOT NULL) AS proof
FROM public.channels ch
WHERE ch.app_id = :appId
ORDER BY 1 DESC
LIMIT 1
