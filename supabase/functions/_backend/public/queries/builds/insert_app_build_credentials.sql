INSERT INTO public.app_build_credentials
  (app_id, owner_org, platform, ciphertext, key_version, summary, created_by, updated_by, updated_at)
VALUES (:appId, :ownerOrg, :platform, :ciphertext, :keyVersion, :summary::jsonb, :createdBy::nullable(uuid), :updatedBy, :updatedAt::timestamptz)
RETURNING id, updated_at, true AS inserted
