UPDATE public.sso_providers
SET status = 'verified',
    dns_verified_at = now()
WHERE id = :providerId
  AND status = 'pending_verification'
RETURNING id
