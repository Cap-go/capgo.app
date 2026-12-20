WITH input AS (
  SELECT :userId::uuid AS user_id
)
INSERT INTO public.app_code_sync (
  app_id, owner_org, provider, repository, branch, ciphertext, key_version, account_login, created_by, updated_by
)
SELECT
  :appId,
  :ownerOrg,
  'github',
  :repository,
  :branch,
  :ciphertext,
  :keyVersion,
  :accountLogin,
  input.user_id,
  input.user_id
FROM input
ON CONFLICT (app_id) DO UPDATE SET
  owner_org = EXCLUDED.owner_org,
  repository = EXCLUDED.repository,
  branch = EXCLUDED.branch,
  ciphertext = EXCLUDED.ciphertext,
  key_version = EXCLUDED.key_version,
  account_login = EXCLUDED.account_login,
  updated_by = EXCLUDED.updated_by,
  updated_at = GREATEST(now(), public.app_code_sync.updated_at + interval '1 microsecond')
RETURNING app_id, owner_org, provider, repository, branch, ciphertext, key_version, account_login, updated_at::text AS updated_at
