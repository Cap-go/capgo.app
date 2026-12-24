SELECT av.id, av.owner_org, av.name, av.deleted
FROM public.app_versions av
WHERE av.app_id = :appId AND av.name = ANY (:names::text[])
