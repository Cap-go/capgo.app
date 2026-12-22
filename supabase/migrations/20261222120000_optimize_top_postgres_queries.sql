-- Optimize the top 10 production Postgres queries from PlanetScale Insights.
--
-- Companion zero-downtime index script for large production tables:
--   scripts/ops/top_queries_concurrent_indexes.sql
-- On empty/small databases (local, CI), the indexes below build inline with a
-- 5s lock_timeout; on large production tables they emit a NOTICE and skip so
-- release deploys never block writes.

-- =============================================================================
-- Query #1: Fast SQL hash helpers & batch compaction support
-- =============================================================================

CREATE OR REPLACE FUNCTION public.delta_entry_key(
  p_s3_path text,
  p_file_name text,
  p_file_hash text
) RETURNS bytea
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO ''
AS $$
  SELECT pg_catalog.sha256(
    pg_catalog.convert_to(
      pg_catalog.json_build_array(p_s3_path, p_file_name, p_file_hash)::text,
      'UTF8'
    )
  )
$$;

-- Must stay PARALLEL RESTRICTED: PostgreSQL 17 parallel workers that hit
-- delta_canonical_path's EXCEPTION branch return later paths undecoded.
CREATE OR REPLACE FUNCTION public.delta_path_key(
  p_s3_path text
) RETURNS bytea
LANGUAGE sql
IMMUTABLE
PARALLEL RESTRICTED
SET search_path TO ''
AS $$
  SELECT CASE
    WHEN p_s3_path IS NULL THEN NULL::bytea
    WHEN pg_catalog.strpos(p_s3_path, '%') = 0
      THEN pg_catalog.sha256(pg_catalog.convert_to(p_s3_path, 'UTF8'))
    ELSE pg_catalog.sha256(pg_catalog.convert_to(public.delta_canonical_path(p_s3_path), 'UTF8'))
  END
$$;

CREATE OR REPLACE FUNCTION public.delta_files_compact_on_insert_enabled() RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT (
    SELECT pg_catalog.count(*)
    FROM private.settings AS s
    WHERE s.name IN ('CAPGO_DELTA_FILES_COMPACT_ENABLED', 'CAPGO_DELTA_SESSIONS_ENABLED')
      AND pg_catalog.lower(pg_catalog.btrim(s.value)) IN ('true', 'on', '1')
  ) = 2
$$;

ALTER FUNCTION public.delta_files_compact_on_insert_enabled() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.delta_files_compact_on_insert_enabled() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.delta_files_compact_on_insert_enabled() TO service_role;

-- Brand-new delta_files sequence IDs cannot already exist in version_files;
-- insertVersionFiles runs afterward and fires plugin_state_sync_version_files_ins.
DROP TRIGGER IF EXISTS plugin_state_sync_delta_files_ins ON public.delta_files;

