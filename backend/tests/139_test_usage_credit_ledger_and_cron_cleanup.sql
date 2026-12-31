-- Verifies migration
-- 20261230150100_usage_credit_ledger_org_join_and_cron_cleanup.sql:
-- 1. public.usage_credit_ledger preserves security_invoker, security_barrier,
--    columns, grants, and row outputs while pushing org_id predicates into
--    index scans.
-- 2. public.cleanup_frequent_job_details() matches cron.job_run_details.jobid
--    (not job_pid), keeps SECURITY DEFINER + search_path='' + service_role-only
--    grants, and deletes only stale high-frequency job runs.
-- 3. public.idx_tmp_users_last_activity exists, is valid, and is used by
--    cleanup_tmp_users().

BEGIN;

SELECT plan(17);

-- =============================================================================
-- 1. usage_credit_ledger metadata, security options, grants, rows, and plan
-- =============================================================================

SELECT ok(
    EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class AS c
        INNER JOIN pg_catalog.pg_namespace AS n ON c.relnamespace = n.oid
        WHERE
            n.nspname = 'public'
            AND c.relname = 'usage_credit_ledger'
            AND c.relkind = 'v'
            AND 'security_invoker=true' = any(c.reloptions)
            AND 'security_barrier=true' = any(c.reloptions)
    ),
    'usage_credit_ledger preserves security_invoker and security_barrier'
);

SELECT is(
    (
        SELECT pg_catalog.array_agg(a.attname ORDER BY a.attnum)
        FROM pg_catalog.pg_attribute AS a
        WHERE
            a.attrelid = 'public.usage_credit_ledger'::regclass
            AND a.attnum > 0
            AND NOT a.attisdropped
    ),
    ARRAY[
        'id',
        'org_id',
        'transaction_type',
        'amount',
        'balance_after',
        'occurred_at',
        'description',
        'source_ref',
        'overage_event_id',
        'metric',
        'overage_amount',
        'billing_cycle_start',
        'billing_cycle_end',
        'grant_allocations',
        'details'
    ]::name[],
    'usage_credit_ledger preserves exact column names and order'
);

SELECT ok(
    pg_catalog.has_table_privilege(
        'anon', 'public.usage_credit_ledger', 'SELECT'
    )
    AND pg_catalog.has_table_privilege(
        'authenticated', 'public.usage_credit_ledger', 'SELECT'
    )
    AND pg_catalog.has_table_privilege(
        'service_role', 'public.usage_credit_ledger', 'SELECT'
    ),
    'usage_credit_ledger preserves SELECT grants for API roles'
);

-- Seed multi-org data to verify output parity and org_id index pushdown.
DO $$
BEGIN
  PERFORM tests.create_supabase_user(
    'ledger_perf_test_user',
    'ledger-perf-test@example.com',
    '555-555-0199'
  );
END;
$$;

INSERT INTO public.users (id, email, created_at, updated_at)
VALUES (
    tests.get_supabase_uid('ledger_perf_test_user'),
    'ledger-perf-test@example.com',
    pg_catalog.now(),
    pg_catalog.now()
)
ON CONFLICT (id) DO NOTHING;

CREATE TEMP TABLE test_ledger_orgs (
    org_id uuid NOT NULL,
    rn integer NOT NULL
) ON COMMIT DROP;

WITH inserted_orgs AS (
    INSERT INTO public.orgs (id, created_by, name, management_email)
    SELECT
        extensions.gen_random_uuid() AS id,
        tests.get_supabase_uid('ledger_perf_test_user') AS created_by,
        'Ledger Perf Org ' || g AS org_name,
        'ledger-perf-' || g || '@example.com' AS management_email
    FROM pg_catalog.generate_series(1, 40) AS g
    RETURNING id
)

INSERT INTO test_ledger_orgs (org_id, rn)
SELECT
    id,
    row_number() OVER () AS rn
FROM inserted_orgs;

CREATE TEMP TABLE test_ledger_grants (
    grant_id uuid NOT NULL,
    org_id uuid NOT NULL,
    grn integer NOT NULL
) ON COMMIT DROP;

