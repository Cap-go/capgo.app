WITH old AS (
  SELECT app_id, public_key_sha256, revision
  FROM public.app_ota_key_vault
  WHERE app_id = :appId AND revision = :expectedRevision::bigint
  FOR UPDATE
)
UPDATE public.app_ota_key_vault v
SET
  envelope = :envelope::jsonb,
  public_key = :publicKey,
  public_key_sha256 = :publicKeySha256,
  updated_by = :userId::uuid,
  updated_at = now(),
  revision = nextval('public.app_ota_key_vault_revision_seq')
FROM old
WHERE v.app_id = old.app_id AND v.revision = old.revision
RETURNING
  v.app_id, v.envelope, v.public_key, v.public_key_sha256, v.revision, v.created_at, v.updated_at,
  old.public_key_sha256 AS old_public_key_sha256,
  (SELECT owner_org FROM public.apps WHERE app_id = v.app_id) AS owner_org
