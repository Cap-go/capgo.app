-- upsert_version_meta read the app's whole storage history twice on every call: its lookups by
-- (app_id, version_id) had no predicate on size, so they could not use the unique indexes, which
-- are partial (size > 0, size < 0), and fell back to the app_id prefix of another index.
-- Look up each sign separately instead. Same results: only rows with size = 0 are no longer read.
-- Nothing writes them any more, and an old one is in lifetime 0 (the column default), which is
-- also the value used when a bundle has no event, so it never changed the outcome.
-- CREATE OR REPLACE keeps the owner and the grants.

CREATE OR REPLACE FUNCTION public.upsert_version_meta(p_app_id character varying, p_version_id bigint, p_size bigint, p_timestamp timestamp with time zone DEFAULT NULL::timestamp with time zone) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_owner_org uuid;
  v_lifetime integer;
  v_lifetime_added_at timestamp;
  v_lifetime_removed_at timestamp;
  v_deleted boolean;
  v_deleted_at timestamptz;
  v_event_at timestamp;
  v_added_at timestamp;
BEGIN
  IF p_size = 0 THEN
    RETURN FALSE;
  END IF;

  SELECT owner_org
  INTO v_owner_org
  FROM public.apps
  WHERE app_id = p_app_id
  LIMIT 1;

  IF v_owner_org IS NULL THEN
    RETURN FALSE;
  END IF;

  -- updated_at, not deleted_at: moddatetime sets it on every update, while a
  -- client can write deleted_at and would backdate the deletion.
  SELECT av.deleted, av.updated_at
  INTO v_deleted, v_deleted_at
  FROM public.app_versions av
  WHERE av.app_id = p_app_id
    AND av.id = p_version_id
  FOR SHARE;

  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  IF COALESCE(current_setting('role', true), '') NOT IN ('service_role', 'postgres')
    AND COALESCE(session_user, current_user) NOT IN ('service_role', 'postgres')
    AND NOT public.rbac_check_permission_request(
      public.rbac_perm_app_upload_bundle(),
      v_owner_org,
      p_app_id,
      NULL::bigint
    )
  THEN
    RETURN FALSE;
  END IF;

  -- The bundle's latest stored interval and its events (lifetime 0 before any).
  -- One lookup per sign: each one seeks its partial unique index.
  v_lifetime := COALESCE(GREATEST(
    (
      SELECT max(event.lifetime)
      FROM public.version_meta event
      WHERE event.app_id = p_app_id
        AND event.version_id = p_version_id
        AND event.size > 0
    ),
    (
      SELECT max(event.lifetime)
      FROM public.version_meta event
      WHERE event.app_id = p_app_id
        AND event.version_id = p_version_id
        AND event.size < 0
    )
  ), 0);

  SELECT
    (
      SELECT min(event.timestamp)
      FROM public.version_meta event
      WHERE event.app_id = p_app_id
        AND event.version_id = p_version_id
        AND event.lifetime = v_lifetime
        AND event.size > 0
    ),
    (
      SELECT min(event.timestamp)
      FROM public.version_meta event
      WHERE event.app_id = p_app_id
        AND event.version_id = p_version_id
        AND event.lifetime = v_lifetime
        AND event.size < 0
    )
  INTO v_lifetime_added_at, v_lifetime_removed_at;

  v_event_at := pg_catalog.timezone('UTC', LEAST(COALESCE(p_timestamp, pg_catalog.clock_timestamp()), pg_catalog.clock_timestamp()));

  IF p_size > 0 THEN
    -- Already stored and not removed since: nothing to record.
    IF v_lifetime_added_at IS NOT NULL AND v_lifetime_removed_at IS NULL THEN
      RETURN FALSE;
    END IF;
    IF v_lifetime_added_at IS NOT NULL THEN
      -- The interval was closed: only a restored (live again) bundle is stored
      -- again, from its restore (the last server-side update), never from the
      -- original upload: the deleted interval is not billed.
      IF COALESCE(v_deleted, false) THEN
        RETURN FALSE;
      END IF;
      v_lifetime := v_lifetime + 1;
      v_event_at := GREATEST(
        v_event_at,
        v_lifetime_removed_at,
        pg_catalog.timezone('UTC', LEAST(COALESCE(v_deleted_at, pg_catalog.clock_timestamp()), pg_catalog.clock_timestamp()))
      );
    END IF;
  ELSE
    IF v_lifetime_removed_at IS NOT NULL THEN
      RETURN FALSE;
    END IF;
    -- A removal processed after the bundle was restored would close the
    -- restored interval: only a bundle still deleted is removed.
    IF NOT COALESCE(v_deleted, false) THEN
      RETURN FALSE;
    END IF;
    -- A removal dated before a restored lifetime started belongs to an
    -- earlier deletion (a retried job): it never closes the later lifetime.
    IF v_lifetime > 0 AND p_timestamp IS NOT NULL
      AND pg_catalog.timezone('UTC', p_timestamp) < v_lifetime_added_at THEN
      RETURN FALSE;
    END IF;
    -- A removal never precedes the bundle's upload event.
    v_event_at := GREATEST(v_event_at, v_lifetime_added_at);
  END IF;

  INSERT INTO public.version_meta (timestamp, app_id, version_id, size, lifetime)
  VALUES (v_event_at, p_app_id, p_version_id, p_size, v_lifetime)
  RETURNING timestamp INTO v_added_at;

  -- A late upload event of a deleted bundle: close its lifetime at the deletion.
  IF p_size > 0 AND COALESCE(v_deleted, false) THEN
    INSERT INTO public.version_meta (timestamp, app_id, version_id, size, lifetime)
    VALUES (
      GREATEST(v_added_at, pg_catalog.timezone('UTC', LEAST(COALESCE(v_deleted_at, pg_catalog.clock_timestamp()), pg_catalog.clock_timestamp()))),
      p_app_id,
      p_version_id,
      -p_size,
      v_lifetime
    )
    ON CONFLICT DO NOTHING;
  END IF;

  RETURN TRUE;
EXCEPTION
  WHEN unique_violation THEN
    RETURN FALSE;
END;
$$;
