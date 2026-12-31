-- plugin_state_sync.ts discards any manifest where files.length !== expected,
-- so partially pruned versions are never stored with entries in KV. For every
-- complete manifest, cardinality(file_ids) * 128 + 4096 is a strict lower bound.
WITH vf_meta AS MATERIALIZED (
  SELECT
    pg_catalog.cardinality(vf.file_ids) AS expected,
    (pg_catalog.cardinality(vf.file_ids)::bigint * 128 + 4096) AS min_estimated_bytes
  FROM public.version_files AS vf
  WHERE vf.app_version_id = :versionId::bigint
),
manifest AS MATERIALIZED (
  SELECT
    entry.ord,
    delta_file.file_name,
    CASE WHEN delta_file.file_hash_bin IS NULL THEN delta_file.file_hash::text ELSE pg_catalog.encode(delta_file.file_hash_bin, 'hex') END AS file_hash,
    CASE WHEN delta_file.path_sha IS NULL THEN delta_file.s3_path::text ELSE 'orgs/' || delta_file.path_org::text || '/apps/' || delta_file.app_id || '/delta/' || COALESCE(pg_catalog.encode(COALESCE(delta_file.path_session, delta_session.session), 'hex') || '/', '') || pg_catalog.encode(delta_file.path_sha, 'hex') || '_' || delta_file.file_name END AS s3_path,
    delta_file.file_size,
    vf_meta.expected
  FROM public.version_files AS version_file
  INNER JOIN vf_meta
    ON vf_meta.min_estimated_bytes <= :limitBytes
  CROSS JOIN LATERAL pg_catalog.unnest(version_file.file_ids) WITH ORDINALITY AS entry (file_id, ord)
  INNER JOIN public.delta_files AS delta_file ON delta_file.id = entry.file_id
  LEFT JOIN public.delta_sessions AS delta_session ON delta_session.id = delta_file.path_session_id
  WHERE version_file.app_version_id = :versionId::bigint
    AND (delta_file.path_session_id IS NULL OR delta_session.id IS NOT NULL)
),
est AS MATERIALIZED (
  SELECT COALESCE(
    (SELECT vf_meta.min_estimated_bytes FROM vf_meta WHERE vf_meta.min_estimated_bytes > :limitBytes),
    (
      SELECT COALESCE(SUM(
        pg_catalog.octet_length(pg_catalog.to_json(manifest.file_name)::text)::bigint
        + pg_catalog.octet_length(pg_catalog.to_json(manifest.s3_path)::text)::bigint
        + 2 * pg_catalog.octet_length(pg_catalog.to_json(manifest.file_hash)::text)::bigint
        + COALESCE(pg_catalog.octet_length(pg_catalog.to_json(manifest.file_size)::text), 4)::bigint
        + 128
      ), 0)::bigint + 4096
      FROM manifest
    )
  )::bigint AS estimated_bytes
)
SELECT
  est.estimated_bytes,
  manifest.file_name,
  manifest.file_hash,
  manifest.s3_path,
  manifest.file_size,
  manifest.expected
FROM est
LEFT JOIN manifest
  ON est.estimated_bytes <= :limitBytes
ORDER BY manifest.ord
