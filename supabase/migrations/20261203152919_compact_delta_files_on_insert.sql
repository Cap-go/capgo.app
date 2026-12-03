-- Store new delta_files rows compact, and stop representation-only rewrites
-- from invalidating plugin manifests.
--
-- Since the rollout of 20261028133535_slim_delta_files and
-- 20261029015108_delta_sessions, writers insert text and two 10-second cron
-- tasks rewrite every new row afterwards (delta_files_compact, then the
-- session move). Production measured 27M delta_files updates for 12M inserts
-- in 36 days: each rewrite is a new heap tuple, four index entries and
-- full-page images on the largest table, is decoded for the Google logical
-- replica, and fired the AFTER UPDATE invalidation below, which rebuilt the
-- manifest of every version referencing the row.
--
-- 1. delta_files_compact_on_insert stores a row in its compact form when both
--    rollout switches are on (every reader decodes it, and the cron tasks
--    produce the same columns ten minutes later). The rules are those of
--    delta_files_compact: a path is only compacted when the rebuilt value
--    equals the stored one, a hash only when it is lower-case hex. Any other
--    shape keeps its text. Rows written while a switch is off, or already
--    carrying compact columns, are left to the existing cron tasks, which
--    stay as the catch-up path and now find nothing to rewrite.
-- 2. enqueue_plugin_state_sync compares the values a manifest serves (name,
--    size, rebuilt path and hash) instead of the stored columns, so a
--    compaction or session move no longer queues a manifest rebuild. A real
--    change (file_size filled in, a different path or hash) still does.
-- 3. delta_files_compact creates the sessions of its batch before it locks
--    file rows, the order delta_sessions_attach and the insert trigger use,
--    so an upload and the catch-up task cannot deadlock on a new session.
--
-- Cost: per inserted row, one private.settings lookup, one anchored regular
-- expression and, for session uploads, one delta_sessions primary-key or
-- unique-index lookup. That replaces two later updates of the same row.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.delta_files_compact_on_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_org_text text;
  v_prefix text;
  v_rest text;
  v_head text[];
  v_org uuid;
  v_session bytea;
  v_sha bytea;
  v_session_id integer;
BEGIN
  -- Already compact (tests, backfills) or not yet allowed: keep the row as
  -- written; delta_files_compact / delta_sessions_move handle it later.
  IF NEW.path_sha IS NOT NULL OR NEW.file_hash_bin IS NOT NULL
    OR NEW.path_session IS NOT NULL OR NEW.path_session_id IS NOT NULL THEN
    RETURN NEW;
  END IF;
  -- Same truth table as delta_storage_setting(name, false), read in one
  -- lookup and without its exception block (a subtransaction per call).
  IF (
    SELECT pg_catalog.count(*)
    FROM private.settings AS s
    WHERE s.name IN ('CAPGO_DELTA_FILES_COMPACT_ENABLED', 'CAPGO_DELTA_SESSIONS_ENABLED')
      AND pg_catalog.lower(pg_catalog.btrim(s.value)) IN ('true', 'on', '1')
  ) <> 2 THEN
    RETURN NEW;
  END IF;

  -- '<prefix>[<session>/]<sha>_<file_name>' with
  -- prefix = 'orgs/<org>/apps/<app_id>/delta/', as in delta_files_compact.
  v_org_text := pg_catalog.substr(NEW.s3_path, 6, 36);
  v_prefix := 'orgs/' || v_org_text || '/apps/' || NEW.app_id || '/delta/';
  IF v_org_text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    AND pg_catalog.starts_with(NEW.s3_path, v_prefix) THEN
    v_rest := pg_catalog.substr(NEW.s3_path, pg_catalog.length(v_prefix) + 1);
    IF pg_catalog.length(v_rest) > pg_catalog.length(NEW.file_name) + 1
      AND pg_catalog.right(v_rest, pg_catalog.length(NEW.file_name) + 1) = '_' || NEW.file_name THEN
      v_head := pg_catalog.regexp_match(
        pg_catalog.left(v_rest, pg_catalog.length(v_rest) - pg_catalog.length(NEW.file_name) - 1),
        '^(?:((?:[0-9a-f]{2})+)/)?([0-9a-f]{64})$'
      );
    END IF;
  END IF;

  IF v_head IS NOT NULL THEN
    v_org := v_org_text::uuid;
    v_session := pg_catalog.decode(v_head[1], 'hex');
    v_sha := pg_catalog.decode(v_head[2], 'hex');
    IF public.delta_file_s3_path('', NEW.app_id, NEW.file_name, v_org, v_session, v_sha) = NEW.s3_path THEN
      IF v_session IS NOT NULL THEN
        -- Same rows as delta_sessions_attach: one row per (app_id, session).
        SELECT ds.id INTO v_session_id
        FROM public.delta_sessions AS ds
        WHERE ds.app_id = NEW.app_id AND ds.session = v_session;
        IF v_session_id IS NULL THEN
          INSERT INTO public.delta_sessions (app_id, session)
          VALUES (NEW.app_id, v_session)
          ON CONFLICT (app_id, session) DO NOTHING
          RETURNING id INTO v_session_id;
        END IF;
        IF v_session_id IS NULL THEN
          -- A concurrent upload of the same session committed first.
          SELECT ds.id INTO v_session_id
          FROM public.delta_sessions AS ds
          WHERE ds.app_id = NEW.app_id AND ds.session = v_session;
        END IF;
      END IF;

      IF v_session IS NULL OR v_session_id IS NOT NULL THEN
        NEW.s3_path := '';
        NEW.path_org := v_org;
        NEW.path_sha := v_sha;
        NEW.path_session_id := v_session_id;
      END IF;
    END IF;
  END IF;

  IF NEW.file_hash ~ '^(?:[0-9a-f]{2})+$' THEN
    NEW.file_hash_bin := pg_catalog.decode(NEW.file_hash, 'hex');
    NEW.file_hash := '';
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.delta_files_compact_on_insert() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.delta_files_compact_on_insert() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS delta_files_compact_on_insert ON public.delta_files;
CREATE TRIGGER delta_files_compact_on_insert
BEFORE INSERT ON public.delta_files
FOR EACH ROW EXECUTE FUNCTION public.delta_files_compact_on_insert();

