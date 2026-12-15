SELECT a.app_id, a.name, c.id AS channel_id, c.name AS channel_name
FROM public.apps a
JOIN public.channels c ON c.app_id = a.app_id AND c.allow_device_self_set
WHERE a.owner_org = :orgId::uuid
ORDER BY a.app_id, c.name
LIMIT :limit::int
