// Written by `reylo generate typescript` from backend/functions/_backend/utils/billing_queries: edit the queries and run it again, never this file.
import * as reylo from "reylo/module";
import type { Json, JsonInput, Query, QueryColumns } from "reylo";

export const abandonTrialScheduleRecovery = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH abandoned AS (\n  DELETE FROM public.trial_schedule_recovery\n  WHERE customer_id = :customerId\n    AND attempt_id = :attemptId::uuid\n    AND activation IS NULL\n    AND (NOT :noOrphans::boolean OR verify_empty_after <= pg_catalog.now())\n  RETURNING customer_id, attempt_id, billing_account\n)\nINSERT INTO public.trial_activation_receipts (customer_id, attempt_id, billing_account, committed)\nSELECT customer_id, attempt_id, billing_account, false FROM abandoned\n",
  params: ["customerId","attemptId","noOrphans"],
  cardinality: "none",
  text: "WITH abandoned AS (\n  DELETE FROM public.trial_schedule_recovery\n  WHERE customer_id = $1\n    AND attempt_id = $2::uuid\n    AND activation IS NULL\n    AND (NOT $3::boolean OR verify_empty_after <= pg_catalog.now())\n  RETURNING customer_id, attempt_id, billing_account\n)\nINSERT INTO public.trial_activation_receipts (customer_id, attempt_id, billing_account, committed)\nSELECT customer_id, attempt_id, billing_account, false FROM abandoned",
  order: ["customerId","attemptId","noOrphans"],
  marks: [[87,89],[111,113],[160,162]],
  inputs: {"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"attemptId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"noOrphans":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/utils/billing_queries/stripe/abandon_trial_schedule_recovery.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<abandonTrialScheduleRecovery.Params, abandonTrialScheduleRecovery.Row, "none", "postgres", abandonTrialScheduleRecovery.QueryError> & QueryColumns<abandonTrialScheduleRecovery.Row> & {
  readonly source: string;
  readonly "~standard": abandonTrialScheduleRecovery.StandardQuery;
};
export declare namespace abandonTrialScheduleRecovery {
  type Params = { customerId: string; attemptId: string; noOrphans: boolean };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const acquireSessionAdvisoryLock = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT pg_catalog.pg_advisory_lock(pg_catalog.hashtext(:lockKey))\n",
  params: ["lockKey"],
  cardinality: "one",
  value: true,
  text: "SELECT pg_catalog.pg_advisory_lock(pg_catalog.hashtext($1))",
  order: ["lockKey"],
  marks: [[55,57]],
  inputs: {"lockKey":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["pg_advisory_lock","text"]],
  row: (v) => ({ "pg_advisory_lock": v[0] }),
  outer: {},
  source: "backend/functions/_backend/utils/billing_queries/onboarding/acquire_session_advisory_lock.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<acquireSessionAdvisoryLock.Params, acquireSessionAdvisoryLock.Row, "one", "postgres", acquireSessionAdvisoryLock.QueryError> & QueryColumns<acquireSessionAdvisoryLock.Row> & {
  readonly source: string;
  readonly "~standard": acquireSessionAdvisoryLock.StandardQuery;
};
export declare namespace acquireSessionAdvisoryLock {
  type Params = { lockKey: string };
  type Row = string | null;
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "pg_advisory_lock"; decode(value: string): string }] } }
}

export const activateCardTrialAndRecordReceipt = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT\n    :customerId::text AS customer_id,\n    :orgId::uuid AS org_id,\n    :attemptId::uuid AS attempt_id\n), activated AS (\n  UPDATE public.stripe_info s\n  SET product_id = :productId, trial_at = :trialStart::timestamptz, canceled_at = NULL, status = NULL, is_good_plan = true\n  FROM public.orgs o, input\n  WHERE s.customer_id = input.customer_id\n    AND o.id = input.org_id\n    AND o.customer_id = s.customer_id\n    AND s.paid_at IS NULL\n    AND s.subscription_id IS NULL\n    AND s.status IS DISTINCT FROM 'deleted'\n    AND s.status IS DISTINCT FROM 'succeeded'\n    AND (s.canceled_at IS NULL OR (s.status = 'canceled' AND s.canceled_at = s.trial_at))\n    AND (ABS(EXTRACT(EPOCH FROM (s.trial_at - o.created_at))) <= 300\n      OR (o.created_by = :createdBy::nullable(uuid) AND s.trial_at = :expectedTrialAt::nullable(timestamptz) AND s.trial_at > o.created_at + interval '5 minutes'\n        AND s.trial_at BETWEEN s.created_at - interval '5 minutes' AND s.created_at))\n    AND EXISTS (SELECT 1 FROM public.trial_schedule_recovery WHERE customer_id = input.customer_id AND attempt_id = input.attempt_id FOR UPDATE)\n  RETURNING s.customer_id\n), receipt AS (\n  INSERT INTO public.trial_activation_receipts (customer_id, attempt_id, billing_account, org_id)\n  SELECT activated.customer_id, input.attempt_id, :billingAccount, input.org_id\n  FROM activated\n  CROSS JOIN input\n  RETURNING customer_id\n)\nUPDATE public.trial_schedule_recovery r\nSET activation = :activation::jsonb\nFROM receipt\nWHERE r.customer_id = receipt.customer_id\nRETURNING r.customer_id\n",
  params: ["customerId","orgId","attemptId","productId","trialStart","createdBy","expectedTrialAt","billingAccount","activation"],
  cardinality: "maybeOne",
  text: "WITH input AS (\n  SELECT\n    $1::text AS customer_id,\n    $2::uuid AS org_id,\n    $3::uuid AS attempt_id\n), activated AS (\n  UPDATE public.stripe_info s\n  SET product_id = $4, trial_at = $5::timestamptz, canceled_at = NULL, status = NULL, is_good_plan = true\n  FROM public.orgs o, input\n  WHERE s.customer_id = input.customer_id\n    AND o.id = input.org_id\n    AND o.customer_id = s.customer_id\n    AND s.paid_at IS NULL\n    AND s.subscription_id IS NULL\n    AND s.status IS DISTINCT FROM 'deleted'\n    AND s.status IS DISTINCT FROM 'succeeded'\n    AND (s.canceled_at IS NULL OR (s.status = 'canceled' AND s.canceled_at = s.trial_at))\n    AND (ABS(EXTRACT(EPOCH FROM (s.trial_at - o.created_at))) <= 300\n      OR (o.created_by = $6::uuid AND s.trial_at = $7::timestamptz AND s.trial_at > o.created_at + interval '5 minutes'\n        AND s.trial_at BETWEEN s.created_at - interval '5 minutes' AND s.created_at))\n    AND EXISTS (SELECT 1 FROM public.trial_schedule_recovery WHERE customer_id = input.customer_id AND attempt_id = input.attempt_id FOR UPDATE)\n  RETURNING s.customer_id\n), receipt AS (\n  INSERT INTO public.trial_activation_receipts (customer_id, attempt_id, billing_account, org_id)\n  SELECT activated.customer_id, input.attempt_id, $8, input.org_id\n  FROM activated\n  CROSS JOIN input\n  RETURNING customer_id\n)\nUPDATE public.trial_schedule_recovery r\nSET activation = $9::jsonb\nFROM receipt\nWHERE r.customer_id = receipt.customer_id\nRETURNING r.customer_id",
  order: ["customerId","orgId","attemptId","productId","trialStart","createdBy","expectedTrialAt","billingAccount","activation"],
  marks: [[29,31],[58,60],[82,84],[172,174],[187,189],[729,731],[755,757],[1245,1247],[1381,1383]],
  inputs: {"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"attemptId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"productId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"trialStart":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"createdBy":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true},"expectedTrialAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":true},"billingAccount":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"activation":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false}},
  columns: [["customer_id","text"]],
  row: (v) => ({ "customer_id": v[0] }),
  jsonWriter: reylo.jsonWriter,
  valueChecks: { time: reylo.timeCheck },
  source: "backend/functions/_backend/utils/billing_queries/stripe/activate_card_trial_and_record_receipt.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<activateCardTrialAndRecordReceipt.Params, activateCardTrialAndRecordReceipt.Row, "maybeOne", "postgres", activateCardTrialAndRecordReceipt.QueryError> & QueryColumns<activateCardTrialAndRecordReceipt.Row> & {
  readonly source: string;
  readonly "~standard": activateCardTrialAndRecordReceipt.StandardQuery;
};
export declare namespace activateCardTrialAndRecordReceipt {
  type Params = { customerId: string; orgId: string; attemptId: string; productId: string; trialStart: string; createdBy?: string | null; expectedTrialAt?: string | null; billingAccount: string; activation: JsonInput };
  type Row = { customer_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "customer_id"; decode(value: string): string }] } }
}

export const applyAppOnboardingSignals = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH signals AS (\n  SELECT * FROM pg_catalog.jsonb_to_recordset(:signals::jsonb) AS s(\n    app_id varchar, last_device_at timestamptz,\n    has_app_store boolean, has_testflight boolean, has_play_unknown boolean,\n    has_native boolean, has_install_source boolean,\n    first_bundle_at timestamptz, last_bundle_at timestamptz,\n    first_install_at timestamptz, last_install_at timestamptz,\n    first_build_at timestamptz, first_success_at timestamptz, last_build_at timestamptz\n  )\n), computed AS MATERIALIZED (\n  SELECT a.app_id, pg_catalog.jsonb_set(\n    a.onboarding, '{features}',\n    COALESCE(a.onboarding->'features', '{}'::jsonb) || pg_catalog.jsonb_build_object(\n      'cli_install', public.merge_app_onboarding_feature(\n        a.onboarding->'features'->'cli_install', s.last_device_at,\n        s.last_device_at, s.last_device_at, NULL),\n      'ota', public.merge_app_onboarding_feature(\n        a.onboarding->'features'->'ota', s.first_bundle_at, s.first_install_at,\n        GREATEST(s.last_install_at, s.last_bundle_at),\n        CASE\n          WHEN s.has_app_store THEN 'store_live'\n          WHEN s.has_testflight THEN 'testflight'\n          WHEN s.has_play_unknown THEN 'play_unknown'\n          WHEN s.has_native THEN 'native_unknown'\n          WHEN s.has_install_source THEN 'local_only'\n          ELSE 'no_device'\n        END),\n      'builder', public.merge_app_onboarding_feature(\n        a.onboarding->'features'->'builder', s.first_build_at,\n        s.first_success_at, s.last_build_at, NULL)\n    ), true\n  ) AS new_onboarding\n  FROM public.apps a\n  JOIN signals s ON s.app_id = a.app_id\n  JOIN public.app_onboarding state ON state.app_id = s.app_id\n  WHERE state.refreshed_at IS NULL OR state.refreshed_at < :queuedAt::timestamptz\n), updated AS (\n  UPDATE public.apps a SET onboarding = computed.new_onboarding\n  FROM computed\n  WHERE a.app_id = computed.app_id\n    AND a.onboarding IS DISTINCT FROM computed.new_onboarding\n  RETURNING a.app_id\n)\nINSERT INTO public.app_onboarding (app_id, refreshed_at)\nSELECT app_id, pg_catalog.now() FROM computed\nON CONFLICT (app_id) DO UPDATE\nSET refreshed_at = EXCLUDED.refreshed_at\nRETURNING app_id\n",
  params: ["signals","queuedAt"],
  cardinality: "many",
  text: "WITH signals AS (\n  SELECT * FROM pg_catalog.jsonb_to_recordset($1::jsonb) AS s(\n    app_id varchar, last_device_at timestamptz,\n    has_app_store boolean, has_testflight boolean, has_play_unknown boolean,\n    has_native boolean, has_install_source boolean,\n    first_bundle_at timestamptz, last_bundle_at timestamptz,\n    first_install_at timestamptz, last_install_at timestamptz,\n    first_build_at timestamptz, first_success_at timestamptz, last_build_at timestamptz\n  )\n), computed AS MATERIALIZED (\n  SELECT a.app_id, pg_catalog.jsonb_set(\n    a.onboarding, '{features}',\n    COALESCE(a.onboarding->'features', '{}'::jsonb) || pg_catalog.jsonb_build_object(\n      'cli_install', public.merge_app_onboarding_feature(\n        a.onboarding->'features'->'cli_install', s.last_device_at,\n        s.last_device_at, s.last_device_at, NULL),\n      'ota', public.merge_app_onboarding_feature(\n        a.onboarding->'features'->'ota', s.first_bundle_at, s.first_install_at,\n        GREATEST(s.last_install_at, s.last_bundle_at),\n        CASE\n          WHEN s.has_app_store THEN 'store_live'\n          WHEN s.has_testflight THEN 'testflight'\n          WHEN s.has_play_unknown THEN 'play_unknown'\n          WHEN s.has_native THEN 'native_unknown'\n          WHEN s.has_install_source THEN 'local_only'\n          ELSE 'no_device'\n        END),\n      'builder', public.merge_app_onboarding_feature(\n        a.onboarding->'features'->'builder', s.first_build_at,\n        s.first_success_at, s.last_build_at, NULL)\n    ), true\n  ) AS new_onboarding\n  FROM public.apps a\n  JOIN signals s ON s.app_id = a.app_id\n  JOIN public.app_onboarding state ON state.app_id = s.app_id\n  WHERE state.refreshed_at IS NULL OR state.refreshed_at < $2::timestamptz\n), updated AS (\n  UPDATE public.apps a SET onboarding = computed.new_onboarding\n  FROM computed\n  WHERE a.app_id = computed.app_id\n    AND a.onboarding IS DISTINCT FROM computed.new_onboarding\n  RETURNING a.app_id\n)\nINSERT INTO public.app_onboarding (app_id, refreshed_at)\nSELECT app_id, pg_catalog.now() FROM computed\nON CONFLICT (app_id) DO UPDATE\nSET refreshed_at = EXCLUDED.refreshed_at\nRETURNING app_id",
  order: ["signals","queuedAt"],
  marks: [[64,66],[1719,1721]],
  inputs: {"signals":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false},"queuedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [["app_id","text"]],
  row: (v) => ({ "app_id": v[0] }),
  jsonWriter: reylo.jsonWriter,
  valueChecks: { time: reylo.timeCheck },
  source: "backend/functions/_backend/utils/billing_queries/onboarding/apply_app_onboarding_signals.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<applyAppOnboardingSignals.Params, applyAppOnboardingSignals.Row, "many", "postgres", applyAppOnboardingSignals.QueryError> & QueryColumns<applyAppOnboardingSignals.Row> & {
  readonly source: string;
  readonly "~standard": applyAppOnboardingSignals.StandardQuery;
};
export declare namespace applyAppOnboardingSignals {
  type Params = { signals: JsonInput; queuedAt: string };
  type Row = { app_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }] } }
}

export const applyUsageOverage = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT * FROM public.apply_usage_overage(\n  p_org_id => :orgId::uuid,\n  p_metric => :metric::public.credit_metric_type,\n  p_overage_amount => :overageAmount::numeric,\n  p_billing_cycle_start => :billingCycleStart::timestamptz,\n  p_billing_cycle_end => :billingCycleEnd::timestamptz,\n  p_details => :details::jsonb,\n  p_included_amount => :includedAmount::numeric\n)\n",
  params: ["orgId","metric","overageAmount","billingCycleStart","billingCycleEnd","details","includedAmount"],
  cardinality: "many",
  text: "SELECT * FROM public.apply_usage_overage(\n  p_org_id => $1::uuid,\n  p_metric => $2::public.credit_metric_type,\n  p_overage_amount => $3::numeric,\n  p_billing_cycle_start => $4::timestamptz,\n  p_billing_cycle_end => $5::timestamptz,\n  p_details => $6::jsonb,\n  p_included_amount => $7::numeric\n)",
  order: ["orgId","metric","overageAmount","billingCycleStart","billingCycleEnd","details","includedAmount"],
  marks: [[56,58],[80,82],[133,135],[173,175],[215,217],[247,249],[281,283]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"metric":{"type":{"kind":"enum","type":{"kind":"string"},"values":[{"value":"mau"},{"value":"bandwidth"},{"value":"storage"},{"value":"build_time"},{"value":"terminal_time"}],"label":"public.credit_metric_type"},"kind":"text","nullable":false},"overageAmount":{"type":{"kind":"decimal","min_scale":0,"max_scale":16383,"exclusive_min":"-1e131072","exclusive_max":"1e131072","infinity":true,"nan":true,"label":"numeric"},"kind":"decimal","nullable":false},"billingCycleStart":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"billingCycleEnd":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"details":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false},"includedAmount":{"type":{"kind":"decimal","min_scale":0,"max_scale":16383,"exclusive_min":"-1e131072","exclusive_max":"1e131072","infinity":true,"nan":true,"label":"numeric"},"kind":"decimal","nullable":false}},
  columns: [["overage_amount","decimal"],["credits_required","decimal"],["credits_applied","decimal"],["credits_remaining","decimal"],["credit_step_id","int8"],["overage_covered","decimal"],["overage_unpaid","decimal"],["overage_event_id","text"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "overage_amount": v[0], "credits_required": v[1], "credits_applied": v[2], "credits_remaining": v[3], "credit_step_id": v[4], "overage_covered": v[5], "overage_unpaid": v[6], "overage_event_id": v[7] }),
  jsonWriter: reylo.jsonWriter,
  valueChecks: { time: reylo.timeCheck, nonFinite: reylo.nonFiniteCheck },
  outer: {},
  source: "backend/functions/_backend/utils/billing_queries/plans/apply_usage_overage.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<applyUsageOverage.Params, applyUsageOverage.Row, "many", "postgres", applyUsageOverage.QueryError> & QueryColumns<applyUsageOverage.Row> & {
  readonly source: string;
  readonly "~standard": applyUsageOverage.StandardQuery;
};
export declare namespace applyUsageOverage {
  type Params = { orgId: string; metric: "mau" | "bandwidth" | "storage" | "build_time" | "terminal_time"; overageAmount: string; billingCycleStart: string; billingCycleEnd: string; details: JsonInput; includedAmount: string };
  type Row = { overage_amount: string | null; credits_required: string | null; credits_applied: string | null; credits_remaining: string | null; credit_step_id: bigint | null; overage_covered: string | null; overage_unpaid: string | null; overage_event_id: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "overage_amount"; decode(value: string): string }, { readonly name: "credits_required"; decode(value: string): string }, { readonly name: "credits_applied"; decode(value: string): string }, { readonly name: "credits_remaining"; decode(value: string): string }, { readonly name: "credit_step_id"; decode(value: string): bigint }, { readonly name: "overage_covered"; decode(value: string): string }, { readonly name: "overage_unpaid"; decode(value: string): string }, { readonly name: "overage_event_id"; decode(value: string): string }] } }
}

export const backoffSweptUserAhaEmailSyncLease = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH\n  normalized_aliases AS (\n    SELECT COALESCE(array_agg(DISTINCT alias ORDER BY alias), '{}'::text[]) AS aliases\n    FROM (\n      SELECT lower(btrim(alias)) AS alias\n      FROM unnest(:aliases::text[]) AS alias\n      WHERE alias IS NOT NULL AND btrim(alias) <> ''\n    ) AS raw_aliases\n  ),\n  backed_off AS (\n    UPDATE public.user_aha_email_sync_leases AS l\n    SET\n      sweep_token = NULL,\n      last_backoff_token = :repairLeaseKey::text,\n      sweep_attempts = LEAST(l.sweep_attempts + 1, 1000000),\n      expires_at = :backoffUntil::timestamptz,\n      revision = nextval('public.user_aha_email_sync_leases_revision_seq'::regclass),\n      updated_at = now()\n    WHERE (\n      l.lease_key = :leaseKey::text\n      OR l.lease_key = :repairLeaseKey::text\n    )\n      AND l.sweep_token = :sweepToken::text\n    RETURNING l.lease_key, l.sweep_attempts, l.expires_at\n  ),\n  already_backed_off AS (\n    SELECT l.lease_key, l.sweep_attempts, l.expires_at\n    FROM public.user_aha_email_sync_leases AS l\n    WHERE NOT EXISTS (SELECT 1 FROM backed_off)\n      AND l.last_backoff_token = :repairLeaseKey::text\n  ),\n  recreated_repair_lease AS (\n    INSERT INTO public.user_aha_email_sync_leases (\n      lease_key,\n      user_id,\n      aliases,\n      expires_at,\n      sweep_token,\n      last_backoff_token,\n      sweep_attempts,\n      updated_at\n    )\n    SELECT\n      :repairLeaseKey::text,\n      :userId::uuid,\n      na.aliases,\n      :backoffUntil::timestamptz,\n      NULL,\n      :repairLeaseKey::text,\n      LEAST(GREATEST(:sweepAttempts::integer, 0) + 1, 1000000),\n      now()\n    FROM normalized_aliases AS na\n    WHERE NOT EXISTS (SELECT 1 FROM backed_off)\n      AND NOT EXISTS (SELECT 1 FROM already_backed_off)\n      AND :preserveOnMissing::boolean IS TRUE\n      AND cardinality(na.aliases) > 0\n    ON CONFLICT DO NOTHING\n    RETURNING lease_key, sweep_attempts, expires_at\n  )\nSELECT lease_key, sweep_attempts, expires_at\nFROM backed_off\nUNION ALL\nSELECT lease_key, sweep_attempts, expires_at\nFROM already_backed_off\nUNION ALL\nSELECT lease_key, sweep_attempts, expires_at\nFROM recreated_repair_lease\nLIMIT 1\n",
  params: ["aliases","repairLeaseKey","backoffUntil","leaseKey","sweepToken","userId","sweepAttempts","preserveOnMissing"],
  cardinality: "maybeOne",
  text: "WITH\n  normalized_aliases AS (\n    SELECT COALESCE(array_agg(DISTINCT alias ORDER BY alias), '{}'::text[]) AS aliases\n    FROM (\n      SELECT lower(btrim(alias)) AS alias\n      FROM unnest($1::text[]) AS alias\n      WHERE alias IS NOT NULL AND btrim(alias) <> ''\n    ) AS raw_aliases\n  ),\n  backed_off AS (\n    UPDATE public.user_aha_email_sync_leases AS l\n    SET\n      sweep_token = NULL,\n      last_backoff_token = $2::text,\n      sweep_attempts = LEAST(l.sweep_attempts + 1, 1000000),\n      expires_at = $3::timestamptz,\n      revision = nextval('public.user_aha_email_sync_leases_revision_seq'::regclass),\n      updated_at = now()\n    WHERE (\n      l.lease_key = $4::text\n      OR l.lease_key = $2::text\n    )\n      AND l.sweep_token = $5::text\n    RETURNING l.lease_key, l.sweep_attempts, l.expires_at\n  ),\n  already_backed_off AS (\n    SELECT l.lease_key, l.sweep_attempts, l.expires_at\n    FROM public.user_aha_email_sync_leases AS l\n    WHERE NOT EXISTS (SELECT 1 FROM backed_off)\n      AND l.last_backoff_token = $2::text\n  ),\n  recreated_repair_lease AS (\n    INSERT INTO public.user_aha_email_sync_leases (\n      lease_key,\n      user_id,\n      aliases,\n      expires_at,\n      sweep_token,\n      last_backoff_token,\n      sweep_attempts,\n      updated_at\n    )\n    SELECT\n      $2::text,\n      $6::uuid,\n      na.aliases,\n      $3::timestamptz,\n      NULL,\n      $2::text,\n      LEAST(GREATEST($7::integer, 0) + 1, 1000000),\n      now()\n    FROM normalized_aliases AS na\n    WHERE NOT EXISTS (SELECT 1 FROM backed_off)\n      AND NOT EXISTS (SELECT 1 FROM already_backed_off)\n      AND $8::boolean IS TRUE\n      AND cardinality(na.aliases) > 0\n    ON CONFLICT DO NOTHING\n    RETURNING lease_key, sweep_attempts, expires_at\n  )\nSELECT lease_key, sweep_attempts, expires_at\nFROM backed_off\nUNION ALL\nSELECT lease_key, sweep_attempts, expires_at\nFROM already_backed_off\nUNION ALL\nSELECT lease_key, sweep_attempts, expires_at\nFROM recreated_repair_lease\nLIMIT 1",
  order: ["aliases","repairLeaseKey","backoffUntil","leaseKey","sweepToken","userId","sweepAttempts","preserveOnMissing"],
  marks: [[189,191],[418,420],[508,510],[668,670],[700,702],[741,743],[1023,1025],[1291,1293],[1307,1309],[1341,1343],[1376,1378],[1407,1409],[1598,1600]],
  inputs: {"aliases":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"repairLeaseKey":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"backoffUntil":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"leaseKey":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"sweepToken":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"sweepAttempts":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false},"preserveOnMissing":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false}},
  columns: [["lease_key","text"],["sweep_attempts","int"],["expires_at","timestamptz"]],
  readers: { int: reylo.readNumber, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "lease_key": v[0], "sweep_attempts": v[1], "expires_at": v[2] }),
  valueChecks: { time: reylo.timeCheck },
  outer: {"limit":true,"writes":true},
  source: "backend/functions/_backend/utils/billing_queries/bento/backoff_swept_user_aha_email_sync_lease.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<backoffSweptUserAhaEmailSyncLease.Params, backoffSweptUserAhaEmailSyncLease.Row, "maybeOne", "postgres", backoffSweptUserAhaEmailSyncLease.QueryError> & QueryColumns<backoffSweptUserAhaEmailSyncLease.Row> & {
  readonly source: string;
  readonly "~standard": backoffSweptUserAhaEmailSyncLease.StandardQuery;
};
export declare namespace backoffSweptUserAhaEmailSyncLease {
  type Params = { aliases: string[]; repairLeaseKey: string; backoffUntil: string; leaseKey: string; sweepToken: string; userId: string; sweepAttempts: number; preserveOnMissing: boolean };
  type Row = { lease_key: string; sweep_attempts: number; expires_at: string };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "aliases" | "expires_at" | "lease_key" | "revision" | "sweep_attempts" | "updated_at" | "user_id"; table: "user_aha_email_sync_leases" };
    "23505": { constraint: "idx_user_aha_email_sync_leases_last_backoff_token" | "user_aha_email_sync_leases_pkey"; table: "user_aha_email_sync_leases" };
    "23514": { constraint: "user_aha_email_sync_leases_revision_positive" | "user_aha_email_sync_leases_sweep_attempts_nonnegative"; table: "user_aha_email_sync_leases" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "lease_key"; decode(value: string): string }, { readonly name: "sweep_attempts"; decode(value: string): number }, { readonly name: "expires_at"; decode(value: string): string }] } }
}

export const bulkUpdateAppOnboarding = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.apps AS app\nSET onboarding = updated.onboarding, updated_at = now()\nFROM pg_catalog.jsonb_to_recordset(:updates::jsonb)\n  AS updated(app_id varchar, onboarding jsonb)\nWHERE app.app_id = updated.app_id\n",
  params: ["updates"],
  cardinality: "none",
  text: "UPDATE public.apps AS app\nSET onboarding = updated.onboarding, updated_at = now()\nFROM pg_catalog.jsonb_to_recordset($1::jsonb)\n  AS updated(app_id varchar, onboarding jsonb)\nWHERE app.app_id = updated.app_id",
  order: ["updates"],
  marks: [[117,119]],
  inputs: {"updates":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false}},
  columns: [],
  jsonWriter: reylo.jsonWriter,
  source: "backend/functions/_backend/utils/billing_queries/onboarding/bulk_update_app_onboarding.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<bulkUpdateAppOnboarding.Params, bulkUpdateAppOnboarding.Row, "none", "postgres", bulkUpdateAppOnboarding.QueryError> & QueryColumns<bulkUpdateAppOnboarding.Row> & {
  readonly source: string;
  readonly "~standard": bulkUpdateAppOnboarding.StandardQuery;
};
export declare namespace bulkUpdateAppOnboarding {
  type Params = { updates: JsonInput };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const checkEmailNotDeleted = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.is_not_deleted(email_check => :emailHash::varchar) AS not_deleted\n",
  params: ["emailHash"],
  cardinality: "one",
  readOnly: true,
  text: "SELECT public.is_not_deleted(email_check => $1::varchar) AS not_deleted",
  order: ["emailHash"],
  marks: [[44,46]],
  inputs: {"emailHash":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false}},
  columns: [["not_deleted","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "not_deleted": v[0] }),
  outer: {},
  source: "backend/functions/_backend/utils/billing_queries/users/check_email_not_deleted.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<checkEmailNotDeleted.Params, checkEmailNotDeleted.Row, "one", "postgres", checkEmailNotDeleted.QueryError> & QueryColumns<checkEmailNotDeleted.Row> & {
  readonly source: string;
  readonly "~standard": checkEmailNotDeleted.StandardQuery;
};
export declare namespace checkEmailNotDeleted {
  type Params = { emailHash: string };
  type Row = { not_deleted: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "not_deleted"; decode(value: string): boolean }] } }
}

export const checkOrphanTrialWebhookRoute = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT\n    :attemptId::uuid AS attempt_id,\n    :customerId::text AS customer_id,\n    :billingAccount::text AS billing_account\n)\nSELECT 1 AS found\nFROM public.trial_schedule_recovery r\nCROSS JOIN input\nWHERE r.attempt_id = input.attempt_id AND r.customer_id = input.customer_id AND r.billing_account = input.billing_account\nUNION ALL\nSELECT 1 AS found\nFROM public.trial_activation_receipts t\nCROSS JOIN input\nWHERE t.attempt_id = input.attempt_id AND t.customer_id = input.customer_id AND t.billing_account = input.billing_account\n  AND (NOT t.committed OR t.deleted_at IS NOT NULL)\n",
  params: ["attemptId","customerId","billingAccount"],
  cardinality: "many",
  readOnly: true,
  text: "WITH input AS (\n  SELECT\n    $1::uuid AS attempt_id,\n    $2::text AS customer_id,\n    $3::text AS billing_account\n)\nSELECT 1 AS found\nFROM public.trial_schedule_recovery r\nCROSS JOIN input\nWHERE r.attempt_id = input.attempt_id AND r.customer_id = input.customer_id AND r.billing_account = input.billing_account\nUNION ALL\nSELECT 1 AS found\nFROM public.trial_activation_receipts t\nCROSS JOIN input\nWHERE t.attempt_id = input.attempt_id AND t.customer_id = input.customer_id AND t.billing_account = input.billing_account\n  AND (NOT t.committed OR t.deleted_at IS NOT NULL)",
  order: ["attemptId","customerId","billingAccount"],
  marks: [[29,31],[57,59],[86,88]],
  inputs: {"attemptId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"billingAccount":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["found","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "found": v[0] }),
  outer: {},
  source: "backend/functions/_backend/utils/billing_queries/stripe/check_orphan_trial_webhook_route.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<checkOrphanTrialWebhookRoute.Params, checkOrphanTrialWebhookRoute.Row, "many", "postgres", checkOrphanTrialWebhookRoute.QueryError> & QueryColumns<checkOrphanTrialWebhookRoute.Row> & {
  readonly source: string;
  readonly "~standard": checkOrphanTrialWebhookRoute.StandardQuery;
};
export declare namespace checkOrphanTrialWebhookRoute {
  type Params = { attemptId: string; customerId: string; billingAccount: string };
  type Row = { found: 1 };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "found"; decode(value: string): 1 }] } }
}

export const checkTrialActivationCommitted = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT 1 AS found\nFROM public.trial_activation_receipts\nWHERE attempt_id = :attemptId::uuid AND customer_id = :customerId AND committed AND deleted_at IS NULL\n",
  params: ["attemptId","customerId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT 1 AS found\nFROM public.trial_activation_receipts\nWHERE attempt_id = $1::uuid AND customer_id = $2 AND committed AND deleted_at IS NULL",
  order: ["attemptId","customerId"],
  marks: [[75,77],[102,104]],
  inputs: {"attemptId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["found","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "found": v[0] }),
  outer: {},
  source: "backend/functions/_backend/utils/billing_queries/stripe/check_trial_activation_committed.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<checkTrialActivationCommitted.Params, checkTrialActivationCommitted.Row, "maybeOne", "postgres", checkTrialActivationCommitted.QueryError> & QueryColumns<checkTrialActivationCommitted.Row> & {
  readonly source: string;
  readonly "~standard": checkTrialActivationCommitted.StandardQuery;
};
export declare namespace checkTrialActivationCommitted {
  type Params = { attemptId: string; customerId: string };
  type Row = { found: 1 };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "found"; decode(value: string): 1 }] } }
}

export const claimAbandonedTrialActivationReceipt = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.trial_activation_receipts\nSET retry_at = pg_catalog.now() + interval '15 minutes'\nWHERE attempt_id = :attemptId::uuid AND customer_id = :customerId AND (NOT committed OR deleted_at IS NOT NULL)\nRETURNING deleted_at, billing_account\n",
  params: ["attemptId","customerId"],
  cardinality: "maybeOne",
  text: "UPDATE public.trial_activation_receipts\nSET retry_at = pg_catalog.now() + interval '15 minutes'\nWHERE attempt_id = $1::uuid AND customer_id = $2 AND (NOT committed OR deleted_at IS NOT NULL)\nRETURNING deleted_at, billing_account",
  order: ["attemptId","customerId"],
  marks: [[115,117],[142,144]],
  inputs: {"attemptId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["deleted_at","timestamptz"],["billing_account","text"]],
  readers: { timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "deleted_at": v[0], "billing_account": v[1] }),
  source: "backend/functions/_backend/utils/billing_queries/stripe/claim_abandoned_trial_activation_receipt.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<claimAbandonedTrialActivationReceipt.Params, claimAbandonedTrialActivationReceipt.Row, "maybeOne", "postgres", claimAbandonedTrialActivationReceipt.QueryError> & QueryColumns<claimAbandonedTrialActivationReceipt.Row> & {
  readonly source: string;
  readonly "~standard": claimAbandonedTrialActivationReceipt.StandardQuery;
};
export declare namespace claimAbandonedTrialActivationReceipt {
  type Params = { attemptId: string; customerId: string };
  type Row = { deleted_at: string | null; billing_account: "ee" | "us" };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "deleted_at"; decode(value: string): string }, { readonly name: "billing_account"; decode(value: string): "ee" | "us" }] } }
}

export const claimExpiredUserAhaEmailSyncLease = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH\n  candidate AS (\n    SELECT l.lease_key\n    FROM public.user_aha_email_sync_leases AS l\n    WHERE l.expires_at <= :nowIso::timestamptz\n    ORDER BY l.expires_at ASC, l.lease_key ASC\n    LIMIT 1\n    FOR UPDATE SKIP LOCKED\n  ),\n  claimed AS (\n    UPDATE public.user_aha_email_sync_leases AS l\n    SET\n      sweep_token = :sweepToken::text,\n      last_backoff_token = NULL,\n      expires_at = :leaseExpiresAt::timestamptz,\n      revision = nextval('public.user_aha_email_sync_leases_revision_seq'::regclass),\n      updated_at = now()\n    FROM candidate\n    WHERE l.lease_key = candidate.lease_key\n    RETURNING l.lease_key, l.user_id, l.aliases, l.sweep_attempts\n  ),\n  all_aliases AS (\n    SELECT DISTINCT lower(btrim(alias)) AS alias\n    FROM claimed,\n    LATERAL unnest(claimed.aliases) AS alias\n    WHERE alias IS NOT NULL AND btrim(alias) <> ''\n  ),\n  eligible_owners AS (\n    SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb) AS eligible_emails\n    FROM (\n      SELECT DISTINCT lower(btrim(u.email)) AS alias\n      FROM public.users AS u\n      JOIN all_aliases AS a ON lower(btrim(u.email)) = a.alias\n      WHERE u.email IS NOT NULL\n        AND jsonb_typeof(u.onboarding -> 'intent') = 'string'\n        AND (u.onboarding ->> 'intent') IN ('ota', 'builder', 'both', 'exploring', 'publish')\n    ) AS eligible\n  )\nSELECT\n  c.lease_key,\n  c.user_id::text AS user_id,\n  c.sweep_attempts,\n  (SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb) FROM all_aliases) AS all_aliases,\n  (SELECT eligible_emails FROM eligible_owners) AS eligible_emails\nFROM claimed AS c\nLIMIT 1\n",
  params: ["nowIso","sweepToken","leaseExpiresAt"],
  cardinality: "maybeOne",
  text: "WITH\n  candidate AS (\n    SELECT l.lease_key\n    FROM public.user_aha_email_sync_leases AS l\n    WHERE l.expires_at <= $1::timestamptz\n    ORDER BY l.expires_at ASC, l.lease_key ASC\n    LIMIT 1\n    FOR UPDATE SKIP LOCKED\n  ),\n  claimed AS (\n    UPDATE public.user_aha_email_sync_leases AS l\n    SET\n      sweep_token = $2::text,\n      last_backoff_token = NULL,\n      expires_at = $3::timestamptz,\n      revision = nextval('public.user_aha_email_sync_leases_revision_seq'::regclass),\n      updated_at = now()\n    FROM candidate\n    WHERE l.lease_key = candidate.lease_key\n    RETURNING l.lease_key, l.user_id, l.aliases, l.sweep_attempts\n  ),\n  all_aliases AS (\n    SELECT DISTINCT lower(btrim(alias)) AS alias\n    FROM claimed,\n    LATERAL unnest(claimed.aliases) AS alias\n    WHERE alias IS NOT NULL AND btrim(alias) <> ''\n  ),\n  eligible_owners AS (\n    SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb) AS eligible_emails\n    FROM (\n      SELECT DISTINCT lower(btrim(u.email)) AS alias\n      FROM public.users AS u\n      JOIN all_aliases AS a ON lower(btrim(u.email)) = a.alias\n      WHERE u.email IS NOT NULL\n        AND jsonb_typeof(u.onboarding -> 'intent') = 'string'\n        AND (u.onboarding ->> 'intent') IN ('ota', 'builder', 'both', 'exploring', 'publish')\n    ) AS eligible\n  )\nSELECT\n  c.lease_key,\n  c.user_id::text AS user_id,\n  c.sweep_attempts,\n  (SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb) FROM all_aliases) AS all_aliases,\n  (SELECT eligible_emails FROM eligible_owners) AS eligible_emails\nFROM claimed AS c\nLIMIT 1",
  order: ["nowIso","sweepToken","leaseExpiresAt"],
  marks: [[119,121],[319,321],[381,383]],
  inputs: {"nowIso":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"sweepToken":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"leaseExpiresAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [["lease_key","text"],["user_id","text"],["sweep_attempts","int"],["all_aliases","json"],["eligible_emails","json"]],
  readers: { int: reylo.readNumber, json: reylo.readJson },
  row: (v) => ({ "lease_key": v[0], "user_id": v[1], "sweep_attempts": v[2], "all_aliases": v[3], "eligible_emails": v[4] }),
  nonFinite: [null,null,null,{"items":false,"flat":true},null],
  jsonNumbers: reylo.jsonNumbers,
  valueChecks: { time: reylo.timeCheck },
  outer: {"limit":true,"lock":true,"writes":true},
  source: "backend/functions/_backend/utils/billing_queries/bento/claim_expired_user_aha_email_sync_lease.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<claimExpiredUserAhaEmailSyncLease.Params, claimExpiredUserAhaEmailSyncLease.Row, "maybeOne", "postgres", claimExpiredUserAhaEmailSyncLease.QueryError> & QueryColumns<claimExpiredUserAhaEmailSyncLease.Row> & {
  readonly source: string;
  readonly "~standard": claimExpiredUserAhaEmailSyncLease.StandardQuery;
};
export declare namespace claimExpiredUserAhaEmailSyncLease {
  type Params = { nowIso: string; sweepToken: string; leaseExpiresAt: string };
  type Row = { lease_key: string; user_id: string | null; sweep_attempts: number; all_aliases: (string | null)[]; eligible_emails: Json };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "lease_key"; decode(value: string): string }, { readonly name: "user_id"; decode(value: string): string }, { readonly name: "sweep_attempts"; decode(value: string): number }, { readonly name: "all_aliases"; decode(value: string): (string | null)[] }, { readonly name: "eligible_emails"; decode(value: string): Json }] } }
}

export const claimTrialRecoveryBentoRecipient = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :recipient::text AS recipient\n)\nUPDATE public.trial_schedule_recovery\nSET activation = jsonb_set(activation, '{claimed}', COALESCE(activation->'claimed', '{}'::jsonb) || jsonb_build_object(input.recipient, :token::text))\nFROM input\nWHERE customer_id = :customerId AND activation->>'scheduleId' = :scheduleId\n  AND (activation->'claimed'->>input.recipient IS NULL OR activation->'claimed'->>input.recipient = :rejectedToken::nullable(text))\nRETURNING customer_id\n",
  params: ["recipient","token","customerId","scheduleId","rejectedToken"],
  cardinality: "maybeOne",
  text: "WITH input AS (\n  SELECT $1::text AS recipient\n)\nUPDATE public.trial_schedule_recovery\nSET activation = jsonb_set(activation, '{claimed}', COALESCE(activation->'claimed', '{}'::jsonb) || jsonb_build_object(input.recipient, $2::text))\nFROM input\nWHERE customer_id = $3 AND activation->>'scheduleId' = $4\n  AND (activation->'claimed'->>input.recipient IS NULL OR activation->'claimed'->>input.recipient = $5::text)\nRETURNING customer_id",
  order: ["recipient","token","customerId","scheduleId","rejectedToken"],
  marks: [[25,27],[223,225],[265,267],[300,302],[403,405]],
  inputs: {"recipient":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"token":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"scheduleId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"rejectedToken":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true}},
  columns: [["customer_id","text"]],
  row: (v) => ({ "customer_id": v[0] }),
  source: "backend/functions/_backend/utils/billing_queries/stripe/claim_trial_recovery_bento_recipient.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<claimTrialRecoveryBentoRecipient.Params, claimTrialRecoveryBentoRecipient.Row, "maybeOne", "postgres", claimTrialRecoveryBentoRecipient.QueryError> & QueryColumns<claimTrialRecoveryBentoRecipient.Row> & {
  readonly source: string;
  readonly "~standard": claimTrialRecoveryBentoRecipient.StandardQuery;
};
export declare namespace claimTrialRecoveryBentoRecipient {
  type Params = { recipient: string; token: string; customerId: string; scheduleId: string; rejectedToken?: string | null };
  type Row = { customer_id: string };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "attempt_id" | "billing_account" | "customer_id" | "retry_at" | "verify_empty_after"; table: "trial_schedule_recovery" };
    "23505": { constraint: "trial_schedule_recovery_pkey"; table: "trial_schedule_recovery" };
    "23514": { constraint: "trial_schedule_recovery_billing_account_check"; table: "trial_schedule_recovery" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "customer_id"; decode(value: string): string }] } }
}

export const claimUserAhaEmailSyncLease = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH\n  live_user AS (\n    SELECT\n      id,\n      lower(btrim(COALESCE(email, ''))) AS user_email,\n      COALESCE(\n        jsonb_typeof(onboarding -> 'intent') = 'string'\n        AND (onboarding ->> 'intent') IN ('ota', 'builder', 'both', 'exploring', 'publish'),\n        false\n      ) AS user_eligible,\n      onboarding\n    FROM public.users\n    WHERE id = :userId::uuid\n  ),\n  own_expired_leases AS (\n    SELECT l.lease_key, l.revision\n    FROM public.user_aha_email_sync_leases AS l\n    WHERE l.user_id = :userId::uuid\n      AND l.expires_at <= :nowIso::timestamptz\n      AND l.lease_key <> :leaseKey::text\n    ORDER BY l.expires_at ASC, l.lease_key ASC\n    LIMIT 20\n  ),\n  merged_aliases AS (\n    SELECT COALESCE(array_agg(DISTINCT alias ORDER BY alias), '{}'::text[]) AS aliases\n    FROM (\n      SELECT lower(btrim(alias)) AS alias\n      FROM unnest(:aliases::text[]) AS alias\n      WHERE alias IS NOT NULL AND btrim(alias) <> ''\n      UNION\n      SELECT user_email AS alias\n      FROM live_user\n      WHERE user_email <> ''\n      UNION\n      SELECT lower(btrim(onboarding -> 'abtests_bento_sync' ->> 'email')) AS alias\n      FROM live_user\n      WHERE jsonb_typeof(onboarding -> 'abtests_bento_sync') = 'object'\n        AND onboarding -> 'abtests_bento_sync' ->> 'email' IS NOT NULL\n        AND btrim(onboarding -> 'abtests_bento_sync' ->> 'email') <> ''\n      UNION\n      SELECT lower(btrim(elem)) AS alias\n      FROM live_user,\n      LATERAL jsonb_array_elements_text(\n        CASE\n          WHEN jsonb_typeof(onboarding -> 'abtests_bento_sync' -> 'cleanup_emails') = 'array'\n          THEN onboarding -> 'abtests_bento_sync' -> 'cleanup_emails'\n          ELSE '[]'::jsonb\n        END\n      ) AS elem\n      WHERE elem IS NOT NULL AND btrim(elem) <> ''\n      UNION\n      SELECT lower(btrim(lease_alias)) AS alias\n      FROM public.user_aha_email_sync_leases AS l,\n      LATERAL unnest(l.aliases) AS lease_alias\n      WHERE (\n        l.user_id = :userId::uuid\n        OR l.lease_key = :leaseKey::text\n      )\n        AND lease_alias IS NOT NULL\n        AND btrim(lease_alias) <> ''\n    ) AS raw_aliases\n    WHERE alias IS NOT NULL AND alias <> ''\n  ),\n  existing_fallback AS (\n    SELECT l.lease_key\n    FROM public.user_aha_email_sync_leases AS l\n    WHERE l.lease_key = :fallbackLeaseKey::text\n      AND l.sweep_token IS NULL\n  ),\n  upserted_lease AS (\n    INSERT INTO public.user_aha_email_sync_leases (\n      lease_key,\n      user_id,\n      aliases,\n      expires_at,\n      updated_at\n    )\n    SELECT\n      :leaseKey::text,\n      :userId::uuid,\n      ma.aliases,\n      :leaseExpiresAt::timestamptz,\n      now()\n    FROM merged_aliases AS ma\n    WHERE NOT EXISTS (SELECT 1 FROM existing_fallback)\n    ON CONFLICT (lease_key) DO UPDATE\n      SET\n        aliases = (\n          SELECT COALESCE(array_agg(DISTINCT alias ORDER BY alias), '{}'::text[])\n          FROM unnest(public.user_aha_email_sync_leases.aliases || EXCLUDED.aliases) AS alias\n          WHERE alias IS NOT NULL AND btrim(alias) <> ''\n        ),\n        expires_at = EXCLUDED.expires_at,\n        revision = nextval('public.user_aha_email_sync_leases_revision_seq'::regclass),\n        updated_at = now()\n      WHERE public.user_aha_email_sync_leases.sweep_token IS NULL\n    RETURNING lease_key, aliases, revision\n  ),\n  fallback_lease AS (\n    INSERT INTO public.user_aha_email_sync_leases (\n      lease_key,\n      user_id,\n      aliases,\n      expires_at,\n      updated_at\n    )\n    SELECT\n      :fallbackLeaseKey::text,\n      :userId::uuid,\n      ma.aliases,\n      :leaseExpiresAt::timestamptz,\n      now()\n    FROM merged_aliases AS ma\n    WHERE NOT EXISTS (SELECT 1 FROM upserted_lease)\n    ON CONFLICT (lease_key) DO UPDATE\n      SET\n        aliases = (\n          SELECT COALESCE(array_agg(DISTINCT alias ORDER BY alias), '{}'::text[])\n          FROM unnest(public.user_aha_email_sync_leases.aliases || EXCLUDED.aliases) AS alias\n          WHERE alias IS NOT NULL AND btrim(alias) <> ''\n        ),\n        expires_at = EXCLUDED.expires_at,\n        revision = nextval('public.user_aha_email_sync_leases_revision_seq'::regclass),\n        updated_at = now()\n      WHERE public.user_aha_email_sync_leases.sweep_token IS NULL\n    RETURNING lease_key, aliases, revision\n  ),\n  active_lease AS (\n    SELECT lease_key, aliases, revision FROM upserted_lease\n    UNION ALL\n    SELECT lease_key, aliases, revision FROM fallback_lease\n  ),\n  all_aliases AS (\n    SELECT DISTINCT alias\n    FROM active_lease,\n    LATERAL unnest(active_lease.aliases) AS alias\n    WHERE alias IS NOT NULL AND alias <> ''\n  ),\n  eligible_owners AS (\n    SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb) AS eligible_emails\n    FROM (\n      SELECT DISTINCT lower(btrim(u.email)) AS alias\n      FROM public.users AS u\n      JOIN all_aliases AS a ON lower(btrim(u.email)) = a.alias\n      WHERE u.email IS NOT NULL\n        AND jsonb_typeof(u.onboarding -> 'intent') = 'string'\n        AND (u.onboarding ->> 'intent') IN ('ota', 'builder', 'both', 'exploring', 'publish')\n    ) AS eligible\n  )\nSELECT\n  EXISTS (SELECT 1 FROM live_user) AS user_exists,\n  COALESCE((SELECT user_email FROM live_user), '') AS user_email,\n  COALESCE((SELECT user_eligible FROM live_user), false) AS user_eligible,\n  (SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb) FROM all_aliases) AS all_aliases,\n  (SELECT eligible_emails FROM eligible_owners) AS eligible_emails,\n  (SELECT COALESCE(jsonb_agg(lease_key ORDER BY lease_key), '[]'::jsonb) FROM own_expired_leases) AS expired_lease_keys,\n  (SELECT COALESCE(jsonb_agg(revision::text ORDER BY lease_key), '[]'::jsonb) FROM own_expired_leases) AS expired_lease_revisions,\n  COALESCE((SELECT lease_key FROM active_lease LIMIT 1), :leaseKey::text) AS active_lease_key,\n  COALESCE((SELECT revision::text FROM active_lease LIMIT 1), '0') AS active_lease_revision\n",
  params: ["userId","nowIso","leaseKey","aliases","fallbackLeaseKey","leaseExpiresAt"],
  cardinality: "one",
  text: "WITH\n  live_user AS (\n    SELECT\n      id,\n      lower(btrim(COALESCE(email, ''))) AS user_email,\n      COALESCE(\n        jsonb_typeof(onboarding -> 'intent') = 'string'\n        AND (onboarding ->> 'intent') IN ('ota', 'builder', 'both', 'exploring', 'publish'),\n        false\n      ) AS user_eligible,\n      onboarding\n    FROM public.users\n    WHERE id = $1::uuid\n  ),\n  own_expired_leases AS (\n    SELECT l.lease_key, l.revision\n    FROM public.user_aha_email_sync_leases AS l\n    WHERE l.user_id = $1::uuid\n      AND l.expires_at <= $2::timestamptz\n      AND l.lease_key <> $3::text\n    ORDER BY l.expires_at ASC, l.lease_key ASC\n    LIMIT 20\n  ),\n  merged_aliases AS (\n    SELECT COALESCE(array_agg(DISTINCT alias ORDER BY alias), '{}'::text[]) AS aliases\n    FROM (\n      SELECT lower(btrim(alias)) AS alias\n      FROM unnest($4::text[]) AS alias\n      WHERE alias IS NOT NULL AND btrim(alias) <> ''\n      UNION\n      SELECT user_email AS alias\n      FROM live_user\n      WHERE user_email <> ''\n      UNION\n      SELECT lower(btrim(onboarding -> 'abtests_bento_sync' ->> 'email')) AS alias\n      FROM live_user\n      WHERE jsonb_typeof(onboarding -> 'abtests_bento_sync') = 'object'\n        AND onboarding -> 'abtests_bento_sync' ->> 'email' IS NOT NULL\n        AND btrim(onboarding -> 'abtests_bento_sync' ->> 'email') <> ''\n      UNION\n      SELECT lower(btrim(elem)) AS alias\n      FROM live_user,\n      LATERAL jsonb_array_elements_text(\n        CASE\n          WHEN jsonb_typeof(onboarding -> 'abtests_bento_sync' -> 'cleanup_emails') = 'array'\n          THEN onboarding -> 'abtests_bento_sync' -> 'cleanup_emails'\n          ELSE '[]'::jsonb\n        END\n      ) AS elem\n      WHERE elem IS NOT NULL AND btrim(elem) <> ''\n      UNION\n      SELECT lower(btrim(lease_alias)) AS alias\n      FROM public.user_aha_email_sync_leases AS l,\n      LATERAL unnest(l.aliases) AS lease_alias\n      WHERE (\n        l.user_id = $1::uuid\n        OR l.lease_key = $3::text\n      )\n        AND lease_alias IS NOT NULL\n        AND btrim(lease_alias) <> ''\n    ) AS raw_aliases\n    WHERE alias IS NOT NULL AND alias <> ''\n  ),\n  existing_fallback AS (\n    SELECT l.lease_key\n    FROM public.user_aha_email_sync_leases AS l\n    WHERE l.lease_key = $5::text\n      AND l.sweep_token IS NULL\n  ),\n  upserted_lease AS (\n    INSERT INTO public.user_aha_email_sync_leases (\n      lease_key,\n      user_id,\n      aliases,\n      expires_at,\n      updated_at\n    )\n    SELECT\n      $3::text,\n      $1::uuid,\n      ma.aliases,\n      $6::timestamptz,\n      now()\n    FROM merged_aliases AS ma\n    WHERE NOT EXISTS (SELECT 1 FROM existing_fallback)\n    ON CONFLICT (lease_key) DO UPDATE\n      SET\n        aliases = (\n          SELECT COALESCE(array_agg(DISTINCT alias ORDER BY alias), '{}'::text[])\n          FROM unnest(public.user_aha_email_sync_leases.aliases || EXCLUDED.aliases) AS alias\n          WHERE alias IS NOT NULL AND btrim(alias) <> ''\n        ),\n        expires_at = EXCLUDED.expires_at,\n        revision = nextval('public.user_aha_email_sync_leases_revision_seq'::regclass),\n        updated_at = now()\n      WHERE public.user_aha_email_sync_leases.sweep_token IS NULL\n    RETURNING lease_key, aliases, revision\n  ),\n  fallback_lease AS (\n    INSERT INTO public.user_aha_email_sync_leases (\n      lease_key,\n      user_id,\n      aliases,\n      expires_at,\n      updated_at\n    )\n    SELECT\n      $5::text,\n      $1::uuid,\n      ma.aliases,\n      $6::timestamptz,\n      now()\n    FROM merged_aliases AS ma\n    WHERE NOT EXISTS (SELECT 1 FROM upserted_lease)\n    ON CONFLICT (lease_key) DO UPDATE\n      SET\n        aliases = (\n          SELECT COALESCE(array_agg(DISTINCT alias ORDER BY alias), '{}'::text[])\n          FROM unnest(public.user_aha_email_sync_leases.aliases || EXCLUDED.aliases) AS alias\n          WHERE alias IS NOT NULL AND btrim(alias) <> ''\n        ),\n        expires_at = EXCLUDED.expires_at,\n        revision = nextval('public.user_aha_email_sync_leases_revision_seq'::regclass),\n        updated_at = now()\n      WHERE public.user_aha_email_sync_leases.sweep_token IS NULL\n    RETURNING lease_key, aliases, revision\n  ),\n  active_lease AS (\n    SELECT lease_key, aliases, revision FROM upserted_lease\n    UNION ALL\n    SELECT lease_key, aliases, revision FROM fallback_lease\n  ),\n  all_aliases AS (\n    SELECT DISTINCT alias\n    FROM active_lease,\n    LATERAL unnest(active_lease.aliases) AS alias\n    WHERE alias IS NOT NULL AND alias <> ''\n  ),\n  eligible_owners AS (\n    SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb) AS eligible_emails\n    FROM (\n      SELECT DISTINCT lower(btrim(u.email)) AS alias\n      FROM public.users AS u\n      JOIN all_aliases AS a ON lower(btrim(u.email)) = a.alias\n      WHERE u.email IS NOT NULL\n        AND jsonb_typeof(u.onboarding -> 'intent') = 'string'\n        AND (u.onboarding ->> 'intent') IN ('ota', 'builder', 'both', 'exploring', 'publish')\n    ) AS eligible\n  )\nSELECT\n  EXISTS (SELECT 1 FROM live_user) AS user_exists,\n  COALESCE((SELECT user_email FROM live_user), '') AS user_email,\n  COALESCE((SELECT user_eligible FROM live_user), false) AS user_eligible,\n  (SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb) FROM all_aliases) AS all_aliases,\n  (SELECT eligible_emails FROM eligible_owners) AS eligible_emails,\n  (SELECT COALESCE(jsonb_agg(lease_key ORDER BY lease_key), '[]'::jsonb) FROM own_expired_leases) AS expired_lease_keys,\n  (SELECT COALESCE(jsonb_agg(revision::text ORDER BY lease_key), '[]'::jsonb) FROM own_expired_leases) AS expired_lease_revisions,\n  COALESCE((SELECT lease_key FROM active_lease LIMIT 1), $3::text) AS active_lease_key,\n  COALESCE((SELECT revision::text FROM active_lease LIMIT 1), '0') AS active_lease_revision",
  order: ["userId","nowIso","leaseKey","aliases","fallbackLeaseKey","leaseExpiresAt"],
  marks: [[357,359],[502,504],[537,539],[578,580],[832,834],[1923,1925],[1957,1959],[2237,2239],[2462,2464],[2478,2480],[2512,2514],[3388,3390],[3404,3406],[3438,3440],[5607,5609]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"nowIso":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"leaseKey":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"aliases":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"fallbackLeaseKey":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"leaseExpiresAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [["user_exists","bool"],["user_email","text"],["user_eligible","bool"],["all_aliases","json"],["eligible_emails","json"],["expired_lease_keys","json"],["expired_lease_revisions","json"],["active_lease_key","text"],["active_lease_revision","text"]],
  readers: { bool: reylo.readBool, json: reylo.readJson },
  row: (v) => ({ "user_exists": v[0], "user_email": v[1], "user_eligible": v[2], "all_aliases": v[3], "eligible_emails": v[4], "expired_lease_keys": v[5], "expired_lease_revisions": v[6], "active_lease_key": v[7], "active_lease_revision": v[8] }),
  nonFinite: [null,null,null,{"items":false,"flat":true},null,{"items":false,"flat":true},{"items":false,"flat":true},null,null],
  jsonNumbers: reylo.jsonNumbers,
  valueChecks: { time: reylo.timeCheck },
  outer: {"writes":true},
  source: "backend/functions/_backend/utils/billing_queries/bento/claim_user_aha_email_sync_lease.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<claimUserAhaEmailSyncLease.Params, claimUserAhaEmailSyncLease.Row, "one", "postgres", claimUserAhaEmailSyncLease.QueryError> & QueryColumns<claimUserAhaEmailSyncLease.Row> & {
  readonly source: string;
  readonly "~standard": claimUserAhaEmailSyncLease.StandardQuery;
};
export declare namespace claimUserAhaEmailSyncLease {
  type Params = { userId: string; nowIso: string; leaseKey: string; aliases: string[]; fallbackLeaseKey: string; leaseExpiresAt: string };
  type Row = { user_exists: boolean; user_email: string; user_eligible: boolean; all_aliases: string[]; eligible_emails: Json; expired_lease_keys: string[]; expired_lease_revisions: string[]; active_lease_key: string; active_lease_revision: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "user_exists"; decode(value: string): boolean }, { readonly name: "user_email"; decode(value: string): string }, { readonly name: "user_eligible"; decode(value: string): boolean }, { readonly name: "all_aliases"; decode(value: string): string[] }, { readonly name: "eligible_emails"; decode(value: string): Json }, { readonly name: "expired_lease_keys"; decode(value: string): string[] }, { readonly name: "expired_lease_revisions"; decode(value: string): string[] }, { readonly name: "active_lease_key"; decode(value: string): string }, { readonly name: "active_lease_revision"; decode(value: string): string }] } }
}

export const clearAbandonedTrialActivationRetry = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.trial_activation_receipts\nSET retry_at = NULL\nWHERE attempt_id = :attemptId::uuid AND customer_id = :customerId AND (NOT committed OR deleted_at IS NOT NULL)\n",
  params: ["attemptId","customerId"],
  cardinality: "none",
  text: "UPDATE public.trial_activation_receipts\nSET retry_at = NULL\nWHERE attempt_id = $1::uuid AND customer_id = $2 AND (NOT committed OR deleted_at IS NOT NULL)",
  order: ["attemptId","customerId"],
  marks: [[79,81],[106,108]],
  inputs: {"attemptId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/utils/billing_queries/stripe/clear_abandoned_trial_activation_retry.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<clearAbandonedTrialActivationRetry.Params, clearAbandonedTrialActivationRetry.Row, "none", "postgres", clearAbandonedTrialActivationRetry.QueryError> & QueryColumns<clearAbandonedTrialActivationRetry.Row> & {
  readonly source: string;
  readonly "~standard": clearAbandonedTrialActivationRetry.StandardQuery;
};
export declare namespace clearAbandonedTrialActivationRetry {
  type Params = { attemptId: string; customerId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const completeCreditsSaveOfferAfterCancel = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.cancel_save_offers\nSET outcome = 'accepted', responded_at = COALESCE(responded_at, now())\nWHERE id = :offerId::uuid AND customer_id = :customerId AND credit_grant_id IS NOT NULL AND outcome IN ('offered', 'accepting')\n",
  params: ["offerId","customerId"],
  cardinality: "none",
  text: "UPDATE public.cancel_save_offers\nSET outcome = 'accepted', responded_at = COALESCE(responded_at, now())\nWHERE id = $1::uuid AND customer_id = $2 AND credit_grant_id IS NOT NULL AND outcome IN ('offered', 'accepting')",
  order: ["offerId","customerId"],
  marks: [[115,117],[142,144]],
  inputs: {"offerId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/utils/billing_queries/cancel/complete_credits_save_offer_after_cancel.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<completeCreditsSaveOfferAfterCancel.Params, completeCreditsSaveOfferAfterCancel.Row, "none", "postgres", completeCreditsSaveOfferAfterCancel.QueryError> & QueryColumns<completeCreditsSaveOfferAfterCancel.Row> & {
  readonly source: string;
  readonly "~standard": completeCreditsSaveOfferAfterCancel.StandardQuery;
};
export declare namespace completeCreditsSaveOfferAfterCancel {
  type Params = { offerId: string; customerId: string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "billing_account" | "created_at" | "currency" | "customer_id" | "founder_call_shown" | "id" | "monthly_amount" | "offer_type" | "org_id" | "outcome" | "reason" | "subscription_id"; table: "cancel_attempts" | "cancel_save_offers" };
    "23503": { constraint: "cancel_attempts_offer_id_fkey" | "cancel_attempts_org_id_fkey" | "cancel_save_offers_credit_grant_id_fkey" | "cancel_save_offers_org_id_fkey"; table: "cancel_attempts" | "cancel_save_offers" | "orgs" | "usage_credit_grants" };
    "23505": { constraint: "cancel_attempts_pkey" | "cancel_save_offers_one_accept_per_customer_idx" | "cancel_save_offers_pkey"; table: "cancel_attempts" | "cancel_save_offers" };
    "23514": { constraint: "cancel_attempts_check" | "cancel_save_offers_accepted_check" | "cancel_save_offers_check" | "cancel_save_offers_credits_check" | "cancel_save_offers_duration_months_check" | "cancel_save_offers_offer_type_check" | "cancel_save_offers_outcome_check" | "cancel_save_offers_percent_off_check" | "cancel_save_offers_type_fields_check"; table: "cancel_attempts" | "cancel_save_offers" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const declineCancelSaveOffer = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.cancel_save_offers\nSET outcome = 'declined', responded_at = COALESCE(responded_at, now())\nWHERE id = :offerId::uuid AND customer_id = :customerId AND outcome = 'offered'\n",
  params: ["offerId","customerId"],
  cardinality: "none",
  text: "UPDATE public.cancel_save_offers\nSET outcome = 'declined', responded_at = COALESCE(responded_at, now())\nWHERE id = $1::uuid AND customer_id = $2 AND outcome = 'offered'",
  order: ["offerId","customerId"],
  marks: [[115,117],[142,144]],
  inputs: {"offerId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/utils/billing_queries/cancel/decline_cancel_save_offer.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<declineCancelSaveOffer.Params, declineCancelSaveOffer.Row, "none", "postgres", declineCancelSaveOffer.QueryError> & QueryColumns<declineCancelSaveOffer.Row> & {
  readonly source: string;
  readonly "~standard": declineCancelSaveOffer.StandardQuery;
};
export declare namespace declineCancelSaveOffer {
  type Params = { offerId: string; customerId: string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "billing_account" | "created_at" | "currency" | "customer_id" | "founder_call_shown" | "id" | "monthly_amount" | "offer_type" | "org_id" | "outcome" | "reason" | "subscription_id"; table: "cancel_attempts" | "cancel_save_offers" };
    "23503": { constraint: "cancel_attempts_offer_id_fkey" | "cancel_attempts_org_id_fkey" | "cancel_save_offers_credit_grant_id_fkey" | "cancel_save_offers_org_id_fkey"; table: "cancel_attempts" | "cancel_save_offers" | "orgs" | "usage_credit_grants" };
    "23505": { constraint: "cancel_attempts_pkey" | "cancel_save_offers_one_accept_per_customer_idx" | "cancel_save_offers_pkey"; table: "cancel_attempts" | "cancel_save_offers" };
    "23514": { constraint: "cancel_attempts_check" | "cancel_save_offers_accepted_check" | "cancel_save_offers_check" | "cancel_save_offers_credits_check" | "cancel_save_offers_duration_months_check" | "cancel_save_offers_offer_type_check" | "cancel_save_offers_outcome_check" | "cancel_save_offers_percent_off_check" | "cancel_save_offers_type_fields_check"; table: "cancel_attempts" | "cancel_save_offers" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const deleteFinalizedTrialScheduleRecovery = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "DELETE FROM public.trial_schedule_recovery\nWHERE customer_id = :customerId\n  AND activation->>'scheduleId' = :scheduleId\n  AND activation ? 'purgeAfter'\n",
  params: ["customerId","scheduleId"],
  cardinality: "none",
  text: "DELETE FROM public.trial_schedule_recovery\nWHERE customer_id = $1\n  AND activation->>'scheduleId' = $2\n  AND activation ? 'purgeAfter'",
  order: ["customerId","scheduleId"],
  marks: [[63,65],[100,102]],
  inputs: {"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"scheduleId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/utils/billing_queries/stripe/delete_finalized_trial_schedule_recovery.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deleteFinalizedTrialScheduleRecovery.Params, deleteFinalizedTrialScheduleRecovery.Row, "none", "postgres", deleteFinalizedTrialScheduleRecovery.QueryError> & QueryColumns<deleteFinalizedTrialScheduleRecovery.Row> & {
  readonly source: string;
  readonly "~standard": deleteFinalizedTrialScheduleRecovery.StandardQuery;
};
export declare namespace deleteFinalizedTrialScheduleRecovery {
  type Params = { customerId: string; scheduleId: string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "attempt_id" | "billing_account" | "customer_id" | "retry_at" | "verify_empty_after"; table: "trial_schedule_recovery" };
    "23505": { constraint: "trial_schedule_recovery_pkey"; table: "trial_schedule_recovery" };
    "23514": { constraint: "trial_schedule_recovery_billing_account_check"; table: "trial_schedule_recovery" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const deleteUserProfile = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "DELETE FROM public.users WHERE id = :userId::uuid\n",
  params: ["userId"],
  cardinality: "none",
  text: "DELETE FROM public.users WHERE id = $1::uuid",
  order: ["userId"],
  marks: [[36,38]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/utils/billing_queries/users/delete_user_profile.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deleteUserProfile.Params, deleteUserProfile.Row, "none", "postgres", deleteUserProfile.QueryError> & QueryColumns<deleteUserProfile.Row> & {
  readonly source: string;
  readonly "~standard": deleteUserProfile.StandardQuery;
};
export declare namespace deleteUserProfile {
  type Params = { userId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const enqueueInvoiceEmailDelivery = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT pgmq.send('send_email', :payload::jsonb)\n",
  params: ["payload"],
  cardinality: "many",
  value: true,
  text: "SELECT pgmq.send('send_email', $1::jsonb)",
  order: ["payload"],
  marks: [[31,33]],
  inputs: {"payload":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false}},
  columns: [["send","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "send": v[0] }),
  jsonWriter: reylo.jsonWriter,
  outer: {},
  source: "backend/functions/_backend/utils/billing_queries/billing/enqueue_invoice_email_delivery.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<enqueueInvoiceEmailDelivery.Params, enqueueInvoiceEmailDelivery.Row, "many", "postgres", enqueueInvoiceEmailDelivery.QueryError> & QueryColumns<enqueueInvoiceEmailDelivery.Row> & {
  readonly source: string;
  readonly "~standard": enqueueInvoiceEmailDelivery.StandardQuery;
};
export declare namespace enqueueInvoiceEmailDelivery {
  type Params = { payload: JsonInput };
  type Row = bigint | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "send"; decode(value: string): bigint }] } }
}

export const findBestPlan = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.find_best_plan_v3(\n  mau => :mau::bigint,\n  bandwidth => :bandwidth::double precision,\n  storage => :storage::double precision,\n  build_time_unit => :buildTimeUnit::bigint\n) AS plan\n",
  params: ["mau","bandwidth","storage","buildTimeUnit"],
  cardinality: "one",
  text: "SELECT public.find_best_plan_v3(\n  mau => $1::bigint,\n  bandwidth => $2::double precision,\n  storage => $3::double precision,\n  build_time_unit => $4::bigint\n) AS plan",
  order: ["mau","bandwidth","storage","buildTimeUnit"],
  marks: [[42,44],[69,71],[104,106],[147,149]],
  inputs: {"mau":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"bandwidth":{"type":{"kind":"float","exponent_bits":11,"mantissa_bits":52,"infinity":true,"nan":true,"label":"float8"},"kind":"float","nullable":false},"storage":{"type":{"kind":"float","exponent_bits":11,"mantissa_bits":52,"infinity":true,"nan":true,"label":"float8"},"kind":"float","nullable":false},"buildTimeUnit":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["plan","text"]],
  row: (v) => ({ "plan": v[0] }),
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  outer: {},
  source: "backend/functions/_backend/utils/billing_queries/plans/find_best_plan.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findBestPlan.Params, findBestPlan.Row, "one", "postgres", findBestPlan.QueryError> & QueryColumns<findBestPlan.Row> & {
  readonly source: string;
  readonly "~standard": findBestPlan.StandardQuery;
};
export declare namespace findBestPlan {
  type Params = { mau: number | bigint | string; bandwidth: number; storage: number; buildTimeUnit: number | bigint | string };
  type Row = { plan: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "plan"; decode(value: string): string }] } }
}

export const findPlanByProductId = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :productId::text AS product_id\n)\nSELECT p.*\nFROM public.plans p\nCROSS JOIN input\nWHERE p.stripe_id = input.product_id OR p.stripe_id_us = input.product_id\nLIMIT 2\n",
  params: ["productId"],
  cardinality: "many",
  readOnly: true,
  text: "WITH input AS (\n  SELECT $1::text AS product_id\n)\nSELECT p.*\nFROM public.plans p\nCROSS JOIN input\nWHERE p.stripe_id = input.product_id OR p.stripe_id_us = input.product_id\nLIMIT 2",
  order: ["productId"],
  marks: [[25,27]],
  inputs: {"productId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["created_at","timestamptz"],["updated_at","timestamptz"],["name","text"],["description","text"],["price_m","int8"],["price_y","int8"],["stripe_id","text"],["id","text"],["price_m_id","text"],["price_y_id","text"],["storage","int8"],["bandwidth","int8"],["mau","int8"],["market_desc","text"],["build_time_unit","int8"],["credit_id","text"],["native_build_concurrency","int"],["stripe_id_us","text"],["price_m_id_us","text"],["price_y_id_us","text"],["credit_id_us","text"],["alt_price_m_ids","text[]"],["alt_price_y_ids","text[]"],["regional_price_ids","json"],["native_build_queue_priority","int"],["observe_events","int8"],["price_amounts","json"],["terminal_time_unit","int8"],["terminal_concurrency","int"],["terminal_max_session_minutes","int"]],
  readers: { int: reylo.readNumber, int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "created_at": v[0], "updated_at": v[1], "name": v[2], "description": v[3], "price_m": v[4], "price_y": v[5], "stripe_id": v[6], "id": v[7], "price_m_id": v[8], "price_y_id": v[9], "storage": v[10], "bandwidth": v[11], "mau": v[12], "market_desc": v[13], "build_time_unit": v[14], "credit_id": v[15], "native_build_concurrency": v[16], "stripe_id_us": v[17], "price_m_id_us": v[18], "price_y_id_us": v[19], "credit_id_us": v[20], "alt_price_m_ids": v[21], "alt_price_y_ids": v[22], "regional_price_ids": v[23], "native_build_queue_priority": v[24], "observe_events": v[25], "price_amounts": v[26], "terminal_time_unit": v[27], "terminal_concurrency": v[28], "terminal_max_session_minutes": v[29] }),
  dimensions: reylo.arrayDimensions,
  key: ["stripe_id"],
  outer: {"limit":true},
  source: "backend/functions/_backend/utils/billing_queries/billing/find_plan_by_product_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findPlanByProductId.Params, findPlanByProductId.Row, "many", "postgres", findPlanByProductId.QueryError> & QueryColumns<findPlanByProductId.Row> & {
  readonly source: string;
  readonly "~standard": findPlanByProductId.StandardQuery;
};
export declare namespace findPlanByProductId {
  type Params = { productId: string };
  type Row = {
    created_at: string;
    updated_at: string;
    name: string;
    description: string;
    price_m: bigint;
    price_y: bigint;
    stripe_id: string;
    id: string;
    price_m_id: string;
    price_y_id: string;
    storage: bigint;
    bandwidth: bigint;
    mau: bigint;
    market_desc: string | null;
    /** Maximum build time in seconds per billing cycle */
    build_time_unit: bigint;
    /** Stripe product identifier used for purchasing additional credits. */
    credit_id: string;
    /** Maximum number of active native builds allowed concurrently for this plan. */
    native_build_concurrency: number;
    /** Stripe product id on the US Stripe account. */
    stripe_id_us: string | null;
    /** Monthly Stripe price id on the US Stripe account. */
    price_m_id_us: string | null;
    /** Yearly Stripe price id on the US Stripe account. */
    price_y_id_us: string | null;
    /** Stripe product id for credit top-ups on the US Stripe account. */
    credit_id_us: string | null;
    /** Every other monthly Stripe price ID (EE and US) billed as this plan: regional tiers and replaced prices. */
    alt_price_m_ids: (string | null)[];
    /** Every other yearly Stripe price ID (EE and US) billed as this plan: regional tiers and replaced prices. */
    alt_price_y_ids: (string | null)[];
    /** Stripe prices per regional price tier: {"<tier>": {"price_m_id", "price_y_id", "price_m_id_us", "price_y_id_us"}}. Tiers absent here sell the full price. */
    regional_price_ids: Record<string, Json>;
    /** Base native build queue priority for this plan. Higher values start sooner when the builder queue is busy. Enterprise and custom plans should use the highest tier. */
    native_build_queue_priority: number;
    /** Included Capgo Observe events per billing cycle. Usage is the sum of daily event counts. Update-funnel stats are not part of this allowance. */
    observe_events: bigint;
    /** USD amount (cents per billing interval) a Stripe price bills, keyed by price ID, for prices that are not the plan price times their tier share: regional prices (rounded per tier) and replaced prices still billed on existing subscriptions. Revenue tracking uses it before the plan price. */
    price_amounts: Record<string, Json>;
    /** Cloud terminal seconds included per billing cycle; usage past it is charged from usage credits. */
    terminal_time_unit: bigint;
    /** Cloud terminal sessions an org on this plan can run at once. */
    terminal_concurrency: number;
    /** Longest cloud terminal session on this plan, in minutes. */
    terminal_max_session_minutes: number;
  };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "description"; decode(value: string): string }, { readonly name: "price_m"; decode(value: string): bigint }, { readonly name: "price_y"; decode(value: string): bigint }, { readonly name: "stripe_id"; decode(value: string): string }, { readonly name: "id"; decode(value: string): string }, { readonly name: "price_m_id"; decode(value: string): string }, { readonly name: "price_y_id"; decode(value: string): string }, { readonly name: "storage"; decode(value: string): bigint }, { readonly name: "bandwidth"; decode(value: string): bigint }, { readonly name: "mau"; decode(value: string): bigint }, { readonly name: "market_desc"; decode(value: string): string }, { readonly name: "build_time_unit"; decode(value: string): bigint }, { readonly name: "credit_id"; decode(value: string): string }, { readonly name: "native_build_concurrency"; decode(value: string): number }, { readonly name: "stripe_id_us"; decode(value: string): string }, { readonly name: "price_m_id_us"; decode(value: string): string }, { readonly name: "price_y_id_us"; decode(value: string): string }, { readonly name: "credit_id_us"; decode(value: string): string }, { readonly name: "alt_price_m_ids"; decode(value: string): (string | null)[] }, { readonly name: "alt_price_y_ids"; decode(value: string): (string | null)[] }, { readonly name: "regional_price_ids"; decode(value: string): Record<string, Json> }, { readonly name: "native_build_queue_priority"; decode(value: string): number }, { readonly name: "observe_events"; decode(value: string): bigint }, { readonly name: "price_amounts"; decode(value: string): Record<string, Json> }, { readonly name: "terminal_time_unit"; decode(value: string): bigint }, { readonly name: "terminal_concurrency"; decode(value: string): number }, { readonly name: "terminal_max_session_minutes"; decode(value: string): number }] } }
}

export const findPlanForCreditProduct = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :productId::text AS product_id\n)\nSELECT p.price_m_id, p.price_m_id_us, p.credit_id\nFROM public.plans p\nCROSS JOIN input\nWHERE p.credit_id = input.product_id OR p.credit_id_us = input.product_id\nORDER BY p.price_m ASC\nLIMIT 1\n",
  params: ["productId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "WITH input AS (\n  SELECT $1::text AS product_id\n)\nSELECT p.price_m_id, p.price_m_id_us, p.credit_id\nFROM public.plans p\nCROSS JOIN input\nWHERE p.credit_id = input.product_id OR p.credit_id_us = input.product_id\nORDER BY p.price_m ASC\nLIMIT 1",
  order: ["productId"],
  marks: [[25,27]],
  inputs: {"productId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["price_m_id","text"],["price_m_id_us","text"],["credit_id","text"]],
  row: (v) => ({ "price_m_id": v[0], "price_m_id_us": v[1], "credit_id": v[2] }),
  outer: {"order":true,"limit":true},
  source: "backend/functions/_backend/utils/billing_queries/credits/find_plan_for_credit_product.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findPlanForCreditProduct.Params, findPlanForCreditProduct.Row, "maybeOne", "postgres", findPlanForCreditProduct.QueryError> & QueryColumns<findPlanForCreditProduct.Row> & {
  readonly source: string;
  readonly "~standard": findPlanForCreditProduct.StandardQuery;
};
export declare namespace findPlanForCreditProduct {
  type Params = { productId: string };
  type Row = {
    price_m_id: string;
    /** Monthly Stripe price id on the US Stripe account. */
    price_m_id_us: string | null;
    /** Stripe product identifier used for purchasing additional credits. */
    credit_id: string;
  };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "price_m_id"; decode(value: string): string }, { readonly name: "price_m_id_us"; decode(value: string): string }, { readonly name: "credit_id"; decode(value: string): string }] } }
}

export const findPlanNameByProductId = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :productId::text AS product_id\n)\nSELECT p.name\nFROM public.plans p\nCROSS JOIN input\nWHERE p.stripe_id = input.product_id OR p.stripe_id_us = input.product_id\nLIMIT 1\n",
  params: ["productId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "WITH input AS (\n  SELECT $1::text AS product_id\n)\nSELECT p.name\nFROM public.plans p\nCROSS JOIN input\nWHERE p.stripe_id = input.product_id OR p.stripe_id_us = input.product_id\nLIMIT 1",
  order: ["productId"],
  marks: [[25,27]],
  inputs: {"productId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["name","text"]],
  row: (v) => ({ "name": v[0] }),
  outer: {"limit":true},
  source: "backend/functions/_backend/utils/billing_queries/cancel/find_plan_name_by_product_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findPlanNameByProductId.Params, findPlanNameByProductId.Row, "maybeOne", "postgres", findPlanNameByProductId.QueryError> & QueryColumns<findPlanNameByProductId.Row> & {
  readonly source: string;
  readonly "~standard": findPlanNameByProductId.StandardQuery;
};
export declare namespace findPlanNameByProductId {
  type Params = { productId: string };
  type Row = { name: string };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "name"; decode(value: string): string }] } }
}

export const findPlanNameByProductIdPair = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :productId::text AS product_id\n)\nSELECT p.name\nFROM public.plans p\nCROSS JOIN input\nWHERE p.stripe_id = input.product_id OR p.stripe_id_us = input.product_id\nLIMIT 2\n",
  params: ["productId"],
  cardinality: "many",
  readOnly: true,
  text: "WITH input AS (\n  SELECT $1::text AS product_id\n)\nSELECT p.name\nFROM public.plans p\nCROSS JOIN input\nWHERE p.stripe_id = input.product_id OR p.stripe_id_us = input.product_id\nLIMIT 2",
  order: ["productId"],
  marks: [[25,27]],
  inputs: {"productId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["name","text"]],
  row: (v) => ({ "name": v[0] }),
  outer: {"limit":true},
  source: "backend/functions/_backend/utils/billing_queries/plans/find_plan_name_by_product_id_pair.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findPlanNameByProductIdPair.Params, findPlanNameByProductIdPair.Row, "many", "postgres", findPlanNameByProductIdPair.QueryError> & QueryColumns<findPlanNameByProductIdPair.Row> & {
  readonly source: string;
  readonly "~standard": findPlanNameByProductIdPair.StandardQuery;
};
export declare namespace findPlanNameByProductIdPair {
  type Params = { productId: string };
  type Row = { name: string };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "name"; decode(value: string): string }] } }
}

export const findPlanPricingByProductIds = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :productIds::text[] AS product_ids\n)\nSELECT p.price_m, p.price_amounts, p.regional_price_ids\nFROM public.plans p\nCROSS JOIN input\nWHERE p.stripe_id = ANY(input.product_ids) OR p.stripe_id_us = ANY(input.product_ids)\nORDER BY p.price_m DESC\nLIMIT 1\n",
  params: ["productIds"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "WITH input AS (\n  SELECT $1::text[] AS product_ids\n)\nSELECT p.price_m, p.price_amounts, p.regional_price_ids\nFROM public.plans p\nCROSS JOIN input\nWHERE p.stripe_id = ANY(input.product_ids) OR p.stripe_id_us = ANY(input.product_ids)\nORDER BY p.price_m DESC\nLIMIT 1",
  order: ["productIds"],
  marks: [[25,27]],
  inputs: {"productIds":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["price_m","int8"],["price_amounts","json"],["regional_price_ids","json"]],
  readers: { int8: reylo.readInt8, json: reylo.readJson },
  row: (v) => ({ "price_m": v[0], "price_amounts": v[1], "regional_price_ids": v[2] }),
  outer: {"order":true,"limit":true},
  source: "backend/functions/_backend/utils/billing_queries/cancel/find_plan_pricing_by_product_ids.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findPlanPricingByProductIds.Params, findPlanPricingByProductIds.Row, "maybeOne", "postgres", findPlanPricingByProductIds.QueryError> & QueryColumns<findPlanPricingByProductIds.Row> & {
  readonly source: string;
  readonly "~standard": findPlanPricingByProductIds.StandardQuery;
};
export declare namespace findPlanPricingByProductIds {
  type Params = { productIds: string[] };
  type Row = {
    price_m: bigint;
    /** USD amount (cents per billing interval) a Stripe price bills, keyed by price ID, for prices that are not the plan price times their tier share: regional prices (rounded per tier) and replaced prices still billed on existing subscriptions. Revenue tracking uses it before the plan price. */
    price_amounts: Record<string, Json>;
    /** Stripe prices per regional price tier: {"<tier>": {"price_m_id", "price_y_id", "price_m_id_us", "price_y_id_us"}}. Tiers absent here sell the full price. */
    regional_price_ids: Record<string, Json>;
  };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "price_m"; decode(value: string): bigint }, { readonly name: "price_amounts"; decode(value: string): Record<string, Json> }, { readonly name: "regional_price_ids"; decode(value: string): Record<string, Json> }] } }
}

export const getBillingCurrencyEligibility = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT (s.trial_at::date > CURRENT_DATE AND s.status IS DISTINCT FROM 'succeeded') AS trial, p.name AS plan_name\nFROM public.stripe_info s\nLEFT JOIN public.plans p ON p.stripe_id = s.product_id OR p.stripe_id_us = s.product_id\nWHERE s.customer_id = :customerId\n",
  params: ["customerId"],
  cardinality: "many",
  text: "SELECT (s.trial_at::date > CURRENT_DATE AND s.status IS DISTINCT FROM 'succeeded') AS trial, p.name AS plan_name\nFROM public.stripe_info s\nLEFT JOIN public.plans p ON p.stripe_id = s.product_id OR p.stripe_id_us = s.product_id\nWHERE s.customer_id = $1",
  order: ["customerId"],
  marks: [[249,251]],
  inputs: {"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["trial","bool"],["plan_name","text"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "trial": v[0], "plan_name": v[1] }),
  outer: {},
  source: "backend/functions/_backend/utils/billing_queries/billing/get_billing_currency_eligibility.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getBillingCurrencyEligibility.Params, getBillingCurrencyEligibility.Row, "many", "postgres", getBillingCurrencyEligibility.QueryError> & QueryColumns<getBillingCurrencyEligibility.Row> & {
  readonly source: string;
  readonly "~standard": getBillingCurrencyEligibility.StandardQuery;
};
export declare namespace getBillingCurrencyEligibility {
  type Params = { customerId: string };
  type Row = { trial: boolean; plan_name: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "trial"; decode(value: string): boolean }, { readonly name: "plan_name"; decode(value: string): string }] } }
}

export const getCancelSaveOfferForAccept = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id::text, subscription_id, reason, offer_type, monthly_amount, currency, coupon_id, percent_off, duration_months, credits,\n  org_id::text, outcome, credit_grant_id::text,\n  to_char(discount_end AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS discount_end\nFROM public.cancel_save_offers\nWHERE id = :offerId::uuid AND customer_id = :customerId\n",
  params: ["offerId","customerId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT id::text, subscription_id, reason, offer_type, monthly_amount, currency, coupon_id, percent_off, duration_months, credits,\n  org_id::text, outcome, credit_grant_id::text,\n  to_char(discount_end AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS discount_end\nFROM public.cancel_save_offers\nWHERE id = $1::uuid AND customer_id = $2",
  order: ["offerId","customerId"],
  marks: [[312,314],[339,341]],
  inputs: {"offerId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"],["subscription_id","text"],["reason","text"],["offer_type","text"],["monthly_amount","int8"],["currency","text"],["coupon_id","text"],["percent_off","int"],["duration_months","int"],["credits","decimal"],["org_id","text"],["outcome","text"],["credit_grant_id","text"],["discount_end","text"]],
  readers: { int: reylo.readNumber, int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "subscription_id": v[1], "reason": v[2], "offer_type": v[3], "monthly_amount": v[4], "currency": v[5], "coupon_id": v[6], "percent_off": v[7], "duration_months": v[8], "credits": v[9], "org_id": v[10], "outcome": v[11], "credit_grant_id": v[12], "discount_end": v[13] }),
  outer: {},
  source: "backend/functions/_backend/utils/billing_queries/cancel/get_cancel_save_offer_for_accept.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getCancelSaveOfferForAccept.Params, getCancelSaveOfferForAccept.Row, "maybeOne", "postgres", getCancelSaveOfferForAccept.QueryError> & QueryColumns<getCancelSaveOfferForAccept.Row> & {
  readonly source: string;
  readonly "~standard": getCancelSaveOfferForAccept.StandardQuery;
};
export declare namespace getCancelSaveOfferForAccept {
  type Params = { offerId: string; customerId: string };
  type Row = { id: string; subscription_id: string; reason: string; offer_type: "discount" | "credits"; monthly_amount: bigint; currency: string; coupon_id: string | null; percent_off: number | null; duration_months: number | null; credits: string | null; org_id: string; outcome: "offered" | "accepting" | "accepted" | "declined"; credit_grant_id: string | null; discount_end: string | null };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "subscription_id"; decode(value: string): string }, { readonly name: "reason"; decode(value: string): string }, { readonly name: "offer_type"; decode(value: string): "discount" | "credits" }, { readonly name: "monthly_amount"; decode(value: string): bigint }, { readonly name: "currency"; decode(value: string): string }, { readonly name: "coupon_id"; decode(value: string): string }, { readonly name: "percent_off"; decode(value: string): number }, { readonly name: "duration_months"; decode(value: string): number }, { readonly name: "credits"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "outcome"; decode(value: string): "offered" | "accepting" | "accepted" | "declined" }, { readonly name: "credit_grant_id"; decode(value: string): string }, { readonly name: "discount_end"; decode(value: string): string }] } }
}

export const getCreditAutoTopUpMonthTotal = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.get_credit_auto_top_up_month_total(p_org_id => :orgId::uuid) AS total\n",
  params: ["orgId"],
  cardinality: "one",
  readOnly: true,
  text: "SELECT public.get_credit_auto_top_up_month_total(p_org_id => $1::uuid) AS total",
  order: ["orgId"],
  marks: [[61,63]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["total","decimal"]],
  row: (v) => ({ "total": v[0] }),
  outer: {},
  source: "backend/functions/_backend/utils/billing_queries/credits/get_credit_auto_top_up_month_total.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getCreditAutoTopUpMonthTotal.Params, getCreditAutoTopUpMonthTotal.Row, "one", "postgres", getCreditAutoTopUpMonthTotal.QueryError> & QueryColumns<getCreditAutoTopUpMonthTotal.Row> & {
  readonly source: string;
  readonly "~standard": getCreditAutoTopUpMonthTotal.StandardQuery;
};
export declare namespace getCreditAutoTopUpMonthTotal {
  type Params = { orgId: string };
  type Row = { total: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "total"; decode(value: string): string }] } }
}

export const getCycleInfoOrg = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT * FROM public.get_cycle_info_org(orgid => :orgId::uuid)\n",
  params: ["orgId"],
  cardinality: "many",
  text: "SELECT * FROM public.get_cycle_info_org(orgid => $1::uuid)",
  order: ["orgId"],
  marks: [[49,51]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["subscription_anchor_start","timestamptz"],["subscription_anchor_end","timestamptz"]],
  readers: { timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "subscription_anchor_start": v[0], "subscription_anchor_end": v[1] }),
  outer: {},
  source: "backend/functions/_backend/utils/billing_queries/plans/get_cycle_info_org.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getCycleInfoOrg.Params, getCycleInfoOrg.Row, "many", "postgres", getCycleInfoOrg.QueryError> & QueryColumns<getCycleInfoOrg.Row> & {
  readonly source: string;
  readonly "~standard": getCycleInfoOrg.StandardQuery;
};
export declare namespace getCycleInfoOrg {
  type Params = { orgId: string };
  type Row = { subscription_anchor_start: string | null; subscription_anchor_end: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "subscription_anchor_start"; decode(value: string): string }, { readonly name: "subscription_anchor_end"; decode(value: string): string }] } }
}

export const getFirstOrgDatabaseState = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :userId::uuid AS user_id\n)\nSELECT\n  EXISTS (\n    SELECT 1\n    FROM public.users AS users\n    CROSS JOIN input\n    WHERE users.id = input.user_id\n      AND NOT EXISTS (\n        SELECT 1\n        FROM public.to_delete_accounts AS deleted\n        WHERE deleted.account_id = users.id\n      )\n  ) AS user_is_recovery_eligible,\n  EXISTS (\n    SELECT 1\n    FROM public.role_bindings\n    CROSS JOIN input\n    WHERE principal_type = 'user'\n      AND principal_id = input.user_id\n      AND scope_type = 'org'\n      AND org_id IS NOT NULL\n      AND is_direct IS TRUE\n      AND (expires_at IS NULL OR expires_at > pg_catalog.now())\n  ) AS has_active_direct_org_access\n",
  params: ["userId"],
  cardinality: "one",
  text: "WITH input AS (\n  SELECT $1::uuid AS user_id\n)\nSELECT\n  EXISTS (\n    SELECT 1\n    FROM public.users AS users\n    CROSS JOIN input\n    WHERE users.id = input.user_id\n      AND NOT EXISTS (\n        SELECT 1\n        FROM public.to_delete_accounts AS deleted\n        WHERE deleted.account_id = users.id\n      )\n  ) AS user_is_recovery_eligible,\n  EXISTS (\n    SELECT 1\n    FROM public.role_bindings\n    CROSS JOIN input\n    WHERE principal_type = 'user'\n      AND principal_id = input.user_id\n      AND scope_type = 'org'\n      AND org_id IS NOT NULL\n      AND is_direct IS TRUE\n      AND (expires_at IS NULL OR expires_at > pg_catalog.now())\n  ) AS has_active_direct_org_access",
  order: ["userId"],
  marks: [[25,27]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["user_is_recovery_eligible","bool"],["has_active_direct_org_access","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "user_is_recovery_eligible": v[0], "has_active_direct_org_access": v[1] }),
  outer: {},
  source: "backend/functions/_backend/utils/billing_queries/bento/get_first_org_database_state.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getFirstOrgDatabaseState.Params, getFirstOrgDatabaseState.Row, "one", "postgres", getFirstOrgDatabaseState.QueryError> & QueryColumns<getFirstOrgDatabaseState.Row> & {
  readonly source: string;
  readonly "~standard": getFirstOrgDatabaseState.StandardQuery;
};
export declare namespace getFirstOrgDatabaseState {
  type Params = { userId: string };
  type Row = { user_is_recovery_eligible: boolean; has_active_direct_org_access: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "user_is_recovery_eligible"; decode(value: string): boolean }, { readonly name: "has_active_direct_org_access"; decode(value: string): boolean }] } }
}

export const getInvoiceEmailPreferences = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT COALESCE(p.enabled, true) AS enabled, COALESCE(p.recipients, '{}') AS recipients, o.management_email\nFROM public.orgs o\nLEFT JOIN public.invoice_email_preferences p ON p.org_id = o.id\nWHERE o.id = :orgId::uuid\n",
  params: ["orgId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT COALESCE(p.enabled, true) AS enabled, COALESCE(p.recipients, '{}') AS recipients, o.management_email\nFROM public.orgs o\nLEFT JOIN public.invoice_email_preferences p ON p.org_id = o.id\nWHERE o.id = $1::uuid",
  order: ["orgId"],
  marks: [[204,206]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["enabled","bool"],["recipients","text[]"],["management_email","text"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "enabled": v[0], "recipients": v[1], "management_email": v[2] }),
  dimensions: reylo.arrayDimensions,
  outer: {},
  source: "backend/functions/_backend/utils/billing_queries/billing/get_invoice_email_preferences.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getInvoiceEmailPreferences.Params, getInvoiceEmailPreferences.Row, "maybeOne", "postgres", getInvoiceEmailPreferences.QueryError> & QueryColumns<getInvoiceEmailPreferences.Row> & {
  readonly source: string;
  readonly "~standard": getInvoiceEmailPreferences.StandardQuery;
};
export declare namespace getInvoiceEmailPreferences {
  type Params = { orgId: string };
  type Row = { enabled: boolean; recipients: string[]; management_email: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "enabled"; decode(value: string): boolean }, { readonly name: "recipients"; decode(value: string): string[] }, { readonly name: "management_email"; decode(value: string): string }] } }
}

export const getLatestUploadReportedPackages = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT av.native_packages, av.cli_version\nFROM public.app_versions av\nWHERE av.app_id = :appId\n  AND COALESCE(av.deleted, false) = false\nORDER BY av.id DESC\nLIMIT 1\n",
  params: ["appId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT av.native_packages, av.cli_version\nFROM public.app_versions av\nWHERE av.app_id = $1\n  AND COALESCE(av.deleted, false) = false\nORDER BY av.id DESC\nLIMIT 1",
  order: ["appId"],
  marks: [[88,90]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["native_packages","json[]"],["cli_version","text"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "native_packages": v[0], "cli_version": v[1] }),
  dimensions: reylo.arrayDimensions,
  outer: {"order":true,"limit":true},
  source: "backend/functions/_backend/utils/billing_queries/onboarding/get_latest_upload_reported_packages.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getLatestUploadReportedPackages.Params, getLatestUploadReportedPackages.Row, "maybeOne", "postgres", getLatestUploadReportedPackages.QueryError> & QueryColumns<getLatestUploadReportedPackages.Row> & {
  readonly source: string;
  readonly "~standard": getLatestUploadReportedPackages.StandardQuery;
};
export declare namespace getLatestUploadReportedPackages {
  type Params = { appId: string };
  type Row = {
    native_packages: Json[] | null;
    /** The version of @capgo/cli used to upload this bundle */
    cli_version: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "native_packages"; decode(value: string): Json[] }, { readonly name: "cli_version"; decode(value: string): string }] } }
}

export const getOrgAvailableCredits = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT COALESCE((SELECT available_credits FROM public.usage_credit_balances WHERE org_id = :orgId::uuid), 0) AS available_credits\n",
  params: ["orgId"],
  cardinality: "one",
  readOnly: true,
  text: "SELECT COALESCE((SELECT available_credits FROM public.usage_credit_balances WHERE org_id = $1::uuid), 0) AS available_credits",
  order: ["orgId"],
  marks: [[91,93]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["available_credits","decimal"]],
  row: (v) => ({ "available_credits": v[0] }),
  outer: {},
  source: "backend/functions/_backend/utils/billing_queries/cancel/get_org_available_credits.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getOrgAvailableCredits.Params, getOrgAvailableCredits.Row, "one", "postgres", getOrgAvailableCredits.QueryError> & QueryColumns<getOrgAvailableCredits.Row> & {
  readonly source: string;
  readonly "~standard": getOrgAvailableCredits.StandardQuery;
};
export declare namespace getOrgAvailableCredits {
  type Params = { orgId: string };
  type Row = { available_credits: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "available_credits"; decode(value: string): string }] } }
}

export const getOrgIsGoodPlan = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT si.is_good_plan\nFROM public.orgs AS o\nJOIN public.stripe_info AS si ON si.customer_id = o.customer_id\nWHERE o.id = :orgId::uuid\nLIMIT 1\n",
  params: ["orgId"],
  cardinality: "maybeOne",
  text: "SELECT si.is_good_plan\nFROM public.orgs AS o\nJOIN public.stripe_info AS si ON si.customer_id = o.customer_id\nWHERE o.id = $1::uuid\nLIMIT 1",
  order: ["orgId"],
  marks: [[122,124]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["is_good_plan","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "is_good_plan": v[0] }),
  outer: {"limit":true},
  source: "backend/functions/_backend/utils/billing_queries/plans/get_org_is_good_plan.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getOrgIsGoodPlan.Params, getOrgIsGoodPlan.Row, "maybeOne", "postgres", getOrgIsGoodPlan.QueryError> & QueryColumns<getOrgIsGoodPlan.Row> & {
  readonly source: string;
  readonly "~standard": getOrgIsGoodPlan.StandardQuery;
};
export declare namespace getOrgIsGoodPlan {
  type Params = { orgId: string };
  type Row = { is_good_plan: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "is_good_plan"; decode(value: string): boolean }] } }
}

export const getOrgTerminalTimeUnit = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.get_org_terminal_time_unit(\n  :orgId::uuid,\n  :cycleStart::timestamptz,\n  :cycleEnd::timestamptz\n) AS seconds\n",
  params: ["orgId","cycleStart","cycleEnd"],
  cardinality: "one",
  readOnly: true,
  text: "SELECT public.get_org_terminal_time_unit(\n  $1::uuid,\n  $2::timestamptz,\n  $3::timestamptz\n) AS seconds",
  order: ["orgId","cycleStart","cycleEnd"],
  marks: [[44,46],[56,58],[75,77]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"cycleStart":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"cycleEnd":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [["seconds","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "seconds": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  outer: {},
  source: "backend/functions/_backend/utils/billing_queries/plans/get_org_terminal_time_unit.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getOrgTerminalTimeUnit.Params, getOrgTerminalTimeUnit.Row, "one", "postgres", getOrgTerminalTimeUnit.QueryError> & QueryColumns<getOrgTerminalTimeUnit.Row> & {
  readonly source: string;
  readonly "~standard": getOrgTerminalTimeUnit.StandardQuery;
};
export declare namespace getOrgTerminalTimeUnit {
  type Params = { orgId: string; cycleStart: string; cycleEnd: string };
  type Row = { seconds: bigint | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "seconds"; decode(value: string): bigint }] } }
}

export const getOrgUsageCreditBalance = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT available_credits FROM public.usage_credit_balances WHERE org_id = :orgId::uuid LIMIT 2\n",
  params: ["orgId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT available_credits FROM public.usage_credit_balances WHERE org_id = $1::uuid LIMIT 2",
  order: ["orgId"],
  marks: [[74,76]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["available_credits","decimal"]],
  row: (v) => ({ "available_credits": v[0] }),
  outer: {"limit":true},
  source: "backend/functions/_backend/utils/billing_queries/credits/get_org_usage_credit_balance.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getOrgUsageCreditBalance.Params, getOrgUsageCreditBalance.Row, "maybeOne", "postgres", getOrgUsageCreditBalance.QueryError> & QueryColumns<getOrgUsageCreditBalance.Row> & {
  readonly source: string;
  readonly "~standard": getOrgUsageCreditBalance.StandardQuery;
};
export declare namespace getOrgUsageCreditBalance {
  type Params = { orgId: string };
  type Row = { available_credits: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "available_credits"; decode(value: string): string }] } }
}

export const getOrgWithCreatorCountry = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT o.*, u.country AS creator_country\nFROM public.orgs o\nLEFT JOIN public.users u ON u.id = o.created_by\nWHERE o.id = :orgId::uuid\n",
  params: ["orgId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT o.*, u.country AS creator_country\nFROM public.orgs o\nLEFT JOIN public.users u ON u.id = o.created_by\nWHERE o.id = $1::uuid",
  order: ["orgId"],
  marks: [[121,123]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["created_by","text"],["created_at","timestamptz"],["updated_at","timestamptz"],["logo","text"],["name","text"],["management_email","text"],["customer_id","text"],["stats_updated_at","timestamp"],["last_stats_updated_at","timestamp"],["enforcing_2fa","bool"],["email_preferences","json"],["password_policy_config","json"],["enforce_hashed_api_keys","bool"],["require_apikey_expiration","bool"],["max_apikey_expiration_days","int"],["enforce_encrypted_bundles","bool"],["required_encryption_key","text"],["has_usage_credits","bool"],["website","text"],["stats_refresh_requested_at","timestamp"],["onboarding","json"],["auto_top_up_enabled","bool"],["auto_top_up_threshold","decimal"],["auto_top_up_last_attempt_at","timestamptz"],["support_channel_type","text"],["support_channel_url","text"],["support_channel_set_at","timestamptz"],["auto_top_up_monthly_limit","decimal"],["signup_plugin","text"],["default_channels_enabled","bool"],["created_via_apikey_rbac_id","text"],["creator_country","text"]],
  readers: { bool: reylo.readBool, int: reylo.readNumber, json: reylo.readJson, timestamp: reylo.readTimestamp, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "created_by": v[1], "created_at": v[2], "updated_at": v[3], "logo": v[4], "name": v[5], "management_email": v[6], "customer_id": v[7], "stats_updated_at": v[8], "last_stats_updated_at": v[9], "enforcing_2fa": v[10], "email_preferences": v[11], "password_policy_config": v[12], "enforce_hashed_api_keys": v[13], "require_apikey_expiration": v[14], "max_apikey_expiration_days": v[15], "enforce_encrypted_bundles": v[16], "required_encryption_key": v[17], "has_usage_credits": v[18], "website": v[19], "stats_refresh_requested_at": v[20], "onboarding": v[21], "auto_top_up_enabled": v[22], "auto_top_up_threshold": v[23], "auto_top_up_last_attempt_at": v[24], "support_channel_type": v[25], "support_channel_url": v[26], "support_channel_set_at": v[27], "auto_top_up_monthly_limit": v[28], "signup_plugin": v[29], "default_channels_enabled": v[30], "created_via_apikey_rbac_id": v[31], "creator_country": v[32] }),
  outer: {},
  source: "backend/functions/_backend/utils/billing_queries/stripe/get_org_with_creator_country.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getOrgWithCreatorCountry.Params, getOrgWithCreatorCountry.Row, "maybeOne", "postgres", getOrgWithCreatorCountry.QueryError> & QueryColumns<getOrgWithCreatorCountry.Row> & {
  readonly source: string;
  readonly "~standard": getOrgWithCreatorCountry.StandardQuery;
};
export declare namespace getOrgWithCreatorCountry {
  type Params = { orgId: string };
  type Row = {
    id: string;
    created_by: string;
    created_at: string | null;
    updated_at: string | null;
    logo: string | null;
    name: string;
    management_email: string;
    customer_id: string | null;
    stats_updated_at: string | null;
    last_stats_updated_at: string | null;
    /** When true, all members of this organization must have 2FA enabled to access the organization */
    enforcing_2fa: boolean;
    /** JSONB object containing email notification preferences for the organization. When enabled, emails are also sent to the management_email if it differs from admin user emails. Keys: usage_limit, credit_usage, onboarding, weekly_stats, monthly_stats, billing_period_stats, deploy_stats_24h, bundle_created, bundle_deployed, device_error, channel_self_rejected. All default to true. */
    email_preferences: Json;
    /** JSON configuration for password policy: {enabled: boolean, min_length: number, require_uppercase: boolean, require_number: boolean, require_special: boolean} */
    password_policy_config: Record<string, Json> | null;
    /** When true, only hashed API keys can access this organization. Plain-text keys will be rejected. */
    enforce_hashed_api_keys: boolean;
    /** When true, API keys used with this organization must have an expiration date set. */
    require_apikey_expiration: boolean;
    /** Maximum number of days an API key can be valid when creating/updating keys limited to this org. NULL means no maximum. */
    max_apikey_expiration_days: number | null;
    /** When true, all bundles uploaded to this organization must be encrypted (have session_key set). Unencrypted bundles will be rejected. */
    enforce_encrypted_bundles: boolean;
    /** Optional: First 21 characters of the base64-encoded public key. When set, only bundles encrypted with this specific key (matching key_id) will be accepted. */
    required_encryption_key: string | null;
    /** True only with positive, unexpired usage credits. */
    has_usage_credits: boolean;
    website: string | null;
    stats_refresh_requested_at: string | null;
    /** Onboarding answers (extensible JSONB). Currently: {"intent": unknown|ota|builder|both|exploring|publish, "starting_out": boolean, "development_environment": hosted_builder|ai_assistant|hand_coded|other|local_project|exploring|skipped}. Used for segmentation and to tailor the org experience. */
    onboarding: Json;
    /** When true, the plan-check cron charges the saved card if available credits fall below auto_top_up_threshold. Default false. */
    auto_top_up_enabled: boolean;
    /** Credit balance (USD/credits, 1:1) that triggers an automatic top-up of this same amount. Minimum 10. */
    auto_top_up_threshold: string;
    /** Last automatic top-up attempt. Used as a cooldown so cron does not create overlapping charges. */
    auto_top_up_last_attempt_at: string | null;
    /** Capgo-admin-managed support channel kind for the org: slack, discord, or teams. */
    support_channel_type: "slack" | "discord" | "teams" | null;
    /** HTTPS invite/link for the org support channel. Null when unset. */
    support_channel_url: string | null;
    /** When the support channel was first set. Used for enterprise adoption charts. */
    support_channel_set_at: string | null;
    /** Maximum credits (USD, 1:1) that auto top-up may buy per calendar month (UTC). 0 means no limit; otherwise it must be at least auto_top_up_threshold. Auto top-up stops once the next charge would exceed it. */
    auto_top_up_monthly_limit: string;
    /** Plugin name from signup ref=plugin_<name> for SQL attribution. No PII. */
    signup_plugin: string | null;
    /** When true, apps created in this org get a default production channel. On for every org created through POST /organization and every org that existed when default channels were extended to all orgs. */
    default_channels_enabled: boolean;
    /** When set, the org was created through POST /organization with this API-key rbac principal; such orgs do not count toward org.create capability. */
    created_via_apikey_rbac_id: string | null;
    creator_country: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "created_by"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "logo"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "management_email"; decode(value: string): string }, { readonly name: "customer_id"; decode(value: string): string }, { readonly name: "stats_updated_at"; decode(value: string): string }, { readonly name: "last_stats_updated_at"; decode(value: string): string }, { readonly name: "enforcing_2fa"; decode(value: string): boolean }, { readonly name: "email_preferences"; decode(value: string): Json }, { readonly name: "password_policy_config"; decode(value: string): Record<string, Json> }, { readonly name: "enforce_hashed_api_keys"; decode(value: string): boolean }, { readonly name: "require_apikey_expiration"; decode(value: string): boolean }, { readonly name: "max_apikey_expiration_days"; decode(value: string): number }, { readonly name: "enforce_encrypted_bundles"; decode(value: string): boolean }, { readonly name: "required_encryption_key"; decode(value: string): string }, { readonly name: "has_usage_credits"; decode(value: string): boolean }, { readonly name: "website"; decode(value: string): string }, { readonly name: "stats_refresh_requested_at"; decode(value: string): string }, { readonly name: "onboarding"; decode(value: string): Json }, { readonly name: "auto_top_up_enabled"; decode(value: string): boolean }, { readonly name: "auto_top_up_threshold"; decode(value: string): string }, { readonly name: "auto_top_up_last_attempt_at"; decode(value: string): string }, { readonly name: "support_channel_type"; decode(value: string): "slack" | "discord" | "teams" }, { readonly name: "support_channel_url"; decode(value: string): string }, { readonly name: "support_channel_set_at"; decode(value: string): string }, { readonly name: "auto_top_up_monthly_limit"; decode(value: string): string }, { readonly name: "signup_plugin"; decode(value: string): string }, { readonly name: "default_channels_enabled"; decode(value: string): boolean }, { readonly name: "created_via_apikey_rbac_id"; decode(value: string): string }, { readonly name: "creator_country"; decode(value: string): string }] } }
}

export const getOrgWithCustomerInfo = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT o.customer_id, o.has_usage_credits, o.name, o.website, o.onboarding,\n  (\n    SELECT pg_catalog.json_build_object(\n      'status', si.status,\n      'subscription_id', si.subscription_id,\n      'subscription_anchor_start', si.subscription_anchor_start,\n      'subscription_anchor_end', si.subscription_anchor_end,\n      'trial_at', si.trial_at,\n      'created_at', si.created_at,\n      'product_id', si.product_id,\n      'price_id', si.price_id\n    )\n    FROM public.stripe_info AS si\n    WHERE si.customer_id = o.customer_id\n  ) AS stripe_info\nFROM public.orgs AS o\nWHERE o.id = :orgId::uuid\nLIMIT 2\n",
  params: ["orgId"],
  cardinality: "maybeOne",
  text: "SELECT o.customer_id, o.has_usage_credits, o.name, o.website, o.onboarding,\n  (\n    SELECT pg_catalog.json_build_object(\n      'status', si.status,\n      'subscription_id', si.subscription_id,\n      'subscription_anchor_start', si.subscription_anchor_start,\n      'subscription_anchor_end', si.subscription_anchor_end,\n      'trial_at', si.trial_at,\n      'created_at', si.created_at,\n      'product_id', si.product_id,\n      'price_id', si.price_id\n    )\n    FROM public.stripe_info AS si\n    WHERE si.customer_id = o.customer_id\n  ) AS stripe_info\nFROM public.orgs AS o\nWHERE o.id = $1::uuid\nLIMIT 2",
  order: ["orgId"],
  marks: [[585,587]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["customer_id","text"],["has_usage_credits","bool"],["name","text"],["website","text"],["onboarding","json"],["stripe_info","json"]],
  readers: { bool: reylo.readBool, json: reylo.readJson },
  row: (v) => ({ "customer_id": v[0], "has_usage_credits": v[1], "name": v[2], "website": v[3], "onboarding": v[4], "stripe_info": v[5] }),
  outer: {"limit":true},
  source: "backend/functions/_backend/utils/billing_queries/plans/get_org_with_customer_info.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getOrgWithCustomerInfo.Params, getOrgWithCustomerInfo.Row, "maybeOne", "postgres", getOrgWithCustomerInfo.QueryError> & QueryColumns<getOrgWithCustomerInfo.Row> & {
  readonly source: string;
  readonly "~standard": getOrgWithCustomerInfo.StandardQuery;
};
export declare namespace getOrgWithCustomerInfo {
  type Params = { orgId: string };
  type Row = {
    customer_id: string | null;
    /** True only with positive, unexpired usage credits. */
    has_usage_credits: boolean;
    name: string;
    website: string | null;
    /** Onboarding answers (extensible JSONB). Currently: {"intent": unknown|ota|builder|both|exploring|publish, "starting_out": boolean, "development_environment": hosted_builder|ai_assistant|hand_coded|other|local_project|exploring|skipped}. Used for segmentation and to tailor the org experience. */
    onboarding: Json;
    stripe_info: { status: "created" | "succeeded" | "updated" | "failed" | "deleted" | "canceled" | null; subscription_id: string | null; subscription_anchor_start: string; subscription_anchor_end: string; trial_at: string; created_at: string; product_id: string; price_id: string | null } | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "customer_id"; decode(value: string): string }, { readonly name: "has_usage_credits"; decode(value: string): boolean }, { readonly name: "name"; decode(value: string): string }, { readonly name: "website"; decode(value: string): string }, { readonly name: "onboarding"; decode(value: string): Json }, { readonly name: "stripe_info"; decode(value: string): { status: "created" | "succeeded" | "updated" | "failed" | "deleted" | "canceled" | null; subscription_id: string | null; subscription_anchor_start: string; subscription_anchor_end: string; trial_at: string; created_at: string; product_id: string; price_id: string | null } }] } }
}

export const getPlanPriceIdsByProduct = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :productId::text AS product_id\n)\nSELECT p.price_m_id, p.price_y_id, p.price_m_id_us, p.price_y_id_us, p.stripe_id, p.stripe_id_us, p.regional_price_ids\nFROM public.plans p\nCROSS JOIN input\nWHERE p.stripe_id = input.product_id OR p.stripe_id_us = input.product_id\nLIMIT 2\n",
  params: ["productId"],
  cardinality: "many",
  readOnly: true,
  text: "WITH input AS (\n  SELECT $1::text AS product_id\n)\nSELECT p.price_m_id, p.price_y_id, p.price_m_id_us, p.price_y_id_us, p.stripe_id, p.stripe_id_us, p.regional_price_ids\nFROM public.plans p\nCROSS JOIN input\nWHERE p.stripe_id = input.product_id OR p.stripe_id_us = input.product_id\nLIMIT 2",
  order: ["productId"],
  marks: [[25,27]],
  inputs: {"productId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["price_m_id","text"],["price_y_id","text"],["price_m_id_us","text"],["price_y_id_us","text"],["stripe_id","text"],["stripe_id_us","text"],["regional_price_ids","json"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "price_m_id": v[0], "price_y_id": v[1], "price_m_id_us": v[2], "price_y_id_us": v[3], "stripe_id": v[4], "stripe_id_us": v[5], "regional_price_ids": v[6] }),
  key: ["stripe_id"],
  outer: {"limit":true},
  source: "backend/functions/_backend/utils/billing_queries/stripe/get_plan_price_ids_by_product.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getPlanPriceIdsByProduct.Params, getPlanPriceIdsByProduct.Row, "many", "postgres", getPlanPriceIdsByProduct.QueryError> & QueryColumns<getPlanPriceIdsByProduct.Row> & {
  readonly source: string;
  readonly "~standard": getPlanPriceIdsByProduct.StandardQuery;
};
export declare namespace getPlanPriceIdsByProduct {
  type Params = { productId: string };
  type Row = {
    price_m_id: string;
    price_y_id: string;
    /** Monthly Stripe price id on the US Stripe account. */
    price_m_id_us: string | null;
    /** Yearly Stripe price id on the US Stripe account. */
    price_y_id_us: string | null;
    stripe_id: string;
    /** Stripe product id on the US Stripe account. */
    stripe_id_us: string | null;
    /** Stripe prices per regional price tier: {"<tier>": {"price_m_id", "price_y_id", "price_m_id_us", "price_y_id_us"}}. Tiers absent here sell the full price. */
    regional_price_ids: Record<string, Json>;
  };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "price_m_id"; decode(value: string): string }, { readonly name: "price_y_id"; decode(value: string): string }, { readonly name: "price_m_id_us"; decode(value: string): string }, { readonly name: "price_y_id_us"; decode(value: string): string }, { readonly name: "stripe_id"; decode(value: string): string }, { readonly name: "stripe_id_us"; decode(value: string): string }, { readonly name: "regional_price_ids"; decode(value: string): Record<string, Json> }] } }
}

export const getProductionChannelReportedPackages = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT av.native_packages, av.cli_version\nFROM public.channels ch\nINNER JOIN public.app_versions av ON av.id = ch.version\nWHERE ch.app_id = :appId\n  AND ch.name = 'production'\n  AND ch.version IS NOT NULL\n  AND COALESCE(av.deleted, false) = false\nLIMIT 1\n",
  params: ["appId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT av.native_packages, av.cli_version\nFROM public.channels ch\nINNER JOIN public.app_versions av ON av.id = ch.version\nWHERE ch.app_id = $1\n  AND ch.name = 'production'\n  AND ch.version IS NOT NULL\n  AND COALESCE(av.deleted, false) = false\nLIMIT 1",
  order: ["appId"],
  marks: [[140,142]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["native_packages","json[]"],["cli_version","text"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "native_packages": v[0], "cli_version": v[1] }),
  dimensions: reylo.arrayDimensions,
  outer: {"limit":true},
  source: "backend/functions/_backend/utils/billing_queries/onboarding/get_production_channel_reported_packages.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getProductionChannelReportedPackages.Params, getProductionChannelReportedPackages.Row, "maybeOne", "postgres", getProductionChannelReportedPackages.QueryError> & QueryColumns<getProductionChannelReportedPackages.Row> & {
  readonly source: string;
  readonly "~standard": getProductionChannelReportedPackages.StandardQuery;
};
export declare namespace getProductionChannelReportedPackages {
  type Params = { appId: string };
  type Row = {
    native_packages: Json[] | null;
    /** The version of @capgo/cli used to upload this bundle */
    cli_version: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "native_packages"; decode(value: string): Json[] }, { readonly name: "cli_version"; decode(value: string): string }] } }
}

export const getRenewalTrialActivationAttempt = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT r.attempt_id\nFROM public.trial_activation_receipts r\nJOIN public.stripe_info s ON s.customer_id = r.customer_id\nWHERE r.customer_id = :customerId AND r.committed AND r.deleted_at IS NULL AND s.paid_at IS NULL AND s.subscription_id IS NULL\nLIMIT 2\n",
  params: ["customerId"],
  cardinality: "many",
  text: "SELECT r.attempt_id\nFROM public.trial_activation_receipts r\nJOIN public.stripe_info s ON s.customer_id = r.customer_id\nWHERE r.customer_id = $1 AND r.committed AND r.deleted_at IS NULL AND s.paid_at IS NULL AND s.subscription_id IS NULL\nLIMIT 2",
  order: ["customerId"],
  marks: [[141,143]],
  inputs: {"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["attempt_id","text"]],
  row: (v) => ({ "attempt_id": v[0] }),
  key: ["attempt_id"],
  outer: {"limit":true},
  source: "backend/functions/_backend/utils/billing_queries/stripe/get_renewal_trial_activation_attempt.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getRenewalTrialActivationAttempt.Params, getRenewalTrialActivationAttempt.Row, "many", "postgres", getRenewalTrialActivationAttempt.QueryError> & QueryColumns<getRenewalTrialActivationAttempt.Row> & {
  readonly source: string;
  readonly "~standard": getRenewalTrialActivationAttempt.StandardQuery;
};
export declare namespace getRenewalTrialActivationAttempt {
  type Params = { customerId: string };
  type Row = { attempt_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "attempt_id"; decode(value: string): string }] } }
}

export const getRoleBindingForBentoFirstOrg = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT\n  binding.id,\n  binding.principal_type,\n  binding.principal_id,\n  binding.scope_type,\n  binding.org_id,\n  binding.granted_at,\n  binding.is_direct,\n  (binding.expires_at IS NULL OR binding.expires_at > pg_catalog.now()) AS is_active,\n  users.email\nFROM public.role_bindings AS binding\nLEFT JOIN public.users AS users\n  ON users.id = binding.principal_id\nWHERE binding.id = :roleBindingId::uuid\nLIMIT 1\n",
  params: ["roleBindingId"],
  cardinality: "maybeOne",
  text: "SELECT\n  binding.id,\n  binding.principal_type,\n  binding.principal_id,\n  binding.scope_type,\n  binding.org_id,\n  binding.granted_at,\n  binding.is_direct,\n  (binding.expires_at IS NULL OR binding.expires_at > pg_catalog.now()) AS is_active,\n  users.email\nFROM public.role_bindings AS binding\nLEFT JOIN public.users AS users\n  ON users.id = binding.principal_id\nWHERE binding.id = $1::uuid\nLIMIT 1",
  order: ["roleBindingId"],
  marks: [[379,381]],
  inputs: {"roleBindingId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["principal_type","text"],["principal_id","text"],["scope_type","text"],["org_id","text"],["granted_at","timestamptz"],["is_direct","bool"],["is_active","bool"],["email","text"]],
  readers: { bool: reylo.readBool, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "principal_type": v[1], "principal_id": v[2], "scope_type": v[3], "org_id": v[4], "granted_at": v[5], "is_direct": v[6], "is_active": v[7], "email": v[8] }),
  outer: {"limit":true},
  source: "backend/functions/_backend/utils/billing_queries/bento/get_role_binding_for_bento_first_org.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getRoleBindingForBentoFirstOrg.Params, getRoleBindingForBentoFirstOrg.Row, "maybeOne", "postgres", getRoleBindingForBentoFirstOrg.QueryError> & QueryColumns<getRoleBindingForBentoFirstOrg.Row> & {
  readonly source: string;
  readonly "~standard": getRoleBindingForBentoFirstOrg.StandardQuery;
};
export declare namespace getRoleBindingForBentoFirstOrg {
  type Params = { roleBindingId: string };
  type Row = { id: string; principal_type: string; principal_id: string; scope_type: string; org_id: string | null; granted_at: string; is_direct: boolean; is_active: boolean | null; email: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "principal_type"; decode(value: string): string }, { readonly name: "principal_id"; decode(value: string): string }, { readonly name: "scope_type"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "granted_at"; decode(value: string): string }, { readonly name: "is_direct"; decode(value: string): boolean }, { readonly name: "is_active"; decode(value: string): boolean }, { readonly name: "email"; decode(value: string): string }] } }
}

export const getUnfinishedCreditSaveOffer = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id::text, subscription_id, reason, offer_type, monthly_amount, currency, coupon_id, percent_off, duration_months, credits\nFROM public.cancel_save_offers\nWHERE customer_id = :customerId AND subscription_id = :subscriptionId AND credit_grant_id IS NOT NULL\n  AND outcome IN ('offered', 'accepting')\nORDER BY created_at DESC\nLIMIT 1\n",
  params: ["customerId","subscriptionId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT id::text, subscription_id, reason, offer_type, monthly_amount, currency, coupon_id, percent_off, duration_months, credits\nFROM public.cancel_save_offers\nWHERE customer_id = $1 AND subscription_id = $2 AND credit_grant_id IS NOT NULL\n  AND outcome IN ('offered', 'accepting')\nORDER BY created_at DESC\nLIMIT 1",
  order: ["customerId","subscriptionId"],
  marks: [[180,182],[205,207]],
  inputs: {"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"subscriptionId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"],["subscription_id","text"],["reason","text"],["offer_type","text"],["monthly_amount","int8"],["currency","text"],["coupon_id","text"],["percent_off","int"],["duration_months","int"],["credits","decimal"]],
  readers: { int: reylo.readNumber, int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "subscription_id": v[1], "reason": v[2], "offer_type": v[3], "monthly_amount": v[4], "currency": v[5], "coupon_id": v[6], "percent_off": v[7], "duration_months": v[8], "credits": v[9] }),
  outer: {"order":true,"limit":true},
  source: "backend/functions/_backend/utils/billing_queries/cancel/get_unfinished_credit_save_offer.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getUnfinishedCreditSaveOffer.Params, getUnfinishedCreditSaveOffer.Row, "maybeOne", "postgres", getUnfinishedCreditSaveOffer.QueryError> & QueryColumns<getUnfinishedCreditSaveOffer.Row> & {
  readonly source: string;
  readonly "~standard": getUnfinishedCreditSaveOffer.StandardQuery;
};
export declare namespace getUnfinishedCreditSaveOffer {
  type Params = { customerId: string; subscriptionId: string };
  type Row = { id: string; subscription_id: string; reason: string; offer_type: "discount" | "credits"; monthly_amount: bigint; currency: string; coupon_id: string | null; percent_off: number | null; duration_months: number | null; credits: string | null };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "subscription_id"; decode(value: string): string }, { readonly name: "reason"; decode(value: string): string }, { readonly name: "offer_type"; decode(value: string): "discount" | "credits" }, { readonly name: "monthly_amount"; decode(value: string): bigint }, { readonly name: "currency"; decode(value: string): string }, { readonly name: "coupon_id"; decode(value: string): string }, { readonly name: "percent_off"; decode(value: string): number }, { readonly name: "duration_months"; decode(value: string): number }, { readonly name: "credits"; decode(value: string): string }] } }
}

export const getUserBentoEventsState = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT email, onboarding\nFROM public.users\nWHERE id = :userId::uuid\n",
  params: ["userId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT email, onboarding\nFROM public.users\nWHERE id = $1::uuid",
  order: ["userId"],
  marks: [[54,56]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["email","text"],["onboarding","json"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "email": v[0], "onboarding": v[1] }),
  outer: {},
  source: "backend/functions/_backend/utils/billing_queries/bento/get_user_bento_events_state.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getUserBentoEventsState.Params, getUserBentoEventsState.Row, "maybeOne", "postgres", getUserBentoEventsState.QueryError> & QueryColumns<getUserBentoEventsState.Row> & {
  readonly source: string;
  readonly "~standard": getUserBentoEventsState.StandardQuery;
};
export declare namespace getUserBentoEventsState {
  type Params = { userId: string };
  type Row = {
    email: string;
    /** Persisted create-app onboarding wizard progress for resume and admin drop-off. Keys: status, step, flow, final_step, development_environment, intent, details_step, setup_stage, app_name, app_id, existing_app, existing_app_setup, store_url, imported_store_app_id, org_name, estimated_users_index, onboarding_attempt_id, last_run_id, abtests, updated_at, completed_at. */
    onboarding: Json;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "email"; decode(value: string): string }, { readonly name: "onboarding"; decode(value: string): Json }] } }
}

export const hasAcceptedOrAcceptingSaveOffer = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT 1 AS found\nFROM public.cancel_save_offers\nWHERE customer_id = :customerId AND outcome IN ('accepting', 'accepted')\nLIMIT 1\n",
  params: ["customerId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT 1 AS found\nFROM public.cancel_save_offers\nWHERE customer_id = $1 AND outcome IN ('accepting', 'accepted')\nLIMIT 1",
  order: ["customerId"],
  marks: [[69,71]],
  inputs: {"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["found","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "found": v[0] }),
  outer: {"limit":true},
  source: "backend/functions/_backend/utils/billing_queries/cancel/has_accepted_or_accepting_save_offer.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<hasAcceptedOrAcceptingSaveOffer.Params, hasAcceptedOrAcceptingSaveOffer.Row, "maybeOne", "postgres", hasAcceptedOrAcceptingSaveOffer.QueryError> & QueryColumns<hasAcceptedOrAcceptingSaveOffer.Row> & {
  readonly source: string;
  readonly "~standard": hasAcceptedOrAcceptingSaveOffer.StandardQuery;
};
export declare namespace hasAcceptedOrAcceptingSaveOffer {
  type Params = { customerId: string };
  type Row = { found: 1 };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "found"; decode(value: string): 1 }] } }
}

export const hasProvisionedCardTrial = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT 1 AS found\nFROM public.orgs o\nJOIN public.trial_activation_receipts r ON r.customer_id = o.customer_id AND r.committed\nWHERE o.created_by = :userId::uuid\nLIMIT 1\n",
  params: ["userId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT 1 AS found\nFROM public.orgs o\nJOIN public.trial_activation_receipts r ON r.customer_id = o.customer_id AND r.committed\nWHERE o.created_by = $1::uuid\nLIMIT 1",
  order: ["userId"],
  marks: [[147,149]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["found","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "found": v[0] }),
  outer: {"limit":true},
  source: "backend/functions/_backend/utils/billing_queries/billing/has_provisioned_card_trial.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<hasProvisionedCardTrial.Params, hasProvisionedCardTrial.Row, "maybeOne", "postgres", hasProvisionedCardTrial.QueryError> & QueryColumns<hasProvisionedCardTrial.Row> & {
  readonly source: string;
  readonly "~standard": hasProvisionedCardTrial.StandardQuery;
};
export declare namespace hasProvisionedCardTrial {
  type Params = { userId: string };
  type Row = { found: 1 };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "found"; decode(value: string): 1 }] } }
}

export const insertCancelAttempt = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.cancel_attempts (org_id, customer_id, reason, offer_id, founder_call_shown)\nVALUES (:orgId::uuid, :customerId, :reason, :offerId::nullable(uuid), :founderCallShown)\nRETURNING id::text AS id\n",
  params: ["orgId","customerId","reason","offerId","founderCallShown"],
  cardinality: "one",
  text: "INSERT INTO public.cancel_attempts (org_id, customer_id, reason, offer_id, founder_call_shown)\nVALUES ($1::uuid, $2, $3, $4::uuid, $5)\nRETURNING id::text AS id",
  order: ["orgId","customerId","reason","offerId","founderCallShown"],
  marks: [[103,105],[113,115],[117,119],[121,123],[131,133]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"reason":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"offerId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true},"founderCallShown":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  source: "backend/functions/_backend/utils/billing_queries/cancel/insert_cancel_attempt.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<insertCancelAttempt.Params, insertCancelAttempt.Row, "one", "postgres", insertCancelAttempt.QueryError> & QueryColumns<insertCancelAttempt.Row> & {
  readonly source: string;
  readonly "~standard": insertCancelAttempt.StandardQuery;
};
export declare namespace insertCancelAttempt {
  type Params = { orgId: string; customerId: string; reason: string; offerId?: string | null; founderCallShown: boolean };
  type Row = { id: string };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "created_at" | "customer_id" | "founder_call_shown" | "id" | "org_id" | "reason"; table: "cancel_attempts" };
    "23503": { constraint: "cancel_attempts_offer_id_fkey" | "cancel_attempts_org_id_fkey"; table: "cancel_attempts" | "cancel_save_offers" | "orgs" };
    "23505": { constraint: "cancel_attempts_pkey"; table: "cancel_attempts" };
    "23514": { constraint: "cancel_attempts_check"; table: "cancel_attempts" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

export const insertCancelSaveCreditGrant = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.usage_credit_grants (org_id, credits_total, credits_consumed, granted_at, expires_at, source, source_ref, notes)\nVALUES (:orgId::uuid, :credits, 0, now(), now() + make_interval(months => :expiryMonths::int), 'cancel_save_offer', :sourceRef::jsonb, :notes)\nRETURNING id::text AS id\n",
  params: ["orgId","credits","expiryMonths","sourceRef","notes"],
  cardinality: "one",
  text: "INSERT INTO public.usage_credit_grants (org_id, credits_total, credits_consumed, granted_at, expires_at, source, source_ref, notes)\nVALUES ($1::uuid, $2, 0, now(), now() + make_interval(months => $3::int), 'cancel_save_offer', $4::jsonb, $5)\nRETURNING id::text AS id",
  order: ["orgId","credits","expiryMonths","sourceRef","notes"],
  marks: [[140,142],[150,152],[196,198],[227,229],[238,240]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"credits":{"type":{"kind":"decimal","precision":18,"min_scale":6,"max_scale":6,"min":"0","nan":true,"label":"numeric"},"kind":"decimal","nullable":false},"expiryMonths":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false},"sourceRef":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false},"notes":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  jsonWriter: reylo.jsonWriter,
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  source: "backend/functions/_backend/utils/billing_queries/cancel/insert_cancel_save_credit_grant.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<insertCancelSaveCreditGrant.Params, insertCancelSaveCreditGrant.Row, "one", "postgres", insertCancelSaveCreditGrant.QueryError> & QueryColumns<insertCancelSaveCreditGrant.Row> & {
  readonly source: string;
  readonly "~standard": insertCancelSaveCreditGrant.StandardQuery;
};
export declare namespace insertCancelSaveCreditGrant {
  type Params = { orgId: string; credits: string; expiryMonths: number; sourceRef: JsonInput; notes?: string | null };
  type Row = { id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

export const insertCancelSaveCreditTransaction = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :orgId::uuid AS org_id\n)\nINSERT INTO public.usage_credit_transactions (org_id, grant_id, transaction_type, amount, balance_after, description, source_ref)\nSELECT input.org_id, :grantId::uuid, 'manual_grant', :amount,\n  COALESCE((SELECT available_credits FROM public.usage_credit_balances WHERE org_id = input.org_id), 0),\n  :description, :sourceRef::jsonb\nFROM input\n",
  params: ["orgId","grantId","amount","description","sourceRef"],
  cardinality: "none",
  text: "WITH input AS (\n  SELECT $1::uuid AS org_id\n)\nINSERT INTO public.usage_credit_transactions (org_id, grant_id, transaction_type, amount, balance_after, description, source_ref)\nSELECT input.org_id, $2::uuid, 'manual_grant', $3,\n  COALESCE((SELECT available_credits FROM public.usage_credit_balances WHERE org_id = input.org_id), 0),\n  $4, $5::jsonb\nFROM input",
  order: ["orgId","grantId","amount","description","sourceRef"],
  marks: [[25,27],[197,199],[223,225],[334,336],[338,340]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"grantId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"amount":{"type":{"kind":"decimal","precision":18,"min_scale":6,"max_scale":6,"nan":true,"label":"numeric"},"kind":"decimal","nullable":false},"description":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"sourceRef":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false}},
  columns: [],
  jsonWriter: reylo.jsonWriter,
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  source: "backend/functions/_backend/utils/billing_queries/cancel/insert_cancel_save_credit_transaction.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<insertCancelSaveCreditTransaction.Params, insertCancelSaveCreditTransaction.Row, "none", "postgres", insertCancelSaveCreditTransaction.QueryError> & QueryColumns<insertCancelSaveCreditTransaction.Row> & {
  readonly source: string;
  readonly "~standard": insertCancelSaveCreditTransaction.StandardQuery;
};
export declare namespace insertCancelSaveCreditTransaction {
  type Params = { orgId: string; grantId: string; amount: string; description?: string | null; sourceRef: JsonInput };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const insertCancelSaveOffer = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.cancel_save_offers\n  (org_id, customer_id, subscription_id, billing_account, reason, monthly_amount, currency, offer_type, coupon_id, percent_off, duration_months, credits)\nVALUES (:orgId::uuid, :customerId, :subscriptionId, :billingAccount, :reason, :monthlyAmount, :currency, :offerType, :couponId::nullable(text), :percentOff::nullable(int4), :durationMonths::nullable(int4), :credits::nullable(numeric))\nRETURNING id::text, subscription_id, reason, offer_type, monthly_amount, currency, coupon_id, percent_off, duration_months, credits\n",
  params: ["orgId","customerId","subscriptionId","billingAccount","reason","monthlyAmount","currency","offerType","couponId","percentOff","durationMonths","credits"],
  cardinality: "one",
  text: "INSERT INTO public.cancel_save_offers\n  (org_id, customer_id, subscription_id, billing_account, reason, monthly_amount, currency, offer_type, coupon_id, percent_off, duration_months, credits)\nVALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9::text, $10::int4, $11::int4, $12::numeric)\nRETURNING id::text, subscription_id, reason, offer_type, monthly_amount, currency, coupon_id, percent_off, duration_months, credits",
  order: ["orgId","customerId","subscriptionId","billingAccount","reason","monthlyAmount","currency","offerType","couponId","percentOff","durationMonths","credits"],
  marks: [[200,202],[210,212],[214,216],[218,220],[222,224],[226,228],[230,232],[234,236],[238,240],[248,251],[259,262],[270,273]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"subscriptionId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"billingAccount":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"reason":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"monthlyAmount":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"currency":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"offerType":{"type":{"kind":"enum","type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"values":[{"value":"discount"},{"value":"credits"}]},"kind":"text","nullable":false},"couponId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"percentOff":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":true},"durationMonths":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":true},"credits":{"type":{"kind":"decimal","min_scale":0,"max_scale":16383,"exclusive_min":"-1e131072","exclusive_max":"1e131072","infinity":true,"nan":true,"label":"numeric"},"kind":"decimal","nullable":true}},
  columns: [["id","text"],["subscription_id","text"],["reason","text"],["offer_type","text"],["monthly_amount","int8"],["currency","text"],["coupon_id","text"],["percent_off","int"],["duration_months","int"],["credits","decimal"]],
  readers: { int: reylo.readNumber, int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "subscription_id": v[1], "reason": v[2], "offer_type": v[3], "monthly_amount": v[4], "currency": v[5], "coupon_id": v[6], "percent_off": v[7], "duration_months": v[8], "credits": v[9] }),
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  source: "backend/functions/_backend/utils/billing_queries/cancel/insert_cancel_save_offer.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<insertCancelSaveOffer.Params, insertCancelSaveOffer.Row, "one", "postgres", insertCancelSaveOffer.QueryError> & QueryColumns<insertCancelSaveOffer.Row> & {
  readonly source: string;
  readonly "~standard": insertCancelSaveOffer.StandardQuery;
};
export declare namespace insertCancelSaveOffer {
  type Params = { orgId: string; customerId: string; subscriptionId: string; billingAccount: string; reason: string; monthlyAmount: number | bigint | string; currency: string; offerType: "discount" | "credits"; couponId?: string | null; percentOff?: number | null; durationMonths?: number | null; credits?: string | null };
  type Row = { id: string; subscription_id: string; reason: string; offer_type: "discount" | "credits"; monthly_amount: bigint; currency: string; coupon_id: string | null; percent_off: number | null; duration_months: number | null; credits: string | null };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "billing_account" | "created_at" | "currency" | "customer_id" | "id" | "monthly_amount" | "offer_type" | "org_id" | "outcome" | "reason" | "subscription_id"; table: "cancel_save_offers" };
    "23503": { constraint: "cancel_save_offers_credit_grant_id_fkey" | "cancel_save_offers_org_id_fkey"; table: "cancel_save_offers" | "orgs" | "usage_credit_grants" };
    "23505": { constraint: "cancel_save_offers_one_accept_per_customer_idx" | "cancel_save_offers_pkey"; table: "cancel_save_offers" };
    "23514": { constraint: "cancel_save_offers_accepted_check" | "cancel_save_offers_check" | "cancel_save_offers_credits_check" | "cancel_save_offers_duration_months_check" | "cancel_save_offers_offer_type_check" | "cancel_save_offers_outcome_check" | "cancel_save_offers_percent_off_check" | "cancel_save_offers_type_fields_check"; table: "cancel_save_offers" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "subscription_id"; decode(value: string): string }, { readonly name: "reason"; decode(value: string): string }, { readonly name: "offer_type"; decode(value: string): "discount" | "credits" }, { readonly name: "monthly_amount"; decode(value: string): bigint }, { readonly name: "currency"; decode(value: string): string }, { readonly name: "coupon_id"; decode(value: string): string }, { readonly name: "percent_off"; decode(value: string): number }, { readonly name: "duration_months"; decode(value: string): number }, { readonly name: "credits"; decode(value: string): string }] } }
}

export const insertInvoiceEmailDelivery = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :customerId::nullable(text) AS customer_id\n)\nINSERT INTO public.invoice_email_deliveries (org_id, billing_account, customer_id, invoice_id, recipients)\nSELECT o.id, :billingAccount, input.customer_id, :invoiceId,\n  CASE WHEN NOT COALESCE(p.enabled, true) THEN '{}'::text[]\n    WHEN cardinality(p.recipients) > 0 THEN p.recipients\n    ELSE array_remove(ARRAY[COALESCE(NULLIF(trim(:customerEmail::nullable(text)), ''), NULLIF(trim(o.management_email), ''))], NULL)\n  END\nFROM public.orgs o\nCROSS JOIN input\nLEFT JOIN public.invoice_email_preferences p ON p.org_id = o.id\nWHERE o.id = :orgId::uuid AND o.customer_id = input.customer_id\nON CONFLICT (billing_account, invoice_id) DO NOTHING\nRETURNING id, recipients\n",
  params: ["customerId","billingAccount","invoiceId","customerEmail","orgId"],
  cardinality: "maybeOne",
  text: "WITH input AS (\n  SELECT $1::text AS customer_id\n)\nINSERT INTO public.invoice_email_deliveries (org_id, billing_account, customer_id, invoice_id, recipients)\nSELECT o.id, $2, input.customer_id, $3,\n  CASE WHEN NOT COALESCE(p.enabled, true) THEN '{}'::text[]\n    WHEN cardinality(p.recipients) > 0 THEN p.recipients\n    ELSE array_remove(ARRAY[COALESCE(NULLIF(trim($4::text), ''), NULLIF(trim(o.management_email), ''))], NULL)\n  END\nFROM public.orgs o\nCROSS JOIN input\nLEFT JOIN public.invoice_email_preferences p ON p.org_id = o.id\nWHERE o.id = $5::uuid AND o.customer_id = input.customer_id\nON CONFLICT (billing_account, invoice_id) DO NOTHING\nRETURNING id, recipients",
  order: ["customerId","billingAccount","invoiceId","customerEmail","orgId"],
  marks: [[25,27],[171,173],[194,196],[364,366],[545,547]],
  inputs: {"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"billingAccount":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"invoiceId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"customerEmail":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["recipients","text[]"]],
  row: (v) => ({ "id": v[0], "recipients": v[1] }),
  dimensions: reylo.arrayDimensions,
  source: "backend/functions/_backend/utils/billing_queries/billing/insert_invoice_email_delivery.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<insertInvoiceEmailDelivery.Params, insertInvoiceEmailDelivery.Row, "maybeOne", "postgres", insertInvoiceEmailDelivery.QueryError> & QueryColumns<insertInvoiceEmailDelivery.Row> & {
  readonly source: string;
  readonly "~standard": insertInvoiceEmailDelivery.StandardQuery;
};
export declare namespace insertInvoiceEmailDelivery {
  type Params = { customerId?: string | null; billingAccount: string; invoiceId: string; customerEmail?: string | null; orgId: string };
  type Row = { id: string; recipients: (string | null)[] };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "recipients"; decode(value: string): (string | null)[] }] } }
}

export const insertStripeInfo = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.stripe_info (product_id, customer_id, trial_at, billing_account)\nVALUES (:productId, :customerId, :trialAt::timestamptz, :billingAccount)\n",
  params: ["productId","customerId","trialAt","billingAccount"],
  cardinality: "none",
  text: "INSERT INTO public.stripe_info (product_id, customer_id, trial_at, billing_account)\nVALUES ($1, $2, $3::timestamptz, $4)",
  order: ["productId","customerId","trialAt","billingAccount"],
  marks: [[92,94],[96,98],[100,102],[117,119]],
  inputs: {"productId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"trialAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"billingAccount":{"type":{"kind":"enum","type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"values":[{"value":"ee"},{"value":"us"}]},"kind":"text","nullable":false}},
  columns: [],
  valueChecks: { time: reylo.timeCheck },
  source: "backend/functions/_backend/utils/billing_queries/stripe/insert_stripe_info.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<insertStripeInfo.Params, insertStripeInfo.Row, "none", "postgres", insertStripeInfo.QueryError> & QueryColumns<insertStripeInfo.Row> & {
  readonly source: string;
  readonly "~standard": insertStripeInfo.StandardQuery;
};
export declare namespace insertStripeInfo {
  type Params = {
    productId: string;
    customerId: string;
    trialAt: string;
    /** Stripe account: ee (Capgo OÜ legacy) or us (CodepushGo LLC). */
    billingAccount: "ee" | "us";
  };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const linkOrgCustomerCas = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.orgs\nSET customer_id = :customerId\nWHERE id = :orgId::uuid AND customer_id IS NOT DISTINCT FROM :observedCustomerId::nullable(text)\nRETURNING customer_id\n",
  params: ["customerId","orgId","observedCustomerId"],
  cardinality: "maybeOne",
  text: "UPDATE public.orgs\nSET customer_id = $1\nWHERE id = $2::uuid AND customer_id IS NOT DISTINCT FROM $3::text\nRETURNING customer_id",
  order: ["customerId","orgId","observedCustomerId"],
  marks: [[37,39],[51,53],[97,99]],
  inputs: {"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":true},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"observedCustomerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true}},
  columns: [["customer_id","text"]],
  row: (v) => ({ "customer_id": v[0] }),
  source: "backend/functions/_backend/utils/billing_queries/stripe/link_org_customer_cas.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<linkOrgCustomerCas.Params, linkOrgCustomerCas.Row, "maybeOne", "postgres", linkOrgCustomerCas.QueryError> & QueryColumns<linkOrgCustomerCas.Row> & {
  readonly source: string;
  readonly "~standard": linkOrgCustomerCas.StandardQuery;
};
export declare namespace linkOrgCustomerCas {
  type Params = { customerId?: string | null; orgId: string; observedCustomerId?: string | null };
  type Row = { customer_id: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "customer_id"; decode(value: string): string }] } }
}

export const linkSaveOfferCreditGrant = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.cancel_save_offers\nSET credit_grant_id = :grantId::uuid\nWHERE id = :offerId::uuid\n",
  params: ["grantId","offerId"],
  cardinality: "none",
  text: "UPDATE public.cancel_save_offers\nSET credit_grant_id = $1::uuid\nWHERE id = $2::uuid",
  order: ["grantId","offerId"],
  marks: [[55,57],[75,77]],
  inputs: {"grantId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"offerId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/utils/billing_queries/cancel/link_save_offer_credit_grant.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<linkSaveOfferCreditGrant.Params, linkSaveOfferCreditGrant.Row, "none", "postgres", linkSaveOfferCreditGrant.QueryError> & QueryColumns<linkSaveOfferCreditGrant.Row> & {
  readonly source: string;
  readonly "~standard": linkSaveOfferCreditGrant.StandardQuery;
};
export declare namespace linkSaveOfferCreditGrant {
  type Params = { grantId: string; offerId: string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "billing_account" | "created_at" | "currency" | "customer_id" | "founder_call_shown" | "id" | "monthly_amount" | "offer_type" | "org_id" | "outcome" | "reason" | "subscription_id"; table: "cancel_attempts" | "cancel_save_offers" };
    "23503": { constraint: "cancel_attempts_offer_id_fkey" | "cancel_attempts_org_id_fkey" | "cancel_save_offers_credit_grant_id_fkey" | "cancel_save_offers_org_id_fkey"; table: "cancel_attempts" | "cancel_save_offers" | "orgs" | "usage_credit_grants" };
    "23505": { constraint: "cancel_attempts_pkey" | "cancel_save_offers_one_accept_per_customer_idx" | "cancel_save_offers_pkey"; table: "cancel_attempts" | "cancel_save_offers" };
    "23514": { constraint: "cancel_attempts_check" | "cancel_save_offers_accepted_check" | "cancel_save_offers_check" | "cancel_save_offers_credits_check" | "cancel_save_offers_duration_months_check" | "cancel_save_offers_offer_type_check" | "cancel_save_offers_outcome_check" | "cancel_save_offers_percent_off_check" | "cancel_save_offers_type_fields_check"; table: "cancel_attempts" | "cancel_save_offers" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const listAllAppsReportedPackages = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH production AS (\n  SELECT DISTINCT ON (ch.app_id)\n    ch.app_id,\n    av.native_packages AS production_native_packages,\n    av.cli_version AS production_cli_version\n  FROM public.channels ch\n  INNER JOIN public.app_versions av ON av.id = ch.version\n  WHERE ch.name = 'production'\n    AND ch.version IS NOT NULL\n    AND COALESCE(av.deleted, false) = false\n  ORDER BY ch.app_id, ch.id\n),\nlatest AS (\n  SELECT DISTINCT ON (av.app_id)\n    av.app_id,\n    av.native_packages AS latest_native_packages,\n    av.cli_version AS latest_cli_version\n  FROM public.app_versions av\n  WHERE COALESCE(av.deleted, false) = false\n  ORDER BY av.app_id, av.id DESC\n)\nSELECT\n  a.app_id,\n  (p.app_id IS NOT NULL) AS has_production_channel,\n  p.production_native_packages,\n  p.production_cli_version,\n  (l.app_id IS NOT NULL) AS has_latest_upload,\n  l.latest_native_packages,\n  l.latest_cli_version\nFROM public.apps a\nLEFT JOIN production p ON p.app_id = a.app_id\nLEFT JOIN latest l ON l.app_id = a.app_id\n",
  params: [],
  cardinality: "many",
  readOnly: true,
  text: "WITH production AS (\n  SELECT DISTINCT ON (ch.app_id)\n    ch.app_id,\n    av.native_packages AS production_native_packages,\n    av.cli_version AS production_cli_version\n  FROM public.channels ch\n  INNER JOIN public.app_versions av ON av.id = ch.version\n  WHERE ch.name = 'production'\n    AND ch.version IS NOT NULL\n    AND COALESCE(av.deleted, false) = false\n  ORDER BY ch.app_id, ch.id\n),\nlatest AS (\n  SELECT DISTINCT ON (av.app_id)\n    av.app_id,\n    av.native_packages AS latest_native_packages,\n    av.cli_version AS latest_cli_version\n  FROM public.app_versions av\n  WHERE COALESCE(av.deleted, false) = false\n  ORDER BY av.app_id, av.id DESC\n)\nSELECT\n  a.app_id,\n  (p.app_id IS NOT NULL) AS has_production_channel,\n  p.production_native_packages,\n  p.production_cli_version,\n  (l.app_id IS NOT NULL) AS has_latest_upload,\n  l.latest_native_packages,\n  l.latest_cli_version\nFROM public.apps a\nLEFT JOIN production p ON p.app_id = a.app_id\nLEFT JOIN latest l ON l.app_id = a.app_id",
  order: [],
  marks: [],
  inputs: {},
  columns: [["app_id","text"],["has_production_channel","bool"],["production_native_packages","json[]"],["production_cli_version","text"],["has_latest_upload","bool"],["latest_native_packages","json[]"],["latest_cli_version","text"]],
  readers: { bool: reylo.readBool, json: reylo.readJson },
  row: (v) => ({ "app_id": v[0], "has_production_channel": v[1], "production_native_packages": v[2], "production_cli_version": v[3], "has_latest_upload": v[4], "latest_native_packages": v[5], "latest_cli_version": v[6] }),
  dimensions: reylo.arrayDimensions,
  key: ["app_id"],
  outer: {},
  source: "backend/functions/_backend/utils/billing_queries/onboarding/list_all_apps_reported_packages.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listAllAppsReportedPackages.Params, listAllAppsReportedPackages.Row, "many", "postgres", listAllAppsReportedPackages.QueryError> & QueryColumns<listAllAppsReportedPackages.Row> & {
  readonly source: string;
  readonly "~standard": listAllAppsReportedPackages.StandardQuery;
};
export declare namespace listAllAppsReportedPackages {
  type Params = Record<string, never>;
  type Row = {
    app_id: string;
    has_production_channel: boolean;
    production_native_packages: Json[] | null;
    /** The version of @capgo/cli used to upload this bundle */
    production_cli_version: string | null;
    has_latest_upload: boolean;
    latest_native_packages: Json[] | null;
    /** The version of @capgo/cli used to upload this bundle */
    latest_cli_version: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "has_production_channel"; decode(value: string): boolean }, { readonly name: "production_native_packages"; decode(value: string): Json[] }, { readonly name: "production_cli_version"; decode(value: string): string }, { readonly name: "has_latest_upload"; decode(value: string): boolean }, { readonly name: "latest_native_packages"; decode(value: string): Json[] }, { readonly name: "latest_cli_version"; decode(value: string): string }] } }
}

export const listAppOnboardingLoginCandidates = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT app_id, onboarding\nFROM public.apps\nWHERE onboarding ->> 'created_by_user_id' = :userId\n  AND onboarding #>> '{setup,todo_list_version}' IN ('2', '3', '4')\n  AND (onboarding #>> '{setup,todo_list_version}' <> '4'\n    OR onboarding #>> '{setup,ota_todo_list_version}' = '1')\n",
  params: ["userId"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT app_id, onboarding\nFROM public.apps\nWHERE onboarding ->> 'created_by_user_id' = $1\n  AND onboarding #>> '{setup,todo_list_version}' IN ('2', '3', '4')\n  AND (onboarding #>> '{setup,todo_list_version}' <> '4'\n    OR onboarding #>> '{setup,ota_todo_list_version}' = '1')",
  order: ["userId"],
  marks: [[87,89]],
  inputs: {"userId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["app_id","text"],["onboarding","json"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "app_id": v[0], "onboarding": v[1] }),
  key: ["app_id"],
  outer: {},
  source: "backend/functions/_backend/utils/billing_queries/onboarding/list_app_onboarding_login_candidates.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listAppOnboardingLoginCandidates.Params, listAppOnboardingLoginCandidates.Row, "many", "postgres", listAppOnboardingLoginCandidates.QueryError> & QueryColumns<listAppOnboardingLoginCandidates.Row> & {
  readonly source: string;
  readonly "~standard": listAppOnboardingLoginCandidates.StandardQuery;
};
export declare namespace listAppOnboardingLoginCandidates {
  type Params = { userId: string };
  type Row = {
    app_id: string;
    /**
     * Feature ledger plus setup source.
     * Shape: {"refreshed_at": iso, "features": {...}, "setup": {
     * "todo_list_version": positive integer (default 2),
     * "source": manual|cli|mcp|ai,
     * "outcome": in_progress|completed|skipped|switched_to_manual,
     * "steps": {step_id: {"status": done|skipped, "at": iso}}}} for v1-v3.
     * Version 1 starts with add_app; version 2 starts with login_cli_mcp.
     * Version 3 has seven flat goals. Version 4 has independent paths.
     * OTA v1 uses setup.ota_todo_list_version="1" and setup.steps.ota.
     * Builder v1 uses setup.builder_todo_list_version="1" and
     * setup.steps.builder.ios/android. Each path is present only when assigned.
     * Manual is the default when setup.source is missing.
     */
    onboarding: Json;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "onboarding"; decode(value: string): Json }] } }
}

export const listAppOrgNamesByAppIds = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT app.app_id, app.owner_org, app.name AS app_name, org.name AS org_name\nFROM public.apps AS app\nJOIN public.orgs AS org ON org.id = app.owner_org\nWHERE app.app_id = ANY(:appIds::varchar[])\n",
  params: ["appIds"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT app.app_id, app.owner_org, app.name AS app_name, org.name AS org_name\nFROM public.apps AS app\nJOIN public.orgs AS org ON org.id = app.owner_org\nWHERE app.app_id = ANY($1::varchar[])",
  order: ["appIds"],
  marks: [[174,176]],
  inputs: {"appIds":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"nullable":true},"label":"_varchar"},"kind":"text[]","nullable":false}},
  columns: [["app_id","text"],["owner_org","text"],["app_name","text"],["org_name","text"]],
  row: (v) => ({ "app_id": v[0], "owner_org": v[1], "app_name": v[2], "org_name": v[3] }),
  key: ["app_id"],
  outer: {},
  source: "backend/functions/_backend/utils/billing_queries/onboarding/list_app_org_names_by_app_ids.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listAppOrgNamesByAppIds.Params, listAppOrgNamesByAppIds.Row, "many", "postgres", listAppOrgNamesByAppIds.QueryError> & QueryColumns<listAppOrgNamesByAppIds.Row> & {
  readonly source: string;
  readonly "~standard": listAppOrgNamesByAppIds.StandardQuery;
};
export declare namespace listAppOrgNamesByAppIds {
  type Params = { appIds: string[] };
  type Row = { app_id: string; owner_org: string; app_name: string | null; org_name: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "app_name"; decode(value: string): string }, { readonly name: "org_name"; decode(value: string): string }] } }
}

export const listBuilderBuildEvidence = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT app_id, platform,\n  bool_or(status IN ('succeeded', 'released')) AS succeeded,\n  bool_or(status = 'failed') AS failed\nFROM public.build_requests\nWHERE app_id = ANY(:appIds::varchar[])\n  AND platform IN ('ios', 'android')\n  AND status IN ('succeeded', 'released', 'failed')\nGROUP BY app_id, platform\n",
  params: ["appIds"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT app_id, platform,\n  bool_or(status IN ('succeeded', 'released')) AS succeeded,\n  bool_or(status = 'failed') AS failed\nFROM public.build_requests\nWHERE app_id = ANY($1::varchar[])\n  AND platform IN ('ios', 'android')\n  AND status IN ('succeeded', 'released', 'failed')\nGROUP BY app_id, platform",
  order: ["appIds"],
  marks: [[171,173]],
  inputs: {"appIds":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"nullable":true},"label":"_varchar"},"kind":"text[]","nullable":false}},
  columns: [["app_id","text"],["platform","text"],["succeeded","bool"],["failed","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "app_id": v[0], "platform": v[1], "succeeded": v[2], "failed": v[3] }),
  key: ["app_id","platform"],
  outer: {},
  source: "backend/functions/_backend/utils/billing_queries/onboarding/list_builder_build_evidence.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listBuilderBuildEvidence.Params, listBuilderBuildEvidence.Row, "many", "postgres", listBuilderBuildEvidence.QueryError> & QueryColumns<listBuilderBuildEvidence.Row> & {
  readonly source: string;
  readonly "~standard": listBuilderBuildEvidence.StandardQuery;
};
export declare namespace listBuilderBuildEvidence {
  type Params = { appIds: string[] };
  type Row = { app_id: string; platform: "ios" | "android"; succeeded: boolean; failed: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "platform"; decode(value: string): "ios" | "android" }, { readonly name: "succeeded"; decode(value: string): boolean }, { readonly name: "failed"; decode(value: string): boolean }] } }
}

export const listBundleTodoEvidence = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT pending.app_id\nFROM pg_catalog.unnest(:appIds::varchar[]) AS pending(app_id)\nWHERE EXISTS (\n  SELECT 1 FROM public.app_versions v\n  WHERE v.app_id = pending.app_id\n    AND v.deleted IS FALSE\n    AND v.name NOT IN ('builtin', 'unknown')\n    AND v.storage_provider <> 'revert_to_builtin'\n    AND (\n      v.manifest_count > 0 OR COALESCE(v.external_url, '') <> '' OR EXISTS (\n        SELECT 1 FROM public.app_versions_meta vm WHERE vm.id = v.id AND vm.size > 0\n      )\n    )\n)\n",
  params: ["appIds"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT pending.app_id\nFROM pg_catalog.unnest($1::varchar[]) AS pending(app_id)\nWHERE EXISTS (\n  SELECT 1 FROM public.app_versions v\n  WHERE v.app_id = pending.app_id\n    AND v.deleted IS FALSE\n    AND v.name NOT IN ('builtin', 'unknown')\n    AND v.storage_provider <> 'revert_to_builtin'\n    AND (\n      v.manifest_count > 0 OR COALESCE(v.external_url, '') <> '' OR EXISTS (\n        SELECT 1 FROM public.app_versions_meta vm WHERE vm.id = v.id AND vm.size > 0\n      )\n    )\n)",
  order: ["appIds"],
  marks: [[45,47]],
  inputs: {"appIds":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"nullable":true},"label":"_varchar"},"kind":"text[]","nullable":false}},
  columns: [["app_id","text"]],
  row: (v) => ({ "app_id": v[0] }),
  outer: {},
  source: "backend/functions/_backend/utils/billing_queries/onboarding/list_bundle_todo_evidence.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listBundleTodoEvidence.Params, listBundleTodoEvidence.Row, "many", "postgres", listBundleTodoEvidence.QueryError> & QueryColumns<listBundleTodoEvidence.Row> & {
  readonly source: string;
  readonly "~standard": listBundleTodoEvidence.StandardQuery;
};
export declare namespace listBundleTodoEvidence {
  type Params = { appIds: string[] };
  type Row = { app_id: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }] } }
}

export const listChannelTodoEvidence = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT DISTINCT ch.app_id\nFROM public.channels ch\nLEFT JOIN public.orgs o ON o.id = ch.owner_org\nWHERE ch.app_id = ANY(:appIds::varchar[])\n  AND (o.default_channels_enabled IS NOT TRUE OR ch.version IS NOT NULL\n    OR NOT EXISTS (SELECT 1 FROM public.channels d WHERE d.app_id = ch.app_id AND d.name = 'production'))\n",
  params: ["appIds"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT DISTINCT ch.app_id\nFROM public.channels ch\nLEFT JOIN public.orgs o ON o.id = ch.owner_org\nWHERE ch.app_id = ANY($1::varchar[])\n  AND (o.default_channels_enabled IS NOT TRUE OR ch.version IS NOT NULL\n    OR NOT EXISTS (SELECT 1 FROM public.channels d WHERE d.app_id = ch.app_id AND d.name = 'production'))",
  order: ["appIds"],
  marks: [[119,121]],
  inputs: {"appIds":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"nullable":true},"label":"_varchar"},"kind":"text[]","nullable":false}},
  columns: [["app_id","text"]],
  row: (v) => ({ "app_id": v[0] }),
  key: ["app_id"],
  outer: {},
  source: "backend/functions/_backend/utils/billing_queries/onboarding/list_channel_todo_evidence.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listChannelTodoEvidence.Params, listChannelTodoEvidence.Row, "many", "postgres", listChannelTodoEvidence.QueryError> & QueryColumns<listChannelTodoEvidence.Row> & {
  readonly source: string;
  readonly "~standard": listChannelTodoEvidence.StandardQuery;
};
export declare namespace listChannelTodoEvidence {
  type Params = { appIds: string[] };
  type Row = { app_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }] } }
}

export const listDefaultCreditStepsByType = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT step_min, step_max, price_per_unit\nFROM public.capgo_credits_steps\nWHERE type = :stepType AND org_id IS NULL\n",
  params: ["stepType"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT step_min, step_max, price_per_unit\nFROM public.capgo_credits_steps\nWHERE type = $1 AND org_id IS NULL",
  order: ["stepType"],
  marks: [[87,89]],
  inputs: {"stepType":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["step_min","int8"],["step_max","int8"],["price_per_unit","float"]],
  readers: { float: reylo.readNumber, int8: reylo.readInt8 },
  row: (v) => ({ "step_min": v[0], "step_max": v[1], "price_per_unit": v[2] }),
  outer: {},
  source: "backend/functions/_backend/utils/billing_queries/stripe/list_default_credit_steps_by_type.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listDefaultCreditStepsByType.Params, listDefaultCreditStepsByType.Row, "many", "postgres", listDefaultCreditStepsByType.QueryError> & QueryColumns<listDefaultCreditStepsByType.Row> & {
  readonly source: string;
  readonly "~standard": listDefaultCreditStepsByType.StandardQuery;
};
export declare namespace listDefaultCreditStepsByType {
  type Params = { stepType: string };
  type Row = {
    /** The minimum number of credits for this tier */
    step_min: bigint;
    /** The maximum number of credits for this tier */
    step_max: bigint;
    /** The price per token in this tier */
    price_per_unit: number;
  };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "step_min"; decode(value: string): bigint }, { readonly name: "step_max"; decode(value: string): bigint }, { readonly name: "price_per_unit"; decode(value: string): number }] } }
}

export const listDueAppOnboardingIds = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT state.app_id\nFROM public.app_onboarding state\nWHERE state.app_id = ANY(:appIds::varchar[])\n  AND (state.refreshed_at IS NULL OR state.refreshed_at < :queuedAt::timestamptz)\nORDER BY state.app_id\n",
  params: ["appIds","queuedAt"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT state.app_id\nFROM public.app_onboarding state\nWHERE state.app_id = ANY($1::varchar[])\n  AND (state.refreshed_at IS NULL OR state.refreshed_at < $2::timestamptz)\nORDER BY state.app_id",
  order: ["appIds","queuedAt"],
  marks: [[78,80],[151,153]],
  inputs: {"appIds":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"nullable":true},"label":"_varchar"},"kind":"text[]","nullable":false},"queuedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [["app_id","text"]],
  row: (v) => ({ "app_id": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  key: ["app_id"],
  ordered: true,
  outer: {"order":true},
  source: "backend/functions/_backend/utils/billing_queries/onboarding/list_due_app_onboarding_ids.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listDueAppOnboardingIds.Params, listDueAppOnboardingIds.Row, "many", "postgres", listDueAppOnboardingIds.QueryError> & QueryColumns<listDueAppOnboardingIds.Row> & {
  readonly source: string;
  readonly "~standard": listDueAppOnboardingIds.StandardQuery;
};
export declare namespace listDueAppOnboardingIds {
  type Params = { appIds: string[]; queuedAt: string };
  type Row = { app_id: string };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }]; readonly ordered: true } }
}

export const listLateTrialActivationReceipts = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT attempt_id\nFROM public.trial_activation_receipts\nWHERE customer_id = :customerId AND retry_at IS NOT NULL\nORDER BY retry_at, attempt_id\nLIMIT 4\n",
  params: ["customerId"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT attempt_id\nFROM public.trial_activation_receipts\nWHERE customer_id = $1 AND retry_at IS NOT NULL\nORDER BY retry_at, attempt_id\nLIMIT 4",
  order: ["customerId"],
  marks: [[76,78]],
  inputs: {"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["attempt_id","text"]],
  row: (v) => ({ "attempt_id": v[0] }),
  key: ["attempt_id"],
  ordered: true,
  outer: {"order":true,"limit":true},
  source: "backend/functions/_backend/utils/billing_queries/stripe/list_late_trial_activation_receipts.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listLateTrialActivationReceipts.Params, listLateTrialActivationReceipts.Row, "many", "postgres", listLateTrialActivationReceipts.QueryError> & QueryColumns<listLateTrialActivationReceipts.Row> & {
  readonly source: string;
  readonly "~standard": listLateTrialActivationReceipts.StandardQuery;
};
export declare namespace listLateTrialActivationReceipts {
  type Params = { customerId: string };
  type Row = { attempt_id: string };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "attempt_id"; decode(value: string): string }]; readonly ordered: true } }
}

export const listStaleAcceptingSaveOffers = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id::text, subscription_id, offer_type, duration_months\nFROM public.cancel_save_offers\nWHERE customer_id = :customerId AND outcome = 'accepting' AND discount_start IS NULL AND credit_grant_id IS NULL\n  AND responded_at < now() - make_interval(mins => :staleMinutes::int)\n",
  params: ["customerId","staleMinutes"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT id::text, subscription_id, offer_type, duration_months\nFROM public.cancel_save_offers\nWHERE customer_id = $1 AND outcome = 'accepting' AND discount_start IS NULL AND credit_grant_id IS NULL\n  AND responded_at < now() - make_interval(mins => $2::int)",
  order: ["customerId","staleMinutes"],
  marks: [[113,115],[248,250]],
  inputs: {"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"staleMinutes":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false}},
  columns: [["id","text"],["subscription_id","text"],["offer_type","text"],["duration_months","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "id": v[0], "subscription_id": v[1], "offer_type": v[2], "duration_months": v[3] }),
  outer: {},
  source: "backend/functions/_backend/utils/billing_queries/cancel/list_stale_accepting_save_offers.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listStaleAcceptingSaveOffers.Params, listStaleAcceptingSaveOffers.Row, "many", "postgres", listStaleAcceptingSaveOffers.QueryError> & QueryColumns<listStaleAcceptingSaveOffers.Row> & {
  readonly source: string;
  readonly "~standard": listStaleAcceptingSaveOffers.StandardQuery;
};
export declare namespace listStaleAcceptingSaveOffers {
  type Params = { customerId: string; staleMinutes: number };
  type Row = { id: string; subscription_id: string; offer_type: "discount" | "credits"; duration_months: number | null };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "subscription_id"; decode(value: string): string }, { readonly name: "offer_type"; decode(value: string): "discount" | "credits" }, { readonly name: "duration_months"; decode(value: string): number }] } }
}

export const listTodoEvidenceCandidates = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT app_id, created_at, onboarding, owner_org\nFROM public.apps\nWHERE app_id = ANY(:appIds::varchar[])\nORDER BY app_id\n",
  params: ["appIds"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT app_id, created_at, onboarding, owner_org\nFROM public.apps\nWHERE app_id = ANY($1::varchar[])\nORDER BY app_id",
  order: ["appIds"],
  marks: [[85,87]],
  inputs: {"appIds":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"nullable":true},"label":"_varchar"},"kind":"text[]","nullable":false}},
  columns: [["app_id","text"],["created_at","timestamptz"],["onboarding","json"],["owner_org","text"]],
  readers: { json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "app_id": v[0], "created_at": v[1], "onboarding": v[2], "owner_org": v[3] }),
  key: ["app_id"],
  ordered: true,
  outer: {"order":true},
  source: "backend/functions/_backend/utils/billing_queries/onboarding/list_todo_evidence_candidates.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listTodoEvidenceCandidates.Params, listTodoEvidenceCandidates.Row, "many", "postgres", listTodoEvidenceCandidates.QueryError> & QueryColumns<listTodoEvidenceCandidates.Row> & {
  readonly source: string;
  readonly "~standard": listTodoEvidenceCandidates.StandardQuery;
};
export declare namespace listTodoEvidenceCandidates {
  type Params = { appIds: string[] };
  type Row = {
    app_id: string;
    created_at: string | null;
    /**
     * Feature ledger plus setup source.
     * Shape: {"refreshed_at": iso, "features": {...}, "setup": {
     * "todo_list_version": positive integer (default 2),
     * "source": manual|cli|mcp|ai,
     * "outcome": in_progress|completed|skipped|switched_to_manual,
     * "steps": {step_id: {"status": done|skipped, "at": iso}}}} for v1-v3.
     * Version 1 starts with add_app; version 2 starts with login_cli_mcp.
     * Version 3 has seven flat goals. Version 4 has independent paths.
     * OTA v1 uses setup.ota_todo_list_version="1" and setup.steps.ota.
     * Builder v1 uses setup.builder_todo_list_version="1" and
     * setup.steps.builder.ios/android. Each path is present only when assigned.
     * Manual is the default when setup.source is missing.
     */
    onboarding: Json;
    owner_org: string;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "onboarding"; decode(value: string): Json }, { readonly name: "owner_org"; decode(value: string): string }]; readonly ordered: true } }
}

export const listTrialActivationReceiptsStatus = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT attempt_id, committed AND deleted_at IS NULL AS committed\nFROM public.trial_activation_receipts\nWHERE customer_id = :customerId AND attempt_id = ANY(:attemptIds::uuid[])\n",
  params: ["customerId","attemptIds"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT attempt_id, committed AND deleted_at IS NULL AS committed\nFROM public.trial_activation_receipts\nWHERE customer_id = $1 AND attempt_id = ANY($2::uuid[])",
  order: ["customerId","attemptIds"],
  marks: [[123,125],[147,149]],
  inputs: {"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"attemptIds":{"type":{"kind":"array","element":{"type":{"kind":"uuid","label":"uuid"},"nullable":true},"label":"_uuid"},"kind":"text[]","nullable":false}},
  columns: [["attempt_id","text"],["committed","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "attempt_id": v[0], "committed": v[1] }),
  key: ["attempt_id"],
  outer: {},
  source: "backend/functions/_backend/utils/billing_queries/stripe/list_trial_activation_receipts_status.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listTrialActivationReceiptsStatus.Params, listTrialActivationReceiptsStatus.Row, "many", "postgres", listTrialActivationReceiptsStatus.QueryError> & QueryColumns<listTrialActivationReceiptsStatus.Row> & {
  readonly source: string;
  readonly "~standard": listTrialActivationReceiptsStatus.StandardQuery;
};
export declare namespace listTrialActivationReceiptsStatus {
  type Params = { customerId: string; attemptIds: string[] };
  type Row = { attempt_id: string; committed: boolean };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "attempt_id"; decode(value: string): string }, { readonly name: "committed"; decode(value: string): boolean }] } }
}

export const listTrialRecoveryBillingAccounts = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :customerId::text AS customer_id\n)\nSELECT r.billing_account\nFROM public.trial_schedule_recovery r\nCROSS JOIN input\nWHERE r.customer_id = input.customer_id\nUNION\nSELECT t.billing_account\nFROM public.trial_activation_receipts t\nCROSS JOIN input\nWHERE t.customer_id = input.customer_id AND t.retry_at IS NOT NULL\n",
  params: ["customerId"],
  cardinality: "many",
  readOnly: true,
  text: "WITH input AS (\n  SELECT $1::text AS customer_id\n)\nSELECT r.billing_account\nFROM public.trial_schedule_recovery r\nCROSS JOIN input\nWHERE r.customer_id = input.customer_id\nUNION\nSELECT t.billing_account\nFROM public.trial_activation_receipts t\nCROSS JOIN input\nWHERE t.customer_id = input.customer_id AND t.retry_at IS NOT NULL",
  order: ["customerId"],
  marks: [[25,27]],
  inputs: {"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["billing_account","text"]],
  row: (v) => ({ "billing_account": v[0] }),
  key: ["billing_account"],
  outer: {},
  source: "backend/functions/_backend/utils/billing_queries/stripe/list_trial_recovery_billing_accounts.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listTrialRecoveryBillingAccounts.Params, listTrialRecoveryBillingAccounts.Row, "many", "postgres", listTrialRecoveryBillingAccounts.QueryError> & QueryColumns<listTrialRecoveryBillingAccounts.Row> & {
  readonly source: string;
  readonly "~standard": listTrialRecoveryBillingAccounts.StandardQuery;
};
export declare namespace listTrialRecoveryBillingAccounts {
  type Params = { customerId: string };
  type Row = { billing_account: string };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "billing_account"; decode(value: string): string }] } }
}

export const lockAppOnboardingForUpdate = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT onboarding, owner_org, need_onboarding\nFROM public.apps\nWHERE app_id = :appId\nFOR UPDATE\n",
  params: ["appId"],
  cardinality: "maybeOne",
  text: "SELECT onboarding, owner_org, need_onboarding\nFROM public.apps\nWHERE app_id = $1\nFOR UPDATE",
  order: ["appId"],
  marks: [[78,80]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["onboarding","json"],["owner_org","text"],["need_onboarding","bool"]],
  readers: { bool: reylo.readBool, json: reylo.readJson },
  row: (v) => ({ "onboarding": v[0], "owner_org": v[1], "need_onboarding": v[2] }),
  outer: {"lock":true},
  source: "backend/functions/_backend/utils/billing_queries/onboarding/lock_app_onboarding_for_update.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<lockAppOnboardingForUpdate.Params, lockAppOnboardingForUpdate.Row, "maybeOne", "postgres", lockAppOnboardingForUpdate.QueryError> & QueryColumns<lockAppOnboardingForUpdate.Row> & {
  readonly source: string;
  readonly "~standard": lockAppOnboardingForUpdate.StandardQuery;
};
export declare namespace lockAppOnboardingForUpdate {
  type Params = { appId: string };
  type Row = {
    /**
     * Feature ledger plus setup source.
     * Shape: {"refreshed_at": iso, "features": {...}, "setup": {
     * "todo_list_version": positive integer (default 2),
     * "source": manual|cli|mcp|ai,
     * "outcome": in_progress|completed|skipped|switched_to_manual,
     * "steps": {step_id: {"status": done|skipped, "at": iso}}}} for v1-v3.
     * Version 1 starts with add_app; version 2 starts with login_cli_mcp.
     * Version 3 has seven flat goals. Version 4 has independent paths.
     * OTA v1 uses setup.ota_todo_list_version="1" and setup.steps.ota.
     * Builder v1 uses setup.builder_todo_list_version="1" and
     * setup.steps.builder.ios/android. Each path is present only when assigned.
     * Manual is the default when setup.source is missing.
     */
    onboarding: Json;
    owner_org: string;
    /** True while the app is in the guided onboarding flow and may contain temporary onboarding/demo data. */
    need_onboarding: boolean;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "onboarding"; decode(value: string): Json }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "need_onboarding"; decode(value: string): boolean }] } }
}

export const lockAppsForOnboardingRefresh = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT app_id\nFROM public.apps\nWHERE app_id = ANY(:dueIds::varchar[])\nORDER BY app_id\nFOR UPDATE\n",
  params: ["dueIds"],
  cardinality: "many",
  text: "SELECT app_id\nFROM public.apps\nWHERE app_id = ANY($1::varchar[])\nORDER BY app_id\nFOR UPDATE",
  order: ["dueIds"],
  marks: [[50,52]],
  inputs: {"dueIds":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"nullable":true},"label":"_varchar"},"kind":"text[]","nullable":false}},
  columns: [["app_id","text"]],
  row: (v) => ({ "app_id": v[0] }),
  key: ["app_id"],
  ordered: true,
  outer: {"order":true,"lock":true},
  source: "backend/functions/_backend/utils/billing_queries/onboarding/lock_apps_for_onboarding_refresh.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<lockAppsForOnboardingRefresh.Params, lockAppsForOnboardingRefresh.Row, "many", "postgres", lockAppsForOnboardingRefresh.QueryError> & QueryColumns<lockAppsForOnboardingRefresh.Row> & {
  readonly source: string;
  readonly "~standard": lockAppsForOnboardingRefresh.StandardQuery;
};
export declare namespace lockAppsForOnboardingRefresh {
  type Params = { dueIds: string[] };
  type Row = { app_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }]; readonly ordered: true } }
}

export const lockAppsForTodoRefresh = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT app_id, onboarding, owner_org\nFROM public.apps\nWHERE app_id = ANY(:appIds::varchar[])\nORDER BY app_id\nFOR UPDATE\n",
  params: ["appIds"],
  cardinality: "many",
  text: "SELECT app_id, onboarding, owner_org\nFROM public.apps\nWHERE app_id = ANY($1::varchar[])\nORDER BY app_id\nFOR UPDATE",
  order: ["appIds"],
  marks: [[73,75]],
  inputs: {"appIds":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"nullable":true},"label":"_varchar"},"kind":"text[]","nullable":false}},
  columns: [["app_id","text"],["onboarding","json"],["owner_org","text"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "app_id": v[0], "onboarding": v[1], "owner_org": v[2] }),
  key: ["app_id"],
  ordered: true,
  outer: {"order":true,"lock":true},
  source: "backend/functions/_backend/utils/billing_queries/onboarding/lock_apps_for_todo_refresh.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<lockAppsForTodoRefresh.Params, lockAppsForTodoRefresh.Row, "many", "postgres", lockAppsForTodoRefresh.QueryError> & QueryColumns<lockAppsForTodoRefresh.Row> & {
  readonly source: string;
  readonly "~standard": lockAppsForTodoRefresh.StandardQuery;
};
export declare namespace lockAppsForTodoRefresh {
  type Params = { appIds: string[] };
  type Row = {
    app_id: string;
    /**
     * Feature ledger plus setup source.
     * Shape: {"refreshed_at": iso, "features": {...}, "setup": {
     * "todo_list_version": positive integer (default 2),
     * "source": manual|cli|mcp|ai,
     * "outcome": in_progress|completed|skipped|switched_to_manual,
     * "steps": {step_id: {"status": done|skipped, "at": iso}}}} for v1-v3.
     * Version 1 starts with add_app; version 2 starts with login_cli_mcp.
     * Version 3 has seven flat goals. Version 4 has independent paths.
     * OTA v1 uses setup.ota_todo_list_version="1" and setup.steps.ota.
     * Builder v1 uses setup.builder_todo_list_version="1" and
     * setup.steps.builder.ios/android. Each path is present only when assigned.
     * Manual is the default when setup.source is missing.
     */
    onboarding: Json;
    owner_org: string;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "onboarding"; decode(value: string): Json }, { readonly name: "owner_org"; decode(value: string): string }]; readonly ordered: true } }
}

export const lockOrgByCustomerKeyShare = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT 1 AS found FROM public.orgs WHERE customer_id = :customerId FOR KEY SHARE\n",
  params: ["customerId"],
  cardinality: "maybeOne",
  text: "SELECT 1 AS found FROM public.orgs WHERE customer_id = $1 FOR KEY SHARE",
  order: ["customerId"],
  marks: [[55,57]],
  inputs: {"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["found","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "found": v[0] }),
  outer: {"lock":true},
  source: "backend/functions/_backend/utils/billing_queries/stripe/lock_org_by_customer_key_share.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<lockOrgByCustomerKeyShare.Params, lockOrgByCustomerKeyShare.Row, "maybeOne", "postgres", lockOrgByCustomerKeyShare.QueryError> & QueryColumns<lockOrgByCustomerKeyShare.Row> & {
  readonly source: string;
  readonly "~standard": lockOrgByCustomerKeyShare.StandardQuery;
};
export declare namespace lockOrgByCustomerKeyShare {
  type Params = { customerId: string };
  type Row = { found: 1 };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "found"; decode(value: string): 1 }] } }
}

export const lockSaveOfferForCreditGrant = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT o.credit_grant_id::text, o.outcome, o.credits, g.credits_total AS granted\nFROM public.cancel_save_offers AS o\nLEFT JOIN public.usage_credit_grants AS g ON g.id = o.credit_grant_id\nWHERE o.id = :offerId::uuid\nFOR UPDATE OF o\n",
  params: ["offerId"],
  cardinality: "maybeOne",
  text: "SELECT o.credit_grant_id::text, o.outcome, o.credits, g.credits_total AS granted\nFROM public.cancel_save_offers AS o\nLEFT JOIN public.usage_credit_grants AS g ON g.id = o.credit_grant_id\nWHERE o.id = $1::uuid\nFOR UPDATE OF o",
  order: ["offerId"],
  marks: [[200,202]],
  inputs: {"offerId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["credit_grant_id","text"],["outcome","text"],["credits","decimal"],["granted","decimal"]],
  row: (v) => ({ "credit_grant_id": v[0], "outcome": v[1], "credits": v[2], "granted": v[3] }),
  outer: {"lock":true},
  source: "backend/functions/_backend/utils/billing_queries/cancel/lock_save_offer_for_credit_grant.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<lockSaveOfferForCreditGrant.Params, lockSaveOfferForCreditGrant.Row, "maybeOne", "postgres", lockSaveOfferForCreditGrant.QueryError> & QueryColumns<lockSaveOfferForCreditGrant.Row> & {
  readonly source: string;
  readonly "~standard": lockSaveOfferForCreditGrant.StandardQuery;
};
export declare namespace lockSaveOfferForCreditGrant {
  type Params = { offerId: string };
  type Row = { credit_grant_id: string | null; outcome: "offered" | "accepting" | "accepted" | "declined"; credits: string | null; granted: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "credit_grant_id"; decode(value: string): string }, { readonly name: "outcome"; decode(value: string): "offered" | "accepting" | "accepted" | "declined" }, { readonly name: "credits"; decode(value: string): string }, { readonly name: "granted"; decode(value: string): string }] } }
}

export const lockUserBentoEventsState = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT email, onboarding\nFROM public.users\nWHERE id = :userId::uuid\nFOR UPDATE\n",
  params: ["userId"],
  cardinality: "maybeOne",
  text: "SELECT email, onboarding\nFROM public.users\nWHERE id = $1::uuid\nFOR UPDATE",
  order: ["userId"],
  marks: [[54,56]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["email","text"],["onboarding","json"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "email": v[0], "onboarding": v[1] }),
  outer: {"lock":true},
  source: "backend/functions/_backend/utils/billing_queries/bento/lock_user_bento_events_state.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<lockUserBentoEventsState.Params, lockUserBentoEventsState.Row, "maybeOne", "postgres", lockUserBentoEventsState.QueryError> & QueryColumns<lockUserBentoEventsState.Row> & {
  readonly source: string;
  readonly "~standard": lockUserBentoEventsState.StandardQuery;
};
export declare namespace lockUserBentoEventsState {
  type Params = { userId: string };
  type Row = {
    email: string;
    /** Persisted create-app onboarding wizard progress for resume and admin drop-off. Keys: status, step, flow, final_step, development_environment, intent, details_step, setup_stage, app_name, app_id, existing_app, existing_app_setup, store_url, imported_store_app_id, org_name, estimated_users_index, onboarding_attempt_id, last_run_id, abtests, updated_at, completed_at. */
    onboarding: Json;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "email"; decode(value: string): string }, { readonly name: "onboarding"; decode(value: string): Json }] } }
}

export const markAiOnboardingAgentConnected = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :source::text AS source\n)\nUPDATE public.users\nSET onboarding = onboarding\n  || jsonb_build_object('ai_agent_connected_at', coalesce(onboarding -> 'ai_agent_connected_at', to_jsonb(now())))\n  || CASE WHEN input.source = 'mcp'\n    THEN jsonb_build_object('ai_mcp_connected_at', coalesce(onboarding -> 'ai_mcp_connected_at', to_jsonb(now())))\n    ELSE '{}'::jsonb\n  END\nFROM input\nWHERE id = :userId::uuid\n  AND onboarding ->> 'setup_mode' = 'ai'\n  AND (\n    onboarding -> 'ai_setup_org_id' IS NULL\n    OR EXISTS (\n      SELECT 1\n      FROM public.role_bindings AS bindings\n      WHERE bindings.principal_type = public.rbac_principal_apikey()\n        AND bindings.principal_id = :rbacId::nullable(uuid)\n        AND bindings.org_id::text = onboarding ->> 'ai_setup_org_id'\n    )\n  )\n  AND (\n    onboarding -> 'ai_agent_connected_at' IS NULL\n    OR (input.source = 'mcp' AND onboarding -> 'ai_mcp_connected_at' IS NULL)\n  )\nRETURNING\n  coalesce(onboarding -> 'ai_agent_connected_at' = to_jsonb(now()), false) AS agent_first,\n  coalesce(onboarding -> 'ai_mcp_connected_at' = to_jsonb(now()), false) AS mcp_first,\n  onboarding ->> 'intent' AS intent,\n  onboarding ->> 'ai_setup_org_id' AS org_id\n",
  params: ["source","userId","rbacId"],
  cardinality: "maybeOne",
  text: "WITH input AS (\n  SELECT $1::text AS source\n)\nUPDATE public.users\nSET onboarding = onboarding\n  || jsonb_build_object('ai_agent_connected_at', coalesce(onboarding -> 'ai_agent_connected_at', to_jsonb(now())))\n  || CASE WHEN input.source = 'mcp'\n    THEN jsonb_build_object('ai_mcp_connected_at', coalesce(onboarding -> 'ai_mcp_connected_at', to_jsonb(now())))\n    ELSE '{}'::jsonb\n  END\nFROM input\nWHERE id = $2::uuid\n  AND onboarding ->> 'setup_mode' = 'ai'\n  AND (\n    onboarding -> 'ai_setup_org_id' IS NULL\n    OR EXISTS (\n      SELECT 1\n      FROM public.role_bindings AS bindings\n      WHERE bindings.principal_type = public.rbac_principal_apikey()\n        AND bindings.principal_id = $3::uuid\n        AND bindings.org_id::text = onboarding ->> 'ai_setup_org_id'\n    )\n  )\n  AND (\n    onboarding -> 'ai_agent_connected_at' IS NULL\n    OR (input.source = 'mcp' AND onboarding -> 'ai_mcp_connected_at' IS NULL)\n  )\nRETURNING\n  coalesce(onboarding -> 'ai_agent_connected_at' = to_jsonb(now()), false) AS agent_first,\n  coalesce(onboarding -> 'ai_mcp_connected_at' = to_jsonb(now()), false) AS mcp_first,\n  onboarding ->> 'intent' AS intent,\n  onboarding ->> 'ai_setup_org_id' AS org_id",
  order: ["source","userId","rbacId"],
  marks: [[25,27],[409,411],[691,693]],
  inputs: {"source":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"rbacId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true}},
  columns: [["agent_first","bool"],["mcp_first","bool"],["intent","text"],["org_id","text"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "agent_first": v[0], "mcp_first": v[1], "intent": v[2], "org_id": v[3] }),
  source: "backend/functions/_backend/utils/billing_queries/onboarding/mark_ai_onboarding_agent_connected.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<markAiOnboardingAgentConnected.Params, markAiOnboardingAgentConnected.Row, "maybeOne", "postgres", markAiOnboardingAgentConnected.QueryError> & QueryColumns<markAiOnboardingAgentConnected.Row> & {
  readonly source: string;
  readonly "~standard": markAiOnboardingAgentConnected.StandardQuery;
};
export declare namespace markAiOnboardingAgentConnected {
  type Params = { source: string; userId: string; rbacId?: string | null };
  type Row = { agent_first: boolean; mcp_first: boolean; intent: string | null; org_id: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "agent_first"; decode(value: string): boolean }, { readonly name: "mcp_first"; decode(value: string): boolean }, { readonly name: "intent"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }] } }
}

export const markCreditsSaveOfferAccepted = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.cancel_save_offers\nSET outcome = 'accepted', responded_at = COALESCE(responded_at, now())\nWHERE id = :offerId::uuid AND customer_id = :customerId AND credit_grant_id IS NOT NULL\n",
  params: ["offerId","customerId"],
  cardinality: "none",
  text: "UPDATE public.cancel_save_offers\nSET outcome = 'accepted', responded_at = COALESCE(responded_at, now())\nWHERE id = $1::uuid AND customer_id = $2 AND credit_grant_id IS NOT NULL",
  order: ["offerId","customerId"],
  marks: [[115,117],[142,144]],
  inputs: {"offerId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/utils/billing_queries/cancel/mark_credits_save_offer_accepted.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<markCreditsSaveOfferAccepted.Params, markCreditsSaveOfferAccepted.Row, "none", "postgres", markCreditsSaveOfferAccepted.QueryError> & QueryColumns<markCreditsSaveOfferAccepted.Row> & {
  readonly source: string;
  readonly "~standard": markCreditsSaveOfferAccepted.StandardQuery;
};
export declare namespace markCreditsSaveOfferAccepted {
  type Params = { offerId: string; customerId: string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "billing_account" | "created_at" | "currency" | "customer_id" | "founder_call_shown" | "id" | "monthly_amount" | "offer_type" | "org_id" | "outcome" | "reason" | "subscription_id"; table: "cancel_attempts" | "cancel_save_offers" };
    "23503": { constraint: "cancel_attempts_offer_id_fkey" | "cancel_attempts_org_id_fkey" | "cancel_save_offers_credit_grant_id_fkey" | "cancel_save_offers_org_id_fkey"; table: "cancel_attempts" | "cancel_save_offers" | "orgs" | "usage_credit_grants" };
    "23505": { constraint: "cancel_attempts_pkey" | "cancel_save_offers_one_accept_per_customer_idx" | "cancel_save_offers_pkey"; table: "cancel_attempts" | "cancel_save_offers" };
    "23514": { constraint: "cancel_attempts_check" | "cancel_save_offers_accepted_check" | "cancel_save_offers_check" | "cancel_save_offers_credits_check" | "cancel_save_offers_duration_months_check" | "cancel_save_offers_offer_type_check" | "cancel_save_offers_outcome_check" | "cancel_save_offers_percent_off_check" | "cancel_save_offers_type_fields_check"; table: "cancel_attempts" | "cancel_save_offers" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const markHostedMcpConnected = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT\n    :userId::uuid AS user_id,\n    :keyRbacId::nullable(uuid) AS key_rbac_id\n),\ntarget AS (\n  SELECT\n    id,\n    onboarding ->> 'intent' AS intent,\n    (\n      onboarding ->> 'setup_mode' = 'ai'\n      AND (\n        nullif(onboarding ->> 'ai_setup_org_id', '') IS NULL\n        OR (\n          input.key_rbac_id IS NOT NULL\n          AND EXISTS (\n            SELECT 1\n            FROM public.role_bindings AS bindings\n            WHERE bindings.principal_type = public.rbac_principal_apikey()\n              AND bindings.principal_id = input.key_rbac_id\n              AND bindings.org_id::text = onboarding ->> 'ai_setup_org_id'\n          )\n        )\n      )\n      AND (\n        onboarding -> 'ai_agent_connected_at' IS NULL\n        OR onboarding -> 'ai_mcp_connected_at' IS NULL\n      )\n    ) AS match_ai,\n    (\n      onboarding ->> 'mobile_path' = 'vibe_coded'\n      AND nullif(onboarding ->> 'mobile_path_completed_at', '') IS NULL\n      AND (\n        nullif(onboarding ->> 'mobile_path_org_id', '') IS NULL\n        OR (\n          input.key_rbac_id IS NOT NULL\n          AND EXISTS (\n            SELECT 1\n            FROM public.role_bindings AS bindings\n            WHERE bindings.principal_type = public.rbac_principal_apikey()\n              AND bindings.principal_id = input.key_rbac_id\n              AND bindings.org_id::text = onboarding ->> 'mobile_path_org_id'\n          )\n        )\n      )\n      AND (\n        nullif(onboarding ->> 'mobile_mcp_connected_at', '') IS NULL\n        OR nullif(onboarding ->> 'mobile_mcp_connected_org_id', '') IS DISTINCT FROM nullif(onboarding ->> 'mobile_path_org_id', '')\n      )\n    ) AS match_mobile,\n    nullif(onboarding ->> 'ai_setup_org_id', '') AS ai_org_id,\n    nullif(onboarding ->> 'mobile_path_org_id', '') AS mobile_org_id\n  FROM public.users\n  CROSS JOIN input\n  WHERE id = input.user_id\n    AND (\n      (\n        onboarding ->> 'setup_mode' = 'ai'\n        AND (\n          onboarding -> 'ai_agent_connected_at' IS NULL\n          OR onboarding -> 'ai_mcp_connected_at' IS NULL\n        )\n      )\n      OR (\n        onboarding ->> 'mobile_path' = 'vibe_coded'\n        AND nullif(onboarding ->> 'mobile_path_completed_at', '') IS NULL\n        AND (\n          nullif(onboarding ->> 'mobile_mcp_connected_at', '') IS NULL\n          OR nullif(onboarding ->> 'mobile_mcp_connected_org_id', '') IS DISTINCT FROM nullif(onboarding ->> 'mobile_path_org_id', '')\n        )\n      )\n    )\n  FOR NO KEY UPDATE OF users\n)\nUPDATE public.users AS u\nSET onboarding = u.onboarding\n  || CASE WHEN target.match_ai\n    THEN jsonb_build_object(\n      'ai_agent_connected_at', coalesce(u.onboarding -> 'ai_agent_connected_at', to_jsonb(now())),\n      'ai_mcp_connected_at', coalesce(u.onboarding -> 'ai_mcp_connected_at', to_jsonb(now()))\n    )\n    ELSE '{}'::jsonb\n  END\n  || CASE WHEN target.match_mobile\n    THEN jsonb_build_object(\n      'mobile_mcp_connected_at', to_jsonb(now()),\n      'mobile_mcp_connected_org_id', to_jsonb(target.mobile_org_id)\n    )\n    ELSE '{}'::jsonb\n  END\nFROM target\nWHERE u.id = target.id\n  AND (target.match_ai OR target.match_mobile)\nRETURNING\n  (target.match_ai AND coalesce(u.onboarding -> 'ai_agent_connected_at' = to_jsonb(now()), false)) AS ai_agent_first,\n  (target.match_ai AND coalesce(u.onboarding -> 'ai_mcp_connected_at' = to_jsonb(now()), false)) AS ai_mcp_first,\n  target.match_mobile AS mobile_mcp_first,\n  target.intent AS intent,\n  target.ai_org_id AS ai_org_id,\n  target.mobile_org_id AS mobile_org_id\n",
  params: ["userId","keyRbacId"],
  cardinality: "maybeOne",
  text: "WITH input AS (\n  SELECT\n    $1::uuid AS user_id,\n    $2::uuid AS key_rbac_id\n),\ntarget AS (\n  SELECT\n    id,\n    onboarding ->> 'intent' AS intent,\n    (\n      onboarding ->> 'setup_mode' = 'ai'\n      AND (\n        nullif(onboarding ->> 'ai_setup_org_id', '') IS NULL\n        OR (\n          input.key_rbac_id IS NOT NULL\n          AND EXISTS (\n            SELECT 1\n            FROM public.role_bindings AS bindings\n            WHERE bindings.principal_type = public.rbac_principal_apikey()\n              AND bindings.principal_id = input.key_rbac_id\n              AND bindings.org_id::text = onboarding ->> 'ai_setup_org_id'\n          )\n        )\n      )\n      AND (\n        onboarding -> 'ai_agent_connected_at' IS NULL\n        OR onboarding -> 'ai_mcp_connected_at' IS NULL\n      )\n    ) AS match_ai,\n    (\n      onboarding ->> 'mobile_path' = 'vibe_coded'\n      AND nullif(onboarding ->> 'mobile_path_completed_at', '') IS NULL\n      AND (\n        nullif(onboarding ->> 'mobile_path_org_id', '') IS NULL\n        OR (\n          input.key_rbac_id IS NOT NULL\n          AND EXISTS (\n            SELECT 1\n            FROM public.role_bindings AS bindings\n            WHERE bindings.principal_type = public.rbac_principal_apikey()\n              AND bindings.principal_id = input.key_rbac_id\n              AND bindings.org_id::text = onboarding ->> 'mobile_path_org_id'\n          )\n        )\n      )\n      AND (\n        nullif(onboarding ->> 'mobile_mcp_connected_at', '') IS NULL\n        OR nullif(onboarding ->> 'mobile_mcp_connected_org_id', '') IS DISTINCT FROM nullif(onboarding ->> 'mobile_path_org_id', '')\n      )\n    ) AS match_mobile,\n    nullif(onboarding ->> 'ai_setup_org_id', '') AS ai_org_id,\n    nullif(onboarding ->> 'mobile_path_org_id', '') AS mobile_org_id\n  FROM public.users\n  CROSS JOIN input\n  WHERE id = input.user_id\n    AND (\n      (\n        onboarding ->> 'setup_mode' = 'ai'\n        AND (\n          onboarding -> 'ai_agent_connected_at' IS NULL\n          OR onboarding -> 'ai_mcp_connected_at' IS NULL\n        )\n      )\n      OR (\n        onboarding ->> 'mobile_path' = 'vibe_coded'\n        AND nullif(onboarding ->> 'mobile_path_completed_at', '') IS NULL\n        AND (\n          nullif(onboarding ->> 'mobile_mcp_connected_at', '') IS NULL\n          OR nullif(onboarding ->> 'mobile_mcp_connected_org_id', '') IS DISTINCT FROM nullif(onboarding ->> 'mobile_path_org_id', '')\n        )\n      )\n    )\n  FOR NO KEY UPDATE OF users\n)\nUPDATE public.users AS u\nSET onboarding = u.onboarding\n  || CASE WHEN target.match_ai\n    THEN jsonb_build_object(\n      'ai_agent_connected_at', coalesce(u.onboarding -> 'ai_agent_connected_at', to_jsonb(now())),\n      'ai_mcp_connected_at', coalesce(u.onboarding -> 'ai_mcp_connected_at', to_jsonb(now()))\n    )\n    ELSE '{}'::jsonb\n  END\n  || CASE WHEN target.match_mobile\n    THEN jsonb_build_object(\n      'mobile_mcp_connected_at', to_jsonb(now()),\n      'mobile_mcp_connected_org_id', to_jsonb(target.mobile_org_id)\n    )\n    ELSE '{}'::jsonb\n  END\nFROM target\nWHERE u.id = target.id\n  AND (target.match_ai OR target.match_mobile)\nRETURNING\n  (target.match_ai AND coalesce(u.onboarding -> 'ai_agent_connected_at' = to_jsonb(now()), false)) AS ai_agent_first,\n  (target.match_ai AND coalesce(u.onboarding -> 'ai_mcp_connected_at' = to_jsonb(now()), false)) AS ai_mcp_first,\n  target.match_mobile AS mobile_mcp_first,\n  target.intent AS intent,\n  target.ai_org_id AS ai_org_id,\n  target.mobile_org_id AS mobile_org_id",
  order: ["userId","keyRbacId"],
  marks: [[29,31],[54,56]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"keyRbacId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true}},
  columns: [["ai_agent_first","bool"],["ai_mcp_first","bool"],["mobile_mcp_first","bool"],["intent","text"],["ai_org_id","text"],["mobile_org_id","text"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "ai_agent_first": v[0], "ai_mcp_first": v[1], "mobile_mcp_first": v[2], "intent": v[3], "ai_org_id": v[4], "mobile_org_id": v[5] }),
  source: "backend/functions/_backend/utils/billing_queries/onboarding/mark_hosted_mcp_connected.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<markHostedMcpConnected.Params, markHostedMcpConnected.Row, "maybeOne", "postgres", markHostedMcpConnected.QueryError> & QueryColumns<markHostedMcpConnected.Row> & {
  readonly source: string;
  readonly "~standard": markHostedMcpConnected.StandardQuery;
};
export declare namespace markHostedMcpConnected {
  type Params = { userId: string; keyRbacId?: string | null };
  type Row = { ai_agent_first: boolean | null; ai_mcp_first: boolean | null; mobile_mcp_first: boolean | null; intent: string | null; ai_org_id: string | null; mobile_org_id: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "ai_agent_first"; decode(value: string): boolean }, { readonly name: "ai_mcp_first"; decode(value: string): boolean }, { readonly name: "mobile_mcp_first"; decode(value: string): boolean }, { readonly name: "intent"; decode(value: string): string }, { readonly name: "ai_org_id"; decode(value: string): string }, { readonly name: "mobile_org_id"; decode(value: string): string }] } }
}

export const markSaveOfferDiscountAccepted = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.cancel_save_offers\nSET outcome = 'accepted', discount_start = :discountStart::timestamptz, discount_end = :discountEnd::timestamptz\nWHERE id = :offerId::uuid AND outcome = 'accepting' AND discount_start IS NULL\n",
  params: ["discountStart","discountEnd","offerId"],
  cardinality: "none",
  text: "UPDATE public.cancel_save_offers\nSET outcome = 'accepted', discount_start = $1::timestamptz, discount_end = $2::timestamptz\nWHERE id = $3::uuid AND outcome = 'accepting' AND discount_start IS NULL",
  order: ["discountStart","discountEnd","offerId"],
  marks: [[76,78],[108,110],[135,137]],
  inputs: {"discountStart":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"discountEnd":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"offerId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  valueChecks: { time: reylo.timeCheck },
  source: "backend/functions/_backend/utils/billing_queries/cancel/mark_save_offer_discount_accepted.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<markSaveOfferDiscountAccepted.Params, markSaveOfferDiscountAccepted.Row, "none", "postgres", markSaveOfferDiscountAccepted.QueryError> & QueryColumns<markSaveOfferDiscountAccepted.Row> & {
  readonly source: string;
  readonly "~standard": markSaveOfferDiscountAccepted.StandardQuery;
};
export declare namespace markSaveOfferDiscountAccepted {
  type Params = { discountStart: string; discountEnd: string; offerId: string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "billing_account" | "created_at" | "currency" | "customer_id" | "founder_call_shown" | "id" | "monthly_amount" | "offer_type" | "org_id" | "outcome" | "reason" | "subscription_id"; table: "cancel_attempts" | "cancel_save_offers" };
    "23503": { constraint: "cancel_attempts_offer_id_fkey" | "cancel_attempts_org_id_fkey" | "cancel_save_offers_credit_grant_id_fkey" | "cancel_save_offers_org_id_fkey"; table: "cancel_attempts" | "cancel_save_offers" | "orgs" | "usage_credit_grants" };
    "23505": { constraint: "cancel_attempts_pkey" | "cancel_save_offers_one_accept_per_customer_idx" | "cancel_save_offers_pkey"; table: "cancel_attempts" | "cancel_save_offers" };
    "23514": { constraint: "cancel_attempts_check" | "cancel_save_offers_accepted_check" | "cancel_save_offers_check" | "cancel_save_offers_credits_check" | "cancel_save_offers_duration_months_check" | "cancel_save_offers_offer_type_check" | "cancel_save_offers_outcome_check" | "cancel_save_offers_percent_off_check" | "cancel_save_offers_type_fields_check"; table: "cancel_attempts" | "cancel_save_offers" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const patchUserBentoEvents = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.users\nSET onboarding = jsonb_set(\n  onboarding,\n  '{bento_events}',\n  CASE\n    WHEN jsonb_typeof(onboarding -> 'bento_events') = 'object'\n      THEN onboarding -> 'bento_events'\n    ELSE '{}'::jsonb\n  END || :eventsPatch::jsonb,\n  true\n)\nWHERE id = :userId::uuid\n",
  params: ["eventsPatch","userId"],
  cardinality: "none",
  text: "UPDATE public.users\nSET onboarding = jsonb_set(\n  onboarding,\n  '{bento_events}',\n  CASE\n    WHEN jsonb_typeof(onboarding -> 'bento_events') = 'object'\n      THEN onboarding -> 'bento_events'\n    ELSE '{}'::jsonb\n  END || $1::jsonb,\n  true\n)\nWHERE id = $2::uuid",
  order: ["eventsPatch","userId"],
  marks: [[222,224],[253,255]],
  inputs: {"eventsPatch":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false},"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  jsonWriter: reylo.jsonWriter,
  source: "backend/functions/_backend/utils/billing_queries/bento/patch_user_bento_events.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<patchUserBentoEvents.Params, patchUserBentoEvents.Row, "none", "postgres", patchUserBentoEvents.QueryError> & QueryColumns<patchUserBentoEvents.Row> & {
  readonly source: string;
  readonly "~standard": patchUserBentoEvents.StandardQuery;
};
export declare namespace patchUserBentoEvents {
  type Params = { eventsPatch: JsonInput; userId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const queueCronStatOrgForOrg = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.queue_cron_stat_org_for_org(o.id, o.customer_id)\nFROM public.orgs AS o\nWHERE o.id = :orgId::uuid AND o.customer_id IS NOT NULL\n",
  params: ["orgId"],
  cardinality: "maybeOne",
  value: true,
  text: "SELECT public.queue_cron_stat_org_for_org(o.id, o.customer_id)\nFROM public.orgs AS o\nWHERE o.id = $1::uuid AND o.customer_id IS NOT NULL",
  order: ["orgId"],
  marks: [[98,100]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["queue_cron_stat_org_for_org","text"]],
  row: (v) => ({ "queue_cron_stat_org_for_org": v[0] }),
  outer: {},
  source: "backend/functions/_backend/utils/billing_queries/plans/queue_cron_stat_org_for_org.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<queueCronStatOrgForOrg.Params, queueCronStatOrgForOrg.Row, "maybeOne", "postgres", queueCronStatOrgForOrg.QueryError> & QueryColumns<queueCronStatOrgForOrg.Row> & {
  readonly source: string;
  readonly "~standard": queueCronStatOrgForOrg.StandardQuery;
};
export declare namespace queueCronStatOrgForOrg {
  type Params = { orgId: string };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "queue_cron_stat_org_for_org"; decode(value: string): string }] } }
}

export const readAppOnboardingSignals = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT batch.app_id,\n  d.last_device_at, d.has_app_store, d.has_testflight,\n  d.has_play_unknown, d.has_native, d.has_install_source,\n  v.first_bundle_at, v.last_bundle_at,\n  dv.first_install_at, dv.last_install_at,\n  br.first_build_at, br.first_success_at, br.last_build_at\nFROM pg_catalog.unnest(:dueIds::varchar[]) AS batch(app_id)\nLEFT JOIN LATERAL (\n  SELECT\n    EXISTS (\n      SELECT 1 FROM public.devices\n      WHERE app_id = batch.app_id AND install_source = 'app_store'\n    ) AS has_app_store,\n    EXISTS (\n      SELECT 1 FROM public.devices\n      WHERE app_id = batch.app_id AND install_source = 'testflight'\n    ) AS has_testflight,\n    EXISTS (\n      SELECT 1 FROM public.devices\n      WHERE app_id = batch.app_id\n        AND install_source IN ('google_play', 'amazon_appstore', 'samsung_galaxy_store', 'huawei_appgallery')\n    ) AS has_play_unknown,\n    EXISTS (\n      SELECT 1 FROM public.devices\n      WHERE app_id = batch.app_id AND is_prod IS TRUE AND is_emulator IS NOT TRUE\n    ) AS has_native,\n    EXISTS (\n      SELECT 1 FROM public.devices\n      WHERE app_id = batch.app_id AND install_source IS NOT NULL\n    ) AS has_install_source,\n    (\n      SELECT updated_at FROM public.devices\n      WHERE app_id = batch.app_id\n        AND (install_source IS NOT NULL OR (is_prod IS TRUE AND is_emulator IS NOT TRUE))\n      ORDER BY updated_at DESC\n      LIMIT 1\n    ) AS last_device_at\n) d ON true\nLEFT JOIN LATERAL (\n  SELECT\n    LEAST(\n      (\n        SELECT created_at FROM public.app_versions\n        WHERE app_id = batch.app_id AND deleted = false\n          AND created_at IS NOT NULL\n          AND name IS DISTINCT FROM 'builtin' AND name IS DISTINCT FROM 'unknown'\n        ORDER BY created_at ASC\n        LIMIT 1\n      ),\n      (\n        SELECT created_at FROM public.app_versions\n        WHERE app_id = batch.app_id AND deleted IS NULL\n          AND created_at IS NOT NULL\n          AND name IS DISTINCT FROM 'builtin' AND name IS DISTINCT FROM 'unknown'\n        ORDER BY created_at ASC\n        LIMIT 1\n      )\n    ) AS first_bundle_at,\n    GREATEST(\n      (\n        SELECT created_at FROM public.app_versions\n        WHERE app_id = batch.app_id AND deleted = false\n          AND created_at IS NOT NULL\n          AND name IS DISTINCT FROM 'builtin' AND name IS DISTINCT FROM 'unknown'\n        ORDER BY created_at DESC\n        LIMIT 1\n      ),\n      (\n        SELECT created_at FROM public.app_versions\n        WHERE app_id = batch.app_id AND deleted IS NULL\n          AND created_at IS NOT NULL\n          AND name IS DISTINCT FROM 'builtin' AND name IS DISTINCT FROM 'unknown'\n        ORDER BY created_at DESC\n        LIMIT 1\n      )\n    ) AS last_bundle_at\n) v ON true\nLEFT JOIN LATERAL (\n  SELECT\n    (\n      SELECT date::timestamptz FROM public.daily_version\n      WHERE app_id = batch.app_id AND install > 0\n      ORDER BY daily_version.date ASC\n      LIMIT 1\n    ) AS first_install_at,\n    (\n      SELECT date::timestamptz FROM public.daily_version\n      WHERE app_id = batch.app_id AND install > 0\n      ORDER BY daily_version.date DESC\n      LIMIT 1\n    ) AS last_install_at\n) dv ON true\nLEFT JOIN LATERAL (\n  SELECT min(created_at) AS first_build_at,\n    min(completed_at) FILTER (WHERE status IN ('succeeded', 'released')) AS first_success_at,\n    max(COALESCE(completed_at, created_at)) AS last_build_at\n  FROM public.build_requests WHERE app_id = batch.app_id\n) br ON true\nORDER BY batch.app_id\n",
  params: ["dueIds"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT batch.app_id,\n  d.last_device_at, d.has_app_store, d.has_testflight,\n  d.has_play_unknown, d.has_native, d.has_install_source,\n  v.first_bundle_at, v.last_bundle_at,\n  dv.first_install_at, dv.last_install_at,\n  br.first_build_at, br.first_success_at, br.last_build_at\nFROM pg_catalog.unnest($1::varchar[]) AS batch(app_id)\nLEFT JOIN LATERAL (\n  SELECT\n    EXISTS (\n      SELECT 1 FROM public.devices\n      WHERE app_id = batch.app_id AND install_source = 'app_store'\n    ) AS has_app_store,\n    EXISTS (\n      SELECT 1 FROM public.devices\n      WHERE app_id = batch.app_id AND install_source = 'testflight'\n    ) AS has_testflight,\n    EXISTS (\n      SELECT 1 FROM public.devices\n      WHERE app_id = batch.app_id\n        AND install_source IN ('google_play', 'amazon_appstore', 'samsung_galaxy_store', 'huawei_appgallery')\n    ) AS has_play_unknown,\n    EXISTS (\n      SELECT 1 FROM public.devices\n      WHERE app_id = batch.app_id AND is_prod IS TRUE AND is_emulator IS NOT TRUE\n    ) AS has_native,\n    EXISTS (\n      SELECT 1 FROM public.devices\n      WHERE app_id = batch.app_id AND install_source IS NOT NULL\n    ) AS has_install_source,\n    (\n      SELECT updated_at FROM public.devices\n      WHERE app_id = batch.app_id\n        AND (install_source IS NOT NULL OR (is_prod IS TRUE AND is_emulator IS NOT TRUE))\n      ORDER BY updated_at DESC\n      LIMIT 1\n    ) AS last_device_at\n) d ON true\nLEFT JOIN LATERAL (\n  SELECT\n    LEAST(\n      (\n        SELECT created_at FROM public.app_versions\n        WHERE app_id = batch.app_id AND deleted = false\n          AND created_at IS NOT NULL\n          AND name IS DISTINCT FROM 'builtin' AND name IS DISTINCT FROM 'unknown'\n        ORDER BY created_at ASC\n        LIMIT 1\n      ),\n      (\n        SELECT created_at FROM public.app_versions\n        WHERE app_id = batch.app_id AND deleted IS NULL\n          AND created_at IS NOT NULL\n          AND name IS DISTINCT FROM 'builtin' AND name IS DISTINCT FROM 'unknown'\n        ORDER BY created_at ASC\n        LIMIT 1\n      )\n    ) AS first_bundle_at,\n    GREATEST(\n      (\n        SELECT created_at FROM public.app_versions\n        WHERE app_id = batch.app_id AND deleted = false\n          AND created_at IS NOT NULL\n          AND name IS DISTINCT FROM 'builtin' AND name IS DISTINCT FROM 'unknown'\n        ORDER BY created_at DESC\n        LIMIT 1\n      ),\n      (\n        SELECT created_at FROM public.app_versions\n        WHERE app_id = batch.app_id AND deleted IS NULL\n          AND created_at IS NOT NULL\n          AND name IS DISTINCT FROM 'builtin' AND name IS DISTINCT FROM 'unknown'\n        ORDER BY created_at DESC\n        LIMIT 1\n      )\n    ) AS last_bundle_at\n) v ON true\nLEFT JOIN LATERAL (\n  SELECT\n    (\n      SELECT date::timestamptz FROM public.daily_version\n      WHERE app_id = batch.app_id AND install > 0\n      ORDER BY daily_version.date ASC\n      LIMIT 1\n    ) AS first_install_at,\n    (\n      SELECT date::timestamptz FROM public.daily_version\n      WHERE app_id = batch.app_id AND install > 0\n      ORDER BY daily_version.date DESC\n      LIMIT 1\n    ) AS last_install_at\n) dv ON true\nLEFT JOIN LATERAL (\n  SELECT min(created_at) AS first_build_at,\n    min(completed_at) FILTER (WHERE status IN ('succeeded', 'released')) AS first_success_at,\n    max(COALESCE(completed_at, created_at)) AS last_build_at\n  FROM public.build_requests WHERE app_id = batch.app_id\n) br ON true\nORDER BY batch.app_id",
  order: ["dueIds"],
  marks: [[298,300]],
  inputs: {"dueIds":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"nullable":true},"label":"_varchar"},"kind":"text[]","nullable":false}},
  columns: [["app_id","text"],["last_device_at","timestamptz"],["has_app_store","bool"],["has_testflight","bool"],["has_play_unknown","bool"],["has_native","bool"],["has_install_source","bool"],["first_bundle_at","timestamptz"],["last_bundle_at","timestamptz"],["first_install_at","timestamptz"],["last_install_at","timestamptz"],["first_build_at","timestamptz"],["first_success_at","timestamptz"],["last_build_at","timestamptz"]],
  readers: { bool: reylo.readBool, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "app_id": v[0], "last_device_at": v[1], "has_app_store": v[2], "has_testflight": v[3], "has_play_unknown": v[4], "has_native": v[5], "has_install_source": v[6], "first_bundle_at": v[7], "last_bundle_at": v[8], "first_install_at": v[9], "last_install_at": v[10], "first_build_at": v[11], "first_success_at": v[12], "last_build_at": v[13] }),
  outer: {"order":true},
  source: "backend/functions/_backend/utils/billing_queries/onboarding/read_app_onboarding_signals.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<readAppOnboardingSignals.Params, readAppOnboardingSignals.Row, "many", "postgres", readAppOnboardingSignals.QueryError> & QueryColumns<readAppOnboardingSignals.Row> & {
  readonly source: string;
  readonly "~standard": readAppOnboardingSignals.StandardQuery;
};
export declare namespace readAppOnboardingSignals {
  type Params = { dueIds: string[] };
  type Row = { app_id: string | null; last_device_at: string | null; has_app_store: boolean; has_testflight: boolean; has_play_unknown: boolean; has_native: boolean; has_install_source: boolean; first_bundle_at: string | null; last_bundle_at: string | null; first_install_at: string | null; last_install_at: string | null; first_build_at: string | null; first_success_at: string | null; last_build_at: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "last_device_at"; decode(value: string): string }, { readonly name: "has_app_store"; decode(value: string): boolean }, { readonly name: "has_testflight"; decode(value: string): boolean }, { readonly name: "has_play_unknown"; decode(value: string): boolean }, { readonly name: "has_native"; decode(value: string): boolean }, { readonly name: "has_install_source"; decode(value: string): boolean }, { readonly name: "first_bundle_at"; decode(value: string): string }, { readonly name: "last_bundle_at"; decode(value: string): string }, { readonly name: "first_install_at"; decode(value: string): string }, { readonly name: "last_install_at"; decode(value: string): string }, { readonly name: "first_build_at"; decode(value: string): string }, { readonly name: "first_success_at"; decode(value: string): string }, { readonly name: "last_build_at"; decode(value: string): string }] } }
}

export const readCardTrialEligibility = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :customerId::nullable(text) AS customer_id\n)\nSELECT o.created_at, s.trial_at, s.paid_at, s.canceled_at, s.subscription_id, s.status, o.created_by, s.created_at AS provisioned_at\nFROM public.orgs o\nJOIN public.stripe_info s ON s.customer_id = o.customer_id\nCROSS JOIN input\nWHERE o.id = :orgId::uuid AND (input.customer_id IS NULL OR s.customer_id = input.customer_id)\nLIMIT 2\n",
  params: ["customerId","orgId"],
  cardinality: "maybeOne",
  text: "WITH input AS (\n  SELECT $1::text AS customer_id\n)\nSELECT o.created_at, s.trial_at, s.paid_at, s.canceled_at, s.subscription_id, s.status, o.created_by, s.created_at AS provisioned_at\nFROM public.orgs o\nJOIN public.stripe_info s ON s.customer_id = o.customer_id\nCROSS JOIN input\nWHERE o.id = $2::uuid AND (input.customer_id IS NULL OR s.customer_id = input.customer_id)\nLIMIT 2",
  order: ["customerId","orgId"],
  marks: [[25,27],[292,294]],
  inputs: {"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["created_at","timestamptz"],["trial_at","timestamptz"],["paid_at","timestamptz"],["canceled_at","timestamptz"],["subscription_id","text"],["status","text"],["created_by","text"],["provisioned_at","timestamptz"]],
  readers: { timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "created_at": v[0], "trial_at": v[1], "paid_at": v[2], "canceled_at": v[3], "subscription_id": v[4], "status": v[5], "created_by": v[6], "provisioned_at": v[7] }),
  outer: {"limit":true},
  source: "backend/functions/_backend/utils/billing_queries/stripe/read_card_trial_eligibility.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<readCardTrialEligibility.Params, readCardTrialEligibility.Row, "maybeOne", "postgres", readCardTrialEligibility.QueryError> & QueryColumns<readCardTrialEligibility.Row> & {
  readonly source: string;
  readonly "~standard": readCardTrialEligibility.StandardQuery;
};
export declare namespace readCardTrialEligibility {
  type Params = { customerId?: string | null; orgId: string };
  type Row = {
    created_at: string | null;
    trial_at: string;
    /** Timestamp when the org first became a paying customer */
    paid_at: string | null;
    canceled_at: string | null;
    subscription_id: string | null;
    status: "created" | "succeeded" | "updated" | "failed" | "deleted" | "canceled" | null;
    created_by: string;
    provisioned_at: string;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "created_at"; decode(value: string): string }, { readonly name: "trial_at"; decode(value: string): string }, { readonly name: "paid_at"; decode(value: string): string }, { readonly name: "canceled_at"; decode(value: string): string }, { readonly name: "subscription_id"; decode(value: string): string }, { readonly name: "status"; decode(value: string): "created" | "succeeded" | "updated" | "failed" | "deleted" | "canceled" }, { readonly name: "created_by"; decode(value: string): string }, { readonly name: "provisioned_at"; decode(value: string): string }] } }
}

export const readTrialScheduleRecovery = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT r.activation, r.attempt_id,\n  CASE WHEN s.paid_at IS NULL AND s.subscription_id IS NULL\n    AND s.status IS DISTINCT FROM 'succeeded' AND s.status IS DISTINCT FROM 'deleted'\n    THEN s.product_id END AS active_product\nFROM public.trial_schedule_recovery r\nLEFT JOIN public.stripe_info s ON s.customer_id = r.customer_id\nWHERE r.customer_id = :customerId\n",
  params: ["customerId"],
  cardinality: "maybeOne",
  text: "SELECT r.activation, r.attempt_id,\n  CASE WHEN s.paid_at IS NULL AND s.subscription_id IS NULL\n    AND s.status IS DISTINCT FROM 'succeeded' AND s.status IS DISTINCT FROM 'deleted'\n    THEN s.product_id END AS active_product\nFROM public.trial_schedule_recovery r\nLEFT JOIN public.stripe_info s ON s.customer_id = r.customer_id\nWHERE r.customer_id = $1",
  order: ["customerId"],
  marks: [[349,351]],
  inputs: {"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["activation","json"],["attempt_id","text"],["active_product","text"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "activation": v[0], "attempt_id": v[1], "active_product": v[2] }),
  outer: {},
  source: "backend/functions/_backend/utils/billing_queries/stripe/read_trial_schedule_recovery.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<readTrialScheduleRecovery.Params, readTrialScheduleRecovery.Row, "maybeOne", "postgres", readTrialScheduleRecovery.QueryError> & QueryColumns<readTrialScheduleRecovery.Row> & {
  readonly source: string;
  readonly "~standard": readTrialScheduleRecovery.StandardQuery;
};
export declare namespace readTrialScheduleRecovery {
  type Params = { customerId: string };
  type Row = { activation: Json; attempt_id: string; active_product: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "activation"; decode(value: string): Json }, { readonly name: "attempt_id"; decode(value: string): string }, { readonly name: "active_product"; decode(value: string): string }] } }
}

export const recordAcceptedDiscountSaveOffer = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.cancel_save_offers\nSET outcome = 'accepted', responded_at = COALESCE(responded_at, now()), discount_start = :discountStart::timestamptz, discount_end = :discountEnd::timestamptz\nWHERE id = :offerId::uuid AND customer_id = :customerId AND outcome IN ('offered', 'accepting', 'accepted')\nRETURNING 1 AS ok\n",
  params: ["discountStart","discountEnd","offerId","customerId"],
  cardinality: "maybeOne",
  text: "UPDATE public.cancel_save_offers\nSET outcome = 'accepted', responded_at = COALESCE(responded_at, now()), discount_start = $1::timestamptz, discount_end = $2::timestamptz\nWHERE id = $3::uuid AND customer_id = $4 AND outcome IN ('offered', 'accepting', 'accepted')\nRETURNING 1 AS ok",
  order: ["discountStart","discountEnd","offerId","customerId"],
  marks: [[122,124],[154,156],[181,183],[208,210]],
  inputs: {"discountStart":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"discountEnd":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"offerId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["ok","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "ok": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  source: "backend/functions/_backend/utils/billing_queries/cancel/record_accepted_discount_save_offer.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<recordAcceptedDiscountSaveOffer.Params, recordAcceptedDiscountSaveOffer.Row, "maybeOne", "postgres", recordAcceptedDiscountSaveOffer.QueryError> & QueryColumns<recordAcceptedDiscountSaveOffer.Row> & {
  readonly source: string;
  readonly "~standard": recordAcceptedDiscountSaveOffer.StandardQuery;
};
export declare namespace recordAcceptedDiscountSaveOffer {
  type Params = { discountStart: string; discountEnd: string; offerId: string; customerId: string };
  type Row = { ok: 1 };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "billing_account" | "created_at" | "currency" | "customer_id" | "founder_call_shown" | "id" | "monthly_amount" | "offer_type" | "org_id" | "outcome" | "reason" | "subscription_id"; table: "cancel_attempts" | "cancel_save_offers" };
    "23503": { constraint: "cancel_attempts_offer_id_fkey" | "cancel_attempts_org_id_fkey" | "cancel_save_offers_credit_grant_id_fkey" | "cancel_save_offers_org_id_fkey"; table: "cancel_attempts" | "cancel_save_offers" | "orgs" | "usage_credit_grants" };
    "23505": { constraint: "cancel_attempts_pkey" | "cancel_save_offers_one_accept_per_customer_idx" | "cancel_save_offers_pkey"; table: "cancel_attempts" | "cancel_save_offers" };
    "23514": { constraint: "cancel_attempts_check" | "cancel_save_offers_accepted_check" | "cancel_save_offers_check" | "cancel_save_offers_credits_check" | "cancel_save_offers_duration_months_check" | "cancel_save_offers_offer_type_check" | "cancel_save_offers_outcome_check" | "cancel_save_offers_percent_off_check" | "cancel_save_offers_type_fields_check"; table: "cancel_attempts" | "cancel_save_offers" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "ok"; decode(value: string): 1 }] } }
}

export const recordCancelAttemptCanceled = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.cancel_attempts\nSET canceled_at = now()\nWHERE id = :attemptId::uuid AND org_id = :orgId::uuid AND canceled_at IS NULL\n",
  params: ["attemptId","orgId"],
  cardinality: "none",
  text: "UPDATE public.cancel_attempts\nSET canceled_at = now()\nWHERE id = $1::uuid AND org_id = $2::uuid AND canceled_at IS NULL",
  order: ["attemptId","orgId"],
  marks: [[65,67],[87,89]],
  inputs: {"attemptId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/utils/billing_queries/cancel/record_cancel_attempt_canceled.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<recordCancelAttemptCanceled.Params, recordCancelAttemptCanceled.Row, "none", "postgres", recordCancelAttemptCanceled.QueryError> & QueryColumns<recordCancelAttemptCanceled.Row> & {
  readonly source: string;
  readonly "~standard": recordCancelAttemptCanceled.StandardQuery;
};
export declare namespace recordCancelAttemptCanceled {
  type Params = { attemptId: string; orgId: string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "created_at" | "customer_id" | "founder_call_shown" | "id" | "org_id" | "reason"; table: "cancel_attempts" };
    "23503": { constraint: "cancel_attempts_offer_id_fkey" | "cancel_attempts_org_id_fkey"; table: "cancel_attempts" | "cancel_save_offers" | "orgs" };
    "23505": { constraint: "cancel_attempts_pkey"; table: "cancel_attempts" };
    "23514": { constraint: "cancel_attempts_check"; table: "cancel_attempts" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const recordFounderCallClick = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.cancel_attempts\nSET founder_call_clicked_at = now()\nWHERE id = :attemptId::uuid AND org_id = :orgId::uuid AND founder_call_shown AND founder_call_clicked_at IS NULL\n",
  params: ["attemptId","orgId"],
  cardinality: "none",
  text: "UPDATE public.cancel_attempts\nSET founder_call_clicked_at = now()\nWHERE id = $1::uuid AND org_id = $2::uuid AND founder_call_shown AND founder_call_clicked_at IS NULL",
  order: ["attemptId","orgId"],
  marks: [[77,79],[99,101]],
  inputs: {"attemptId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/utils/billing_queries/cancel/record_founder_call_click.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<recordFounderCallClick.Params, recordFounderCallClick.Row, "none", "postgres", recordFounderCallClick.QueryError> & QueryColumns<recordFounderCallClick.Row> & {
  readonly source: string;
  readonly "~standard": recordFounderCallClick.StandardQuery;
};
export declare namespace recordFounderCallClick {
  type Params = { attemptId: string; orgId: string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "created_at" | "customer_id" | "founder_call_shown" | "id" | "org_id" | "reason"; table: "cancel_attempts" };
    "23503": { constraint: "cancel_attempts_offer_id_fkey" | "cancel_attempts_org_id_fkey"; table: "cancel_attempts" | "cancel_save_offers" | "orgs" };
    "23505": { constraint: "cancel_attempts_pkey"; table: "cancel_attempts" };
    "23514": { constraint: "cancel_attempts_check"; table: "cancel_attempts" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const releaseAcceptingSaveOffer = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.cancel_save_offers\nSET outcome = 'offered', responded_at = NULL\nWHERE id = :offerId::uuid AND customer_id = :customerId AND outcome = 'accepting' AND credit_grant_id IS NULL\n",
  params: ["offerId","customerId"],
  cardinality: "none",
  text: "UPDATE public.cancel_save_offers\nSET outcome = 'offered', responded_at = NULL\nWHERE id = $1::uuid AND customer_id = $2 AND outcome = 'accepting' AND credit_grant_id IS NULL",
  order: ["offerId","customerId"],
  marks: [[89,91],[116,118]],
  inputs: {"offerId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/utils/billing_queries/cancel/release_accepting_save_offer.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<releaseAcceptingSaveOffer.Params, releaseAcceptingSaveOffer.Row, "none", "postgres", releaseAcceptingSaveOffer.QueryError> & QueryColumns<releaseAcceptingSaveOffer.Row> & {
  readonly source: string;
  readonly "~standard": releaseAcceptingSaveOffer.StandardQuery;
};
export declare namespace releaseAcceptingSaveOffer {
  type Params = { offerId: string; customerId: string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "billing_account" | "created_at" | "currency" | "customer_id" | "founder_call_shown" | "id" | "monthly_amount" | "offer_type" | "org_id" | "outcome" | "reason" | "subscription_id"; table: "cancel_attempts" | "cancel_save_offers" };
    "23503": { constraint: "cancel_attempts_offer_id_fkey" | "cancel_attempts_org_id_fkey" | "cancel_save_offers_credit_grant_id_fkey" | "cancel_save_offers_org_id_fkey"; table: "cancel_attempts" | "cancel_save_offers" | "orgs" | "usage_credit_grants" };
    "23505": { constraint: "cancel_attempts_pkey" | "cancel_save_offers_one_accept_per_customer_idx" | "cancel_save_offers_pkey"; table: "cancel_attempts" | "cancel_save_offers" };
    "23514": { constraint: "cancel_attempts_check" | "cancel_save_offers_accepted_check" | "cancel_save_offers_check" | "cancel_save_offers_credits_check" | "cancel_save_offers_duration_months_check" | "cancel_save_offers_offer_type_check" | "cancel_save_offers_outcome_check" | "cancel_save_offers_percent_off_check" | "cancel_save_offers_type_fields_check"; table: "cancel_attempts" | "cancel_save_offers" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const releaseCreditAutoTopUpClaim = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.credit_auto_top_up_claims\nSET released_at = pg_catalog.now()\nWHERE id = :claimId::uuid\n  AND org_id = :orgId::uuid\n  AND released_at IS NULL\n",
  params: ["claimId","orgId"],
  cardinality: "none",
  text: "UPDATE public.credit_auto_top_up_claims\nSET released_at = pg_catalog.now()\nWHERE id = $1::uuid\n  AND org_id = $2::uuid\n  AND released_at IS NULL",
  order: ["claimId","orgId"],
  marks: [[86,88],[110,112]],
  inputs: {"claimId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/utils/billing_queries/credits/release_credit_auto_top_up_claim.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<releaseCreditAutoTopUpClaim.Params, releaseCreditAutoTopUpClaim.Row, "none", "postgres", releaseCreditAutoTopUpClaim.QueryError> & QueryColumns<releaseCreditAutoTopUpClaim.Row> & {
  readonly source: string;
  readonly "~standard": releaseCreditAutoTopUpClaim.StandardQuery;
};
export declare namespace releaseCreditAutoTopUpClaim {
  type Params = { claimId: string; orgId: string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "amount" | "claimed_at" | "id" | "org_id"; table: "credit_auto_top_up_claims" };
    "23503": { constraint: "credit_auto_top_up_claims_org_id_fkey"; table: "credit_auto_top_up_claims" | "orgs" };
    "23505": { constraint: "credit_auto_top_up_claims_pkey"; table: "credit_auto_top_up_claims" };
    "23514": { constraint: "credit_auto_top_up_claims_amount_check"; table: "credit_auto_top_up_claims" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const releaseSessionAdvisoryLock = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT pg_catalog.pg_advisory_unlock(pg_catalog.hashtext(:lockKey))\n",
  params: ["lockKey"],
  cardinality: "one",
  value: true,
  text: "SELECT pg_catalog.pg_advisory_unlock(pg_catalog.hashtext($1))",
  order: ["lockKey"],
  marks: [[57,59]],
  inputs: {"lockKey":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["pg_advisory_unlock","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "pg_advisory_unlock": v[0] }),
  outer: {},
  source: "backend/functions/_backend/utils/billing_queries/onboarding/release_session_advisory_lock.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<releaseSessionAdvisoryLock.Params, releaseSessionAdvisoryLock.Row, "one", "postgres", releaseSessionAdvisoryLock.QueryError> & QueryColumns<releaseSessionAdvisoryLock.Row> & {
  readonly source: string;
  readonly "~standard": releaseSessionAdvisoryLock.StandardQuery;
};
export declare namespace releaseSessionAdvisoryLock {
  type Params = { lockKey: string };
  type Row = boolean | null;
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "pg_advisory_unlock"; decode(value: string): boolean }] } }
}

export const releaseStaleSaveOffers = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.cancel_save_offers\nSET outcome = 'offered', responded_at = NULL\nWHERE id = ANY(:offerIds::uuid[]) AND outcome = 'accepting' AND discount_start IS NULL AND credit_grant_id IS NULL\n  AND responded_at < now() - make_interval(mins => :staleMinutes::int)\n",
  params: ["offerIds","staleMinutes"],
  cardinality: "none",
  text: "UPDATE public.cancel_save_offers\nSET outcome = 'offered', responded_at = NULL\nWHERE id = ANY($1::uuid[]) AND outcome = 'accepting' AND discount_start IS NULL AND credit_grant_id IS NULL\n  AND responded_at < now() - make_interval(mins => $2::int)",
  order: ["offerIds","staleMinutes"],
  marks: [[93,95],[237,239]],
  inputs: {"offerIds":{"type":{"kind":"array","element":{"type":{"kind":"uuid","label":"uuid"},"nullable":true},"label":"_uuid"},"kind":"text[]","nullable":false},"staleMinutes":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/utils/billing_queries/cancel/release_stale_save_offers.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<releaseStaleSaveOffers.Params, releaseStaleSaveOffers.Row, "none", "postgres", releaseStaleSaveOffers.QueryError> & QueryColumns<releaseStaleSaveOffers.Row> & {
  readonly source: string;
  readonly "~standard": releaseStaleSaveOffers.StandardQuery;
};
export declare namespace releaseStaleSaveOffers {
  type Params = { offerIds: string[]; staleMinutes: number };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "billing_account" | "created_at" | "currency" | "customer_id" | "founder_call_shown" | "id" | "monthly_amount" | "offer_type" | "org_id" | "outcome" | "reason" | "subscription_id"; table: "cancel_attempts" | "cancel_save_offers" };
    "23503": { constraint: "cancel_attempts_offer_id_fkey" | "cancel_attempts_org_id_fkey" | "cancel_save_offers_credit_grant_id_fkey" | "cancel_save_offers_org_id_fkey"; table: "cancel_attempts" | "cancel_save_offers" | "orgs" | "usage_credit_grants" };
    "23505": { constraint: "cancel_attempts_pkey" | "cancel_save_offers_one_accept_per_customer_idx" | "cancel_save_offers_pkey"; table: "cancel_attempts" | "cancel_save_offers" };
    "23514": { constraint: "cancel_attempts_check" | "cancel_save_offers_accepted_check" | "cancel_save_offers_check" | "cancel_save_offers_credits_check" | "cancel_save_offers_duration_months_check" | "cancel_save_offers_offer_type_check" | "cancel_save_offers_outcome_check" | "cancel_save_offers_percent_off_check" | "cancel_save_offers_type_fields_check"; table: "cancel_attempts" | "cancel_save_offers" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const releaseSweptUserAhaEmailSyncLease = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH\n  all_aliases AS (\n    SELECT DISTINCT lower(btrim(alias)) AS alias\n    FROM (\n      SELECT unnest(:aliases::text[]) AS alias\n      UNION ALL\n      SELECT lease_alias AS alias\n      FROM public.user_aha_email_sync_leases AS l,\n      LATERAL unnest(l.aliases) AS lease_alias\n      WHERE l.lease_key = :leaseKey::text\n    ) AS raw_aliases\n    WHERE alias IS NOT NULL AND btrim(alias) <> ''\n  ),\n  eligible_owners AS (\n    SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb) AS eligible_emails\n    FROM (\n      SELECT DISTINCT lower(btrim(u.email)) AS alias\n      FROM public.users AS u\n      JOIN all_aliases AS a ON lower(btrim(u.email)) = a.alias\n      WHERE u.email IS NOT NULL\n        AND jsonb_typeof(u.onboarding -> 'intent') = 'string'\n        AND (u.onboarding ->> 'intent') IN ('ota', 'builder', 'both', 'exploring', 'publish')\n    ) AS eligible\n  ),\n  expected_check AS (\n    SELECT\n      (SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb) FROM all_aliases) AS all_aliases,\n      (SELECT eligible_emails FROM eligible_owners) AS eligible_emails,\n      (\n        (SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb) FROM all_aliases)\n          = (\n            SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb)\n            FROM (\n              SELECT DISTINCT lower(btrim(x)) AS alias\n              FROM unnest(:expectedAliases::text[]) AS x\n              WHERE btrim(x) <> ''\n            ) AS norm_expected_aliases\n          )\n        AND (SELECT eligible_emails FROM eligible_owners)\n          = (\n            SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb)\n            FROM (\n              SELECT DISTINCT lower(btrim(x)) AS alias\n              FROM unnest(:expectedEligibleEmails::text[]) AS x\n              WHERE btrim(x) <> ''\n            ) AS norm_expected_eligible\n          )\n      ) AS state_matches\n  ),\n  deleted_lease AS (\n    DELETE FROM public.user_aha_email_sync_leases AS l\n    WHERE (SELECT state_matches FROM expected_check) IS TRUE\n      AND l.lease_key = :leaseKey::text\n      AND l.sweep_token = :sweepToken::text\n    RETURNING l.lease_key\n  ),\n  renewed_lease AS (\n    UPDATE public.user_aha_email_sync_leases AS l\n    SET\n      aliases = (\n        SELECT COALESCE(array_agg(alias ORDER BY alias), '{}'::text[])\n        FROM all_aliases\n      ),\n      expires_at = :leaseExpiresAt::timestamptz,\n      revision = nextval('public.user_aha_email_sync_leases_revision_seq'::regclass),\n      updated_at = now()\n    WHERE (SELECT state_matches FROM expected_check) IS FALSE\n      AND l.lease_key = :leaseKey::text\n      AND l.sweep_token = :sweepToken::text\n    RETURNING l.lease_key\n  ),\n  recreated_repair_lease AS (\n    INSERT INTO public.user_aha_email_sync_leases (\n      lease_key,\n      user_id,\n      aliases,\n      expires_at,\n      sweep_token,\n      sweep_attempts,\n      updated_at\n    )\n    SELECT\n      :repairLeaseKey::text,\n      :userId::uuid,\n      (SELECT COALESCE(array_agg(alias ORDER BY alias), '{}'::text[]) FROM all_aliases),\n      :leaseExpiresAt::timestamptz,\n      :sweepToken::text,\n      LEAST(GREATEST(:sweepAttempts::integer, 0), 1000000),\n      now()\n    WHERE (SELECT state_matches FROM expected_check) IS FALSE\n      AND NOT EXISTS (SELECT 1 FROM renewed_lease)\n    ON CONFLICT (lease_key) DO UPDATE\n      SET\n        aliases = (\n          SELECT COALESCE(array_agg(DISTINCT alias ORDER BY alias), '{}'::text[])\n          FROM unnest(public.user_aha_email_sync_leases.aliases || EXCLUDED.aliases) AS alias\n          WHERE alias IS NOT NULL AND btrim(alias) <> ''\n        ),\n        expires_at = EXCLUDED.expires_at,\n        revision = nextval('public.user_aha_email_sync_leases_revision_seq'::regclass),\n        updated_at = now()\n      WHERE public.user_aha_email_sync_leases.sweep_token = :sweepToken::text\n    RETURNING lease_key\n  )\nSELECT\n  ec.state_matches AS released,\n  COALESCE(\n    (SELECT lease_key FROM renewed_lease LIMIT 1),\n    (SELECT lease_key FROM recreated_repair_lease LIMIT 1),\n    :leaseKey::text\n  ) AS active_lease_key,\n  ec.all_aliases,\n  ec.eligible_emails\nFROM expected_check AS ec\n",
  params: ["aliases","leaseKey","expectedAliases","expectedEligibleEmails","sweepToken","leaseExpiresAt","repairLeaseKey","userId","sweepAttempts"],
  cardinality: "one",
  text: "WITH\n  all_aliases AS (\n    SELECT DISTINCT lower(btrim(alias)) AS alias\n    FROM (\n      SELECT unnest($1::text[]) AS alias\n      UNION ALL\n      SELECT lease_alias AS alias\n      FROM public.user_aha_email_sync_leases AS l,\n      LATERAL unnest(l.aliases) AS lease_alias\n      WHERE l.lease_key = $2::text\n    ) AS raw_aliases\n    WHERE alias IS NOT NULL AND btrim(alias) <> ''\n  ),\n  eligible_owners AS (\n    SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb) AS eligible_emails\n    FROM (\n      SELECT DISTINCT lower(btrim(u.email)) AS alias\n      FROM public.users AS u\n      JOIN all_aliases AS a ON lower(btrim(u.email)) = a.alias\n      WHERE u.email IS NOT NULL\n        AND jsonb_typeof(u.onboarding -> 'intent') = 'string'\n        AND (u.onboarding ->> 'intent') IN ('ota', 'builder', 'both', 'exploring', 'publish')\n    ) AS eligible\n  ),\n  expected_check AS (\n    SELECT\n      (SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb) FROM all_aliases) AS all_aliases,\n      (SELECT eligible_emails FROM eligible_owners) AS eligible_emails,\n      (\n        (SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb) FROM all_aliases)\n          = (\n            SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb)\n            FROM (\n              SELECT DISTINCT lower(btrim(x)) AS alias\n              FROM unnest($3::text[]) AS x\n              WHERE btrim(x) <> ''\n            ) AS norm_expected_aliases\n          )\n        AND (SELECT eligible_emails FROM eligible_owners)\n          = (\n            SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb)\n            FROM (\n              SELECT DISTINCT lower(btrim(x)) AS alias\n              FROM unnest($4::text[]) AS x\n              WHERE btrim(x) <> ''\n            ) AS norm_expected_eligible\n          )\n      ) AS state_matches\n  ),\n  deleted_lease AS (\n    DELETE FROM public.user_aha_email_sync_leases AS l\n    WHERE (SELECT state_matches FROM expected_check) IS TRUE\n      AND l.lease_key = $2::text\n      AND l.sweep_token = $5::text\n    RETURNING l.lease_key\n  ),\n  renewed_lease AS (\n    UPDATE public.user_aha_email_sync_leases AS l\n    SET\n      aliases = (\n        SELECT COALESCE(array_agg(alias ORDER BY alias), '{}'::text[])\n        FROM all_aliases\n      ),\n      expires_at = $6::timestamptz,\n      revision = nextval('public.user_aha_email_sync_leases_revision_seq'::regclass),\n      updated_at = now()\n    WHERE (SELECT state_matches FROM expected_check) IS FALSE\n      AND l.lease_key = $2::text\n      AND l.sweep_token = $5::text\n    RETURNING l.lease_key\n  ),\n  recreated_repair_lease AS (\n    INSERT INTO public.user_aha_email_sync_leases (\n      lease_key,\n      user_id,\n      aliases,\n      expires_at,\n      sweep_token,\n      sweep_attempts,\n      updated_at\n    )\n    SELECT\n      $7::text,\n      $8::uuid,\n      (SELECT COALESCE(array_agg(alias ORDER BY alias), '{}'::text[]) FROM all_aliases),\n      $6::timestamptz,\n      $5::text,\n      LEAST(GREATEST($9::integer, 0), 1000000),\n      now()\n    WHERE (SELECT state_matches FROM expected_check) IS FALSE\n      AND NOT EXISTS (SELECT 1 FROM renewed_lease)\n    ON CONFLICT (lease_key) DO UPDATE\n      SET\n        aliases = (\n          SELECT COALESCE(array_agg(DISTINCT alias ORDER BY alias), '{}'::text[])\n          FROM unnest(public.user_aha_email_sync_leases.aliases || EXCLUDED.aliases) AS alias\n          WHERE alias IS NOT NULL AND btrim(alias) <> ''\n        ),\n        expires_at = EXCLUDED.expires_at,\n        revision = nextval('public.user_aha_email_sync_leases_revision_seq'::regclass),\n        updated_at = now()\n      WHERE public.user_aha_email_sync_leases.sweep_token = $5::text\n    RETURNING lease_key\n  )\nSELECT\n  ec.state_matches AS released,\n  COALESCE(\n    (SELECT lease_key FROM renewed_lease LIMIT 1),\n    (SELECT lease_key FROM recreated_repair_lease LIMIT 1),\n    $2::text\n  ) AS active_lease_key,\n  ec.all_aliases,\n  ec.eligible_emails\nFROM expected_check AS ec",
  order: ["aliases","leaseKey","expectedAliases","expectedEligibleEmails","sweepToken","leaseExpiresAt","repairLeaseKey","userId","sweepAttempts"],
  marks: [[104,106],[299,301],[1353,1355],[1702,1704],[1997,1999],[2032,2034],[2293,2295],[2507,2509],[2542,2544],[2810,2812],[2826,2828],[2931,2933],[2954,2956],[2985,2987],[3666,3668],[3869,3871]],
  inputs: {"aliases":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"leaseKey":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"expectedAliases":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"expectedEligibleEmails":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"sweepToken":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"leaseExpiresAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"repairLeaseKey":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"sweepAttempts":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false}},
  columns: [["released","bool"],["active_lease_key","text"],["all_aliases","json"],["eligible_emails","json"]],
  readers: { bool: reylo.readBool, json: reylo.readJson },
  row: (v) => ({ "released": v[0], "active_lease_key": v[1], "all_aliases": v[2], "eligible_emails": v[3] }),
  nonFinite: [null,null,{"items":false,"flat":true},null],
  jsonNumbers: reylo.jsonNumbers,
  valueChecks: { time: reylo.timeCheck },
  outer: {"writes":true},
  source: "backend/functions/_backend/utils/billing_queries/bento/release_swept_user_aha_email_sync_lease.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<releaseSweptUserAhaEmailSyncLease.Params, releaseSweptUserAhaEmailSyncLease.Row, "one", "postgres", releaseSweptUserAhaEmailSyncLease.QueryError> & QueryColumns<releaseSweptUserAhaEmailSyncLease.Row> & {
  readonly source: string;
  readonly "~standard": releaseSweptUserAhaEmailSyncLease.StandardQuery;
};
export declare namespace releaseSweptUserAhaEmailSyncLease {
  type Params = { aliases: string[]; leaseKey: string; expectedAliases: string[]; expectedEligibleEmails: string[]; sweepToken: string; leaseExpiresAt: string; repairLeaseKey: string; userId: string; sweepAttempts: number };
  type Row = { released: boolean | null; active_lease_key: string; all_aliases: (string | null)[]; eligible_emails: Json };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "released"; decode(value: string): boolean }, { readonly name: "active_lease_key"; decode(value: string): string }, { readonly name: "all_aliases"; decode(value: string): (string | null)[] }, { readonly name: "eligible_emails"; decode(value: string): Json }] } }
}

export const releaseTrialRecoveryBentoRecipient = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :recipient::text AS recipient\n)\nUPDATE public.trial_schedule_recovery\nSET activation = jsonb_set(activation, '{claimed}', (activation->'claimed') - input.recipient)\nFROM input\nWHERE customer_id = :customerId AND activation->>'scheduleId' = :scheduleId AND activation->'claimed'->>input.recipient = :token\n",
  params: ["recipient","customerId","scheduleId","token"],
  cardinality: "none",
  text: "WITH input AS (\n  SELECT $1::text AS recipient\n)\nUPDATE public.trial_schedule_recovery\nSET activation = jsonb_set(activation, '{claimed}', (activation->'claimed') - input.recipient)\nFROM input\nWHERE customer_id = $2 AND activation->>'scheduleId' = $3 AND activation->'claimed'->>input.recipient = $4",
  order: ["recipient","customerId","scheduleId","token"],
  marks: [[25,27],[213,215],[248,250],[297,299]],
  inputs: {"recipient":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"scheduleId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"token":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/utils/billing_queries/stripe/release_trial_recovery_bento_recipient.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<releaseTrialRecoveryBentoRecipient.Params, releaseTrialRecoveryBentoRecipient.Row, "none", "postgres", releaseTrialRecoveryBentoRecipient.QueryError> & QueryColumns<releaseTrialRecoveryBentoRecipient.Row> & {
  readonly source: string;
  readonly "~standard": releaseTrialRecoveryBentoRecipient.StandardQuery;
};
export declare namespace releaseTrialRecoveryBentoRecipient {
  type Params = { recipient: string; customerId: string; scheduleId: string; token: string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "attempt_id" | "billing_account" | "customer_id" | "retry_at" | "verify_empty_after"; table: "trial_schedule_recovery" };
    "23505": { constraint: "trial_schedule_recovery_pkey"; table: "trial_schedule_recovery" };
    "23514": { constraint: "trial_schedule_recovery_billing_account_check"; table: "trial_schedule_recovery" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const releaseUserAhaEmailSyncLease = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH\n  live_user AS (\n    SELECT\n      id,\n      lower(btrim(COALESCE(email, ''))) AS user_email,\n      COALESCE(\n        jsonb_typeof(onboarding -> 'intent') = 'string'\n        AND (onboarding ->> 'intent') IN ('ota', 'builder', 'both', 'exploring', 'publish'),\n        false\n      ) AS user_eligible,\n      onboarding\n    FROM public.users\n    WHERE id = :userId::uuid\n  ),\n  all_aliases AS (\n    SELECT DISTINCT lower(btrim(alias)) AS alias\n    FROM (\n      SELECT unnest(:aliases::text[]) AS alias\n      UNION ALL\n      SELECT user_email AS alias FROM live_user WHERE user_email <> ''\n      UNION ALL\n      SELECT onboarding -> 'abtests_bento_sync' ->> 'email' AS alias\n      FROM live_user\n      WHERE jsonb_typeof(onboarding -> 'abtests_bento_sync') = 'object'\n        AND onboarding -> 'abtests_bento_sync' ->> 'email' IS NOT NULL\n      UNION ALL\n      SELECT elem AS alias\n      FROM live_user,\n      LATERAL jsonb_array_elements_text(\n        CASE\n          WHEN jsonb_typeof(onboarding -> 'abtests_bento_sync' -> 'cleanup_emails') = 'array'\n          THEN onboarding -> 'abtests_bento_sync' -> 'cleanup_emails'\n          ELSE '[]'::jsonb\n        END\n      ) AS elem\n      UNION ALL\n      SELECT lease_alias AS alias\n      FROM public.user_aha_email_sync_leases AS l,\n      LATERAL unnest(l.aliases) AS lease_alias\n      WHERE (\n        l.user_id = :userId::uuid\n        OR l.lease_key = :leaseKey::text\n      )\n    ) AS raw_aliases\n    WHERE alias IS NOT NULL AND btrim(alias) <> ''\n  ),\n  eligible_owners AS (\n    SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb) AS eligible_emails\n    FROM (\n      SELECT DISTINCT lower(btrim(u.email)) AS alias\n      FROM public.users AS u\n      JOIN all_aliases AS a ON lower(btrim(u.email)) = a.alias\n      WHERE u.email IS NOT NULL\n        AND jsonb_typeof(u.onboarding -> 'intent') = 'string'\n        AND (u.onboarding ->> 'intent') IN ('ota', 'builder', 'both', 'exploring', 'publish')\n    ) AS eligible\n  ),\n  expected_check AS (\n    SELECT\n      EXISTS (SELECT 1 FROM live_user) AS user_exists,\n      COALESCE((SELECT user_email FROM live_user), '') AS user_email,\n      COALESCE((SELECT user_eligible FROM live_user), false) AS user_eligible,\n      (SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb) FROM all_aliases) AS all_aliases,\n      (SELECT eligible_emails FROM eligible_owners) AS eligible_emails,\n      (\n        EXISTS (SELECT 1 FROM live_user) = :expectedUserExists::boolean\n        AND COALESCE((SELECT user_email FROM live_user), '') = :expectedEmail::text\n        AND COALESCE((SELECT user_eligible FROM live_user), false) = :expectedEligible::boolean\n        AND (SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb) FROM all_aliases)\n          = (\n            SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb)\n            FROM (\n              SELECT DISTINCT lower(btrim(x)) AS alias\n              FROM unnest(:expectedAliases::text[]) AS x\n              WHERE btrim(x) <> ''\n            ) AS norm_expected_aliases\n          )\n        AND (SELECT eligible_emails FROM eligible_owners)\n          = (\n            SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb)\n            FROM (\n              SELECT DISTINCT lower(btrim(x)) AS alias\n              FROM unnest(:expectedEligibleEmails::text[]) AS x\n              WHERE btrim(x) <> ''\n            ) AS norm_expected_eligible\n          )\n      ) AS state_matches,\n      (\n        EXISTS (SELECT 1 FROM live_user)\n        AND EXISTS (\n          SELECT 1 FROM live_user AS lu\n          WHERE (\n            jsonb_typeof(lu.onboarding -> 'abtests' -> 'new_emails') = 'object'\n            AND COALESCE(lu.onboarding -> 'abtests' -> 'new_emails' ->> 'branch', 'A') <> 'A'\n            AND (lu.onboarding -> 'abtests_bento_sync') IS DISTINCT FROM '{\"retired\":true}'::jsonb\n          ) OR (\n            NOT (\n              jsonb_typeof(lu.onboarding -> 'abtests' -> 'new_emails') = 'object'\n              AND COALESCE(lu.onboarding -> 'abtests' -> 'new_emails' ->> 'branch', 'A') <> 'A'\n            )\n            AND COALESCE(lu.onboarding, '{}'::jsonb) ? 'abtests_bento_sync'\n          )\n        )\n      ) AS needs_legacy_user_update\n  ),\n  updated_legacy_user AS (\n    UPDATE public.users AS u\n    SET onboarding = CASE\n      WHEN jsonb_typeof(u.onboarding -> 'abtests' -> 'new_emails') = 'object'\n        AND COALESCE(u.onboarding -> 'abtests' -> 'new_emails' ->> 'branch', 'A') <> 'A'\n      THEN COALESCE(u.onboarding, '{}'::jsonb) || '{\"abtests_bento_sync\":{\"retired\":true}}'::jsonb\n      ELSE COALESCE(u.onboarding, '{}'::jsonb) - 'abtests_bento_sync'\n    END\n    FROM expected_check AS ec\n    WHERE u.id = :userId::uuid\n      AND ec.state_matches IS TRUE\n      AND ec.needs_legacy_user_update IS TRUE\n      AND lower(btrim(COALESCE(u.email, ''))) = :expectedEmail::text\n      AND COALESCE(\n        jsonb_typeof(u.onboarding -> 'intent') = 'string'\n        AND (u.onboarding ->> 'intent') IN ('ota', 'builder', 'both', 'exploring', 'publish'),\n        false\n      ) = :expectedEligible::boolean\n      AND (\n        (\n          jsonb_typeof(u.onboarding -> 'abtests' -> 'new_emails') = 'object'\n          AND COALESCE(u.onboarding -> 'abtests' -> 'new_emails' ->> 'branch', 'A') <> 'A'\n          AND (u.onboarding -> 'abtests_bento_sync') IS DISTINCT FROM '{\"retired\":true}'::jsonb\n        ) OR (\n          NOT (\n            jsonb_typeof(u.onboarding -> 'abtests' -> 'new_emails') = 'object'\n            AND COALESCE(u.onboarding -> 'abtests' -> 'new_emails' ->> 'branch', 'A') <> 'A'\n          )\n          AND COALESCE(u.onboarding, '{}'::jsonb) ? 'abtests_bento_sync'\n        )\n      )\n    RETURNING u.id\n  ),\n  deleted_leases AS (\n    DELETE FROM public.user_aha_email_sync_leases AS l\n    WHERE (SELECT state_matches FROM expected_check) IS TRUE\n      AND (\n        NOT (SELECT needs_legacy_user_update FROM expected_check)\n        OR EXISTS (SELECT 1 FROM updated_legacy_user)\n      )\n      AND (\n        (\n          l.lease_key = :leaseKey::text\n          AND l.sweep_token IS NULL\n          AND l.revision = :expectedLeaseRevision::bigint\n        )\n        OR EXISTS (\n          SELECT 1\n          FROM unnest(:expiredLeaseKeys::text[], :expiredLeaseRevisions::bigint[]) AS exp(lease_key, revision)\n          WHERE exp.lease_key = l.lease_key\n            AND exp.revision = l.revision\n            AND l.user_id = :userId::uuid\n            AND l.sweep_token IS NULL\n            AND l.expires_at <= :nowIso::timestamptz\n        )\n      )\n    RETURNING l.lease_key\n  )\nSELECT\n  (\n    ec.state_matches\n    AND (NOT ec.needs_legacy_user_update OR EXISTS (SELECT 1 FROM updated_legacy_user))\n  ) AS released,\n  ec.user_exists,\n  ec.user_email,\n  ec.user_eligible,\n  ec.all_aliases,\n  ec.eligible_emails\nFROM expected_check AS ec\n",
  params: ["userId","aliases","leaseKey","expectedUserExists","expectedEmail","expectedEligible","expectedAliases","expectedEligibleEmails","expectedLeaseRevision","expiredLeaseKeys","expiredLeaseRevisions","nowIso"],
  cardinality: "one",
  text: "WITH\n  live_user AS (\n    SELECT\n      id,\n      lower(btrim(COALESCE(email, ''))) AS user_email,\n      COALESCE(\n        jsonb_typeof(onboarding -> 'intent') = 'string'\n        AND (onboarding ->> 'intent') IN ('ota', 'builder', 'both', 'exploring', 'publish'),\n        false\n      ) AS user_eligible,\n      onboarding\n    FROM public.users\n    WHERE id = $1::uuid\n  ),\n  all_aliases AS (\n    SELECT DISTINCT lower(btrim(alias)) AS alias\n    FROM (\n      SELECT unnest($2::text[]) AS alias\n      UNION ALL\n      SELECT user_email AS alias FROM live_user WHERE user_email <> ''\n      UNION ALL\n      SELECT onboarding -> 'abtests_bento_sync' ->> 'email' AS alias\n      FROM live_user\n      WHERE jsonb_typeof(onboarding -> 'abtests_bento_sync') = 'object'\n        AND onboarding -> 'abtests_bento_sync' ->> 'email' IS NOT NULL\n      UNION ALL\n      SELECT elem AS alias\n      FROM live_user,\n      LATERAL jsonb_array_elements_text(\n        CASE\n          WHEN jsonb_typeof(onboarding -> 'abtests_bento_sync' -> 'cleanup_emails') = 'array'\n          THEN onboarding -> 'abtests_bento_sync' -> 'cleanup_emails'\n          ELSE '[]'::jsonb\n        END\n      ) AS elem\n      UNION ALL\n      SELECT lease_alias AS alias\n      FROM public.user_aha_email_sync_leases AS l,\n      LATERAL unnest(l.aliases) AS lease_alias\n      WHERE (\n        l.user_id = $1::uuid\n        OR l.lease_key = $3::text\n      )\n    ) AS raw_aliases\n    WHERE alias IS NOT NULL AND btrim(alias) <> ''\n  ),\n  eligible_owners AS (\n    SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb) AS eligible_emails\n    FROM (\n      SELECT DISTINCT lower(btrim(u.email)) AS alias\n      FROM public.users AS u\n      JOIN all_aliases AS a ON lower(btrim(u.email)) = a.alias\n      WHERE u.email IS NOT NULL\n        AND jsonb_typeof(u.onboarding -> 'intent') = 'string'\n        AND (u.onboarding ->> 'intent') IN ('ota', 'builder', 'both', 'exploring', 'publish')\n    ) AS eligible\n  ),\n  expected_check AS (\n    SELECT\n      EXISTS (SELECT 1 FROM live_user) AS user_exists,\n      COALESCE((SELECT user_email FROM live_user), '') AS user_email,\n      COALESCE((SELECT user_eligible FROM live_user), false) AS user_eligible,\n      (SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb) FROM all_aliases) AS all_aliases,\n      (SELECT eligible_emails FROM eligible_owners) AS eligible_emails,\n      (\n        EXISTS (SELECT 1 FROM live_user) = $4::boolean\n        AND COALESCE((SELECT user_email FROM live_user), '') = $5::text\n        AND COALESCE((SELECT user_eligible FROM live_user), false) = $6::boolean\n        AND (SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb) FROM all_aliases)\n          = (\n            SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb)\n            FROM (\n              SELECT DISTINCT lower(btrim(x)) AS alias\n              FROM unnest($7::text[]) AS x\n              WHERE btrim(x) <> ''\n            ) AS norm_expected_aliases\n          )\n        AND (SELECT eligible_emails FROM eligible_owners)\n          = (\n            SELECT COALESCE(jsonb_agg(alias ORDER BY alias), '[]'::jsonb)\n            FROM (\n              SELECT DISTINCT lower(btrim(x)) AS alias\n              FROM unnest($8::text[]) AS x\n              WHERE btrim(x) <> ''\n            ) AS norm_expected_eligible\n          )\n      ) AS state_matches,\n      (\n        EXISTS (SELECT 1 FROM live_user)\n        AND EXISTS (\n          SELECT 1 FROM live_user AS lu\n          WHERE (\n            jsonb_typeof(lu.onboarding -> 'abtests' -> 'new_emails') = 'object'\n            AND COALESCE(lu.onboarding -> 'abtests' -> 'new_emails' ->> 'branch', 'A') <> 'A'\n            AND (lu.onboarding -> 'abtests_bento_sync') IS DISTINCT FROM '{\"retired\":true}'::jsonb\n          ) OR (\n            NOT (\n              jsonb_typeof(lu.onboarding -> 'abtests' -> 'new_emails') = 'object'\n              AND COALESCE(lu.onboarding -> 'abtests' -> 'new_emails' ->> 'branch', 'A') <> 'A'\n            )\n            AND COALESCE(lu.onboarding, '{}'::jsonb) ? 'abtests_bento_sync'\n          )\n        )\n      ) AS needs_legacy_user_update\n  ),\n  updated_legacy_user AS (\n    UPDATE public.users AS u\n    SET onboarding = CASE\n      WHEN jsonb_typeof(u.onboarding -> 'abtests' -> 'new_emails') = 'object'\n        AND COALESCE(u.onboarding -> 'abtests' -> 'new_emails' ->> 'branch', 'A') <> 'A'\n      THEN COALESCE(u.onboarding, '{}'::jsonb) || '{\"abtests_bento_sync\":{\"retired\":true}}'::jsonb\n      ELSE COALESCE(u.onboarding, '{}'::jsonb) - 'abtests_bento_sync'\n    END\n    FROM expected_check AS ec\n    WHERE u.id = $1::uuid\n      AND ec.state_matches IS TRUE\n      AND ec.needs_legacy_user_update IS TRUE\n      AND lower(btrim(COALESCE(u.email, ''))) = $5::text\n      AND COALESCE(\n        jsonb_typeof(u.onboarding -> 'intent') = 'string'\n        AND (u.onboarding ->> 'intent') IN ('ota', 'builder', 'both', 'exploring', 'publish'),\n        false\n      ) = $6::boolean\n      AND (\n        (\n          jsonb_typeof(u.onboarding -> 'abtests' -> 'new_emails') = 'object'\n          AND COALESCE(u.onboarding -> 'abtests' -> 'new_emails' ->> 'branch', 'A') <> 'A'\n          AND (u.onboarding -> 'abtests_bento_sync') IS DISTINCT FROM '{\"retired\":true}'::jsonb\n        ) OR (\n          NOT (\n            jsonb_typeof(u.onboarding -> 'abtests' -> 'new_emails') = 'object'\n            AND COALESCE(u.onboarding -> 'abtests' -> 'new_emails' ->> 'branch', 'A') <> 'A'\n          )\n          AND COALESCE(u.onboarding, '{}'::jsonb) ? 'abtests_bento_sync'\n        )\n      )\n    RETURNING u.id\n  ),\n  deleted_leases AS (\n    DELETE FROM public.user_aha_email_sync_leases AS l\n    WHERE (SELECT state_matches FROM expected_check) IS TRUE\n      AND (\n        NOT (SELECT needs_legacy_user_update FROM expected_check)\n        OR EXISTS (SELECT 1 FROM updated_legacy_user)\n      )\n      AND (\n        (\n          l.lease_key = $3::text\n          AND l.sweep_token IS NULL\n          AND l.revision = $9::bigint\n        )\n        OR EXISTS (\n          SELECT 1\n          FROM unnest($10::text[], $11::bigint[]) AS exp(lease_key, revision)\n          WHERE exp.lease_key = l.lease_key\n            AND exp.revision = l.revision\n            AND l.user_id = $1::uuid\n            AND l.sweep_token IS NULL\n            AND l.expires_at <= $12::timestamptz\n        )\n      )\n    RETURNING l.lease_key\n  )\nSELECT\n  (\n    ec.state_matches\n    AND (NOT ec.needs_legacy_user_update OR EXISTS (SELECT 1 FROM updated_legacy_user))\n  ) AS released,\n  ec.user_exists,\n  ec.user_email,\n  ec.user_eligible,\n  ec.all_aliases,\n  ec.eligible_emails\nFROM expected_check AS ec",
  order: ["userId","aliases","leaseKey","expectedUserExists","expectedEmail","expectedEligible","expectedAliases","expectedEligibleEmails","expectedLeaseRevision","expiredLeaseKeys","expiredLeaseRevisions","nowIso"],
  marks: [[357,359],[470,472],[1347,1349],[1381,1383],[2413,2415],[2488,2490],[2566,2568],[2859,2861],[3208,3210],[4578,4580],[4716,4718],[4922,4924],[5874,5876],[5946,5948],[6028,6031],[6041,6044],[6198,6200],[6277,6280]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"aliases":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"leaseKey":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"expectedUserExists":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"expectedEmail":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"expectedEligible":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"expectedAliases":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"expectedEligibleEmails":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"expectedLeaseRevision":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"expiredLeaseKeys":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"expiredLeaseRevisions":{"type":{"kind":"array","element":{"type":{"kind":"integer","bits":64,"label":"int8"},"nullable":true},"label":"_int8"},"kind":"int8[]","nullable":false},"nowIso":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [["released","bool"],["user_exists","bool"],["user_email","text"],["user_eligible","bool"],["all_aliases","json"],["eligible_emails","json"]],
  readers: { bool: reylo.readBool, json: reylo.readJson },
  row: (v) => ({ "released": v[0], "user_exists": v[1], "user_email": v[2], "user_eligible": v[3], "all_aliases": v[4], "eligible_emails": v[5] }),
  nonFinite: [null,null,null,null,{"items":false,"flat":true},null],
  jsonNumbers: reylo.jsonNumbers,
  valueChecks: { time: reylo.timeCheck },
  outer: {"writes":true},
  source: "backend/functions/_backend/utils/billing_queries/bento/release_user_aha_email_sync_lease.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<releaseUserAhaEmailSyncLease.Params, releaseUserAhaEmailSyncLease.Row, "one", "postgres", releaseUserAhaEmailSyncLease.QueryError> & QueryColumns<releaseUserAhaEmailSyncLease.Row> & {
  readonly source: string;
  readonly "~standard": releaseUserAhaEmailSyncLease.StandardQuery;
};
export declare namespace releaseUserAhaEmailSyncLease {
  type Params = { userId: string; aliases: string[]; leaseKey: string; expectedUserExists: boolean; expectedEmail: string; expectedEligible: boolean; expectedAliases: string[]; expectedEligibleEmails: string[]; expectedLeaseRevision: number | bigint | string; expiredLeaseKeys: string[]; expiredLeaseRevisions: (number | bigint | string)[]; nowIso: string };
  type Row = { released: boolean | null; user_exists: boolean; user_email: string; user_eligible: boolean; all_aliases: (string | null)[]; eligible_emails: Json };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "released"; decode(value: string): boolean }, { readonly name: "user_exists"; decode(value: string): boolean }, { readonly name: "user_email"; decode(value: string): string }, { readonly name: "user_eligible"; decode(value: string): boolean }, { readonly name: "all_aliases"; decode(value: string): (string | null)[] }, { readonly name: "eligible_emails"; decode(value: string): Json }] } }
}

export const renewAcceptingSaveOffer = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.cancel_save_offers\nSET responded_at = now()\nWHERE id = :offerId::uuid AND customer_id = :customerId AND outcome = 'accepting'\nRETURNING 1 AS ok\n",
  params: ["offerId","customerId"],
  cardinality: "maybeOne",
  text: "UPDATE public.cancel_save_offers\nSET responded_at = now()\nWHERE id = $1::uuid AND customer_id = $2 AND outcome = 'accepting'\nRETURNING 1 AS ok",
  order: ["offerId","customerId"],
  marks: [[69,71],[96,98]],
  inputs: {"offerId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["ok","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "ok": v[0] }),
  source: "backend/functions/_backend/utils/billing_queries/cancel/renew_accepting_save_offer.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<renewAcceptingSaveOffer.Params, renewAcceptingSaveOffer.Row, "maybeOne", "postgres", renewAcceptingSaveOffer.QueryError> & QueryColumns<renewAcceptingSaveOffer.Row> & {
  readonly source: string;
  readonly "~standard": renewAcceptingSaveOffer.StandardQuery;
};
export declare namespace renewAcceptingSaveOffer {
  type Params = { offerId: string; customerId: string };
  type Row = { ok: 1 };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "billing_account" | "created_at" | "currency" | "customer_id" | "founder_call_shown" | "id" | "monthly_amount" | "offer_type" | "org_id" | "outcome" | "reason" | "subscription_id"; table: "cancel_attempts" | "cancel_save_offers" };
    "23503": { constraint: "cancel_attempts_offer_id_fkey" | "cancel_attempts_org_id_fkey" | "cancel_save_offers_credit_grant_id_fkey" | "cancel_save_offers_org_id_fkey"; table: "cancel_attempts" | "cancel_save_offers" | "orgs" | "usage_credit_grants" };
    "23505": { constraint: "cancel_attempts_pkey" | "cancel_save_offers_one_accept_per_customer_idx" | "cancel_save_offers_pkey"; table: "cancel_attempts" | "cancel_save_offers" };
    "23514": { constraint: "cancel_attempts_check" | "cancel_save_offers_accepted_check" | "cancel_save_offers_check" | "cancel_save_offers_credits_check" | "cancel_save_offers_duration_months_check" | "cancel_save_offers_offer_type_check" | "cancel_save_offers_outcome_check" | "cancel_save_offers_percent_off_check" | "cancel_save_offers_type_fields_check"; table: "cancel_attempts" | "cancel_save_offers" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "ok"; decode(value: string): 1 }] } }
}

export const reserveOfferedSaveOffer = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.cancel_save_offers\nSET outcome = 'accepting', responded_at = now()\nWHERE id = :offerId::uuid AND customer_id = :customerId AND outcome = 'offered'\n",
  params: ["offerId","customerId"],
  cardinality: "none",
  text: "UPDATE public.cancel_save_offers\nSET outcome = 'accepting', responded_at = now()\nWHERE id = $1::uuid AND customer_id = $2 AND outcome = 'offered'",
  order: ["offerId","customerId"],
  marks: [[92,94],[119,121]],
  inputs: {"offerId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/utils/billing_queries/cancel/reserve_offered_save_offer.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<reserveOfferedSaveOffer.Params, reserveOfferedSaveOffer.Row, "none", "postgres", reserveOfferedSaveOffer.QueryError> & QueryColumns<reserveOfferedSaveOffer.Row> & {
  readonly source: string;
  readonly "~standard": reserveOfferedSaveOffer.StandardQuery;
};
export declare namespace reserveOfferedSaveOffer {
  type Params = { offerId: string; customerId: string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "billing_account" | "created_at" | "currency" | "customer_id" | "founder_call_shown" | "id" | "monthly_amount" | "offer_type" | "org_id" | "outcome" | "reason" | "subscription_id"; table: "cancel_attempts" | "cancel_save_offers" };
    "23503": { constraint: "cancel_attempts_offer_id_fkey" | "cancel_attempts_org_id_fkey" | "cancel_save_offers_credit_grant_id_fkey" | "cancel_save_offers_org_id_fkey"; table: "cancel_attempts" | "cancel_save_offers" | "orgs" | "usage_credit_grants" };
    "23505": { constraint: "cancel_attempts_pkey" | "cancel_save_offers_one_accept_per_customer_idx" | "cancel_save_offers_pkey"; table: "cancel_attempts" | "cancel_save_offers" };
    "23514": { constraint: "cancel_attempts_check" | "cancel_save_offers_accepted_check" | "cancel_save_offers_check" | "cancel_save_offers_credits_check" | "cancel_save_offers_duration_months_check" | "cancel_save_offers_offer_type_check" | "cancel_save_offers_outcome_check" | "cancel_save_offers_percent_off_check" | "cancel_save_offers_type_fields_check"; table: "cancel_attempts" | "cancel_save_offers" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const reserveTrialScheduleRecovery = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH recovery AS (\n  INSERT INTO public.trial_schedule_recovery (customer_id, attempt_id, billing_account)\n  VALUES (:customerId, :attemptId::uuid, :billingAccount)\n  ON CONFLICT (customer_id) DO NOTHING\n  RETURNING customer_id\n)\nSELECT customer_id, public.wake_sync_trial_plan_schedule(customer_id, NULL) FROM recovery\n",
  params: ["customerId","attemptId","billingAccount"],
  cardinality: "maybeOne",
  text: "WITH recovery AS (\n  INSERT INTO public.trial_schedule_recovery (customer_id, attempt_id, billing_account)\n  VALUES ($1, $2::uuid, $3)\n  ON CONFLICT (customer_id) DO NOTHING\n  RETURNING customer_id\n)\nSELECT customer_id, public.wake_sync_trial_plan_schedule(customer_id, NULL) FROM recovery",
  order: ["customerId","attemptId","billingAccount"],
  marks: [[117,119],[121,123],[131,133]],
  inputs: {"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"attemptId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"billingAccount":{"type":{"kind":"enum","type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"values":[{"value":"ee"},{"value":"us"}]},"kind":"text","nullable":false}},
  columns: [["customer_id","text"],["wake_sync_trial_plan_schedule","text"]],
  row: (v) => ({ "customer_id": v[0], "wake_sync_trial_plan_schedule": v[1] }),
  outer: {"writes":true},
  source: "backend/functions/_backend/utils/billing_queries/stripe/reserve_trial_schedule_recovery.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<reserveTrialScheduleRecovery.Params, reserveTrialScheduleRecovery.Row, "maybeOne", "postgres", reserveTrialScheduleRecovery.QueryError> & QueryColumns<reserveTrialScheduleRecovery.Row> & {
  readonly source: string;
  readonly "~standard": reserveTrialScheduleRecovery.StandardQuery;
};
export declare namespace reserveTrialScheduleRecovery {
  type Params = { customerId: string; attemptId: string; billingAccount: "ee" | "us" };
  type Row = { customer_id: string; wake_sync_trial_plan_schedule: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "customer_id"; decode(value: string): string }, { readonly name: "wake_sync_trial_plan_schedule"; decode(value: string): string }] } }
}

export const reuseCancelSaveOffer = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.cancel_save_offers\nSET reason = :reason, monthly_amount = :monthlyAmount, currency = :currency, credits = :credits::nullable(numeric)\nWHERE id = (\n  SELECT id FROM public.cancel_save_offers\n  WHERE customer_id = :customerId AND subscription_id = :subscriptionId AND outcome = 'offered' AND offer_type = :offerType\n    AND COALESCE(coupon_id, '') = COALESCE(:couponId::nullable(text), '')\n    AND created_at > now() - make_interval(hours => :reuseHours::int)\n  ORDER BY created_at DESC LIMIT 1\n)\n  AND outcome = 'offered'\nRETURNING id::text, subscription_id, reason, offer_type, monthly_amount, currency, coupon_id, percent_off, duration_months, credits\n",
  params: ["reason","monthlyAmount","currency","credits","customerId","subscriptionId","offerType","couponId","reuseHours"],
  cardinality: "maybeOne",
  text: "UPDATE public.cancel_save_offers\nSET reason = $1, monthly_amount = $2, currency = $3, credits = $4::numeric\nWHERE id = (\n  SELECT id FROM public.cancel_save_offers\n  WHERE customer_id = $5 AND subscription_id = $6 AND outcome = 'offered' AND offer_type = $7\n    AND COALESCE(coupon_id, '') = COALESCE($8::text, '')\n    AND created_at > now() - make_interval(hours => $9::int)\n  ORDER BY created_at DESC LIMIT 1\n)\n  AND outcome = 'offered'\nRETURNING id::text, subscription_id, reason, offer_type, monthly_amount, currency, coupon_id, percent_off, duration_months, credits",
  order: ["reason","monthlyAmount","currency","credits","customerId","subscriptionId","offerType","couponId","reuseHours"],
  marks: [[46,48],[67,69],[82,84],[96,98],[186,188],[211,213],[255,257],[301,303],[367,369]],
  inputs: {"reason":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"monthlyAmount":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"currency":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"credits":{"type":{"kind":"decimal","min_scale":0,"max_scale":16383,"exclusive_min":"-1e131072","exclusive_max":"1e131072","infinity":true,"nan":true,"label":"numeric"},"kind":"decimal","nullable":true},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"subscriptionId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"offerType":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"couponId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"reuseHours":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false}},
  columns: [["id","text"],["subscription_id","text"],["reason","text"],["offer_type","text"],["monthly_amount","int8"],["currency","text"],["coupon_id","text"],["percent_off","int"],["duration_months","int"],["credits","decimal"]],
  readers: { int: reylo.readNumber, int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "subscription_id": v[1], "reason": v[2], "offer_type": v[3], "monthly_amount": v[4], "currency": v[5], "coupon_id": v[6], "percent_off": v[7], "duration_months": v[8], "credits": v[9] }),
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  source: "backend/functions/_backend/utils/billing_queries/cancel/reuse_cancel_save_offer.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<reuseCancelSaveOffer.Params, reuseCancelSaveOffer.Row, "maybeOne", "postgres", reuseCancelSaveOffer.QueryError> & QueryColumns<reuseCancelSaveOffer.Row> & {
  readonly source: string;
  readonly "~standard": reuseCancelSaveOffer.StandardQuery;
};
export declare namespace reuseCancelSaveOffer {
  type Params = { reason: string; monthlyAmount: number | bigint | string; currency: string; credits?: string | null; customerId: string; subscriptionId: string; offerType: string; couponId?: string | null; reuseHours: number };
  type Row = { id: string; subscription_id: string; reason: string; offer_type: "discount" | "credits"; monthly_amount: bigint; currency: string; coupon_id: string | null; percent_off: number | null; duration_months: number | null; credits: string | null };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "billing_account" | "created_at" | "currency" | "customer_id" | "founder_call_shown" | "id" | "monthly_amount" | "offer_type" | "org_id" | "outcome" | "reason" | "subscription_id"; table: "cancel_attempts" | "cancel_save_offers" };
    "23503": { constraint: "cancel_attempts_offer_id_fkey" | "cancel_attempts_org_id_fkey" | "cancel_save_offers_credit_grant_id_fkey" | "cancel_save_offers_org_id_fkey"; table: "cancel_attempts" | "cancel_save_offers" | "orgs" | "usage_credit_grants" };
    "23505": { constraint: "cancel_attempts_pkey" | "cancel_save_offers_one_accept_per_customer_idx" | "cancel_save_offers_pkey"; table: "cancel_attempts" | "cancel_save_offers" };
    "23514": { constraint: "cancel_attempts_check" | "cancel_save_offers_accepted_check" | "cancel_save_offers_check" | "cancel_save_offers_credits_check" | "cancel_save_offers_duration_months_check" | "cancel_save_offers_offer_type_check" | "cancel_save_offers_outcome_check" | "cancel_save_offers_percent_off_check" | "cancel_save_offers_type_fields_check"; table: "cancel_attempts" | "cancel_save_offers" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "subscription_id"; decode(value: string): string }, { readonly name: "reason"; decode(value: string): string }, { readonly name: "offer_type"; decode(value: string): "discount" | "credits" }, { readonly name: "monthly_amount"; decode(value: string): bigint }, { readonly name: "currency"; decode(value: string): string }, { readonly name: "coupon_id"; decode(value: string): string }, { readonly name: "percent_off"; decode(value: string): number }, { readonly name: "duration_months"; decode(value: string): number }, { readonly name: "credits"; decode(value: string): string }] } }
}

export const saveTrialRecoveryPurgeCursor = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.trial_schedule_recovery\nSET activation = jsonb_set(activation, '{purgedThrough}', to_jsonb(:cursor::text))\nWHERE customer_id = :customerId AND activation->>'scheduleId' = :scheduleId\n  AND (activation ? 'purgeAfter') = :hasPurgeAfter::boolean\nRETURNING customer_id\n",
  params: ["cursor","customerId","scheduleId","hasPurgeAfter"],
  cardinality: "maybeOne",
  text: "UPDATE public.trial_schedule_recovery\nSET activation = jsonb_set(activation, '{purgedThrough}', to_jsonb($1::text))\nWHERE customer_id = $2 AND activation->>'scheduleId' = $3\n  AND (activation ? 'purgeAfter') = $4::boolean\nRETURNING customer_id",
  order: ["cursor","customerId","scheduleId","hasPurgeAfter"],
  marks: [[105,107],[136,138],[171,173],[210,212]],
  inputs: {"cursor":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"scheduleId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"hasPurgeAfter":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false}},
  columns: [["customer_id","text"]],
  row: (v) => ({ "customer_id": v[0] }),
  source: "backend/functions/_backend/utils/billing_queries/stripe/save_trial_recovery_purge_cursor.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<saveTrialRecoveryPurgeCursor.Params, saveTrialRecoveryPurgeCursor.Row, "maybeOne", "postgres", saveTrialRecoveryPurgeCursor.QueryError> & QueryColumns<saveTrialRecoveryPurgeCursor.Row> & {
  readonly source: string;
  readonly "~standard": saveTrialRecoveryPurgeCursor.StandardQuery;
};
export declare namespace saveTrialRecoveryPurgeCursor {
  type Params = { cursor: string; customerId: string; scheduleId: string; hasPurgeAfter: boolean };
  type Row = { customer_id: string };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "attempt_id" | "billing_account" | "customer_id" | "retry_at" | "verify_empty_after"; table: "trial_schedule_recovery" };
    "23505": { constraint: "trial_schedule_recovery_pkey"; table: "trial_schedule_recovery" };
    "23514": { constraint: "trial_schedule_recovery_billing_account_check"; table: "trial_schedule_recovery" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "customer_id"; decode(value: string): string }] } }
}

export const scheduleTrialRecoverySecondPurge = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.trial_schedule_recovery\nSET activation = (activation - 'purgedThrough') || jsonb_build_object('purgeAfter', :purgeAfter::bigint),\n    retry_at = pg_catalog.now() + interval '90 seconds'\nWHERE customer_id = :customerId AND activation->>'scheduleId' = :scheduleId\n",
  params: ["purgeAfter","customerId","scheduleId"],
  cardinality: "none",
  text: "UPDATE public.trial_schedule_recovery\nSET activation = (activation - 'purgedThrough') || jsonb_build_object('purgeAfter', $1::bigint),\n    retry_at = pg_catalog.now() + interval '90 seconds'\nWHERE customer_id = $2 AND activation->>'scheduleId' = $3",
  order: ["purgeAfter","customerId","scheduleId"],
  marks: [[122,124],[211,213],[246,248]],
  inputs: {"purgeAfter":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"scheduleId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/utils/billing_queries/stripe/schedule_trial_recovery_second_purge.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<scheduleTrialRecoverySecondPurge.Params, scheduleTrialRecoverySecondPurge.Row, "none", "postgres", scheduleTrialRecoverySecondPurge.QueryError> & QueryColumns<scheduleTrialRecoverySecondPurge.Row> & {
  readonly source: string;
  readonly "~standard": scheduleTrialRecoverySecondPurge.StandardQuery;
};
export declare namespace scheduleTrialRecoverySecondPurge {
  type Params = { purgeAfter: number | bigint | string; customerId: string; scheduleId: string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "attempt_id" | "billing_account" | "customer_id" | "retry_at" | "verify_empty_after"; table: "trial_schedule_recovery" };
    "23505": { constraint: "trial_schedule_recovery_pkey"; table: "trial_schedule_recovery" };
    "23514": { constraint: "trial_schedule_recovery_billing_account_check"; table: "trial_schedule_recovery" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const seedAppOnboardingRows = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.app_onboarding (app_id)\nSELECT app_id FROM public.apps\nWHERE app_id = ANY(:appIds::varchar[])\nON CONFLICT (app_id) DO NOTHING\n",
  params: ["appIds"],
  cardinality: "none",
  text: "INSERT INTO public.app_onboarding (app_id)\nSELECT app_id FROM public.apps\nWHERE app_id = ANY($1::varchar[])\nON CONFLICT (app_id) DO NOTHING",
  order: ["appIds"],
  marks: [[93,95]],
  inputs: {"appIds":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"nullable":true},"label":"_varchar"},"kind":"text[]","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/utils/billing_queries/onboarding/seed_app_onboarding_rows.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<seedAppOnboardingRows.Params, seedAppOnboardingRows.Row, "none", "postgres", seedAppOnboardingRows.QueryError> & QueryColumns<seedAppOnboardingRows.Row> & {
  readonly source: string;
  readonly "~standard": seedAppOnboardingRows.StandardQuery;
};
export declare namespace seedAppOnboardingRows {
  type Params = { appIds: string[] };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const setOnboardingRefreshTimeouts = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT\n  pg_catalog.set_config('statement_timeout', '35s', true) AS statement_timeout,\n  pg_catalog.set_config('lock_timeout', '5s', true) AS lock_timeout,\n  pg_catalog.set_config('TimeZone', 'UTC', true) AS timezone\n",
  params: [],
  cardinality: "one",
  text: "SELECT\n  pg_catalog.set_config('statement_timeout', '35s', true) AS statement_timeout,\n  pg_catalog.set_config('lock_timeout', '5s', true) AS lock_timeout,\n  pg_catalog.set_config('TimeZone', 'UTC', true) AS timezone",
  order: [],
  marks: [],
  inputs: {},
  columns: [["statement_timeout","text"],["lock_timeout","text"],["timezone","text"]],
  row: (v) => ({ "statement_timeout": v[0], "lock_timeout": v[1], "timezone": v[2] }),
  outer: {},
  source: "backend/functions/_backend/utils/billing_queries/onboarding/set_onboarding_refresh_timeouts.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<setOnboardingRefreshTimeouts.Params, setOnboardingRefreshTimeouts.Row, "one", "postgres", setOnboardingRefreshTimeouts.QueryError> & QueryColumns<setOnboardingRefreshTimeouts.Row> & {
  readonly source: string;
  readonly "~standard": setOnboardingRefreshTimeouts.StandardQuery;
};
export declare namespace setOnboardingRefreshTimeouts {
  type Params = Record<string, never>;
  type Row = { statement_timeout: string | null; lock_timeout: string | null; timezone: string | null };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "statement_timeout"; decode(value: string): string }, { readonly name: "lock_timeout"; decode(value: string): string }, { readonly name: "timezone"; decode(value: string): string }] } }
}

export const setOnboardingTodoRefreshTimeouts = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT\n  pg_catalog.set_config('statement_timeout', '8s', true) AS statement_timeout,\n  pg_catalog.set_config('lock_timeout', '5s', true) AS lock_timeout\n",
  params: [],
  cardinality: "one",
  text: "SELECT\n  pg_catalog.set_config('statement_timeout', '8s', true) AS statement_timeout,\n  pg_catalog.set_config('lock_timeout', '5s', true) AS lock_timeout",
  order: [],
  marks: [],
  inputs: {},
  columns: [["statement_timeout","text"],["lock_timeout","text"]],
  row: (v) => ({ "statement_timeout": v[0], "lock_timeout": v[1] }),
  outer: {},
  source: "backend/functions/_backend/utils/billing_queries/onboarding/set_onboarding_todo_refresh_timeouts.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<setOnboardingTodoRefreshTimeouts.Params, setOnboardingTodoRefreshTimeouts.Row, "one", "postgres", setOnboardingTodoRefreshTimeouts.QueryError> & QueryColumns<setOnboardingTodoRefreshTimeouts.Row> & {
  readonly source: string;
  readonly "~standard": setOnboardingTodoRefreshTimeouts.StandardQuery;
};
export declare namespace setOnboardingTodoRefreshTimeouts {
  type Params = Record<string, never>;
  type Row = { statement_timeout: string | null; lock_timeout: string | null };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "statement_timeout"; decode(value: string): string }, { readonly name: "lock_timeout"; decode(value: string): string }] } }
}

export const setStripeInfoProduct = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.stripe_info SET product_id = :productId WHERE customer_id = :customerId\n",
  params: ["productId","customerId"],
  cardinality: "none",
  text: "UPDATE public.stripe_info SET product_id = $1 WHERE customer_id = $2",
  order: ["productId","customerId"],
  marks: [[43,45],[66,68]],
  inputs: {"productId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/utils/billing_queries/stripe/set_stripe_info_product.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<setStripeInfoProduct.Params, setStripeInfoProduct.Row, "none", "postgres", setStripeInfoProduct.QueryError> & QueryColumns<setStripeInfoProduct.Row> & {
  readonly source: string;
  readonly "~standard": setStripeInfoProduct.StandardQuery;
};
export declare namespace setStripeInfoProduct {
  type Params = { productId: string; customerId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const topUpUsageCreditsAuto = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT * FROM public.top_up_usage_credits(\n  p_org_id => :orgId::uuid,\n  p_amount => :amount,\n  p_source => :source,\n  p_notes => :notes,\n  p_source_ref => :sourceRef::jsonb\n)\n",
  params: ["orgId","amount","source","notes","sourceRef"],
  cardinality: "many",
  text: "SELECT * FROM public.top_up_usage_credits(\n  p_org_id => $1::uuid,\n  p_amount => $2,\n  p_source => $3,\n  p_notes => $4,\n  p_source_ref => $5::jsonb\n)",
  order: ["orgId","amount","source","notes","sourceRef"],
  marks: [[57,59],[81,83],[99,101],[116,118],[138,140]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"amount":{"type":{"kind":"decimal","min_scale":0,"max_scale":16383,"exclusive_min":"-1e131072","exclusive_max":"1e131072","infinity":true,"nan":true,"label":"numeric"},"kind":"decimal","nullable":false},"source":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"notes":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"sourceRef":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false}},
  columns: [["grant_id","text"],["transaction_id","int8"],["available_credits","decimal"],["total_credits","decimal"],["next_expiration","timestamptz"]],
  readers: { int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "grant_id": v[0], "transaction_id": v[1], "available_credits": v[2], "total_credits": v[3], "next_expiration": v[4] }),
  jsonWriter: reylo.jsonWriter,
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  outer: {},
  source: "backend/functions/_backend/utils/billing_queries/credits/top_up_usage_credits_auto.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<topUpUsageCreditsAuto.Params, topUpUsageCreditsAuto.Row, "many", "postgres", topUpUsageCreditsAuto.QueryError> & QueryColumns<topUpUsageCreditsAuto.Row> & {
  readonly source: string;
  readonly "~standard": topUpUsageCreditsAuto.StandardQuery;
};
export declare namespace topUpUsageCreditsAuto {
  type Params = { orgId: string; amount: string; source: string; notes: string; sourceRef: JsonInput };
  type Row = { grant_id: string | null; transaction_id: bigint | null; available_credits: string | null; total_credits: string | null; next_expiration: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "grant_id"; decode(value: string): string }, { readonly name: "transaction_id"; decode(value: string): bigint }, { readonly name: "available_credits"; decode(value: string): string }, { readonly name: "total_credits"; decode(value: string): string }, { readonly name: "next_expiration"; decode(value: string): string }] } }
}

export const tryClaimCreditAutoTopUp = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT * FROM public.try_claim_credit_auto_top_up(p_org_id => :orgId::uuid)\n",
  params: ["orgId"],
  cardinality: "many",
  text: "SELECT * FROM public.try_claim_credit_auto_top_up(p_org_id => $1::uuid)",
  order: ["orgId"],
  marks: [[62,64]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["claimed","bool"],["auto_top_up_enabled","bool"],["auto_top_up_threshold","decimal"],["customer_id","text"],["available_credits","decimal"],["claim_id","text"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "claimed": v[0], "auto_top_up_enabled": v[1], "auto_top_up_threshold": v[2], "customer_id": v[3], "available_credits": v[4], "claim_id": v[5] }),
  outer: {},
  source: "backend/functions/_backend/utils/billing_queries/credits/try_claim_credit_auto_top_up.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<tryClaimCreditAutoTopUp.Params, tryClaimCreditAutoTopUp.Row, "many", "postgres", tryClaimCreditAutoTopUp.QueryError> & QueryColumns<tryClaimCreditAutoTopUp.Row> & {
  readonly source: string;
  readonly "~standard": tryClaimCreditAutoTopUp.StandardQuery;
};
export declare namespace tryClaimCreditAutoTopUp {
  type Params = { orgId: string };
  type Row = { claimed: boolean | null; auto_top_up_enabled: boolean | null; auto_top_up_threshold: string | null; customer_id: string | null; available_credits: string | null; claim_id: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "claimed"; decode(value: string): boolean }, { readonly name: "auto_top_up_enabled"; decode(value: string): boolean }, { readonly name: "auto_top_up_threshold"; decode(value: string): string }, { readonly name: "customer_id"; decode(value: string): string }, { readonly name: "available_credits"; decode(value: string): string }, { readonly name: "claim_id"; decode(value: string): string }] } }
}

export const tryCompletePendingAppOnboarding = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.try_complete_pending_onboarding_if_setup_done(:appId)\n",
  params: ["appId"],
  cardinality: "one",
  value: true,
  text: "SELECT public.try_complete_pending_onboarding_if_setup_done($1)",
  order: ["appId"],
  marks: [[60,62]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false}},
  columns: [["try_complete_pending_onboarding_if_setup_done","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "try_complete_pending_onboarding_if_setup_done": v[0] }),
  outer: {},
  source: "backend/functions/_backend/utils/billing_queries/onboarding/try_complete_pending_app_onboarding.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<tryCompletePendingAppOnboarding.Params, tryCompletePendingAppOnboarding.Row, "one", "postgres", tryCompletePendingAppOnboarding.QueryError> & QueryColumns<tryCompletePendingAppOnboarding.Row> & {
  readonly source: string;
  readonly "~standard": tryCompletePendingAppOnboarding.StandardQuery;
};
export declare namespace tryCompletePendingAppOnboarding {
  type Params = { appId: string };
  type Row = boolean | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "try_complete_pending_onboarding_if_setup_done"; decode(value: string): boolean }] } }
}

export const tryCompletePendingAppOnboardingBatch = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.try_complete_pending_onboarding_if_setup_done(changed.app_id)\nFROM pg_catalog.unnest(:appIds::varchar[]) AS changed(app_id)\n",
  params: ["appIds"],
  cardinality: "many",
  value: true,
  text: "SELECT public.try_complete_pending_onboarding_if_setup_done(changed.app_id)\nFROM pg_catalog.unnest($1::varchar[]) AS changed(app_id)",
  order: ["appIds"],
  marks: [[99,101]],
  inputs: {"appIds":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"nullable":true},"label":"_varchar"},"kind":"text[]","nullable":false}},
  columns: [["try_complete_pending_onboarding_if_setup_done","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "try_complete_pending_onboarding_if_setup_done": v[0] }),
  outer: {},
  source: "backend/functions/_backend/utils/billing_queries/onboarding/try_complete_pending_app_onboarding_batch.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<tryCompletePendingAppOnboardingBatch.Params, tryCompletePendingAppOnboardingBatch.Row, "many", "postgres", tryCompletePendingAppOnboardingBatch.QueryError> & QueryColumns<tryCompletePendingAppOnboardingBatch.Row> & {
  readonly source: string;
  readonly "~standard": tryCompletePendingAppOnboardingBatch.StandardQuery;
};
export declare namespace tryCompletePendingAppOnboardingBatch {
  type Params = { appIds: string[] };
  type Row = boolean | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "try_complete_pending_onboarding_if_setup_done"; decode(value: string): boolean }] } }
}

export const updateAppOnboarding = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.apps\nSET onboarding = :onboarding::jsonb, updated_at = now()\nWHERE app_id = :appId\n",
  params: ["onboarding","appId"],
  cardinality: "none",
  text: "UPDATE public.apps\nSET onboarding = $1::jsonb, updated_at = now()\nWHERE app_id = $2",
  order: ["onboarding","appId"],
  marks: [[36,38],[81,83]],
  inputs: {"onboarding":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false},"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  jsonWriter: reylo.jsonWriter,
  source: "backend/functions/_backend/utils/billing_queries/onboarding/update_app_onboarding.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<updateAppOnboarding.Params, updateAppOnboarding.Row, "none", "postgres", updateAppOnboarding.QueryError> & QueryColumns<updateAppOnboarding.Row> & {
  readonly source: string;
  readonly "~standard": updateAppOnboarding.StandardQuery;
};
export declare namespace updateAppOnboarding {
  type Params = {
    /**
     * Feature ledger plus setup source.
     * Shape: {"refreshed_at": iso, "features": {...}, "setup": {
     * "todo_list_version": positive integer (default 2),
     * "source": manual|cli|mcp|ai,
     * "outcome": in_progress|completed|skipped|switched_to_manual,
     * "steps": {step_id: {"status": done|skipped, "at": iso}}}} for v1-v3.
     * Version 1 starts with add_app; version 2 starts with login_cli_mcp.
     * Version 3 has seven flat goals. Version 4 has independent paths.
     * OTA v1 uses setup.ota_todo_list_version="1" and setup.steps.ota.
     * Builder v1 uses setup.builder_todo_list_version="1" and
     * setup.steps.builder.ios/android. Each path is present only when assigned.
     * Manual is the default when setup.source is missing.
     */
    onboarding: JsonInput;
    appId: string;
  };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const updateOrgAutoTopUpSettings = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.orgs\nSET auto_top_up_enabled = :enabled, auto_top_up_threshold = :threshold\nWHERE id = :orgId::uuid\n",
  params: ["enabled","threshold","orgId"],
  cardinality: "none",
  text: "UPDATE public.orgs\nSET auto_top_up_enabled = $1, auto_top_up_threshold = $2\nWHERE id = $3::uuid",
  order: ["enabled","threshold","orgId"],
  marks: [[45,47],[73,75],[87,89]],
  inputs: {"enabled":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"threshold":{"type":{"kind":"decimal","precision":18,"min_scale":6,"max_scale":6,"nan":true,"label":"numeric"},"kind":"decimal","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  source: "backend/functions/_backend/utils/billing_queries/credits/update_org_auto_top_up_settings.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<updateOrgAutoTopUpSettings.Params, updateOrgAutoTopUpSettings.Row, "none", "postgres", updateOrgAutoTopUpSettings.QueryError> & QueryColumns<updateOrgAutoTopUpSettings.Row> & {
  readonly source: string;
  readonly "~standard": updateOrgAutoTopUpSettings.StandardQuery;
};
export declare namespace updateOrgAutoTopUpSettings {
  type Params = {
    /** When true, the plan-check cron charges the saved card if available credits fall below auto_top_up_threshold. Default false. */
    enabled: boolean;
    /** Credit balance (USD/credits, 1:1) that triggers an automatic top-up of this same amount. Minimum 10. */
    threshold: string;
    orgId: string;
  };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const updateOrgAutoTopUpSettingsWithLimit = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.orgs\nSET auto_top_up_enabled = :enabled, auto_top_up_threshold = :threshold, auto_top_up_monthly_limit = :monthlyLimit\nWHERE id = :orgId::uuid\n",
  params: ["enabled","threshold","monthlyLimit","orgId"],
  cardinality: "none",
  text: "UPDATE public.orgs\nSET auto_top_up_enabled = $1, auto_top_up_threshold = $2, auto_top_up_monthly_limit = $3\nWHERE id = $4::uuid",
  order: ["enabled","threshold","monthlyLimit","orgId"],
  marks: [[45,47],[73,75],[105,107],[119,121]],
  inputs: {"enabled":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"threshold":{"type":{"kind":"decimal","precision":18,"min_scale":6,"max_scale":6,"nan":true,"label":"numeric"},"kind":"decimal","nullable":false},"monthlyLimit":{"type":{"kind":"decimal","precision":18,"min_scale":6,"max_scale":6,"nan":true,"label":"numeric"},"kind":"decimal","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  source: "backend/functions/_backend/utils/billing_queries/credits/update_org_auto_top_up_settings_with_limit.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<updateOrgAutoTopUpSettingsWithLimit.Params, updateOrgAutoTopUpSettingsWithLimit.Row, "none", "postgres", updateOrgAutoTopUpSettingsWithLimit.QueryError> & QueryColumns<updateOrgAutoTopUpSettingsWithLimit.Row> & {
  readonly source: string;
  readonly "~standard": updateOrgAutoTopUpSettingsWithLimit.StandardQuery;
};
export declare namespace updateOrgAutoTopUpSettingsWithLimit {
  type Params = {
    /** When true, the plan-check cron charges the saved card if available credits fall below auto_top_up_threshold. Default false. */
    enabled: boolean;
    /** Credit balance (USD/credits, 1:1) that triggers an automatic top-up of this same amount. Minimum 10. */
    threshold: string;
    /** Maximum credits (USD, 1:1) that auto top-up may buy per calendar month (UTC). 0 means no limit; otherwise it must be at least auto_top_up_threshold. Auto top-up stops once the next charge would exceed it. */
    monthlyLimit: string;
    orgId: string;
  };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const updateStripeInfoBillingProfile = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.stripe_info\nSET customer_country = :customerCountry::nullable(text),\n    billing_address = :billingAddress::nullable(jsonb),\n    billing_currency = :billingCurrency::nullable(text)\nWHERE customer_id = :customerId AND billing_account = :billingAccount\nRETURNING customer_id\n",
  params: ["customerCountry","billingAddress","billingCurrency","customerId","billingAccount"],
  cardinality: "maybeOne",
  text: "UPDATE public.stripe_info\nSET customer_country = $1::text,\n    billing_address = $2::jsonb,\n    billing_currency = $3::text\nWHERE customer_id = $4 AND billing_account = $5\nRETURNING customer_id",
  order: ["customerCountry","billingAddress","billingCurrency","customerId","billingAccount"],
  marks: [[49,51],[81,83],[115,117],[144,146],[169,171]],
  inputs: {"customerCountry":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"billingAddress":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":true},"billingCurrency":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"billingAccount":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["customer_id","text"]],
  row: (v) => ({ "customer_id": v[0] }),
  jsonWriter: reylo.jsonWriter,
  source: "backend/functions/_backend/utils/billing_queries/billing/update_stripe_info_billing_profile.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<updateStripeInfoBillingProfile.Params, updateStripeInfoBillingProfile.Row, "maybeOne", "postgres", updateStripeInfoBillingProfile.QueryError> & QueryColumns<updateStripeInfoBillingProfile.Row> & {
  readonly source: string;
  readonly "~standard": updateStripeInfoBillingProfile.StandardQuery;
};
export declare namespace updateStripeInfoBillingProfile {
  type Params = {
    /** Latest ISO 3166-1 alpha-2 billing country code synced from the Stripe customer profile. */
    customerCountry?: string | null;
    /** Current Stripe customer billing address, synchronized on billing edits and customer webhooks. */
    billingAddress?: JsonInput;
    /** Selected billing currency, or Stripe default when unset. Active subscriptions keep their existing currency until they end. */
    billingCurrency?: string | null;
    customerId: string;
    billingAccount: string;
  };
  type Row = { customer_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "customer_id"; decode(value: string): string }] } }
}

export const updateStripeInfoCustomerCountry = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.stripe_info\nSET customer_country = :customerCountry::nullable(text)\nWHERE customer_id = :customerId\nRETURNING 1 AS ok\n",
  params: ["customerCountry","customerId"],
  cardinality: "maybeOne",
  text: "UPDATE public.stripe_info\nSET customer_country = $1::text\nWHERE customer_id = $2\nRETURNING 1 AS ok",
  order: ["customerCountry","customerId"],
  marks: [[49,51],[78,80]],
  inputs: {"customerCountry":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["ok","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "ok": v[0] }),
  source: "backend/functions/_backend/utils/billing_queries/stripe/update_stripe_info_customer_country.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<updateStripeInfoCustomerCountry.Params, updateStripeInfoCustomerCountry.Row, "maybeOne", "postgres", updateStripeInfoCustomerCountry.QueryError> & QueryColumns<updateStripeInfoCustomerCountry.Row> & {
  readonly source: string;
  readonly "~standard": updateStripeInfoCustomerCountry.StandardQuery;
};
export declare namespace updateStripeInfoCustomerCountry {
  type Params = {
    /** Latest ISO 3166-1 alpha-2 billing country code synced from the Stripe customer profile. */
    customerCountry?: string | null;
    customerId: string;
  };
  type Row = { ok: 1 };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "ok"; decode(value: string): 1 }] } }
}

export const updateStripeInfoExceededFlags = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT\n    :mauExceeded::boolean AS mau_exceeded,\n    :storageExceeded::boolean AS storage_exceeded,\n    :bandwidthExceeded::boolean AS bandwidth_exceeded,\n    :buildTimeExceeded::boolean AS build_time_exceeded,\n    :terminalTimeExceeded::nullable(boolean) AS terminal_time_exceeded\n)\nUPDATE public.stripe_info AS si\nSET mau_exceeded = input.mau_exceeded,\n    storage_exceeded = input.storage_exceeded,\n    bandwidth_exceeded = input.bandwidth_exceeded,\n    build_time_exceeded = input.build_time_exceeded,\n    terminal_time_exceeded = COALESCE(input.terminal_time_exceeded, si.terminal_time_exceeded)\nFROM input\nWHERE si.customer_id = :customerId\n  AND ROW(si.mau_exceeded, si.storage_exceeded, si.bandwidth_exceeded, si.build_time_exceeded, si.terminal_time_exceeded)\n    IS DISTINCT FROM ROW(input.mau_exceeded, input.storage_exceeded, input.bandwidth_exceeded, input.build_time_exceeded, COALESCE(input.terminal_time_exceeded, si.terminal_time_exceeded))\n",
  params: ["mauExceeded","storageExceeded","bandwidthExceeded","buildTimeExceeded","terminalTimeExceeded","customerId"],
  cardinality: "none",
  text: "WITH input AS (\n  SELECT\n    $1::boolean AS mau_exceeded,\n    $2::boolean AS storage_exceeded,\n    $3::boolean AS bandwidth_exceeded,\n    $4::boolean AS build_time_exceeded,\n    $5::boolean AS terminal_time_exceeded\n)\nUPDATE public.stripe_info AS si\nSET mau_exceeded = input.mau_exceeded,\n    storage_exceeded = input.storage_exceeded,\n    bandwidth_exceeded = input.bandwidth_exceeded,\n    build_time_exceeded = input.build_time_exceeded,\n    terminal_time_exceeded = COALESCE(input.terminal_time_exceeded, si.terminal_time_exceeded)\nFROM input\nWHERE si.customer_id = $6\n  AND ROW(si.mau_exceeded, si.storage_exceeded, si.bandwidth_exceeded, si.build_time_exceeded, si.terminal_time_exceeded)\n    IS DISTINCT FROM ROW(input.mau_exceeded, input.storage_exceeded, input.bandwidth_exceeded, input.build_time_exceeded, COALESCE(input.terminal_time_exceeded, si.terminal_time_exceeded))",
  order: ["mauExceeded","storageExceeded","bandwidthExceeded","buildTimeExceeded","terminalTimeExceeded","customerId"],
  marks: [[29,31],[62,64],[99,101],[138,140],[178,180],[569,571]],
  inputs: {"mauExceeded":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"storageExceeded":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"bandwidthExceeded":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"buildTimeExceeded":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"terminalTimeExceeded":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":true},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/utils/billing_queries/plans/update_stripe_info_exceeded_flags.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<updateStripeInfoExceededFlags.Params, updateStripeInfoExceededFlags.Row, "none", "postgres", updateStripeInfoExceededFlags.QueryError> & QueryColumns<updateStripeInfoExceededFlags.Row> & {
  readonly source: string;
  readonly "~standard": updateStripeInfoExceededFlags.StandardQuery;
};
export declare namespace updateStripeInfoExceededFlags {
  type Params = { mauExceeded: boolean; storageExceeded: boolean; bandwidthExceeded: boolean; buildTimeExceeded: boolean; terminalTimeExceeded?: boolean | null; customerId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const updateStripeInfoFinalIsGoodPlan = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :isGoodPlan::boolean AS is_good_plan\n)\nUPDATE public.stripe_info AS si\nSET is_good_plan = input.is_good_plan\nFROM input\nWHERE si.customer_id = :customerId\n  AND si.product_id IS NOT DISTINCT FROM :productId::nullable(text)\n  AND si.price_id IS NOT DISTINCT FROM :priceId::nullable(text)\n  AND si.is_good_plan IS DISTINCT FROM input.is_good_plan\n",
  params: ["isGoodPlan","customerId","productId","priceId"],
  cardinality: "none",
  text: "WITH input AS (\n  SELECT $1::boolean AS is_good_plan\n)\nUPDATE public.stripe_info AS si\nSET is_good_plan = input.is_good_plan\nFROM input\nWHERE si.customer_id = $2\n  AND si.product_id IS NOT DISTINCT FROM $3::text\n  AND si.price_id IS NOT DISTINCT FROM $4::text\n  AND si.is_good_plan IS DISTINCT FROM input.is_good_plan",
  order: ["isGoodPlan","customerId","productId","priceId"],
  marks: [[25,27],[159,161],[203,205],[251,253]],
  inputs: {"isGoodPlan":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"productId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"priceId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true}},
  columns: [],
  source: "backend/functions/_backend/utils/billing_queries/plans/update_stripe_info_final_is_good_plan.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<updateStripeInfoFinalIsGoodPlan.Params, updateStripeInfoFinalIsGoodPlan.Row, "none", "postgres", updateStripeInfoFinalIsGoodPlan.QueryError> & QueryColumns<updateStripeInfoFinalIsGoodPlan.Row> & {
  readonly source: string;
  readonly "~standard": updateStripeInfoFinalIsGoodPlan.StandardQuery;
};
export declare namespace updateStripeInfoFinalIsGoodPlan {
  type Params = { isGoodPlan: boolean; customerId: string; productId?: string | null; priceId?: string | null };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const updateStripeInfoPlanStatus = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT\n    :isAbovePlan::boolean AS is_above_plan,\n    :isGoodPlan::boolean AS is_good_plan,\n    :planUsage::bigint AS plan_usage,\n    :terminalTimeExceeded::nullable(boolean) AS terminal_time_exceeded,\n    :checkBillingGuard::boolean AS check_billing_guard,\n    :guardProductId::nullable(text) AS guard_product_id,\n    :guardPriceId::nullable(text) AS guard_price_id\n)\nUPDATE public.stripe_info AS si\nSET is_above_plan = input.is_above_plan,\n    is_good_plan = input.is_good_plan,\n    plan_usage = input.plan_usage,\n    terminal_time_exceeded = COALESCE(input.terminal_time_exceeded, si.terminal_time_exceeded)\nFROM input\nWHERE si.customer_id = :customerId\n  AND (\n    NOT input.check_billing_guard\n    OR (\n      si.product_id IS NOT DISTINCT FROM input.guard_product_id\n      AND si.price_id IS NOT DISTINCT FROM input.guard_price_id\n    )\n  )\n  AND ROW(si.is_above_plan, si.is_good_plan, si.plan_usage, si.terminal_time_exceeded)\n    IS DISTINCT FROM ROW(input.is_above_plan, input.is_good_plan, input.plan_usage, COALESCE(input.terminal_time_exceeded, si.terminal_time_exceeded))\n",
  params: ["isAbovePlan","isGoodPlan","planUsage","terminalTimeExceeded","checkBillingGuard","guardProductId","guardPriceId","customerId"],
  cardinality: "none",
  text: "WITH input AS (\n  SELECT\n    $1::boolean AS is_above_plan,\n    $2::boolean AS is_good_plan,\n    $3::bigint AS plan_usage,\n    $4::boolean AS terminal_time_exceeded,\n    $5::boolean AS check_billing_guard,\n    $6::text AS guard_product_id,\n    $7::text AS guard_price_id\n)\nUPDATE public.stripe_info AS si\nSET is_above_plan = input.is_above_plan,\n    is_good_plan = input.is_good_plan,\n    plan_usage = input.plan_usage,\n    terminal_time_exceeded = COALESCE(input.terminal_time_exceeded, si.terminal_time_exceeded)\nFROM input\nWHERE si.customer_id = $8\n  AND (\n    NOT input.check_billing_guard\n    OR (\n      si.product_id IS NOT DISTINCT FROM input.guard_product_id\n      AND si.price_id IS NOT DISTINCT FROM input.guard_price_id\n    )\n  )\n  AND ROW(si.is_above_plan, si.is_good_plan, si.plan_usage, si.terminal_time_exceeded)\n    IS DISTINCT FROM ROW(input.is_above_plan, input.is_good_plan, input.plan_usage, COALESCE(input.terminal_time_exceeded, si.terminal_time_exceeded))",
  order: ["isAbovePlan","isGoodPlan","planUsage","terminalTimeExceeded","checkBillingGuard","guardProductId","guardPriceId","customerId"],
  marks: [[29,31],[63,65],[96,98],[126,128],[169,171],[209,211],[243,245],[548,550]],
  inputs: {"isAbovePlan":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"isGoodPlan":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"planUsage":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"terminalTimeExceeded":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":true},"checkBillingGuard":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"guardProductId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"guardPriceId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/utils/billing_queries/plans/update_stripe_info_plan_status.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<updateStripeInfoPlanStatus.Params, updateStripeInfoPlanStatus.Row, "none", "postgres", updateStripeInfoPlanStatus.QueryError> & QueryColumns<updateStripeInfoPlanStatus.Row> & {
  readonly source: string;
  readonly "~standard": updateStripeInfoPlanStatus.StandardQuery;
};
export declare namespace updateStripeInfoPlanStatus {
  type Params = { isAbovePlan: boolean; isGoodPlan: boolean; planUsage: number | bigint | string; terminalTimeExceeded?: boolean | null; checkBillingGuard: boolean; guardProductId?: string | null; guardPriceId?: string | null; customerId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const updateStripeInfoPlanStatusWithFlags = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT\n    :isAbovePlan::boolean AS is_above_plan,\n    :isGoodPlan::boolean AS is_good_plan,\n    :planUsage::bigint AS plan_usage,\n    :mauExceeded::boolean AS mau_exceeded,\n    :storageExceeded::boolean AS storage_exceeded,\n    :bandwidthExceeded::boolean AS bandwidth_exceeded,\n    :buildTimeExceeded::boolean AS build_time_exceeded,\n    :terminalTimeExceeded::nullable(boolean) AS terminal_time_exceeded,\n    :checkBillingGuard::boolean AS check_billing_guard,\n    :guardProductId::nullable(text) AS guard_product_id,\n    :guardPriceId::nullable(text) AS guard_price_id\n)\nUPDATE public.stripe_info AS si\nSET is_above_plan = input.is_above_plan,\n    is_good_plan = input.is_good_plan,\n    plan_usage = input.plan_usage,\n    mau_exceeded = input.mau_exceeded,\n    storage_exceeded = input.storage_exceeded,\n    bandwidth_exceeded = input.bandwidth_exceeded,\n    build_time_exceeded = input.build_time_exceeded,\n    terminal_time_exceeded = COALESCE(input.terminal_time_exceeded, si.terminal_time_exceeded)\nFROM input\nWHERE si.customer_id = :customerId\n  AND (\n    NOT input.check_billing_guard\n    OR (\n      si.product_id IS NOT DISTINCT FROM input.guard_product_id\n      AND si.price_id IS NOT DISTINCT FROM input.guard_price_id\n    )\n  )\n  AND ROW(si.is_above_plan, si.is_good_plan, si.plan_usage, si.mau_exceeded, si.storage_exceeded, si.bandwidth_exceeded, si.build_time_exceeded, si.terminal_time_exceeded)\n    IS DISTINCT FROM ROW(input.is_above_plan, input.is_good_plan, input.plan_usage, input.mau_exceeded, input.storage_exceeded, input.bandwidth_exceeded, input.build_time_exceeded, COALESCE(input.terminal_time_exceeded, si.terminal_time_exceeded))\n",
  params: ["isAbovePlan","isGoodPlan","planUsage","mauExceeded","storageExceeded","bandwidthExceeded","buildTimeExceeded","terminalTimeExceeded","checkBillingGuard","guardProductId","guardPriceId","customerId"],
  cardinality: "none",
  text: "WITH input AS (\n  SELECT\n    $1::boolean AS is_above_plan,\n    $2::boolean AS is_good_plan,\n    $3::bigint AS plan_usage,\n    $4::boolean AS mau_exceeded,\n    $5::boolean AS storage_exceeded,\n    $6::boolean AS bandwidth_exceeded,\n    $7::boolean AS build_time_exceeded,\n    $8::boolean AS terminal_time_exceeded,\n    $9::boolean AS check_billing_guard,\n    $10::text AS guard_product_id,\n    $11::text AS guard_price_id\n)\nUPDATE public.stripe_info AS si\nSET is_above_plan = input.is_above_plan,\n    is_good_plan = input.is_good_plan,\n    plan_usage = input.plan_usage,\n    mau_exceeded = input.mau_exceeded,\n    storage_exceeded = input.storage_exceeded,\n    bandwidth_exceeded = input.bandwidth_exceeded,\n    build_time_exceeded = input.build_time_exceeded,\n    terminal_time_exceeded = COALESCE(input.terminal_time_exceeded, si.terminal_time_exceeded)\nFROM input\nWHERE si.customer_id = $12\n  AND (\n    NOT input.check_billing_guard\n    OR (\n      si.product_id IS NOT DISTINCT FROM input.guard_product_id\n      AND si.price_id IS NOT DISTINCT FROM input.guard_price_id\n    )\n  )\n  AND ROW(si.is_above_plan, si.is_good_plan, si.plan_usage, si.mau_exceeded, si.storage_exceeded, si.bandwidth_exceeded, si.build_time_exceeded, si.terminal_time_exceeded)\n    IS DISTINCT FROM ROW(input.is_above_plan, input.is_good_plan, input.plan_usage, input.mau_exceeded, input.storage_exceeded, input.bandwidth_exceeded, input.build_time_exceeded, COALESCE(input.terminal_time_exceeded, si.terminal_time_exceeded))",
  order: ["isAbovePlan","isGoodPlan","planUsage","mauExceeded","storageExceeded","bandwidthExceeded","buildTimeExceeded","terminalTimeExceeded","checkBillingGuard","guardProductId","guardPriceId","customerId"],
  marks: [[29,31],[63,65],[96,98],[126,128],[159,161],[196,198],[235,237],[275,277],[318,320],[358,361],[393,396],[889,892]],
  inputs: {"isAbovePlan":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"isGoodPlan":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"planUsage":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"mauExceeded":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"storageExceeded":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"bandwidthExceeded":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"buildTimeExceeded":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"terminalTimeExceeded":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":true},"checkBillingGuard":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"guardProductId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"guardPriceId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/utils/billing_queries/plans/update_stripe_info_plan_status_with_flags.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<updateStripeInfoPlanStatusWithFlags.Params, updateStripeInfoPlanStatusWithFlags.Row, "none", "postgres", updateStripeInfoPlanStatusWithFlags.QueryError> & QueryColumns<updateStripeInfoPlanStatusWithFlags.Row> & {
  readonly source: string;
  readonly "~standard": updateStripeInfoPlanStatusWithFlags.StandardQuery;
};
export declare namespace updateStripeInfoPlanStatusWithFlags {
  type Params = { isAbovePlan: boolean; isGoodPlan: boolean; planUsage: number | bigint | string; mauExceeded: boolean; storageExceeded: boolean; bandwidthExceeded: boolean; buildTimeExceeded: boolean; terminalTimeExceeded?: boolean | null; checkBillingGuard: boolean; guardProductId?: string | null; guardPriceId?: string | null; customerId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const updateStripeInfoTerminalTimeExceeded = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :terminalTimeExceeded::boolean AS terminal_time_exceeded\n)\nUPDATE public.stripe_info AS si\nSET terminal_time_exceeded = input.terminal_time_exceeded\nFROM input\nWHERE si.customer_id = :customerId\n  AND si.terminal_time_exceeded IS DISTINCT FROM input.terminal_time_exceeded\n",
  params: ["terminalTimeExceeded","customerId"],
  cardinality: "none",
  text: "WITH input AS (\n  SELECT $1::boolean AS terminal_time_exceeded\n)\nUPDATE public.stripe_info AS si\nSET terminal_time_exceeded = input.terminal_time_exceeded\nFROM input\nWHERE si.customer_id = $2\n  AND si.terminal_time_exceeded IS DISTINCT FROM input.terminal_time_exceeded",
  order: ["terminalTimeExceeded","customerId"],
  marks: [[25,27],[189,191]],
  inputs: {"terminalTimeExceeded":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/utils/billing_queries/plans/update_stripe_info_terminal_time_exceeded.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<updateStripeInfoTerminalTimeExceeded.Params, updateStripeInfoTerminalTimeExceeded.Row, "none", "postgres", updateStripeInfoTerminalTimeExceeded.QueryError> & QueryColumns<updateStripeInfoTerminalTimeExceeded.Row> & {
  readonly source: string;
  readonly "~standard": updateStripeInfoTerminalTimeExceeded.StandardQuery;
};
export declare namespace updateStripeInfoTerminalTimeExceeded {
  type Params = { terminalTimeExceeded: boolean; customerId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const upsertInvoiceEmailPreferences = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.invoice_email_preferences (org_id, enabled, recipients)\nVALUES (:orgId::uuid, :enabled, :recipients::text[])\nON CONFLICT (org_id) DO UPDATE SET enabled = EXCLUDED.enabled, recipients = EXCLUDED.recipients\n",
  params: ["orgId","enabled","recipients"],
  cardinality: "none",
  text: "INSERT INTO public.invoice_email_preferences (org_id, enabled, recipients)\nVALUES ($1::uuid, $2, $3::text[])\nON CONFLICT (org_id) DO UPDATE SET enabled = EXCLUDED.enabled, recipients = EXCLUDED.recipients",
  order: ["orgId","enabled","recipients"],
  marks: [[83,85],[93,95],[97,99]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"enabled":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"recipients":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/utils/billing_queries/billing/upsert_invoice_email_preferences.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<upsertInvoiceEmailPreferences.Params, upsertInvoiceEmailPreferences.Row, "none", "postgres", upsertInvoiceEmailPreferences.QueryError> & QueryColumns<upsertInvoiceEmailPreferences.Row> & {
  readonly source: string;
  readonly "~standard": upsertInvoiceEmailPreferences.StandardQuery;
};
export declare namespace upsertInvoiceEmailPreferences {
  type Params = { orgId: string; enabled: boolean; recipients: string[] };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "enabled" | "org_id" | "recipients"; table: "invoice_email_preferences" };
    "23503": { constraint: "invoice_email_preferences_org_id_fkey"; table: "invoice_email_preferences" | "orgs" };
    "23505": { constraint: "invoice_email_preferences_pkey"; table: "invoice_email_preferences" };
    "23514": { constraint: "invoice_email_recipient_count" | "invoice_email_recipient_values"; table: "invoice_email_preferences" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const upsertUserProfile = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.users (id, email, first_name, last_name, enable_notifications, opt_for_newsletters, country, onboarding)\nVALUES (:id::uuid, :email, :firstName, :lastName, true, :optForNewsletters, :country::nullable(text), :onboarding::jsonb)\nON CONFLICT (id) DO UPDATE SET\n  email = EXCLUDED.email,\n  first_name = EXCLUDED.first_name,\n  last_name = EXCLUDED.last_name,\n  enable_notifications = EXCLUDED.enable_notifications,\n  opt_for_newsletters = EXCLUDED.opt_for_newsletters\n",
  params: ["id","email","firstName","lastName","optForNewsletters","country","onboarding"],
  cardinality: "none",
  text: "INSERT INTO public.users (id, email, first_name, last_name, enable_notifications, opt_for_newsletters, country, onboarding)\nVALUES ($1::uuid, $2, $3, $4, true, $5, $6::text, $7::jsonb)\nON CONFLICT (id) DO UPDATE SET\n  email = EXCLUDED.email,\n  first_name = EXCLUDED.first_name,\n  last_name = EXCLUDED.last_name,\n  enable_notifications = EXCLUDED.enable_notifications,\n  opt_for_newsletters = EXCLUDED.opt_for_newsletters",
  order: ["id","email","firstName","lastName","optForNewsletters","country","onboarding"],
  marks: [[132,134],[142,144],[146,148],[150,152],[160,162],[164,166],[174,176]],
  inputs: {"id":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"email":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"firstName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":true},"lastName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":true},"optForNewsletters":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"country":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"onboarding":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false}},
  columns: [],
  jsonWriter: reylo.jsonWriter,
  source: "backend/functions/_backend/utils/billing_queries/users/upsert_user_profile.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<upsertUserProfile.Params, upsertUserProfile.Row, "none", "postgres", upsertUserProfile.QueryError> & QueryColumns<upsertUserProfile.Row> & {
  readonly source: string;
  readonly "~standard": upsertUserProfile.StandardQuery;
};
export declare namespace upsertUserProfile {
  type Params = {
    id: string;
    email: string;
    firstName?: string | null;
    lastName?: string | null;
    optForNewsletters: boolean;
    country?: string | null;
    /** Persisted create-app onboarding wizard progress for resume and admin drop-off. Keys: status, step, flow, final_step, development_environment, intent, details_step, setup_stage, app_name, app_id, existing_app, existing_app_setup, store_url, imported_store_app_id, org_name, estimated_users_index, onboarding_attempt_id, last_run_id, abtests, updated_at, completed_at. */
    onboarding: JsonInput;
  };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}
