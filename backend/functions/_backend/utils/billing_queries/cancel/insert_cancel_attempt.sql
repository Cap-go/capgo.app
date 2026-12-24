INSERT INTO public.cancel_attempts (org_id, customer_id, reason, offer_id, founder_call_shown)
VALUES (:orgId::uuid, :customerId, :reason, :offerId::nullable(uuid), :founderCallShown)
RETURNING id::text AS id
