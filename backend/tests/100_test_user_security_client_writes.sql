BEGIN;

SELECT plan(20);

-- Clients hold table grants on public.user_security, so only row level security
-- keeps the session reset time and the verification state out of their reach.
SELECT tests.create_supabase_user('state_owner', 'state-owner@example.com');
SELECT tests.create_supabase_user('state_other', 'state-other@example.com');
SELECT tests.create_supabase_user('state_no_row', 'state-no-row@example.com');

DELETE FROM public.user_security
WHERE user_id IN (
    tests.get_supabase_uid('state_owner'),
    tests.get_supabase_uid('state_other'),
    tests.get_supabase_uid('state_no_row')
);
INSERT INTO public.user_security (
    user_id, email_otp_verified_at, sessions_valid_after, created_at, updated_at
)
VALUES
(
    tests.get_supabase_uid('state_owner'),
    '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z',
    '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'
),
(
    tests.get_supabase_uid('state_other'),
    '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z',
    '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'
);

CREATE TEMP TABLE ids AS
SELECT
    tests.get_supabase_uid('state_owner') AS owner_id,
    tests.get_supabase_uid('state_no_row') AS no_row_id;
CREATE TEMP TABLE before_state AS
SELECT us.* FROM public.user_security AS us;
GRANT SELECT ON ids TO anon, authenticated;

-- Runs a write as the current role and returns the number of rows it changed.
CREATE FUNCTION pg_temp.affected(p_sql text) RETURNS bigint
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_rows bigint;
BEGIN
  EXECUTE p_sql;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows;
END;
$$;

SELECT set_config(
    'request.jwt.claims',
    json_build_object('sub', owner_id, 'role', 'authenticated')::text, true
) FROM ids;
SELECT set_config('request.jwt.claim.sub', owner_id::text, true) FROM ids;
SET LOCAL ROLE authenticated;

SELECT is(current_user::text, 'authenticated', 'writes below run as authenticated');
SELECT is(
    (SELECT array_agg(user_id) FROM public.user_security),
    (SELECT ARRAY[owner_id] FROM ids),
    'authenticated reads only its own row'
);
SELECT is(
    pg_temp.affected('UPDATE public.user_security SET sessions_valid_after = NULL'),
    0::bigint, 'authenticated cannot clear the session reset time'
);
SELECT is(
    pg_temp.affected('UPDATE public.user_security SET sessions_valid_after = now() WHERE user_id = auth.uid()'),
    0::bigint, 'authenticated cannot move its own session reset time'
);
SELECT is(
    pg_temp.affected('UPDATE public.user_security SET email_otp_verified_at = now()'),
    0::bigint, 'authenticated cannot set the verification state'
);
SELECT is(
    pg_temp.affected('UPDATE public.user_security SET email_otp_verified_at = now() WHERE user_id = auth.uid()'),
    0::bigint, 'authenticated cannot set its own verification state'
);
SELECT is(
    pg_temp.affected('DELETE FROM public.user_security WHERE user_id = auth.uid()'),
    0::bigint, 'authenticated cannot delete its own row'
);
SELECT throws_ok(
    'INSERT INTO public.user_security (user_id, email_otp_verified_at) VALUES (auth.uid(), now())
     ON CONFLICT (user_id) DO UPDATE SET email_otp_verified_at = now(), sessions_valid_after = NULL',
    '42501', NULL, 'authenticated cannot upsert its own row'
);

RESET ROLE;
SELECT set_config(
    'request.jwt.claims',
    json_build_object('sub', no_row_id, 'role', 'authenticated')::text, true
) FROM ids;
SELECT set_config('request.jwt.claim.sub', no_row_id::text, true) FROM ids;
SET LOCAL ROLE authenticated;

SELECT is(auth.uid(), (SELECT no_row_id FROM ids), 'the next insert is for the caller itself');
SELECT throws_ok(
    'INSERT INTO public.user_security (user_id, email_otp_verified_at) VALUES (auth.uid(), now())',
    '42501', NULL, 'authenticated cannot insert its own row'
);

RESET ROLE;
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
SELECT set_config('request.jwt.claim.sub', '', true);
SET LOCAL ROLE anon;

SELECT is(current_user::text, 'anon', 'writes below run as anon');
SELECT is(
    (SELECT count(*) FROM public.user_security), 0::bigint,
    'anon reads no row'
);
SELECT is(
    pg_temp.affected('UPDATE public.user_security SET sessions_valid_after = NULL'),
    0::bigint, 'anon cannot clear a session reset time'
);
SELECT is(
    pg_temp.affected('UPDATE public.user_security SET email_otp_verified_at = now()'),
    0::bigint, 'anon cannot set a verification state'
);
SELECT is(
    pg_temp.affected('DELETE FROM public.user_security'),
    0::bigint, 'anon cannot delete a row'
);
SELECT throws_ok(
    'INSERT INTO public.user_security (user_id, email_otp_verified_at) SELECT no_row_id, now() FROM ids',
    '42501', NULL, 'anon cannot insert a row'
);

RESET ROLE;

SELECT is_empty(
    '(SELECT * FROM public.user_security EXCEPT SELECT * FROM before_state)
     UNION ALL
     (SELECT * FROM before_state EXCEPT SELECT * FROM public.user_security)',
    'every row is unchanged'
);
SELECT is(
    (
        SELECT sessions_valid_after FROM public.user_security
        WHERE user_id = tests.get_supabase_uid('state_owner')
    ),
    '2026-01-02T00:00:00Z'::timestamptz, 'the session reset time is unchanged'
);
SELECT is(
    (
        SELECT email_otp_verified_at FROM public.user_security
        WHERE user_id = tests.get_supabase_uid('state_owner')
    ),
    '2026-01-01T00:00:00Z'::timestamptz, 'the verification state is unchanged'
);
-- The same statement does change rows for the owner role, so 0 above is meaningful.
SELECT cmp_ok(
    pg_temp.affected('UPDATE public.user_security SET sessions_valid_after = now()'),
    '>=', 2::bigint, 'the table owner can write the same column'
);

SELECT finish();
ROLLBACK;
