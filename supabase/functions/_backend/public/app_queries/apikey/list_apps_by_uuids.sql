SELECT id::text AS id, app_id, owner_org::text AS owner_org
FROM public.apps
WHERE id = ANY(:appUuids::uuid[])
