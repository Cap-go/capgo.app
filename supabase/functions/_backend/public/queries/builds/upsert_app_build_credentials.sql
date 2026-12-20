INSERT INTO public.app_build_credentials
  (app_id, owner_org, platform, ciphertext, key_version, summary, created_by, updated_by, updated_at)
VALUES (:appId, :ownerOrg, :platform, :ciphertext, :keyVersion, :summary::jsonb, :createdBy::nullable(uuid), :updatedBy, :updatedAt::timestamptz)
ON CONFLICT (app_id, platform) DO UPDATE SET
  owner_org = EXCLUDED.owner_org,
  ciphertext = EXCLUDED.ciphertext,
  key_version = EXCLUDED.key_version,
  summary = EXCLUDED.summary,
  updated_by = EXCLUDED.updated_by,
  updated_at = EXCLUDED.updated_at
RETURNING id, updated_at, (xmax = 0) AS inserted