WITH inserted_grants AS (
    INSERT INTO
        public.usage_credit_grants (
            org_id,
            credits_total,
            credits_consumed,
            granted_at,
            expires_at,
            source
        )
    SELECT
        o.org_id,
        1000 AS credits_total,
        10 AS credits_consumed,
        pg_catalog.now() - interval '5 days' AS granted_at,
        pg_catalog.now() + interval '1 year' AS expires_at,
        'manual' AS grant_source
    FROM test_ledger_orgs AS o
    CROSS JOIN pg_catalog.generate_series(1, 2)
    RETURNING id, org_id
)

INSERT INTO test_ledger_grants (grant_id, org_id, grn)
SELECT
    id,
    org_id,
    row_number() OVER (PARTITION BY org_id ORDER BY id) AS grn
FROM inserted_grants;

CREATE TEMP TABLE test_ledger_events (
    event_id uuid NOT NULL,
    org_id uuid NOT NULL,
    created_at timestamptz NOT NULL
) ON COMMIT DROP;

WITH inserted_events AS (
    INSERT INTO
        public.usage_overage_events (
            org_id,
            metric,
            overage_amount,
            credits_estimated,
            credits_debited,
            billing_cycle_start,
            billing_cycle_end,
            created_at,
            details
        )
    SELECT
        o.org_id,
        'mau'::public.credit_metric_type AS metric,
        500 AS overage_amount,
        5 AS credits_estimated,
        5 AS credits_debited,
        current_date - interval '1 month' AS billing_cycle_start,
        current_date AS billing_cycle_end,
        pg_catalog.now() - (e || ' hours')::interval AS created_at,
        pg_catalog.jsonb_build_object('note', 'overage note ' || e) AS details
    FROM test_ledger_orgs AS o
    CROSS JOIN pg_catalog.generate_series(1, 20) AS e
    RETURNING id, org_id, created_at
)

INSERT INTO test_ledger_events (event_id, org_id, created_at)
SELECT
    id,
    org_id,
    created_at
FROM inserted_events;

INSERT INTO
    public.usage_credit_consumptions (
        grant_id,
        org_id,
        overage_event_id,
        metric,
        credits_used,
        applied_at
    )
SELECT
    g.grant_id,
    e.org_id,
    e.event_id,
    'mau'::public.credit_metric_type AS metric,
    2.5 AS credits_used,
    e.created_at
FROM test_ledger_events AS e
INNER JOIN test_ledger_grants AS g ON e.org_id = g.org_id;

ALTER TABLE public.usage_credit_transactions DISABLE TRIGGER USER;

INSERT INTO
    public.usage_credit_transactions (
        org_id,
        grant_id,
        transaction_type,
        amount,
        balance_after,
        occurred_at,
        description,
        source_ref
    )
SELECT
    e.org_id,
    g.grant_id,
    'deduction'::public.credit_transaction_type AS transaction_type,
    -2.5 AS amount,
    990 AS balance_after,
    e.created_at,
    'Overage deduction' AS description,
    pg_catalog.jsonb_build_object(
        'overage_event_id', e.event_id, 'metric', 'mau'
    ) AS source_ref
FROM test_ledger_events AS e
INNER JOIN test_ledger_grants AS g ON e.org_id = g.org_id;

INSERT INTO
    public.usage_credit_transactions (
        org_id,
        grant_id,
        transaction_type,
        amount,
        balance_after,
        occurred_at,
        description,
        source_ref
    )
SELECT
    o.org_id,
    g.grant_id,
    'purchase'::public.credit_transaction_type AS transaction_type,
    10 AS amount,
    1000 AS balance_after,
    pg_catalog.now() - (n || ' minutes')::interval AS occurred_at,
    'Top up ' || n AS description,
    pg_catalog.jsonb_build_object('note', 'purchase ' || n) AS source_ref
FROM test_ledger_orgs AS o
INNER JOIN test_ledger_grants AS g ON o.org_id = g.org_id AND g.grn = 1
CROSS JOIN pg_catalog.generate_series(1, 50) AS n;

ALTER TABLE public.usage_credit_transactions ENABLE TRIGGER USER;

