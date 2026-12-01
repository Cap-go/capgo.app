BEGIN;

SELECT plan(4);

SELECT ok(
  to_regclass('auth_cf.users') IS NOT NULL AND to_regclass('auth_cf.mfa_factors') IS NOT NULL,
  'auth_cf.users and auth_cf.mfa_factors exist (GoTrue tables in production, views of auth elsewhere)'
);

SELECT ok(
  NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc AS p
    WHERE p.pronamespace = 'public'::regnamespace
      AND p.prokind IN ('f', 'p')
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend AS d WHERE d.objid = p.oid AND d.deptype = 'e')
      -- seed.sql (local only) fills Supabase Auth's own tables on purpose.
      AND p.proname !~ '^(reset_|seed_)'
      AND pg_get_functiondef(p.oid) ~ '(^|[^[:alnum:]_."])"?auth"?\.("?)(users|identities|mfa_factors|sessions|sso_providers|sso_domains|saml_providers|one_time_tokens)\M'
  ),
  'no migration-defined public function reads auth.* tables: they read auth_cf'
);

SELECT ok(
  pg_get_functiondef('public.verify_mfa()'::regprocedure) ~ 'auth_cf\.mfa_factors',
  'verify_mfa reads auth_cf.mfa_factors'
);

SELECT ok(
  NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc WHERE proname = 'copy_auth_to_auth_cf'),
  'the auth copy is not a stored function (catch-up is scripts/ops/auth_cf_catch_up.sql)'
);

SELECT * FROM finish();

ROLLBACK;
