SELECT
  av.id,
  av.r2_path,
  av.checksum,
  av.manifest_checksum,
  av.manifest_count,
  (SELECT o.created_by FROM public.orgs o WHERE o.id = av.owner_org) AS owner_created_by
FROM public.app_versions av
WHERE av.app_id = :appId
  AND av.id = :versionId::int8
LIMIT 2
