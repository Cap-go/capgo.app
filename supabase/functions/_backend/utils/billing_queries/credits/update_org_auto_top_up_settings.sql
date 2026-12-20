UPDATE public.orgs
SET auto_top_up_enabled = :enabled, auto_top_up_threshold = :threshold
WHERE id = :orgId::uuid
