SELECT EXISTS (
  SELECT 1
  FROM public.platform_impersonation_sessions AS s
  WHERE s.target_user_id = :userId::uuid
    AND s.expires_at > now()
    AND s.session_id = :sessionId::uuid
) AS is_active
