SELECT EXISTS (
  SELECT 1 FROM public.apps WHERE user_id = :userId AND app_id = :appId
) AS owned
