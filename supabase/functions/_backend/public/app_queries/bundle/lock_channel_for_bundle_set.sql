SELECT name, owner_org
FROM public.channels
WHERE id = :channelId::bigint
  AND app_id = :appId
FOR UPDATE
