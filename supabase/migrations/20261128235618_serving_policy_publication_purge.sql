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
-- (attempts > 1) purges conservatively. Adding an output column changes the
-- return type, so the function is recreated; old workers keep reading the
-- same leading columns.
DROP FUNCTION public.claim_serving_policy_sync_source();
CREATE FUNCTION public.claim_serving_policy_sync_source()
RETURNS TABLE(token uuid, generation text, app_id text, active_epoch text, required_commit_at text, attempts integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_required timestamptz; v_id bigint; v_app text; v_attempts integer; v_token uuid := pg_catalog.gen_random_uuid();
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
    RETURNING p.source_commit_at, p.attempts INTO v_required, v_attempts;
  RETURN QUERY SELECT v_token, pg_catalog.nextval('public.plugin_state_sync_generation'::pg_catalog.regclass)::text,
    v_app, public.serving_policy_active_epoch(), v_required::text, v_attempts;
END;
$$;

ALTER FUNCTION public.claim_serving_policy_sync_source() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.claim_serving_policy_sync_source() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_serving_policy_sync_source() TO service_role;
