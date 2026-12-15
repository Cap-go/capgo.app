SELECT name, ios, android, electron
FROM public.channels
WHERE app_id = :appId
  AND public
