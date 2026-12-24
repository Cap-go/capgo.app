SELECT app_id, owner_org, provider, repository, branch, ciphertext, key_version, account_login, updated_at::text AS updated_at
FROM public.app_code_sync
WHERE app_id = :appId
