SELECT id, image_url
FROM public.users
WHERE id = ANY(:userIds::uuid[])
