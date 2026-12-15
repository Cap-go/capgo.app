SELECT
  current_user AS role,
  pg_catalog.current_setting('request.jwt.claims', true) AS claims,
  pg_catalog.current_setting('request.jwt.claim.sub', true) AS sub,
  pg_catalog.current_setting('request.jwt.claim.role', true) AS "claimRole",
  pg_catalog.current_setting('request.headers', true) AS headers
