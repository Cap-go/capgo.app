SELECT d.id, d.org_id, d.customer_id, d.billing_account, d.invoice_id,
  d.recipients, d.accepted_recipients, d.completed_at,
  COALESCE(p.enabled, true) AS enabled
FROM public.invoice_email_deliveries d
LEFT JOIN public.invoice_email_preferences p ON p.org_id = d.org_id
WHERE d.id = :deliveryId
FOR UPDATE OF d
