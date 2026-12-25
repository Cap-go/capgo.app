UPDATE public.app_versions
SET r2_path = :r2Path
WHERE id = :versionId::int8
