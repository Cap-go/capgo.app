DELETE FROM public.app_metrics_cache
WHERE org_id = :ownerOrg::uuid
