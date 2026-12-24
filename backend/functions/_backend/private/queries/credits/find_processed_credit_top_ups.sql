SELECT
  source_ref->>'sessionId' AS session_id,
  source_ref->>'paymentIntentId' AS payment_intent_id
FROM public.usage_credit_transactions
WHERE org_id = :orgId::uuid
  AND transaction_type = 'purchase'
  AND (
    source_ref->>'sessionId' = ANY(:sessionIds::text[])
    OR source_ref->>'paymentIntentId' = ANY(:paymentIntentIds::text[])
  )
