WITH input AS (
  SELECT :customerId::nullable(text) AS customer_id
)
INSERT INTO public.invoice_email_deliveries (org_id, billing_account, customer_id, invoice_id, recipients)
SELECT o.id, :billingAccount, input.customer_id, :invoiceId,
  CASE WHEN NOT COALESCE(p.enabled, true) THEN '{}'::text[]
    WHEN cardinality(p.recipients) > 0 THEN p.recipients
    ELSE array_remove(ARRAY[COALESCE(NULLIF(trim(:customerEmail::nullable(text)), ''), NULLIF(trim(o.management_email), ''))], NULL)
  END
FROM public.orgs o
CROSS JOIN input
LEFT JOIN public.invoice_email_preferences p ON p.org_id = o.id
WHERE o.id = :orgId::uuid AND o.customer_id = input.customer_id
ON CONFLICT (billing_account, invoice_id) DO NOTHING
RETURNING id, recipients
