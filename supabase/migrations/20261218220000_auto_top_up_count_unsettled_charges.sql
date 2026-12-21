-- Auto top-up: count charges whose credits have not landed yet.
--
-- The monthly limit only summed granted top-ups. When a charge succeeded but
-- its grant failed (inline grant and the payment_intent.succeeded webhook both
-- failing for over an hour), the balance stayed low, the month total stayed
-- unchanged, and every claim after the one-hour cooldown charged the card
-- again: past the monthly limit, or without end when there is no limit.
--
-- Each successful claim now records a row. It is settled when a grant carries
-- its id in source_ref.claimId, or released when the charge is known not to
-- have happened. An unsettled claim counts against this month's limit, and a
-- recent one (24 hours, which covers Stripe's early webhook retries) blocks
-- the next charge.

CREATE TABLE public.credit_auto_top_up_claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs (id) ON DELETE CASCADE,
  amount numeric NOT NULL CHECK (amount > 0),
  claimed_at timestamptz NOT NULL DEFAULT now(),
  released_at timestamptz
);

CREATE INDEX idx_credit_auto_top_up_claims_org_claimed_at
  ON public.credit_auto_top_up_claims (org_id, claimed_at);

ALTER TABLE public.credit_auto_top_up_claims OWNER TO postgres;
ALTER TABLE public.credit_auto_top_up_claims ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Deny all direct access"
  ON public.credit_auto_top_up_claims
  AS RESTRICTIVE
  FOR ALL
  TO PUBLIC
  USING (false)
  WITH CHECK (false);

REVOKE ALL ON TABLE public.credit_auto_top_up_claims FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.credit_auto_top_up_claims TO service_role;

-- Settled-claim lookup: grants that carry a claim id.
CREATE INDEX idx_usage_credit_grants_auto_top_up_claim
  ON public.usage_credit_grants (org_id, ((source_ref ->> 'claimId')))
  WHERE (source_ref ->> 'claimId') IS NOT NULL;

-- The result gains claim_id, so the function is replaced, not altered.
DROP FUNCTION public.try_claim_credit_auto_top_up(uuid);

CREATE FUNCTION public.try_claim_credit_auto_top_up(p_org_id uuid)
RETURNS TABLE (
  claimed boolean,
  auto_top_up_enabled boolean,
  auto_top_up_threshold numeric,
  customer_id text,
  available_credits numeric,
  claim_id uuid
)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_org public.orgs%ROWTYPE;
  v_available numeric := 0;
  v_month_start timestamptz := (pg_catalog.date_trunc('month', pg_catalog.now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC');
  v_unsettled_this_month numeric := 0;
  v_recent_unsettled boolean := false;
  v_claim_id uuid;
BEGIN
  IF p_org_id IS NULL THEN
    RETURN QUERY SELECT false, false, 10::numeric, NULL::text, 0::numeric, NULL::uuid;
    RETURN;
  END IF;

  SELECT * INTO v_org
  FROM public.orgs
  WHERE id = p_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, false, 10::numeric, NULL::text, 0::numeric, NULL::uuid;
    RETURN;
  END IF;

  SELECT COALESCE((
    SELECT balances.available_credits
    FROM public.usage_credit_balances AS balances
    WHERE balances.org_id = p_org_id
  ), 0) INTO v_available;

  IF NOT v_org.auto_top_up_enabled THEN
    RETURN QUERY SELECT false, false, v_org.auto_top_up_threshold::numeric, v_org.customer_id::text, v_available, NULL::uuid;
    RETURN;
  END IF;

  IF v_available >= v_org.auto_top_up_threshold THEN
    RETURN QUERY SELECT false, true, v_org.auto_top_up_threshold::numeric, v_org.customer_id::text, v_available, NULL::uuid;
    RETURN;
  END IF;

  IF v_org.auto_top_up_last_attempt_at IS NOT NULL
     AND v_org.auto_top_up_last_attempt_at > pg_catalog.now() - interval '1 hour' THEN
    RETURN QUERY SELECT false, true, v_org.auto_top_up_threshold::numeric, v_org.customer_id::text, v_available, NULL::uuid;
    RETURN;
  END IF;

  -- Claims neither released (not charged) nor settled by a grant: the card may
  -- have been charged while the credits have not landed yet.
  SELECT
    COALESCE(SUM(claims.amount) FILTER (WHERE claims.claimed_at >= v_month_start), 0),
    COALESCE(BOOL_OR(claims.claimed_at > pg_catalog.now() - interval '24 hours'), false)
  INTO v_unsettled_this_month, v_recent_unsettled
  FROM public.credit_auto_top_up_claims AS claims
  WHERE claims.org_id = p_org_id
    AND claims.released_at IS NULL
    AND claims.claimed_at >= LEAST(v_month_start, pg_catalog.now() - interval '24 hours')
    AND NOT EXISTS (
      SELECT 1
      FROM public.usage_credit_grants AS grants
      WHERE grants.org_id = claims.org_id
        AND (grants.source_ref ->> 'claimId') = claims.id::text
    );

  IF v_recent_unsettled THEN
    RETURN QUERY SELECT false, true, v_org.auto_top_up_threshold::numeric, v_org.customer_id::text, v_available, NULL::uuid;
    RETURN;
  END IF;

  -- Stop when the next charge would push this month's auto top-ups over the cap.
  IF v_org.auto_top_up_monthly_limit > 0
     AND public.get_credit_auto_top_up_month_total(p_org_id) + v_unsettled_this_month + v_org.auto_top_up_threshold > v_org.auto_top_up_monthly_limit THEN
    RETURN QUERY SELECT false, true, v_org.auto_top_up_threshold::numeric, v_org.customer_id::text, v_available, NULL::uuid;
    RETURN;
  END IF;

  UPDATE public.orgs
  SET auto_top_up_last_attempt_at = pg_catalog.now()
  WHERE id = p_org_id;

  INSERT INTO public.credit_auto_top_up_claims (org_id, amount)
  VALUES (p_org_id, v_org.auto_top_up_threshold)
  RETURNING id INTO v_claim_id;

  RETURN QUERY SELECT true, true, v_org.auto_top_up_threshold::numeric, v_org.customer_id::text, v_available, v_claim_id;
END;
$$;

ALTER FUNCTION public.try_claim_credit_auto_top_up(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.try_claim_credit_auto_top_up(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.try_claim_credit_auto_top_up(uuid) TO service_role;
