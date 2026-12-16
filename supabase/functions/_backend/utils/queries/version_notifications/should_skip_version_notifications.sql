WITH capgo_fresh_read AS (SELECT now()),
input AS (
  SELECT :deploymentId::nullable(int8) AS deployment_id
)
SELECT (
  COALESCE(v.deleted, false) OR v.deleted_at IS NOT NULL
  OR EXISTS (
    SELECT 1 FROM public.onboarding_demo_data demo
    WHERE demo.app_id = v.app_id
      AND demo.relation_name = 'app_versions'
      AND demo.row_key = v.id::text
  )
  OR EXISTS (
    SELECT 1 FROM public.onboarding_demo_data demo
    WHERE demo.app_id = v.app_id
      AND demo.relation_name = 'deploy_history'
      AND demo.row_key = input.deployment_id::text
  )
  OR CASE
    WHEN v.storage_provider = 'r2'
      AND v.r2_path IS NULL AND v.external_url IS NULL
      AND v.checksum IS NULL AND v.session_key IS NULL
    THEN COALESCE((
      SELECT bool_and(COALESCE(starts_with(paths.s3_path, 'demo/' || v.app_id || '/'), false))
      FROM (
        SELECT m.s3_path FROM public.manifest m WHERE m.app_version_id = v.id
        UNION ALL
        SELECT df.s3_path
        FROM public.version_files vf
        CROSS JOIN LATERAL pg_catalog.unnest(vf.file_ids) AS entry(file_id)
        INNER JOIN public.delta_files df ON df.id = entry.file_id
        WHERE vf.app_version_id = v.id
        UNION ALL
        SELECT entry.s3_path FROM pg_catalog.unnest(v.manifest) entry
      ) paths
    ), false)
    ELSE false
  END
) AS skip_notifications
FROM public.app_versions v
CROSS JOIN input
WHERE v.id = :versionId AND v.app_id = :appId
  AND (input.deployment_id IS NULL OR EXISTS (
    SELECT 1 FROM public.deploy_history deployment
    WHERE deployment.id = input.deployment_id AND deployment.app_id = v.app_id
      AND deployment.version_id = v.id
  ))
