INSERT INTO public.agent_doc_feedback (
  page_path, page_url, kind, message, message_hash, context,
  user_id, org_id, apikey_id, ip_hash, source, first_seen_at, last_seen_at
) VALUES (
  :pagePath, :pageUrl, :kind, :message, :messageHash, :context::nullable(jsonb),
  :userId::nullable(uuid), :orgId::nullable(uuid), :apikeyId::nullable(int8), :ipHash::nullable(text), :source,
  clock_timestamp(), clock_timestamp()
)
RETURNING id