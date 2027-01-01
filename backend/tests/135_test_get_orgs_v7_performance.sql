-- Parity, ACL, redaction, next_stats_update_at rank, and index coverage tests
-- for the optimized public.get_orgs_v7(userid uuid) function.
BEGIN;

SELECT plan(28);

-- 1. Function metadata, security attributes, owner, and execute ACLs.
SELECT ok(
  (
    SELECT prosecdef AND proconfig = ARRAY['search_path=""']
    FROM pg_catalog.pg_proc
    WHERE oid = 'public.get_orgs_v7(uuid)'::regprocedure
  ),
  'get_orgs_v7(uuid) stays SECURITY DEFINER with empty search_path'
);

SELECT is(
  (
    SELECT pg_catalog.pg_get_userbyid(proowner)::text
    FROM pg_catalog.pg_proc
    WHERE oid = 'public.get_orgs_v7(uuid)'::regprocedure
  ),
  'postgres',
  'get_orgs_v7(uuid) stays owned by postgres'
);

SELECT ok(
  NOT pg_catalog.has_function_privilege('anon', 'public.get_orgs_v7(uuid)'::regprocedure, 'EXECUTE')
  AND NOT pg_catalog.has_function_privilege('authenticated', 'public.get_orgs_v7(uuid)'::regprocedure, 'EXECUTE')
  AND pg_catalog.has_function_privilege('service_role', 'public.get_orgs_v7(uuid)'::regprocedure, 'EXECUTE'),
  'get_orgs_v7(uuid) remains executable only by service_role'
);

SELECT ok(
  pg_catalog.has_function_privilege('anon', 'public.get_orgs_v7()'::regprocedure, 'EXECUTE')
  AND pg_catalog.has_function_privilege('authenticated', 'public.get_orgs_v7()'::regprocedure, 'EXECUTE')
  AND pg_catalog.has_function_privilege('service_role', 'public.get_orgs_v7()'::regprocedure, 'EXECUTE'),
  'get_orgs_v7() remains executable by anon, authenticated, and service_role'
);

SELECT is(
  (
    SELECT pg_catalog.array_length(proargnames, 1) - 1
    FROM pg_catalog.pg_proc
    WHERE oid = 'public.get_orgs_v7(uuid)'::regprocedure
  ),
  32,
  'get_orgs_v7(uuid) preserves all 32 return columns'
);

-- 2. Supporting partial covering indexes exist and are valid on local/CI DB.
SELECT ok(
  EXISTS (
    SELECT 1
    FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'idx_stripe_info_active_paying_anchor_end'
      AND i.indisvalid
  ),
  'idx_stripe_info_active_paying_anchor_end exists and is valid'
);

SELECT ok(
  EXISTS (
    SELECT 1
    FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'idx_orgs_id_cover_customer_id'
      AND i.indisvalid
  ),
  'idx_orgs_id_cover_customer_id exists and is valid'
);

-- 3. Seed comprehensive fixtures (triggers/FKs skipped via replica role; rolled back at end).
SET LOCAL session_replication_role = replica;

CREATE FUNCTION pg_temp.g7_id(p_name text) RETURNS uuid
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT md5('test-get-orgs-v7-perf-' || p_name)::uuid
$$;

DO $$
DECLARE
  v_super_admin_role uuid := (SELECT id FROM public.roles WHERE name = 'org_super_admin');
  v_nobill_role uuid := (SELECT id FROM public.roles WHERE name = 'apikey_manager');
  v_app_reader_role uuid := (SELECT id FROM public.roles WHERE name = 'app_reader');
  v_plan_id text := (SELECT stripe_id FROM public.plans LIMIT 1);
  v_plan_y_price text := (SELECT price_y_id FROM public.plans WHERE stripe_id = v_plan_id LIMIT 1);
  i int;
  v_oid uuid;
