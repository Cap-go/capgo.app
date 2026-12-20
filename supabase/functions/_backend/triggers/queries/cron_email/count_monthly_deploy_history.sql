SELECT count(*)::int AS count
FROM public.deploy_history
WHERE app_id = :appId AND deployed_at >= :startIso AND deployed_at < :endExclusiveIso
