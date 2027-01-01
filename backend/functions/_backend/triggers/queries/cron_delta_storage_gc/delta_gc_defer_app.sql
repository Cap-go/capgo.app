UPDATE public.delta_gc_state
SET next_run_at = now() + interval '1 day'
WHERE app_id = :appId
