INSERT INTO public.notifications (event, uniq_id, owner_org, last_send_at, total_send)
VALUES (:eventName, :uniqId, :orgId, :claimedAt, 1)
ON CONFLICT (owner_org, event, uniq_id) DO NOTHING
RETURNING 1 AS ok