BEGIN
  INSERT INTO public.stripe_info (
    customer_id, status, product_id, price_id, trial_at,
    subscription_anchor_start, subscription_anchor_end, canceled_at, is_good_plan
  ) VALUES
    ('cus_g7_first', 'succeeded', v_plan_id, v_plan_y_price, now() - interval '30 days', now() - interval '5 days', now() + interval '25 days', NULL, true),
    ('cus_g7_last', 'succeeded', v_plan_id, 'price_monthly', now() - interval '30 days', now() - interval '5 days', now() + interval '25 days', NULL, true),
    ('cus_g7_nonpay', 'created', v_plan_id, NULL, now() - interval '5 days', now() - interval '5 days', now() - interval '1 day', NULL, false),
    ('cus_g7_pay', 'succeeded', v_plan_id, v_plan_y_price, now() - interval '20 days', now() - interval '10 days', now() + interval '20 days', NULL, true),
    ('cus_g7_pay_fc', 'succeeded', v_plan_id, 'price_monthly', now() - interval '20 days', now() - interval '10 days', now() + interval '20 days', now() + interval '5 days', true),
    ('cus_g7_pay_pc', 'succeeded', v_plan_id, 'price_monthly', now() - interval '20 days', now() - interval '10 days', now() + interval '20 days', now() - interval '1 day', true),
    ('cus_g7_trial', 'created', v_plan_id, NULL, now() + interval '10 days', now() - interval '1 day', now() - interval '1 day', NULL, true),
    ('cus_g7_overlap', 'succeeded', v_plan_id, v_plan_y_price, now() + interval '7 days', now() - interval '5 days', now() + interval '25 days', NULL, true),
    ('cus_g7_canceled', 'canceled', v_plan_id, 'price_monthly', now() - interval '30 days', now() - interval '40 days', now() - interval '10 days', now() - interval '10 days', false),
    ('cus_g7_2fa', 'succeeded', v_plan_id, v_plan_y_price, now() - interval '10 days', now() - interval '5 days', now() + interval '25 days', NULL, true),
    ('cus_g7_pwd', 'succeeded', v_plan_id, v_plan_y_price, now() - interval '10 days', now() - interval '5 days', now() + interval '25 days', NULL, true),
    ('cus_g7_huge', 'succeeded', v_plan_id, v_plan_y_price, now() - interval '10 days', now() - interval '5 days', now() + interval '25 days', NULL, true);

  INSERT INTO public.orgs (
    id, created_by, name, management_email, customer_id,
    enforcing_2fa, password_policy_config,
    stats_updated_at, stats_refresh_requested_at
  ) VALUES
    ('00000000-0000-0000-0000-000000000001', pg_temp.g7_id('u_first'), 'g7_first', 'first@example.test', 'cus_g7_first', false, NULL, now()::timestamp, NULL),
    ('ffffffff-ffff-ffff-ffff-ffffffffffff', pg_temp.g7_id('u_last'), 'g7_last', 'last@example.test', 'cus_g7_last', false, NULL, now()::timestamp, NULL),
    (pg_temp.g7_id('o_nonpay'), pg_temp.g7_id('u_nonpay'), 'g7_nonpay', 'nonpay@example.test', 'cus_g7_nonpay', false, NULL, now()::timestamp - interval '2 hours', NULL),
    (pg_temp.g7_id('o_pay'), pg_temp.g7_id('u_pay'), 'g7_pay', 'pay@example.test', 'cus_g7_pay', false, NULL, now()::timestamp - interval '1 hour', now()::timestamp - interval '30 minutes'),
    (pg_temp.g7_id('o_pay_fc'), pg_temp.g7_id('u_pay_fc'), 'g7_pay_fc', 'payfc@example.test', 'cus_g7_pay_fc', false, NULL, NULL, NULL),
    (pg_temp.g7_id('o_pay_pc'), pg_temp.g7_id('u_pay_pc'), 'g7_pay_pc', 'paypc@example.test', 'cus_g7_pay_pc', false, NULL, NULL, NULL),
    (pg_temp.g7_id('o_trial'), pg_temp.g7_id('u_trial'), 'g7_trial', 'trial@example.test', 'cus_g7_trial', false, NULL, NULL, NULL),
    (pg_temp.g7_id('o_overlap'), pg_temp.g7_id('u_overlap'), 'g7_overlap', 'overlap@example.test', 'cus_g7_overlap', false, NULL, NULL, NULL),
    (pg_temp.g7_id('o_canceled'), pg_temp.g7_id('u_canceled'), 'g7_canceled', 'canceled@example.test', 'cus_g7_canceled', false, NULL, NULL, NULL),
    (pg_temp.g7_id('o_nostripe'), pg_temp.g7_id('u_nostripe'), 'g7_nostripe', 'nostripe@example.test', NULL, false, NULL, NULL, NULL),
    (pg_temp.g7_id('o_2fa'), pg_temp.g7_id('u_2fa_fail'), 'g7_2fa', '2fa@example.test', 'cus_g7_2fa', true, NULL, NULL, NULL),
    (pg_temp.g7_id('o_pwd'), pg_temp.g7_id('u_pwd_fail'), 'g7_pwd', 'pwd@example.test', 'cus_g7_pwd', false, '{"enabled": true, "min_length": 12}'::jsonb, NULL, NULL),
    (pg_temp.g7_id('o_huge'), pg_temp.g7_id('u_huge'), 'g7_huge', 'huge@example.test', 'cus_g7_huge', false, NULL, NULL, NULL);

  INSERT INTO public.org_stats_refresh_state (org_id, stats_updated_at, stats_refresh_requested_at, manual_refresh_requested_at)
  VALUES (pg_temp.g7_id('o_pay'), now()::timestamp - interval '10 minutes', now()::timestamp - interval '5 minutes', now()::timestamp - interval '2 minutes');

  -- Credits: active + depleted + expired on o_pay; active on o_canceled; 25 grants on o_huge.
  INSERT INTO public.usage_credit_grants (org_id, credits_total, credits_consumed, expires_at)
  VALUES
    (pg_temp.g7_id('o_pay'), 100, 40, now() + interval '30 days'),
    (pg_temp.g7_id('o_pay'), 50, 50, now() + interval '10 days'),
    (pg_temp.g7_id('o_pay'), 25, 0, now() - interval '5 days'),
    (pg_temp.g7_id('o_canceled'), 15, 5, now() + interval '60 days');

  INSERT INTO public.usage_credit_grants (org_id, credits_total, credits_consumed, expires_at)
  SELECT pg_temp.g7_id('o_huge'), 10 + g, g % 5, now() + make_interval(days => g - 5)
  FROM generate_series(1, 25) g;

  -- Apps: 2 on o_nonpay, 3 on o_pay, 500 on o_huge.
  INSERT INTO public.apps (id, app_id, icon_url, user_id, name, owner_org)
  SELECT pg_temp.g7_id('app_np_' || g), 'com.g7.np.' || g, '', pg_temp.g7_id('u_nonpay'), 'np_' || g, pg_temp.g7_id('o_nonpay')
  FROM generate_series(1, 2) g;

  INSERT INTO public.apps (id, app_id, icon_url, user_id, name, owner_org)
  SELECT pg_temp.g7_id('app_p_' || g), 'com.g7.p.' || g, '', pg_temp.g7_id('u_pay'), 'p_' || g, pg_temp.g7_id('o_pay')
  FROM generate_series(1, 3) g;

  INSERT INTO public.apps (id, app_id, icon_url, user_id, name, owner_org)
  SELECT pg_temp.g7_id('app_huge_' || g), 'com.g7.huge.' || g, '', pg_temp.g7_id('u_huge'), 'huge_' || g, pg_temp.g7_id('o_huge')
  FROM generate_series(1, 500) g;

  -- Verified MFA factor for u_2fa_ok.
  INSERT INTO auth_cf.mfa_factors (id, user_id, factor_type, status, created_at, updated_at)
  VALUES (pg_temp.g7_id('mfa_ok'), pg_temp.g7_id('u_2fa_ok'), 'totp', 'verified', now(), now());

  -- Org role bindings.
  INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by)
  VALUES
    ('user', pg_temp.g7_id('u_first'), v_super_admin_role, 'org', '00000000-0000-0000-0000-000000000001', pg_temp.g7_id('u_first')),
    ('user', pg_temp.g7_id('u_last'), v_super_admin_role, 'org', 'ffffffff-ffff-ffff-ffff-ffffffffffff', pg_temp.g7_id('u_last')),
    ('user', pg_temp.g7_id('u_nonpay'), v_super_admin_role, 'org', pg_temp.g7_id('o_nonpay'), pg_temp.g7_id('u_nonpay')),
    ('user', pg_temp.g7_id('u_pay'), v_super_admin_role, 'org', pg_temp.g7_id('o_pay'), pg_temp.g7_id('u_pay')),
    ('user', pg_temp.g7_id('u_pay_fc'), v_super_admin_role, 'org', pg_temp.g7_id('o_pay_fc'), pg_temp.g7_id('u_pay_fc')),
    ('user', pg_temp.g7_id('u_pay_pc'), v_super_admin_role, 'org', pg_temp.g7_id('o_pay_pc'), pg_temp.g7_id('u_pay_pc')),
    ('user', pg_temp.g7_id('u_trial'), v_super_admin_role, 'org', pg_temp.g7_id('o_trial'), pg_temp.g7_id('u_trial')),
    ('user', pg_temp.g7_id('u_overlap'), v_super_admin_role, 'org', pg_temp.g7_id('o_overlap'), pg_temp.g7_id('u_overlap')),
    ('user', pg_temp.g7_id('u_canceled'), v_super_admin_role, 'org', pg_temp.g7_id('o_canceled'), pg_temp.g7_id('u_canceled')),
    ('user', pg_temp.g7_id('u_nostripe'), v_super_admin_role, 'org', pg_temp.g7_id('o_nostripe'), pg_temp.g7_id('u_nostripe')),
    ('user', pg_temp.g7_id('u_nobill'), v_nobill_role, 'org', pg_temp.g7_id('o_pay'), pg_temp.g7_id('u_pay')),
    ('user', pg_temp.g7_id('u_2fa_fail'), v_super_admin_role, 'org', pg_temp.g7_id('o_2fa'), pg_temp.g7_id('u_2fa_fail')),
    ('user', pg_temp.g7_id('u_2fa_ok'), v_super_admin_role, 'org', pg_temp.g7_id('o_2fa'), pg_temp.g7_id('u_2fa_ok')),
    ('user', pg_temp.g7_id('u_pwd_fail'), v_super_admin_role, 'org', pg_temp.g7_id('o_pwd'), pg_temp.g7_id('u_pwd_fail')),
    ('user', pg_temp.g7_id('u_huge'), v_super_admin_role, 'org', pg_temp.g7_id('o_huge'), pg_temp.g7_id('u_huge'));

  -- Pending invite.
  INSERT INTO public.org_users (id, user_id, org_id, is_invite, rbac_role_name)
  VALUES (992001, pg_temp.g7_id('u_invite'), pg_temp.g7_id('o_pay'), true, 'org_admin');

  -- Multi-org user with 20 orgs (mix of paying, trial, canceled, non-paying, invited, app-scoped).
  FOR i IN 1..20 LOOP
    v_oid := pg_temp.g7_id('o_multi_' || i);
    INSERT INTO public.stripe_info (
      customer_id, status, product_id, price_id, trial_at,
      subscription_anchor_start, subscription_anchor_end, canceled_at, is_good_plan
    ) VALUES (
      'cus_g7_multi_' || i,
      CASE
        WHEN i % 4 = 0 THEN 'succeeded'::public.stripe_status
        WHEN i % 4 = 2 THEN 'canceled'::public.stripe_status
        ELSE 'created'::public.stripe_status
      END,
      v_plan_id,
      CASE WHEN i % 8 = 0 THEN v_plan_y_price ELSE 'price_monthly' END,
      CASE WHEN i % 4 = 1 THEN now() + interval '5 days' ELSE now() - interval '10 days' END,
      now() - interval '5 days',
      CASE WHEN i % 4 = 0 THEN now() + interval '25 days' ELSE now() - interval '1 day' END,
      NULL,
      (i % 4 IN (0, 1))
    );

    INSERT INTO public.orgs (id, created_by, name, management_email, customer_id)
    VALUES (v_oid, pg_temp.g7_id('u_multi'), 'g7_multi_' || i, 'm' || i || '@example.test', 'cus_g7_multi_' || i);

    IF i = 19 THEN
      INSERT INTO public.org_users (id, user_id, org_id, is_invite, rbac_role_name)
      VALUES (992019, pg_temp.g7_id('u_multi'), v_oid, true, 'org_member');
    ELSIF i = 20 THEN
      INSERT INTO public.apps (id, app_id, icon_url, user_id, name, owner_org)
      VALUES (pg_temp.g7_id('app_multi_20'), 'com.g7.multi.20', '', pg_temp.g7_id('u_multi'), 'm20', v_oid);
      INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, granted_by)
      VALUES ('user', pg_temp.g7_id('u_multi'), v_app_reader_role, 'app', v_oid, pg_temp.g7_id('app_multi_20'), pg_temp.g7_id('u_multi'));
    ELSE
      INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by)
      VALUES (
        'user',
        pg_temp.g7_id('u_multi'),
        CASE WHEN i % 3 = 0 THEN v_nobill_role ELSE v_super_admin_role END,
        'org',
        v_oid,
        pg_temp.g7_id('u_multi')
      );
    END IF;
  END LOOP;
