SELECT av.name
FROM public.app_versions av
WHERE av.app_id = :appId AND av.name = ANY (:names::text[])
