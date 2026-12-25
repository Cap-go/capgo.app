WITH cfg AS MATERIALIZED (
  SELECT public.delta_files_compact_on_insert_enabled() AS compact_enabled
),
input_rows AS MATERIALIZED (
  SELECT
    entry.s3_path,
    entry.file_name,
    entry.file_hash,
    COALESCE(entry.file_size, 0) AS file_size,
    pg_catalog.sha256(
      pg_catalog.convert_to(
        pg_catalog.json_build_array(entry.s3_path, entry.file_name, entry.file_hash)::text,
        'UTF8'
      )
    ) AS entry_key
  FROM pg_catalog.jsonb_to_recordset(:rows::jsonb) AS entry(
    file_name text,
    s3_path text,
    file_hash text,
    file_size bigint
  )
),
keyed AS MATERIALIZED (
  SELECT DISTINCT ON (k.entry_key)
    :appId::varchar AS app_id,
    k.s3_path,
    k.file_name,
    k.file_hash,
    k.file_size,
    CASE
      WHEN pg_catalog.strpos(k.s3_path, '%') = 0
        THEN pg_catalog.sha256(pg_catalog.convert_to(k.s3_path, 'UTF8'))
      ELSE public.delta_path_key(k.s3_path)
    END AS path_key,
    k.entry_key
  FROM input_rows AS k
  WHERE NOT EXISTS (
    SELECT 1
    FROM public.delta_files AS existing
    WHERE existing.entry_key = k.entry_key
      AND (existing.file_size > 0 OR k.file_size = 0)
  )
  ORDER BY k.entry_key, k.file_size DESC
),
parsed_head AS MATERIALIZED (
  SELECT
    k.app_id,
    k.s3_path,
    k.file_name,
    k.file_hash,
    k.file_size,
    k.path_key,
    k.entry_key,
    CASE
      WHEN cfg.compact_enabled
        AND pg_catalog.starts_with(k.s3_path, 'orgs/')
        AND pg_catalog.length(k.s3_path) > 54 + pg_catalog.length(k.app_id) + pg_catalog.length(k.file_name) + 1
        AND pg_catalog.substr(k.s3_path, 42, 6) = '/apps/'
        AND pg_catalog.substr(k.s3_path, 48, pg_catalog.length(k.app_id) + 7) = k.app_id || '/delta/'
        AND pg_catalog.right(k.s3_path, pg_catalog.length(k.file_name) + 1) = '_' || k.file_name
        AND pg_catalog.translate(pg_catalog.substr(k.s3_path, 6, 36), '0123456789abcdef', '0000000000000000')
          = '00000000-0000-0000-0000-000000000000'
      THEN pg_catalog.substr(
        k.s3_path,
        55 + pg_catalog.length(k.app_id),
        pg_catalog.length(k.s3_path) - 54 - pg_catalog.length(k.app_id) - pg_catalog.length(k.file_name) - 1
      )
    END AS head_str,
    CASE
      WHEN cfg.compact_enabled
        AND pg_catalog.length(k.file_hash) > 0
        AND (pg_catalog.length(k.file_hash) & 1) = 0
        AND k.file_hash ~ '^[0-9a-f]+$'
      THEN pg_catalog.decode(k.file_hash, 'hex')
    END AS file_hash_bin
  FROM keyed AS k
  CROSS JOIN cfg
),
parsed_split AS MATERIALIZED (
  SELECT
    ph.app_id,
    ph.s3_path,
    ph.file_name,
    ph.file_hash,
    ph.file_size,
    ph.path_key,
    ph.entry_key,
    ph.file_hash_bin,
    CASE
      WHEN ph.head_str IS NULL OR pg_catalog.strpos(ph.head_str, '/') = 0 THEN NULL
      ELSE pg_catalog.left(ph.head_str, pg_catalog.strpos(ph.head_str, '/') - 1)
    END AS session_hex,
    CASE
      WHEN ph.head_str IS NULL THEN NULL
      WHEN pg_catalog.strpos(ph.head_str, '/') = 0 THEN ph.head_str
      ELSE pg_catalog.substr(ph.head_str, pg_catalog.strpos(ph.head_str, '/') + 1)
    END AS sha_hex
  FROM parsed_head AS ph
),
parsed_valid AS MATERIALIZED (
  SELECT
    ps.app_id,
    ps.s3_path,
    ps.file_name,
    ps.file_hash,
    ps.file_size,
    ps.path_key,
    ps.entry_key,
    ps.file_hash_bin,
    ps.session_hex,
    ps.sha_hex,
    (
      ps.sha_hex IS NOT NULL
      AND pg_catalog.length(ps.sha_hex) = 64
      AND ps.sha_hex ~ '^[0-9a-f]+$'
      AND (
        ps.session_hex IS NULL
        OR (
          pg_catalog.length(ps.session_hex) > 0
          AND (pg_catalog.length(ps.session_hex) & 1) = 0
          AND ps.session_hex ~ '^[0-9a-f]+$'
        )
      )
    ) AS ok
  FROM parsed_split AS ps
),
parsed AS MATERIALIZED (
  SELECT
    pv.app_id,
    pv.s3_path,
    pv.file_name,
    pv.file_hash,
    pv.file_size,
    pv.path_key,
    pv.entry_key,
    CASE WHEN pv.ok THEN pg_catalog.substr(pv.s3_path, 6, 36)::uuid END AS path_org,
    CASE WHEN pv.ok AND pv.session_hex IS NOT NULL THEN pg_catalog.decode(pv.session_hex, 'hex') END AS path_session,
    CASE WHEN pv.ok THEN pg_catalog.decode(pv.sha_hex, 'hex') END AS path_sha,
    pv.file_hash_bin
  FROM parsed_valid AS pv
),
sessions_needed AS MATERIALIZED (
  SELECT DISTINCT p.app_id, p.path_session
  FROM parsed AS p
  WHERE p.path_session IS NOT NULL
),
sessions_inserted AS (
  INSERT INTO public.delta_sessions (app_id, session)
  SELECT sn.app_id, sn.path_session
  FROM sessions_needed AS sn
  WHERE NOT EXISTS (
    SELECT 1
    FROM public.delta_sessions AS ds
    WHERE ds.app_id = sn.app_id
      AND ds.session = sn.path_session
  )
  ORDER BY sn.app_id, sn.path_session
  ON CONFLICT (app_id, session) DO UPDATE SET session = EXCLUDED.session
  RETURNING id, app_id, session
),
sessions_all AS (
  SELECT id, app_id, session FROM sessions_inserted
  UNION ALL
  SELECT ds.id, ds.app_id, ds.session
  FROM public.delta_sessions AS ds
  INNER JOIN sessions_needed AS sn
    ON ds.app_id = sn.app_id AND ds.session = sn.path_session
)
INSERT INTO public.delta_files AS df (
  app_id,
  s3_path,
  file_name,
  file_hash,
  file_size,
  path_key,
  entry_key,
  path_org,
  path_session_id,
  path_sha,
  file_hash_bin
)
SELECT
  p.app_id,
  CASE WHEN p.path_sha IS NOT NULL AND (p.path_session IS NULL OR sa.id IS NOT NULL) THEN '' ELSE p.s3_path END,
  p.file_name,
  CASE WHEN p.file_hash_bin IS NOT NULL THEN '' ELSE p.file_hash END,
  p.file_size,
  p.path_key,
  p.entry_key,
  CASE WHEN p.path_sha IS NOT NULL AND (p.path_session IS NULL OR sa.id IS NOT NULL) THEN p.path_org END,
  CASE WHEN p.path_sha IS NOT NULL THEN sa.id END,
  CASE WHEN p.path_sha IS NOT NULL AND (p.path_session IS NULL OR sa.id IS NOT NULL) THEN p.path_sha END,
  p.file_hash_bin
FROM parsed AS p
LEFT JOIN (
  SELECT DISTINCT ON (app_id, session) id, app_id, session
  FROM sessions_all
  ORDER BY app_id, session, id
) AS sa
  ON sa.app_id = p.app_id AND sa.session = p.path_session
ORDER BY p.entry_key, p.file_size DESC
ON CONFLICT (entry_key) DO UPDATE SET file_size = EXCLUDED.file_size
WHERE df.file_size = 0 AND EXCLUDED.file_size > 0