CREATE OR REPLACE FUNCTION public.enqueue_plugin_state_sync()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_full_ids text[];
  v_app_ids text[];
  v_device_apps text[];
  v_device_refs text[];
  v_version_apps text[];
  v_version_refs text[];
  v_manifest_apps text[];
  v_manifest_refs text[];
  v_policy_count integer := 0;
BEGIN
  IF TG_TABLE_NAME = 'apps' THEN
    IF TG_OP = 'INSERT' THEN
      INSERT INTO public.serving_policy_sync_pending(app_id)
      SELECT n.app_id FROM new_rows n;
      GET DIAGNOSTICS v_policy_count = ROW_COUNT;
    ELSIF TG_OP = 'UPDATE' THEN
      INSERT INTO public.serving_policy_sync_pending(app_id)
      SELECT n.app_id FROM old_rows o JOIN new_rows n ON n.id = o.id
      WHERE (o.app_id, o.serving_regions, o.serving_region_mode)
        IS DISTINCT FROM (n.app_id, n.serving_regions, n.serving_region_mode);
      GET DIAGNOSTICS v_policy_count = ROW_COUNT;
    END IF;
    IF v_policy_count > 0 AND pg_catalog.current_setting('capgo.plugin_state_wake_sent', true) IS DISTINCT FROM 'on' THEN
      PERFORM pg_catalog.set_config('capgo.plugin_state_wake_sent', 'on', true);
      BEGIN
        PERFORM public.wake_plugin_state_sync();
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'serving policy sync wake failed: %', SQLERRM;
      END;
    END IF;
  END IF;
  IF NOT public.plugin_state_sync_enabled() THEN
    RETURN NULL;
  END IF;

  IF TG_TABLE_NAME = 'apps' THEN
    IF TG_OP = 'INSERT' THEN
      SELECT pg_catalog.array_agg(DISTINCT n.app_id::text) INTO v_full_ids FROM new_rows n;
    ELSIF TG_OP = 'DELETE' THEN
      SELECT pg_catalog.array_agg(DISTINCT o.app_id::text) INTO v_app_ids FROM old_rows o;
    ELSE
      SELECT pg_catalog.array_agg(DISTINCT changed.app_id) INTO v_app_ids
      FROM old_rows o JOIN new_rows n ON n.id = o.id
      CROSS JOIN LATERAL (VALUES (o.app_id::text), (n.app_id::text)) AS changed (app_id)
      WHERE (o.app_id, o.owner_org, o.channel_device_count, o.manifest_bundle_count, o.rollout_channel_count,
             o.rollout_paused_version_names, o.expose_metadata, o.allow_device_custom_id, o.serving_regions, o.serving_region_mode,
             o.block_provider_infra_requests, o.device_data_collection)
        IS DISTINCT FROM
            (n.app_id, n.owner_org, n.channel_device_count, n.manifest_bundle_count, n.rollout_channel_count,
             n.rollout_paused_version_names, n.expose_metadata, n.allow_device_custom_id, n.serving_regions, n.serving_region_mode,
             n.block_provider_infra_requests, n.device_data_collection);
    END IF;
  ELSIF TG_TABLE_NAME = 'channels' THEN
    IF TG_OP = 'INSERT' THEN
      SELECT pg_catalog.array_agg(DISTINCT n.app_id::text) INTO v_app_ids FROM new_rows n;
    ELSIF TG_OP = 'DELETE' THEN
      SELECT pg_catalog.array_agg(DISTINCT o.app_id::text) INTO v_app_ids FROM old_rows o;
    ELSE
      SELECT pg_catalog.array_agg(DISTINCT changed.app_id) INTO v_app_ids
      FROM (
        SELECT o.app_id::text AS app_id, n.app_id::text AS new_app_id
        FROM old_rows o JOIN new_rows n ON n.id = o.id
        WHERE (o.app_id, o.name, o.version, o.public, o.allow_device_self_set, o.allow_emulator,
               o.allow_device, o.allow_dev, o.allow_prod, o.disable_auto_update_under_native,
               o.disable_auto_update, o.ios, o.android, o.electron, o.update_package,
               o.rollout_version, o.rollout_percentage_bps, o.rollout_enabled, o.rollout_id,
               o.rollout_paused_at, o.rollout_pause_reason, o.rollout_cache_ttl_seconds, o.paused_at,
               o.owner_org)
          IS DISTINCT FROM
              (n.app_id, n.name, n.version, n.public, n.allow_device_self_set, n.allow_emulator,
               n.allow_device, n.allow_dev, n.allow_prod, n.disable_auto_update_under_native,
               n.disable_auto_update, n.ios, n.android, n.electron, n.update_package,
               n.rollout_version, n.rollout_percentage_bps, n.rollout_enabled, n.rollout_id,
               n.rollout_paused_at, n.rollout_pause_reason, n.rollout_cache_ttl_seconds, n.paused_at,
               n.owner_org)
      ) AS moved
      CROSS JOIN LATERAL (VALUES (moved.app_id), (moved.new_app_id)) AS changed (app_id);
    END IF;
  ELSIF TG_TABLE_NAME = 'app_versions' THEN
    IF TG_OP = 'INSERT' THEN
      SELECT pg_catalog.array_agg(n.app_id::text), pg_catalog.array_agg(n.name::text)
      INTO v_version_apps, v_version_refs
      FROM new_rows n;
    ELSIF TG_OP = 'DELETE' THEN
      SELECT pg_catalog.array_agg(o.app_id::text), pg_catalog.array_agg(o.name::text)
      INTO v_version_apps, v_version_refs
      FROM old_rows o;
      SELECT pg_catalog.array_agg(o.app_id::text), pg_catalog.array_agg(o.id::text)
      INTO v_manifest_apps, v_manifest_refs
      FROM old_rows o;
    ELSE
      -- Bundle-name lookups: identity, owner or deleted flag changed.
      SELECT pg_catalog.array_agg(named.app_id), pg_catalog.array_agg(named.name)
      INTO v_version_apps, v_version_refs
      FROM (
        SELECT o.app_id::text AS app_id, o.name::text AS name, n.app_id::text AS new_app_id, n.name::text AS new_name
        FROM old_rows o JOIN new_rows n ON n.id = o.id
        WHERE (o.app_id, o.name, o.owner_org, o.deleted) IS DISTINCT FROM (n.app_id, n.name, n.owner_org, n.deleted)
      ) AS renamed
      CROSS JOIN LATERAL (VALUES (renamed.app_id, renamed.name), (renamed.new_app_id, renamed.new_name)) AS named (app_id, name);
      -- Manifest documents carry the bundle's app and deleted flag.
      SELECT pg_catalog.array_agg(n.app_id::text), pg_catalog.array_agg(n.id::text)
      INTO v_manifest_apps, v_manifest_refs
      FROM old_rows o JOIN new_rows n ON n.id = o.id
      WHERE (o.app_id, o.deleted, o.manifest_count) IS DISTINCT FROM (n.app_id, n.deleted, n.manifest_count);
      -- App documents embed the bundles their channels serve.
      SELECT pg_catalog.array_agg(DISTINCT served.app_id) INTO v_app_ids
      FROM (
        SELECT o.app_id::text AS app_id, n.app_id::text AS new_app_id
        FROM old_rows o JOIN new_rows n ON n.id = o.id
        WHERE EXISTS (
          SELECT 1 FROM public.channels c WHERE c.version = n.id OR c.rollout_version = n.id
        )
          AND (o.app_id, o.name, o.checksum, o.session_key, o.key_id, o.storage_provider, o.external_url,
               o.min_update_version, o.manifest_count, o.r2_path, o.deleted, o.deleted_at,
               o.link, o.comment)
          IS DISTINCT FROM
              (n.app_id, n.name, n.checksum, n.session_key, n.key_id, n.storage_provider, n.external_url,
               n.min_update_version, n.manifest_count, n.r2_path, n.deleted, n.deleted_at,
               n.link, n.comment)
      ) AS changed
      CROSS JOIN LATERAL (VALUES (changed.app_id), (changed.new_app_id)) AS served (app_id);
    END IF;
  ELSIF TG_TABLE_NAME = 'orgs' THEN
    SELECT pg_catalog.array_agg(DISTINCT a.app_id::text) INTO v_app_ids
    FROM old_rows o
    JOIN new_rows n ON n.id = o.id
    JOIN public.apps a ON a.owner_org = n.id
    WHERE (o.customer_id, o.has_usage_credits, o.management_email, o.created_by)
      IS DISTINCT FROM
          (n.customer_id, n.has_usage_credits, n.management_email, n.created_by);
  ELSIF TG_TABLE_NAME = 'stripe_info' THEN
    IF TG_OP = 'INSERT' THEN
      SELECT pg_catalog.array_agg(DISTINCT a.app_id::text) INTO v_app_ids
      FROM new_rows s
      JOIN public.orgs org ON org.customer_id = s.customer_id
      JOIN public.apps a ON a.owner_org = org.id;
    ELSIF TG_OP = 'DELETE' THEN
      SELECT pg_catalog.array_agg(DISTINCT a.app_id::text) INTO v_app_ids
      FROM old_rows s
      JOIN public.orgs org ON org.customer_id = s.customer_id
      JOIN public.apps a ON a.owner_org = org.id;
    ELSE
      SELECT pg_catalog.array_agg(DISTINCT a.app_id::text) INTO v_app_ids
      FROM (
        SELECT o.customer_id AS old_customer_id, n.customer_id AS new_customer_id
        FROM old_rows o JOIN new_rows n ON n.id = o.id
        WHERE (o.customer_id, o.status, o.trial_at, o.mau_exceeded, o.bandwidth_exceeded, o.storage_exceeded)
          IS DISTINCT FROM
              (n.customer_id, n.status, n.trial_at, n.mau_exceeded, n.bandwidth_exceeded, n.storage_exceeded)
      ) AS changed
      CROSS JOIN LATERAL (VALUES (changed.old_customer_id), (changed.new_customer_id)) AS customers (customer_id)
      JOIN public.orgs org ON org.customer_id = customers.customer_id
      JOIN public.apps a ON a.owner_org = org.id;
    END IF;
  ELSIF TG_TABLE_NAME = 'channel_devices' THEN
    IF TG_OP = 'INSERT' THEN
      SELECT pg_catalog.array_agg(n.app_id::text), pg_catalog.array_agg(n.device_id::text)
      INTO v_device_apps, v_device_refs
      FROM new_rows n;
    ELSIF TG_OP = 'DELETE' THEN
      SELECT pg_catalog.array_agg(o.app_id::text), pg_catalog.array_agg(o.device_id::text)
      INTO v_device_apps, v_device_refs
      FROM old_rows o;
    ELSE
      SELECT pg_catalog.array_agg(devices.app_id), pg_catalog.array_agg(devices.device_id)
      INTO v_device_apps, v_device_refs
      FROM (
        SELECT o.app_id::text AS app_id, o.device_id::text AS device_id, n.app_id::text AS new_app_id, n.device_id::text AS new_device_id
        FROM old_rows o JOIN new_rows n ON n.id = o.id
        WHERE (o.app_id, o.device_id, o.channel_id) IS DISTINCT FROM (n.app_id, n.device_id, n.channel_id)
      ) AS changed
      CROSS JOIN LATERAL (VALUES (changed.app_id, changed.device_id), (changed.new_app_id, changed.new_device_id)) AS devices (app_id, device_id);
    END IF;
  ELSIF TG_TABLE_NAME = 'version_files' THEN
    IF TG_OP = 'DELETE' THEN
      SELECT pg_catalog.array_agg(av.app_id::text), pg_catalog.array_agg(o.app_version_id::text)
      INTO v_manifest_apps, v_manifest_refs
      FROM old_rows o JOIN public.app_versions av ON av.id = o.app_version_id;
    ELSIF TG_OP = 'INSERT' THEN
      SELECT pg_catalog.array_agg(av.app_id::text), pg_catalog.array_agg(n.app_version_id::text)
      INTO v_manifest_apps, v_manifest_refs
      FROM new_rows n JOIN public.app_versions av ON av.id = n.app_version_id;
    ELSE
      SELECT pg_catalog.array_agg(av.app_id::text), pg_catalog.array_agg(av.id::text)
      INTO v_manifest_apps, v_manifest_refs
      FROM (SELECT app_version_id FROM old_rows UNION SELECT app_version_id FROM new_rows) changed
      JOIN public.app_versions av ON av.id = changed.app_version_id;
    END IF;
  ELSIF TG_TABLE_NAME = 'delta_files' THEN
    -- Entries can be shared by different apps. Resolve their actual owning
    -- manifests through the GIN index, never through delta_files.app_id.
    -- Maintenance writers must batch their updates, as for the write itself;
    -- large statements must not silently skip invalidating live manifests.
    IF TG_OP = 'INSERT' THEN
      SELECT pg_catalog.array_agg(av.app_id::text), pg_catalog.array_agg(av.id::text)
      INTO v_manifest_apps, v_manifest_refs
      FROM public.version_files vf
      JOIN public.app_versions av ON av.id = vf.app_version_id
      WHERE vf.file_ids && (SELECT pg_catalog.array_agg(n.id) FROM new_rows n);
    ELSIF TG_OP = 'DELETE' THEN
      SELECT pg_catalog.array_agg(av.app_id::text), pg_catalog.array_agg(av.id::text)
      INTO v_manifest_apps, v_manifest_refs
      FROM public.version_files vf
      JOIN public.app_versions av ON av.id = vf.app_version_id
      WHERE vf.file_ids && (SELECT pg_catalog.array_agg(o.id) FROM old_rows o);
    ELSE
      SELECT pg_catalog.array_agg(av.app_id::text), pg_catalog.array_agg(av.id::text)
      INTO v_manifest_apps, v_manifest_refs
      FROM public.version_files vf
      JOIN public.app_versions av ON av.id = vf.app_version_id
      WHERE vf.file_ids && (
        -- Compare what a manifest serves (name, size, rebuilt path and hash),
        -- not how the row stores it: compaction and the session move rewrite
        -- the columns of every new row without changing any published value.
        SELECT pg_catalog.array_agg(n.id)
        FROM old_rows o
        JOIN new_rows n ON n.id = o.id
        LEFT JOIN public.delta_sessions os ON os.id = o.path_session_id
        LEFT JOIN public.delta_sessions ns ON ns.id = n.path_session_id
        WHERE (o.file_size, o.file_name,
               public.delta_file_hash(o.file_hash, o.file_hash_bin),
               public.delta_file_s3_path(o.s3_path, o.app_id, o.file_name, o.path_org,
                 COALESCE(o.path_session, os.session), o.path_sha))
          IS DISTINCT FROM
              (n.file_size, n.file_name,
               public.delta_file_hash(n.file_hash, n.file_hash_bin),
               public.delta_file_s3_path(n.s3_path, n.app_id, n.file_name, n.path_org,
                 COALESCE(n.path_session, ns.session), n.path_sha))
      );
    END IF;
  END IF;

  IF v_full_ids IS NOT NULL THEN
    PERFORM public.notify_plugin_state_sync('full', v_full_ids);
  END IF;
  IF v_app_ids IS NOT NULL THEN
    PERFORM public.notify_plugin_state_sync('app', v_app_ids);
  END IF;
  IF v_device_apps IS NOT NULL THEN
    PERFORM public.notify_plugin_state_sync('device', v_device_apps, v_device_refs);
  END IF;
  IF v_version_apps IS NOT NULL THEN
    PERFORM public.notify_plugin_state_sync('version', v_version_apps, v_version_refs);
  END IF;
  IF v_manifest_apps IS NOT NULL THEN
    PERFORM public.notify_plugin_state_sync('manifest', v_manifest_apps, v_manifest_refs);
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'enqueue_plugin_state_sync failed on %: %', TG_TABLE_NAME, SQLERRM;
  RETURN NULL;
