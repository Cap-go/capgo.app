-- Auth cutover catch-up: copies into auth_cf what hosted Supabase Auth wrote
-- after the cutover migration's copy (20261130082710_auth_cf_cutover), i.e.
-- between the migration and the switch to our GoTrue. Paste the whole file
-- into the Supabase SQL Editor and run it once, right after the switch.
-- Running it again is harmless: it only adds rows that are still missing.
--
-- Adds, for what hosted Auth created since AUTH_CF_COPIED_AT (private.settings):
--   - new accounts and new SSO providers, with all their rows;
--   - new sessions of accounts that exist here, their MFA claims and refresh
--     tokens, so people who signed in or refreshed meanwhile stay signed in.
-- It never changes or removes existing rows: anything older that is missing
-- here was deleted here on purpose. Then AUTH_CF_COPIED_AT moves to this run.

DO $$
DECLARE
  v_copied_at timestamptz;
  v_started_at constant timestamptz := now();
  v_new_users uuid[];
  v_new_providers uuid[];
  v_table text;
  v_filter text;
  v_columns text;
  v_values text;
  v_count bigint;
BEGIN
  IF (SELECT relkind FROM pg_catalog.pg_class WHERE oid = to_regclass('auth_cf.users')) IS DISTINCT FROM 'r' THEN
    RAISE EXCEPTION 'auth_cf.users is not a GoTrue table';
  END IF;
  SELECT value::timestamptz INTO v_copied_at FROM private.settings WHERE name = 'AUTH_CF_COPIED_AT';
  IF v_copied_at IS NULL THEN
    RAISE EXCEPTION 'no first copy recorded (AUTH_CF_COPIED_AT)';
  END IF;

  SELECT coalesce(array_agg(a.id), '{}') INTO v_new_users
  FROM auth.users AS a
  WHERE a.created_at > v_copied_at AND NOT EXISTS (SELECT 1 FROM auth_cf.users AS c WHERE c.id = a.id);
  SELECT coalesce(array_agg(a.id), '{}') INTO v_new_providers
  FROM auth.sso_providers AS a
  WHERE a.created_at > v_copied_at AND NOT EXISTS (SELECT 1 FROM auth_cf.sso_providers AS c WHERE c.id = a.id);

  -- Parents first; each filter only sees rows whose parent exists here.
  FOREACH v_table IN ARRAY ARRAY['sso_providers', 'sso_domains', 'saml_providers', 'users', 'identities', 'mfa_factors', 'one_time_tokens', 'sessions', 'mfa_amr_claims', 'refresh_tokens'] LOOP
    v_filter := CASE v_table
      WHEN 'users' THEN format('s.id = ANY (%L::uuid[])', v_new_users)
      WHEN 'sso_providers' THEN format('s.id = ANY (%L::uuid[])', v_new_providers)
      WHEN 'sso_domains' THEN format('s.sso_provider_id = ANY (%L::uuid[])', v_new_providers)
      WHEN 'saml_providers' THEN format('s.sso_provider_id = ANY (%L::uuid[])', v_new_providers)
      WHEN 'sessions' THEN format('s.created_at > %L AND EXISTS (SELECT 1 FROM auth_cf.users AS u WHERE u.id = s.user_id)', v_copied_at)
      WHEN 'mfa_amr_claims' THEN format('s.created_at > %L AND EXISTS (SELECT 1 FROM auth_cf.sessions AS x WHERE x.id = s.session_id)', v_copied_at)
      -- Matched by token, not id: our GoTrue numbers its own refresh tokens.
      WHEN 'refresh_tokens' THEN format('s.created_at > %L AND EXISTS (SELECT 1 FROM auth_cf.sessions AS x WHERE x.id = s.session_id) AND NOT EXISTS (SELECT 1 FROM auth_cf.refresh_tokens AS r WHERE r.token = s.token)', v_copied_at)
      ELSE format('s.user_id = ANY (%L::uuid[])', v_new_users)
    END;

    -- Same column mapping as the migration; enums are cast by name.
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
      AND NOT (v_table = 'refresh_tokens' AND a.attname = 'id')
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_attribute AS s
        WHERE s.attrelid = format('auth.%I', v_table)::regclass
          AND s.attname = a.attname
          AND s.attnum > 0
          AND NOT s.attisdropped
      );

    EXECUTE format('INSERT INTO auth_cf.%I (%s) SELECT %s FROM auth.%I AS s WHERE %s ON CONFLICT DO NOTHING', v_table, v_columns, v_values, v_table, v_filter);
    GET DIAGNOSTICS v_count = ROW_COUNT;
    RAISE NOTICE 'auth_cf.%: % added', v_table, v_count;
  END LOOP;

  UPDATE private.settings SET value = v_started_at::text, updated_at = now() WHERE name = 'AUTH_CF_COPIED_AT';
END;
$$;
