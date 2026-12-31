SELECT
  o.id AS org_id,
  o.created_at,
  o.has_usage_credits,
  o.created_by,
  (
    SELECT pg_catalog.to_json(s)
    FROM (
      SELECT
        si.created_at AS provisioned_at,
        si.status,
        si.trial_at,
        si.paid_at,
        si.canceled_at,
        si.subscription_id
      FROM public.stripe_info si
      WHERE si.customer_id = o.customer_id
    ) s
  ) AS stripe_info
FROM public.orgs o
WHERE o.id = ANY(:orgIds::uuid[])
