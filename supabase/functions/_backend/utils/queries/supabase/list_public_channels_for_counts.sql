SELECT id, name, ios, android, electron
FROM public.channels
WHERE app_id = :appId AND public = true
ORDER BY name ASC, id ASC
