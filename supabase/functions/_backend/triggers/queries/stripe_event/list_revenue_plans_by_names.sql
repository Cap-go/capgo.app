SELECT name, stripe_id, stripe_id_us, price_m, price_y, price_m_id, price_y_id, price_m_id_us, price_y_id_us, alt_price_m_ids, alt_price_y_ids, regional_price_ids, price_amounts
FROM public.plans
WHERE name = ANY(:planNames::varchar[])
