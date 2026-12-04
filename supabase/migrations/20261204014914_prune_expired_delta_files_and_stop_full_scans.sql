-- Prune expired version_files and unreferenced delta_files continuously,
-- remove the delta_files scan from delta_gc_claim, and disable the obsolete
-- hourly full-table scan on audit_logs.
--
-- Production measurements showed three major sources of DB bloat and cache
-- thrashing:
--
-- 1. Expired delta references stayed for 90 days (62% of delta_files, 49% of
--    version_files refs): delta_version_keeps_files() expires deleted versions
--    after 7 days, yet version_files rows were kept until
--    delete_old_deleted_versions() ran at 90 days, and delta_gc_begin_delete()
--    only removed delta_files rows still returned by R2 ListObjectsV2.
--    Adding an un-replicated scheduling table (delta_version_prune_queue) and
--    a bounded per-app pruner (delta_prune_expired_versions) deletes expired
--    version_files rows and their newly-unreferenced delta_files rows once
--    past the 7-day restore window, under the same per-app delta_gc advisory
--    lock used by manifest persistence and R2 GC.
-- 2. delta_gc_claim() scanned delta_files by app_id on every GC pass just to
--    collect distinct path_org values (338 MB temp spills, top disk reader).
--    Maintaining delta_gc_state.known_orgs on delta_files insert, app org
--    transfer, and delta_files prune lets delta_gc_claim() read only
--    apps.owner_org and delta_gc_state.known_orgs in O(1).
-- 3. cleanup_audit_logs_bookkeeping_noise() was a historical backfill cron
--    from PR #2905 (Aug 2026). The audit trigger has skipped those rows on
--    insert ever since and audit_logs only keeps 30 days, yet the hourly :15
--    cron still ran an unindexed full scan of audit_logs (778 MB) for 0 rows,
--    pulling >600 MB into shared_buffers and >1 GB into OS page cache every
--    hour. Keep the function intact and disable its cron task.

SET lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. Maintain delta_gc_state.known_orgs without scanning delta_files in GC
-- ---------------------------------------------------------------------------

-- Existing apps keep known_orgs_synced = false so their next GC pass runs one
-- final delta_files org-prefix discovery (catching historical A -> B -> A
-- transfers without scanning delta_files during this migration). New apps
-- created after the triggers below are installed start with true.
ALTER TABLE public.delta_gc_state
  ADD COLUMN IF NOT EXISTS known_orgs_synced boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.delta_gc_schedule_new_app()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.delta_gc_state (app_id, next_run_at, known_orgs_synced)
  VALUES (NEW.app_id, pg_catalog.now() + interval '7 days', true)
  ON CONFLICT (app_id) DO NOTHING;
  RETURN NULL;
END;
$$;

ALTER FUNCTION public.delta_gc_schedule_new_app() OWNER TO postgres;

CREATE OR REPLACE FUNCTION public.delta_gc_record_known_orgs()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  WITH inserted_orgs AS (
    SELECT DISTINCT
      n.app_id,
      CASE
        WHEN n.path_org IS NOT NULL THEN n.path_org::text
        WHEN n.s3_path LIKE 'orgs/%' THEN pg_catalog.split_part(n.s3_path, '/', 2)
        ELSE ''
      END AS org
    FROM new_rows AS n
  ),
  per_app AS (
    SELECT
      io.app_id,
      pg_catalog.array_agg(DISTINCT io.org ORDER BY io.org) AS orgs
    FROM inserted_orgs AS io
    WHERE io.org <> ''
    GROUP BY io.app_id
  )
  UPDATE public.delta_gc_state AS s
  SET known_orgs = ARRAY(
    SELECT DISTINCT o
    FROM pg_catalog.unnest(COALESCE(s.known_orgs, '{}'::text[]) || per_app.orgs) AS o
    WHERE o <> ''
    ORDER BY o
  )
  FROM per_app
  WHERE s.app_id = per_app.app_id
    AND NOT (COALESCE(s.known_orgs, '{}'::text[]) @> per_app.orgs);

  RETURN NULL;
END;
$$;

