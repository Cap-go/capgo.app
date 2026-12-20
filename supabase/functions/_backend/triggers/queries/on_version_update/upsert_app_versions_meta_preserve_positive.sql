INSERT INTO public.app_versions_meta (id, app_id, owner_org, size, checksum)
VALUES (:id, :appId, :ownerOrg, :size, :checksum)
ON CONFLICT (id) DO UPDATE SET
  app_id = EXCLUDED.app_id,
  owner_org = EXCLUDED.owner_org,
  size = CASE
    WHEN EXCLUDED.size > 0 THEN EXCLUDED.size
    WHEN public.app_versions_meta.size > 0 THEN public.app_versions_meta.size
    ELSE EXCLUDED.size
  END,
  checksum = COALESCE(NULLIF(EXCLUDED.checksum, ''), public.app_versions_meta.checksum)
