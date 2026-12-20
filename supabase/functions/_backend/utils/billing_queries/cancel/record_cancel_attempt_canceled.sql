UPDATE public.cancel_attempts
SET canceled_at = now()
WHERE id = :attemptId::uuid AND org_id = :orgId::uuid AND canceled_at IS NULL
