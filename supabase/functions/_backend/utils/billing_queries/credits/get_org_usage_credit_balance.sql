SELECT available_credits FROM public.usage_credit_balances WHERE org_id = :orgId::uuid LIMIT 2
