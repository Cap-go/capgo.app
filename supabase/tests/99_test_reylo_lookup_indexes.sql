BEGIN;

SELECT plan(3);

SELECT has_index('public', 'users', 'idx_users_email', ARRAY['email'],
  'Exact email lookups have a leading email index');

SELECT has_index('public', 'build_requests', 'idx_build_requests_nonterminal_updated_at', ARRAY['updated_at'],
  'Stale builds can be read in updated_at order');

SELECT is(
  (SELECT pg_catalog.array_agg(m[1] ORDER BY m[1])
   FROM pg_catalog.pg_index AS i,
     LATERAL pg_catalog.regexp_matches(pg_catalog.pg_get_expr(i.indpred, i.indrelid), '''([a-z]+)''', 'g') AS m
   WHERE i.indexrelid = pg_catalog.to_regclass('public.idx_build_requests_nonterminal_updated_at')
     AND i.indisvalid
     AND pg_catalog.pg_get_expr(i.indpred, i.indrelid) LIKE '%<> ALL%'),
  ARRAY['cancelled', 'expired', 'failed', 'released', 'succeeded'],
  'The stale build index is valid and excludes the exact terminal build statuses'
);

SELECT * FROM finish();

ROLLBACK;
