DELETE FROM public.agent_doc_feedback_quota
WHERE identity_key IN (
  SELECT identity_key FROM public.agent_doc_feedback_quota
  WHERE window_started_at < now() - interval '1 day'
  LIMIT 1000
  FOR UPDATE SKIP LOCKED
)