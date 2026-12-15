SELECT name, price_m, stripe_id, price_m_id, price_y_id, stripe_id_us, price_m_id_us, price_y_id_us, regional_price_ids
FROM public.plans
WHERE name = ANY(:planNames::text[])