END;
$$;

ALTER FUNCTION public.enqueue_plugin_state_sync() OWNER TO postgres;

CREATE OR REPLACE FUNCTION public.delta_files_compact(
    p_batch_size integer DEFAULT 2000
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cursor bigint;
  v_ids bigint[];
  v_updated integer := 0;
  v_sessions_enabled boolean;
BEGIN
  IF NOT public.delta_storage_setting('CAPGO_DELTA_FILES_COMPACT_ENABLED', false) THEN
    RETURN 0;
  END IF;

  INSERT INTO public.backfill_progress (job_name, scope_key, cutover_at, last_processed_id)
  VALUES ('delta_files_compact', 'all', now(), 0)
  ON CONFLICT (job_name, scope_key) DO NOTHING;

  -- One run at a time.
  SELECT bp.last_processed_id INTO v_cursor
  FROM public.backfill_progress AS bp
  WHERE bp.job_name = 'delta_files_compact' AND bp.scope_key = 'all'
  FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    RETURN 0;
  END IF;

  WITH candidates AS MATERIALIZED (
    SELECT df.id, df.created_at
    FROM public.delta_files AS df
    WHERE df.id > COALESCE(v_cursor, 0)
    ORDER BY df.id
    LIMIT GREATEST(COALESCE(p_batch_size, 2000), 1)
  )
  SELECT pg_catalog.array_agg(c.id ORDER BY c.id) INTO v_ids
  FROM candidates AS c
  WHERE c.id < COALESCE(
    (SELECT pg_catalog.min(young.id) FROM candidates AS young WHERE young.created_at > now() - interval '10 minutes'),
    9223372036854775807
  );
  IF v_ids IS NULL THEN
    RETURN 0;
  END IF;

  v_sessions_enabled := public.delta_storage_setting('CAPGO_DELTA_SESSIONS_ENABLED', false);
  IF NOT v_sessions_enabled THEN
    -- The session mover may already have passed these un-compacted rows.
    -- Rewind before locking file rows, matching the mover's lock order.
    -- Each retry still scans only its bounded primary-key batch.
    INSERT INTO public.backfill_progress AS bp (job_name, scope_key, cutover_at, last_processed_id)
    VALUES ('delta_sessions_move', 'all', now(), LEAST(0::bigint, v_ids[1] - 1))
    ON CONFLICT (job_name, scope_key) DO UPDATE
    SET last_processed_id = LEAST(bp.last_processed_id, v_ids[1] - 1), updated_at = now();
  END IF;

  IF v_sessions_enabled THEN
    -- Sessions before file rows, as in delta_sessions_attach and
    -- delta_files_compact_on_insert: an upload holding a new, uncommitted
    -- session key must never wait on a file row this task already locked
    -- while this task waits on that key. A session of a row that later
    -- fails the exact path check stays unused, like any other session row.
    INSERT INTO public.delta_sessions (app_id, session)
    SELECT DISTINCT candidate.app_id, pg_catalog.decode(candidate.m[1], 'hex')
    FROM (
      SELECT df.app_id, pg_catalog.regexp_match(
        pg_catalog.substr(df.s3_path, pg_catalog.length(prefixed.prefix) + 1),
        '^((?:[0-9a-f]{2})+)/[0-9a-f]{64}_'
      ) AS m
      FROM public.delta_files AS df
      CROSS JOIN LATERAL (
        SELECT 'orgs/' || pg_catalog.substr(df.s3_path, 6, 36) || '/apps/' || df.app_id || '/delta/' AS prefix
      ) AS prefixed
      WHERE df.id = ANY (v_ids)
        AND df.path_sha IS NULL
        AND pg_catalog.substr(df.s3_path, 6, 36) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND pg_catalog.starts_with(df.s3_path, prefixed.prefix)
    ) AS candidate
    WHERE candidate.m IS NOT NULL
    ORDER BY 1, 2
    ON CONFLICT (app_id, session) DO NOTHING;
  END IF;

  WITH prefixed AS (
    SELECT
      df.id,
      df.s3_path,
      df.file_hash,
      df.app_id,
      df.file_name,
      pg_catalog.substr(df.s3_path, 6, 36) AS org_text,
      'orgs/' || pg_catalog.substr(df.s3_path, 6, 36) || '/apps/' || df.app_id || '/delta/' AS prefix
    FROM public.delta_files AS df
    WHERE df.id = ANY (v_ids)
      AND (df.path_sha IS NULL OR df.file_hash_bin IS NULL)
  ),
  -- '<prefix>[<session>/]<sha>_<file_name>': the head before '_<file_name>'
  -- must be an optional hex session and a 64-character hex sha.
  split AS (
    SELECT
      prefixed.*,
      head.m[1] AS session_hex,
      head.m[2] AS sha_hex
    FROM prefixed
    LEFT JOIN LATERAL (
      SELECT pg_catalog.regexp_match(
        pg_catalog.left(rest.value, pg_catalog.length(rest.value) - pg_catalog.length(prefixed.file_name) - 1),
        '^(?:((?:[0-9a-f]{2})+)/)?([0-9a-f]{64})$'
      ) AS m
      FROM (SELECT pg_catalog.substr(prefixed.s3_path, pg_catalog.length(prefixed.prefix) + 1) AS value) AS rest
      WHERE prefixed.org_text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND pg_catalog.starts_with(prefixed.s3_path, prefixed.prefix)
        AND pg_catalog.length(rest.value) > pg_catalog.length(prefixed.file_name) + 1
        AND pg_catalog.right(rest.value, pg_catalog.length(prefixed.file_name) + 1) = '_' || prefixed.file_name
    ) AS head ON true
  ),
  compact AS (
    SELECT
      s.id,
      parts.path_org,
      parts.path_session,
      parts.path_sha,
      parts.path_sha IS NOT NULL
        AND public.delta_file_s3_path('', s.app_id, s.file_name, parts.path_org, parts.path_session, parts.path_sha) = s.s3_path
        AS path_ok,
      hash.bin AS file_hash_bin,
      hash.bin IS NOT NULL AND pg_catalog.encode(hash.bin, 'hex') = s.file_hash AS hash_ok
    FROM split AS s
    CROSS JOIN LATERAL (
      SELECT
        CASE WHEN s.sha_hex IS NOT NULL THEN s.org_text::uuid END AS path_org,
        CASE WHEN s.sha_hex IS NOT NULL THEN pg_catalog.decode(s.session_hex, 'hex') END AS path_session,
        CASE WHEN s.sha_hex IS NOT NULL THEN pg_catalog.decode(s.sha_hex, 'hex') END AS path_sha
    ) AS parts
    CROSS JOIN LATERAL (
      SELECT CASE WHEN s.file_hash ~ '^(?:[0-9a-f]{2})+$' THEN pg_catalog.decode(s.file_hash, 'hex') END AS bin
    ) AS hash
  )
  UPDATE public.delta_files AS df
  SET
    s3_path = CASE WHEN compact.path_ok THEN '' ELSE df.s3_path END,
    path_org = CASE WHEN compact.path_ok THEN compact.path_org ELSE df.path_org END,
    path_session = CASE WHEN compact.path_ok THEN compact.path_session ELSE df.path_session END,
    path_sha = CASE WHEN compact.path_ok THEN compact.path_sha ELSE df.path_sha END,
    file_hash = CASE WHEN compact.hash_ok THEN '' ELSE df.file_hash END,
    file_hash_bin = CASE WHEN compact.hash_ok THEN compact.file_hash_bin ELSE df.file_hash_bin END
  FROM compact
  WHERE df.id = compact.id
    AND ((compact.path_ok AND df.path_sha IS NULL) OR (compact.hash_ok AND df.file_hash_bin IS NULL));
  GET DIAGNOSTICS v_updated = ROW_COUNT;

  IF v_sessions_enabled THEN
    PERFORM public.delta_sessions_attach(v_ids);
  END IF;

  UPDATE public.backfill_progress
  SET last_processed_id = v_ids[pg_catalog.cardinality(v_ids)], updated_at = now()
  WHERE job_name = 'delta_files_compact' AND scope_key = 'all';

  RETURN v_updated;
END;
$$;


ALTER FUNCTION public.delta_files_compact(integer) OWNER TO postgres;