-- Two usage_overage_events indexes start with org_id. With a few events per org
-- they read the same number of pages, so their costs tie and either can win.
-- With a longer history, idx_usage_overage_events_org_time reads fewer pages
-- than the wider org/metric/cycle index. These events have no transactions, so
-- they add no ledger rows.
INSERT INTO
    public.usage_overage_events (
        org_id,
        metric,
        overage_amount,
        credits_estimated,
        credits_debited,
        billing_cycle_start,
        billing_cycle_end,
        created_at
    )
SELECT
    o.org_id,
    'mau'::public.credit_metric_type AS metric,
    500 AS overage_amount,
    5 AS credits_estimated,
    5 AS credits_debited,
    current_date - interval '1 month' AS billing_cycle_start,
    current_date AS billing_cycle_end,
    pg_catalog.now() - (e || ' hours')::interval AS created_at
FROM test_ledger_orgs AS o
CROSS JOIN pg_catalog.generate_series(21, 1020) AS e;

-- Index sizes feed the cost estimate: drop what random UUID page splits and
-- rolled back runs leave behind, or a bloated index can lose to a seq scan.
REINDEX TABLE public.usage_overage_events;
REINDEX TABLE public.usage_credit_consumptions;
REINDEX TABLE public.usage_credit_grants;
REINDEX TABLE public.usage_credit_transactions;

ANALYZE public.usage_overage_events;
ANALYZE public.usage_credit_consumptions;
ANALYZE public.usage_credit_grants;
ANALYZE public.usage_credit_transactions;

SELECT is(
    (
        SELECT count(*)::bigint
        FROM public.usage_credit_ledger AS l
        WHERE
            l.org_id = (
                SELECT tlo.org_id
                FROM test_ledger_orgs AS tlo
                WHERE tlo.rn = 1
            )
            AND l.transaction_type = 'deduction'::public.credit_transaction_type
    ),
    20::bigint,
    'usage_credit_ledger collapses grant deductions per overage event'
);

SELECT is(
    (
        SELECT sum(l.amount)
        FROM public.usage_credit_ledger AS l
        WHERE
            l.org_id = (
                SELECT tlo.org_id
                FROM test_ledger_orgs AS tlo
                WHERE tlo.rn = 1
            )
            AND l.transaction_type = 'deduction'::public.credit_transaction_type
    ),
    -100.000000::numeric,
    'usage_credit_ledger preserves aggregated deduction sum for target org'
);

SELECT is(
    (
        SELECT count(*)::bigint
        FROM public.usage_credit_ledger AS l
        WHERE
            l.org_id = (
                SELECT tlo.org_id
                FROM test_ledger_orgs AS tlo
                WHERE tlo.rn = 1
            )
            AND l.transaction_type = 'purchase'::public.credit_transaction_type
    ),
    50::bigint,
    'usage_credit_ledger preserves non-overage transactions for target org'
);

CREATE TEMP TABLE test_ledger_plan (
    plan_text text NOT NULL
) ON COMMIT DROP;

DO $$
DECLARE
  v_org_id uuid;
  v_plan text := '';
  v_line text;
BEGIN
  SELECT org_id INTO v_org_id FROM test_ledger_orgs WHERE rn = 1;
  FOR v_line IN
    EXECUTE pg_catalog.format(
      'EXPLAIN (FORMAT TEXT) SELECT * FROM public.usage_credit_ledger WHERE org_id = %L::uuid ORDER BY occurred_at DESC, id DESC LIMIT 51',
      v_org_id
    )
  LOOP
    v_plan := v_plan || v_line || E'\n';
  END LOOP;
  INSERT INTO test_ledger_plan (plan_text) VALUES (v_plan);
END;
$$;

SELECT ok(
    (
        SELECT plan_text NOT LIKE '%Seq Scan on usage_credit_transactions%'
        FROM test_ledger_plan
    ),
    'usage_credit_ledger does not seq-scan usage_credit_transactions'
);

SELECT ok(
    (
        SELECT plan_text NOT LIKE '%Seq Scan on usage_credit_consumptions%'
        FROM test_ledger_plan
    ),
    'usage_credit_ledger does not seq-scan usage_credit_consumptions'
);

SELECT ok(
    (
        SELECT
            plan_text LIKE '%idx_usage_credit_transactions_org_time%'
            AND plan_text LIKE '%idx_usage_credit_consumptions_org_time%'
            AND plan_text LIKE '%idx_usage_overage_events_org_time%'
        FROM test_ledger_plan
    ),
    'usage_credit_ledger uses org_id indexes on ledger base tables'
);

