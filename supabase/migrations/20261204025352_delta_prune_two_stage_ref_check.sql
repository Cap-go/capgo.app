-- Replace the single global GIN arrayoverlap check in
-- delta_prune_expired_versions() with a two-stage O(N) check.
--
-- Production showed that probing version_files_file_ids_gin_idx with
-- `vf.file_ids && v_candidate_ids` before filtering out same-app references
-- matched hundreds of remaining version_files rows for high-version apps;
-- PostgreSQL's built-in bigint[] arrayoverlap Recheck Cond is O(N * M),
-- causing the check to hit the 2-minute cron timeout.
--
-- Stage 1 scans only the current app's remaining version_files rows via
-- app_versions + version_files_pkey and hash-joins against MATERIALIZED
-- candidates (measured ~360 ms even on a 2,111-version app).
-- Stage 2 runs the global GIN overlap check only on the locally-unreferenced
-- IDs, which normally match 0 rows (measured ~10 ms) while still protecting
-- any cross-app shared delta_files entry.
--
-- Also lowers the per-tick budget to (10, 2500) so GIN probes and
-- plugin_state_sync_delta_files_del stay well under 1 second per tick, and
-- re-enables the cron task.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.delta_prune_expired_versions(
  p_max_versions integer DEFAULT 10,
  p_max_files integer DEFAULT 2500
)
RETURNS TABLE (versions_pruned integer, files_pruned integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_max_versions integer := GREATEST(COALESCE(p_max_versions, 10), 1);
  v_max_files integer := GREATEST(COALESCE(p_max_files, 2500), 1);
  v_candidate_app character varying;
  v_app_id character varying;
  v_version_ids bigint[];
  v_candidate_ids bigint[];
  v_locally_unref_ids bigint[];
  v_unreferenced_ids bigint[];
  v_versions_pruned integer := 0;
  v_files_pruned integer := 0;
BEGIN
  IF NOT public.delta_storage_gc_enabled() THEN
    RETURN QUERY SELECT 0, 0;
    RETURN;
  END IF;

  -- Pick one due app without blocking live uploads.
  FOR v_candidate_app IN
    SELECT due.app_id
    FROM (
      SELECT q.app_id, q.prune_after
      FROM public.delta_version_prune_queue AS q
      WHERE q.prune_after <= pg_catalog.now()
      ORDER BY q.prune_after, q.app_version_id
      LIMIT 200
    ) AS due
    GROUP BY due.app_id
    ORDER BY pg_catalog.min(due.prune_after)
    LIMIT 10
  LOOP
    IF public.delta_app_has_upload_in_progress(v_candidate_app) THEN
      -- Defer due rows for this busy app so it cannot head-of-line block
      -- other apps in the queue.
      UPDATE public.delta_version_prune_queue AS q
      SET prune_after = pg_catalog.now() + interval '10 minutes'
      WHERE q.app_id = v_candidate_app
        AND q.prune_after <= pg_catalog.now();
      CONTINUE;
    END IF;

    IF pg_catalog.pg_try_advisory_xact_lock(
      pg_catalog.hashtext('delta_gc'),
      public.delta_gc_lock_key(v_candidate_app)
    ) THEN
      v_app_id := v_candidate_app;
      EXIT;
    END IF;
  END LOOP;

  IF v_app_id IS NULL THEN
    RETURN QUERY SELECT 0, 0;
    RETURN;
  END IF;

  -- Re-check after acquiring the exclusive per-app lock in case an upload
  -- started before we acquired it.
  IF public.delta_app_has_upload_in_progress(v_app_id) THEN
    RETURN QUERY SELECT 0, 0;
    RETURN;
  END IF;

  -- Reconcile stale/postponed queue entries for this app and select eligible
  -- expired versions within the version and file-count budget.
  WITH locked_due AS MATERIALIZED (
    SELECT q.app_version_id, q.prune_after
    FROM public.delta_version_prune_queue AS q
    WHERE q.app_id = v_app_id
      AND q.prune_after <= pg_catalog.now()
    ORDER BY q.prune_after, q.app_version_id
    LIMIT v_max_versions * 4
    FOR UPDATE OF q SKIP LOCKED
  ),
  inspected AS MATERIALIZED (
    SELECT
      ld.app_version_id,
      ld.prune_after,
      av.deleted,
      av.deleted_at,
      av.updated_at,
      av.manifest_count,
      av.manifest IS NOT NULL AS has_inline_manifest,
      vf.app_version_id IS NOT NULL AS has_vf,
      COALESCE(pg_catalog.cardinality(vf.file_ids), 0) AS file_count,
      public.delta_version_keeps_files(av.deleted, av.deleted_at, av.updated_at) AS keeps_files
    FROM locked_due AS ld
    INNER JOIN public.app_versions AS av ON av.id = ld.app_version_id
    LEFT JOIN public.version_files AS vf ON vf.app_version_id = ld.app_version_id
  ),
  drop_stale AS (
    DELETE FROM public.delta_version_prune_queue AS q
    USING inspected AS i
    WHERE q.app_version_id = i.app_version_id
      AND (NOT i.deleted OR NOT i.has_vf)
  ),
  postpone_kept AS (
    UPDATE public.delta_version_prune_queue AS q
    SET prune_after = CASE
      WHEN i.keeps_files THEN COALESCE(i.deleted_at, i.updated_at, pg_catalog.now()) + interval '7 days'
      ELSE pg_catalog.now() + interval '15 minutes'
    END
    FROM inspected AS i
    WHERE q.app_version_id = i.app_version_id
      AND i.deleted
      AND i.has_vf
      AND (i.keeps_files OR COALESCE(i.manifest_count, 0) > 0 OR i.has_inline_manifest)
  ),
  eligible AS (
    SELECT
      i.app_version_id,
      row_number() OVER (ORDER BY i.prune_after, i.app_version_id) AS rn,
      SUM(i.file_count) OVER (ORDER BY i.prune_after, i.app_version_id) AS running_files
    FROM inspected AS i
    WHERE i.deleted
      AND i.has_vf
      AND NOT i.keeps_files
      AND COALESCE(i.manifest_count, 0) = 0
      AND NOT i.has_inline_manifest
  )
  SELECT pg_catalog.array_agg(e.app_version_id ORDER BY e.rn)
  INTO v_version_ids
  FROM eligible AS e
  WHERE e.rn <= v_max_versions
    AND (e.rn = 1 OR e.running_files <= v_max_files);

  IF COALESCE(pg_catalog.cardinality(v_version_ids), 0) = 0 THEN
    RETURN QUERY SELECT 0, 0;
    RETURN;
  END IF;

  WITH deleted_vf AS (
    DELETE FROM public.version_files AS vf
    WHERE vf.app_version_id = ANY (v_version_ids)
    RETURNING vf.app_version_id, vf.file_ids
  ),
  removed_queue AS (
    DELETE FROM public.delta_version_prune_queue AS q
    WHERE q.app_version_id = ANY (v_version_ids)
  )
  SELECT
    pg_catalog.count(*)::integer,
    ARRAY(
      SELECT DISTINCT u.id
      FROM deleted_vf, pg_catalog.unnest(deleted_vf.file_ids) AS u (id)
    )
  INTO v_versions_pruned, v_candidate_ids
  FROM deleted_vf;

  IF COALESCE(pg_catalog.cardinality(v_candidate_ids), 0) > 0 THEN
    -- Stage 1: filter out IDs still referenced by remaining versions of this
    -- app via app_versions + version_files_pkey (O(N), avoids quadratic
    -- arrayoverlap Recheck Cond on hundreds of matching version_files rows).
    WITH candidates (id) AS MATERIALIZED (
      SELECT x.id FROM pg_catalog.unnest(v_candidate_ids) AS x (id)
    ),
    same_app_ref (id) AS MATERIALIZED (
      SELECT DISTINCT u.id
      FROM public.app_versions AS av
      INNER JOIN public.version_files AS vf ON vf.app_version_id = av.id
      CROSS JOIN LATERAL pg_catalog.unnest(vf.file_ids) AS u (id)
      INNER JOIN candidates AS c ON c.id = u.id
      WHERE av.app_id = v_app_id
    )
    SELECT ARRAY(
      SELECT c.id
      FROM candidates AS c
      WHERE NOT EXISTS (SELECT 1 FROM same_app_ref AS s WHERE s.id = c.id)
    )
    INTO v_locally_unref_ids;

    IF COALESCE(pg_catalog.cardinality(v_locally_unref_ids), 0) > 0 THEN
      -- Stage 2: verify no other app still references any locally-unreferenced
      -- ID. Because same-app references are already removed, GIN normally
      -- matches 0 version_files rows (zero arrayoverlap recheck).
      WITH candidates (id) AS MATERIALIZED (
        SELECT x.id FROM pg_catalog.unnest(v_locally_unref_ids) AS x (id)
      ),
      other_app_ref (id) AS MATERIALIZED (
        SELECT DISTINCT u.id
        FROM public.version_files AS vf
        CROSS JOIN LATERAL pg_catalog.unnest(vf.file_ids) AS u (id)
        INNER JOIN candidates AS c ON c.id = u.id
        WHERE vf.file_ids && v_locally_unref_ids
      )
      SELECT ARRAY(
        SELECT c.id
        FROM candidates AS c
        WHERE NOT EXISTS (SELECT 1 FROM other_app_ref AS o WHERE o.id = c.id)
      )
      INTO v_unreferenced_ids;
    END IF;

    IF COALESCE(pg_catalog.cardinality(v_unreferenced_ids), 0) > 0 THEN
      -- Preserve former-owner org prefixes before removing delta_files rows.
      WITH doomed_orgs AS (
        SELECT DISTINCT
          CASE
            WHEN df.path_org IS NOT NULL THEN df.path_org::text
            WHEN df.s3_path LIKE 'orgs/%' THEN pg_catalog.split_part(df.s3_path, '/', 2)
            ELSE ''
          END AS org
        FROM public.delta_files AS df
        WHERE df.id = ANY (v_unreferenced_ids)
          AND df.app_id = v_app_id
          AND df.created_at < pg_catalog.now() - interval '1 hour'
      ),
      org_list AS (
        SELECT pg_catalog.array_agg(DISTINCT org ORDER BY org) AS orgs
        FROM doomed_orgs
        WHERE org <> ''
      )
      UPDATE public.delta_gc_state AS s
      SET known_orgs = ARRAY(
        SELECT DISTINCT o
        FROM pg_catalog.unnest(COALESCE(s.known_orgs, '{}'::text[]) || ol.orgs) AS o
        WHERE o <> ''
        ORDER BY o
      )
      FROM org_list AS ol
      WHERE s.app_id = v_app_id
        AND ol.orgs IS NOT NULL
        AND NOT (COALESCE(s.known_orgs, '{}'::text[]) @> ol.orgs);

      DELETE FROM public.delta_files AS df
      WHERE df.id = ANY (v_unreferenced_ids)
        AND df.app_id = v_app_id
        AND df.created_at < pg_catalog.now() - interval '1 hour';
      GET DIAGNOSTICS v_files_pruned = ROW_COUNT;
    END IF;
  END IF;

  RETURN QUERY SELECT v_versions_pruned, v_files_pruned;
END;
$$;

ALTER FUNCTION public.delta_prune_expired_versions(integer, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.delta_prune_expired_versions(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delta_prune_expired_versions(integer, integer) TO service_role;

UPDATE public.cron_tasks
SET target = 'public.delta_prune_expired_versions(10, 2500)',
    enabled = true
WHERE name = 'delta_prune_expired_versions';
