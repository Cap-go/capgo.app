-- Restore Bitmap Index Scan on version_files_file_ids_gin_idx in Stage 2 (> 32 candidates)
-- of public.delta_gc_unreferenced_paths.
--
-- Passing the PL/pgSQL bigint[] parameter directly to `vf.file_ids && v_remaining_ids` lets
-- PostgreSQL's arrayoverlap selectivity estimator peek at the runtime array length (hundreds of
-- elements), overestimate matches at ~99% of version_files, and choose a full Seq Scan over
-- TOASTed file_ids (41-52s in production on 27k rows / ~894 MB). Wrapping the array in an
-- InitPlan subquery `(SELECT pg_catalog.array_agg(r.id) FROM rem_ids AS r)` matches the
-- pre-4725 plan shape and keeps Bitmap Index Scan on version_files_file_ids_gin_idx.

CREATE OR REPLACE FUNCTION public.delta_gc_unreferenced_paths(
  p_paths text[]
) RETURNS text[]
LANGUAGE plpgsql
STABLE
SET search_path TO ''
SET enable_mergejoin TO 'off'
AS $$
DECLARE
  v_hot_keys bytea[];
  v_remaining_ids bigint[];
  v_other_keys bytea[] := '{}'::bytea[];
  v_result text[];
BEGIN
  IF p_paths IS NULL OR pg_catalog.cardinality(p_paths) = 0 THEN
    RETURN '{}'::text[];
  END IF;

  -- Stage 1 checks each matched app's active channel versions and newest 3
  -- non-deleted versions via version_files_pkey, eliminating live files without
  -- touching the GIN index or unnesting matched versions across the whole table.
  -- Stage 2 checks only surviving candidates: small sets (<= 32) use
  -- short-circuiting EXISTS (@>) to stop on the first kept version; larger sets
  -- run one batched GIN probe (&&) filtered by delta_version_keeps_files first.
  WITH input_paths (path, path_key) AS MATERIALIZED (
    SELECT DISTINCT
      p.path,
      CASE
        WHEN pg_catalog.strpos(p.path, '%') = 0
          THEN pg_catalog.sha256(pg_catalog.convert_to(p.path, 'UTF8'))
        ELSE public.delta_path_key(p.path)
      END
    FROM pg_catalog.unnest(p_paths) AS p (path)
  ),
  matched_df (id, app_id, path_key) AS MATERIALIZED (
    SELECT df.id, df.app_id, df.path_key
    FROM input_paths AS ip
    INNER JOIN public.delta_files AS df ON df.path_key = ip.path_key
  ),
  matched_apps (app_id) AS MATERIALIZED (
    SELECT DISTINCT md.app_id
    FROM matched_df AS md
  ),
  hot_version_ids (version_id) AS MATERIALIZED (
    SELECT DISTINCT v.version_id
    FROM (
      SELECT c.version AS version_id
      FROM matched_apps AS ma
      INNER JOIN public.channels AS c ON c.app_id = ma.app_id
      WHERE c.version IS NOT NULL
      UNION ALL
      SELECT c.rollout_version AS version_id
      FROM matched_apps AS ma
      INNER JOIN public.channels AS c ON c.app_id = ma.app_id
      WHERE c.rollout_version IS NOT NULL
      UNION ALL
      SELECT recent.id AS version_id
      FROM matched_apps AS ma
      CROSS JOIN LATERAL (
        SELECT av.id
        FROM public.app_versions AS av
        WHERE av.app_id = ma.app_id
          AND av.deleted = false
        ORDER BY av.created_at DESC, av.id DESC
        LIMIT 3
      ) AS recent
    ) AS v
    INNER JOIN public.app_versions AS av ON av.id = v.version_id
    WHERE public.delta_version_keeps_files(av.deleted, av.deleted_at, av.updated_at)
  ),
  hot_referenced_ids (id) AS MATERIALIZED (
    SELECT DISTINCT u.id
    FROM hot_version_ids AS hv
    INNER JOIN public.version_files AS vf ON vf.app_version_id = hv.version_id
    CROSS JOIN LATERAL pg_catalog.unnest(vf.file_ids) AS u (id)
  ),
  hot_referenced_keys (path_key) AS MATERIALIZED (
    SELECT DISTINCT md.path_key
    FROM matched_df AS md
    INNER JOIN hot_referenced_ids AS hri ON hri.id = md.id
  )
  SELECT
    COALESCE((SELECT pg_catalog.array_agg(hrk.path_key) FROM hot_referenced_keys AS hrk), '{}'::bytea[]),
    (
      SELECT pg_catalog.array_agg(DISTINCT md.id)
      FROM matched_df AS md
      WHERE NOT EXISTS (
        SELECT 1
        FROM hot_referenced_keys AS hrk
        WHERE hrk.path_key = md.path_key
      )
    )
  INTO v_hot_keys, v_remaining_ids;

  IF v_remaining_ids IS NOT NULL AND pg_catalog.cardinality(v_remaining_ids) > 0 THEN
    IF pg_catalog.cardinality(v_remaining_ids) <= 32 THEN
      SELECT COALESCE(pg_catalog.array_agg(DISTINCT df.path_key), '{}'::bytea[])
      INTO v_other_keys
      FROM pg_catalog.unnest(v_remaining_ids) AS r (id)
      INNER JOIN public.delta_files AS df ON df.id = r.id
      WHERE EXISTS (
        SELECT 1
        FROM public.version_files AS vf
        INNER JOIN public.app_versions AS av ON av.id = vf.app_version_id
        WHERE vf.file_ids @> ARRAY[r.id]
          AND public.delta_version_keeps_files(av.deleted, av.deleted_at, av.updated_at)
      );
    ELSE
      -- Keep the right-hand side of && inside an InitPlan subquery so PostgreSQL does not
      -- peek at the PL/pgSQL parameter length and abandon version_files_file_ids_gin_idx.
      WITH rem_ids (id) AS MATERIALIZED (
        SELECT pg_catalog.unnest(v_remaining_ids) AS id
      ),
      kept_vf (file_ids) AS MATERIALIZED (
        SELECT vf.file_ids
        FROM public.version_files AS vf
        INNER JOIN public.app_versions AS av ON av.id = vf.app_version_id
        WHERE vf.file_ids && (SELECT pg_catalog.array_agg(r.id) FROM rem_ids AS r)
          AND public.delta_version_keeps_files(av.deleted, av.deleted_at, av.updated_at)
      ),
      hit_ids (id) AS MATERIALIZED (
        SELECT DISTINCT u.id
        FROM kept_vf AS kv
        CROSS JOIN LATERAL pg_catalog.unnest(kv.file_ids) AS u (id)
        INNER JOIN rem_ids AS r ON r.id = u.id
      )
      SELECT COALESCE(pg_catalog.array_agg(DISTINCT df.path_key), '{}'::bytea[])
      INTO v_other_keys
      FROM hit_ids AS h
      INNER JOIN public.delta_files AS df ON df.id = h.id;
    END IF;
  END IF;

  SELECT COALESCE(pg_catalog.array_agg(ip.path), '{}'::text[])
  INTO v_result
  FROM (
    SELECT DISTINCT
      p.path,
      CASE
        WHEN pg_catalog.strpos(p.path, '%') = 0
          THEN pg_catalog.sha256(pg_catalog.convert_to(p.path, 'UTF8'))
        ELSE public.delta_path_key(p.path)
      END AS path_key
    FROM pg_catalog.unnest(p_paths) AS p (path)
  ) AS ip
  WHERE (ip.path_key = ANY (v_hot_keys)) IS NOT TRUE
    AND (ip.path_key = ANY (v_other_keys)) IS NOT TRUE;

  RETURN v_result;
END;
$$;
