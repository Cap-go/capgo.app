UPDATE public.channels
SET version = NULL
WHERE version = :versionId
