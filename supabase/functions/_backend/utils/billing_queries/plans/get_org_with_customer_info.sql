SELECT o.customer_id, o.has_usage_credits, o.name, o.website, o.onboarding,
  (
    SELECT pg_catalog.json_build_object(
      'status', si.status,
      'subscription_id', si.subscription_id,
      'subscription_anchor_start', si.subscription_anchor_start,
      'subscription_anchor_end', si.subscription_anchor_end,
      'trial_at', si.trial_at,
      'created_at', si.created_at,
      'product_id', si.product_id,
      'price_id', si.price_id
    )
    FROM public.stripe_info AS si
    WHERE si.customer_id = o.customer_id
  ) AS stripe_info
FROM public.orgs AS o
WHERE o.id = :orgId::uuid
LIMIT 2