END
$$;

SET LOCAL session_replication_role = origin;

-- Reference calculation for next_stats_update_at across ALL eligible paying/trial orgs.
CREATE FUNCTION pg_temp.expected_next_stats_update_at(p_org_id uuid) RETURNS timestamptz
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH ref AS (
    SELECT
      o.id,
      ROW_NUMBER() OVER (ORDER BY o.id ASC) - 1 AS preceding_count
    FROM public.orgs o
    JOIN public.stripe_info si ON o.customer_id = si.customer_id
    WHERE (
      (si.status = 'succeeded'
        AND (si.canceled_at IS NULL OR si.canceled_at > now())
        AND si.subscription_anchor_end > now())
      OR si.trial_at > now()
    )
  )
  SELECT
    public.get_next_cron_time('0 3 * * *', now())
      + make_interval(mins => ref.preceding_count::int * 4)
  FROM ref
  WHERE ref.id = p_org_id
$$;

-- 4. Non-paying user
SELECT is(
  (SELECT row(paying, trial_left, can_use_more, is_canceled, app_count, next_stats_update_at IS NULL, credit_available, credit_total)::text
   FROM public.get_orgs_v7(pg_temp.g7_id('u_nonpay'))),
  row(false, 0, false, false, 2::bigint, true, 0::numeric, 0::numeric)::text,
  'non-paying user returns exact app_count, zero credits, and NULL next_stats_update_at'
);

