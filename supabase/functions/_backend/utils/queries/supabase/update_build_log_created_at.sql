UPDATE public.build_logs
SET created_at = :completedAt::timestamptz
WHERE org_id = :orgId AND build_id = :buildId
