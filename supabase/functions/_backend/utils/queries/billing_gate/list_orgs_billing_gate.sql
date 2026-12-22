SELECT
  o.id AS org_id,
  o.created_at AS org_created_at,
  o.created_by,
  o.has_usage_credits,
  si.status AS stripe_status,
  si.is_good_plan,
  si.trial_at,
  si.paid_at,
  si.created_at AS provisioned_at,
  si.canceled_at,
  si.subscription_id
FROM public.orgs AS o
LEFT JOIN public.stripe_info AS si ON si.customer_id = o.customer_id
WHERE o.id = ANY(:orgIds::uuid[])
ORDER BY o.id ASC
