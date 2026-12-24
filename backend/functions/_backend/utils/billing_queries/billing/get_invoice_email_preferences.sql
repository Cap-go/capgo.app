SELECT COALESCE(p.enabled, true) AS enabled, COALESCE(p.recipients, '{}') AS recipients, o.management_email
FROM public.orgs o
LEFT JOIN public.invoice_email_preferences p ON p.org_id = o.id
WHERE o.id = :orgId::uuid
