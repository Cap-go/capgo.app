SELECT
  last_send_at,
  last_send_at::text AS last_send_at_exact,
  total_send
FROM public.notifications
WHERE owner_org = :orgId
  AND event = :eventName
  AND uniq_id = :uniqId
LIMIT 1
