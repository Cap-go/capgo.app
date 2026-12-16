SELECT *
FROM public.top_up_usage_credits(
  p_org_id => :orgId::uuid,
  p_amount => :amount,
  p_source => :source,
  p_notes => :notes,
  p_source_ref => :sourceRef::jsonb
)
LIMIT 2
