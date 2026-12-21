UPDATE public.agent_doc_feedback
SET repeat_count = :repeatCount::integer, last_seen_at = GREATEST(last_seen_at, clock_timestamp())
WHERE id = :id
RETURNING id