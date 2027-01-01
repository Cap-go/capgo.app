-- Optimize public.get_orgs_v7(userid uuid) to scope app_counts,
-- usage_credit_grants (formerly via the unscoped usage_credit_balances view),
-- and paying_orgs_ordered to the caller's organizations.
--
-- Previously, because user_orgs is a multi-branch UNION CTE, Postgres could not
-- push caller org filters into:
--   1. app_counts (GROUP BY owner_org over all of public.apps)
--   2. LEFT JOIN public.usage_credit_balances (GROUP BY org_id over all of public.usage_credit_grants)
--   3. paying_orgs_ordered (ROW_NUMBER() OVER (ORDER BY o.id) over all of public.orgs x public.stripe_info)
--
-- Additionally, caller_orgs consolidates the per-org public.orgs lookups and
-- evaluates user_meets_password_policy() once per org (instead of twice) and
-- has_2fa_enabled() at most once per call (instead of twice per org).
--
-- Companion zero-downtime concurrent index rollout for large production tables:
--   scripts/ops/top_queries_concurrent_indexes.sql
-- On empty/small databases (local, CI, small self-host), the supporting partial
-- covering indexes build inline with a 5s lock_timeout; on large/busy tables
-- they emit a NOTICE and skip so release deploys never block writes.

DO $$
DECLARE
  v_rows bigint;
  v_bytes bigint;
  v_valid boolean;
