UPDATE public.user_aha_email_sync_leases AS l
SET
  sweep_token = NULL,
  sweep_attempts = l.sweep_attempts + 1,
  expires_at = :backoffUntil::timestamptz,
  updated_at = now()
WHERE l.lease_key = :leaseKey::text
  AND l.sweep_token = :sweepToken::text
RETURNING l.lease_key, l.sweep_attempts, l.expires_at
