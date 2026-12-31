SELECT s.expires_at
FROM public.platform_impersonation_sessions AS s
WHERE s.target_user_id = :userId::uuid
  AND s.session_id = :sessionId::uuid
LIMIT 1
