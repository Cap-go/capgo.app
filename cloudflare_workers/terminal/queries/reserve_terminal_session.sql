SELECT public.terminal_session_reserve(
  :sessionKey::text,
  :orgId::uuid,
  :appId::text,
  :apikeyId::bigint,
  :maxDurationMinutes::integer,
  :maxConcurrency::integer
) AS result
