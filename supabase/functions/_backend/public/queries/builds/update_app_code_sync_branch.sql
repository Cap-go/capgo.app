UPDATE public.app_code_sync
SET branch = :branch,
    account_login = :accountLogin,
    updated_by = :updatedBy,
    updated_at = GREATEST(now(), public.app_code_sync.updated_at + interval '1 microsecond')
WHERE app_id = :appId
  AND owner_org = :ownerOrg
  AND repository = :repository
  AND updated_at = :expectedUpdatedAt::timestamptz
RETURNING app_id, owner_org, provider, repository, branch, ciphertext, key_version, account_login, updated_at::text AS updated_at
