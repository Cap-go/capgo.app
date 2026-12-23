INSERT INTO public.platform_impersonation_sessions
  (session_id, target_user_id, admin_user_id, expires_at)
VALUES (:sessionId::uuid, :targetUserId::uuid, :adminUserId::uuid, :expiresAt::timestamptz)
ON CONFLICT (session_id) DO UPDATE SET
  target_user_id = EXCLUDED.target_user_id,
  admin_user_id = EXCLUDED.admin_user_id,
  expires_at = EXCLUDED.expires_at
