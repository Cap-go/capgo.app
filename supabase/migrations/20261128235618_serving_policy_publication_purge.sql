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
