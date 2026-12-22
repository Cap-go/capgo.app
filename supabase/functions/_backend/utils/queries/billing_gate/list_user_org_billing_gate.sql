WITH member_orgs AS (
  SELECT ou.org_id, NULL::timestamptz AS membership_expires_at
  FROM public.org_users AS ou
  WHERE ou.user_id = :userId::uuid
    AND NOT ou.is_invite
  UNION ALL
  SELECT rb.org_id, rb.expires_at AS membership_expires_at
  FROM public.role_bindings AS rb
  WHERE rb.principal_type = public.rbac_principal_user()
    AND rb.principal_id = :userId::uuid
    AND rb.org_id IS NOT NULL
)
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
  si.subscription_id,
  m.membership_expires_at
FROM member_orgs AS m
INNER JOIN public.orgs AS o ON o.id = m.org_id
LEFT JOIN public.stripe_info AS si ON si.customer_id = o.customer_id
LIMIT 500
