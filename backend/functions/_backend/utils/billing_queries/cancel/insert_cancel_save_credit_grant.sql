INSERT INTO public.usage_credit_grants (org_id, credits_total, credits_consumed, granted_at, expires_at, source, source_ref, notes)
VALUES (:orgId::uuid, :credits, 0, now(), now() + make_interval(months => :expiryMonths::int), 'cancel_save_offer', :sourceRef::jsonb, :notes)
RETURNING id::text AS id
