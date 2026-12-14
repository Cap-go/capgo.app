SELECT public.queue_cron_stat_org_for_org(o.id, o.customer_id)
FROM public.orgs AS o
WHERE o.id = :orgId::uuid AND o.customer_id IS NOT NULL
