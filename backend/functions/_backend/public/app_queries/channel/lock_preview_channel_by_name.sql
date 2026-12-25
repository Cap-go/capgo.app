SELECT id, app_id, owner_org, rbac_id, version, rollout_version
FROM public.channels
WHERE app_id = :appId
  AND name = :channel
FOR UPDATE
