UPDATE public.org_stats_refresh_state
SET stats_refresh_requested_at = timezone('UTC', clock_timestamp())
WHERE org_id = :orgId::uuid