-- =============================================================================
-- 2. cleanup_frequent_job_details(): definition, security, grants, and behavior
-- =============================================================================

SELECT ok(
    (
        SELECT
            pg_catalog.pg_get_functiondef(p.oid) LIKE '%WHERE jobid IN%'
            AND pg_catalog.pg_get_functiondef(p.oid) NOT LIKE '%job_pid%'
            AND p.prosecdef
            AND 'search_path=""' = any(p.proconfig)
            AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'
        FROM pg_catalog.pg_proc AS p
        WHERE p.oid = 'public.cleanup_frequent_job_details()'::regprocedure
    ),
    'cleanup_frequent_job_details uses jobid with SECDEF and empty search_path'
);

SELECT ok(
    NOT pg_catalog.has_function_privilege(
        'anon', 'public.cleanup_frequent_job_details()', 'EXECUTE'
    )
    AND NOT pg_catalog.has_function_privilege(
        'authenticated', 'public.cleanup_frequent_job_details()', 'EXECUTE'
    )
    AND pg_catalog.has_function_privilege(
        'service_role', 'public.cleanup_frequent_job_details()', 'EXECUTE'
    ),
    'cleanup_frequent_job_details is executable only by service_role'
);

-- Functional test against cron tables with realistic OS PIDs != jobid.
CREATE TEMP TABLE test_cron_jobs (
    job_label text NOT NULL,
    jobid bigint NOT NULL
) ON COMMIT DROP;

WITH inserted_jobs AS (
    INSERT INTO cron.job (schedule, command, jobname)
    VALUES
        ('5 seconds', 'SELECT 1', 'test_freq_5s_r6_2'),
        ('10 seconds', 'SELECT 1', 'test_freq_10s_r6_2'),
        ('1 seconds', 'SELECT 1', 'test_freq_1s_r6_2'),
        ('*/5 * * * *', 'SELECT 1', 'test_infreq_5m_r6_2')
    RETURNING jobname, jobid
)

INSERT INTO test_cron_jobs (job_label, jobid)
SELECT
    jobname,
    jobid
FROM inserted_jobs;

INSERT INTO
    cron.job_run_details (
        jobid,
        job_pid,
        database,
        username,
        command,
        status,
        start_time,
        end_time
    )
SELECT
    j.jobid,
    900000 + row_number() OVER () AS job_pid,
    current_database() AS db_name,
    current_user AS run_user,
    'SELECT 1' AS cmd,
    'succeeded' AS run_status,
    CASE
        WHEN
            t.age_kind = 'old'
            THEN pg_catalog.now() - interval '2 hours' - interval '1 second'
        ELSE pg_catalog.now() - interval '10 minutes' - interval '1 second'
    END AS start_time,
    CASE
        WHEN t.age_kind = 'old' THEN pg_catalog.now() - interval '2 hours'
        ELSE pg_catalog.now() - interval '10 minutes'
    END AS end_time
FROM test_cron_jobs AS j
CROSS JOIN (VALUES ('old'), ('recent')) AS t (age_kind);

SELECT public.cleanup_frequent_job_details();

SELECT is(
    (
        SELECT count(*)::bigint
        FROM cron.job_run_details AS d
        INNER JOIN test_cron_jobs AS j ON d.jobid = j.jobid
        WHERE
            j.job_label IN (
                'test_freq_5s_r6_2', 'test_freq_10s_r6_2', 'test_freq_1s_r6_2'
            )
            AND d.end_time < pg_catalog.now() - interval '1 hour'
    ),
    0::bigint,
    'cleanup_frequent_job_details deletes >1h runs for 1s/5s/10s jobs'
);

SELECT is(
    (
        SELECT count(*)::bigint
        FROM cron.job_run_details AS d
        INNER JOIN test_cron_jobs AS j ON d.jobid = j.jobid
        WHERE
            j.job_label IN (
                'test_freq_5s_r6_2', 'test_freq_10s_r6_2', 'test_freq_1s_r6_2'
            )
            AND d.end_time >= pg_catalog.now() - interval '1 hour'
    ),
    3::bigint,
    'cleanup_frequent_job_details keeps <1h runs for 1s/5s/10s jobs'
);

