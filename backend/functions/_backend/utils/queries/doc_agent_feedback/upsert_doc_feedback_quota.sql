INSERT INTO public.agent_doc_feedback_quota AS q (identity_key, window_started_at, request_count)
VALUES (:identityKey, now(), 1)
ON CONFLICT (identity_key) DO UPDATE SET
  window_started_at = CASE WHEN q.window_started_at <= now() - make_interval(secs => :ttlSeconds::integer) THEN now() ELSE q.window_started_at END,
  request_count = CASE WHEN q.window_started_at <= now() - make_interval(secs => :ttlSeconds::integer) THEN 1 ELSE q.request_count + 1 END
RETURNING request_count