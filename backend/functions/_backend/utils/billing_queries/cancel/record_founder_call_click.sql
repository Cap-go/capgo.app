UPDATE public.cancel_attempts
SET founder_call_clicked_at = now()
WHERE id = :attemptId::uuid AND org_id = :orgId::uuid AND founder_call_shown AND founder_call_clicked_at IS NULL
