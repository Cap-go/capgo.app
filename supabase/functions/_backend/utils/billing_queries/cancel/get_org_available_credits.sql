SELECT COALESCE((SELECT available_credits FROM public.usage_credit_balances WHERE org_id = :orgId::uuid), 0) AS available_credits
