SELECT total_credits, available_credits, next_expiration
FROM public.usage_credit_balances
WHERE org_id = :orgId::uuid
LIMIT 2
