-- Delta storage GC: look a listing page up by app.
--
-- delta_gc_unreferenced_paths finds up to 1,000 random SHA-256 keys in an index
-- over every app's files, so nearly each one reads another block. A page only
-- holds paths of one app: delta_gc_unreferenced_paths_by_app returns the same
-- paths through an index that starts with app_id.
--
-- The GC worker uses it only to choose candidates. delta_gc_begin_delete,
-- delta_gc_begin_orphan_delete and delta_gc_claim_unsettled keep calling
-- delta_gc_unreferenced_paths, so every delete is still authorized by the
-- lookup over all apps.

CREATE OR REPLACE FUNCTION public.delta_gc_unreferenced_paths_by_app(
  p_paths text []
) RETURNS text []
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

  -- Both indexes are built concurrently after the migration on large databases.
  -- Until they are valid the lookups below would read more than the original.
  IF (
    SELECT pg_catalog.count(*)
    FROM pg_catalog.pg_index AS i
    WHERE i.indrelid = 'public.delta_files'::regclass
      AND i.indisvalid
      AND i.indexrelid IN (
        pg_catalog.to_regclass('public.delta_files_app_path_key_idx'),
        pg_catalog.to_regclass('public.delta_files_path_key_other_app_idx')
      )
  ) < 2 THEN
    RETURN public.delta_gc_unreferenced_paths(p_paths);
  END IF;

  -- Same stages as delta_gc_unreferenced_paths; only matched_df differs.
  -- Stage 1 checks each matched app's active channel versions and newest 3
  -- non-deleted versions via version_files_pkey, eliminating live files without
  -- touching the GIN index or unnesting matched versions across the whole table.
  -- Stage 2 checks only surviving candidates: small sets (<= 32) use
  -- short-circuiting EXISTS (@>) to stop on the first kept version; larger sets
  -- run one batched GIN probe (&&) filtered by delta_version_keeps_files first.
  WITH input_paths (path, path_key, app_id) AS MATERIALIZED (
    SELECT DISTINCT
      p.path,
      CASE
        WHEN pg_catalog.strpos(p.path, '%') = 0
          THEN pg_catalog.sha256(pg_catalog.convert_to(p.path, 'UTF8'))
        ELSE public.delta_path_key(p.path)
      END,
      -- orgs/<org>/apps/<app_id>/delta/...: '' when the path is malformed.
      pg_catalog.split_part(
        CASE
          WHEN pg_catalog.strpos(p.path, '%') = 0 THEN p.path
          ELSE public.delta_canonical_path(p.path)
        END,
        '/', 4
      )
    FROM pg_catalog.unnest(p_paths) AS p (path)
  ),
  matched_df (id, app_id, path_key) AS MATERIALIZED (
    SELECT df.id, df.app_id, df.path_key
    FROM input_paths AS ip
    INNER JOIN public.delta_files AS df
      ON df.app_id = ip.app_id
      AND df.path_key = ip.path_key
    UNION ALL
    -- Rows whose app_id is not the one in their path. The two last conditions
    -- repeat the predicate of delta_files_path_key_other_app_idx: a compact row
    -- (path_sha set) builds its path from app_id, and a plain path without '%'
    -- shows its app segment, so no other row can differ.
    SELECT df.id, df.app_id, df.path_key
    FROM input_paths AS ip
    INNER JOIN public.delta_files AS df
      ON df.path_key = ip.path_key
      AND df.app_id <> ip.app_id
      AND df.path_sha IS NULL
      AND (
        pg_catalog.split_part(df.s3_path, '/', 4) <> df.app_id
        OR pg_catalog.strpos(df.s3_path, '%') > 0
      )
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

COMMENT ON FUNCTION public.delta_gc_unreferenced_paths_by_app(text []) IS
'delta_gc_unreferenced_paths for a listing page of one app. Only picks delete candidates: deletes stay authorized by delta_gc_unreferenced_paths. Keep both in step.';

ALTER FUNCTION public.delta_gc_unreferenced_paths_by_app(text []) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.delta_gc_unreferenced_paths_by_app(text []) FROM public;
REVOKE ALL ON FUNCTION public.delta_gc_unreferenced_paths_by_app(text []) FROM anon;
REVOKE ALL ON FUNCTION public.delta_gc_unreferenced_paths_by_app(text []) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.delta_gc_unreferenced_paths_by_app(text []) TO service_role;

-- Guarded inline index creation for empty/small databases (local, CI). Large
-- tables skip it; the release then runs
-- scripts/ops/top_queries_concurrent_indexes.sql, which builds concurrently.
DO $$
DECLARE
  v_rows bigint;
  v_bytes bigint;
  v_valid boolean;
  v_item record;
BEGIN
  SET LOCAL lock_timeout = '5s';

  FOR v_item IN
    SELECT *
    FROM (VALUES
      (
        'delta_files_app_path_key_idx',
        'CREATE INDEX IF NOT EXISTS delta_files_app_path_key_idx ON public.delta_files USING btree (app_id, path_key) INCLUDE (id)'
      ),
      (
        'delta_files_path_key_other_app_idx',
        $idx$CREATE INDEX IF NOT EXISTS delta_files_path_key_other_app_idx ON public.delta_files USING btree (path_key) INCLUDE (id, app_id) WHERE (path_sha IS NULL AND (pg_catalog.split_part(s3_path, '/', 4) <> app_id OR pg_catalog.strpos(s3_path, '%') > 0))$idx$
      )
    ) AS t(index_name, create_sql)
  LOOP
    -- Remove any INVALID leftover from a failed concurrent build before checking.
    IF EXISTS (
      SELECT 1
      FROM pg_catalog.pg_class AS idx
      JOIN pg_catalog.pg_namespace AS ns ON ns.oid = idx.relnamespace
      JOIN pg_catalog.pg_index AS i ON i.indexrelid = idx.oid
      WHERE ns.nspname = 'public'
        AND idx.relname = v_item.index_name
        AND NOT i.indisvalid
    ) THEN
      BEGIN
        EXECUTE pg_catalog.format('DROP INDEX public.%I', v_item.index_name);
      EXCEPTION WHEN lock_not_available THEN
        RAISE NOTICE 'Skipping inline drop of invalid index %.% because lock acquisition timed out; handle via scripts/ops/top_queries_concurrent_indexes.sql',
          'delta_files', v_item.index_name;
        CONTINUE;
      END;
    END IF;

    SELECT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_class AS idx
      JOIN pg_catalog.pg_namespace AS ns ON ns.oid = idx.relnamespace
      JOIN pg_catalog.pg_index AS i ON i.indexrelid = idx.oid
      WHERE ns.nspname = 'public'
        AND idx.relname = v_item.index_name
        AND i.indisvalid
    ) INTO v_valid;

    IF v_valid THEN
      CONTINUE;
    END IF;

    SELECT
      CASE
        WHEN c.reltuples >= 0 THEN c.reltuples::bigint
        ELSE COALESCE(s.n_live_tup, 0)::bigint
      END,
      pg_catalog.pg_relation_size(c.oid)
    INTO v_rows, v_bytes
    FROM pg_catalog.pg_class AS c
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    LEFT JOIN pg_catalog.pg_stat_user_tables AS s ON s.relid = c.oid
    WHERE n.nspname = 'public'
      AND c.relname = 'delta_files';

    IF COALESCE(v_rows, 0) > 100000
       OR COALESCE(v_bytes, 0) > 16777216 THEN
      RAISE NOTICE 'Skipping inline build of %.% (% est. rows > % or % bytes > %). Build concurrently via scripts/ops/top_queries_concurrent_indexes.sql',
        'delta_files', v_item.index_name, v_rows, 100000, v_bytes, 16777216;
    ELSE
      BEGIN
        EXECUTE v_item.create_sql;
      EXCEPTION WHEN lock_not_available THEN
        RAISE NOTICE 'Skipping inline build of %.% because lock acquisition timed out; build concurrently via scripts/ops/top_queries_concurrent_indexes.sql',
          'delta_files', v_item.index_name;
      END;
    END IF;
  END LOOP;
END
$$;
