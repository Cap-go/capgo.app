SELECT EXISTS (
  SELECT 1
  FROM public.apps
  WHERE app_id = :appId
) AS exists