SELECT is(
    (
        SELECT count(*)::bigint
        FROM cron.job_run_details AS d
        INNER JOIN test_cron_jobs AS j ON d.jobid = j.jobid
        WHERE j.job_label = 'test_infreq_5m_r6_2'
    ),
    2::bigint,
    'cleanup_frequent_job_details preserves non-frequent cron job run details'
);

-- =============================================================================
-- 3. tmp_users expression index and cleanup_tmp_users() plan + behavior
-- =============================================================================

SELECT ok(
    EXISTS (
        SELECT 1
        FROM pg_catalog.pg_index AS i
        INNER JOIN pg_catalog.pg_class AS c ON i.indexrelid = c.oid
        INNER JOIN pg_catalog.pg_namespace AS n ON c.relnamespace = n.oid
        WHERE
            n.nspname = 'public'
            AND c.relname = 'idx_tmp_users_last_activity'
            AND i.indisvalid
    ),
    'idx_tmp_users_last_activity exists and is valid'
);

ALTER TABLE public.tmp_users DISABLE TRIGGER USER;

INSERT INTO
    public.tmp_users (
        email,
        org_id,
        invite_magic_string,
        first_name,
        last_name,
        created_at,
        updated_at
    )
SELECT
    'tmp-idx-test-' || g || '@example.com' AS email,
    (
        SELECT tlo.org_id
        FROM test_ledger_orgs AS tlo
        WHERE tlo.rn = 1
    ) AS org_id,
    'tmp_idx_magic_' || g AS invite_magic_string,
    'First' AS first_name,
    'Last' AS last_name,
    CASE
        WHEN g <= 5 THEN pg_catalog.now() - interval '10 days'
        WHEN g = 6 THEN pg_catalog.now() - interval '10 days'
        ELSE pg_catalog.now() - ((g % 6) || ' days')::interval
    END AS created_at,
    CASE
        WHEN g <= 5 THEN pg_catalog.now() - interval '8 days'
        WHEN g = 6 THEN pg_catalog.now() - interval '1 day'
        ELSE pg_catalog.now() - ((g % 6) || ' days')::interval
    END AS updated_at
FROM pg_catalog.generate_series(1, 2000) AS g;

ALTER TABLE public.tmp_users ENABLE TRIGGER USER;

ANALYZE public.tmp_users;

CREATE TEMP TABLE test_tmp_users_plan (
    plan_text text NOT NULL
) ON COMMIT DROP;

DO $$
DECLARE
  v_plan text := '';
  v_line text;
BEGIN
  FOR v_line IN
    EXPLAIN (FORMAT TEXT)
    DELETE FROM public.tmp_users
    WHERE GREATEST(updated_at, created_at) < NOW() - INTERVAL '7 days'
  LOOP
    v_plan := v_plan || v_line || E'\n';
  END LOOP;
  INSERT INTO test_tmp_users_plan (plan_text) VALUES (v_plan);
END;
$$;

SELECT ok(
    (
        SELECT
            plan_text LIKE '%idx_tmp_users_last_activity%'
            AND plan_text NOT LIKE '%Seq Scan on tmp_users%'
        FROM test_tmp_users_plan
    ),
    'cleanup_tmp_users delete uses idx_tmp_users_last_activity index'
);

SELECT public.cleanup_tmp_users();

SELECT is(
    (
        SELECT
            count(*) FILTER (
                WHERE invite_magic_string IN (
                    'tmp_idx_magic_1',
                    'tmp_idx_magic_2',
                    'tmp_idx_magic_3',
                    'tmp_idx_magic_4',
                    'tmp_idx_magic_5'
                )
            )::text
            || ':'
            || count(*) FILTER (
                WHERE invite_magic_string = 'tmp_idx_magic_6'
            )::text
        FROM public.tmp_users
        WHERE invite_magic_string LIKE 'tmp_idx_magic_%'
    ),
    '0:1',
    'cleanup_tmp_users deletes expired rows and keeps recent updated_at'
);

SELECT * FROM finish(); -- noqa: AM04

ROLLBACK;
