UPDATE public.app_versions
SET deleted = true
WHERE id = :id::bigint
RETURNING id
