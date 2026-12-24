SELECT d.device_id,
  CASE WHEN av.id IS NULL THEN NULL ELSE pg_catalog.json_build_object('name', av.name) END AS version
FROM public.devices AS d
LEFT JOIN public.app_versions AS av ON av.id = d.version
WHERE d.app_id = :appId
LIMIT 10
