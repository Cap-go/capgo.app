UPDATE public.channels
SET version = NULL, updated_at = :updatedAt
WHERE app_id = :appId AND version = :versionId
