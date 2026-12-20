SELECT r.id::text AS id
FROM public.org_invitation_email_requests r
LEFT JOIN public.tmp_users t ON t.id = r.tmp_user_id
LEFT JOIN public.org_users ou ON ou.id = r.org_user_id
WHERE (r.bento_email = :email OR r.id = :enrollingId::uuid) AND r.sent_at IS NOT NULL
  AND CASE WHEN r.tmp_user_id IS NOT NULL THEN
    t.id IS NOT NULL AND t.cancelled_at IS NULL
      AND GREATEST(t.updated_at, t.created_at) > CURRENT_TIMESTAMP - INTERVAL '7 days'
  ELSE
    ou.id IS NOT NULL AND ou.is_invite AND ou.app_id IS NULL AND ou.channel_id IS NULL
  END
ORDER BY r.id
