UPDATE public.org_invitation_email_requests
SET sent_at = pg_catalog.clock_timestamp(), message_id = :messageId
WHERE id = :invitationId
