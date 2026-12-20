UPDATE public.notifications
SET last_send_at = :claimedAt,
    total_send = :totalSend
WHERE event = :eventName
  AND uniq_id = :uniqId
  AND owner_org = :orgId
  AND last_send_at = :previousLastSendAtExact::timestamptz
RETURNING 1 AS ok
