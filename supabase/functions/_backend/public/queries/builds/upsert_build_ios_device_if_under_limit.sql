WITH input AS (
  SELECT :appId::text AS app_id, :udid::text AS udid
),
current AS (
  SELECT count(*)::int AS n
  FROM public.build_ios_devices d, input
  WHERE d.app_id = input.app_id
)
INSERT INTO public.build_ios_devices (app_id, owner_org, udid, name, product, os_version)
SELECT input.app_id, :ownerOrg, input.udid, :deviceName, :product, :osVersion
FROM input
WHERE (SELECT n FROM current) < :maxDevices
   OR EXISTS (
     SELECT 1 FROM public.build_ios_devices d
     WHERE d.app_id = input.app_id AND d.udid = input.udid
   )
ON CONFLICT (app_id, udid) DO UPDATE SET
  name = EXCLUDED.name,
  product = EXCLUDED.product,
  os_version = EXCLUDED.os_version,
  owner_org = EXCLUDED.owner_org,
  status = CASE WHEN public.build_ios_devices.status = 'registered' THEN 'registered' ELSE 'pending' END,
  last_error = CASE WHEN public.build_ios_devices.status = 'registered' THEN public.build_ios_devices.last_error ELSE NULL END,
  updated_at = now()
RETURNING true AS inserted
