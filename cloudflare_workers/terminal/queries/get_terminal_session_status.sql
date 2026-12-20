SELECT t.status,
  floor(extract(epoch FROM t.started_at) * 1000)::bigint AS started_at_ms,
  t.max_duration_minutes
FROM public.terminal_sessions t
WHERE t.session_key = :sessionKey::text
