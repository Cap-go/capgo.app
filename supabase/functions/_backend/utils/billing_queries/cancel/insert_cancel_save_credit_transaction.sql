WITH input AS (
  SELECT :orgId::uuid AS org_id
)
INSERT INTO public.usage_credit_transactions (org_id, grant_id, transaction_type, amount, balance_after, description, source_ref)
SELECT input.org_id, :grantId::uuid, 'manual_grant', :amount,
  COALESCE((SELECT available_credits FROM public.usage_credit_balances WHERE org_id = input.org_id), 0),
  :description, :sourceRef::jsonb
FROM input
