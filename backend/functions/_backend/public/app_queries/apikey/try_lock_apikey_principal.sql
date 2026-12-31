-- The lock of public.lock_rbac_apikey_principal (same keys), without waiting for it.
SELECT pg_catalog.pg_try_advisory_xact_lock(
  pg_catalog.hashtext('rbac_apikey_principal'),
  pg_catalog.hashtext(:apikeyRbacId::uuid::text)
) AS locked
