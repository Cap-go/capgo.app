SELECT id, public, owner_org
FROM public.channels
WHERE app_id = :appId AND name = :name
LIMIT 2
