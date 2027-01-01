SELECT
    platform,
    summary,
    created_at,
    updated_at
FROM public.app_build_credentials
WHERE app_id = :appId