-- 5. Paying user (yearly, credits, refresh_state, exact next_stats_update_at)
SELECT is(
  (SELECT row(paying, is_yearly, can_use_more, app_count, credit_available = 60, credit_total = 175, credit_next_expiration IS NOT NULL)::text
   FROM public.get_orgs_v7(pg_temp.g7_id('u_pay'))),
  row(true, true, true, 3::bigint, true, true, true)::text,
  'paying user returns exact app_count, yearly flag, and aggregated credit balances'
);

SELECT is(
  (SELECT next_stats_update_at FROM public.get_orgs_v7(pg_temp.g7_id('u_pay'))),
  pg_temp.expected_next_stats_update_at(pg_temp.g7_id('o_pay')),
  'paying user next_stats_update_at matches global paying-org rank'
);

-- 6. Boundary UUIDs: earliest paying org (preceding_count = 0) and latest paying org (max rank)
SELECT is(
  (SELECT next_stats_update_at FROM public.get_orgs_v7(pg_temp.g7_id('u_first'))),
  public.get_next_cron_time('0 3 * * *', now()),
  'earliest paying org UUID gets preceding_count = 0 (+0 minutes)'
);

SELECT is(
  (SELECT next_stats_update_at FROM public.get_orgs_v7(pg_temp.g7_id('u_last'))),
  pg_temp.expected_next_stats_update_at('ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid),
  'latest paying org UUID matches global paying-org rank without double-counting overlap orgs'
);

-- 7. Future vs past canceled_at on status='succeeded'
SELECT is(
  (SELECT next_stats_update_at FROM public.get_orgs_v7(pg_temp.g7_id('u_pay_fc'))),
  pg_temp.expected_next_stats_update_at(pg_temp.g7_id('o_pay_fc')),
  'paying org with future canceled_at keeps exact next_stats_update_at rank'
);

SELECT is(
  (SELECT row(paying, next_stats_update_at IS NULL)::text FROM public.get_orgs_v7(pg_temp.g7_id('u_pay_pc'))),
  row(true, true)::text,
  'paying org with past canceled_at stays paying=true with NULL next_stats_update_at'
);

-- 8. Active trial and paying+trial overlap
SELECT is(
  (SELECT row(paying, trial_left > 0, can_use_more, next_stats_update_at = pg_temp.expected_next_stats_update_at(pg_temp.g7_id('o_trial')))::text
   FROM public.get_orgs_v7(pg_temp.g7_id('u_trial'))),
  row(false, true, true, true)::text,
  'active trial org receives exact next_stats_update_at rank'
);

SELECT is(
  (SELECT next_stats_update_at FROM public.get_orgs_v7(pg_temp.g7_id('u_overlap'))),
  pg_temp.expected_next_stats_update_at(pg_temp.g7_id('o_overlap')),
  'paying+trial overlap org returns exact next_stats_update_at without duplicate rank'
);

-- 9. Canceled org with active credits
SELECT is(
  (SELECT row(paying, is_canceled, can_use_more, credit_available = 10, credit_total = 15, next_stats_update_at IS NULL)::text
   FROM public.get_orgs_v7(pg_temp.g7_id('u_canceled'))),
  row(false, true, true, true, true, true)::text,
  'canceled org with active credits has can_use_more=true and NULL next_stats_update_at'
);

-- 10. Org with NULL customer_id (no stripe_info)
SELECT is(
  (SELECT row(paying, trial_left, can_use_more, is_canceled, next_stats_update_at IS NULL, subscription_start IS NOT NULL)::text
   FROM public.get_orgs_v7(pg_temp.g7_id('u_nostripe'))),
  row(false, 0, false, false, true, true)::text,
  'org without stripe_info returns calendar billing cycle and NULL next_stats_update_at'
);

-- 11. Pending invite
SELECT is(
  (SELECT row(is_invite, role, paying, credit_available IS NULL, next_stats_update_at IS NULL)::text
   FROM public.get_orgs_v7(pg_temp.g7_id('u_invite'))),
  row(true, 'org_admin'::varchar, false, true, true)::text,
  'pending invite exposes invite role and redacts billing fields'
);

-- 12. User without org.read_billing (apikey_manager lacks org.read_billing)
SELECT is(
  (SELECT row(role, paying, credit_available IS NULL, management_email IS NULL, next_stats_update_at IS NULL)::text
   FROM public.get_orgs_v7(pg_temp.g7_id('u_nobill'))),
  row('apikey_manager'::varchar, false, true, true, true)::text,
  'user lacking org.read_billing has billing fields and next_stats_update_at redacted'
);

-- 13. 2FA redaction: redacts created_at/app_count/paying/credits/next_stats_update_at when MFA is unverified
SELECT is(
  (SELECT row(enforcing_2fa, "2fa_has_access", created_at IS NULL, app_count, paying, credit_available IS NULL, next_stats_update_at IS NULL)::text
   FROM public.get_orgs_v7(pg_temp.g7_id('u_2fa_fail'))),
  row(true, false, true, 0::bigint, false, true, true)::text,
  '2FA-redacted super admin preserves exact redaction rules including next_stats_update_at'
);

SELECT is(
  (SELECT row(enforcing_2fa, "2fa_has_access", created_at IS NOT NULL, paying, next_stats_update_at = pg_temp.expected_next_stats_update_at(pg_temp.g7_id('o_2fa')))::text
   FROM public.get_orgs_v7(pg_temp.g7_id('u_2fa_ok'))),
  row(true, true, true, true, true)::text,
  '2FA-verified user is not redacted and receives exact next_stats_update_at'
);

-- 14. Password policy redaction
SELECT is(
  (SELECT row(password_has_access, created_at IS NULL, app_count, paying, credit_available IS NULL, next_stats_update_at IS NULL)::text
   FROM public.get_orgs_v7(pg_temp.g7_id('u_pwd_fail'))),
  row(false, true, 0::bigint, false, true, true)::text,
  'password-policy-redacted super admin preserves exact redaction rules including next_stats_update_at'
);

-- 15. Multi-org user (20 orgs)
SELECT is(
  (SELECT count(*)::int FROM public.get_orgs_v7(pg_temp.g7_id('u_multi'))),
  20,
  'multi-org user returns all 20 orgs across direct, invite, and app-scoped memberships'
);

SELECT is(
  (
    SELECT count(*)::int
    FROM public.get_orgs_v7(pg_temp.g7_id('u_multi')) r
    WHERE r.next_stats_update_at IS DISTINCT FROM (
      CASE
        WHEN public.rbac_check_permission_direct(
          public.rbac_perm_org_read_billing(),
          pg_temp.g7_id('u_multi'),
          r.gid,
          NULL::character varying,
          NULL::bigint,
          NULL::text
        ) THEN pg_temp.expected_next_stats_update_at(r.gid)
        ELSE NULL::timestamptz
      END
    )
  ),
  0,
  'multi-org user next_stats_update_at matches reference rank for all 20 orgs'
);

-- 16. Huge org (500 apps, 25 credit grants)
SELECT is(
  (SELECT row(app_count, paying, credit_total, credit_available)::text
   FROM public.get_orgs_v7(pg_temp.g7_id('u_huge'))),
  (
    SELECT row(
      500::bigint,
      true,
      (SELECT sum(GREATEST(credits_total, 0)) FROM public.usage_credit_grants WHERE org_id = pg_temp.g7_id('o_huge')),
      (SELECT sum(GREATEST(CASE WHEN expires_at >= now() THEN credits_total - credits_consumed ELSE 0 END, 0)) FROM public.usage_credit_grants WHERE org_id = pg_temp.g7_id('o_huge'))
    )::text
  ),
  'huge org (500 apps, 25 credit grants) returns exact app_count and credit totals'
);

SELECT is(
  (SELECT next_stats_update_at FROM public.get_orgs_v7(pg_temp.g7_id('u_huge'))),
  pg_temp.expected_next_stats_update_at(pg_temp.g7_id('o_huge')),
  'huge org next_stats_update_at matches global paying-org rank'
);

-- 17. Zero-org user
SELECT is(
  (SELECT count(*)::int FROM public.get_orgs_v7(pg_temp.g7_id('u_zero'))),
  0,
  'zero-org user returns 0 rows'
);

SELECT * FROM finish();

ROLLBACK;
