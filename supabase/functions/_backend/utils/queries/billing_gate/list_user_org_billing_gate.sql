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
  UNION ALL
  SELECT grb.org_id, grb.expires_at AS membership_expires_at
  FROM public.group_members AS gm
  INNER JOIN public.groups AS g ON g.id = gm.group_id
  INNER JOIN public.role_bindings AS grb
    ON grb.principal_type = public.rbac_principal_group()
    AND grb.principal_id = gm.group_id
    AND grb.org_id = g.org_id
  WHERE gm.user_id = :userId::uuid
    AND grb.org_id IS NOT NULL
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
  CASE
    WHEN bool_or(m.membership_expires_at IS NULL) THEN NULL
    ELSE MAX(m.membership_expires_at)
  END AS membership_expires_at
FROM member_orgs AS m
INNER JOIN public.orgs AS o ON o.id = m.org_id
LEFT JOIN public.stripe_info AS si ON si.customer_id = o.customer_id
GROUP BY
  o.id,
  o.created_at,
  o.created_by,
  o.has_usage_credits,
  si.status,
  si.is_good_plan,
  si.trial_at,
  si.paid_at,
  si.created_at,
  si.canceled_at,
  si.subscription_id
ORDER BY o.id ASC
