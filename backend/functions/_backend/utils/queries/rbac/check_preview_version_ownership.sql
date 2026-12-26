SELECT NOT EXISTS (
  SELECT 1
  FROM public.app_versions av
  CROSS JOIN LATERAL (
    SELECT public.current_app_preview_apikey_rbac_id(av.owner_org, av.app_id) AS rbac_id
  ) caller
  WHERE av.id = :versionId::int8
    AND caller.rbac_id IS NOT NULL
    AND av.created_by_apikey_rbac_id IS DISTINCT FROM caller.rbac_id
) AS allowed
