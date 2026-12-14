WITH manifest AS MATERIALIZED (
  SELECT
    row_number() OVER () AS ord,
    m.*
  FROM (
    SELECT
      delta_file.file_name,
      CASE WHEN delta_file.file_hash_bin IS NULL THEN delta_file.file_hash::text ELSE pg_catalog.encode(delta_file.file_hash_bin, 'hex') END AS file_hash,
      CASE WHEN delta_file.path_sha IS NULL THEN delta_file.s3_path::text ELSE 'orgs/' || delta_file.path_org::text || '/apps/' || delta_file.app_id || '/delta/' || COALESCE(pg_catalog.encode(COALESCE(delta_file.path_session, delta_session.session), 'hex') || '/', '') || pg_catalog.encode(delta_file.path_sha, 'hex') || '_' || delta_file.file_name END AS s3_path,
      delta_file.file_size,
      version_size.expected
    FROM public.version_files AS version_file
    CROSS JOIN LATERAL (SELECT pg_catalog.cardinality(version_file.file_ids) AS expected OFFSET 0) AS version_size
    CROSS JOIN LATERAL pg_catalog.unnest(version_file.file_ids) WITH ORDINALITY AS entry (file_id, ord)
    INNER JOIN public.delta_files AS delta_file ON delta_file.id = entry.file_id
    LEFT JOIN public.delta_sessions AS delta_session ON delta_session.id = delta_file.path_session_id
    WHERE version_file.app_version_id = :versionId::bigint
      AND (delta_file.path_session_id IS NULL OR delta_session.id IS NOT NULL)
    ORDER BY entry.ord
  ) AS m
),
est AS (
  SELECT COALESCE(SUM(
    pg_catalog.octet_length(pg_catalog.to_json(manifest.file_name)::text)
    + pg_catalog.octet_length(pg_catalog.to_json(manifest.s3_path)::text)
    + 2 * pg_catalog.octet_length(pg_catalog.to_json(manifest.file_hash)::text)
    + COALESCE(pg_catalog.octet_length(pg_catalog.to_json(manifest.file_size)::text), 4)
    + 128
  ), 0) + 4096 AS estimated_bytes
  FROM manifest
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
