SELECT * FROM public.apply_usage_overage(
  p_org_id => :orgId::uuid,
  p_metric => :metric::public.credit_metric_type,
  p_overage_amount => :overageAmount::numeric,
  p_billing_cycle_start => :billingCycleStart::timestamptz,
  p_billing_cycle_end => :billingCycleEnd::timestamptz,
  p_details => :details::jsonb,
  p_included_amount => :includedAmount::numeric
)