-- Keep trigger behavior identical except:
--  1. delta_files INSERT is a safe no-op if ever re-attached.
--  2. delta_files UPDATE short-circuits immediately when 0 rows were updated
--     (INSERT ... ON CONFLICT DO UPDATE fires statement-level AFTER UPDATE triggers even on 0 updates).
--  3. delta_files UPDATE skips already soft-deleted versions so sizing updates do not rebuild them.
CREATE OR REPLACE FUNCTION public.enqueue_plugin_state_sync() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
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
    IF TG_OP = 'INSERT' THEN
      RETURN NULL;
    ELSIF TG_OP = 'DELETE' THEN
      SELECT pg_catalog.array_agg(av.app_id::text), pg_catalog.array_agg(av.id::text)
      INTO v_manifest_apps, v_manifest_refs
      FROM public.version_files vf
      JOIN public.app_versions av ON av.id = vf.app_version_id
      WHERE vf.file_ids && (SELECT pg_catalog.array_agg(o.id) FROM old_rows o);
    ELSE
      IF NOT EXISTS (SELECT 1 FROM new_rows) THEN
        RETURN NULL;
      END IF;
      SELECT pg_catalog.array_agg(av.app_id::text), pg_catalog.array_agg(av.id::text)
      INTO v_manifest_apps, v_manifest_refs
      FROM public.version_files vf
      JOIN public.app_versions av ON av.id = vf.app_version_id
      WHERE NOT av.deleted
        AND vf.file_ids && (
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

-- =============================================================================
-- Queries #2 & #3: delta_gc_unreferenced_paths & batched delta_gc_claim_unsettled
-- =============================================================================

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
      WITH rem_ids (id) AS MATERIALIZED (
        SELECT pg_catalog.unnest(v_remaining_ids) AS id
      ),
      kept_vf (file_ids) AS MATERIALIZED (
        SELECT vf.file_ids
        FROM public.version_files AS vf
        INNER JOIN public.app_versions AS av ON av.id = vf.app_version_id
        WHERE vf.file_ids && v_remaining_ids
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

CREATE OR REPLACE FUNCTION public.delta_gc_claim_unsettled(
  p_limit integer DEFAULT 20
) RETURNS TABLE(path text, referenced boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT u.path
    FROM public.delta_gc_unsettled_deletes AS u
    WHERE u.recorded_at < now() - CASE u.checks
      WHEN 0 THEN interval '1 minute'
      WHEN 1 THEN interval '1 hour'
      ELSE interval '1 day'
    END
    ORDER BY u.recorded_at
    LIMIT GREATEST(COALESCE(p_limit, 20), 1)
    FOR UPDATE SKIP LOCKED
  ),
  claimed AS MATERIALIZED (
    -- Re-checked by a later run if this one does not settle it.
    UPDATE public.delta_gc_unsettled_deletes AS u
    SET recorded_at = now()
    FROM due
    WHERE u.path = due.path
    RETURNING u.path, u.app_id
  ),
  unreferenced AS MATERIALIZED (
    SELECT public.delta_gc_unreferenced_paths(
      ARRAY(SELECT c.path FROM claimed AS c)
    ) AS paths
  )
  -- An in-progress upload may already have skipped re-sending the object
  -- while its version_files row does not exist yet: treat it as referenced.
  -- A kept version's bundle zip at that key counts too.
  SELECT
    claimed.path,
    public.delta_app_has_upload_in_progress(claimed.app_id)
    OR NOT (claimed.path = ANY (unreferenced.paths))
    OR EXISTS (
      SELECT 1 FROM public.app_versions AS av
      WHERE av.app_id = claimed.app_id
        AND av.r2_path = claimed.path
        AND public.delta_version_keeps_files(av.deleted, av.deleted_at, av.updated_at)
    )
  FROM claimed
  CROSS JOIN unreferenced;
END;
$$;

-- =============================================================================
-- Query #7: Mark read-only auth/RBAC helpers STABLE + early-exit audit_log_trigger
-- =============================================================================

ALTER FUNCTION public.check_apikey_hashed_key_enforcement(public.apikeys) STABLE;
ALTER FUNCTION public.find_apikey_by_value(text) STABLE;
ALTER FUNCTION public.is_allowed_capgkey(text, text[]) STABLE;
ALTER FUNCTION public.is_allowed_capgkey(text, text[], character varying) STABLE;
ALTER FUNCTION public.rbac_check_permission(text, uuid, character varying, bigint) STABLE;
ALTER FUNCTION public.rbac_check_permission_direct(text, uuid, uuid, character varying, bigint, text) STABLE;
ALTER FUNCTION public.rbac_check_permission_request(text, uuid, character varying, bigint) STABLE;

CREATE OR REPLACE FUNCTION public.audit_log_trigger() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_old_record jsonb;
  v_new_record jsonb;
  v_changed_fields text[];
  v_org_id uuid;
  v_record_id text;
  v_user_id uuid;
  v_key text;
  v_api_key_text text;
  v_api_key public.apikeys%ROWTYPE;
  v_actor_type text := 'system';
  v_actor_user_id uuid;
  v_actor_user_email text;
  v_actor_apikey_id bigint;
  v_actor_apikey_name text;
  v_stats_refresh_fields constant text[] := ARRAY['stats_refresh_requested_at', 'stats_updated_at', 'updated_at'];
  v_background_counter_fields constant text[] := ARRAY['channel_device_count', 'manifest_bundle_count', 'updated_at'];
  v_onboarding_progress_fields constant text[] := ARRAY['onboarding', 'updated_at'];
  v_fat_app_version_fields constant text[] := ARRAY['manifest', 'native_packages'];
BEGIN
  -- Evaluate skip conditions before resolving actor identity so background
  -- updates never invoke find_apikey_by_value or query public.users.
  IF TG_OP = 'DELETE' THEN
    v_old_record := pg_catalog.to_jsonb(OLD);
    v_new_record := NULL;
  ELSIF TG_OP = 'INSERT' THEN
    v_old_record := NULL;
    v_new_record := pg_catalog.to_jsonb(NEW);
  ELSE
    v_old_record := pg_catalog.to_jsonb(OLD);
    v_new_record := pg_catalog.to_jsonb(NEW);

    IF TG_TABLE_NAME = 'app_versions'
      AND (
        v_old_record
          - 'manifest'
          - 'updated_at'
          - 'manifest_count'
          - 'storage_provider'
          - 'r2_path'
      ) IS NOT DISTINCT FROM (
        v_new_record
          - 'manifest'
          - 'updated_at'
          - 'manifest_count'
          - 'storage_provider'
          - 'r2_path'
      ) THEN
      RETURN NEW;
    END IF;

    FOR v_key IN SELECT pg_catalog.jsonb_object_keys(v_new_record)
    LOOP
      IF v_old_record->v_key IS DISTINCT FROM v_new_record->v_key THEN
        v_changed_fields := pg_catalog.array_append(v_changed_fields, v_key);
      END IF;
    END LOOP;

    IF v_changed_fields IS NOT NULL
      AND NOT EXISTS (
        SELECT 1
        FROM pg_catalog.unnest(v_changed_fields) AS changed_field(field_name)
        WHERE changed_field.field_name IS DISTINCT FROM 'updated_at'
      ) THEN
      RETURN NEW;
    END IF;

    IF TG_TABLE_NAME = ANY(ARRAY['apps', 'orgs'])
      AND v_changed_fields && ARRAY['stats_refresh_requested_at', 'stats_updated_at']
      AND NOT EXISTS (
        SELECT 1
        FROM pg_catalog.unnest(v_changed_fields) AS changed_field(field_name)
        WHERE changed_field.field_name <> ALL(v_stats_refresh_fields)
      ) THEN
      RETURN NEW;
    END IF;

    IF TG_TABLE_NAME = 'apps'
      AND v_changed_fields && ARRAY['channel_device_count', 'manifest_bundle_count']
      AND NOT EXISTS (
        SELECT 1
        FROM pg_catalog.unnest(v_changed_fields) AS changed_field(field_name)
        WHERE changed_field.field_name <> ALL(v_background_counter_fields)
      ) THEN
      RETURN NEW;
    END IF;

    IF TG_TABLE_NAME = 'apps'
      AND v_changed_fields && ARRAY['onboarding']
      AND NOT EXISTS (
        SELECT 1
        FROM pg_catalog.unnest(v_changed_fields) AS changed_field(field_name)
        WHERE changed_field.field_name <> ALL(v_onboarding_progress_fields)
      ) THEN
      RETURN NEW;
    END IF;
  END IF;

  SELECT auth.uid() INTO v_actor_user_id;

  IF v_actor_user_id IS NOT NULL THEN
    v_actor_type := 'user';
  ELSE
    SELECT public.get_apikey_header() INTO v_api_key_text;

    IF v_api_key_text IS NOT NULL THEN
      SELECT *
      INTO v_api_key
      FROM public.find_apikey_by_value(v_api_key_text)
      LIMIT 1;

      -- Reuse v_api_key.rbac_id directly instead of calling is_allowed_capgkey
      -- three times (each of which re-ran find_apikey_by_value).
      IF v_api_key.id IS NOT NULL
        AND NOT public.is_apikey_expired(v_api_key.expires_at)
        AND EXISTS (
          SELECT 1
          FROM public.role_bindings rb
          JOIN public.roles r
            ON r.id = rb.role_id
            AND r.scope_type = rb.scope_type
          JOIN public.role_permissions rp
            ON rp.role_id = r.id
          JOIN public.permissions p
            ON p.id = rp.permission_id
          WHERE rb.principal_type = public.rbac_principal_apikey()
            AND rb.principal_id = v_api_key.rbac_id
            AND (rb.expires_at IS NULL OR rb.expires_at > now())
            AND p.key IN (
              public.rbac_perm_app_upload_bundle(),
              public.rbac_perm_channel_promote_bundle(),
              public.rbac_perm_app_update_settings(),
              public.rbac_perm_app_create_channel(),
              public.rbac_perm_bundle_update(),
              public.rbac_perm_channel_update_settings(),
              public.rbac_perm_org_delete(),
              public.rbac_perm_org_update_user_roles(),
              public.rbac_perm_app_delete(),
              public.rbac_perm_app_update_user_roles(),
              public.rbac_perm_app_transfer()
            )
        ) THEN
        v_actor_type := 'apikey';
        v_actor_user_id := v_api_key.user_id;
        v_actor_apikey_id := v_api_key.id;
        v_actor_apikey_name := v_api_key.name;
      END IF;
    END IF;
  END IF;

  IF v_actor_user_id IS NOT NULL THEN
    SELECT users.email
    INTO v_actor_user_email
    FROM public.users AS users
    WHERE users.id = v_actor_user_id;
  END IF;

  v_user_id := v_actor_user_id;

  IF TG_TABLE_NAME = 'app_versions' THEN
    IF v_old_record IS NOT NULL THEN
      v_old_record := v_old_record - v_fat_app_version_fields;
    END IF;
    IF v_new_record IS NOT NULL THEN
      v_new_record := v_new_record - v_fat_app_version_fields;
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    CASE TG_TABLE_NAME
      WHEN 'orgs' THEN
        v_org_id := OLD.id;
        v_record_id := OLD.id::text;
      WHEN 'apps' THEN
        v_org_id := OLD.owner_org;
        v_record_id := OLD.app_id::text;
      WHEN 'channels' THEN
        v_org_id := OLD.owner_org;
        v_record_id := OLD.id::text;
      WHEN 'app_versions' THEN
        v_org_id := OLD.owner_org;
        v_record_id := OLD.id::text;
      WHEN 'org_users' THEN
        v_org_id := OLD.org_id;
        v_record_id := OLD.id::text;
      ELSE
        v_org_id := NULL;
        v_record_id := NULL;
    END CASE;
  ELSE
    CASE TG_TABLE_NAME
      WHEN 'orgs' THEN
        v_org_id := NEW.id;
        v_record_id := NEW.id::text;
      WHEN 'apps' THEN
        v_org_id := NEW.owner_org;
        v_record_id := NEW.app_id::text;
      WHEN 'channels' THEN
        v_org_id := NEW.owner_org;
        v_record_id := NEW.id::text;
      WHEN 'app_versions' THEN
        v_org_id := NEW.owner_org;
        v_record_id := NEW.id::text;
      WHEN 'org_users' THEN
        v_org_id := NEW.org_id;
        v_record_id := NEW.id::text;
      ELSE
        v_org_id := NULL;
        v_record_id := NULL;
    END CASE;
  END IF;

  IF v_org_id IS NOT NULL THEN
    INSERT INTO public.audit_logs (
      table_name,
      record_id,
      operation,
      user_id,
      org_id,
      old_record,
      new_record,
      changed_fields,
      actor_type,
      actor_user_id,
      actor_user_email,
      actor_apikey_id,
      actor_apikey_name
    ) VALUES (
      TG_TABLE_NAME,
      v_record_id,
      TG_OP,
      v_user_id,
      v_org_id,
      v_old_record,
      v_new_record,
      v_changed_fields,
      v_actor_type,
      v_actor_user_id,
      v_actor_user_email,
      v_actor_apikey_id,
      v_actor_apikey_name
    );
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$$;

-- =============================================================================
-- Query #8: Tiered refresh cadence for enqueue_app_onboarding_refreshes
-- =============================================================================

CREATE OR REPLACE FUNCTION public.enqueue_app_onboarding_refreshes(
  p_limit integer DEFAULT 500
) RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_batch record;
  v_queued_at text := pg_catalog.to_char((pg_catalog.now() AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_total integer := 0;
  v_limit integer := GREATEST(1, LEAST(COALESCE(p_limit, 500), 500));
BEGIN
  IF NOT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext('app_onboarding_refresh_producer')) THEN
    RETURN 0;
  END IF;
  FOR v_batch IN
    WITH eligible_orgs AS MATERIALIZED (
      SELECT o.id
      FROM public.orgs o
      LEFT JOIN public.stripe_info si ON si.customer_id = o.customer_id
      WHERE si.status = 'succeeded'
        OR si.trial_at > pg_catalog.now()
        OR EXISTS (
          SELECT 1 FROM public.usage_credit_grants g
          WHERE g.org_id = o.id AND g.expires_at >= pg_catalog.now()
            AND g.credits_total > g.credits_consumed
        )
    ), candidates AS MATERIALIZED (
      SELECT a.app_id
      FROM eligible_orgs eligible
      JOIN public.apps a ON a.owner_org = eligible.id
      LEFT JOIN public.app_onboarding state ON state.app_id = a.app_id
      WHERE (
          state.refreshed_at IS NULL
          OR state.refreshed_at < pg_catalog.now() - CASE
            WHEN COALESCE(a.onboarding->'setup'->>'outcome', '') IN ('completed', 'skipped')
              OR (
                a.need_onboarding = false
                AND a.onboarding->'features'->'ota'->>'stage' = 'store_live'
                AND a.created_at < pg_catalog.now() - interval '7 days'
              )
            THEN interval '6 hours'
            ELSE interval '10 minutes'
          END
        )
        AND (
          state.queued_refresh_at IS NULL
          OR state.queued_refresh_at <= state.refreshed_at
          OR state.queued_refresh_at < pg_catalog.now() - interval '30 minutes'
        )
      ORDER BY state.queued_refresh_at NULLS FIRST,
        state.refreshed_at NULLS FIRST, a.app_id
      LIMIT v_limit FOR UPDATE OF a SKIP LOCKED
    ),
    queued AS (
      INSERT INTO public.app_onboarding (app_id, queued_refresh_at)
      SELECT app_id, v_queued_at::timestamptz FROM candidates
      ON CONFLICT (app_id) DO UPDATE
      SET queued_refresh_at = EXCLUDED.queued_refresh_at
      RETURNING app_id
    ),
    numbered AS (
      SELECT app_id, pg_catalog.row_number() OVER (ORDER BY app_id) - 1 AS ordinal
      FROM queued
    ), batches AS (
      SELECT app_id, ordinal / 25 AS batch FROM numbered
    )
    SELECT pg_catalog.array_agg(app_id ORDER BY app_id) AS app_ids
    FROM batches GROUP BY batch ORDER BY batch
  LOOP
    PERFORM pgmq.send('cron_onboarding_refresh_apps', pg_catalog.jsonb_build_object(
      'function_name', 'cron_onboarding_refresh_apps', 'function_type', 'cloudflare',
      'payload', pg_catalog.jsonb_build_object('appIds', v_batch.app_ids, 'queuedAt', v_queued_at)));
    v_total := v_total + pg_catalog.cardinality(v_batch.app_ids);
  END LOOP;
  RETURN v_total;
END;
$$;

-- =============================================================================
-- Guarded inline index creation for empty/small databases (local, CI).
-- Large production tables skip inline creation and log a NOTICE pointing to
-- scripts/ops/top_queries_concurrent_indexes.sql.
-- =============================================================================

DO $$
DECLARE
  v_rows bigint;
  v_valid boolean;
  v_item record;
BEGIN
  SET LOCAL lock_timeout = '5s';

  FOR v_item IN
    SELECT *
    FROM (VALUES
      (
        'delta_files',
        'delta_files_entry_key_cover_idx',
        100000::bigint,
        'CREATE UNIQUE INDEX IF NOT EXISTS delta_files_entry_key_cover_idx ON public.delta_files USING btree (entry_key) INCLUDE (id, file_size)'
      ),
      (
        'delta_files',
        'delta_files_path_key_cover_idx',
        100000::bigint,
        'CREATE INDEX IF NOT EXISTS delta_files_path_key_cover_idx ON public.delta_files USING btree (path_key) INCLUDE (id, app_id)'
      ),
      (
        'devices',
        'idx_devices_app_onboarding_signals_updated_at',
        100000::bigint,
        'CREATE INDEX IF NOT EXISTS idx_devices_app_onboarding_signals_updated_at ON public.devices USING btree (app_id, updated_at DESC) WHERE (install_source IS NOT NULL OR (is_prod IS TRUE AND is_emulator IS NOT TRUE))'
      ),
      (
        'daily_version',
        'idx_daily_version_app_id_date_installed',
        100000::bigint,
        'CREATE INDEX IF NOT EXISTS idx_daily_version_app_id_date_installed ON public.daily_version USING btree (app_id, date) WHERE (install > 0)'
      ),
      (
        'channel_devices',
        'idx_channel_devices_app_normalized_device_id',
        250000::bigint,
        $idx$CREATE INDEX IF NOT EXISTS idx_channel_devices_app_normalized_device_id ON public.channel_devices USING btree (app_id, pg_catalog.lower(pg_catalog.btrim(device_id, E' \t\r\n')))$idx$
      )
    ) AS t(table_name, index_name, max_inline_rows, create_sql)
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
      EXECUTE pg_catalog.format('DROP INDEX public.%I', v_item.index_name);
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

    SELECT CASE
      WHEN c.reltuples >= 0 THEN c.reltuples::bigint
      ELSE COALESCE(s.n_live_tup, 0)::bigint
    END
    INTO v_rows
    FROM pg_catalog.pg_class AS c
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    LEFT JOIN pg_catalog.pg_stat_user_tables AS s ON s.relid = c.oid
    WHERE n.nspname = 'public'
      AND c.relname = v_item.table_name;

    IF COALESCE(v_rows, 0) > v_item.max_inline_rows THEN
      RAISE NOTICE 'Skipping inline build of %.% (% est. rows > %). Build concurrently via scripts/ops/top_queries_concurrent_indexes.sql',
        v_item.table_name, v_item.index_name, v_rows, v_item.max_inline_rows;
    ELSE
      EXECUTE v_item.create_sql;
    END IF;
  END LOOP;

  -- Drop superseded delta_files indexes only once their covering replacements are valid.
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class AS idx
    JOIN pg_catalog.pg_namespace AS ns ON ns.oid = idx.relnamespace
    JOIN pg_catalog.pg_index AS i ON i.indexrelid = idx.oid
    WHERE ns.nspname = 'public'
      AND idx.relname = 'delta_files_entry_key_cover_idx'
      AND i.indisvalid
  ) THEN
    DROP INDEX IF EXISTS public.delta_files_entry_key_idx;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class AS idx
    JOIN pg_catalog.pg_namespace AS ns ON ns.oid = idx.relnamespace
    JOIN pg_catalog.pg_index AS i ON i.indexrelid = idx.oid
    WHERE ns.nspname = 'public'
      AND idx.relname = 'delta_files_path_key_cover_idx'
      AND i.indisvalid
  ) THEN
    DROP INDEX IF EXISTS public.delta_files_path_key_idx;
  END IF;
END
$$;

-- =============================================================================
-- Queries #7 & #9: Set-based InitPlan RLS helper for channel_devices writes
-- =============================================================================

CREATE OR REPLACE FUNCTION public.channel_forced_devices_manageable_scopes()
RETURNS text[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_user_id uuid;
  v_api_key_text text;
  v_api_key public.apikeys%ROWTYPE;
  v_principal_type text;
  v_principal_id uuid;
  v_use_apikey boolean := false;
  v_perm_key text := public.rbac_perm_channel_manage_forced_devices();
  v_scopes text[] := '{}'::text[];
BEGIN
  SELECT auth.uid() INTO v_user_id;
  v_api_key_text := NULLIF(pg_catalog.btrim(public.get_apikey_header()), '');

  IF v_user_id IS NOT NULL THEN
    v_principal_type := public.rbac_principal_user();
    v_principal_id := v_user_id;
    v_use_apikey := false;
  ELSIF v_api_key_text IS NOT NULL THEN
    SELECT *
    INTO v_api_key
    FROM public.find_apikey_by_value(v_api_key_text)
    LIMIT 1;

    IF v_api_key.id IS NULL OR public.is_apikey_expired(v_api_key.expires_at) THEN
      RETURN v_scopes;
    END IF;

    v_user_id := v_api_key.user_id;
    v_principal_type := public.rbac_principal_apikey();
    v_principal_id := v_api_key.rbac_id;
    v_use_apikey := true;
  ELSE
    RETURN v_scopes;
  END IF;

  IF v_principal_id IS NULL THEN
    RETURN v_scopes;
  END IF;

  WITH RECURSIVE direct_bindings AS (
    SELECT rb.role_id, rb.scope_type, rb.org_id, rb.app_id, rb.channel_id
    FROM public.role_bindings AS rb
    INNER JOIN public.roles AS role
      ON role.id = rb.role_id
      AND role.scope_type = rb.scope_type
    WHERE rb.principal_type = v_principal_type
      AND rb.principal_id = v_principal_id
      AND rb.scope_type IN (
        public.rbac_scope_org(),
        public.rbac_scope_app(),
        public.rbac_scope_channel()
      )
      AND rb.org_id IS NOT NULL
      AND (rb.expires_at IS NULL OR rb.expires_at > pg_catalog.now())
      AND (
        role.name <> 'channel_preview'
        OR (
          rb.principal_type = public.rbac_principal_apikey()
          AND rb.is_direct IS FALSE
          AND rb.parent_binding_id IS NOT NULL
          AND EXISTS (
            SELECT 1
            FROM public.role_bindings AS parent_binding
            INNER JOIN public.roles AS parent_role
              ON parent_role.id = parent_binding.role_id
              AND parent_role.scope_type = parent_binding.scope_type
            WHERE parent_binding.id = rb.parent_binding_id
              AND parent_binding.principal_type = rb.principal_type
              AND parent_binding.principal_id = rb.principal_id
              AND parent_binding.scope_type = public.rbac_scope_app()
              AND parent_binding.org_id = rb.org_id
              AND parent_binding.app_id = rb.app_id
              AND parent_role.name = 'app_preview'
              AND (parent_binding.expires_at IS NULL OR parent_binding.expires_at > pg_catalog.now())
          )
        )
      )
  ),
  group_bindings AS (
    SELECT rb.role_id, rb.scope_type, rb.org_id, rb.app_id, rb.channel_id
    FROM public.group_members AS gm
    INNER JOIN public.groups AS g
      ON g.id = gm.group_id
    INNER JOIN public.role_bindings AS rb
      ON rb.principal_type = public.rbac_principal_group()
      AND rb.principal_id = gm.group_id
      AND rb.org_id = g.org_id
    INNER JOIN public.roles AS role
      ON role.id = rb.role_id
      AND role.scope_type = rb.scope_type
    WHERE NOT v_use_apikey
      AND v_principal_type = public.rbac_principal_user()
      AND gm.user_id = v_principal_id
      AND role.name <> 'channel_preview'
      AND rb.scope_type IN (
        public.rbac_scope_org(),
        public.rbac_scope_app(),
        public.rbac_scope_channel()
      )
      AND rb.org_id IS NOT NULL
      AND (rb.expires_at IS NULL OR rb.expires_at > pg_catalog.now())
  ),
  combined_bindings AS (
    SELECT role_id, scope_type, org_id, app_id, channel_id FROM direct_bindings
    UNION
    SELECT role_id, scope_type, org_id, app_id, channel_id FROM group_bindings
  ),
  role_closure AS (
    SELECT
      cb.role_id AS effective_role_id,
      cb.scope_type,
      cb.org_id,
      cb.app_id,
      cb.channel_id
    FROM combined_bindings AS cb
    UNION
    SELECT
      rh.child_role_id AS effective_role_id,
      rc.scope_type,
      rc.org_id,
      rc.app_id,
      rc.channel_id
    FROM role_closure AS rc
    INNER JOIN public.role_hierarchy AS rh
      ON rh.parent_role_id = rc.effective_role_id
    INNER JOIN public.roles AS child_role
      ON child_role.id = rh.child_role_id
      AND child_role.scope_type = rc.scope_type
  ),
  perm_scopes AS (
    SELECT DISTINCT rc.scope_type, rc.org_id, rc.app_id, rc.channel_id
    FROM role_closure AS rc
    INNER JOIN public.role_permissions AS rp
      ON rp.role_id = rc.effective_role_id
    INNER JOIN public.permissions AS p
      ON p.id = rp.permission_id
    WHERE p.key = v_perm_key
  ),
  base_channels AS (
    SELECT c.id, c.owner_org, c.app_id
    FROM perm_scopes AS ps
    INNER JOIN public.channels AS c
      ON c.owner_org = ps.org_id
    WHERE ps.scope_type = public.rbac_scope_org()

    UNION

    SELECT c.id, c.owner_org, c.app_id
    FROM perm_scopes AS ps
    INNER JOIN public.apps AS a
      ON a.id = ps.app_id
      AND a.owner_org = ps.org_id
    INNER JOIN public.channels AS c
      ON c.app_id = a.app_id
      AND c.owner_org = ps.org_id
    WHERE ps.scope_type = public.rbac_scope_app()
      AND ps.app_id IS NOT NULL

    UNION

    SELECT c.id, c.owner_org, c.app_id
    FROM perm_scopes AS ps
    INNER JOIN public.channels AS c
      ON c.rbac_id = ps.channel_id
      AND c.owner_org = ps.org_id
    INNER JOIN public.apps AS a
      ON a.id = ps.app_id
      AND a.app_id = c.app_id
      AND a.owner_org = c.owner_org
    WHERE ps.scope_type = public.rbac_scope_channel()
      AND ps.app_id IS NOT NULL
      AND ps.channel_id IS NOT NULL
  ),
  override_allowed AS (
    SELECT c.id, c.owner_org, c.app_id
    FROM public.channel_permission_overrides AS o
    INNER JOIN public.channels AS c
      ON c.id = o.channel_id
    WHERE o.principal_type = v_principal_type
      AND o.principal_id = v_principal_id
      AND o.permission_key = v_perm_key
      AND o.is_allowed = true
      AND public.rbac_principal_has_org_binding(v_principal_type, v_principal_id, c.owner_org)
  ),
  override_denied AS (
    SELECT c.id
    FROM public.channel_permission_overrides AS o
    INNER JOIN public.channels AS c
      ON c.id = o.channel_id
    WHERE o.principal_type = v_principal_type
      AND o.principal_id = v_principal_id
      AND o.permission_key = v_perm_key
      AND o.is_allowed = false
      AND public.rbac_principal_has_org_binding(v_principal_type, v_principal_id, c.owner_org)
  ),
  candidate_channels AS (
    SELECT id, owner_org, app_id FROM base_channels
    UNION
    SELECT id, owner_org, app_id FROM override_allowed
  ),
  effective_channels AS (
    SELECT cc.id, cc.owner_org, cc.app_id
    FROM candidate_channels AS cc
    WHERE NOT EXISTS (
      SELECT 1
      FROM override_denied AS od
      WHERE od.id = cc.id
    )
  ),
  allowed_orgs AS (
    SELECT orgs.id
    FROM (SELECT DISTINCT ec.owner_org FROM effective_channels AS ec) AS co
    INNER JOIN public.orgs AS orgs
      ON orgs.id = co.owner_org
    WHERE v_use_apikey
      OR (
        (orgs.enforcing_2fa IS NOT TRUE OR public.has_2fa_enabled(v_user_id))
        AND public.user_meets_password_policy(v_user_id, orgs.id) IS DISTINCT FROM false
      )
  )
  SELECT COALESCE(
    pg_catalog.array_agg(DISTINCT (ec.id::text || '|' || ec.owner_org::text || '|' || ec.app_id::text)),
    '{}'::text[]
  )
  INTO v_scopes
  FROM effective_channels AS ec
  INNER JOIN allowed_orgs AS ao
    ON ao.id = ec.owner_org;

  RETURN v_scopes;
END;
$$;

ALTER FUNCTION public.channel_forced_devices_manageable_scopes() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.channel_forced_devices_manageable_scopes() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.channel_forced_devices_manageable_scopes() TO anon, authenticated, service_role;

ALTER POLICY "Allow RBAC channel_devices delete"
  ON public.channel_devices
  USING (
    ((channel_id::text || '|' || owner_org::text || '|' || app_id::text) = ANY (
      COALESCE((SELECT public.channel_forced_devices_manageable_scopes()), '{}'::text[])
    ))
  );

ALTER POLICY "Allow RBAC channel_devices update"
  ON public.channel_devices
  USING (
    ((channel_id::text || '|' || owner_org::text || '|' || app_id::text) = ANY (
      COALESCE((SELECT public.channel_forced_devices_manageable_scopes()), '{}'::text[])
    ))
  )
  WITH CHECK (
    ((channel_id::text || '|' || owner_org::text || '|' || app_id::text) = ANY (
      COALESCE((SELECT public.channel_forced_devices_manageable_scopes()), '{}'::text[])
    ))
  );

ALTER POLICY "Allow RBAC channel_devices insert"
  ON public.channel_devices
  WITH CHECK (
    ((channel_id::text || '|' || owner_org::text || '|' || app_id::text) = ANY (
      COALESCE((SELECT public.channel_forced_devices_manageable_scopes()), '{}'::text[])
    ))
  );
