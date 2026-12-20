SELECT
  a.owner_org,
  o.enforce_encrypted_bundles,
  o.required_encryption_key
FROM public.apps a
JOIN public.orgs o ON o.id = a.owner_org
WHERE a.app_id = :appId