ALTER FUNCTION public.delta_gc_record_known_orgs() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.delta_gc_record_known_orgs() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS delta_gc_record_known_orgs ON public.delta_files;
CREATE TRIGGER delta_gc_record_known_orgs
AFTER INSERT ON public.delta_files
REFERENCING NEW TABLE AS new_rows
FOR EACH STATEMENT EXECUTE FUNCTION public.delta_gc_record_known_orgs();

-- Record both old and new owners into delta_gc_state.known_orgs on app org
-- transfers while keeping existing orphan-prefix retirement behavior intact.
CREATE OR REPLACE FUNCTION public.delta_gc_retire_orphan_prefixes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_orgs text[];
BEGIN
  -- A row whose delete lease is active stays until the lease ends: its
  -- lease is what makes this app's first uploads wait for those deletes.
  DELETE FROM public.delta_gc_orphan_prefixes
  WHERE app_id = NEW.app_id AND org = NEW.owner_org::text
    AND (lease_until IS NULL OR lease_until <= pg_catalog.clock_timestamp());

  IF TG_OP = 'UPDATE' AND OLD.owner_org IS DISTINCT FROM NEW.owner_org THEN
    v_orgs := ARRAY(
      SELECT DISTINCT o
      FROM pg_catalog.unnest(ARRAY[OLD.owner_org::text, NEW.owner_org::text]) AS o
      WHERE o IS NOT NULL AND o <> ''
      ORDER BY o
    );
    IF COALESCE(pg_catalog.cardinality(v_orgs), 0) > 0 THEN
      UPDATE public.delta_gc_state AS s
      SET known_orgs = ARRAY(
        SELECT DISTINCT o
        FROM pg_catalog.unnest(COALESCE(s.known_orgs, '{}'::text[]) || v_orgs) AS o
        WHERE o <> ''
        ORDER BY o
      )
      WHERE s.app_id = NEW.app_id
        AND NOT (COALESCE(s.known_orgs, '{}'::text[]) @> v_orgs);
    END IF;
  END IF;

  RETURN NULL;
END;
$$;

ALTER FUNCTION public.delta_gc_retire_orphan_prefixes() OWNER TO postgres;

