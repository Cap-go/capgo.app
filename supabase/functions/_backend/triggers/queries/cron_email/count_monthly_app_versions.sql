SELECT count(*)::int AS count
FROM public.app_versions
WHERE app_id = :appId AND created_at >= :startIso AND created_at < :endExclusiveIso
