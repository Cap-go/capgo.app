-- Auth moves to our self-hosted GoTrue, whose tables live in auth_cf.
--
-- Production (GoTrue already created its tables in auth_cf): copy accounts,
-- MFA factors, SSO providers, pending email tokens and sessions (with their
-- refresh tokens and MFA claims, so nobody is signed out) from auth, then
-- point the foreign keys and the two Capgo auth triggers at auth_cf. Rows
-- written on hosted Auth between this copy and the switch are added by
-- scripts/ops/auth_cf_catch_up.sql, run by hand after the switch.
-- Everywhere else (local dev, CI, self-hosting on Supabase Auth): each
-- auth_cf table is a plain view of the auth table with the same name.
-- In both cases every public function then reads auth_cf instead of auth.

DO $$
DECLARE
  v_table text;
  v_columns text;
  v_values text;
  v_fk record;
  v_search_path text;
BEGIN
  IF to_regclass('auth_cf.users') IS NULL THEN
    FOREACH v_table IN ARRAY ARRAY['users', 'identities', 'mfa_factors', 'sessions', 'sso_providers', 'sso_domains', 'saml_providers', 'one_time_tokens'] LOOP
      IF to_regclass(format('auth.%I', v_table)) IS NOT NULL THEN
        EXECUTE format('CREATE VIEW auth_cf.%I AS SELECT * FROM auth.%I', v_table, v_table);
      END IF;
    END LOOP;
    RETURN;
  END IF;

  -- Until now auth_cf only holds test rows of our GoTrue: start from empty.
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE confrelid = 'auth_cf.users'::regclass AND connamespace <> 'auth_cf'::regnamespace
  ) THEN
    RAISE EXCEPTION 'refusing to empty auth_cf: other schemas reference auth_cf.users';
  END IF;
  TRUNCATE auth_cf.users, auth_cf.sso_providers CASCADE;
  -- The catch-up script copies only what hosted Auth writes after this.
  INSERT INTO private.settings (name, value) VALUES ('AUTH_CF_COPIED_AT', now()::text)
  ON CONFLICT (name) DO UPDATE SET value = excluded.value, updated_at = now();

  -- Parents first. Generated columns are skipped; enums are cast by name
  -- because auth and auth_cf each have their own enum types.
  FOREACH v_table IN ARRAY ARRAY['sso_providers', 'sso_domains', 'saml_providers', 'users', 'identities', 'mfa_factors', 'one_time_tokens', 'sessions', 'mfa_amr_claims', 'refresh_tokens'] LOOP
    SELECT
      string_agg(format('%I', a.attname), ', ' ORDER BY a.attnum),
      string_agg(CASE
        WHEN t.typnamespace = 'auth_cf'::regnamespace THEN format('s.%I::text::%s', a.attname, format_type(a.atttypid, a.atttypmod))
        ELSE format('s.%I', a.attname)
      END, ', ' ORDER BY a.attnum)
    INTO v_columns, v_values
    FROM pg_catalog.pg_attribute AS a
    JOIN pg_catalog.pg_type AS t ON t.oid = a.atttypid
    WHERE a.attrelid = format('auth_cf.%I', v_table)::regclass
      AND a.attnum > 0
      AND NOT a.attisdropped
      AND a.attgenerated = ''
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_attribute AS s
        WHERE s.attrelid = format('auth.%I', v_table)::regclass
          AND s.attname = a.attname
          AND s.attnum > 0
          AND NOT s.attisdropped
      );

    EXECUTE format('INSERT INTO auth_cf.%I (%s) SELECT %s FROM auth.%I AS s', v_table, v_columns, v_values, v_table);
  END LOOP;

  -- Password hashes as copied, so the catch-up can tell a password changed on
  -- hosted Auth in between from one changed here. The catch-up drops it.
  CREATE TABLE private.auth_cf_copied_passwords AS SELECT id, encrypted_password FROM auth_cf.users;
  ALTER TABLE private.auth_cf_copied_passwords ADD PRIMARY KEY (id);
  REVOKE ALL ON private.auth_cf_copied_passwords FROM PUBLIC;

  -- refresh_tokens.id comes from a sequence: move it past the copied ids, or
  -- our GoTrue's next refresh token would collide with one of them.
  PERFORM setval(pg_get_serial_sequence('auth_cf.refresh_tokens', 'id'), (SELECT coalesce(max(id), 0) + 1 FROM auth_cf.refresh_tokens), false);

  -- With an empty search_path, pg_get_constraintdef always writes auth.users
  -- in full, so the replace below cannot miss.
  v_search_path := current_setting('search_path');
  PERFORM set_config('search_path', '', true);
  FOR v_fk IN
    SELECT c.conrelid::regclass AS tbl, c.conname, pg_get_constraintdef(c.oid) AS def
    FROM pg_catalog.pg_constraint AS c
    WHERE c.contype = 'f'
      AND c.confrelid = 'auth.users'::regclass
      AND c.connamespace = 'public'::regnamespace
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', v_fk.tbl, v_fk.conname);
    EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I %s', v_fk.tbl, v_fk.conname, replace(v_fk.def, 'REFERENCES auth.users(', 'REFERENCES auth_cf.users('));
  END LOOP;
  PERFORM set_config('search_path', v_search_path, true);
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE contype = 'f' AND confrelid = 'auth.users'::regclass AND connamespace = 'public'::regnamespace
  ) THEN
    RAISE EXCEPTION 'public foreign keys still reference auth.users';
  END IF;

  CREATE TRIGGER prevent_password_signup_on_sso
    BEFORE INSERT ON auth_cf.users
    FOR EACH ROW EXECUTE FUNCTION public.prevent_password_signup_on_sso();
  CREATE TRIGGER trg_enforce_email_otp_for_mfa
    BEFORE INSERT OR UPDATE ON auth_cf.mfa_factors
    FOR EACH ROW EXECUTE FUNCTION public.enforce_email_otp_for_mfa();
END;
$$;

-- Point every Capgo function at auth_cf (auth.users and "auth"."users" alike,
-- plus the information_schema check in password_signup_blocked_for_email).
-- auth.uid(), auth.jwt() and the other claim helpers are not tables and stay.
DO $$
DECLARE
  v_pattern constant text := '(^|[^[:alnum:]_."])"?auth"?\.("?)(users|identities|mfa_factors|sessions|sso_providers|sso_domains|saml_providers|one_time_tokens)\M';
  v_fn oid;
BEGIN
  FOR v_fn IN
    SELECT p.oid
    FROM pg_catalog.pg_proc AS p
    WHERE p.pronamespace = 'public'::regnamespace
      AND p.prokind IN ('f', 'p')
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend AS d WHERE d.objid = p.oid AND d.deptype = 'e')
      AND pg_get_functiondef(p.oid) ~ v_pattern
  LOOP
    EXECUTE replace(
      regexp_replace(pg_get_functiondef(v_fn), v_pattern, '\1auth_cf.\2\3', 'g'),
      'table_schema = ''auth''',
      'table_schema = ''auth_cf'''
    );
  END LOOP;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc AS p
    WHERE p.pronamespace = 'public'::regnamespace
      AND p.prokind IN ('f', 'p')
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend AS d WHERE d.objid = p.oid AND d.deptype = 'e')
      AND pg_get_functiondef(p.oid) ~ v_pattern
  ) THEN
    RAISE EXCEPTION 'public functions still read auth tables';
  END IF;
END;
$$;
