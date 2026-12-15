// Written by `reylo generate typescript` from queries: edit the queries and run it again, never this file.
import * as reylo from "reylo/module";
import type { Json, Query } from "reylo";

/**
 * ```sql
 * DELETE FROM public.channel_devices
 * WHERE app_id = :appId
 *   AND device_id = :deviceId
 * ```
 */
export const deleteChannelDevice = reylo.definePostgresQuery({
  sql: "DELETE FROM public.channel_devices\nWHERE app_id = :appId\n  AND device_id = :deviceId\n",
  params: ["appId","deviceId"],
  cardinality: "none",
  text: "DELETE FROM public.channel_devices\nWHERE app_id = $1\n  AND device_id = $2",
  order: ["appId","deviceId"],
  marks: [[50,52],[71,73]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"deviceId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/plugin_runtime/queries/delete_channel_device.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; deviceId: string }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": deleteChannelDevice.StandardQuery;
};
export declare namespace deleteChannelDevice {
  type Params = { appId: string; deviceId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * SELECT block_provider_infra_requests
 * FROM public.apps
 * WHERE app_id = :appId
 * LIMIT 1
 * ```
 */
export const getAppBlockProviderInfraRequests = reylo.definePostgresQuery({
  sql: "SELECT block_provider_infra_requests\nFROM public.apps\nWHERE app_id = :appId\nLIMIT 1\n",
  params: ["appId"],
  cardinality: "maybeOne",
  text: "SELECT block_provider_infra_requests\nFROM public.apps\nWHERE app_id = $1\nLIMIT 1",
  order: ["appId"],
  marks: [[69,71]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["block_provider_infra_requests","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "block_provider_infra_requests": v[0] }),
  source: "supabase/functions/_backend/plugin_runtime/queries/get_app_block_provider_infra_requests.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, {
  /** When true, /updates, /stats, and /channel_self block known Google/Apple infrastructure IPs. Existing apps default to false; newly created apps default to true. */
  block_provider_infra_requests: boolean;
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getAppBlockProviderInfraRequests.StandardQuery;
};
export declare namespace getAppBlockProviderInfraRequests {
  type Params = { appId: string };
  type Row = {
    /** When true, /updates, /stats, and /channel_self block known Google/Apple infrastructure IPs. Existing apps default to false; newly created apps default to true. */
    block_provider_infra_requests: boolean;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "block_provider_infra_requests"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT
 *   owner_org,
 *   (
 *     EXISTS (
 *       SELECT 1
 *       FROM public.orgs
 *       WHERE orgs.id = apps.owner_org
 *         AND COALESCE((to_jsonb(orgs) ->> 'has_usage_credits')::boolean, false) = true
 *     )
 *     OR EXISTS (
 *       SELECT 1
 *       FROM public.stripe_info
 *       WHERE stripe_info.customer_id = (
 *         SELECT orgs.customer_id
 *         FROM public.orgs
 *         WHERE orgs.id = apps.owner_org
 *       )
 *       AND (
 *         (stripe_info.trial_at::date > CURRENT_DATE)
 *         OR stripe_info.status = 'succeeded'
 *       )
 *       AND (NOT :checkMau::boolean OR stripe_info.mau_exceeded = false)
 *       AND (NOT :checkStorage::boolean OR stripe_info.storage_exceeded = false)
 *     )
 *     OR (
 *       (SELECT orgs.customer_id FROM public.orgs WHERE orgs.id = apps.owner_org) IS NULL
 *     )
 *   ) AS plan_valid
 * FROM public.apps
 * WHERE app_id = :appId
 * LIMIT 1
 * ```
 */
export const getAppByIdWithPlan = reylo.definePostgresQuery({
  sql: "SELECT\n  owner_org,\n  (\n    EXISTS (\n      SELECT 1\n      FROM public.orgs\n      WHERE orgs.id = apps.owner_org\n        AND COALESCE((to_jsonb(orgs) ->> 'has_usage_credits')::boolean, false) = true\n    )\n    OR EXISTS (\n      SELECT 1\n      FROM public.stripe_info\n      WHERE stripe_info.customer_id = (\n        SELECT orgs.customer_id\n        FROM public.orgs\n        WHERE orgs.id = apps.owner_org\n      )\n      AND (\n        (stripe_info.trial_at::date > CURRENT_DATE)\n        OR stripe_info.status = 'succeeded'\n      )\n      AND (NOT :checkMau::boolean OR stripe_info.mau_exceeded = false)\n      AND (NOT :checkStorage::boolean OR stripe_info.storage_exceeded = false)\n    )\n    OR (\n      (SELECT orgs.customer_id FROM public.orgs WHERE orgs.id = apps.owner_org) IS NULL\n    )\n  ) AS plan_valid\nFROM public.apps\nWHERE app_id = :appId\nLIMIT 1\n",
  params: ["checkMau","checkStorage","appId"],
  cardinality: "maybeOne",
  text: "SELECT\n  owner_org,\n  (\n    EXISTS (\n      SELECT 1\n      FROM public.orgs\n      WHERE orgs.id = apps.owner_org\n        AND COALESCE((to_jsonb(orgs) ->> 'has_usage_credits')::boolean, false) = true\n    )\n    OR EXISTS (\n      SELECT 1\n      FROM public.stripe_info\n      WHERE stripe_info.customer_id = (\n        SELECT orgs.customer_id\n        FROM public.orgs\n        WHERE orgs.id = apps.owner_org\n      )\n      AND (\n        (stripe_info.trial_at::date > CURRENT_DATE)\n        OR stripe_info.status = 'succeeded'\n      )\n      AND (NOT $1::boolean OR stripe_info.mau_exceeded = false)\n      AND (NOT $2::boolean OR stripe_info.storage_exceeded = false)\n    )\n    OR (\n      (SELECT orgs.customer_id FROM public.orgs WHERE orgs.id = apps.owner_org) IS NULL\n    )\n  ) AS plan_valid\nFROM public.apps\nWHERE app_id = $3\nLIMIT 1",
  order: ["checkMau","checkStorage","appId"],
  marks: [[540,542],[604,606],[816,818]],
  inputs: {"checkMau":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"checkStorage":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["owner_org","text"],["plan_valid","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "owner_org": v[0], "plan_valid": v[1] }),
  source: "supabase/functions/_backend/plugin_runtime/queries/get_app_by_id_with_plan.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ checkMau: boolean; checkStorage: boolean; appId: string }, { owner_org: string; plan_valid: boolean }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getAppByIdWithPlan.StandardQuery;
};
export declare namespace getAppByIdWithPlan {
  type Params = { checkMau: boolean; checkStorage: boolean; appId: string };
  type Row = { owner_org: string; plan_valid: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "owner_org"; decode(value: string): string }, { readonly name: "plan_valid"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT
 *   apps.owner_org,
 *   apps.channel_device_count::float8,
 *   apps.manifest_bundle_count::float8,
 *   apps.rollout_channel_count::float8,
 *   apps.rollout_paused_version_names,
 *   apps.expose_metadata,
 *   apps.allow_device_custom_id,
 *   apps.block_provider_infra_requests,
 *   apps.device_data_collection,
 *   CASE
 *     WHEN orgs.id IS NULL THEN NULL
 *     ELSE json_build_object(
 *       'created_by', orgs.created_by,
 *       'id', orgs.id,
 *       'management_email', orgs.management_email
 *     )
 *   END AS orgs,
 *   CASE
 *     WHEN to_jsonb(apps) ? 'serving_regions' THEN to_jsonb(apps)->'serving_regions'
 *     ELSE '["EU","NA","SA","OC","AS_INDIA","AS_JAPAN","HK","AF","ME"]'::jsonb
 *   END AS serving_regions,
 *   CASE
 *     WHEN to_jsonb(apps) ? 'serving_region_mode' THEN to_jsonb(apps)->'serving_region_mode'
 *     ELSE '"route"'::jsonb
 *   END AS serving_region_mode,
 *   (
 *     EXISTS (
 *       SELECT 1
 *       FROM public.orgs o
 *       WHERE o.id = apps.owner_org
 *         AND COALESCE((to_jsonb(o) ->> 'has_usage_credits')::boolean, false) = true
 *     )
 *     OR EXISTS (
 *       SELECT 1
 *       FROM public.stripe_info
 *       WHERE stripe_info.customer_id = (
 *         SELECT o.customer_id
 *         FROM public.orgs o
 *         WHERE o.id = apps.owner_org
 *       )
 *       AND (
 *         (stripe_info.trial_at::date > CURRENT_DATE)
 *         OR stripe_info.status = 'succeeded'
 *       )
 *       AND (NOT :checkMau::boolean OR stripe_info.mau_exceeded = false)
 *       AND (NOT :checkStorage::boolean OR stripe_info.storage_exceeded = false)
 *     )
 *     OR (
 *       (SELECT o.customer_id FROM public.orgs o WHERE o.id = apps.owner_org) IS NULL
 *     )
 *   ) AS plan_valid,
 *   NULL::text AS plan_trial_at
 * FROM public.apps
 * LEFT JOIN public.orgs ON apps.owner_org = orgs.id
 * WHERE apps.app_id = :appId
 * LIMIT 1
 * ```
 */
export const getAppOwner = reylo.definePostgresQuery({
  sql: "SELECT\n  apps.owner_org,\n  apps.channel_device_count::float8,\n  apps.manifest_bundle_count::float8,\n  apps.rollout_channel_count::float8,\n  apps.rollout_paused_version_names,\n  apps.expose_metadata,\n  apps.allow_device_custom_id,\n  apps.block_provider_infra_requests,\n  apps.device_data_collection,\n  CASE\n    WHEN orgs.id IS NULL THEN NULL\n    ELSE json_build_object(\n      'created_by', orgs.created_by,\n      'id', orgs.id,\n      'management_email', orgs.management_email\n    )\n  END AS orgs,\n  CASE\n    WHEN to_jsonb(apps) ? 'serving_regions' THEN to_jsonb(apps)->'serving_regions'\n    ELSE '[\"EU\",\"NA\",\"SA\",\"OC\",\"AS_INDIA\",\"AS_JAPAN\",\"HK\",\"AF\",\"ME\"]'::jsonb\n  END AS serving_regions,\n  CASE\n    WHEN to_jsonb(apps) ? 'serving_region_mode' THEN to_jsonb(apps)->'serving_region_mode'\n    ELSE '\"route\"'::jsonb\n  END AS serving_region_mode,\n  (\n    EXISTS (\n      SELECT 1\n      FROM public.orgs o\n      WHERE o.id = apps.owner_org\n        AND COALESCE((to_jsonb(o) ->> 'has_usage_credits')::boolean, false) = true\n    )\n    OR EXISTS (\n      SELECT 1\n      FROM public.stripe_info\n      WHERE stripe_info.customer_id = (\n        SELECT o.customer_id\n        FROM public.orgs o\n        WHERE o.id = apps.owner_org\n      )\n      AND (\n        (stripe_info.trial_at::date > CURRENT_DATE)\n        OR stripe_info.status = 'succeeded'\n      )\n      AND (NOT :checkMau::boolean OR stripe_info.mau_exceeded = false)\n      AND (NOT :checkStorage::boolean OR stripe_info.storage_exceeded = false)\n    )\n    OR (\n      (SELECT o.customer_id FROM public.orgs o WHERE o.id = apps.owner_org) IS NULL\n    )\n  ) AS plan_valid,\n  NULL::text AS plan_trial_at\nFROM public.apps\nLEFT JOIN public.orgs ON apps.owner_org = orgs.id\nWHERE apps.app_id = :appId\nLIMIT 1\n",
  params: ["checkMau","checkStorage","appId"],
  cardinality: "maybeOne",
  text: "SELECT\n  apps.owner_org,\n  apps.channel_device_count::float8,\n  apps.manifest_bundle_count::float8,\n  apps.rollout_channel_count::float8,\n  apps.rollout_paused_version_names,\n  apps.expose_metadata,\n  apps.allow_device_custom_id,\n  apps.block_provider_infra_requests,\n  apps.device_data_collection,\n  CASE\n    WHEN orgs.id IS NULL THEN NULL\n    ELSE json_build_object(\n      'created_by', orgs.created_by,\n      'id', orgs.id,\n      'management_email', orgs.management_email\n    )\n  END AS orgs,\n  CASE\n    WHEN to_jsonb(apps) ? 'serving_regions' THEN to_jsonb(apps)->'serving_regions'\n    ELSE '[\"EU\",\"NA\",\"SA\",\"OC\",\"AS_INDIA\",\"AS_JAPAN\",\"HK\",\"AF\",\"ME\"]'::jsonb\n  END AS serving_regions,\n  CASE\n    WHEN to_jsonb(apps) ? 'serving_region_mode' THEN to_jsonb(apps)->'serving_region_mode'\n    ELSE '\"route\"'::jsonb\n  END AS serving_region_mode,\n  (\n    EXISTS (\n      SELECT 1\n      FROM public.orgs o\n      WHERE o.id = apps.owner_org\n        AND COALESCE((to_jsonb(o) ->> 'has_usage_credits')::boolean, false) = true\n    )\n    OR EXISTS (\n      SELECT 1\n      FROM public.stripe_info\n      WHERE stripe_info.customer_id = (\n        SELECT o.customer_id\n        FROM public.orgs o\n        WHERE o.id = apps.owner_org\n      )\n      AND (\n        (stripe_info.trial_at::date > CURRENT_DATE)\n        OR stripe_info.status = 'succeeded'\n      )\n      AND (NOT $1::boolean OR stripe_info.mau_exceeded = false)\n      AND (NOT $2::boolean OR stripe_info.storage_exceeded = false)\n    )\n    OR (\n      (SELECT o.customer_id FROM public.orgs o WHERE o.id = apps.owner_org) IS NULL\n    )\n  ) AS plan_valid,\n  NULL::text AS plan_trial_at\nFROM public.apps\nLEFT JOIN public.orgs ON apps.owner_org = orgs.id\nWHERE apps.app_id = $3\nLIMIT 1",
  order: ["checkMau","checkStorage","appId"],
  marks: [[1355,1357],[1419,1421],[1713,1715]],
  inputs: {"checkMau":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"checkStorage":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["owner_org","text"],["channel_device_count","float"],["manifest_bundle_count","float"],["rollout_channel_count","float"],["rollout_paused_version_names","text[]"],["expose_metadata","bool"],["allow_device_custom_id","bool"],["block_provider_infra_requests","bool"],["device_data_collection","json"],["orgs","json"],["serving_regions","json"],["serving_region_mode","json"],["plan_valid","bool"],["plan_trial_at","text"]],
  readers: { bool: reylo.readBool, float: reylo.readNumber, json: reylo.readJson },
  row: (v) => ({ "owner_org": v[0], "channel_device_count": v[1], "manifest_bundle_count": v[2], "rollout_channel_count": v[3], "rollout_paused_version_names": v[4], "expose_metadata": v[5], "allow_device_custom_id": v[6], "block_provider_infra_requests": v[7], "device_data_collection": v[8], "orgs": v[9], "serving_regions": v[10], "serving_region_mode": v[11], "plan_valid": v[12], "plan_trial_at": v[13] }),
  dimensions: reylo.arrayDimensions,
  source: "supabase/functions/_backend/plugin_runtime/queries/get_app_owner.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ checkMau: boolean; checkStorage: boolean; appId: string }, {
  owner_org: string;
  channel_device_count: number;
  manifest_bundle_count: number;
  rollout_channel_count: number;
  rollout_paused_version_names: (string | null)[];
  /** When true, bundle link and comment metadata are exposed to the plugin in update responses */
  expose_metadata: boolean;
  /** When true, devices can persist custom_id via unauthenticated /stats telemetry. When false, custom_id is ignored and a customIdBlocked stat is emitted. */
  allow_device_custom_id: boolean;
  /** When true, /updates, /stats, and /channel_self block known Google/Apple infrastructure IPs. Existing apps default to false; newly created apps default to true. */
  block_provider_infra_requests: boolean;
  /** Per-app flags for optional device telemetry persisted to stats/devices. Update routing may still use request fields when a flag is false. Missing keys default to true. */
  device_data_collection: Json;
  orgs: { created_by: string | null; id: string | null; management_email: string | null } | null;
  serving_regions: Json;
  serving_region_mode: Json;
  plan_valid: boolean;
  plan_trial_at: string | null;
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getAppOwner.StandardQuery;
};
export declare namespace getAppOwner {
  type Params = { checkMau: boolean; checkStorage: boolean; appId: string };
  type Row = {
    owner_org: string;
    channel_device_count: number;
    manifest_bundle_count: number;
    rollout_channel_count: number;
    rollout_paused_version_names: (string | null)[];
    /** When true, bundle link and comment metadata are exposed to the plugin in update responses */
    expose_metadata: boolean;
    /** When true, devices can persist custom_id via unauthenticated /stats telemetry. When false, custom_id is ignored and a customIdBlocked stat is emitted. */
    allow_device_custom_id: boolean;
    /** When true, /updates, /stats, and /channel_self block known Google/Apple infrastructure IPs. Existing apps default to false; newly created apps default to true. */
    block_provider_infra_requests: boolean;
    /** Per-app flags for optional device telemetry persisted to stats/devices. Update routing may still use request fields when a flag is false. Missing keys default to true. */
    device_data_collection: Json;
    orgs: { created_by: string | null; id: string | null; management_email: string | null } | null;
    serving_regions: Json;
    serving_region_mode: Json;
    plan_valid: boolean;
    plan_trial_at: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "owner_org"; decode(value: string): string }, { readonly name: "channel_device_count"; decode(value: string): number }, { readonly name: "manifest_bundle_count"; decode(value: string): number }, { readonly name: "rollout_channel_count"; decode(value: string): number }, { readonly name: "rollout_paused_version_names"; decode(value: string): (string | null)[] }, { readonly name: "expose_metadata"; decode(value: string): boolean }, { readonly name: "allow_device_custom_id"; decode(value: string): boolean }, { readonly name: "block_provider_infra_requests"; decode(value: string): boolean }, { readonly name: "device_data_collection"; decode(value: string): Json }, { readonly name: "orgs"; decode(value: string): { created_by: string | null; id: string | null; management_email: string | null } }, { readonly name: "serving_regions"; decode(value: string): Json }, { readonly name: "serving_region_mode"; decode(value: string): Json }, { readonly name: "plan_valid"; decode(value: string): boolean }, { readonly name: "plan_trial_at"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT
 *   apps.owner_org,
 *   apps.channel_device_count::float8,
 *   apps.manifest_bundle_count::float8,
 *   apps.rollout_channel_count::float8,
 *   apps.rollout_paused_version_names,
 *   apps.expose_metadata,
 *   apps.allow_device_custom_id,
 *   apps.block_provider_infra_requests,
 *   apps.device_data_collection,
 *   CASE
 *     WHEN orgs.id IS NULL THEN NULL
 *     ELSE json_build_object(
 *       'created_by', orgs.created_by,
 *       'id', orgs.id,
 *       'management_email', orgs.management_email
 *     )
 *   END AS orgs,
 *   CASE
 *     WHEN to_jsonb(apps) ? 'serving_regions' THEN to_jsonb(apps)->'serving_regions'
 *     ELSE '["EU","NA","SA","OC","AS_INDIA","AS_JAPAN","HK","AF","ME"]'::jsonb
 *   END AS serving_regions,
 *   CASE
 *     WHEN to_jsonb(apps) ? 'serving_region_mode' THEN to_jsonb(apps)->'serving_region_mode'
 *     ELSE '"route"'::jsonb
 *   END AS serving_region_mode,
 *   (
 *     EXISTS (
 *       SELECT 1
 *       FROM public.orgs o
 *       WHERE o.id = apps.owner_org
 *         AND COALESCE((to_jsonb(o) ->> 'has_usage_credits')::boolean, false) = true
 *     )
 *     OR EXISTS (
 *       SELECT 1
 *       FROM public.stripe_info
 *       WHERE stripe_info.customer_id = (
 *         SELECT o.customer_id
 *         FROM public.orgs o
 *         WHERE o.id = apps.owner_org
 *       )
 *       AND (
 *         (stripe_info.trial_at::date > CURRENT_DATE)
 *         OR stripe_info.status = 'succeeded'
 *       )
 *       AND (NOT :checkMau::boolean OR stripe_info.mau_exceeded = false)
 *       AND (NOT :checkStorage::boolean OR stripe_info.storage_exceeded = false)
 *     )
 *     OR (
 *       (SELECT o.customer_id FROM public.orgs o WHERE o.id = apps.owner_org) IS NULL
 *     )
 *   ) AS plan_valid,
 *   (
 *     SELECT stripe_info.trial_at
 *     FROM public.stripe_info
 *     WHERE stripe_info.customer_id = (
 *       SELECT o.customer_id
 *       FROM public.orgs o
 *       WHERE o.id = apps.owner_org
 *     )
 *   )::text AS plan_trial_at
 * FROM public.apps
 * LEFT JOIN public.orgs ON apps.owner_org = orgs.id
 * WHERE apps.app_id = :appId
 * LIMIT 1
 * ```
 */
export const getAppOwnerWithTrial = reylo.definePostgresQuery({
  sql: "SELECT\n  apps.owner_org,\n  apps.channel_device_count::float8,\n  apps.manifest_bundle_count::float8,\n  apps.rollout_channel_count::float8,\n  apps.rollout_paused_version_names,\n  apps.expose_metadata,\n  apps.allow_device_custom_id,\n  apps.block_provider_infra_requests,\n  apps.device_data_collection,\n  CASE\n    WHEN orgs.id IS NULL THEN NULL\n    ELSE json_build_object(\n      'created_by', orgs.created_by,\n      'id', orgs.id,\n      'management_email', orgs.management_email\n    )\n  END AS orgs,\n  CASE\n    WHEN to_jsonb(apps) ? 'serving_regions' THEN to_jsonb(apps)->'serving_regions'\n    ELSE '[\"EU\",\"NA\",\"SA\",\"OC\",\"AS_INDIA\",\"AS_JAPAN\",\"HK\",\"AF\",\"ME\"]'::jsonb\n  END AS serving_regions,\n  CASE\n    WHEN to_jsonb(apps) ? 'serving_region_mode' THEN to_jsonb(apps)->'serving_region_mode'\n    ELSE '\"route\"'::jsonb\n  END AS serving_region_mode,\n  (\n    EXISTS (\n      SELECT 1\n      FROM public.orgs o\n      WHERE o.id = apps.owner_org\n        AND COALESCE((to_jsonb(o) ->> 'has_usage_credits')::boolean, false) = true\n    )\n    OR EXISTS (\n      SELECT 1\n      FROM public.stripe_info\n      WHERE stripe_info.customer_id = (\n        SELECT o.customer_id\n        FROM public.orgs o\n        WHERE o.id = apps.owner_org\n      )\n      AND (\n        (stripe_info.trial_at::date > CURRENT_DATE)\n        OR stripe_info.status = 'succeeded'\n      )\n      AND (NOT :checkMau::boolean OR stripe_info.mau_exceeded = false)\n      AND (NOT :checkStorage::boolean OR stripe_info.storage_exceeded = false)\n    )\n    OR (\n      (SELECT o.customer_id FROM public.orgs o WHERE o.id = apps.owner_org) IS NULL\n    )\n  ) AS plan_valid,\n  (\n    SELECT stripe_info.trial_at\n    FROM public.stripe_info\n    WHERE stripe_info.customer_id = (\n      SELECT o.customer_id\n      FROM public.orgs o\n      WHERE o.id = apps.owner_org\n    )\n  )::text AS plan_trial_at\nFROM public.apps\nLEFT JOIN public.orgs ON apps.owner_org = orgs.id\nWHERE apps.app_id = :appId\nLIMIT 1\n",
  params: ["checkMau","checkStorage","appId"],
  cardinality: "maybeOne",
  text: "SELECT\n  apps.owner_org,\n  apps.channel_device_count::float8,\n  apps.manifest_bundle_count::float8,\n  apps.rollout_channel_count::float8,\n  apps.rollout_paused_version_names,\n  apps.expose_metadata,\n  apps.allow_device_custom_id,\n  apps.block_provider_infra_requests,\n  apps.device_data_collection,\n  CASE\n    WHEN orgs.id IS NULL THEN NULL\n    ELSE json_build_object(\n      'created_by', orgs.created_by,\n      'id', orgs.id,\n      'management_email', orgs.management_email\n    )\n  END AS orgs,\n  CASE\n    WHEN to_jsonb(apps) ? 'serving_regions' THEN to_jsonb(apps)->'serving_regions'\n    ELSE '[\"EU\",\"NA\",\"SA\",\"OC\",\"AS_INDIA\",\"AS_JAPAN\",\"HK\",\"AF\",\"ME\"]'::jsonb\n  END AS serving_regions,\n  CASE\n    WHEN to_jsonb(apps) ? 'serving_region_mode' THEN to_jsonb(apps)->'serving_region_mode'\n    ELSE '\"route\"'::jsonb\n  END AS serving_region_mode,\n  (\n    EXISTS (\n      SELECT 1\n      FROM public.orgs o\n      WHERE o.id = apps.owner_org\n        AND COALESCE((to_jsonb(o) ->> 'has_usage_credits')::boolean, false) = true\n    )\n    OR EXISTS (\n      SELECT 1\n      FROM public.stripe_info\n      WHERE stripe_info.customer_id = (\n        SELECT o.customer_id\n        FROM public.orgs o\n        WHERE o.id = apps.owner_org\n      )\n      AND (\n        (stripe_info.trial_at::date > CURRENT_DATE)\n        OR stripe_info.status = 'succeeded'\n      )\n      AND (NOT $1::boolean OR stripe_info.mau_exceeded = false)\n      AND (NOT $2::boolean OR stripe_info.storage_exceeded = false)\n    )\n    OR (\n      (SELECT o.customer_id FROM public.orgs o WHERE o.id = apps.owner_org) IS NULL\n    )\n  ) AS plan_valid,\n  (\n    SELECT stripe_info.trial_at\n    FROM public.stripe_info\n    WHERE stripe_info.customer_id = (\n      SELECT o.customer_id\n      FROM public.orgs o\n      WHERE o.id = apps.owner_org\n    )\n  )::text AS plan_trial_at\nFROM public.apps\nLEFT JOIN public.orgs ON apps.owner_org = orgs.id\nWHERE apps.app_id = $3\nLIMIT 1",
  order: ["checkMau","checkStorage","appId"],
  marks: [[1355,1357],[1419,1421],[1904,1906]],
  inputs: {"checkMau":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"checkStorage":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["owner_org","text"],["channel_device_count","float"],["manifest_bundle_count","float"],["rollout_channel_count","float"],["rollout_paused_version_names","text[]"],["expose_metadata","bool"],["allow_device_custom_id","bool"],["block_provider_infra_requests","bool"],["device_data_collection","json"],["orgs","json"],["serving_regions","json"],["serving_region_mode","json"],["plan_valid","bool"],["plan_trial_at","text"]],
  readers: { bool: reylo.readBool, float: reylo.readNumber, json: reylo.readJson },
  row: (v) => ({ "owner_org": v[0], "channel_device_count": v[1], "manifest_bundle_count": v[2], "rollout_channel_count": v[3], "rollout_paused_version_names": v[4], "expose_metadata": v[5], "allow_device_custom_id": v[6], "block_provider_infra_requests": v[7], "device_data_collection": v[8], "orgs": v[9], "serving_regions": v[10], "serving_region_mode": v[11], "plan_valid": v[12], "plan_trial_at": v[13] }),
  dimensions: reylo.arrayDimensions,
  source: "supabase/functions/_backend/plugin_runtime/queries/get_app_owner_with_trial.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ checkMau: boolean; checkStorage: boolean; appId: string }, {
  owner_org: string;
  channel_device_count: number;
  manifest_bundle_count: number;
  rollout_channel_count: number;
  rollout_paused_version_names: (string | null)[];
  /** When true, bundle link and comment metadata are exposed to the plugin in update responses */
  expose_metadata: boolean;
  /** When true, devices can persist custom_id via unauthenticated /stats telemetry. When false, custom_id is ignored and a customIdBlocked stat is emitted. */
  allow_device_custom_id: boolean;
  /** When true, /updates, /stats, and /channel_self block known Google/Apple infrastructure IPs. Existing apps default to false; newly created apps default to true. */
  block_provider_infra_requests: boolean;
  /** Per-app flags for optional device telemetry persisted to stats/devices. Update routing may still use request fields when a flag is false. Missing keys default to true. */
  device_data_collection: Json;
  orgs: { created_by: string | null; id: string | null; management_email: string | null } | null;
  serving_regions: Json;
  serving_region_mode: Json;
  plan_valid: boolean;
  plan_trial_at: string | null;
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getAppOwnerWithTrial.StandardQuery;
};
export declare namespace getAppOwnerWithTrial {
  type Params = { checkMau: boolean; checkStorage: boolean; appId: string };
  type Row = {
    owner_org: string;
    channel_device_count: number;
    manifest_bundle_count: number;
    rollout_channel_count: number;
    rollout_paused_version_names: (string | null)[];
    /** When true, bundle link and comment metadata are exposed to the plugin in update responses */
    expose_metadata: boolean;
    /** When true, devices can persist custom_id via unauthenticated /stats telemetry. When false, custom_id is ignored and a customIdBlocked stat is emitted. */
    allow_device_custom_id: boolean;
    /** When true, /updates, /stats, and /channel_self block known Google/Apple infrastructure IPs. Existing apps default to false; newly created apps default to true. */
    block_provider_infra_requests: boolean;
    /** Per-app flags for optional device telemetry persisted to stats/devices. Update routing may still use request fields when a flag is false. Missing keys default to true. */
    device_data_collection: Json;
    orgs: { created_by: string | null; id: string | null; management_email: string | null } | null;
    serving_regions: Json;
    serving_region_mode: Json;
    plan_valid: boolean;
    plan_trial_at: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "owner_org"; decode(value: string): string }, { readonly name: "channel_device_count"; decode(value: string): number }, { readonly name: "manifest_bundle_count"; decode(value: string): number }, { readonly name: "rollout_channel_count"; decode(value: string): number }, { readonly name: "rollout_paused_version_names"; decode(value: string): (string | null)[] }, { readonly name: "expose_metadata"; decode(value: string): boolean }, { readonly name: "allow_device_custom_id"; decode(value: string): boolean }, { readonly name: "block_provider_infra_requests"; decode(value: string): boolean }, { readonly name: "device_data_collection"; decode(value: string): Json }, { readonly name: "orgs"; decode(value: string): { created_by: string | null; id: string | null; management_email: string | null } }, { readonly name: "serving_regions"; decode(value: string): Json }, { readonly name: "serving_region_mode"; decode(value: string): Json }, { readonly name: "plan_valid"; decode(value: string): boolean }, { readonly name: "plan_trial_at"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id::float8 AS id, owner_org
 * FROM public.app_versions
 * WHERE app_id = :appId
 *   AND name = :versionName
 * LIMIT 1
 * ```
 */
export const getAppVersion = reylo.definePostgresQuery({
  sql: "SELECT id::float8 AS id, owner_org\nFROM public.app_versions\nWHERE app_id = :appId\n  AND name = :versionName\nLIMIT 1\n",
  params: ["appId","versionName"],
  cardinality: "maybeOne",
  text: "SELECT id::float8 AS id, owner_org\nFROM public.app_versions\nWHERE app_id = $1\n  AND name = $2\nLIMIT 1",
  order: ["appId","versionName"],
  marks: [[75,77],[91,93]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"versionName":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","float"],["owner_org","text"]],
  readers: { float: reylo.readNumber },
  row: (v) => ({ "id": v[0], "owner_org": v[1] }),
  source: "supabase/functions/_backend/plugin_runtime/queries/get_app_version.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; versionName: string }, { id: number; owner_org: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getAppVersion.StandardQuery;
};
export declare namespace getAppVersion {
  type Params = { appId: string; versionName: string };
  type Row = { id: number; owner_org: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): number }, { readonly name: "owner_org"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id::float8 AS id, owner_org
 * FROM public.app_versions
 * WHERE app_id = :appId
 *   AND name = :versionName
 *   AND deleted = :allowedDeleted
 * LIMIT 1
 * ```
 */
export const getAppVersionByDeleted = reylo.definePostgresQuery({
  sql: "SELECT id::float8 AS id, owner_org\nFROM public.app_versions\nWHERE app_id = :appId\n  AND name = :versionName\n  AND deleted = :allowedDeleted\nLIMIT 1\n",
  params: ["appId","versionName","allowedDeleted"],
  cardinality: "maybeOne",
  text: "SELECT id::float8 AS id, owner_org\nFROM public.app_versions\nWHERE app_id = $1\n  AND name = $2\n  AND deleted = $3\nLIMIT 1",
  order: ["appId","versionName","allowedDeleted"],
  marks: [[75,77],[91,93],[110,112]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"versionName":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"allowedDeleted":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false}},
  columns: [["id","float"],["owner_org","text"]],
  readers: { float: reylo.readNumber },
  row: (v) => ({ "id": v[0], "owner_org": v[1] }),
  source: "supabase/functions/_backend/plugin_runtime/queries/get_app_version_by_deleted.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; versionName: string; allowedDeleted: boolean }, { id: number; owner_org: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getAppVersionByDeleted.StandardQuery;
};
export declare namespace getAppVersionByDeleted {
  type Params = { appId: string; versionName: string; allowedDeleted: boolean };
  type Row = { id: number; owner_org: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): number }, { readonly name: "owner_org"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT
 *   id::float8 AS id,
 *   owner_org,
 *   name,
 *   (
 *     EXISTS (
 *       SELECT 1
 *       FROM public.orgs
 *       WHERE orgs.id = app_versions.owner_org
 *         AND COALESCE((to_jsonb(orgs) ->> 'has_usage_credits')::boolean, false) = true
 *     )
 *     OR EXISTS (
 *       SELECT 1
 *       FROM public.stripe_info
 *       WHERE stripe_info.customer_id = (
 *         SELECT orgs.customer_id
 *         FROM public.orgs
 *         WHERE orgs.id = app_versions.owner_org
 *       )
 *       AND (
 *         (stripe_info.trial_at::date > CURRENT_DATE)
 *         OR stripe_info.status = 'succeeded'
 *       )
 *       AND (NOT :checkMau::boolean OR stripe_info.mau_exceeded = false)
 *       AND (NOT :checkStorage::boolean OR stripe_info.storage_exceeded = false)
 *     )
 *     OR (
 *       (SELECT orgs.customer_id FROM public.orgs WHERE orgs.id = app_versions.owner_org) IS NULL
 *     )
 *   ) AS plan_valid
 * FROM public.app_versions
 * WHERE app_id = :appId
 *   AND name IN (:versionName, 'builtin')
 * LIMIT 2
 * ```
 */
export const getAppVersionsWithPlan = reylo.definePostgresQuery({
  sql: "SELECT\n  id::float8 AS id,\n  owner_org,\n  name,\n  (\n    EXISTS (\n      SELECT 1\n      FROM public.orgs\n      WHERE orgs.id = app_versions.owner_org\n        AND COALESCE((to_jsonb(orgs) ->> 'has_usage_credits')::boolean, false) = true\n    )\n    OR EXISTS (\n      SELECT 1\n      FROM public.stripe_info\n      WHERE stripe_info.customer_id = (\n        SELECT orgs.customer_id\n        FROM public.orgs\n        WHERE orgs.id = app_versions.owner_org\n      )\n      AND (\n        (stripe_info.trial_at::date > CURRENT_DATE)\n        OR stripe_info.status = 'succeeded'\n      )\n      AND (NOT :checkMau::boolean OR stripe_info.mau_exceeded = false)\n      AND (NOT :checkStorage::boolean OR stripe_info.storage_exceeded = false)\n    )\n    OR (\n      (SELECT orgs.customer_id FROM public.orgs WHERE orgs.id = app_versions.owner_org) IS NULL\n    )\n  ) AS plan_valid\nFROM public.app_versions\nWHERE app_id = :appId\n  AND name IN (:versionName, 'builtin')\nLIMIT 2\n",
  params: ["checkMau","checkStorage","appId","versionName"],
  cardinality: "many",
  text: "SELECT\n  id::float8 AS id,\n  owner_org,\n  name,\n  (\n    EXISTS (\n      SELECT 1\n      FROM public.orgs\n      WHERE orgs.id = app_versions.owner_org\n        AND COALESCE((to_jsonb(orgs) ->> 'has_usage_credits')::boolean, false) = true\n    )\n    OR EXISTS (\n      SELECT 1\n      FROM public.stripe_info\n      WHERE stripe_info.customer_id = (\n        SELECT orgs.customer_id\n        FROM public.orgs\n        WHERE orgs.id = app_versions.owner_org\n      )\n      AND (\n        (stripe_info.trial_at::date > CURRENT_DATE)\n        OR stripe_info.status = 'succeeded'\n      )\n      AND (NOT $1::boolean OR stripe_info.mau_exceeded = false)\n      AND (NOT $2::boolean OR stripe_info.storage_exceeded = false)\n    )\n    OR (\n      (SELECT orgs.customer_id FROM public.orgs WHERE orgs.id = app_versions.owner_org) IS NULL\n    )\n  ) AS plan_valid\nFROM public.app_versions\nWHERE app_id = $3\n  AND name IN ($4, 'builtin')\nLIMIT 2",
  order: ["checkMau","checkStorage","appId","versionName"],
  marks: [[584,586],[648,650],[876,878],[894,896]],
  inputs: {"checkMau":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"checkStorage":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"versionName":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false}},
  columns: [["id","float"],["owner_org","text"],["name","text"],["plan_valid","bool"]],
  readers: { bool: reylo.readBool, float: reylo.readNumber },
  row: (v) => ({ "id": v[0], "owner_org": v[1], "name": v[2], "plan_valid": v[3] }),
  key: ["name"],
  source: "supabase/functions/_backend/plugin_runtime/queries/get_app_versions_with_plan.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ checkMau: boolean; checkStorage: boolean; appId: string; versionName: string }, { id: number; owner_org: string; name: string; plan_valid: boolean }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getAppVersionsWithPlan.StandardQuery;
};
export declare namespace getAppVersionsWithPlan {
  type Params = { checkMau: boolean; checkStorage: boolean; appId: string; versionName: string };
  type Row = { id: number; owner_org: string; name: string; plan_valid: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): number }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "plan_valid"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT id::float8 AS id, name, allow_device_self_set, public, owner_org
 * FROM public.channels
 * WHERE app_id = :appId
 *   AND id = :channelId
 * LIMIT 1
 * ```
 */
export const getChannelById = reylo.definePostgresQuery({
  sql: "SELECT id::float8 AS id, name, allow_device_self_set, public, owner_org\nFROM public.channels\nWHERE app_id = :appId\n  AND id = :channelId\nLIMIT 1\n",
  params: ["appId","channelId"],
  cardinality: "maybeOne",
  text: "SELECT id::float8 AS id, name, allow_device_self_set, public, owner_org\nFROM public.channels\nWHERE app_id = $1\n  AND id = $2\nLIMIT 1",
  order: ["appId","channelId"],
  marks: [[108,110],[122,124]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"channelId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","float"],["name","text"],["allow_device_self_set","bool"],["public","bool"],["owner_org","text"]],
  readers: { bool: reylo.readBool, float: reylo.readNumber },
  row: (v) => ({ "id": v[0], "name": v[1], "allow_device_self_set": v[2], "public": v[3], "owner_org": v[4] }),
  source: "supabase/functions/_backend/plugin_runtime/queries/get_channel_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; channelId: number | bigint | string }, { id: number; name: string; allow_device_self_set: boolean; public: boolean; owner_org: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getChannelById.StandardQuery;
};
export declare namespace getChannelById {
  type Params = { appId: string; channelId: number | bigint | string };
  type Row = { id: number; name: string; allow_device_self_set: boolean; public: boolean; owner_org: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): number }, { readonly name: "name"; decode(value: string): string }, { readonly name: "allow_device_self_set"; decode(value: string): boolean }, { readonly name: "public"; decode(value: string): boolean }, { readonly name: "owner_org"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id::float8 AS id, name, allow_device_self_set, public, owner_org
 * FROM public.channels
 * WHERE app_id = :appId
 *   AND name = :channelName
 * LIMIT 1
 * ```
 */
export const getChannelByName = reylo.definePostgresQuery({
  sql: "SELECT id::float8 AS id, name, allow_device_self_set, public, owner_org\nFROM public.channels\nWHERE app_id = :appId\n  AND name = :channelName\nLIMIT 1\n",
  params: ["appId","channelName"],
  cardinality: "maybeOne",
  text: "SELECT id::float8 AS id, name, allow_device_self_set, public, owner_org\nFROM public.channels\nWHERE app_id = $1\n  AND name = $2\nLIMIT 1",
  order: ["appId","channelName"],
  marks: [[108,110],[124,126]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"channelName":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","float"],["name","text"],["allow_device_self_set","bool"],["public","bool"],["owner_org","text"]],
  readers: { bool: reylo.readBool, float: reylo.readNumber },
  row: (v) => ({ "id": v[0], "name": v[1], "allow_device_self_set": v[2], "public": v[3], "owner_org": v[4] }),
  source: "supabase/functions/_backend/plugin_runtime/queries/get_channel_by_name.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; channelName: string }, { id: number; name: string; allow_device_self_set: boolean; public: boolean; owner_org: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getChannelByName.StandardQuery;
};
export declare namespace getChannelByName {
  type Params = { appId: string; channelName: string };
  type Row = { id: number; name: string; allow_device_self_set: boolean; public: boolean; owner_org: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): number }, { readonly name: "name"; decode(value: string): string }, { readonly name: "allow_device_self_set"; decode(value: string): boolean }, { readonly name: "public"; decode(value: string): boolean }, { readonly name: "owner_org"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT
 *   d.app_id,
 *   d.device_id,
 *   c.id::float8 AS channel_id,
 *   c.allow_device_self_set,
 *   c.name
 * FROM public.channel_devices d
 * LEFT JOIN public.channels c ON d.channel_id = c.id
 * WHERE d.app_id = :appId
 *   AND d.device_id = :deviceId
 * LIMIT 1
 * ```
 */
export const getChannelDeviceOverride = reylo.definePostgresQuery({
  sql: "SELECT\n  d.app_id,\n  d.device_id,\n  c.id::float8 AS channel_id,\n  c.allow_device_self_set,\n  c.name\nFROM public.channel_devices d\nLEFT JOIN public.channels c ON d.channel_id = c.id\nWHERE d.app_id = :appId\n  AND d.device_id = :deviceId\nLIMIT 1\n",
  params: ["appId","deviceId"],
  cardinality: "maybeOne",
  text: "SELECT\n  d.app_id,\n  d.device_id,\n  c.id::float8 AS channel_id,\n  c.allow_device_self_set,\n  c.name\nFROM public.channel_devices d\nLEFT JOIN public.channels c ON d.channel_id = c.id\nWHERE d.app_id = $1\n  AND d.device_id = $2\nLIMIT 1",
  order: ["appId","deviceId"],
  marks: [[198,200],[221,223]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"deviceId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["app_id","text"],["device_id","text"],["channel_id","float"],["allow_device_self_set","bool"],["name","text"]],
  readers: { bool: reylo.readBool, float: reylo.readNumber },
  row: (v) => ({ "app_id": v[0], "device_id": v[1], "channel_id": v[2], "allow_device_self_set": v[3], "name": v[4] }),
  source: "supabase/functions/_backend/plugin_runtime/queries/get_channel_device_override.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; deviceId: string }, { app_id: string; device_id: string; channel_id: number | null; allow_device_self_set: boolean | null; name: string | null }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getChannelDeviceOverride.StandardQuery;
};
export declare namespace getChannelDeviceOverride {
  type Params = { appId: string; deviceId: string };
  type Row = { app_id: string; device_id: string; channel_id: number | null; allow_device_self_set: boolean | null; name: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "device_id"; decode(value: string): string }, { readonly name: "channel_id"; decode(value: string): number }, { readonly name: "allow_device_self_set"; decode(value: string): boolean }, { readonly name: "name"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT c.id::float8 AS id, c.name
 * FROM public.channels c
 * WHERE c.app_id = :appId
 *   AND c.id = :channelId
 *   AND CASE :platform::text
 *     WHEN 'android' THEN c.android
 *     WHEN 'electron' THEN c.electron
 *     ELSE c.ios
 *   END
 *   AND (c.public OR c.allow_device_self_set)
 * LIMIT 1
 * ```
 */
export const getEffectiveChannelById = reylo.definePostgresQuery({
  sql: "SELECT c.id::float8 AS id, c.name\nFROM public.channels c\nWHERE c.app_id = :appId\n  AND c.id = :channelId\n  AND CASE :platform::text\n    WHEN 'android' THEN c.android\n    WHEN 'electron' THEN c.electron\n    ELSE c.ios\n  END\n  AND (c.public OR c.allow_device_self_set)\nLIMIT 1\n",
  params: ["appId","channelId","platform"],
  cardinality: "maybeOne",
  text: "SELECT c.id::float8 AS id, c.name\nFROM public.channels c\nWHERE c.app_id = $1\n  AND c.id = $2\n  AND CASE $3::text\n    WHEN 'android' THEN c.android\n    WHEN 'electron' THEN c.electron\n    ELSE c.ios\n  END\n  AND (c.public OR c.allow_device_self_set)\nLIMIT 1",
  order: ["appId","channelId","platform"],
  marks: [[74,76],[90,92],[104,106]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"channelId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"platform":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","float"],["name","text"]],
  readers: { float: reylo.readNumber },
  row: (v) => ({ "id": v[0], "name": v[1] }),
  source: "supabase/functions/_backend/plugin_runtime/queries/get_effective_channel_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; channelId: number | bigint | string; platform: string }, { id: number; name: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getEffectiveChannelById.StandardQuery;
};
export declare namespace getEffectiveChannelById {
  type Params = { appId: string; channelId: number | bigint | string; platform: string };
  type Row = { id: number; name: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): number }, { readonly name: "name"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT c.id::float8 AS id, c.name
 * FROM public.channels c
 * WHERE c.app_id = :appId
 *   AND c.name = :channelName
 *   AND (c.public OR c.allow_device_self_set)
 *   AND CASE :platform::text
 *     WHEN 'android' THEN c.android
 *     WHEN 'electron' THEN c.electron
 *     ELSE c.ios
 *   END
 * ORDER BY c.name, c.id
 * LIMIT 1
 * ```
 */
export const getEffectiveChannelByName = reylo.definePostgresQuery({
  sql: "SELECT c.id::float8 AS id, c.name\nFROM public.channels c\nWHERE c.app_id = :appId\n  AND c.name = :channelName\n  AND (c.public OR c.allow_device_self_set)\n  AND CASE :platform::text\n    WHEN 'android' THEN c.android\n    WHEN 'electron' THEN c.electron\n    ELSE c.ios\n  END\nORDER BY c.name, c.id\nLIMIT 1\n",
  params: ["appId","channelName","platform"],
  cardinality: "maybeOne",
  text: "SELECT c.id::float8 AS id, c.name\nFROM public.channels c\nWHERE c.app_id = $1\n  AND c.name = $2\n  AND (c.public OR c.allow_device_self_set)\n  AND CASE $3::text\n    WHEN 'android' THEN c.android\n    WHEN 'electron' THEN c.electron\n    ELSE c.ios\n  END\nORDER BY c.name, c.id\nLIMIT 1",
  order: ["appId","channelName","platform"],
  marks: [[74,76],[92,94],[150,152]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"channelName":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"platform":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","float"],["name","text"]],
  readers: { float: reylo.readNumber },
  row: (v) => ({ "id": v[0], "name": v[1] }),
  source: "supabase/functions/_backend/plugin_runtime/queries/get_effective_channel_by_name.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; channelName: string; platform: string }, { id: number; name: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getEffectiveChannelByName.StandardQuery;
};
export declare namespace getEffectiveChannelByName {
  type Params = { appId: string; channelName: string; platform: string };
  type Row = { id: number; name: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): number }, { readonly name: "name"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT c.id::float8 AS id, c.name
 * FROM public.channel_devices d
 * JOIN public.channels c ON d.channel_id = c.id AND c.app_id = d.app_id
 * WHERE d.device_id = :deviceId
 *   AND d.app_id = :appId
 * LIMIT 1
 * ```
 */
export const getEffectiveOverrideChannel = reylo.definePostgresQuery({
  sql: "SELECT c.id::float8 AS id, c.name\nFROM public.channel_devices d\nJOIN public.channels c ON d.channel_id = c.id AND c.app_id = d.app_id\nWHERE d.device_id = :deviceId\n  AND d.app_id = :appId\nLIMIT 1\n",
  params: ["deviceId","appId"],
  cardinality: "maybeOne",
  text: "SELECT c.id::float8 AS id, c.name\nFROM public.channel_devices d\nJOIN public.channels c ON d.channel_id = c.id AND c.app_id = d.app_id\nWHERE d.device_id = $1\n  AND d.app_id = $2\nLIMIT 1",
  order: ["deviceId","appId"],
  marks: [[154,156],[174,176]],
  inputs: {"deviceId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","float"],["name","text"]],
  readers: { float: reylo.readNumber },
  row: (v) => ({ "id": v[0], "name": v[1] }),
  source: "supabase/functions/_backend/plugin_runtime/queries/get_effective_override_channel.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ deviceId: string; appId: string }, { id: number; name: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getEffectiveOverrideChannel.StandardQuery;
};
export declare namespace getEffectiveOverrideChannel {
  type Params = { deviceId: string; appId: string };
  type Row = { id: number; name: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): number }, { readonly name: "name"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT c.id::float8 AS id, c.name
 * FROM public.channels c
 * WHERE c.app_id = :appId
 *   AND c.public
 *   AND CASE :platform::text
 *     WHEN 'android' THEN c.android
 *     WHEN 'electron' THEN c.electron
 *     ELSE c.ios
 *   END
 * ORDER BY c.name, c.id
 * LIMIT 1
 * ```
 */
export const getEffectivePublicChannel = reylo.definePostgresQuery({
  sql: "SELECT c.id::float8 AS id, c.name\nFROM public.channels c\nWHERE c.app_id = :appId\n  AND c.public\n  AND CASE :platform::text\n    WHEN 'android' THEN c.android\n    WHEN 'electron' THEN c.electron\n    ELSE c.ios\n  END\nORDER BY c.name, c.id\nLIMIT 1\n",
  params: ["appId","platform"],
  cardinality: "maybeOne",
  text: "SELECT c.id::float8 AS id, c.name\nFROM public.channels c\nWHERE c.app_id = $1\n  AND c.public\n  AND CASE $2::text\n    WHEN 'android' THEN c.android\n    WHEN 'electron' THEN c.electron\n    ELSE c.ios\n  END\nORDER BY c.name, c.id\nLIMIT 1",
  order: ["appId","platform"],
  marks: [[74,76],[103,105]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"platform":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","float"],["name","text"]],
  readers: { float: reylo.readNumber },
  row: (v) => ({ "id": v[0], "name": v[1] }),
  source: "supabase/functions/_backend/plugin_runtime/queries/get_effective_public_channel.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; platform: string }, { id: number; name: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getEffectivePublicChannel.StandardQuery;
};
export declare namespace getEffectivePublicChannel {
  type Params = { appId: string; platform: string };
  type Row = { id: number; name: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): number }, { readonly name: "name"; decode(value: string): string }] } }
}

/**
 * ```sql
 * WITH upstream_lag AS (
 *   SELECT CASE
 *     WHEN pg_is_in_recovery() THEN
 *       CASE
 *         WHEN pg_last_wal_receive_lsn() IS NOT NULL
 *           AND pg_last_wal_receive_lsn() = pg_last_wal_replay_lsn()
 *           AND EXISTS (SELECT 1 FROM pg_stat_wal_receiver WHERE pid IS NOT NULL AND (status IS NULL OR status = 'streaming'))
 *           THEN 0::double precision
 *         ELSE EXTRACT(EPOCH FROM (now() - pg_last_xact_replay_timestamp()))
 *       END
 *     ELSE (
 *       SELECT MAX(EXTRACT(EPOCH FROM (now() - last_msg_receipt_time)))
 *       FROM pg_stat_subscription
 *       WHERE last_msg_receipt_time IS NOT NULL
 *     )
 *   END AS lag_seconds
 * ),
 * primary_commit_lag AS (
 *   SELECT EXTRACT(EPOCH FROM (now() - committed_at)) AS lag_seconds
 *   FROM public.read_replica_commit_marker
 *   WHERE id = 1
 * )
 * SELECT
 *   (SELECT lag_seconds FROM upstream_lag) AS upstream_lag_seconds,
 *   (SELECT lag_seconds FROM primary_commit_lag) AS primary_commit_lag_seconds
 * ```
 */
export const getReplicaLag = reylo.definePostgresQuery({
  sql: "WITH upstream_lag AS (\n  SELECT CASE\n    WHEN pg_is_in_recovery() THEN\n      CASE\n        WHEN pg_last_wal_receive_lsn() IS NOT NULL\n          AND pg_last_wal_receive_lsn() = pg_last_wal_replay_lsn()\n          AND EXISTS (SELECT 1 FROM pg_stat_wal_receiver WHERE pid IS NOT NULL AND (status IS NULL OR status = 'streaming'))\n          THEN 0::double precision\n        ELSE EXTRACT(EPOCH FROM (now() - pg_last_xact_replay_timestamp()))\n      END\n    ELSE (\n      SELECT MAX(EXTRACT(EPOCH FROM (now() - last_msg_receipt_time)))\n      FROM pg_stat_subscription\n      WHERE last_msg_receipt_time IS NOT NULL\n    )\n  END AS lag_seconds\n),\nprimary_commit_lag AS (\n  SELECT EXTRACT(EPOCH FROM (now() - committed_at)) AS lag_seconds\n  FROM public.read_replica_commit_marker\n  WHERE id = 1\n)\nSELECT\n  (SELECT lag_seconds FROM upstream_lag) AS upstream_lag_seconds,\n  (SELECT lag_seconds FROM primary_commit_lag) AS primary_commit_lag_seconds\n",
  params: [],
  cardinality: "one",
  text: "WITH upstream_lag AS (\n  SELECT CASE\n    WHEN pg_is_in_recovery() THEN\n      CASE\n        WHEN pg_last_wal_receive_lsn() IS NOT NULL\n          AND pg_last_wal_receive_lsn() = pg_last_wal_replay_lsn()\n          AND EXISTS (SELECT 1 FROM pg_stat_wal_receiver WHERE pid IS NOT NULL AND (status IS NULL OR status = 'streaming'))\n          THEN 0::double precision\n        ELSE EXTRACT(EPOCH FROM (now() - pg_last_xact_replay_timestamp()))\n      END\n    ELSE (\n      SELECT MAX(EXTRACT(EPOCH FROM (now() - last_msg_receipt_time)))\n      FROM pg_stat_subscription\n      WHERE last_msg_receipt_time IS NOT NULL\n    )\n  END AS lag_seconds\n),\nprimary_commit_lag AS (\n  SELECT EXTRACT(EPOCH FROM (now() - committed_at)) AS lag_seconds\n  FROM public.read_replica_commit_marker\n  WHERE id = 1\n)\nSELECT\n  (SELECT lag_seconds FROM upstream_lag) AS upstream_lag_seconds,\n  (SELECT lag_seconds FROM primary_commit_lag) AS primary_commit_lag_seconds",
  order: [],
  marks: [],
  inputs: {},
  columns: [["upstream_lag_seconds","float"],["primary_commit_lag_seconds","decimal"]],
  readers: { float: reylo.readNumber },
  row: (v) => ({ "upstream_lag_seconds": v[0], "primary_commit_lag_seconds": v[1] }),
  source: "supabase/functions/_backend/plugin_runtime/queries/get_replica_lag.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<Record<never, never>, { upstream_lag_seconds: number | null; primary_commit_lag_seconds: string | null }, "one", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": getReplicaLag.StandardQuery;
};
export declare namespace getReplicaLag {
  type Params = Record<never, never>;
  type Row = { upstream_lag_seconds: number | null; primary_commit_lag_seconds: string | null };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "upstream_lag_seconds"; decode(value: string): number }, { readonly name: "primary_commit_lag_seconds"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT
 *   delta_file.file_name,
 *   CASE
 *     WHEN delta_file.file_hash_bin IS NULL THEN delta_file.file_hash::text
 *     ELSE pg_catalog.encode(delta_file.file_hash_bin, 'hex')
 *   END AS file_hash,
 *   CASE
 *     WHEN delta_file.path_sha IS NULL THEN delta_file.s3_path::text
 *     ELSE 'orgs/' || delta_file.path_org::text || '/apps/' || delta_file.app_id || '/delta/' || COALESCE(pg_catalog.encode(COALESCE(delta_file.path_session, delta_session.session), 'hex') || '/', '') || pg_catalog.encode(delta_file.path_sha, 'hex') || '_' || delta_file.file_name
 *   END AS s3_path,
 *   version_size.expected
 * FROM public.version_files AS version_file
 * CROSS JOIN LATERAL (SELECT pg_catalog.cardinality(version_file.file_ids) AS expected OFFSET 0) AS version_size
 * CROSS JOIN LATERAL pg_catalog.unnest(version_file.file_ids) WITH ORDINALITY AS entry (file_id, ord)
 * INNER JOIN public.delta_files AS delta_file ON delta_file.id = entry.file_id
 * LEFT JOIN public.delta_sessions AS delta_session ON delta_session.id = delta_file.path_session_id
 * WHERE version_file.app_version_id = :versionId
 *   AND (delta_file.path_session_id IS NULL OR delta_session.id IS NOT NULL)
 * ORDER BY entry.ord
 * ```
 */
export const getVersionManifestRows = reylo.definePostgresQuery({
  sql: "SELECT\n  delta_file.file_name,\n  CASE\n    WHEN delta_file.file_hash_bin IS NULL THEN delta_file.file_hash::text\n    ELSE pg_catalog.encode(delta_file.file_hash_bin, 'hex')\n  END AS file_hash,\n  CASE\n    WHEN delta_file.path_sha IS NULL THEN delta_file.s3_path::text\n    ELSE 'orgs/' || delta_file.path_org::text || '/apps/' || delta_file.app_id || '/delta/' || COALESCE(pg_catalog.encode(COALESCE(delta_file.path_session, delta_session.session), 'hex') || '/', '') || pg_catalog.encode(delta_file.path_sha, 'hex') || '_' || delta_file.file_name\n  END AS s3_path,\n  version_size.expected\nFROM public.version_files AS version_file\nCROSS JOIN LATERAL (SELECT pg_catalog.cardinality(version_file.file_ids) AS expected OFFSET 0) AS version_size\nCROSS JOIN LATERAL pg_catalog.unnest(version_file.file_ids) WITH ORDINALITY AS entry (file_id, ord)\nINNER JOIN public.delta_files AS delta_file ON delta_file.id = entry.file_id\nLEFT JOIN public.delta_sessions AS delta_session ON delta_session.id = delta_file.path_session_id\nWHERE version_file.app_version_id = :versionId\n  AND (delta_file.path_session_id IS NULL OR delta_session.id IS NOT NULL)\nORDER BY entry.ord\n",
  params: ["versionId"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT\n  delta_file.file_name,\n  CASE\n    WHEN delta_file.file_hash_bin IS NULL THEN delta_file.file_hash::text\n    ELSE pg_catalog.encode(delta_file.file_hash_bin, 'hex')\n  END AS file_hash,\n  CASE\n    WHEN delta_file.path_sha IS NULL THEN delta_file.s3_path::text\n    ELSE 'orgs/' || delta_file.path_org::text || '/apps/' || delta_file.app_id || '/delta/' || COALESCE(pg_catalog.encode(COALESCE(delta_file.path_session, delta_session.session), 'hex') || '/', '') || pg_catalog.encode(delta_file.path_sha, 'hex') || '_' || delta_file.file_name\n  END AS s3_path,\n  version_size.expected\nFROM public.version_files AS version_file\nCROSS JOIN LATERAL (SELECT pg_catalog.cardinality(version_file.file_ids) AS expected OFFSET 0) AS version_size\nCROSS JOIN LATERAL pg_catalog.unnest(version_file.file_ids) WITH ORDINALITY AS entry (file_id, ord)\nINNER JOIN public.delta_files AS delta_file ON delta_file.id = entry.file_id\nLEFT JOIN public.delta_sessions AS delta_session ON delta_session.id = delta_file.path_session_id\nWHERE version_file.app_version_id = $1\n  AND (delta_file.path_session_id IS NULL OR delta_session.id IS NOT NULL)\nORDER BY entry.ord",
  order: ["versionId"],
  marks: [[1051,1053]],
  inputs: {"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["file_name","text"],["file_hash","text"],["s3_path","text"],["expected","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "file_name": v[0], "file_hash": v[1], "s3_path": v[2], "expected": v[3] }),
  source: "supabase/functions/_backend/plugin_runtime/queries/get_version_manifest_rows.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ versionId: number | bigint | string }, { file_name: string; file_hash: string; s3_path: string | null; expected: number }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getVersionManifestRows.StandardQuery;
};
export declare namespace getVersionManifestRows {
  type Params = { versionId: number | bigint | string };
  type Row = { file_name: string; file_hash: string; s3_path: string | null; expected: number };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "file_name"; decode(value: string): string }, { readonly name: "file_hash"; decode(value: string): string }, { readonly name: "s3_path"; decode(value: string): string }, { readonly name: "expected"; decode(value: string): number }] } }
}

/**
 * ```sql
 * SELECT id::float8 AS id, name, ios, android, electron, public
 * FROM public.channels
 * WHERE app_id = :appId
 * ```
 */
export const listChannelsByApp = reylo.definePostgresQuery({
  sql: "SELECT id::float8 AS id, name, ios, android, electron, public\nFROM public.channels\nWHERE app_id = :appId\n",
  params: ["appId"],
  cardinality: "many",
  text: "SELECT id::float8 AS id, name, ios, android, electron, public\nFROM public.channels\nWHERE app_id = $1",
  order: ["appId"],
  marks: [[98,100]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","float"],["name","text"],["ios","bool"],["android","bool"],["electron","bool"],["public","bool"]],
  readers: { bool: reylo.readBool, float: reylo.readNumber },
  row: (v) => ({ "id": v[0], "name": v[1], "ios": v[2], "android": v[3], "electron": v[4], "public": v[5] }),
  key: ["name"],
  source: "supabase/functions/_backend/plugin_runtime/queries/list_channels_by_app.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, { id: number; name: string; ios: boolean; android: boolean; electron: boolean; public: boolean }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listChannelsByApp.StandardQuery;
};
export declare namespace listChannelsByApp {
  type Params = { appId: string };
  type Row = { id: number; name: string; ios: boolean; android: boolean; electron: boolean; public: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): number }, { readonly name: "name"; decode(value: string): string }, { readonly name: "ios"; decode(value: string): boolean }, { readonly name: "android"; decode(value: string): boolean }, { readonly name: "electron"; decode(value: string): boolean }, { readonly name: "public"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT id::float8 AS id, name, ios, android, electron, public
 * FROM public.channels
 * WHERE app_id = :appId
 *   AND name = :channelName
 * ```
 */
export const listChannelsByName = reylo.definePostgresQuery({
  sql: "SELECT id::float8 AS id, name, ios, android, electron, public\nFROM public.channels\nWHERE app_id = :appId\n  AND name = :channelName\n",
  params: ["appId","channelName"],
  cardinality: "maybeOne",
  text: "SELECT id::float8 AS id, name, ios, android, electron, public\nFROM public.channels\nWHERE app_id = $1\n  AND name = $2",
  order: ["appId","channelName"],
  marks: [[98,100],[114,116]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"channelName":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","float"],["name","text"],["ios","bool"],["android","bool"],["electron","bool"],["public","bool"]],
  readers: { bool: reylo.readBool, float: reylo.readNumber },
  row: (v) => ({ "id": v[0], "name": v[1], "ios": v[2], "android": v[3], "electron": v[4], "public": v[5] }),
  source: "supabase/functions/_backend/plugin_runtime/queries/list_channels_by_name.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; channelName: string }, { id: number; name: string; ios: boolean; android: boolean; electron: boolean; public: boolean }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listChannelsByName.StandardQuery;
};
export declare namespace listChannelsByName {
  type Params = { appId: string; channelName: string };
  type Row = { id: number; name: string; ios: boolean; android: boolean; electron: boolean; public: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): number }, { readonly name: "name"; decode(value: string): string }, { readonly name: "ios"; decode(value: string): boolean }, { readonly name: "android"; decode(value: string): boolean }, { readonly name: "electron"; decode(value: string): boolean }, { readonly name: "public"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT id::float8 AS id, name, ios, android, electron, public
 * FROM public.channels
 * WHERE app_id = :appId
 *   AND public = :isPublic
 * ```
 */
export const listChannelsByPublic = reylo.definePostgresQuery({
  sql: "SELECT id::float8 AS id, name, ios, android, electron, public\nFROM public.channels\nWHERE app_id = :appId\n  AND public = :isPublic\n",
  params: ["appId","isPublic"],
  cardinality: "many",
  text: "SELECT id::float8 AS id, name, ios, android, electron, public\nFROM public.channels\nWHERE app_id = $1\n  AND public = $2",
  order: ["appId","isPublic"],
  marks: [[98,100],[116,118]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"isPublic":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false}},
  columns: [["id","float"],["name","text"],["ios","bool"],["android","bool"],["electron","bool"],["public","bool"]],
  readers: { bool: reylo.readBool, float: reylo.readNumber },
  row: (v) => ({ "id": v[0], "name": v[1], "ios": v[2], "android": v[3], "electron": v[4], "public": v[5] }),
  key: ["name"],
  source: "supabase/functions/_backend/plugin_runtime/queries/list_channels_by_public.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; isPublic: boolean }, { id: number; name: string; ios: boolean; android: boolean; electron: boolean; public: boolean }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listChannelsByPublic.StandardQuery;
};
export declare namespace listChannelsByPublic {
  type Params = { appId: string; isPublic: boolean };
  type Row = { id: number; name: string; ios: boolean; android: boolean; electron: boolean; public: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): number }, { readonly name: "name"; decode(value: string): string }, { readonly name: "ios"; decode(value: string): boolean }, { readonly name: "android"; decode(value: string): boolean }, { readonly name: "electron"; decode(value: string): boolean }, { readonly name: "public"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT
 *   id::float8 AS id,
 *   name,
 *   allow_device_self_set,
 *   allow_emulator,
 *   allow_device,
 *   allow_dev,
 *   allow_prod,
 *   ios,
 *   android,
 *   electron,
 *   public
 * FROM public.channels c
 * WHERE app_id = :appId
 *   AND (allow_device_self_set OR public)
 *   AND CASE WHEN :isEmulator::boolean THEN allow_emulator ELSE allow_device END
 *   AND CASE WHEN :isProd::boolean THEN allow_prod ELSE allow_dev END
 *   AND CASE :platform::text
 *     WHEN 'android' THEN c.android
 *     WHEN 'electron' THEN c.electron
 *     ELSE c.ios
 *   END
 * ```
 */
export const listCompatibleChannels = reylo.definePostgresQuery({
  sql: "SELECT\n  id::float8 AS id,\n  name,\n  allow_device_self_set,\n  allow_emulator,\n  allow_device,\n  allow_dev,\n  allow_prod,\n  ios,\n  android,\n  electron,\n  public\nFROM public.channels c\nWHERE app_id = :appId\n  AND (allow_device_self_set OR public)\n  AND CASE WHEN :isEmulator::boolean THEN allow_emulator ELSE allow_device END\n  AND CASE WHEN :isProd::boolean THEN allow_prod ELSE allow_dev END\n  AND CASE :platform::text\n    WHEN 'android' THEN c.android\n    WHEN 'electron' THEN c.electron\n    ELSE c.ios\n  END\n",
  params: ["appId","isEmulator","isProd","platform"],
  cardinality: "many",
  text: "SELECT\n  id::float8 AS id,\n  name,\n  allow_device_self_set,\n  allow_emulator,\n  allow_device,\n  allow_dev,\n  allow_prod,\n  ios,\n  android,\n  electron,\n  public\nFROM public.channels c\nWHERE app_id = $1\n  AND (allow_device_self_set OR public)\n  AND CASE WHEN $2::boolean THEN allow_emulator ELSE allow_device END\n  AND CASE WHEN $3::boolean THEN allow_prod ELSE allow_dev END\n  AND CASE $4::text\n    WHEN 'android' THEN c.android\n    WHEN 'electron' THEN c.electron\n    ELSE c.ios\n  END",
  order: ["appId","isEmulator","isProd","platform"],
  marks: [[198,200],[257,259],[327,329],[385,387]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"isEmulator":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"isProd":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"platform":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","float"],["name","text"],["allow_device_self_set","bool"],["allow_emulator","bool"],["allow_device","bool"],["allow_dev","bool"],["allow_prod","bool"],["ios","bool"],["android","bool"],["electron","bool"],["public","bool"]],
  readers: { bool: reylo.readBool, float: reylo.readNumber },
  row: (v) => ({ "id": v[0], "name": v[1], "allow_device_self_set": v[2], "allow_emulator": v[3], "allow_device": v[4], "allow_dev": v[5], "allow_prod": v[6], "ios": v[7], "android": v[8], "electron": v[9], "public": v[10] }),
  key: ["name"],
  source: "supabase/functions/_backend/plugin_runtime/queries/list_compatible_channels.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; isEmulator: boolean; isProd: boolean; platform: string }, { id: number; name: string; allow_device_self_set: boolean; allow_emulator: boolean; allow_device: boolean; allow_dev: boolean; allow_prod: boolean; ios: boolean; android: boolean; electron: boolean; public: boolean }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listCompatibleChannels.StandardQuery;
};
export declare namespace listCompatibleChannels {
  type Params = { appId: string; isEmulator: boolean; isProd: boolean; platform: string };
  type Row = { id: number; name: string; allow_device_self_set: boolean; allow_emulator: boolean; allow_device: boolean; allow_dev: boolean; allow_prod: boolean; ios: boolean; android: boolean; electron: boolean; public: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): number }, { readonly name: "name"; decode(value: string): string }, { readonly name: "allow_device_self_set"; decode(value: string): boolean }, { readonly name: "allow_emulator"; decode(value: string): boolean }, { readonly name: "allow_device"; decode(value: string): boolean }, { readonly name: "allow_dev"; decode(value: string): boolean }, { readonly name: "allow_prod"; decode(value: string): boolean }, { readonly name: "ios"; decode(value: string): boolean }, { readonly name: "android"; decode(value: string): boolean }, { readonly name: "electron"; decode(value: string): boolean }, { readonly name: "public"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT name, ios, android, electron
 * FROM public.channels
 * WHERE app_id = :appId
 *   AND public
 * ```
 */
export const listMainChannels = reylo.definePostgresQuery({
  sql: "SELECT name, ios, android, electron\nFROM public.channels\nWHERE app_id = :appId\n  AND public\n",
  params: ["appId"],
  cardinality: "many",
  text: "SELECT name, ios, android, electron\nFROM public.channels\nWHERE app_id = $1\n  AND public",
  order: ["appId"],
  marks: [[72,74]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["name","text"],["ios","bool"],["android","bool"],["electron","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "name": v[0], "ios": v[1], "android": v[2], "electron": v[3] }),
  key: ["name"],
  source: "supabase/functions/_backend/plugin_runtime/queries/list_main_channels.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, { name: string; ios: boolean; android: boolean; electron: boolean }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listMainChannels.StandardQuery;
};
export declare namespace listMainChannels {
  type Params = { appId: string };
  type Row = { name: string; ios: boolean; android: boolean; electron: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "name"; decode(value: string): string }, { readonly name: "ios"; decode(value: string): boolean }, { readonly name: "android"; decode(value: string): boolean }, { readonly name: "electron"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT device_id
 * FROM public.channel_devices
 * WHERE app_id = :appId
 * LIMIT :rowLimit
 * ```
 */
export const listOverriddenDeviceIds = reylo.definePostgresQuery({
  sql: "SELECT device_id\nFROM public.channel_devices\nWHERE app_id = :appId\nLIMIT :rowLimit\n",
  params: ["appId","rowLimit"],
  cardinality: "many",
  text: "SELECT device_id\nFROM public.channel_devices\nWHERE app_id = $1\nLIMIT $2",
  order: ["appId","rowLimit"],
  marks: [[60,62],[69,71]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"rowLimit":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["device_id","text"]],
  row: (v) => ({ "device_id": v[0] }),
  key: ["device_id"],
  source: "supabase/functions/_backend/plugin_runtime/queries/list_overridden_device_ids.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; rowLimit: number | bigint | string }, { device_id: string }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listOverriddenDeviceIds.StandardQuery;
};
export declare namespace listOverriddenDeviceIds {
  type Params = { appId: string; rowLimit: number | bigint | string };
  type Row = { device_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "device_id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id, allow_dev
 * FROM public.channels
 * WHERE app_id = :appId
 * ```
 */
export const listPluginStateChannelIds = reylo.definePostgresQuery({
  sql: "SELECT id, allow_dev\nFROM public.channels\nWHERE app_id = :appId\n",
  params: ["appId"],
  cardinality: "many",
  text: "SELECT id, allow_dev\nFROM public.channels\nWHERE app_id = $1",
  order: ["appId"],
  marks: [[57,59]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int8"],["allow_dev","bool"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "allow_dev": v[1] }),
  key: ["id"],
  source: "supabase/functions/_backend/plugin_runtime/queries/list_plugin_state_channel_ids.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, { id: bigint; allow_dev: boolean }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listPluginStateChannelIds.StandardQuery;
};
export declare namespace listPluginStateChannelIds {
  type Params = { appId: string };
  type Row = { id: bigint; allow_dev: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "allow_dev"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT 1 AS ok
 * ```
 */
export const selectOne = reylo.definePostgresQuery({
  sql: "SELECT 1 AS ok\n",
  params: [],
  cardinality: "one",
  readOnly: true,
  text: "SELECT 1 AS ok",
  order: [],
  marks: [],
  inputs: {},
  columns: [["ok","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "ok": v[0] }),
  source: "supabase/functions/_backend/plugin_runtime/queries/select_one.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<Record<never, never>, { ok: 1 }, "one", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": selectOne.StandardQuery;
};
export declare namespace selectOne {
  type Params = Record<never, never>;
  type Row = { ok: 1 };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "ok"; decode(value: string): 1 }] } }
}

/**
 * ```sql
 * INSERT INTO public.channel_devices (device_id, channel_id, app_id, owner_org, is_self_set)
 * VALUES (:deviceId, :channelId, :appId, :ownerOrg, true)
 * ON CONFLICT (device_id, app_id) DO UPDATE
 * SET channel_id = excluded.channel_id,
 *     is_self_set = true,
 *     updated_at = :updatedAt
 * ```
 */
export const upsertChannelDevice = reylo.definePostgresQuery({
  sql: "INSERT INTO public.channel_devices (device_id, channel_id, app_id, owner_org, is_self_set)\nVALUES (:deviceId, :channelId, :appId, :ownerOrg, true)\nON CONFLICT (device_id, app_id) DO UPDATE\nSET channel_id = excluded.channel_id,\n    is_self_set = true,\n    updated_at = :updatedAt\n",
  params: ["deviceId","channelId","appId","ownerOrg","updatedAt"],
  cardinality: "none",
  text: "INSERT INTO public.channel_devices (device_id, channel_id, app_id, owner_org, is_self_set)\nVALUES ($1, $2, $3, $4, true)\nON CONFLICT (device_id, app_id) DO UPDATE\nSET channel_id = excluded.channel_id,\n    is_self_set = true,\n    updated_at = $5",
  order: ["deviceId","channelId","appId","ownerOrg","updatedAt"],
  marks: [[99,101],[103,105],[107,109],[111,113],[242,244]],
  inputs: {"deviceId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"channelId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"updatedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [],
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/plugin_runtime/queries/upsert_channel_device.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ deviceId: string; channelId: number | bigint | string; appId: string; ownerOrg: string; updatedAt: string }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": upsertChannelDevice.StandardQuery;
};
export declare namespace upsertChannelDevice {
  type Params = { deviceId: string; channelId: number | bigint | string; appId: string; ownerOrg: string; updatedAt: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}
