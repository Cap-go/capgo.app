SELECT public.terminal_session_set_ws_token(
  :sessionKey::text,
  :tokenHash::text,
  :ttlSeconds::integer
) AS ok
