-- Serving policies are enforced from purge-tagged edge copies instead of a
-- per-request policy read. A publication that changes the enforced policy
-- must therefore evict those copies: the snippet's per-app edge entries and
-- the Workers' policy cache entries both carry the app's main purge tag.
--
-- New workers settle with p_changed. The purge row is inserted in the same
-- transaction that deletes the leased job, so a committed publication can
-- never lose its invalidation. initial = true schedules the usual re-purges
-- (+3s/+10s/+60s/+180s): a reader that read the old document just before
-- the publication and refilled its copy after the first purge is evicted by
-- them. Unchanged publications (identical policy, or the legacy default
-- that readers already assume for a missing document) purge nothing.
--
-- The two-argument overload stays for workers still running the old build
-- during deployment; it never purges, exactly as before.
CREATE FUNCTION public.ack_serving_policy_sync(p_token uuid, p_ok boolean, p_changed boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_app text;
BEGIN
  IF NOT p_ok THEN
    UPDATE public.serving_policy_sync_pending SET token = NULL, leased_until = NULL,
      due_at = v_now + interval '10 seconds'
    WHERE token = p_token AND leased_until > v_now;
    RETURN;
  END IF;

  DELETE FROM public.serving_policy_sync_pending
  WHERE token = p_token AND leased_until > v_now
  RETURNING app_id INTO v_app;

  IF v_app IS NULL OR NOT COALESCE(p_changed, true) THEN
    RETURN;
  END IF;

  INSERT INTO public.updates_cache_purge_pending (app_id, scope, due_at, initial)
  VALUES (v_app, 'app', v_now, true);

  BEGIN
    PERFORM public.wake_updates_cache_purge();
  EXCEPTION WHEN OTHERS THEN
    -- The durable row is enough: the periodic purge tick drains it.
    RAISE WARNING 'serving policy purge wake failed: %', SQLERRM;
  END;
END;
$$;

ALTER FUNCTION public.ack_serving_policy_sync(uuid, boolean, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.ack_serving_policy_sync(uuid, boolean, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ack_serving_policy_sync(uuid, boolean, boolean) TO service_role;

-- The claim also reports which attempt it is. Every claim takes a new
-- generation, so a retry cannot tell from R2 alone whether a lost earlier
-- attempt (written, ACK not committed) changed the policy: a reclaimed job
-- (attempts > 1) purges conservatively.
--
-- That obligation must also survive archival: a fifth attempt can write the
-- policy, lose its ACK and be archived by serving_policy_sync_tick(). A job
-- re-created for that app starts again at attempt 1, so it carries
-- purge_required instead: repair_serving_policy_sync() sets it, and the claim
-- reports it for any job of an app that still has an archived failure.
--
-- Adding output columns changes the return type, so the claim function is
-- recreated; old workers keep reading the same leading columns. The column
-- add is the only table change.
ALTER TABLE public.serving_policy_sync_pending ADD COLUMN purge_required boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.repair_serving_policy_sync(p_limit integer DEFAULT 25) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_count integer;
BEGIN
  WITH picked AS (SELECT id FROM public.serving_policy_sync_failed ORDER BY id
    LIMIT GREATEST(1, LEAST(p_limit, 200)) FOR UPDATE SKIP LOCKED),
  removed AS (DELETE FROM public.serving_policy_sync_failed f USING picked p WHERE f.id = p.id RETURNING f.app_id)
  -- An archived job may have written its policy without its purge.
  INSERT INTO public.serving_policy_sync_pending(app_id, purge_required) SELECT app_id, true FROM removed;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count > 0 THEN PERFORM public.wake_plugin_state_sync(); END IF;
  RETURN v_count;
END;
$$;

DROP FUNCTION public.claim_serving_policy_sync_source();
CREATE FUNCTION public.claim_serving_policy_sync_source()
RETURNS TABLE(token uuid, generation text, app_id text, active_epoch text, required_commit_at text, attempts integer, purge_required boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_required timestamptz; v_id bigint; v_app text; v_attempts integer; v_purge boolean; v_token uuid := pg_catalog.gen_random_uuid();
BEGIN
  IF NOT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext('serving_policy_sync_claim')) THEN RETURN; END IF;
  SELECT p.id, p.app_id INTO v_id, v_app FROM public.serving_policy_sync_pending p
  WHERE p.attempts < 5 AND p.due_at <= pg_catalog.clock_timestamp()
    AND (p.token IS NULL OR p.leased_until <= pg_catalog.clock_timestamp())
    AND NOT EXISTS (SELECT 1 FROM public.serving_policy_sync_pending busy
      WHERE busy.app_id = p.app_id AND busy.token IS NOT NULL AND busy.leased_until > pg_catalog.clock_timestamp())
  ORDER BY p.due_at, p.id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF v_id IS NULL THEN RETURN; END IF;
  UPDATE public.serving_policy_sync_pending p SET token = v_token,
    leased_until = pg_catalog.clock_timestamp() + interval '1 minute', attempts = p.attempts + 1,
    source_commit_at = COALESCE(p.source_commit_at, public.reserve_plugin_state_source_barrier()) WHERE p.id = v_id
    RETURNING p.source_commit_at, p.attempts, p.purge_required INTO v_required, v_attempts, v_purge;
  -- Indexed (serving_policy_sync_failed_app): an unrepaired archive of this app.
  v_purge := v_purge OR EXISTS (SELECT 1 FROM public.serving_policy_sync_failed f WHERE f.app_id = v_app);
  RETURN QUERY SELECT v_token, pg_catalog.nextval('public.plugin_state_sync_generation'::pg_catalog.regclass)::text,
    v_app, public.serving_policy_active_epoch(), v_required::text, v_attempts, v_purge;
END;
$$;

ALTER FUNCTION public.claim_serving_policy_sync_source() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.claim_serving_policy_sync_source() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_serving_policy_sync_source() TO service_role;

-- Cached enforcement is only as strict as its purges. Activation now also
-- requires the operator to attest "purge_zones": an app-tag purge was seen
-- evicting cached policies on every plugin and files host (capgo.app and
-- usecapgo.com zones, prod/preprod/dev), with any CF_CACHE_PURGE_ZONE_IDS
-- override and the purge token's zone access checked.
CREATE OR REPLACE FUNCTION public.activate_serving_policy_publication(p_epoch text, p_verified jsonb) RETURNS void
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  -- Keep preparation claims outside the activation check-to-commit interval.
  IF NOT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext('serving_policy_sync_claim')) THEN
    RAISE EXCEPTION 'Serving policy activation prerequisites incomplete';
  END IF;
  IF p_epoch !~ '^[a-zA-Z0-9_-]{8,80}$'
    OR p_epoch IS DISTINCT FROM (SELECT value FROM private.settings WHERE name = 'CAPGO_SERVING_REGIONS_READER_EPOCH')
    OR NOT COALESCE(p_verified @> '{"EU":true,"NA":true,"SA":true,"OC":true,"AS_INDIA":true,"AS_JAPAN":true,"HK":true,"AF":true,"ME":true,"snippet":true,"deno":true,"warm_cache":true,"colo_attestation":true,"load":true,"keys":true,"purge_zones":true}', false)
    OR NOT EXISTS (SELECT 1 FROM public.serving_policy_sync_progress WHERE id AND epoch = '' AND done_at IS NOT NULL)
    OR EXISTS (SELECT 1 FROM public.serving_policy_sync_pending)
    OR EXISTS (SELECT 1 FROM public.serving_policy_sync_failed) THEN
    RAISE EXCEPTION 'Serving policy activation prerequisites incomplete';
  END IF;
  INSERT INTO private.settings(name, value) VALUES ('CAPGO_SERVING_REGIONS_ACTIVE_EPOCH', p_epoch)
  ON CONFLICT(name) DO UPDATE SET value = EXCLUDED.value, updated_at = pg_catalog.now();
END;
$$;
REVOKE ALL ON FUNCTION public.activate_serving_policy_publication(text, jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- Old publisher builds settle with the two-argument ACK, which never purges.
-- That is harmless during preparation (no cached enforcement is live), but
-- once a serving policy epoch is active a successful settle without its
-- purge could leave cached copies of a replaced policy. After activation it
-- refuses to settle: the lease expires and a current build reclaims the job
-- (attempts > 1, so that publication purges). Exception: when the refused
-- ACK was the fifth attempt, the tick archives the job instead; it then needs
-- repair_serving_policy_sync(), which re-creates it with purge_required.
-- Releasing a failure is still allowed. Drain old publisher builds before
-- activation (rollout step 4) and check for archived policy jobs after.
CREATE OR REPLACE FUNCTION public.ack_serving_policy_sync(p_token uuid, p_ok boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_ok THEN
    IF EXISTS (SELECT 1 FROM private.settings WHERE name = 'CAPGO_SERVING_REGIONS_ACTIVE_EPOCH') THEN
      RAISE EXCEPTION 'Serving policy publications must settle with their purge (ack_serving_policy_sync(uuid, boolean, boolean))';
    END IF;
    DELETE FROM public.serving_policy_sync_pending WHERE token = p_token AND leased_until > pg_catalog.clock_timestamp();
  ELSE
    UPDATE public.serving_policy_sync_pending SET token = NULL, leased_until = NULL,
      due_at = pg_catalog.clock_timestamp() + interval '10 seconds'
    WHERE token = p_token AND leased_until > pg_catalog.clock_timestamp();
  END IF;
END;
$$;
