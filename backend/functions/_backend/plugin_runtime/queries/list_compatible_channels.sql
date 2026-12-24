SELECT
  id::float8 AS id,
  name,
  allow_device_self_set,
  allow_emulator,
  allow_device,
  allow_dev,
  allow_prod,
  ios,
  android,
  electron,
  public
FROM public.channels c
WHERE app_id = :appId
  AND (allow_device_self_set OR public)
  AND CASE WHEN :isEmulator::boolean THEN allow_emulator ELSE allow_device END
  AND CASE WHEN :isProd::boolean THEN allow_prod ELSE allow_dev END
  AND CASE :platform::text
    WHEN 'android' THEN c.android
    WHEN 'electron' THEN c.electron
    ELSE c.ios
  END
