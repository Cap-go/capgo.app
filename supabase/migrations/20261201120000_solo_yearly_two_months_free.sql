-- Solo yearly is always 10x the monthly price ("2 months free"), in every regional tier and currency.
-- The 2026-10 yearly prices were rounded separately from the monthly ones, so the yearly saving ranged
-- from 7% to 17% by currency and tier, and in a few (EUR at 60%, GBP at 60% and 50%) the yearly price
-- per month rounded to the monthly one, so the plans page offered no yearly price at all.
-- The new Stripe prices (lookup keys capgo_solo_year_<tier>_2026_12, on both accounts) carry the same
-- ~120 currencies as the monthly prices, each at exactly 10x the monthly amount.
-- The replaced yearly prices stay active in Stripe for existing subscriptions: the full-price ones are
-- kept in alt_price_y_ids here, the regional ones already are (the plans trigger only ever adds IDs).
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
  updated_at = now()
WHERE stripe_id = 'prod_LQIzwwVu6oMmAz'
  AND price_y_id = 'price_1UUwapGH46eYKnWwXVBNFJsM';
