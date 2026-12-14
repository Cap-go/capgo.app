BEGIN;

SELECT plan(3);

SELECT has_index('public', 'users', 'idx_users_email', ARRAY['email'],
  'Exact email lookups have a leading email index');

SELECT has_index('public', 'build_requests', 'idx_build_requests_nonterminal_updated_at', ARRAY['updated_at'],
  'Stale builds can be read in updated_at order');

SELECT ok(
  (SELECT indisvalid AND indpred IS NOT NULL
   FROM pg_catalog.pg_index
   WHERE indexrelid = pg_catalog.to_regclass('public.idx_build_requests_nonterminal_updated_at')),
  'The stale build index is valid and partial'
);

SELECT * FROM finish();

ROLLBACK;
