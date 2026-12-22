SELECT id, repeat_count
FROM public.agent_doc_feedback
WHERE page_path = :pagePath
  AND message_hash = :messageHash
  AND org_id IS NOT DISTINCT FROM :orgId::nullable(uuid)
  AND last_seen_at > clock_timestamp() - make_interval(secs => :dedupeWindowSeconds::integer)
ORDER BY last_seen_at DESC
LIMIT 1