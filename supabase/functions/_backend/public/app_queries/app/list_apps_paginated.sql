SELECT *
FROM public.apps
LIMIT LEAST(:limit::bigint, 1000) OFFSET :offset::bigint
