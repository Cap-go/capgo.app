WITH vf_meta AS MATERIALIZED (
  SELECT pg_catalog.cardinality(vf.file_ids) AS expected
  FROM public.version_files AS vf
  WHERE vf.app_version_id = :versionId
)
SELECT
  delta_file.file_name,
  CASE
    WHEN delta_file.file_hash_bin IS NULL THEN delta_file.file_hash::text
    ELSE pg_catalog.encode(delta_file.file_hash_bin, 'hex')
  END AS file_hash,
  CASE
    WHEN delta_file.path_sha IS NULL THEN delta_file.s3_path::text
    ELSE 'orgs/' || delta_file.path_org::text || '/apps/' || delta_file.app_id || '/delta/' || COALESCE(pg_catalog.encode(COALESCE(delta_file.path_session, delta_session.session), 'hex') || '/', '') || pg_catalog.encode(delta_file.path_sha, 'hex') || '_' || delta_file.file_name
  END AS s3_path,
  vf_meta.expected
FROM public.version_files AS version_file
INNER JOIN vf_meta ON true
CROSS JOIN LATERAL pg_catalog.unnest(version_file.file_ids) WITH ORDINALITY AS entry (file_id, ord)
INNER JOIN public.delta_files AS delta_file ON delta_file.id = entry.file_id
LEFT JOIN public.delta_sessions AS delta_session ON delta_session.id = delta_file.path_session_id
WHERE version_file.app_version_id = :versionId
  AND (delta_file.path_session_id IS NULL OR delta_session.id IS NOT NULL)
ORDER BY entry.ord
