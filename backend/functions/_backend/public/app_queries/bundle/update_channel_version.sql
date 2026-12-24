UPDATE public.channels
SET version = :versionId::bigint
WHERE id = :channelId::bigint
  AND app_id = :appId
  AND owner_org = :ownerOrg::uuid
RETURNING id
