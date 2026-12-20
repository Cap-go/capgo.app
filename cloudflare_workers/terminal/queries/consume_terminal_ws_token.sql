SELECT public.terminal_session_consume_ws_token(
  :sessionKey::text,
  :tokenHash::text
) AS started_at_ms
