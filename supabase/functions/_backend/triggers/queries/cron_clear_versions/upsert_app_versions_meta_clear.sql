INSERT INTO public.app_versions_meta (id, app_id, checksum, size, owner_org)
VALUES (:id, :appId, :checksum, :size, :ownerOrg)
ON CONFLICT (id) DO UPDATE SET
  app_id = EXCLUDED.app_id,
  checksum = EXCLUDED.checksum,
  size = EXCLUDED.size,
  owner_org = EXCLUDED.owner_org
