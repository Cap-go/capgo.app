SELECT regional_price_ids FROM public.plans WHERE name = ANY(:planNames::text[])
