SELECT public.terminal_session_finish(
  :sessionKey::text,
  :reason::text,
  NULL::timestamptz
) AS minutes
