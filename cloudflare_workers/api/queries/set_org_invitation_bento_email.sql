UPDATE public.org_invitation_email_requests
SET bento_email = :email
WHERE id = :invitationId
