UPDATE public.ai_release_usage_daily
SET successes = successes + 1
WHERE day = :day::date AND org_id = :orgId::uuid AND app_id = :appId
