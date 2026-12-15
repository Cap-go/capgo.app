SELECT name, bundle_incompatible_alert
FROM public.apps
WHERE app_id = :appId
LIMIT 2
