SELECT
  pg_catalog.set_config('request.jwt.claims', :claims, true) AS request_jwt_claims,
  pg_catalog.set_config('request.jwt.claim.sub', :sub, true) AS request_jwt_claim_sub,
  pg_catalog.set_config('request.jwt.claim.role', :claimRole, true) AS request_jwt_claim_role,
  pg_catalog.set_config('request.headers', :headers, true) AS request_headers
