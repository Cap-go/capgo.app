UPDATE public.channels
SET rollout_version = NULL, updated_at = :updatedAt
WHERE app_id = :appId AND rollout_version = :versionId
