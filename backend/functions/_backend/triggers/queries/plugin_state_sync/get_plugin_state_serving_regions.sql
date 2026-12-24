SELECT serving_regions, serving_region_mode
FROM public.apps
WHERE app_id = :appId
