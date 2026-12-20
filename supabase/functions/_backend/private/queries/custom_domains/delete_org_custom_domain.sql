DELETE FROM public.org_custom_domains
WHERE org_id = :orgId::uuid
