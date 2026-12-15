SELECT *
FROM public.webhooks
WHERE source = 'mcp'
  AND created_by = :userId::uuid
  AND url = :url
  AND mcp_event = :eventName
  AND mcp_arguments = :mcpArguments::jsonb
LIMIT 1
