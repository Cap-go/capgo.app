SELECT r.id, r.org_user_id, r.tmp_user_id, r.sent_at::text AS sent_at,
  r.bento_synced_at::text AS bento_synced_at, r.bento_email, u.id AS recipient_user_id,
  o.id AS org_id, o.name AS org_name,
  COALESCE(t.email, u.email) AS email,
  COALESCE(t.first_name, u.first_name) AS first_name,
  COALESCE(t.last_name, u.last_name) AS last_name,
  COALESCE((
    SELECT NULLIF(TRIM(CONCAT_WS(' ', inviter.first_name, inviter.last_name)), '')
    FROM public.users inviter WHERE inviter.id = r.invited_by_user_id
  ), 'Capgo team') AS org_admin_name,
  t.invite_magic_string,
  CASE WHEN r.tmp_user_id IS NOT NULL THEN
    t.id IS NOT NULL AND t.cancelled_at IS NULL
      AND GREATEST(t.updated_at, t.created_at) > CURRENT_TIMESTAMP - INTERVAL '7 days'
  ELSE
    ou.id IS NOT NULL AND ou.is_invite AND ou.app_id IS NULL AND ou.channel_id IS NULL
  END AS is_pending
FROM public.org_invitation_email_requests r
LEFT JOIN public.tmp_users t ON t.id = r.tmp_user_id
LEFT JOIN public.org_users ou ON ou.id = r.org_user_id
LEFT JOIN public.users u ON u.id = ou.user_id
JOIN public.orgs o ON o.id = COALESCE(t.org_id, ou.org_id)
WHERE r.id = :invitationId
FOR UPDATE OF r
