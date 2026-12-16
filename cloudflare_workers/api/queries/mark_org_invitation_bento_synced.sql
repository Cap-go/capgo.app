WITH input AS (
  SELECT :email::text AS email
)
UPDATE public.org_invitation_email_requests r
SET bento_synced_at = pg_catalog.clock_timestamp(), bento_email = input.email
FROM input
WHERE r.id = :invitationId AND r.bento_email = input.email
