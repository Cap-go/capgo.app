UPDATE public.orgs
SET auto_top_up_enabled = :enabled, auto_top_up_threshold = :threshold, auto_top_up_monthly_limit = :monthlyLimit
WHERE id = :orgId::uuid
