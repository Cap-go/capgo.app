SELECT w.*, pg_catalog.json_build_object('management_email', o.management_email) AS orgs
FROM public.webhooks AS w
INNER JOIN public.orgs AS o ON o.id = w.org_id
WHERE w.id = :webhookId