CREATE OR REPLACE FUNCTION public.delta_gc_claim(p_limit integer DEFAULT 5)
RETURNS TABLE (app_id character varying, list_org text, list_cursor text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT public.delta_storage_gc_enabled() THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH due AS (
    SELECT s.app_id
    FROM public.delta_gc_state AS s
    WHERE s.next_run_at <= pg_catalog.now()
    ORDER BY s.next_run_at
    LIMIT GREATEST(COALESCE(p_limit, 5), 1)
    FOR UPDATE SKIP LOCKED
  ),
  checked AS MATERIALIZED (
    SELECT due.app_id, public.delta_app_has_unconverted_references(due.app_id) AS has_legacy_rows
    FROM due
  ),
  -- Organizations to list, computed once at the start of each pass from
  -- apps.owner_org and delta_gc_state.known_orgs (maintained by triggers)
  -- without scanning delta_files once known_orgs_synced is true. Only falls
  -- back to delta_files once per pre-existing app (known_orgs_synced = false)
  -- or when known_orgs is empty (e.g. a manually reset state row).
  pass_orgs AS MATERIALIZED (
    SELECT checked.app_id, ARRAY(
      SELECT org FROM (
        SELECT apps.owner_org::text AS org
        FROM public.apps WHERE apps.app_id = checked.app_id
        UNION
        SELECT pg_catalog.unnest(s.known_orgs)
        UNION
        SELECT pg_catalog.split_part(df.s3_path, '/', 2)
        FROM public.delta_files AS df
        WHERE (NOT s.known_orgs_synced OR COALESCE(pg_catalog.cardinality(s.known_orgs), 0) = 0)
          AND df.app_id = checked.app_id AND df.s3_path LIKE 'orgs/%'
        UNION
        SELECT df.path_org::text
        FROM public.delta_files AS df
        WHERE (NOT s.known_orgs_synced OR COALESCE(pg_catalog.cardinality(s.known_orgs), 0) = 0)
          AND df.app_id = checked.app_id AND df.path_org IS NOT NULL
      ) AS orgs
      WHERE org <> ''
      ORDER BY org
    ) AS orgs
    FROM checked
    INNER JOIN public.delta_gc_state AS s ON s.app_id = checked.app_id
    WHERE NOT checked.has_legacy_rows AND s.list_org IS NULL
  ),
  claimed AS (
    UPDATE public.delta_gc_state AS s
    -- A crashed run is retried after 15 minutes; legacy apps wait for the converter.
    SET next_run_at = pg_catalog.now() + CASE WHEN checked.has_legacy_rows THEN interval '1 day' ELSE interval '15 minutes' END,
        list_org = CASE WHEN pass_orgs.app_id IS NULL THEN s.list_org ELSE pass_orgs.orgs[1] END,
        pending_orgs = CASE WHEN pass_orgs.app_id IS NULL THEN s.pending_orgs ELSE pass_orgs.orgs[2:] END,
        known_orgs = CASE WHEN pass_orgs.app_id IS NULL THEN s.known_orgs ELSE pass_orgs.orgs END,
        known_orgs_synced = CASE WHEN pass_orgs.app_id IS NULL THEN s.known_orgs_synced ELSE true END
    FROM checked
    LEFT JOIN pass_orgs ON pass_orgs.app_id = checked.app_id
    WHERE s.app_id = checked.app_id
    RETURNING s.app_id, s.list_org, s.list_cursor, checked.has_legacy_rows
  )
  SELECT claimed.app_id, claimed.list_org, claimed.list_cursor
  FROM claimed
  WHERE NOT claimed.has_legacy_rows AND claimed.list_org IS NOT NULL;
END;
$$;

ALTER FUNCTION public.delta_gc_claim(integer) OWNER TO postgres;

-- ---------------------------------------------------------------------------
-- 2. Continuous, indexed pruning of expired version_files & delta_files
-- ---------------------------------------------------------------------------

-- Un-replicated scheduling table (keeps version_files schema untouched for the
-- logical read replica). Only soft-deleted versions with a version_files row
-- appear here, so steady-state size is ~7 days of deleted versions.
CREATE TABLE IF NOT EXISTS public.delta_version_prune_queue (
  app_version_id bigint PRIMARY KEY REFERENCES public.app_versions (id) ON DELETE CASCADE,
  app_id character varying NOT NULL,
  prune_after timestamp with time zone NOT NULL
);

ALTER TABLE public.delta_version_prune_queue OWNER TO postgres;
COMMENT ON TABLE public.delta_version_prune_queue IS
  'Soft-deleted versions whose version_files row can be pruned once past the 7-day delta_version_keeps_files window. Not in the read-replica publication.';

ALTER TABLE public.delta_version_prune_queue ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.delta_version_prune_queue FROM PUBLIC, anon, authenticated, service_role;

DROP POLICY IF EXISTS "Deny all direct access" ON public.delta_version_prune_queue;
CREATE POLICY "Deny all direct access" ON public.delta_version_prune_queue
  AS RESTRICTIVE USING (false) WITH CHECK (false);

CREATE INDEX IF NOT EXISTS delta_version_prune_queue_due_idx
  ON public.delta_version_prune_queue USING btree (prune_after, app_version_id);

CREATE INDEX IF NOT EXISTS delta_version_prune_queue_app_due_idx
  ON public.delta_version_prune_queue USING btree (app_id, prune_after, app_version_id);

-- Enqueue deleted versions into delta_version_prune_queue on soft-delete (or
-- deleted_at updates on deleted versions) while preserving delta_gc_state
-- scheduling on the false -> true transition.
CREATE OR REPLACE FUNCTION public.delta_gc_schedule_after_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT OLD.deleted THEN
    INSERT INTO public.delta_gc_state AS state (app_id, next_run_at)
    VALUES (NEW.app_id, pg_catalog.now() + interval '7 days 1 hour')
    ON CONFLICT (app_id) DO UPDATE
    SET next_run_at = LEAST(state.next_run_at, EXCLUDED.next_run_at);
  END IF;

  IF EXISTS (SELECT 1 FROM public.version_files AS vf WHERE vf.app_version_id = NEW.id) THEN
    INSERT INTO public.delta_version_prune_queue (app_version_id, app_id, prune_after)
    VALUES (NEW.id, NEW.app_id, COALESCE(NEW.deleted_at, NEW.updated_at, pg_catalog.now()) + interval '7 days')
    ON CONFLICT (app_version_id) DO UPDATE
    SET app_id = EXCLUDED.app_id,
        prune_after = EXCLUDED.prune_after;
  END IF;

  RETURN NULL;
END;
$$;

ALTER FUNCTION public.delta_gc_schedule_after_delete() OWNER TO postgres;

DROP TRIGGER IF EXISTS delta_gc_schedule_after_delete ON public.app_versions;
CREATE TRIGGER delta_gc_schedule_after_delete
AFTER UPDATE OF deleted, deleted_at ON public.app_versions
FOR EACH ROW
WHEN (NEW.deleted)
EXECUTE FUNCTION public.delta_gc_schedule_after_delete();

-- Catch version_files rows inserted for an already-deleted version (e.g. tests
-- or late legacy conversions). Normal live uploads (av.deleted = false) do one
-- PK lookup and zero writes.
CREATE OR REPLACE FUNCTION public.delta_enqueue_deleted_version_files_prune()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.delta_version_prune_queue (app_version_id, app_id, prune_after)
  SELECT
    n.app_version_id,
    av.app_id,
    COALESCE(av.deleted_at, av.updated_at, pg_catalog.now()) + interval '7 days'
  FROM new_rows AS n
  INNER JOIN public.app_versions AS av ON av.id = n.app_version_id
  WHERE av.deleted = true
  ON CONFLICT (app_version_id) DO UPDATE
  SET app_id = EXCLUDED.app_id,
      prune_after = EXCLUDED.prune_after;

  RETURN NULL;
END;
$$;

ALTER FUNCTION public.delta_enqueue_deleted_version_files_prune() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.delta_enqueue_deleted_version_files_prune() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS delta_enqueue_deleted_version_files_prune ON public.version_files;
CREATE TRIGGER delta_enqueue_deleted_version_files_prune
AFTER INSERT ON public.version_files
REFERENCING NEW TABLE AS new_rows
FOR EACH STATEMENT EXECUTE FUNCTION public.delta_enqueue_deleted_version_files_prune();

-- Remove restored versions from delta_version_prune_queue while preserving
-- existing manifest counter and size-lookup restore logic.
CREATE OR REPLACE FUNCTION public.delta_restore_version_manifest_count()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  DELETE FROM public.delta_version_prune_queue
  WHERE app_version_id = NEW.id;

  SELECT pg_catalog.cardinality(vf.file_ids) INTO v_count
  FROM public.version_files AS vf
  WHERE vf.app_version_id = NEW.id;
  IF COALESCE(v_count, 0) > 0 AND COALESCE(NEW.manifest_count, 0) = 0 THEN
    NEW.manifest_count := v_count;
    UPDATE public.apps
    SET manifest_bundle_count = manifest_bundle_count + 1, updated_at = pg_catalog.now()
    WHERE app_id = NEW.app_id;
  END IF;
  -- Deleted versions queue no size lookups when converted: a restored one
  -- queues them for its files that are still unsized.
  PERFORM pgmq.send('on_manifest_create', pg_catalog.jsonb_build_object(
    'function_name', 'on_manifest_create',
    'function_type', 'cloudflare',
    'payload', pg_catalog.jsonb_build_object(
      'old_record', NULL,
      'record', pg_catalog.jsonb_build_object('id', df.id, 'app_id', df.app_id,
        's3_path', public.delta_file_s3_path(df.s3_path, df.app_id, df.file_name, df.path_org, COALESCE(df.path_session, ds.session), df.path_sha),
        'file_size', df.file_size, 'entry_key', pg_catalog.encode(df.entry_key, 'hex')),
      'type', 'INSERT',
      'table', 'delta_files',
      'schema', 'public'
    )
  ))
  FROM public.delta_files AS df
  LEFT JOIN public.delta_sessions AS ds ON ds.id = df.path_session_id
  WHERE df.file_size = 0
    AND df.id IN (
      SELECT pg_catalog.unnest(vf.file_ids)
      FROM public.version_files AS vf
      WHERE vf.app_version_id = NEW.id
    );
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.delta_restore_version_manifest_count() OWNER TO postgres;

-- One-time backfill of existing soft-deleted version_files rows (~25k rows).
INSERT INTO public.delta_version_prune_queue (app_version_id, app_id, prune_after)
SELECT
  vf.app_version_id,
  av.app_id,
  COALESCE(av.deleted_at, av.updated_at, '-infinity'::timestamptz) + interval '7 days'
FROM public.version_files AS vf
INNER JOIN public.app_versions AS av ON av.id = vf.app_version_id
WHERE av.deleted = true
ON CONFLICT (app_version_id) DO NOTHING;

-- Bounded per-app pruner:
--   1. Picks one due app from delta_version_prune_queue, skipping apps with an
--      in-progress upload (and deferring their queue rows so they never block
--      other apps).
--   2. Takes the non-blocking exclusive per-app delta_gc advisory lock so no
--      upload or R2 GC delete decision can race with it, then re-checks
--      delta_app_has_upload_in_progress().
--   3. Deletes up to p_max_versions expired version_files rows for that app
--      (capped by p_max_files total file_ids, always allowing at least 1
--      version so large bundles still make progress).
--   4. Finds newly-unreferenced delta_files IDs with a single GIN overlap
--      probe, preserves their path_org in delta_gc_state.known_orgs, and
--      deletes unreferenced rows older than 1 hour for that app.
CREATE OR REPLACE FUNCTION public.delta_prune_expired_versions(
  p_max_versions integer DEFAULT 15,
  p_max_files integer DEFAULT 6000
)
RETURNS TABLE (versions_pruned integer, files_pruned integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_max_versions integer := GREATEST(COALESCE(p_max_versions, 15), 1);
  v_max_files integer := GREATEST(COALESCE(p_max_files, 6000), 1);
  v_candidate_app character varying;
  v_app_id character varying;
  v_version_ids bigint[];
  v_candidate_ids bigint[];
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
    -- Single GIN overlap check across all remaining version_files rows,
    -- joining back to candidates immediately so hash memory stays bounded.
    WITH candidates (id) AS (
      SELECT x.id FROM pg_catalog.unnest(v_candidate_ids) AS x (id)
    ),
    still_ref AS (
      SELECT DISTINCT u.id
      FROM public.version_files AS vf
      CROSS JOIN LATERAL pg_catalog.unnest(vf.file_ids) AS u (id)
      INNER JOIN candidates AS c ON c.id = u.id
      WHERE vf.file_ids && v_candidate_ids
    )
    SELECT ARRAY(
      SELECT c.id
      FROM candidates AS c
      WHERE NOT EXISTS (SELECT 1 FROM still_ref AS s WHERE s.id = c.id)
    )
    INTO v_unreferenced_ids;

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

INSERT INTO public.cron_tasks (name, description, task_type, target, second_interval, minute_interval, enabled)
VALUES (
  'delta_prune_expired_versions',
  'Prune expired soft-deleted version_files (>7d) and unreferenced delta_files in bounded per-app batches',
  'function',
  'public.delta_prune_expired_versions(15, 6000)',
  10,
  NULL,
  true
)
ON CONFLICT (name) DO UPDATE
SET description = EXCLUDED.description,
    task_type = EXCLUDED.task_type,
    target = EXCLUDED.target,
    second_interval = EXCLUDED.second_interval,
    minute_interval = EXCLUDED.minute_interval,
    enabled = EXCLUDED.enabled;

-- ---------------------------------------------------------------------------
-- 3. Disable obsolete hourly full-table scan on audit_logs
-- ---------------------------------------------------------------------------
-- The audit trigger has skipped updated_at-only and stats bookkeeping updates
-- since PR #2905 (Aug 2026), and audit_logs only retains 30 days. Keeping the
-- function intact for manual/test calls while disabling its hourly :15 cron
-- prevents a 778 MB full scan from polluting shared_buffers and OS page cache
-- every hour.
UPDATE public.cron_tasks
SET enabled = false
WHERE name = 'cleanup_audit_logs_bookkeeping_noise';
