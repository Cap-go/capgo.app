SELECT public.terminal_session_finish(
  :sessionKey::text,
  :reason::text,
  :endedAt::timestamptz
) AS minutes