BEGIN
  SET LOCAL lock_timeout = '5s';

  -- 1. Partial covering index for orgs (id) INCLUDE (customer_id) so paying-org
  -- rank computation can Index-Only Scan orgs bounded by id <= max_target_id
  -- without touching the wide orgs heap. Built before stripe_info to match the
  -- org-creation lock order (orgs -> stripe_info) and avoid deadlocks.
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class AS idx
    JOIN pg_catalog.pg_namespace AS ns ON ns.oid = idx.relnamespace
    JOIN pg_catalog.pg_index AS i ON i.indexrelid = idx.oid
    WHERE ns.nspname = 'public'
      AND idx.relname = 'idx_orgs_id_cover_customer_id'
      AND NOT i.indisvalid
  ) AND (
    -- Same size guard as the inline build: on large tables leave the invalid
    -- leftover to scripts/ops/top_queries_concurrent_indexes.sql, which drops
    -- it with DROP INDEX CONCURRENTLY instead of an ACCESS EXCLUSIVE lock here.
    SELECT
      COALESCE(CASE
        WHEN c.reltuples >= 0 THEN c.reltuples::bigint
        ELSE COALESCE(s.n_live_tup, 0)::bigint
      END, 0) <= 250000
      AND COALESCE(pg_catalog.pg_relation_size(c.oid), 0) <= 33554432
    FROM pg_catalog.pg_class AS c
    JOIN pg_catalog.pg_namespace AS ns ON ns.oid = c.relnamespace
    LEFT JOIN pg_catalog.pg_stat_user_tables AS s ON s.relid = c.oid
    WHERE ns.nspname = 'public'
      AND c.relname = 'orgs'
  ) THEN
    BEGIN
      DROP INDEX public.idx_orgs_id_cover_customer_id;
    EXCEPTION WHEN lock_not_available THEN
      RAISE NOTICE 'Skipping inline drop of invalid index orgs.idx_orgs_id_cover_customer_id because lock acquisition timed out; handle via scripts/ops/top_queries_concurrent_indexes.sql';
    END;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class AS idx
    JOIN pg_catalog.pg_namespace AS ns ON ns.oid = idx.relnamespace
    JOIN pg_catalog.pg_index AS i ON i.indexrelid = idx.oid
    WHERE ns.nspname = 'public'
      AND idx.relname = 'idx_orgs_id_cover_customer_id'
      AND i.indisvalid
  ) INTO v_valid;

  IF NOT v_valid THEN
    SELECT
      CASE
        WHEN c.reltuples >= 0 THEN c.reltuples::bigint
        ELSE COALESCE(s.n_live_tup, 0)::bigint
      END,
      pg_catalog.pg_relation_size(c.oid)
    INTO v_rows, v_bytes
    FROM pg_catalog.pg_class AS c
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    LEFT JOIN pg_catalog.pg_stat_user_tables AS s ON s.relid = c.oid
    WHERE n.nspname = 'public'
      AND c.relname = 'orgs';

    IF COALESCE(v_rows, 0) > 250000
       OR COALESCE(v_bytes, 0) > 33554432 THEN
      RAISE NOTICE 'Skipping inline build of orgs.idx_orgs_id_cover_customer_id (% est. rows > 250000 or % bytes > 33554432). Build concurrently via scripts/ops/top_queries_concurrent_indexes.sql',
        v_rows, v_bytes;
    ELSE
      BEGIN
        CREATE INDEX IF NOT EXISTS idx_orgs_id_cover_customer_id
          ON public.orgs USING btree (id)
          INCLUDE (customer_id)
          WHERE (customer_id IS NOT NULL);
      EXCEPTION WHEN lock_not_available THEN
        RAISE NOTICE 'Skipping inline build of orgs.idx_orgs_id_cover_customer_id because lock acquisition timed out; build concurrently via scripts/ops/top_queries_concurrent_indexes.sql';
      END;

      BEGIN
        ANALYZE public.orgs;
      EXCEPTION WHEN lock_not_available THEN
        RAISE NOTICE 'Skipping ANALYZE public.orgs because lock acquisition timed out';
      END;
    END IF;
  END IF;

  -- 2. Partial covering index for active paying stripe_info rows
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class AS idx
    JOIN pg_catalog.pg_namespace AS ns ON ns.oid = idx.relnamespace
    JOIN pg_catalog.pg_index AS i ON i.indexrelid = idx.oid
    WHERE ns.nspname = 'public'
      AND idx.relname = 'idx_stripe_info_active_paying_anchor_end'
      AND NOT i.indisvalid
  ) AND (
    -- Same size guard as the inline build: on large tables leave the invalid
    -- leftover to scripts/ops/top_queries_concurrent_indexes.sql, which drops
    -- it with DROP INDEX CONCURRENTLY instead of an ACCESS EXCLUSIVE lock here.
    SELECT
      COALESCE(CASE
        WHEN c.reltuples >= 0 THEN c.reltuples::bigint
        ELSE COALESCE(s.n_live_tup, 0)::bigint
      END, 0) <= 250000
      AND COALESCE(pg_catalog.pg_relation_size(c.oid), 0) <= 33554432
    FROM pg_catalog.pg_class AS c
    JOIN pg_catalog.pg_namespace AS ns ON ns.oid = c.relnamespace
    LEFT JOIN pg_catalog.pg_stat_user_tables AS s ON s.relid = c.oid
    WHERE ns.nspname = 'public'
      AND c.relname = 'stripe_info'
  ) THEN
    BEGIN
      DROP INDEX public.idx_stripe_info_active_paying_anchor_end;
    EXCEPTION WHEN lock_not_available THEN
      RAISE NOTICE 'Skipping inline drop of invalid index stripe_info.idx_stripe_info_active_paying_anchor_end because lock acquisition timed out; handle via scripts/ops/top_queries_concurrent_indexes.sql';
    END;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class AS idx
    JOIN pg_catalog.pg_namespace AS ns ON ns.oid = idx.relnamespace
    JOIN pg_catalog.pg_index AS i ON i.indexrelid = idx.oid
    WHERE ns.nspname = 'public'
      AND idx.relname = 'idx_stripe_info_active_paying_anchor_end'
      AND i.indisvalid
  ) INTO v_valid;

  IF NOT v_valid THEN
    SELECT
      CASE
        WHEN c.reltuples >= 0 THEN c.reltuples::bigint
        ELSE COALESCE(s.n_live_tup, 0)::bigint
      END,
      pg_catalog.pg_relation_size(c.oid)
    INTO v_rows, v_bytes
    FROM pg_catalog.pg_class AS c
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    LEFT JOIN pg_catalog.pg_stat_user_tables AS s ON s.relid = c.oid
    WHERE n.nspname = 'public'
      AND c.relname = 'stripe_info';

    IF COALESCE(v_rows, 0) > 250000
       OR COALESCE(v_bytes, 0) > 33554432 THEN
      RAISE NOTICE 'Skipping inline build of stripe_info.idx_stripe_info_active_paying_anchor_end (% est. rows > 250000 or % bytes > 33554432). Build concurrently via scripts/ops/top_queries_concurrent_indexes.sql',
        v_rows, v_bytes;
    ELSE
      BEGIN
        CREATE INDEX IF NOT EXISTS idx_stripe_info_active_paying_anchor_end
          ON public.stripe_info USING btree (subscription_anchor_end)
          INCLUDE (customer_id, canceled_at)
          WHERE (status = 'succeeded');
      EXCEPTION WHEN lock_not_available THEN
        RAISE NOTICE 'Skipping inline build of stripe_info.idx_stripe_info_active_paying_anchor_end because lock acquisition timed out; build concurrently via scripts/ops/top_queries_concurrent_indexes.sql';
      END;

      BEGIN
        ANALYZE public.stripe_info;
      EXCEPTION WHEN lock_not_available THEN
        RAISE NOTICE 'Skipping ANALYZE public.stripe_info because lock acquisition timed out';
      END;
    END IF;
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION public.get_orgs_v7(userid uuid)
RETURNS TABLE(
  gid uuid,
  created_by uuid,
  created_at timestamp with time zone,
  logo text,
  website text,
  name text,
  role character varying,
  is_invite boolean,
  paying boolean,
  trial_left integer,
  can_use_more boolean,
  is_canceled boolean,
  app_count bigint,
  subscription_start timestamp with time zone,
  subscription_end timestamp with time zone,
  management_email text,
  is_yearly boolean,
  stats_updated_at timestamp without time zone,
  stats_refresh_requested_at timestamp without time zone,
  next_stats_update_at timestamp with time zone,
  credit_available numeric,
  credit_total numeric,
  credit_next_expiration timestamp with time zone,
  enforcing_2fa boolean,
  "2fa_has_access" boolean,
  enforce_hashed_api_keys boolean,
  password_policy_config jsonb,
  password_has_access boolean,
  require_apikey_expiration boolean,
  max_apikey_expiration_days integer,
  enforce_encrypted_bundles boolean,
  required_encryption_key character varying
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  RETURN QUERY
  WITH rbac_role_candidates AS (
    SELECT rb.org_id, r.name, r.priority_rank
    FROM public.role_bindings rb
    JOIN public.roles r ON rb.role_id = r.id
      AND r.scope_type = rb.scope_type
      -- Hide non-assignable backfill roles from the public role label.
      AND r.is_assignable = true
    WHERE rb.principal_type = public.rbac_principal_user()
      AND rb.principal_id = userid
      AND rb.scope_type = public.rbac_scope_org()
      AND rb.org_id IS NOT NULL
      AND (rb.expires_at IS NULL OR rb.expires_at > now())
    UNION ALL
    SELECT rb.org_id, r.name, r.priority_rank
    FROM public.role_bindings rb
    JOIN public.group_members gm ON gm.group_id = rb.principal_id
    JOIN public.roles r ON rb.role_id = r.id
      AND r.scope_type = rb.scope_type
      AND r.is_assignable = true
    WHERE rb.principal_type = public.rbac_principal_group()
      AND gm.user_id = userid
      AND rb.scope_type = public.rbac_scope_org()
      AND rb.org_id IS NOT NULL
      AND (rb.expires_at IS NULL OR rb.expires_at > now())
  ),
  rbac_org_roles AS (
    SELECT org_id,
      (ARRAY_AGG(rbac_role_candidates.name ORDER BY rbac_role_candidates.priority_rank DESC))[1] AS role_name
    FROM rbac_role_candidates
    GROUP BY org_id
  ),
  rbac_org_ids AS (
    SELECT org_id
    FROM rbac_org_roles
    UNION
    SELECT apps.owner_org
    FROM public.role_bindings rb
    JOIN public.apps ON apps.id = rb.app_id
    WHERE rb.principal_type = public.rbac_principal_user()
      AND rb.principal_id = userid
      AND rb.app_id IS NOT NULL
      AND (rb.expires_at IS NULL OR rb.expires_at > now())
    UNION
    SELECT apps.owner_org
    FROM public.role_bindings rb
    JOIN public.channels ch ON ch.rbac_id = rb.channel_id
    JOIN public.apps ON apps.app_id = ch.app_id
    WHERE rb.principal_type = public.rbac_principal_user()
      AND rb.principal_id = userid
      AND rb.channel_id IS NOT NULL
      AND (rb.expires_at IS NULL OR rb.expires_at > now())
    UNION
    SELECT rb.org_id
    FROM public.role_bindings rb
    JOIN public.group_members gm ON gm.group_id = rb.principal_id
    WHERE rb.principal_type = public.rbac_principal_group()
      AND gm.user_id = userid
      AND rb.org_id IS NOT NULL
      AND (rb.expires_at IS NULL OR rb.expires_at > now())
    UNION
    SELECT apps.owner_org
    FROM public.role_bindings rb
    JOIN public.group_members gm ON gm.group_id = rb.principal_id
    JOIN public.apps ON apps.id = rb.app_id
    WHERE rb.principal_type = public.rbac_principal_group()
      AND gm.user_id = userid
      AND rb.app_id IS NOT NULL
      AND (rb.expires_at IS NULL OR rb.expires_at > now())
    UNION
    SELECT apps.owner_org
    FROM public.role_bindings rb
    JOIN public.group_members gm ON gm.group_id = rb.principal_id
    JOIN public.channels ch ON ch.rbac_id = rb.channel_id
    JOIN public.apps ON apps.app_id = ch.app_id
    WHERE rb.principal_type = public.rbac_principal_group()
      AND gm.user_id = userid
      AND rb.channel_id IS NOT NULL
      AND (rb.expires_at IS NULL OR rb.expires_at > now())
  ),
  pending_invites AS (
    SELECT ou.org_id,
      COALESCE(ou.rbac_role_name, public.rbac_role_org_member()) AS role_name
    FROM public.org_users ou
    WHERE ou.user_id = userid
      AND ou.is_invite IS TRUE
  ),
  user_orgs AS MATERIALIZED (
    SELECT rbac_org_ids.org_id
    FROM rbac_org_ids
    WHERE rbac_org_ids.org_id IS NOT NULL
    UNION
    SELECT pending_invites.org_id
    FROM pending_invites
  ),
  caller_orgs AS MATERIALIZED (
    SELECT
      o.id,
      o.created_by,
      o.created_at,
      o.logo,
      o.website,
      o.name,
      o.customer_id,
      o.management_email,
      o.stats_updated_at,
      o.stats_refresh_requested_at,
      o.enforcing_2fa,
      o.enforce_hashed_api_keys,
      o.password_policy_config,
      o.require_apikey_expiration,
      o.max_apikey_expiration_days,
      o.enforce_encrypted_bundles,
      o.required_encryption_key,
      public.user_meets_password_policy(userid, o.id) AS password_has_access,
      NOT public.rbac_check_permission_direct(
        public.rbac_perm_org_read_billing(),
        userid,
        o.id,
        NULL::character varying,
        NULL::bigint,
        public.get_apikey_header()
      ) AS should_redact_billing
    FROM user_orgs uo
    JOIN public.orgs o ON o.id = uo.org_id
  ),
  app_counts AS (
    SELECT a.owner_org, COUNT(*) AS cnt
    FROM user_orgs uo
    JOIN public.apps a ON a.owner_org = uo.org_id
    GROUP BY a.owner_org
  ),
  org_credit_balances AS (
    SELECT
      ucg.org_id,
      SUM(GREATEST(ucg.credits_total, 0::numeric)) AS total_credits,
      SUM(GREATEST(
        CASE
          WHEN ucg.expires_at >= now() THEN (ucg.credits_total - ucg.credits_consumed)
          ELSE 0::numeric
        END,
        0::numeric
      )) AS available_credits,
      MIN(
        CASE
          WHEN (ucg.credits_total - ucg.credits_consumed) > 0::numeric THEN ucg.expires_at
          ELSE NULL::timestamptz
        END
      ) AS next_expiration
    FROM user_orgs uo
    JOIN public.usage_credit_grants ucg ON ucg.org_id = uo.org_id
    GROUP BY ucg.org_id
  ),
  -- Only compute global paying/trial org rank when the caller has at least one
  -- non-redacted paying or active-trial org; non-paying callers skip this work
  -- completely via One-Time Filter.
  user_eligible_paying_orgs AS MATERIALIZED (
    SELECT co.id
    FROM caller_orgs co
    JOIN public.stripe_info si ON si.customer_id = co.customer_id
    WHERE NOT COALESCE(co.should_redact_billing, true)
      AND (
        (si.status = 'succeeded'
          AND (si.canceled_at IS NULL OR si.canceled_at > now())
          AND si.subscription_anchor_end > now())
        OR si.trial_at > now()
      )
  ),
  active_paying_customer_ids AS (
    SELECT si.customer_id
    FROM public.stripe_info si
    WHERE EXISTS (SELECT 1 FROM user_eligible_paying_orgs)
      AND si.status = 'succeeded'
      AND (si.canceled_at IS NULL OR si.canceled_at > now())
      AND si.subscription_anchor_end > now()
    UNION
    SELECT si.customer_id
    FROM public.stripe_info si
    WHERE EXISTS (SELECT 1 FROM user_eligible_paying_orgs)
      AND si.trial_at > now()
  ),
  paying_orgs_ordered AS (
    SELECT
      o2.id,
      ROW_NUMBER() OVER (ORDER BY o2.id ASC) - 1 AS preceding_count
    FROM active_paying_customer_ids apc
    JOIN public.orgs o2 ON o2.customer_id = apc.customer_id
    WHERE EXISTS (SELECT 1 FROM user_eligible_paying_orgs)
      AND o2.id <= (SELECT uep.id FROM user_eligible_paying_orgs uep ORDER BY uep.id DESC LIMIT 1)
  ),
  user_has_2fa AS (
    SELECT
      CASE
        WHEN EXISTS (SELECT 1 FROM caller_orgs co WHERE co.enforcing_2fa = true)
          THEN public.has_2fa_enabled(userid)
        ELSE false
      END AS enabled
  ),
  two_fa_access AS (
    SELECT
      co.id AS org_id,
      co.enforcing_2fa,
      CASE
        WHEN co.enforcing_2fa = false THEN true
        ELSE uh2.enabled
      END AS "2fa_has_access",
      (co.enforcing_2fa = true AND NOT uh2.enabled) AS should_redact_2fa
    FROM caller_orgs co
    CROSS JOIN user_has_2fa uh2
  )
  SELECT
    o.id AS gid,
    o.created_by,
    CASE
      WHEN tfa.should_redact_2fa OR NOT o.password_has_access THEN NULL::timestamptz
      ELSE o.created_at
    END AS created_at,
    o.logo,
    o.website,
    o.name,
    COALESCE(
      pi.role_name::varchar,
      ror.role_name::varchar,
      public.rbac_role_org_member()::varchar
    ) AS role,
    (pi.org_id IS NOT NULL) AS is_invite,
    CASE
      WHEN tfa.should_redact_2fa OR NOT o.password_has_access
        OR COALESCE(o.should_redact_billing, true) THEN false
      ELSE COALESCE(si.status = 'succeeded', false)
    END AS paying,
    CASE
      WHEN tfa.should_redact_2fa OR NOT o.password_has_access
        OR COALESCE(o.should_redact_billing, true) THEN 0
      ELSE GREATEST(COALESCE(((si.trial_at AT TIME ZONE 'UTC')::date - (NOW() AT TIME ZONE 'UTC')::date), 0), 0)::integer
    END AS trial_left,
    CASE
      WHEN tfa.should_redact_2fa OR NOT o.password_has_access
        OR COALESCE(o.should_redact_billing, true) THEN false
      ELSE COALESCE(((si.status = 'succeeded' OR (si.trial_at AT TIME ZONE 'UTC')::date - (NOW() AT TIME ZONE 'UTC')::date > 0)
          AND si.is_good_plan = true)
        OR COALESCE(ucb.available_credits, 0) > 0, false)
    END AS can_use_more,
    CASE
      WHEN tfa.should_redact_2fa OR NOT o.password_has_access
        OR COALESCE(o.should_redact_billing, true) THEN false
      ELSE COALESCE(si.status = 'canceled', false)
    END AS is_canceled,
    CASE
      WHEN tfa.should_redact_2fa OR NOT o.password_has_access THEN 0::bigint
      ELSE COALESCE(ac.cnt, 0)
    END AS app_count,
    CASE
      WHEN tfa.should_redact_2fa OR NOT o.password_has_access
        OR COALESCE(o.should_redact_billing, true) THEN NULL::timestamptz
      ELSE bc.cycle_start
    END AS subscription_start,
    CASE
      WHEN tfa.should_redact_2fa OR NOT o.password_has_access
        OR COALESCE(o.should_redact_billing, true) THEN NULL::timestamptz
      ELSE bc.cycle_end
    END AS subscription_end,
    CASE
      WHEN tfa.should_redact_2fa OR NOT o.password_has_access
        OR COALESCE(o.should_redact_billing, true) THEN NULL::text
      ELSE o.management_email
    END AS management_email,
    CASE
      WHEN tfa.should_redact_2fa OR NOT o.password_has_access
        OR COALESCE(o.should_redact_billing, true) THEN false
      ELSE COALESCE(si.price_id IN (p.price_y_id, p.price_y_id_us) OR si.price_id = ANY(p.alt_price_y_ids), false)
    END AS is_yearly,
    CASE
      WHEN refresh_state.org_id IS NULL THEN o.stats_updated_at
      ELSE refresh_state.stats_updated_at
    END AS stats_updated_at,
    CASE
      WHEN refresh_state.org_id IS NULL THEN o.stats_refresh_requested_at
      ELSE GREATEST(
        refresh_state.manual_refresh_requested_at,
        refresh_state.stats_refresh_requested_at
      )
    END AS stats_refresh_requested_at,
    CASE
      WHEN COALESCE(o.should_redact_billing, true) THEN NULL::timestamptz
      WHEN poo.id IS NOT NULL THEN
        public.get_next_cron_time('0 3 * * *', NOW())
          + make_interval(mins => poo.preceding_count::int * 4)
      ELSE NULL
    END AS next_stats_update_at,
    CASE
      WHEN tfa.should_redact_2fa OR NOT o.password_has_access
        OR COALESCE(o.should_redact_billing, true) THEN NULL::numeric
      ELSE COALESCE(ucb.available_credits, 0)
    END AS credit_available,
    CASE
      WHEN tfa.should_redact_2fa OR NOT o.password_has_access
        OR COALESCE(o.should_redact_billing, true) THEN NULL::numeric
      ELSE COALESCE(ucb.total_credits, 0)
    END AS credit_total,
    CASE
      WHEN tfa.should_redact_2fa OR NOT o.password_has_access
        OR COALESCE(o.should_redact_billing, true) THEN NULL::timestamptz
      ELSE ucb.next_expiration
    END AS credit_next_expiration,
    tfa.enforcing_2fa,
    tfa."2fa_has_access",
    o.enforce_hashed_api_keys,
    o.password_policy_config,
    o.password_has_access,
    o.require_apikey_expiration,
    o.max_apikey_expiration_days,
    o.enforce_encrypted_bundles,
    o.required_encryption_key
  FROM caller_orgs o
  LEFT JOIN pending_invites pi ON pi.org_id = o.id
  LEFT JOIN rbac_org_roles ror ON ror.org_id = o.id
  LEFT JOIN two_fa_access tfa ON tfa.org_id = o.id
  LEFT JOIN public.stripe_info si ON o.customer_id = si.customer_id
  LEFT JOIN public.plans p ON si.product_id IN (p.stripe_id, p.stripe_id_us)
  LEFT JOIN app_counts ac ON ac.owner_org = o.id
  LEFT JOIN org_credit_balances ucb ON ucb.org_id = o.id
  LEFT JOIN paying_orgs_ordered poo ON poo.id = o.id
  LEFT JOIN LATERAL public.billing_cycle_for_anchor(
    si.subscription_anchor_start,
    si.subscription_anchor_end,
    NOW()
  ) AS bc ON NOT (
    tfa.should_redact_2fa OR NOT o.password_has_access OR COALESCE(o.should_redact_billing, true)
  )
  LEFT JOIN public.org_stats_refresh_state refresh_state ON refresh_state.org_id = o.id;
END;
$$;

ALTER FUNCTION public.get_orgs_v7(userid uuid) OWNER TO postgres;

COMMENT ON FUNCTION public.get_orgs_v7(userid uuid) IS 'Org membership list for a user. Billing/plan/credit fields are null/false when the user lacks org.read_billing for that org.';
