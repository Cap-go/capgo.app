UPDATE public.app_versions
SET deleted = :deleted::boolean
WHERE app_id = :appId
  AND deleted = :previousDeleted::boolean
  AND name = ANY(:names::text[])
RETURNING name
