SELECT version, rollout_version
FROM public.channels
WHERE app_id = :appId
