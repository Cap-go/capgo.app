-- The hourly cleanup and the bundle validation trigger must agree on every
-- entry. Keep the guard STABLE and security invoker so both see the caller's
-- version, files and sessions under the same RLS rules as delta_version_has_entry.
CREATE OR REPLACE FUNCTION public.app_version_manifest_jsonb_unmigrated(
  p_version_id bigint,
  p_manifest public.manifest_entry[]
) RETURNS boolean
LANGUAGE plpgsql STABLE
SET search_path = ''
AS $$
DECLARE
  first_entry public.manifest_entry;
BEGIN
  IF COALESCE(pg_catalog.cardinality(p_manifest), 0) = 0 THEN
    RETURN false;
  END IF;

  -- Reject a missing first entry before reading a whole version. FOREACH
  -- follows unnest order even for non-1 lower bounds and multidimensional arrays.
  FOREACH first_entry IN ARRAY p_manifest LOOP
    IF NOT public.delta_version_has_entry(p_version_id, first_entry.s3_path, first_entry.file_hash) THEN
      RETURN true;
    END IF;
    EXIT;
  END LOOP;
  IF pg_catalog.cardinality(p_manifest) = 1 THEN
    RETURN false;
  END IF;

  -- Expand one version once. Without MATERIALIZED the planner can rescan
  -- file_ids for each entry. Rebuild only compacted fields, as in the helpers.
  RETURN EXISTS (
    WITH files AS MATERIALIZED (
      SELECT df.path_key,
        CASE WHEN df.path_sha IS NULL THEN df.s3_path
          ELSE public.delta_file_s3_path(df.s3_path, df.app_id, df.file_name, df.path_org,
            COALESCE(df.path_session, ds.session), df.path_sha)
        END AS s3_path,
        CASE WHEN df.file_hash_bin IS NULL THEN df.file_hash
          ELSE public.delta_file_hash(df.file_hash, df.file_hash_bin)
        END AS file_hash
      FROM pg_catalog.unnest((
        SELECT vf.file_ids FROM public.version_files AS vf WHERE vf.app_version_id = p_version_id
      )) AS f(id)
      JOIN public.delta_files AS df ON df.id = f.id
      LEFT JOIN public.delta_sessions AS ds ON ds.id = df.path_session_id
    )
    SELECT 1
    FROM pg_catalog.unnest(p_manifest) AS entry(file_name, s3_path, file_hash)
    WHERE NOT EXISTS (
      SELECT 1 FROM files
      -- Same plain-path shortcut as delta GC. Encoded aliases may share a
      -- path key, so still require the exact path and hash on the same row.
      WHERE files.path_key = CASE
          WHEN pg_catalog.strpos(entry.s3_path, '%') = 0
            THEN pg_catalog.sha256(pg_catalog.convert_to(entry.s3_path, 'UTF8'))
          ELSE public.delta_path_key(entry.s3_path)
        END
        AND files.s3_path = entry.s3_path
        AND files.file_hash = entry.file_hash
    )
  );
END;
$$;

-- Only the eligibility predicate changes. Preserve the batch limits, writes
-- and all trigger checks, including validation on the row being updated.
CREATE OR REPLACE FUNCTION public.null_migrated_app_version_manifests() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  batch_size integer := 200;
  max_batches integer := 50;
  batch_no integer := 0;
  updated_batch integer;
  updated_total bigint := 0;
BEGIN
  LOOP
    batch_no := batch_no + 1;
    EXIT WHEN batch_no > max_batches;

    WITH doomed AS (
      SELECT av.id
      FROM public.app_versions AS av
      WHERE av.manifest IS NOT NULL
        AND NOT public.app_version_manifest_jsonb_unmigrated(av.id, av.manifest)
      ORDER BY av.id
      LIMIT batch_size
    )
    UPDATE public.app_versions AS av
    SET manifest = NULL
    FROM doomed
    WHERE av.id = doomed.id;

    GET DIAGNOSTICS updated_batch = ROW_COUNT;
    updated_total := updated_total + updated_batch;
    EXIT WHEN updated_batch = 0;
  END LOOP;

  RAISE NOTICE
    'null_migrated_app_version_manifests: updated=% max_batches=%',
    updated_total,
    max_batches;
END;
$$;
