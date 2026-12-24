SELECT id, org_id
FROM public.compatibility_events
WHERE id = ANY(:eventIds::bigint[])
