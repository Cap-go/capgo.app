-- The charge is known not to have happened: stop counting the claim.
UPDATE public.credit_auto_top_up_claims
SET released_at = pg_catalog.now()
WHERE id = :claimId::uuid
  AND org_id = :orgId::uuid
  AND released_at IS NULL
