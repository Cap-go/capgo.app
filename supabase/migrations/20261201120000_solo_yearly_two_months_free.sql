-- Solo yearly is always 10x the monthly price ("2 months free"), in every regional tier and currency.
-- The 2026-10 yearly prices were rounded separately from the monthly ones, so the yearly saving ranged
-- from 7% to 17% by currency and tier, and in a few (EUR at 60%, GBP at 60% and 50%) the yearly price
-- per month rounded to the monthly one, so the plans page offered no yearly price at all.
-- The new Stripe prices (lookup keys capgo_solo_year_<tier>_2026_12, on both accounts) carry the same
-- ~120 currencies as the monthly prices, each at exactly 10x the monthly amount.

-- What each price bills, for revenue tracking: regional prices are rounded per tier (p85 is $12/month, not 85%
-- of $14) and replaced prices keep billing their old amount on existing subscriptions, so neither is the plan
-- price times its tier share.
ALTER TABLE public.plans
  ADD COLUMN IF NOT EXISTS price_amounts jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.plans
  DROP CONSTRAINT IF EXISTS plans_price_amounts_object,
  ADD CONSTRAINT plans_price_amounts_object CHECK (jsonb_typeof(price_amounts) = 'object');

COMMENT ON COLUMN public.plans.price_amounts IS
  'USD amount (cents per billing interval) a Stripe price bills, keyed by price ID, for prices that are not the plan price times their tier share: regional prices (rounded per tier) and replaced prices still billed on existing subscriptions. Revenue tracking uses it before the plan price.';

-- The replaced yearly prices stay active in Stripe for existing subscriptions: the full-price ones are
-- kept in alt_price_y_ids here, the regional ones already are (the plans trigger only ever adds IDs).
-- price_amounts records the USD base amount (the same on both accounts) of every Solo regional price, monthly
-- and new yearly, and of every replaced Solo yearly price, including the two pre-2026-10 ones still listed in
-- alt_price_y_ids.
-- Only the row still on the 2026-10 live yearly price changes, so local/test databases and reruns are untouched.
UPDATE public.plans SET
  alt_price_y_ids = ARRAY(SELECT DISTINCT unnest(alt_price_y_ids || ARRAY[price_y_id, price_y_id_us])),
  price_y = 140,
  price_y_id = 'price_1UhhnhGH46eYKnWwJwdV3ydf',
  price_y_id_us = 'price_1UhhnjLr632EP5z4Cub3j8WV',
  regional_price_ids = '{
    "p85": {"price_m_id": "price_1UUwanGH46eYKnWwKvCMscEf", "price_y_id": "price_1UhhnhGH46eYKnWwnoSE6OBn", "price_m_id_us": "price_1UUwcKLr632EP5z4Qpny9Utl", "price_y_id_us": "price_1UhhnkLr632EP5z4NLywmGbN"},
    "p70": {"price_m_id": "price_1UUwamGH46eYKnWwHrWIu0pc", "price_y_id": "price_1UhhniGH46eYKnWw7zXrHAi7", "price_m_id_us": "price_1UUwcILr632EP5z4kKSTSjP0", "price_y_id_us": "price_1UhhnkLr632EP5z4xmGlgi3n"},
    "p60": {"price_m_id": "price_1UUwakGH46eYKnWwTqUAhU4F", "price_y_id": "price_1UhhniGH46eYKnWwXkuz64Mb", "price_m_id_us": "price_1UUwcGLr632EP5z43hGImJHf", "price_y_id_us": "price_1UhhnlLr632EP5z4zIAjTclT"},
    "p50": {"price_m_id": "price_1UUwaiGH46eYKnWwRN2sZwtA", "price_y_id": "price_1UhhnjGH46eYKnWwtGzmCL6g", "price_m_id_us": "price_1UUwcELr632EP5z413Gk4SQ8", "price_y_id_us": "price_1UhhnmLr632EP5z4RmBpxoP6"}
  }'::jsonb,
  price_amounts = price_amounts || '{
    "price_1UUwanGH46eYKnWwKvCMscEf": 1200, "price_1UUwcKLr632EP5z4Qpny9Utl": 1200,
    "price_1UUwamGH46eYKnWwHrWIu0pc": 1000, "price_1UUwcILr632EP5z4kKSTSjP0": 1000,
    "price_1UUwakGH46eYKnWwTqUAhU4F": 800, "price_1UUwcGLr632EP5z43hGImJHf": 800,
    "price_1UUwaiGH46eYKnWwRN2sZwtA": 700, "price_1UUwcELr632EP5z413Gk4SQ8": 700,
    "price_1UhhnhGH46eYKnWwnoSE6OBn": 12000, "price_1UhhnkLr632EP5z4NLywmGbN": 12000,
    "price_1UhhniGH46eYKnWw7zXrHAi7": 10000, "price_1UhhnkLr632EP5z4xmGlgi3n": 10000,
    "price_1UhhniGH46eYKnWwXkuz64Mb": 8000, "price_1UhhnlLr632EP5z4zIAjTclT": 8000,
    "price_1UhhnjGH46eYKnWwtGzmCL6g": 7000, "price_1UhhnmLr632EP5z4RmBpxoP6": 7000,
    "price_1UUwapGH46eYKnWwXVBNFJsM": 14600, "price_1UUwcMLr632EP5z4pOicTG4d": 14600,
    "price_1KjSNTGH46eYKnWwofmXyBZn": 14600, "price_1UDRGULr632EP5z4OcZr5xpe": 14600,
    "price_1UUwazGH46eYKnWwIMXUE2bK": 12000, "price_1UUwcVLr632EP5z4b3iWS6mZ": 12000,
    "price_1UUwaxGH46eYKnWwwmPm9ucX": 10000, "price_1UUwcTLr632EP5z4zLghNyFO": 10000,
    "price_1UUwavGH46eYKnWwyAoi81OT": 8800, "price_1UUwcRLr632EP5z4hz1v6pNj": 8800,
    "price_1UUwatGH46eYKnWwDfEM6YiL": 7300, "price_1UUwcPLr632EP5z44C8bYwvE": 7300
  }'::jsonb,
  updated_at = now()
WHERE stripe_id = 'prod_LQIzwwVu6oMmAz'
  AND price_y_id = 'price_1UUwapGH46eYKnWwXVBNFJsM';
