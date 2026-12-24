SELECT
  COALESCE(current_plan.name, solo_plan.name) AS plan_name,
  COALESCE(current_plan.native_build_queue_priority, solo_plan.native_build_queue_priority) AS native_build_queue_priority
FROM public.orgs o
LEFT JOIN public.stripe_info si ON o.customer_id = si.customer_id
LEFT JOIN public.plans current_plan ON si.product_id IN (current_plan.stripe_id, current_plan.stripe_id_us)
LEFT JOIN public.plans solo_plan ON solo_plan.name = 'Solo'
WHERE o.id = :orgId
LIMIT 1
