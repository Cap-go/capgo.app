SELECT o.customer_id, COALESCE((pg_catalog.to_jsonb(o) ->> 'has_usage_credits')::boolean, false) AS has_credits
FROM public.orgs o
WHERE o.id = :ownerOrg::uuid
