UPDATE public.app_build_credentials
SET owner_org = :ownerOrg,
    ciphertext = :ciphertext,
    key_version = :keyVersion,
    summary = :summary::jsonb,
    created_by = COALESCE(created_by, :createdBy::nullable(uuid)),
    updated_by = :updatedBy,
    updated_at = :updatedAt::timestamptz
WHERE app_id = :appId AND platform = :platform AND ciphertext = :expectedCiphertext
RETURNING id, updated_at, false AS inserted
