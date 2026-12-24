SELECT client_name
FROM public.mcp_oauth_requests
WHERE apikey_id = :apikeyId
ORDER BY created_at DESC
LIMIT 1
