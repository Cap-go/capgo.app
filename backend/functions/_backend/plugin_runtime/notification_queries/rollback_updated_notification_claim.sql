UPDATE public.notifications
SET last_send_at = :previousLastSendAtExact::timestamptz,
    total_send = :previousTotalSend
WHERE event = :eventName
  AND uniq_id = :uniqId
  AND owner_org = :orgId
  AND last_send_at = :claimedAt
