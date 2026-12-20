UPDATE public.app_versions AS v
SET deleted = true
WHERE v.app_id = :appId
  AND v.id = ANY(:ids::bigint[])
  AND v.deleted = false
  AND (:ignoreChannel::boolean OR NOT EXISTS (
    SELECT 1
    FROM public.channels AS ch
    WHERE ch.app_id = v.app_id
      AND (ch.version = v.id OR ch.rollout_version = v.id)
  ))
RETURNING v.id
