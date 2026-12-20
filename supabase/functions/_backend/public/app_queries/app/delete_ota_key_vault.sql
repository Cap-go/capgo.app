DELETE FROM public.app_ota_key_vault v
USING public.apps a
WHERE v.app_id = :appId AND a.app_id = v.app_id
RETURNING a.owner_org, v.public_key_sha256, v.revision
