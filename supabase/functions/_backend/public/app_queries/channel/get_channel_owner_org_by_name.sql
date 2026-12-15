SELECT owner_org
FROM public.channels
WHERE app_id = :appId
  AND name = :channel
