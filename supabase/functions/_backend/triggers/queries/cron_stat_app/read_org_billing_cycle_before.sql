SELECT cycle.cycle_start, cycle.cycle_end
FROM public.orgs o
LEFT JOIN public.stripe_info si ON si.customer_id = o.customer_id
CROSS JOIN LATERAL public.billing_cycle_for_anchor(
  si.subscription_anchor_start,
  si.subscription_anchor_end,
  :beforeTs::timestamptz - interval '1 second'
) AS cycle
WHERE o.id = :orgId::uuid
LIMIT 1
