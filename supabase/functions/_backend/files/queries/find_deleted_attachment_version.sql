SELECT deleted, deleted_at
FROM public.app_versions
WHERE r2_path = :r2Path
  AND (COALESCE(deleted, false) = true OR deleted_at IS NOT NULL)
LIMIT 1
