SELECT
  pg_catalog.set_config('request.jwt.claims', :claims, true) AS claims,
  pg_catalog.set_config('request.jwt.claim.sub', :sub, true) AS sub,
  pg_catalog.set_config('request.jwt.claim.role', :claimRole, true) AS claim_role,
  pg_catalog.set_config('request.headers', :headers, true) AS headers,
  pg_catalog.set_config('role', :role, true) AS role
