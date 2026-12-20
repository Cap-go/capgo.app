SELECT o.credit_grant_id::text, o.outcome, o.credits, g.credits_total AS granted
FROM public.cancel_save_offers AS o
LEFT JOIN public.usage_credit_grants AS g ON g.id = o.credit_grant_id
WHERE o.id = :offerId::uuid
FOR UPDATE OF o
