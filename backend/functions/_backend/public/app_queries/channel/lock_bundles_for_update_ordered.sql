SELECT id
FROM public.app_versions
WHERE id = ANY(:versionIds::bigint[])
ORDER BY id
FOR UPDATE
