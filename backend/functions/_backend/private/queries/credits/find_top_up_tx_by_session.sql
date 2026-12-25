SELECT id, grant_id, balance_after
FROM public.usage_credit_transactions
WHERE org_id = :orgId::uuid
  AND transaction_type = 'purchase'
  AND source_ref->>'sessionId' = :sessionId
LIMIT 1
