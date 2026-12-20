INSERT INTO public.org_stats_refresh_state (org_id)
VALUES (:orgId::uuid)
ON CONFLICT (org_id) DO NOTHING
