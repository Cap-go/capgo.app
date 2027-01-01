UPDATE public.delta_gc_orphan_prefixes
SET claimed_until = now() + interval '1 day'
WHERE prefix = :prefix
