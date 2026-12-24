SELECT r.activation, r.attempt_id,
  CASE WHEN s.paid_at IS NULL AND s.subscription_id IS NULL
    AND s.status IS DISTINCT FROM 'succeeded' AND s.status IS DISTINCT FROM 'deleted'
    THEN s.product_id END AS active_product
FROM public.trial_schedule_recovery r
LEFT JOIN public.stripe_info s ON s.customer_id = r.customer_id
WHERE r.customer_id = :customerId
