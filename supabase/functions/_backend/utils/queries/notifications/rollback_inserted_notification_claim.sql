DELETE FROM public.notifications
WHERE event = :eventName
  AND uniq_id = :uniqId
  AND owner_org = :orgId
  AND last_send_at = :claimedAt
