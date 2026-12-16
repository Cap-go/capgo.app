SELECT
  delta_file.id,
  delta_file.file_size,
  CASE
    WHEN delta_file.path_sha IS NULL THEN delta_file.s3_path::text
    ELSE 'orgs/' || delta_file.path_org::text || '/apps/' || delta_file.app_id || '/delta/' || COALESCE(pg_catalog.encode(COALESCE(delta_file.path_session, delta_session.session), 'hex') || '/', '') || pg_catalog.encode(delta_file.path_sha, 'hex') || '_' || delta_file.file_name
  END AS s3_path
FROM public.delta_files AS delta_file
LEFT JOIN public.delta_sessions AS delta_session ON delta_session.id = delta_file.path_session_id
WHERE delta_file.id = ANY(:ids::bigint[])
