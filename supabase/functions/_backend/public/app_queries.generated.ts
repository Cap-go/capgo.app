// Written by `reylo generate typescript` from app_queries: edit the queries and run it again, never this file.
import * as reylo from "reylo/module";
import type { Json, JsonInput, Query } from "reylo";

/**
 * ```sql
 * SELECT pg_catalog.pg_advisory_xact_lock(:versionId::bigint)
 * ```
 */
export const acquireBundleAdvisoryXactLock = reylo.definePostgresQuery({
  sql: "SELECT pg_catalog.pg_advisory_xact_lock(:versionId::bigint)\n",
  params: ["versionId"],
  cardinality: "one",
  value: true,
  text: "SELECT pg_catalog.pg_advisory_xact_lock($1::bigint)",
  order: ["versionId"],
  marks: [[40,42]],
  inputs: {"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["pg_advisory_xact_lock","text"]],
  row: (v) => ({ "pg_advisory_xact_lock": v[0] }),
  source: "supabase/functions/_backend/public/app_queries/bundle/acquire_bundle_advisory_xact_lock.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ versionId: number | bigint | string }, string, "one", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": acquireBundleAdvisoryXactLock.StandardQuery;
};
export declare namespace acquireBundleAdvisoryXactLock {
  type Params = { versionId: number | bigint | string };
  type Row = string;
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "pg_advisory_xact_lock"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT pg_catalog.pg_advisory_xact_lock(version_id)
 * FROM unnest(:versionIds::bigint[]) AS version_id
 * ORDER BY version_id
 * ```
 */
export const acquireBundlesAdvisoryXactLocks = reylo.definePostgresQuery({
  sql: "SELECT pg_catalog.pg_advisory_xact_lock(version_id)\nFROM unnest(:versionIds::bigint[]) AS version_id\nORDER BY version_id\n",
  params: ["versionIds"],
  cardinality: "many",
  value: true,
  text: "SELECT pg_catalog.pg_advisory_xact_lock(version_id)\nFROM unnest($1::bigint[]) AS version_id\nORDER BY version_id",
  order: ["versionIds"],
  marks: [[64,66]],
  inputs: {"versionIds":{"type":{"kind":"array","element":{"type":{"kind":"integer","bits":64,"label":"int8"},"nullable":true},"label":"_int8"},"kind":"int8[]","nullable":false}},
  columns: [["pg_advisory_xact_lock","text"]],
  row: (v) => ({ "pg_advisory_xact_lock": v[0] }),
  source: "supabase/functions/_backend/public/app_queries/channel/acquire_bundles_advisory_xact_locks.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ versionIds: (number | bigint | string)[] }, string | null, "many", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": acquireBundlesAdvisoryXactLocks.StandardQuery;
};
export declare namespace acquireBundlesAdvisoryXactLocks {
  type Params = { versionIds: (number | bigint | string)[] };
  type Row = string | null;
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "pg_advisory_xact_lock"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT public.apikey_has_current_org_create_capability(:apikeyRbacId::uuid) AS allowed
 * ```
 */
export const checkApikeyOrgCreateCapability = reylo.definePostgresQuery({
  sql: "SELECT public.apikey_has_current_org_create_capability(:apikeyRbacId::uuid) AS allowed\n",
  params: ["apikeyRbacId"],
  cardinality: "one",
  readOnly: true,
  text: "SELECT public.apikey_has_current_org_create_capability($1::uuid) AS allowed",
  order: ["apikeyRbacId"],
  marks: [[55,57]],
  inputs: {"apikeyRbacId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["allowed","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "allowed": v[0] }),
  source: "supabase/functions/_backend/public/app_queries/apikey/check_apikey_org_create_capability.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ apikeyRbacId: string }, { allowed: boolean | null }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": checkApikeyOrgCreateCapability.StandardQuery;
};
export declare namespace checkApikeyOrgCreateCapability {
  type Params = { apikeyRbacId: string };
  type Row = { allowed: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "allowed"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT app_id
 * FROM public.apps
 * WHERE app_id = :appId
 * LIMIT 2
 * ```
 */
export const checkAppExistsForBundle = reylo.definePostgresQuery({
  sql: "SELECT app_id\nFROM public.apps\nWHERE app_id = :appId\nLIMIT 2\n",
  params: ["appId"],
  cardinality: "maybeOne",
  text: "SELECT app_id\nFROM public.apps\nWHERE app_id = $1\nLIMIT 2",
  order: ["appId"],
  marks: [[46,48]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["app_id","text"]],
  row: (v) => ({ "app_id": v[0] }),
  source: "supabase/functions/_backend/public/app_queries/bundle/check_app_exists_for_bundle.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, { app_id: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": checkAppExistsForBundle.StandardQuery;
};
export declare namespace checkAppExistsForBundle {
  type Params = { appId: string };
  type Row = { app_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id
 * FROM public.app_versions
 * WHERE id = :versionId::bigint
 * ```
 */
export const checkBundleExistsById = reylo.definePostgresQuery({
  sql: "SELECT id\nFROM public.app_versions\nWHERE id = :versionId::bigint\n",
  params: ["versionId"],
  cardinality: "maybeOne",
  text: "SELECT id\nFROM public.app_versions\nWHERE id = $1::bigint",
  order: ["versionId"],
  marks: [[46,48]],
  inputs: {"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0] }),
  source: "supabase/functions/_backend/public/app_queries/bundle/check_bundle_exists_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ versionId: number | bigint | string }, { id: bigint }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": checkBundleExistsById.StandardQuery;
};
export declare namespace checkBundleExistsById {
  type Params = { versionId: number | bigint | string };
  type Row = { id: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * SELECT 1 AS ok
 * FROM public.app_versions
 * WHERE id = :id::bigint AND deleted = false
 * ```
 */
export const checkBundleIsActive = reylo.definePostgresQuery({
  sql: "SELECT 1 AS ok\nFROM public.app_versions\nWHERE id = :id::bigint AND deleted = false\n",
  params: ["id"],
  cardinality: "maybeOne",
  text: "SELECT 1 AS ok\nFROM public.app_versions\nWHERE id = $1::bigint AND deleted = false",
  order: ["id"],
  marks: [[51,53]],
  inputs: {"id":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["ok","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "ok": v[0] }),
  source: "supabase/functions/_backend/public/app_queries/bundle/check_bundle_is_active.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ id: number | bigint | string }, { ok: 1 }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": checkBundleIsActive.StandardQuery;
};
export declare namespace checkBundleIsActive {
  type Params = { id: number | bigint | string };
  type Row = { ok: 1 };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "ok"; decode(value: string): 1 }] } }
}

/**
 * ```sql
 * SELECT 1 AS ok
 * FROM public.app_versions
 * WHERE app_id = :appId AND name = :name
 * LIMIT 1
 * ```
 */
export const checkBundleVersionOccupied = reylo.definePostgresQuery({
  sql: "SELECT 1 AS ok\nFROM public.app_versions\nWHERE app_id = :appId AND name = :name\nLIMIT 1\n",
  params: ["appId","name"],
  cardinality: "maybeOne",
  text: "SELECT 1 AS ok\nFROM public.app_versions\nWHERE app_id = $1 AND name = $2\nLIMIT 1",
  order: ["appId","name"],
  marks: [[55,57],[69,71]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"name":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["ok","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "ok": v[0] }),
  source: "supabase/functions/_backend/public/app_queries/bundle/check_bundle_version_occupied.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; name: string }, { ok: 1 }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": checkBundleVersionOccupied.StandardQuery;
};
export declare namespace checkBundleVersionOccupied {
  type Params = { appId: string; name: string };
  type Row = { ok: 1 };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "ok"; decode(value: string): 1 }] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT :versionIds::bigint[] AS version_ids
 * )
 * SELECT 1 AS ok
 * FROM public.channels c
 * CROSS JOIN input
 * WHERE c.app_id = :appId
 *   AND c.id <> :excludeChannelId::bigint
 *   AND (
 *     c.version = ANY(input.version_ids)
 *     OR c.rollout_version = ANY(input.version_ids)
 *   )
 * LIMIT 1
 * ```
 */
export const checkBundlesLinkedElsewhere = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :versionIds::bigint[] AS version_ids\n)\nSELECT 1 AS ok\nFROM public.channels c\nCROSS JOIN input\nWHERE c.app_id = :appId\n  AND c.id <> :excludeChannelId::bigint\n  AND (\n    c.version = ANY(input.version_ids)\n    OR c.rollout_version = ANY(input.version_ids)\n  )\nLIMIT 1\n",
  params: ["versionIds","appId","excludeChannelId"],
  cardinality: "maybeOne",
  text: "WITH input AS (\n  SELECT $1::bigint[] AS version_ids\n)\nSELECT 1 AS ok\nFROM public.channels c\nCROSS JOIN input\nWHERE c.app_id = $2\n  AND c.id <> $3::bigint\n  AND (\n    c.version = ANY(input.version_ids)\n    OR c.rollout_version = ANY(input.version_ids)\n  )\nLIMIT 1",
  order: ["versionIds","appId","excludeChannelId"],
  marks: [[25,27],[127,129],[144,146]],
  inputs: {"versionIds":{"type":{"kind":"array","element":{"type":{"kind":"integer","bits":64,"label":"int8"},"nullable":true},"label":"_int8"},"kind":"int8[]","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"excludeChannelId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["ok","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "ok": v[0] }),
  source: "supabase/functions/_backend/public/app_queries/channel/check_bundles_linked_elsewhere.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ versionIds: (number | bigint | string)[]; appId: string; excludeChannelId: number | bigint | string }, { ok: 1 }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": checkBundlesLinkedElsewhere.StandardQuery;
};
export declare namespace checkBundlesLinkedElsewhere {
  type Params = { versionIds: (number | bigint | string)[]; appId: string; excludeChannelId: number | bigint | string };
  type Row = { ok: 1 };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "ok"; decode(value: string): 1 }] } }
}

/**
 * ```sql
 * SELECT public.rbac_check_permission_direct(
 *   public.rbac_perm_channel_delete(),
 *   :userId::uuid,
 *   :ownerOrg::uuid,
 *   :appId::varchar,
 *   :channelId::bigint,
 *   :effectiveApikey::text
 * ) AS allowed
 * ```
 */
export const checkChannelDeletePermissionDirect = reylo.definePostgresQuery({
  sql: "SELECT public.rbac_check_permission_direct(\n  public.rbac_perm_channel_delete(),\n  :userId::uuid,\n  :ownerOrg::uuid,\n  :appId::varchar,\n  :channelId::bigint,\n  :effectiveApikey::text\n) AS allowed\n",
  params: ["userId","ownerOrg","appId","channelId","effectiveApikey"],
  cardinality: "one",
  text: "SELECT public.rbac_check_permission_direct(\n  public.rbac_perm_channel_delete(),\n  $1::uuid,\n  $2::uuid,\n  $3::varchar,\n  $4::bigint,\n  $5::text\n) AS allowed",
  order: ["userId","ownerOrg","appId","channelId","effectiveApikey"],
  marks: [[83,85],[95,97],[107,109],[122,124],[136,138]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"channelId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"effectiveApikey":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["allowed","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "allowed": v[0] }),
  source: "supabase/functions/_backend/public/app_queries/channel/check_channel_delete_permission_direct.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ userId: string; ownerOrg: string; appId: string; channelId: number | bigint | string; effectiveApikey: string }, { allowed: boolean | null }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": checkChannelDeletePermissionDirect.StandardQuery;
};
export declare namespace checkChannelDeletePermissionDirect {
  type Params = { userId: string; ownerOrg: string; appId: string; channelId: number | bigint | string; effectiveApikey: string };
  type Row = { allowed: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "allowed"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * UPDATE public.app_versions
 * SET r2_path = NULL
 * WHERE id = :versionId::bigint
 *   AND storage_provider = 'r2-direct'
 *   AND deleted = false
 *   AND r2_path = :bundlePath
 * RETURNING id
 * ```
 */
export const claimOpenUploadSession = reylo.definePostgresQuery({
  sql: "UPDATE public.app_versions\nSET r2_path = NULL\nWHERE id = :versionId::bigint\n  AND storage_provider = 'r2-direct'\n  AND deleted = false\n  AND r2_path = :bundlePath\nRETURNING id\n",
  params: ["versionId","bundlePath"],
  cardinality: "maybeOne",
  text: "UPDATE public.app_versions\nSET r2_path = NULL\nWHERE id = $1::bigint\n  AND storage_provider = 'r2-direct'\n  AND deleted = false\n  AND r2_path = $2\nRETURNING id",
  order: ["versionId","bundlePath"],
  marks: [[57,59],[143,145]],
  inputs: {"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"bundlePath":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0] }),
  source: "supabase/functions/_backend/public/app_queries/bundle/claim_open_upload_session.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ versionId: number | bigint | string; bundlePath: string }, { id: bigint }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": claimOpenUploadSession.StandardQuery;
};
export declare namespace claimOpenUploadSession {
  type Params = { versionId: number | bigint | string; bundlePath: string };
  type Row = { id: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * UPDATE public.app_versions
 * SET r2_path = NULL
 * WHERE id = :versionId::bigint
 *   AND storage_provider = 'r2-direct'
 *   AND deleted = false
 *   AND r2_path IS NULL
 *   AND updated_at = :updatedAt::timestamptz
 * RETURNING id
 * ```
 */
export const claimStaleUploadSession = reylo.definePostgresQuery({
  sql: "UPDATE public.app_versions\nSET r2_path = NULL\nWHERE id = :versionId::bigint\n  AND storage_provider = 'r2-direct'\n  AND deleted = false\n  AND r2_path IS NULL\n  AND updated_at = :updatedAt::timestamptz\nRETURNING id\n",
  params: ["versionId","updatedAt"],
  cardinality: "maybeOne",
  text: "UPDATE public.app_versions\nSET r2_path = NULL\nWHERE id = $1::bigint\n  AND storage_provider = 'r2-direct'\n  AND deleted = false\n  AND r2_path IS NULL\n  AND updated_at = $2::timestamptz\nRETURNING id",
  order: ["versionId","updatedAt"],
  marks: [[57,59],[168,170]],
  inputs: {"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"updatedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [["id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/public/app_queries/bundle/claim_stale_upload_session.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ versionId: number | bigint | string; updatedAt: string }, { id: bigint }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": claimStaleUploadSession.StandardQuery;
};
export declare namespace claimStaleUploadSession {
  type Params = { versionId: number | bigint | string; updatedAt: string };
  type Row = { id: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * UPDATE public.apps
 * SET need_onboarding = false
 * WHERE app_id = :appId
 *   AND need_onboarding = true
 * RETURNING *
 * ```
 */
export const completePendingAppOnboarding = reylo.definePostgresQuery({
  sql: "UPDATE public.apps\nSET need_onboarding = false\nWHERE app_id = :appId\n  AND need_onboarding = true\nRETURNING *\n",
  params: ["appId"],
  cardinality: "maybeOne",
  text: "UPDATE public.apps\nSET need_onboarding = false\nWHERE app_id = $1\n  AND need_onboarding = true\nRETURNING *",
  order: ["appId"],
  marks: [[62,64]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["created_at","timestamptz"],["app_id","text"],["icon_url","text"],["user_id","text"],["name","text"],["last_version","text"],["updated_at","timestamptz"],["id","text"],["retention","int8"],["owner_org","text"],["default_upload_channel","text"],["transfer_history","json[]"],["channel_device_count","int8"],["manifest_bundle_count","int8"],["expose_metadata","bool"],["allow_preview","bool"],["allow_device_custom_id","bool"],["need_onboarding","bool"],["existing_app","bool"],["ios_store_url","text"],["android_store_url","text"],["build_timeout_seconds","int8"],["build_timeout_updated_at","timestamptz"],["block_provider_infra_requests","bool"],["rollout_channel_count","int8"],["rollout_paused_version_names","text[]"],["created_from_onboarding","bool"],["onboarding_completed_at","timestamptz"],["onboarding","json"],["device_data_collection","json"],["bundle_incompatible_alert","text"],["serving_regions","text[]"],["serving_region_mode","text"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "created_at": v[0], "app_id": v[1], "icon_url": v[2], "user_id": v[3], "name": v[4], "last_version": v[5], "updated_at": v[6], "id": v[7], "retention": v[8], "owner_org": v[9], "default_upload_channel": v[10], "transfer_history": v[11], "channel_device_count": v[12], "manifest_bundle_count": v[13], "expose_metadata": v[14], "allow_preview": v[15], "allow_device_custom_id": v[16], "need_onboarding": v[17], "existing_app": v[18], "ios_store_url": v[19], "android_store_url": v[20], "build_timeout_seconds": v[21], "build_timeout_updated_at": v[22], "block_provider_infra_requests": v[23], "rollout_channel_count": v[24], "rollout_paused_version_names": v[25], "created_from_onboarding": v[26], "onboarding_completed_at": v[27], "onboarding": v[28], "device_data_collection": v[29], "bundle_incompatible_alert": v[30], "serving_regions": v[31], "serving_region_mode": v[32] }),
  dimensions: reylo.arrayDimensions,
  source: "supabase/functions/_backend/public/app_queries/app/complete_pending_app_onboarding.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, {
  created_at: string | null;
  app_id: string;
  icon_url: string;
  user_id: string | null;
  name: string | null;
  last_version: string | null;
  updated_at: string | null;
  /** UUID scope id for RBAC (app-level roles reference this id). */
  id: string | null;
  retention: bigint;
  owner_org: string;
  default_upload_channel: string;
  transfer_history: Json[] | null;
  channel_device_count: bigint;
  manifest_bundle_count: bigint;
  /** When true, bundle link and comment metadata are exposed to the plugin in update responses */
  expose_metadata: boolean;
  /** When true, bundle preview is enabled for this app */
  allow_preview: boolean;
  /** When true, devices can persist custom_id via unauthenticated /stats telemetry. When false, custom_id is ignored and a customIdBlocked stat is emitted. */
  allow_device_custom_id: boolean;
  /** True while the app is in the guided onboarding flow and may contain temporary onboarding/demo data. */
  need_onboarding: boolean;
  /** True when the customer already has an existing mobile app and the CLI should not scaffold a fresh Capacitor app during onboarding. */
  existing_app: boolean;
  /** Optional App Store URL collected during onboarding to prefill metadata for existing apps. */
  ios_store_url: string | null;
  /** Optional Google Play URL collected during onboarding to prefill metadata for existing apps. */
  android_store_url: string | null;
  /** Maximum native cloud build runtime in seconds before the job is cancelled and billable time is capped. */
  build_timeout_seconds: bigint;
  /** Timestamp when the native cloud build timeout setting last changed. */
  build_timeout_updated_at: string;
  /** When true, /updates, /stats, and /channel_self block known Google/Apple infrastructure IPs. Existing apps default to false; newly created apps default to true. */
  block_provider_infra_requests: boolean;
  rollout_channel_count: bigint;
  rollout_paused_version_names: (string | null)[];
  /** True when the app was created from the guided CLI onboarding flow. */
  created_from_onboarding: boolean;
  /** Timestamp when the guided onboarding flow was completed for this app. */
  onboarding_completed_at: string | null;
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
  /** Per-app flags for optional device telemetry persisted to stats/devices. Update routing may still use request fields when a flag is false. Missing keys default to true. */
  device_data_collection: Json;
  /** Default sends incompatible bundle alerts for default download channels. All includes every channel unless overridden. */
  bundle_incompatible_alert: "default" | "all";
  /** Requested regional plugin metadata reads. Activated by strongly consistent serving-policy publication. Does not restrict global replication or bundle storage. */
  serving_regions: (string | null)[];
  /** route accepts all ingress regions; block rejects trusted ingress outside serving_regions. Requested settings remain pending until published. */
  serving_region_mode: "route" | "block";
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": completePendingAppOnboarding.StandardQuery;
};
export declare namespace completePendingAppOnboarding {
  type Params = { appId: string };
  type Row = {
    created_at: string | null;
    app_id: string;
    icon_url: string;
    user_id: string | null;
    name: string | null;
    last_version: string | null;
    updated_at: string | null;
    /** UUID scope id for RBAC (app-level roles reference this id). */
    id: string | null;
    retention: bigint;
    owner_org: string;
    default_upload_channel: string;
    transfer_history: Json[] | null;
    channel_device_count: bigint;
    manifest_bundle_count: bigint;
    /** When true, bundle link and comment metadata are exposed to the plugin in update responses */
    expose_metadata: boolean;
    /** When true, bundle preview is enabled for this app */
    allow_preview: boolean;
    /** When true, devices can persist custom_id via unauthenticated /stats telemetry. When false, custom_id is ignored and a customIdBlocked stat is emitted. */
    allow_device_custom_id: boolean;
    /** True while the app is in the guided onboarding flow and may contain temporary onboarding/demo data. */
    need_onboarding: boolean;
    /** True when the customer already has an existing mobile app and the CLI should not scaffold a fresh Capacitor app during onboarding. */
    existing_app: boolean;
    /** Optional App Store URL collected during onboarding to prefill metadata for existing apps. */
    ios_store_url: string | null;
    /** Optional Google Play URL collected during onboarding to prefill metadata for existing apps. */
    android_store_url: string | null;
    /** Maximum native cloud build runtime in seconds before the job is cancelled and billable time is capped. */
    build_timeout_seconds: bigint;
    /** Timestamp when the native cloud build timeout setting last changed. */
    build_timeout_updated_at: string;
    /** When true, /updates, /stats, and /channel_self block known Google/Apple infrastructure IPs. Existing apps default to false; newly created apps default to true. */
    block_provider_infra_requests: boolean;
    rollout_channel_count: bigint;
    rollout_paused_version_names: (string | null)[];
    /** True when the app was created from the guided CLI onboarding flow. */
    created_from_onboarding: boolean;
    /** Timestamp when the guided onboarding flow was completed for this app. */
    onboarding_completed_at: string | null;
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
    /** Per-app flags for optional device telemetry persisted to stats/devices. Update routing may still use request fields when a flag is false. Missing keys default to true. */
    device_data_collection: Json;
    /** Default sends incompatible bundle alerts for default download channels. All includes every channel unless overridden. */
    bundle_incompatible_alert: "default" | "all";
    /** Requested regional plugin metadata reads. Activated by strongly consistent serving-policy publication. Does not restrict global replication or bundle storage. */
    serving_regions: (string | null)[];
    /** route accepts all ingress regions; block rejects trusted ingress outside serving_regions. Requested settings remain pending until published. */
    serving_region_mode: "route" | "block";
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "created_at"; decode(value: string): string }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "icon_url"; decode(value: string): string }, { readonly name: "user_id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "last_version"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "id"; decode(value: string): string }, { readonly name: "retention"; decode(value: string): bigint }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "default_upload_channel"; decode(value: string): string }, { readonly name: "transfer_history"; decode(value: string): Json[] }, { readonly name: "channel_device_count"; decode(value: string): bigint }, { readonly name: "manifest_bundle_count"; decode(value: string): bigint }, { readonly name: "expose_metadata"; decode(value: string): boolean }, { readonly name: "allow_preview"; decode(value: string): boolean }, { readonly name: "allow_device_custom_id"; decode(value: string): boolean }, { readonly name: "need_onboarding"; decode(value: string): boolean }, { readonly name: "existing_app"; decode(value: string): boolean }, { readonly name: "ios_store_url"; decode(value: string): string }, { readonly name: "android_store_url"; decode(value: string): string }, { readonly name: "build_timeout_seconds"; decode(value: string): bigint }, { readonly name: "build_timeout_updated_at"; decode(value: string): string }, { readonly name: "block_provider_infra_requests"; decode(value: string): boolean }, { readonly name: "rollout_channel_count"; decode(value: string): bigint }, { readonly name: "rollout_paused_version_names"; decode(value: string): (string | null)[] }, { readonly name: "created_from_onboarding"; decode(value: string): boolean }, { readonly name: "onboarding_completed_at"; decode(value: string): string }, { readonly name: "onboarding"; decode(value: string): Json }, { readonly name: "device_data_collection"; decode(value: string): Json }, { readonly name: "bundle_incompatible_alert"; decode(value: string): "default" | "all" }, { readonly name: "serving_regions"; decode(value: string): (string | null)[] }, { readonly name: "serving_region_mode"; decode(value: string): "route" | "block" }] } }
}

/**
 * ```sql
 * WITH params AS (
 *   SELECT :creatorUserId::uuid AS user_id
 * ),
 * new_app AS (
 *   INSERT INTO public.apps (
 *     owner_org,
 *     app_id,
 *     icon_url,
 *     name,
 *     retention,
 *     default_upload_channel,
 *     need_onboarding,
 *     created_from_onboarding,
 *     existing_app,
 *     ios_store_url,
 *     android_store_url,
 *     onboarding
 *   )
 *   VALUES (
 *     :ownerOrg::uuid,
 *     :appId,
 *     :iconUrl,
 *     :name,
 *     :retention::bigint,
 *     :defaultUploadChannel,
 *     :needOnboarding::boolean,
 *     :createdFromOnboarding::boolean,
 *     :existingApp::boolean,
 *     :iosStoreUrl::nullable(text),
 *     :androidStoreUrl::nullable(text),
 *     :onboarding::jsonb
 *   )
 *   RETURNING *
 * ),
 * creator_binding AS (
 *   INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, granted_by, reason, is_direct)
 *   SELECT public.rbac_principal_user(), params.user_id, r.id, public.rbac_scope_app(), new_app.owner_org, new_app.id, params.user_id, 'App creator', true
 *   FROM new_app
 *   CROSS JOIN params
 *   JOIN public.roles r ON r.name = public.rbac_role_app_admin() AND r.scope_type = public.rbac_scope_app()
 *   WHERE NOT public.rbac_check_permission_direct(public.rbac_perm_app_update_settings(), params.user_id, new_app.owner_org, new_app.app_id, NULL::bigint, NULL::text)
 *   ON CONFLICT DO NOTHING
 * )
 * SELECT * FROM new_app
 * ```
 */
export const createAppWithCreatorBinding = reylo.definePostgresQuery({
  sql: "WITH params AS (\n  SELECT :creatorUserId::uuid AS user_id\n),\nnew_app AS (\n  INSERT INTO public.apps (\n    owner_org,\n    app_id,\n    icon_url,\n    name,\n    retention,\n    default_upload_channel,\n    need_onboarding,\n    created_from_onboarding,\n    existing_app,\n    ios_store_url,\n    android_store_url,\n    onboarding\n  )\n  VALUES (\n    :ownerOrg::uuid,\n    :appId,\n    :iconUrl,\n    :name,\n    :retention::bigint,\n    :defaultUploadChannel,\n    :needOnboarding::boolean,\n    :createdFromOnboarding::boolean,\n    :existingApp::boolean,\n    :iosStoreUrl::nullable(text),\n    :androidStoreUrl::nullable(text),\n    :onboarding::jsonb\n  )\n  RETURNING *\n),\ncreator_binding AS (\n  INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, granted_by, reason, is_direct)\n  SELECT public.rbac_principal_user(), params.user_id, r.id, public.rbac_scope_app(), new_app.owner_org, new_app.id, params.user_id, 'App creator', true\n  FROM new_app\n  CROSS JOIN params\n  JOIN public.roles r ON r.name = public.rbac_role_app_admin() AND r.scope_type = public.rbac_scope_app()\n  WHERE NOT public.rbac_check_permission_direct(public.rbac_perm_app_update_settings(), params.user_id, new_app.owner_org, new_app.app_id, NULL::bigint, NULL::text)\n  ON CONFLICT DO NOTHING\n)\nSELECT * FROM new_app\n",
  params: ["creatorUserId","ownerOrg","appId","iconUrl","name","retention","defaultUploadChannel","needOnboarding","createdFromOnboarding","existingApp","iosStoreUrl","androidStoreUrl","onboarding"],
  cardinality: "one",
  text: "WITH params AS (\n  SELECT $1::uuid AS user_id\n),\nnew_app AS (\n  INSERT INTO public.apps (\n    owner_org,\n    app_id,\n    icon_url,\n    name,\n    retention,\n    default_upload_channel,\n    need_onboarding,\n    created_from_onboarding,\n    existing_app,\n    ios_store_url,\n    android_store_url,\n    onboarding\n  )\n  VALUES (\n    $2::uuid,\n    $3,\n    $4,\n    $5,\n    $6::bigint,\n    $7,\n    $8::boolean,\n    $9::boolean,\n    $10::boolean,\n    $11::text,\n    $12::text,\n    $13::jsonb\n  )\n  RETURNING *\n),\ncreator_binding AS (\n  INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, granted_by, reason, is_direct)\n  SELECT public.rbac_principal_user(), params.user_id, r.id, public.rbac_scope_app(), new_app.owner_org, new_app.id, params.user_id, 'App creator', true\n  FROM new_app\n  CROSS JOIN params\n  JOIN public.roles r ON r.name = public.rbac_role_app_admin() AND r.scope_type = public.rbac_scope_app()\n  WHERE NOT public.rbac_check_permission_direct(public.rbac_perm_app_update_settings(), params.user_id, new_app.owner_org, new_app.app_id, NULL::bigint, NULL::text)\n  ON CONFLICT DO NOTHING\n)\nSELECT * FROM new_app",
  order: ["creatorUserId","ownerOrg","appId","iconUrl","name","retention","defaultUploadChannel","needOnboarding","createdFromOnboarding","existingApp","iosStoreUrl","androidStoreUrl","onboarding"],
  marks: [[26,28],[328,330],[342,344],[350,352],[358,360],[366,368],[382,384],[390,392],[407,409],[424,427],[442,445],[457,460],[472,475]],
  inputs: {"creatorUserId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"iconUrl":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"name":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":true},"retention":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"defaultUploadChannel":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"needOnboarding":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"createdFromOnboarding":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"existingApp":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"iosStoreUrl":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"androidStoreUrl":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"onboarding":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false}},
  columns: [["created_at","timestamptz"],["app_id","text"],["icon_url","text"],["user_id","text"],["name","text"],["last_version","text"],["updated_at","timestamptz"],["id","text"],["retention","int8"],["owner_org","text"],["default_upload_channel","text"],["transfer_history","json[]"],["channel_device_count","int8"],["manifest_bundle_count","int8"],["expose_metadata","bool"],["allow_preview","bool"],["allow_device_custom_id","bool"],["need_onboarding","bool"],["existing_app","bool"],["ios_store_url","text"],["android_store_url","text"],["build_timeout_seconds","int8"],["build_timeout_updated_at","timestamptz"],["block_provider_infra_requests","bool"],["rollout_channel_count","int8"],["rollout_paused_version_names","text[]"],["created_from_onboarding","bool"],["onboarding_completed_at","timestamptz"],["onboarding","json"],["device_data_collection","json"],["bundle_incompatible_alert","text"],["serving_regions","text[]"],["serving_region_mode","text"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "created_at": v[0], "app_id": v[1], "icon_url": v[2], "user_id": v[3], "name": v[4], "last_version": v[5], "updated_at": v[6], "id": v[7], "retention": v[8], "owner_org": v[9], "default_upload_channel": v[10], "transfer_history": v[11], "channel_device_count": v[12], "manifest_bundle_count": v[13], "expose_metadata": v[14], "allow_preview": v[15], "allow_device_custom_id": v[16], "need_onboarding": v[17], "existing_app": v[18], "ios_store_url": v[19], "android_store_url": v[20], "build_timeout_seconds": v[21], "build_timeout_updated_at": v[22], "block_provider_infra_requests": v[23], "rollout_channel_count": v[24], "rollout_paused_version_names": v[25], "created_from_onboarding": v[26], "onboarding_completed_at": v[27], "onboarding": v[28], "device_data_collection": v[29], "bundle_incompatible_alert": v[30], "serving_regions": v[31], "serving_region_mode": v[32] }),
  jsonWriter: reylo.jsonWriter,
  dimensions: reylo.arrayDimensions,
  source: "supabase/functions/_backend/public/app_queries/app/create_app_with_creator_binding.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{
  creatorUserId: string;
  ownerOrg: string;
  appId: string;
  iconUrl: string;
  name?: string | null;
  retention: number | bigint | string;
  defaultUploadChannel: string;
  /** True while the app is in the guided onboarding flow and may contain temporary onboarding/demo data. */
  needOnboarding: boolean;
  /** True when the app was created from the guided CLI onboarding flow. */
  createdFromOnboarding: boolean;
  /** True when the customer already has an existing mobile app and the CLI should not scaffold a fresh Capacitor app during onboarding. */
  existingApp: boolean;
  /** Optional App Store URL collected during onboarding to prefill metadata for existing apps. */
  iosStoreUrl?: string | null;
  /** Optional Google Play URL collected during onboarding to prefill metadata for existing apps. */
  androidStoreUrl?: string | null;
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
}, {
  created_at: string | null;
  app_id: string;
  icon_url: string;
  user_id: string | null;
  name: string | null;
  last_version: string | null;
  updated_at: string | null;
  /** UUID scope id for RBAC (app-level roles reference this id). */
  id: string | null;
  retention: bigint;
  owner_org: string;
  default_upload_channel: string;
  transfer_history: Json[] | null;
  channel_device_count: bigint;
  manifest_bundle_count: bigint;
  /** When true, bundle link and comment metadata are exposed to the plugin in update responses */
  expose_metadata: boolean;
  /** When true, bundle preview is enabled for this app */
  allow_preview: boolean;
  /** When true, devices can persist custom_id via unauthenticated /stats telemetry. When false, custom_id is ignored and a customIdBlocked stat is emitted. */
  allow_device_custom_id: boolean;
  /** True while the app is in the guided onboarding flow and may contain temporary onboarding/demo data. */
  need_onboarding: boolean;
  /** True when the customer already has an existing mobile app and the CLI should not scaffold a fresh Capacitor app during onboarding. */
  existing_app: boolean;
  /** Optional App Store URL collected during onboarding to prefill metadata for existing apps. */
  ios_store_url: string | null;
  /** Optional Google Play URL collected during onboarding to prefill metadata for existing apps. */
  android_store_url: string | null;
  /** Maximum native cloud build runtime in seconds before the job is cancelled and billable time is capped. */
  build_timeout_seconds: bigint;
  /** Timestamp when the native cloud build timeout setting last changed. */
  build_timeout_updated_at: string;
  /** When true, /updates, /stats, and /channel_self block known Google/Apple infrastructure IPs. Existing apps default to false; newly created apps default to true. */
  block_provider_infra_requests: boolean;
  rollout_channel_count: bigint;
  rollout_paused_version_names: (string | null)[];
  /** True when the app was created from the guided CLI onboarding flow. */
  created_from_onboarding: boolean;
  /** Timestamp when the guided onboarding flow was completed for this app. */
  onboarding_completed_at: string | null;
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
  /** Per-app flags for optional device telemetry persisted to stats/devices. Update routing may still use request fields when a flag is false. Missing keys default to true. */
  device_data_collection: Json;
  /** Default sends incompatible bundle alerts for default download channels. All includes every channel unless overridden. */
  bundle_incompatible_alert: "default" | "all";
  /** Requested regional plugin metadata reads. Activated by strongly consistent serving-policy publication. Does not restrict global replication or bundle storage. */
  serving_regions: (string | null)[];
  /** route accepts all ingress regions; block rejects trusted ingress outside serving_regions. Requested settings remain pending until published. */
  serving_region_mode: "route" | "block";
}, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": createAppWithCreatorBinding.StandardQuery;
};
export declare namespace createAppWithCreatorBinding {
  type Params = {
    creatorUserId: string;
    ownerOrg: string;
    appId: string;
    iconUrl: string;
    name?: string | null;
    retention: number | bigint | string;
    defaultUploadChannel: string;
    /** True while the app is in the guided onboarding flow and may contain temporary onboarding/demo data. */
    needOnboarding: boolean;
    /** True when the app was created from the guided CLI onboarding flow. */
    createdFromOnboarding: boolean;
    /** True when the customer already has an existing mobile app and the CLI should not scaffold a fresh Capacitor app during onboarding. */
    existingApp: boolean;
    /** Optional App Store URL collected during onboarding to prefill metadata for existing apps. */
    iosStoreUrl?: string | null;
    /** Optional Google Play URL collected during onboarding to prefill metadata for existing apps. */
    androidStoreUrl?: string | null;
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
  };
  type Row = {
    created_at: string | null;
    app_id: string;
    icon_url: string;
    user_id: string | null;
    name: string | null;
    last_version: string | null;
    updated_at: string | null;
    /** UUID scope id for RBAC (app-level roles reference this id). */
    id: string | null;
    retention: bigint;
    owner_org: string;
    default_upload_channel: string;
    transfer_history: Json[] | null;
    channel_device_count: bigint;
    manifest_bundle_count: bigint;
    /** When true, bundle link and comment metadata are exposed to the plugin in update responses */
    expose_metadata: boolean;
    /** When true, bundle preview is enabled for this app */
    allow_preview: boolean;
    /** When true, devices can persist custom_id via unauthenticated /stats telemetry. When false, custom_id is ignored and a customIdBlocked stat is emitted. */
    allow_device_custom_id: boolean;
    /** True while the app is in the guided onboarding flow and may contain temporary onboarding/demo data. */
    need_onboarding: boolean;
    /** True when the customer already has an existing mobile app and the CLI should not scaffold a fresh Capacitor app during onboarding. */
    existing_app: boolean;
    /** Optional App Store URL collected during onboarding to prefill metadata for existing apps. */
    ios_store_url: string | null;
    /** Optional Google Play URL collected during onboarding to prefill metadata for existing apps. */
    android_store_url: string | null;
    /** Maximum native cloud build runtime in seconds before the job is cancelled and billable time is capped. */
    build_timeout_seconds: bigint;
    /** Timestamp when the native cloud build timeout setting last changed. */
    build_timeout_updated_at: string;
    /** When true, /updates, /stats, and /channel_self block known Google/Apple infrastructure IPs. Existing apps default to false; newly created apps default to true. */
    block_provider_infra_requests: boolean;
    rollout_channel_count: bigint;
    rollout_paused_version_names: (string | null)[];
    /** True when the app was created from the guided CLI onboarding flow. */
    created_from_onboarding: boolean;
    /** Timestamp when the guided onboarding flow was completed for this app. */
    onboarding_completed_at: string | null;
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
    /** Per-app flags for optional device telemetry persisted to stats/devices. Update routing may still use request fields when a flag is false. Missing keys default to true. */
    device_data_collection: Json;
    /** Default sends incompatible bundle alerts for default download channels. All includes every channel unless overridden. */
    bundle_incompatible_alert: "default" | "all";
    /** Requested regional plugin metadata reads. Activated by strongly consistent serving-policy publication. Does not restrict global replication or bundle storage. */
    serving_regions: (string | null)[];
    /** route accepts all ingress regions; block rejects trusted ingress outside serving_regions. Requested settings remain pending until published. */
    serving_region_mode: "route" | "block";
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "created_at"; decode(value: string): string }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "icon_url"; decode(value: string): string }, { readonly name: "user_id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "last_version"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "id"; decode(value: string): string }, { readonly name: "retention"; decode(value: string): bigint }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "default_upload_channel"; decode(value: string): string }, { readonly name: "transfer_history"; decode(value: string): Json[] }, { readonly name: "channel_device_count"; decode(value: string): bigint }, { readonly name: "manifest_bundle_count"; decode(value: string): bigint }, { readonly name: "expose_metadata"; decode(value: string): boolean }, { readonly name: "allow_preview"; decode(value: string): boolean }, { readonly name: "allow_device_custom_id"; decode(value: string): boolean }, { readonly name: "need_onboarding"; decode(value: string): boolean }, { readonly name: "existing_app"; decode(value: string): boolean }, { readonly name: "ios_store_url"; decode(value: string): string }, { readonly name: "android_store_url"; decode(value: string): string }, { readonly name: "build_timeout_seconds"; decode(value: string): bigint }, { readonly name: "build_timeout_updated_at"; decode(value: string): string }, { readonly name: "block_provider_infra_requests"; decode(value: string): boolean }, { readonly name: "rollout_channel_count"; decode(value: string): bigint }, { readonly name: "rollout_paused_version_names"; decode(value: string): (string | null)[] }, { readonly name: "created_from_onboarding"; decode(value: string): boolean }, { readonly name: "onboarding_completed_at"; decode(value: string): string }, { readonly name: "onboarding"; decode(value: string): Json }, { readonly name: "device_data_collection"; decode(value: string): Json }, { readonly name: "bundle_incompatible_alert"; decode(value: string): "default" | "all" }, { readonly name: "serving_regions"; decode(value: string): (string | null)[] }, { readonly name: "serving_region_mode"; decode(value: string): "route" | "block" }] } }
}

/**
 * ```sql
 * DELETE FROM public.apikey_global_permissions
 * WHERE apikey_rbac_id = :apikeyRbacId::uuid
 * ```
 */
export const deleteApikeyGlobalPermissions = reylo.definePostgresQuery({
  sql: "DELETE FROM public.apikey_global_permissions\nWHERE apikey_rbac_id = :apikeyRbacId::uuid\n",
  params: ["apikeyRbacId"],
  cardinality: "none",
  text: "DELETE FROM public.apikey_global_permissions\nWHERE apikey_rbac_id = $1::uuid",
  order: ["apikeyRbacId"],
  marks: [[68,70]],
  inputs: {"apikeyRbacId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/public/app_queries/apikey/delete_apikey_global_permissions.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ apikeyRbacId: string }, never, "none", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "apikey_rbac_id" | "created_at" | "id" | "permission_key"; table: "apikey_global_permissions" };
  "23503": { constraint: "apikey_global_permissions_apikey_rbac_id_fkey" | "apikey_global_permissions_granted_by_fkey"; table: "apikey_global_permissions" | "apikeys" | "users" };
  "23505": { constraint: "apikey_global_permissions_pkey" | "apikey_global_permissions_rbac_permission_unique"; table: "apikey_global_permissions" };
  "23514": { constraint: "apikey_global_permissions_permission_key_not_empty"; table: "apikey_global_permissions" };
}>> & {
  readonly source: string;
  readonly "~standard": deleteApikeyGlobalPermissions.StandardQuery;
};
export declare namespace deleteApikeyGlobalPermissions {
  type Params = { apikeyRbacId: string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "apikey_rbac_id" | "created_at" | "id" | "permission_key"; table: "apikey_global_permissions" };
    "23503": { constraint: "apikey_global_permissions_apikey_rbac_id_fkey" | "apikey_global_permissions_granted_by_fkey"; table: "apikey_global_permissions" | "apikeys" | "users" };
    "23505": { constraint: "apikey_global_permissions_pkey" | "apikey_global_permissions_rbac_permission_unique"; table: "apikey_global_permissions" };
    "23514": { constraint: "apikey_global_permissions_permission_key_not_empty"; table: "apikey_global_permissions" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * DELETE FROM public.role_bindings
 * WHERE role_bindings.principal_type = public.rbac_principal_apikey()
 *   AND role_bindings.principal_id = :apikeyRbacId::uuid
 * ```
 */
export const deleteApikeyRoleBindings = reylo.definePostgresQuery({
  sql: "DELETE FROM public.role_bindings\nWHERE role_bindings.principal_type = public.rbac_principal_apikey()\n  AND role_bindings.principal_id = :apikeyRbacId::uuid\n",
  params: ["apikeyRbacId"],
  cardinality: "none",
  text: "DELETE FROM public.role_bindings\nWHERE role_bindings.principal_type = public.rbac_principal_apikey()\n  AND role_bindings.principal_id = $1::uuid",
  order: ["apikeyRbacId"],
  marks: [[136,138]],
  inputs: {"apikeyRbacId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/public/app_queries/apikey/delete_apikey_role_bindings.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ apikeyRbacId: string }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": deleteApikeyRoleBindings.StandardQuery;
};
export declare namespace deleteApikeyRoleBindings {
  type Params = { apikeyRbacId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * DELETE FROM public.apps
 * WHERE app_id = :appId
 * ```
 */
export const deleteAppByAppId = reylo.definePostgresQuery({
  sql: "DELETE FROM public.apps\nWHERE app_id = :appId\n",
  params: ["appId"],
  cardinality: "none",
  text: "DELETE FROM public.apps\nWHERE app_id = $1",
  order: ["appId"],
  marks: [[39,41]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/public/app_queries/app/delete_app_by_app_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": deleteAppByAppId.StandardQuery;
};
export declare namespace deleteAppByAppId {
  type Params = { appId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * DELETE FROM public.app_metrics_cache
 * WHERE org_id = :ownerOrg::uuid
 * ```
 */
export const deleteAppMetricsCacheByOrg = reylo.definePostgresQuery({
  sql: "DELETE FROM public.app_metrics_cache\nWHERE org_id = :ownerOrg::uuid\n",
  params: ["ownerOrg"],
  cardinality: "none",
  text: "DELETE FROM public.app_metrics_cache\nWHERE org_id = $1::uuid",
  order: ["ownerOrg"],
  marks: [[52,54]],
  inputs: {"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/public/app_queries/app/delete_app_metrics_cache_by_org.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ ownerOrg: string }, never, "none", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "cached_at" | "end_date" | "id" | "org_id" | "response" | "start_date"; table: "app_metrics_cache" };
  "23503": { constraint: "app_metrics_cache_org_id_fkey"; table: "app_metrics_cache" | "orgs" };
  "23505": { constraint: "app_metrics_cache_org_id_key" | "app_metrics_cache_pkey"; table: "app_metrics_cache" };
  "23514": { table: "app_metrics_cache" };
}>> & {
  readonly source: string;
  readonly "~standard": deleteAppMetricsCacheByOrg.StandardQuery;
};
export declare namespace deleteAppMetricsCacheByOrg {
  type Params = { ownerOrg: string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "cached_at" | "end_date" | "id" | "org_id" | "response" | "start_date"; table: "app_metrics_cache" };
    "23503": { constraint: "app_metrics_cache_org_id_fkey"; table: "app_metrics_cache" | "orgs" };
    "23505": { constraint: "app_metrics_cache_org_id_key" | "app_metrics_cache_pkey"; table: "app_metrics_cache" };
    "23514": { table: "app_metrics_cache" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * DELETE FROM public.channels
 * WHERE id = :channelId::bigint
 *   AND app_id = :appId
 * RETURNING id
 * ```
 */
export const deleteChannelByIdAndApp = reylo.definePostgresQuery({
  sql: "DELETE FROM public.channels\nWHERE id = :channelId::bigint\n  AND app_id = :appId\nRETURNING id\n",
  params: ["channelId","appId"],
  cardinality: "maybeOne",
  text: "DELETE FROM public.channels\nWHERE id = $1::bigint\n  AND app_id = $2\nRETURNING id",
  order: ["channelId","appId"],
  marks: [[39,41],[65,67]],
  inputs: {"channelId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0] }),
  source: "supabase/functions/_backend/public/app_queries/channel/delete_channel_by_id_and_app.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ channelId: number | bigint | string; appId: string }, { id: bigint }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": deleteChannelByIdAndApp.StandardQuery;
};
export declare namespace deleteChannelByIdAndApp {
  type Params = { channelId: number | bigint | string; appId: string };
  type Row = { id: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * DELETE FROM public.channels
 * WHERE id = :channelId::bigint AND app_id = :appId AND name = :name
 * RETURNING id
 * ```
 */
export const deleteChannelByIdAppName = reylo.definePostgresQuery({
  sql: "DELETE FROM public.channels\nWHERE id = :channelId::bigint AND app_id = :appId AND name = :name\nRETURNING id\n",
  params: ["channelId","appId","name"],
  cardinality: "maybeOne",
  text: "DELETE FROM public.channels\nWHERE id = $1::bigint AND app_id = $2 AND name = $3\nRETURNING id",
  order: ["channelId","appId","name"],
  marks: [[39,41],[63,65],[77,79]],
  inputs: {"channelId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"name":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0] }),
  source: "supabase/functions/_backend/public/app_queries/channel/delete_channel_by_id_app_name.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ channelId: number | bigint | string; appId: string; name: string }, { id: bigint }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": deleteChannelByIdAppName.StandardQuery;
};
export declare namespace deleteChannelByIdAppName {
  type Params = { channelId: number | bigint | string; appId: string; name: string };
  type Row = { id: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * DELETE FROM public.channel_devices
 * WHERE app_id = :appId
 *   AND (device_id = ANY(:candidateDeviceIds::text[]) OR LOWER(BTRIM(device_id, E' \t\r\n')) = :normalizedDeviceId)
 * ```
 */
export const deleteChannelDeviceOverride = reylo.definePostgresQuery({
  sql: "DELETE FROM public.channel_devices\nWHERE app_id = :appId\n  AND (device_id = ANY(:candidateDeviceIds::text[]) OR LOWER(BTRIM(device_id, E' \\t\\r\\n')) = :normalizedDeviceId)\n",
  params: ["appId","candidateDeviceIds","normalizedDeviceId"],
  cardinality: "none",
  text: "DELETE FROM public.channel_devices\nWHERE app_id = $1\n  AND (device_id = ANY($2::text[]) OR LOWER(BTRIM(device_id, E' \\t\\r\\n')) = $3)",
  order: ["appId","candidateDeviceIds","normalizedDeviceId"],
  marks: [[50,52],[76,78],[129,131]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"candidateDeviceIds":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"normalizedDeviceId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/public/app_queries/device/delete_channel_device_override.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; candidateDeviceIds: string[]; normalizedDeviceId: string }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": deleteChannelDeviceOverride.StandardQuery;
};
export declare namespace deleteChannelDeviceOverride {
  type Params = { appId: string; candidateDeviceIds: string[]; normalizedDeviceId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * DELETE FROM public.app_ota_key_vault v
 * USING public.apps a
 * WHERE v.app_id = :appId AND a.app_id = v.app_id
 * RETURNING a.owner_org, v.public_key_sha256, v.revision
 * ```
 */
export const deleteOtaKeyVault = reylo.definePostgresQuery({
  sql: "DELETE FROM public.app_ota_key_vault v\nUSING public.apps a\nWHERE v.app_id = :appId AND a.app_id = v.app_id\nRETURNING a.owner_org, v.public_key_sha256, v.revision\n",
  params: ["appId"],
  cardinality: "maybeOne",
  text: "DELETE FROM public.app_ota_key_vault v\nUSING public.apps a\nWHERE v.app_id = $1 AND a.app_id = v.app_id\nRETURNING a.owner_org, v.public_key_sha256, v.revision",
  order: ["appId"],
  marks: [[76,78]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["owner_org","text"],["public_key_sha256","text"],["revision","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "owner_org": v[0], "public_key_sha256": v[1], "revision": v[2] }),
  source: "supabase/functions/_backend/public/app_queries/app/delete_ota_key_vault.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, {
  owner_org: string;
  /** SHA-256 of the PKCS#1 DER public key paired with the encrypted private key. */
  public_key_sha256: string;
  revision: bigint;
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": deleteOtaKeyVault.StandardQuery;
};
export declare namespace deleteOtaKeyVault {
  type Params = { appId: string };
  type Row = {
    owner_org: string;
    /** SHA-256 of the PKCS#1 DER public key paired with the encrypted private key. */
    public_key_sha256: string;
    revision: bigint;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "owner_org"; decode(value: string): string }, { readonly name: "public_key_sha256"; decode(value: string): string }, { readonly name: "revision"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * DELETE FROM public.app_ota_key_vault v
 * USING public.apps a
 * WHERE v.app_id = :appId AND a.app_id = v.app_id AND v.revision = :expectedRevision::bigint
 * RETURNING a.owner_org, v.public_key_sha256, v.revision
 * ```
 */
export const deleteOtaKeyVaultCas = reylo.definePostgresQuery({
  sql: "DELETE FROM public.app_ota_key_vault v\nUSING public.apps a\nWHERE v.app_id = :appId AND a.app_id = v.app_id AND v.revision = :expectedRevision::bigint\nRETURNING a.owner_org, v.public_key_sha256, v.revision\n",
  params: ["appId","expectedRevision"],
  cardinality: "maybeOne",
  text: "DELETE FROM public.app_ota_key_vault v\nUSING public.apps a\nWHERE v.app_id = $1 AND a.app_id = v.app_id AND v.revision = $2::bigint\nRETURNING a.owner_org, v.public_key_sha256, v.revision",
  order: ["appId","expectedRevision"],
  marks: [[76,78],[120,122]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"expectedRevision":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["owner_org","text"],["public_key_sha256","text"],["revision","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "owner_org": v[0], "public_key_sha256": v[1], "revision": v[2] }),
  source: "supabase/functions/_backend/public/app_queries/app/delete_ota_key_vault_cas.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; expectedRevision: number | bigint | string }, {
  owner_org: string;
  /** SHA-256 of the PKCS#1 DER public key paired with the encrypted private key. */
  public_key_sha256: string;
  revision: bigint;
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": deleteOtaKeyVaultCas.StandardQuery;
};
export declare namespace deleteOtaKeyVaultCas {
  type Params = { appId: string; expectedRevision: number | bigint | string };
  type Row = {
    owner_org: string;
    /** SHA-256 of the PKCS#1 DER public key paired with the encrypted private key. */
    public_key_sha256: string;
    revision: bigint;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "owner_org"; decode(value: string): string }, { readonly name: "public_key_sha256"; decode(value: string): string }, { readonly name: "revision"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * DELETE FROM public.apikeys
 * WHERE user_id = :userId::uuid AND id = :id::bigint
 * RETURNING id
 * ```
 */
export const deleteOwnedApikeyById = reylo.definePostgresQuery({
  sql: "DELETE FROM public.apikeys\nWHERE user_id = :userId::uuid AND id = :id::bigint\nRETURNING id\n",
  params: ["userId","id"],
  cardinality: "maybeOne",
  text: "DELETE FROM public.apikeys\nWHERE user_id = $1::uuid AND id = $2::bigint\nRETURNING id",
  order: ["userId","id"],
  marks: [[43,45],[61,63]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"id":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0] }),
  source: "supabase/functions/_backend/public/app_queries/apikey/delete_owned_apikey_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ userId: string; id: number | bigint | string }, { id: bigint }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": deleteOwnedApikeyById.StandardQuery;
};
export declare namespace deleteOwnedApikeyById {
  type Params = { userId: string; id: number | bigint | string };
  type Row = { id: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * DELETE FROM public.apikeys
 * WHERE user_id = :userId::uuid AND key = :key
 * RETURNING id
 * ```
 */
export const deleteOwnedApikeyByKey = reylo.definePostgresQuery({
  sql: "DELETE FROM public.apikeys\nWHERE user_id = :userId::uuid AND key = :key\nRETURNING id\n",
  params: ["userId","key"],
  cardinality: "many",
  text: "DELETE FROM public.apikeys\nWHERE user_id = $1::uuid AND key = $2\nRETURNING id",
  order: ["userId","key"],
  marks: [[43,45],[62,64]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"key":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0] }),
  source: "supabase/functions/_backend/public/app_queries/apikey/delete_owned_apikey_by_key.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ userId: string; key: string }, { id: bigint }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": deleteOwnedApikeyByKey.StandardQuery;
};
export declare namespace deleteOwnedApikeyByKey {
  type Params = { userId: string; key: string };
  type Row = { id: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * DELETE FROM public.channels
 * WHERE app_id = :appId::text AND version IS NULL AND updated_at = created_at
 *   AND name IN (SELECT channel_data.name FROM jsonb_to_recordset(:channelRows::jsonb) AS channel_data(name text))
 * ```
 */
export const deleteUntouchedDemoChannels = reylo.definePostgresQuery({
  sql: "DELETE FROM public.channels\nWHERE app_id = :appId::text AND version IS NULL AND updated_at = created_at\n  AND name IN (SELECT channel_data.name FROM jsonb_to_recordset(:channelRows::jsonb) AS channel_data(name text))\n",
  params: ["appId","channelRows"],
  cardinality: "none",
  text: "DELETE FROM public.channels\nWHERE app_id = $1::text AND version IS NULL AND updated_at = created_at\n  AND name IN (SELECT channel_data.name FROM jsonb_to_recordset($2::jsonb) AS channel_data(name text))",
  order: ["appId","channelRows"],
  marks: [[43,45],[164,166]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"channelRows":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false}},
  columns: [],
  jsonWriter: reylo.jsonWriter,
  source: "supabase/functions/_backend/public/app_queries/app/delete_untouched_demo_channels.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; channelRows: JsonInput }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": deleteUntouchedDemoChannels.StandardQuery;
};
export declare namespace deleteUntouchedDemoChannels {
  type Params = { appId: string; channelRows: JsonInput };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT
 *     :iosUrl::nullable(text) AS ios_url,
 *     :androidUrl::nullable(text) AS android_url
 * )
 * UPDATE public.apps
 * SET ios_store_url = COALESCE(NULLIF(public.apps.ios_store_url, ''), input.ios_url),
 *     android_store_url = COALESCE(NULLIF(public.apps.android_store_url, ''), input.android_url)
 * FROM input
 * WHERE public.apps.app_id = :appId
 *   AND (
 *     (input.ios_url IS NOT NULL AND NULLIF(public.apps.ios_store_url, '') IS NULL)
 *     OR (input.android_url IS NOT NULL AND NULLIF(public.apps.android_store_url, '') IS NULL)
 *   )
 * RETURNING public.apps.ios_store_url, public.apps.android_store_url
 * ```
 */
export const fillEmptyAppStoreUrls = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT\n    :iosUrl::nullable(text) AS ios_url,\n    :androidUrl::nullable(text) AS android_url\n)\nUPDATE public.apps\nSET ios_store_url = COALESCE(NULLIF(public.apps.ios_store_url, ''), input.ios_url),\n    android_store_url = COALESCE(NULLIF(public.apps.android_store_url, ''), input.android_url)\nFROM input\nWHERE public.apps.app_id = :appId\n  AND (\n    (input.ios_url IS NOT NULL AND NULLIF(public.apps.ios_store_url, '') IS NULL)\n    OR (input.android_url IS NOT NULL AND NULLIF(public.apps.android_store_url, '') IS NULL)\n  )\nRETURNING public.apps.ios_store_url, public.apps.android_store_url\n",
  params: ["iosUrl","androidUrl","appId"],
  cardinality: "many",
  text: "WITH input AS (\n  SELECT\n    $1::text AS ios_url,\n    $2::text AS android_url\n)\nUPDATE public.apps\nSET ios_store_url = COALESCE(NULLIF(public.apps.ios_store_url, ''), input.ios_url),\n    android_store_url = COALESCE(NULLIF(public.apps.android_store_url, ''), input.android_url)\nFROM input\nWHERE public.apps.app_id = $3\n  AND (\n    (input.ios_url IS NOT NULL AND NULLIF(public.apps.ios_store_url, '') IS NULL)\n    OR (input.android_url IS NOT NULL AND NULLIF(public.apps.android_store_url, '') IS NULL)\n  )\nRETURNING public.apps.ios_store_url, public.apps.android_store_url",
  order: ["iosUrl","androidUrl","appId"],
  marks: [[29,31],[54,56],[316,318]],
  inputs: {"iosUrl":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"androidUrl":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["ios_store_url","text"],["android_store_url","text"]],
  row: (v) => ({ "ios_store_url": v[0], "android_store_url": v[1] }),
  source: "supabase/functions/_backend/public/app_queries/app/fill_empty_app_store_urls.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ iosUrl?: string | null; androidUrl?: string | null; appId: string }, {
  /** Optional App Store URL collected during onboarding to prefill metadata for existing apps. */
  ios_store_url: string | null;
  /** Optional Google Play URL collected during onboarding to prefill metadata for existing apps. */
  android_store_url: string | null;
}, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": fillEmptyAppStoreUrls.StandardQuery;
};
export declare namespace fillEmptyAppStoreUrls {
  type Params = { iosUrl?: string | null; androidUrl?: string | null; appId: string };
  type Row = {
    /** Optional App Store URL collected during onboarding to prefill metadata for existing apps. */
    ios_store_url: string | null;
    /** Optional Google Play URL collected during onboarding to prefill metadata for existing apps. */
    android_store_url: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "ios_store_url"; decode(value: string): string }, { readonly name: "android_store_url"; decode(value: string): string }] } }
}

/**
 * ```sql
 * UPDATE public.app_versions
 * SET
 *   storage_provider = 'r2',
 *   r2_path = :bundlePath,
 *   checksum = CASE WHEN :setChecksum::boolean THEN :checksum::nullable(text) ELSE checksum END,
 *   min_update_version = CASE WHEN :setMinUpdateVersion::boolean THEN :minUpdateVersion::nullable(text) ELSE min_update_version END
 * WHERE id = :versionId::bigint
 *   AND storage_provider = 'r2-direct'
 *   AND deleted = false
 *   AND r2_path IS NULL
 * RETURNING id, checksum
 * ```
 */
export const finalizeUploadSessionVersion = reylo.definePostgresQuery({
  sql: "UPDATE public.app_versions\nSET\n  storage_provider = 'r2',\n  r2_path = :bundlePath,\n  checksum = CASE WHEN :setChecksum::boolean THEN :checksum::nullable(text) ELSE checksum END,\n  min_update_version = CASE WHEN :setMinUpdateVersion::boolean THEN :minUpdateVersion::nullable(text) ELSE min_update_version END\nWHERE id = :versionId::bigint\n  AND storage_provider = 'r2-direct'\n  AND deleted = false\n  AND r2_path IS NULL\nRETURNING id, checksum\n",
  params: ["bundlePath","setChecksum","checksum","setMinUpdateVersion","minUpdateVersion","versionId"],
  cardinality: "maybeOne",
  text: "UPDATE public.app_versions\nSET\n  storage_provider = 'r2',\n  r2_path = $1,\n  checksum = CASE WHEN $2::boolean THEN $3::text ELSE checksum END,\n  min_update_version = CASE WHEN $4::boolean THEN $5::text ELSE min_update_version END\nWHERE id = $6::bigint\n  AND storage_provider = 'r2-direct'\n  AND deleted = false\n  AND r2_path IS NULL\nRETURNING id, checksum",
  order: ["bundlePath","setChecksum","checksum","setMinUpdateVersion","minUpdateVersion","versionId"],
  marks: [[70,72],[97,99],[114,116],[175,177],[192,194],[240,242]],
  inputs: {"bundlePath":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":true},"setChecksum":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"checksum":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"setMinUpdateVersion":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"minUpdateVersion":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","int8"],["checksum","text"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "checksum": v[1] }),
  source: "supabase/functions/_backend/public/app_queries/bundle/finalize_upload_session_version.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ bundlePath?: string | null; setChecksum: boolean; checksum?: string | null; setMinUpdateVersion: boolean; minUpdateVersion?: string | null; versionId: number | bigint | string }, { id: bigint; checksum: string | null }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": finalizeUploadSessionVersion.StandardQuery;
};
export declare namespace finalizeUploadSessionVersion {
  type Params = { bundlePath?: string | null; setChecksum: boolean; checksum?: string | null; setMinUpdateVersion: boolean; minUpdateVersion?: string | null; versionId: number | bigint | string };
  type Row = { id: bigint; checksum: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "checksum"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id
 * FROM public.app_versions
 * WHERE app_id = :appId AND name = :version AND deleted = false
 * ```
 */
export const findActiveBundleIdsByName = reylo.definePostgresQuery({
  sql: "SELECT id\nFROM public.app_versions\nWHERE app_id = :appId AND name = :version AND deleted = false\n",
  params: ["appId","version"],
  cardinality: "maybeOne",
  text: "SELECT id\nFROM public.app_versions\nWHERE app_id = $1 AND name = $2 AND deleted = false",
  order: ["appId","version"],
  marks: [[50,52],[64,66]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"version":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0] }),
  source: "supabase/functions/_backend/public/app_queries/bundle/find_active_bundle_ids_by_name.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; version: string }, { id: bigint }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": findActiveBundleIdsByName.StandardQuery;
};
export declare namespace findActiveBundleIdsByName {
  type Params = { appId: string; version: string };
  type Row = { id: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * SELECT id
 * FROM public.app_versions
 * WHERE app_id = :appId AND id = :versionId::bigint
 * ```
 */
export const findBundleIdsByAppAndId = reylo.definePostgresQuery({
  sql: "SELECT id\nFROM public.app_versions\nWHERE app_id = :appId AND id = :versionId::bigint\n",
  params: ["appId","versionId"],
  cardinality: "maybeOne",
  text: "SELECT id\nFROM public.app_versions\nWHERE app_id = $1 AND id = $2::bigint",
  order: ["appId","versionId"],
  marks: [[50,52],[62,64]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0] }),
  source: "supabase/functions/_backend/public/app_queries/bundle/find_bundle_ids_by_app_and_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; versionId: number | bigint | string }, { id: bigint }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": findBundleIdsByAppAndId.StandardQuery;
};
export declare namespace findBundleIdsByAppAndId {
  type Params = { appId: string; versionId: number | bigint | string };
  type Row = { id: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * SELECT id
 * FROM public.channels
 * WHERE app_id = :appId AND name = :name
 * LIMIT 2
 * ```
 */
export const findChannelIdsByAppAndName = reylo.definePostgresQuery({
  sql: "SELECT id\nFROM public.channels\nWHERE app_id = :appId AND name = :name\nLIMIT 2\n",
  params: ["appId","name"],
  cardinality: "maybeOne",
  text: "SELECT id\nFROM public.channels\nWHERE app_id = $1 AND name = $2\nLIMIT 2",
  order: ["appId","name"],
  marks: [[46,48],[60,62]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"name":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0] }),
  source: "supabase/functions/_backend/public/app_queries/app/find_channel_ids_by_app_and_name.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; name: string }, { id: bigint }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": findChannelIdsByAppAndName.StandardQuery;
};
export declare namespace findChannelIdsByAppAndName {
  type Params = { appId: string; name: string };
  type Row = { id: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * SELECT id
 * FROM public.app_versions
 * WHERE app_id = :appId AND name = :name AND deleted = false
 * ORDER BY id DESC
 * LIMIT 1
 * ```
 */
export const findLatestActiveBundleIdByName = reylo.definePostgresQuery({
  sql: "SELECT id\nFROM public.app_versions\nWHERE app_id = :appId AND name = :name AND deleted = false\nORDER BY id DESC\nLIMIT 1\n",
  params: ["appId","name"],
  cardinality: "maybeOne",
  text: "SELECT id\nFROM public.app_versions\nWHERE app_id = $1 AND name = $2 AND deleted = false\nORDER BY id DESC\nLIMIT 1",
  order: ["appId","name"],
  marks: [[50,52],[64,66]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"name":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0] }),
  source: "supabase/functions/_backend/public/app_queries/bundle/find_latest_active_bundle_id_by_name.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; name: string }, { id: bigint }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": findLatestActiveBundleIdByName.StandardQuery;
};
export declare namespace findLatestActiveBundleIdByName {
  type Params = { appId: string; name: string };
  type Row = { id: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * SELECT child_binding.id
 * FROM public.role_bindings AS child_binding
 * INNER JOIN public.roles AS child_role
 *   ON child_role.id = child_binding.role_id
 *   AND child_role.scope_type = child_binding.scope_type
 * INNER JOIN public.role_bindings AS parent_binding
 *   ON parent_binding.id = child_binding.parent_binding_id
 * INNER JOIN public.roles AS parent_role
 *   ON parent_role.id = parent_binding.role_id
 *   AND parent_role.scope_type = parent_binding.scope_type
 * WHERE child_binding.principal_type = public.rbac_principal_apikey()
 *   AND child_binding.principal_id = :apikeyRbacId::uuid
 *   AND child_binding.scope_type = public.rbac_scope_channel()
 *   AND child_binding.org_id = :ownerOrg::uuid
 *   AND child_binding.channel_id = :channelRbacId::uuid
 *   AND child_binding.is_direct IS FALSE
 *   AND child_role.name = 'channel_preview'
 *   AND parent_binding.principal_type = child_binding.principal_type
 *   AND parent_binding.principal_id = child_binding.principal_id
 *   AND parent_binding.scope_type = public.rbac_scope_app()
 *   AND parent_binding.org_id = child_binding.org_id
 *   AND parent_binding.app_id = child_binding.app_id
 *   AND parent_role.name = 'app_preview'
 *   AND (parent_binding.expires_at IS NULL OR parent_binding.expires_at > pg_catalog.now())
 * LIMIT 1
 * FOR KEY SHARE OF child_binding, parent_binding
 * ```
 */
export const findPreviewChannelBindingForKeyShare = reylo.definePostgresQuery({
  sql: "SELECT child_binding.id\nFROM public.role_bindings AS child_binding\nINNER JOIN public.roles AS child_role\n  ON child_role.id = child_binding.role_id\n  AND child_role.scope_type = child_binding.scope_type\nINNER JOIN public.role_bindings AS parent_binding\n  ON parent_binding.id = child_binding.parent_binding_id\nINNER JOIN public.roles AS parent_role\n  ON parent_role.id = parent_binding.role_id\n  AND parent_role.scope_type = parent_binding.scope_type\nWHERE child_binding.principal_type = public.rbac_principal_apikey()\n  AND child_binding.principal_id = :apikeyRbacId::uuid\n  AND child_binding.scope_type = public.rbac_scope_channel()\n  AND child_binding.org_id = :ownerOrg::uuid\n  AND child_binding.channel_id = :channelRbacId::uuid\n  AND child_binding.is_direct IS FALSE\n  AND child_role.name = 'channel_preview'\n  AND parent_binding.principal_type = child_binding.principal_type\n  AND parent_binding.principal_id = child_binding.principal_id\n  AND parent_binding.scope_type = public.rbac_scope_app()\n  AND parent_binding.org_id = child_binding.org_id\n  AND parent_binding.app_id = child_binding.app_id\n  AND parent_role.name = 'app_preview'\n  AND (parent_binding.expires_at IS NULL OR parent_binding.expires_at > pg_catalog.now())\nLIMIT 1\nFOR KEY SHARE OF child_binding, parent_binding\n",
  params: ["apikeyRbacId","ownerOrg","channelRbacId"],
  cardinality: "maybeOne",
  text: "SELECT child_binding.id\nFROM public.role_bindings AS child_binding\nINNER JOIN public.roles AS child_role\n  ON child_role.id = child_binding.role_id\n  AND child_role.scope_type = child_binding.scope_type\nINNER JOIN public.role_bindings AS parent_binding\n  ON parent_binding.id = child_binding.parent_binding_id\nINNER JOIN public.roles AS parent_role\n  ON parent_role.id = parent_binding.role_id\n  AND parent_role.scope_type = parent_binding.scope_type\nWHERE child_binding.principal_type = public.rbac_principal_apikey()\n  AND child_binding.principal_id = $1::uuid\n  AND child_binding.scope_type = public.rbac_scope_channel()\n  AND child_binding.org_id = $2::uuid\n  AND child_binding.channel_id = $3::uuid\n  AND child_binding.is_direct IS FALSE\n  AND child_role.name = 'channel_preview'\n  AND parent_binding.principal_type = child_binding.principal_type\n  AND parent_binding.principal_id = child_binding.principal_id\n  AND parent_binding.scope_type = public.rbac_scope_app()\n  AND parent_binding.org_id = child_binding.org_id\n  AND parent_binding.app_id = child_binding.app_id\n  AND parent_role.name = 'app_preview'\n  AND (parent_binding.expires_at IS NULL OR parent_binding.expires_at > pg_catalog.now())\nLIMIT 1\nFOR KEY SHARE OF child_binding, parent_binding",
  order: ["apikeyRbacId","ownerOrg","channelRbacId"],
  marks: [[554,556],[653,655],[695,697]],
  inputs: {"apikeyRbacId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"channelRbacId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  source: "supabase/functions/_backend/public/app_queries/channel/find_preview_channel_binding_for_key_share.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ apikeyRbacId: string; ownerOrg: string; channelRbacId: string }, { id: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": findPreviewChannelBindingForKeyShare.StandardQuery;
};
export declare namespace findPreviewChannelBindingForKeyShare {
  type Params = { apikeyRbacId: string; ownerOrg: string; channelRbacId: string };
  type Row = { id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT *
 * FROM public.apps
 * WHERE app_id = :appId
 * ```
 */
export const getAppByAppId = reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.apps\nWHERE app_id = :appId\n",
  params: ["appId"],
  cardinality: "maybeOne",
  text: "SELECT *\nFROM public.apps\nWHERE app_id = $1",
  order: ["appId"],
  marks: [[41,43]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["created_at","timestamptz"],["app_id","text"],["icon_url","text"],["user_id","text"],["name","text"],["last_version","text"],["updated_at","timestamptz"],["id","text"],["retention","int8"],["owner_org","text"],["default_upload_channel","text"],["transfer_history","json[]"],["channel_device_count","int8"],["manifest_bundle_count","int8"],["expose_metadata","bool"],["allow_preview","bool"],["allow_device_custom_id","bool"],["need_onboarding","bool"],["existing_app","bool"],["ios_store_url","text"],["android_store_url","text"],["build_timeout_seconds","int8"],["build_timeout_updated_at","timestamptz"],["block_provider_infra_requests","bool"],["rollout_channel_count","int8"],["rollout_paused_version_names","text[]"],["created_from_onboarding","bool"],["onboarding_completed_at","timestamptz"],["onboarding","json"],["device_data_collection","json"],["bundle_incompatible_alert","text"],["serving_regions","text[]"],["serving_region_mode","text"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "created_at": v[0], "app_id": v[1], "icon_url": v[2], "user_id": v[3], "name": v[4], "last_version": v[5], "updated_at": v[6], "id": v[7], "retention": v[8], "owner_org": v[9], "default_upload_channel": v[10], "transfer_history": v[11], "channel_device_count": v[12], "manifest_bundle_count": v[13], "expose_metadata": v[14], "allow_preview": v[15], "allow_device_custom_id": v[16], "need_onboarding": v[17], "existing_app": v[18], "ios_store_url": v[19], "android_store_url": v[20], "build_timeout_seconds": v[21], "build_timeout_updated_at": v[22], "block_provider_infra_requests": v[23], "rollout_channel_count": v[24], "rollout_paused_version_names": v[25], "created_from_onboarding": v[26], "onboarding_completed_at": v[27], "onboarding": v[28], "device_data_collection": v[29], "bundle_incompatible_alert": v[30], "serving_regions": v[31], "serving_region_mode": v[32] }),
  dimensions: reylo.arrayDimensions,
  source: "supabase/functions/_backend/public/app_queries/app/get_app_by_app_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, {
  created_at: string | null;
  app_id: string;
  icon_url: string;
  user_id: string | null;
  name: string | null;
  last_version: string | null;
  updated_at: string | null;
  /** UUID scope id for RBAC (app-level roles reference this id). */
  id: string | null;
  retention: bigint;
  owner_org: string;
  default_upload_channel: string;
  transfer_history: Json[] | null;
  channel_device_count: bigint;
  manifest_bundle_count: bigint;
  /** When true, bundle link and comment metadata are exposed to the plugin in update responses */
  expose_metadata: boolean;
  /** When true, bundle preview is enabled for this app */
  allow_preview: boolean;
  /** When true, devices can persist custom_id via unauthenticated /stats telemetry. When false, custom_id is ignored and a customIdBlocked stat is emitted. */
  allow_device_custom_id: boolean;
  /** True while the app is in the guided onboarding flow and may contain temporary onboarding/demo data. */
  need_onboarding: boolean;
  /** True when the customer already has an existing mobile app and the CLI should not scaffold a fresh Capacitor app during onboarding. */
  existing_app: boolean;
  /** Optional App Store URL collected during onboarding to prefill metadata for existing apps. */
  ios_store_url: string | null;
  /** Optional Google Play URL collected during onboarding to prefill metadata for existing apps. */
  android_store_url: string | null;
  /** Maximum native cloud build runtime in seconds before the job is cancelled and billable time is capped. */
  build_timeout_seconds: bigint;
  /** Timestamp when the native cloud build timeout setting last changed. */
  build_timeout_updated_at: string;
  /** When true, /updates, /stats, and /channel_self block known Google/Apple infrastructure IPs. Existing apps default to false; newly created apps default to true. */
  block_provider_infra_requests: boolean;
  rollout_channel_count: bigint;
  rollout_paused_version_names: (string | null)[];
  /** True when the app was created from the guided CLI onboarding flow. */
  created_from_onboarding: boolean;
  /** Timestamp when the guided onboarding flow was completed for this app. */
  onboarding_completed_at: string | null;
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
  /** Per-app flags for optional device telemetry persisted to stats/devices. Update routing may still use request fields when a flag is false. Missing keys default to true. */
  device_data_collection: Json;
  /** Default sends incompatible bundle alerts for default download channels. All includes every channel unless overridden. */
  bundle_incompatible_alert: "default" | "all";
  /** Requested regional plugin metadata reads. Activated by strongly consistent serving-policy publication. Does not restrict global replication or bundle storage. */
  serving_regions: (string | null)[];
  /** route accepts all ingress regions; block rejects trusted ingress outside serving_regions. Requested settings remain pending until published. */
  serving_region_mode: "route" | "block";
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getAppByAppId.StandardQuery;
};
export declare namespace getAppByAppId {
  type Params = { appId: string };
  type Row = {
    created_at: string | null;
    app_id: string;
    icon_url: string;
    user_id: string | null;
    name: string | null;
    last_version: string | null;
    updated_at: string | null;
    /** UUID scope id for RBAC (app-level roles reference this id). */
    id: string | null;
    retention: bigint;
    owner_org: string;
    default_upload_channel: string;
    transfer_history: Json[] | null;
    channel_device_count: bigint;
    manifest_bundle_count: bigint;
    /** When true, bundle link and comment metadata are exposed to the plugin in update responses */
    expose_metadata: boolean;
    /** When true, bundle preview is enabled for this app */
    allow_preview: boolean;
    /** When true, devices can persist custom_id via unauthenticated /stats telemetry. When false, custom_id is ignored and a customIdBlocked stat is emitted. */
    allow_device_custom_id: boolean;
    /** True while the app is in the guided onboarding flow and may contain temporary onboarding/demo data. */
    need_onboarding: boolean;
    /** True when the customer already has an existing mobile app and the CLI should not scaffold a fresh Capacitor app during onboarding. */
    existing_app: boolean;
    /** Optional App Store URL collected during onboarding to prefill metadata for existing apps. */
    ios_store_url: string | null;
    /** Optional Google Play URL collected during onboarding to prefill metadata for existing apps. */
    android_store_url: string | null;
    /** Maximum native cloud build runtime in seconds before the job is cancelled and billable time is capped. */
    build_timeout_seconds: bigint;
    /** Timestamp when the native cloud build timeout setting last changed. */
    build_timeout_updated_at: string;
    /** When true, /updates, /stats, and /channel_self block known Google/Apple infrastructure IPs. Existing apps default to false; newly created apps default to true. */
    block_provider_infra_requests: boolean;
    rollout_channel_count: bigint;
    rollout_paused_version_names: (string | null)[];
    /** True when the app was created from the guided CLI onboarding flow. */
    created_from_onboarding: boolean;
    /** Timestamp when the guided onboarding flow was completed for this app. */
    onboarding_completed_at: string | null;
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
    /** Per-app flags for optional device telemetry persisted to stats/devices. Update routing may still use request fields when a flag is false. Missing keys default to true. */
    device_data_collection: Json;
    /** Default sends incompatible bundle alerts for default download channels. All includes every channel unless overridden. */
    bundle_incompatible_alert: "default" | "all";
    /** Requested regional plugin metadata reads. Activated by strongly consistent serving-policy publication. Does not restrict global replication or bundle storage. */
    serving_regions: (string | null)[];
    /** route accepts all ingress regions; block rejects trusted ingress outside serving_regions. Requested settings remain pending until published. */
    serving_region_mode: "route" | "block";
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "created_at"; decode(value: string): string }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "icon_url"; decode(value: string): string }, { readonly name: "user_id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "last_version"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "id"; decode(value: string): string }, { readonly name: "retention"; decode(value: string): bigint }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "default_upload_channel"; decode(value: string): string }, { readonly name: "transfer_history"; decode(value: string): Json[] }, { readonly name: "channel_device_count"; decode(value: string): bigint }, { readonly name: "manifest_bundle_count"; decode(value: string): bigint }, { readonly name: "expose_metadata"; decode(value: string): boolean }, { readonly name: "allow_preview"; decode(value: string): boolean }, { readonly name: "allow_device_custom_id"; decode(value: string): boolean }, { readonly name: "need_onboarding"; decode(value: string): boolean }, { readonly name: "existing_app"; decode(value: string): boolean }, { readonly name: "ios_store_url"; decode(value: string): string }, { readonly name: "android_store_url"; decode(value: string): string }, { readonly name: "build_timeout_seconds"; decode(value: string): bigint }, { readonly name: "build_timeout_updated_at"; decode(value: string): string }, { readonly name: "block_provider_infra_requests"; decode(value: string): boolean }, { readonly name: "rollout_channel_count"; decode(value: string): bigint }, { readonly name: "rollout_paused_version_names"; decode(value: string): (string | null)[] }, { readonly name: "created_from_onboarding"; decode(value: string): boolean }, { readonly name: "onboarding_completed_at"; decode(value: string): string }, { readonly name: "onboarding"; decode(value: string): Json }, { readonly name: "device_data_collection"; decode(value: string): Json }, { readonly name: "bundle_incompatible_alert"; decode(value: string): "default" | "all" }, { readonly name: "serving_regions"; decode(value: string): (string | null)[] }, { readonly name: "serving_region_mode"; decode(value: string): "route" | "block" }] } }
}

/**
 * ```sql
 * SELECT default_upload_channel
 * FROM public.apps
 * WHERE app_id = :appId
 * ```
 */
export const getAppDefaultUploadChannel = reylo.definePostgresQuery({
  sql: "SELECT default_upload_channel\nFROM public.apps\nWHERE app_id = :appId\n",
  params: ["appId"],
  cardinality: "maybeOne",
  text: "SELECT default_upload_channel\nFROM public.apps\nWHERE app_id = $1",
  order: ["appId"],
  marks: [[62,64]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["default_upload_channel","text"]],
  row: (v) => ({ "default_upload_channel": v[0] }),
  source: "supabase/functions/_backend/public/app_queries/bundle/get_app_default_upload_channel.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, { default_upload_channel: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getAppDefaultUploadChannel.StandardQuery;
};
export declare namespace getAppDefaultUploadChannel {
  type Params = { appId: string };
  type Row = { default_upload_channel: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "default_upload_channel"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT need_onboarding, owner_org, name, app_id, onboarding, device_data_collection
 * FROM public.apps
 * WHERE app_id = :appId
 * ```
 */
export const getAppForUpdate = reylo.definePostgresQuery({
  sql: "SELECT need_onboarding, owner_org, name, app_id, onboarding, device_data_collection\nFROM public.apps\nWHERE app_id = :appId\n",
  params: ["appId"],
  cardinality: "maybeOne",
  text: "SELECT need_onboarding, owner_org, name, app_id, onboarding, device_data_collection\nFROM public.apps\nWHERE app_id = $1",
  order: ["appId"],
  marks: [[116,118]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["need_onboarding","bool"],["owner_org","text"],["name","text"],["app_id","text"],["onboarding","json"],["device_data_collection","json"]],
  readers: { bool: reylo.readBool, json: reylo.readJson },
  row: (v) => ({ "need_onboarding": v[0], "owner_org": v[1], "name": v[2], "app_id": v[3], "onboarding": v[4], "device_data_collection": v[5] }),
  source: "supabase/functions/_backend/public/app_queries/app/get_app_for_update.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, {
  /** True while the app is in the guided onboarding flow and may contain temporary onboarding/demo data. */
  need_onboarding: boolean;
  owner_org: string;
  name: string | null;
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
  /** Per-app flags for optional device telemetry persisted to stats/devices. Update routing may still use request fields when a flag is false. Missing keys default to true. */
  device_data_collection: Json;
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getAppForUpdate.StandardQuery;
};
export declare namespace getAppForUpdate {
  type Params = { appId: string };
  type Row = {
    /** True while the app is in the guided onboarding flow and may contain temporary onboarding/demo data. */
    need_onboarding: boolean;
    owner_org: string;
    name: string | null;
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
    /** Per-app flags for optional device telemetry persisted to stats/devices. Update routing may still use request fields when a flag is false. Missing keys default to true. */
    device_data_collection: Json;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "need_onboarding"; decode(value: string): boolean }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "onboarding"; decode(value: string): Json }, { readonly name: "device_data_collection"; decode(value: string): Json }] } }
}

/**
 * ```sql
 * SELECT
 *   a.owner_org,
 *   o.enforce_encrypted_bundles,
 *   o.required_encryption_key
 * FROM public.apps a
 * JOIN public.orgs o ON o.id = a.owner_org
 * WHERE a.app_id = :appId
 * ```
 */
export const getAppOrgEncryptionPolicy = reylo.definePostgresQuery({
  sql: "SELECT\n  a.owner_org,\n  o.enforce_encrypted_bundles,\n  o.required_encryption_key\nFROM public.apps a\nJOIN public.orgs o ON o.id = a.owner_org\nWHERE a.app_id = :appId\n",
  params: ["appId"],
  cardinality: "maybeOne",
  text: "SELECT\n  a.owner_org,\n  o.enforce_encrypted_bundles,\n  o.required_encryption_key\nFROM public.apps a\nJOIN public.orgs o ON o.id = a.owner_org\nWHERE a.app_id = $1",
  order: ["appId"],
  marks: [[158,160]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["owner_org","text"],["enforce_encrypted_bundles","bool"],["required_encryption_key","text"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "owner_org": v[0], "enforce_encrypted_bundles": v[1], "required_encryption_key": v[2] }),
  source: "supabase/functions/_backend/public/app_queries/bundle/get_app_org_encryption_policy.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, {
  owner_org: string;
  /** When true, all bundles uploaded to this organization must be encrypted (have session_key set). Unencrypted bundles will be rejected. */
  enforce_encrypted_bundles: boolean;
  /** Optional: First 21 characters of the base64-encoded public key. When set, only bundles encrypted with this specific key (matching key_id) will be accepted. */
  required_encryption_key: string | null;
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getAppOrgEncryptionPolicy.StandardQuery;
};
export declare namespace getAppOrgEncryptionPolicy {
  type Params = { appId: string };
  type Row = {
    owner_org: string;
    /** When true, all bundles uploaded to this organization must be encrypted (have session_key set). Unencrypted bundles will be rejected. */
    enforce_encrypted_bundles: boolean;
    /** Optional: First 21 characters of the base64-encoded public key. When set, only bundles encrypted with this specific key (matching key_id) will be accepted. */
    required_encryption_key: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "owner_org"; decode(value: string): string }, { readonly name: "enforce_encrypted_bundles"; decode(value: string): boolean }, { readonly name: "required_encryption_key"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT owner_org
 * FROM public.apps
 * WHERE app_id = :appId
 * ```
 */
export const getAppOwnerOrg = reylo.definePostgresQuery({
  sql: "SELECT owner_org\nFROM public.apps\nWHERE app_id = :appId\n",
  params: ["appId"],
  cardinality: "maybeOne",
  text: "SELECT owner_org\nFROM public.apps\nWHERE app_id = $1",
  order: ["appId"],
  marks: [[49,51]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["owner_org","text"]],
  row: (v) => ({ "owner_org": v[0] }),
  source: "supabase/functions/_backend/public/app_queries/app/get_app_owner_org.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, { owner_org: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getAppOwnerOrg.StandardQuery;
};
export declare namespace getAppOwnerOrg {
  type Params = { appId: string };
  type Row = { owner_org: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "owner_org"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id, deleted
 * FROM public.app_versions
 * WHERE app_id = :appId AND name = :version
 * ```
 */
export const getBundleExistenceByName = reylo.definePostgresQuery({
  sql: "SELECT id, deleted\nFROM public.app_versions\nWHERE app_id = :appId AND name = :version\n",
  params: ["appId","version"],
  cardinality: "maybeOne",
  text: "SELECT id, deleted\nFROM public.app_versions\nWHERE app_id = $1 AND name = $2",
  order: ["appId","version"],
  marks: [[59,61],[73,75]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"version":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int8"],["deleted","bool"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "deleted": v[1] }),
  source: "supabase/functions/_backend/public/app_queries/bundle/get_bundle_existence_by_name.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; version: string }, { id: bigint; deleted: boolean }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getBundleExistenceByName.StandardQuery;
};
export declare namespace getBundleExistenceByName {
  type Params = { appId: string; version: string };
  type Row = { id: bigint; deleted: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "deleted"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT id, deleted, session_key, key_id
 * FROM public.app_versions
 * WHERE app_id = :appId AND name = :name
 * ```
 */
export const getBundleForUpsert = reylo.definePostgresQuery({
  sql: "SELECT id, deleted, session_key, key_id\nFROM public.app_versions\nWHERE app_id = :appId AND name = :name\n",
  params: ["appId","name"],
  cardinality: "maybeOne",
  text: "SELECT id, deleted, session_key, key_id\nFROM public.app_versions\nWHERE app_id = $1 AND name = $2",
  order: ["appId","name"],
  marks: [[80,82],[94,96]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"name":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int8"],["deleted","bool"],["session_key","text"],["key_id","text"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "deleted": v[1], "session_key": v[2], "key_id": v[3] }),
  source: "supabase/functions/_backend/public/app_queries/bundle/get_bundle_for_upsert.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; name: string }, {
  id: bigint;
  deleted: boolean;
  session_key: string | null;
  /** First 4 characters of the base64-encoded public key used to encrypt this bundle (identifies which key was used for encryption) */
  key_id: string | null;
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getBundleForUpsert.StandardQuery;
};
export declare namespace getBundleForUpsert {
  type Params = { appId: string; name: string };
  type Row = {
    id: bigint;
    deleted: boolean;
    session_key: string | null;
    /** First 4 characters of the base64-encoded public key used to encrypt this bundle (identifies which key was used for encryption) */
    key_id: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "deleted"; decode(value: string): boolean }, { readonly name: "session_key"; decode(value: string): string }, { readonly name: "key_id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id, name, deleted
 * FROM public.app_versions
 * WHERE app_id = :appId AND id = :versionId::bigint
 * ```
 */
export const getBundleLinkStatus = reylo.definePostgresQuery({
  sql: "SELECT id, name, deleted\nFROM public.app_versions\nWHERE app_id = :appId AND id = :versionId::bigint\n",
  params: ["appId","versionId"],
  cardinality: "maybeOne",
  text: "SELECT id, name, deleted\nFROM public.app_versions\nWHERE app_id = $1 AND id = $2::bigint",
  order: ["appId","versionId"],
  marks: [[65,67],[77,79]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","int8"],["name","text"],["deleted","bool"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "name": v[1], "deleted": v[2] }),
  source: "supabase/functions/_backend/public/app_queries/bundle/get_bundle_link_status.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; versionId: number | bigint | string }, { id: bigint; name: string; deleted: boolean }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getBundleLinkStatus.StandardQuery;
};
export declare namespace getBundleLinkStatus {
  type Params = { appId: string; versionId: number | bigint | string };
  type Row = { id: bigint; name: string; deleted: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "name"; decode(value: string): string }, { readonly name: "deleted"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT id, name, min_update_version, checksum, deleted, native_packages
 * FROM public.app_versions
 * WHERE app_id = :appId AND id = :versionId::bigint
 * ```
 */
export const getBundleSummaryForChannel = reylo.definePostgresQuery({
  sql: "SELECT id, name, min_update_version, checksum, deleted, native_packages\nFROM public.app_versions\nWHERE app_id = :appId AND id = :versionId::bigint\n",
  params: ["appId","versionId"],
  cardinality: "maybeOne",
  text: "SELECT id, name, min_update_version, checksum, deleted, native_packages\nFROM public.app_versions\nWHERE app_id = $1 AND id = $2::bigint",
  order: ["appId","versionId"],
  marks: [[112,114],[124,126]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","int8"],["name","text"],["min_update_version","text"],["checksum","text"],["deleted","bool"],["native_packages","json[]"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8, json: reylo.readJson },
  row: (v) => ({ "id": v[0], "name": v[1], "min_update_version": v[2], "checksum": v[3], "deleted": v[4], "native_packages": v[5] }),
  dimensions: reylo.arrayDimensions,
  source: "supabase/functions/_backend/public/app_queries/channel/get_bundle_summary_for_channel.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; versionId: number | bigint | string }, { id: bigint; name: string; min_update_version: string | null; checksum: string | null; deleted: boolean; native_packages: Json[] | null }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getBundleSummaryForChannel.StandardQuery;
};
export declare namespace getBundleSummaryForChannel {
  type Params = { appId: string; versionId: number | bigint | string };
  type Row = { id: bigint; name: string; min_update_version: string | null; checksum: string | null; deleted: boolean; native_packages: Json[] | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "name"; decode(value: string): string }, { readonly name: "min_update_version"; decode(value: string): string }, { readonly name: "checksum"; decode(value: string): string }, { readonly name: "deleted"; decode(value: string): boolean }, { readonly name: "native_packages"; decode(value: string): Json[] }] } }
}

/**
 * ```sql
 * SELECT owner_org
 * FROM public.channels
 * WHERE app_id = :appId
 *   AND name = :channel
 * ```
 */
export const getChannelOwnerOrgByName = reylo.definePostgresQuery({
  sql: "SELECT owner_org\nFROM public.channels\nWHERE app_id = :appId\n  AND name = :channel\n",
  params: ["appId","channel"],
  cardinality: "maybeOne",
  text: "SELECT owner_org\nFROM public.channels\nWHERE app_id = $1\n  AND name = $2",
  order: ["appId","channel"],
  marks: [[53,55],[69,71]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"channel":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["owner_org","text"]],
  row: (v) => ({ "owner_org": v[0] }),
  source: "supabase/functions/_backend/public/app_queries/channel/get_channel_owner_org_by_name.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; channel: string }, { owner_org: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getChannelOwnerOrgByName.StandardQuery;
};
export declare namespace getChannelOwnerOrgByName {
  type Params = { appId: string; channel: string };
  type Row = { owner_org: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "owner_org"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT
 *   c.id,
 *   c.created_at,
 *   c.name,
 *   c.app_id,
 *   c.owner_org,
 *   c.created_by,
 *   c.updated_at,
 *   c.public,
 *   c.ios,
 *   c.android,
 *   c.disable_auto_update_under_native,
 *   c.disable_auto_update,
 *   c.update_package,
 *   c.allow_device_self_set,
 *   c.allow_emulator,
 *   c.allow_device,
 *   c.allow_dev,
 *   c.allow_prod,
 *   c.rollout_version,
 *   c.rollout_percentage_bps,
 *   c.rollout_enabled,
 *   c.rollout_id,
 *   c.rollout_paused_at,
 *   c.rollout_pause_reason,
 *   c.rollout_cache_ttl_seconds,
 *   c.paused_at,
 *   c.auto_pause_enabled,
 *   c.auto_pause_window_minutes,
 *   c.auto_pause_failure_rate_bps,
 *   c.auto_pause_confidence,
 *   c.auto_pause_min_attempts,
 *   c.auto_pause_min_failures,
 *   c.auto_pause_action,
 *   c.auto_pause_cooldown_minutes,
 *   c.auto_pause_last_triggered_at,
 *   c.auto_pause_last_checked_at,
 *   (SELECT pg_catalog.json_build_object('name', v.name, 'id', v.id) FROM public.app_versions v WHERE v.id = c.rollout_version) AS rollout_version_info,
 *   (SELECT pg_catalog.json_build_object('name', v.name, 'id', v.id) FROM public.app_versions v WHERE v.id = c.version) AS version
 * FROM public.channels c
 * WHERE c.app_id = :appId AND c.name = :name
 * LIMIT 2
 * ```
 */
export const getChannelWithVersionsByName = reylo.definePostgresQuery({
  sql: "SELECT\n  c.id,\n  c.created_at,\n  c.name,\n  c.app_id,\n  c.owner_org,\n  c.created_by,\n  c.updated_at,\n  c.public,\n  c.ios,\n  c.android,\n  c.disable_auto_update_under_native,\n  c.disable_auto_update,\n  c.update_package,\n  c.allow_device_self_set,\n  c.allow_emulator,\n  c.allow_device,\n  c.allow_dev,\n  c.allow_prod,\n  c.rollout_version,\n  c.rollout_percentage_bps,\n  c.rollout_enabled,\n  c.rollout_id,\n  c.rollout_paused_at,\n  c.rollout_pause_reason,\n  c.rollout_cache_ttl_seconds,\n  c.paused_at,\n  c.auto_pause_enabled,\n  c.auto_pause_window_minutes,\n  c.auto_pause_failure_rate_bps,\n  c.auto_pause_confidence,\n  c.auto_pause_min_attempts,\n  c.auto_pause_min_failures,\n  c.auto_pause_action,\n  c.auto_pause_cooldown_minutes,\n  c.auto_pause_last_triggered_at,\n  c.auto_pause_last_checked_at,\n  (SELECT pg_catalog.json_build_object('name', v.name, 'id', v.id) FROM public.app_versions v WHERE v.id = c.rollout_version) AS rollout_version_info,\n  (SELECT pg_catalog.json_build_object('name', v.name, 'id', v.id) FROM public.app_versions v WHERE v.id = c.version) AS version\nFROM public.channels c\nWHERE c.app_id = :appId AND c.name = :name\nLIMIT 2\n",
  params: ["appId","name"],
  cardinality: "maybeOne",
  text: "SELECT\n  c.id,\n  c.created_at,\n  c.name,\n  c.app_id,\n  c.owner_org,\n  c.created_by,\n  c.updated_at,\n  c.public,\n  c.ios,\n  c.android,\n  c.disable_auto_update_under_native,\n  c.disable_auto_update,\n  c.update_package,\n  c.allow_device_self_set,\n  c.allow_emulator,\n  c.allow_device,\n  c.allow_dev,\n  c.allow_prod,\n  c.rollout_version,\n  c.rollout_percentage_bps,\n  c.rollout_enabled,\n  c.rollout_id,\n  c.rollout_paused_at,\n  c.rollout_pause_reason,\n  c.rollout_cache_ttl_seconds,\n  c.paused_at,\n  c.auto_pause_enabled,\n  c.auto_pause_window_minutes,\n  c.auto_pause_failure_rate_bps,\n  c.auto_pause_confidence,\n  c.auto_pause_min_attempts,\n  c.auto_pause_min_failures,\n  c.auto_pause_action,\n  c.auto_pause_cooldown_minutes,\n  c.auto_pause_last_triggered_at,\n  c.auto_pause_last_checked_at,\n  (SELECT pg_catalog.json_build_object('name', v.name, 'id', v.id) FROM public.app_versions v WHERE v.id = c.rollout_version) AS rollout_version_info,\n  (SELECT pg_catalog.json_build_object('name', v.name, 'id', v.id) FROM public.app_versions v WHERE v.id = c.version) AS version\nFROM public.channels c\nWHERE c.app_id = $1 AND c.name = $2\nLIMIT 2",
  order: ["appId","name"],
  marks: [[1109,1111],[1125,1127]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"name":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int8"],["created_at","timestamptz"],["name","text"],["app_id","text"],["owner_org","text"],["created_by","text"],["updated_at","timestamptz"],["public","bool"],["ios","bool"],["android","bool"],["disable_auto_update_under_native","bool"],["disable_auto_update","text"],["update_package","text"],["allow_device_self_set","bool"],["allow_emulator","bool"],["allow_device","bool"],["allow_dev","bool"],["allow_prod","bool"],["rollout_version","int8"],["rollout_percentage_bps","int"],["rollout_enabled","bool"],["rollout_id","text"],["rollout_paused_at","timestamptz"],["rollout_pause_reason","text"],["rollout_cache_ttl_seconds","int"],["paused_at","timestamptz"],["auto_pause_enabled","bool"],["auto_pause_window_minutes","int"],["auto_pause_failure_rate_bps","int"],["auto_pause_confidence","decimal"],["auto_pause_min_attempts","int"],["auto_pause_min_failures","int"],["auto_pause_action","text"],["auto_pause_cooldown_minutes","int"],["auto_pause_last_triggered_at","timestamptz"],["auto_pause_last_checked_at","timestamptz"],["rollout_version_info","json"],["version","json"]],
  readers: { bool: reylo.readBool, int: reylo.readNumber, int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "created_at": v[1], "name": v[2], "app_id": v[3], "owner_org": v[4], "created_by": v[5], "updated_at": v[6], "public": v[7], "ios": v[8], "android": v[9], "disable_auto_update_under_native": v[10], "disable_auto_update": v[11], "update_package": v[12], "allow_device_self_set": v[13], "allow_emulator": v[14], "allow_device": v[15], "allow_dev": v[16], "allow_prod": v[17], "rollout_version": v[18], "rollout_percentage_bps": v[19], "rollout_enabled": v[20], "rollout_id": v[21], "rollout_paused_at": v[22], "rollout_pause_reason": v[23], "rollout_cache_ttl_seconds": v[24], "paused_at": v[25], "auto_pause_enabled": v[26], "auto_pause_window_minutes": v[27], "auto_pause_failure_rate_bps": v[28], "auto_pause_confidence": v[29], "auto_pause_min_attempts": v[30], "auto_pause_min_failures": v[31], "auto_pause_action": v[32], "auto_pause_cooldown_minutes": v[33], "auto_pause_last_triggered_at": v[34], "auto_pause_last_checked_at": v[35], "rollout_version_info": v[36], "version": v[37] }),
  nonFinite: [null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,{"keys":[["id","integer"]]},{"keys":[["id","integer"]]}],
  jsonNumbers: reylo.jsonNumbers,
  source: "supabase/functions/_backend/public/app_queries/channel/get_channel_with_versions_by_name.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; name: string }, {
  id: bigint;
  created_at: string;
  name: string;
  app_id: string;
  owner_org: string;
  created_by: string;
  updated_at: string;
  public: boolean;
  ios: boolean;
  android: boolean;
  disable_auto_update_under_native: boolean;
  disable_auto_update: "major" | "minor" | "patch" | "version_number" | "none";
  /** How /updates serves the channel bundle: all (zip+delta), zip, delta, or zip/delta only when the device is still on the store builtin version. */
  update_package: "all" | "zip" | "delta" | "zip_from_builtin" | "delta_from_builtin";
  allow_device_self_set: boolean;
  allow_emulator: boolean;
  allow_device: boolean;
  allow_dev: boolean;
  allow_prod: boolean;
  rollout_version: bigint | null;
  rollout_percentage_bps: number;
  rollout_enabled: boolean;
  rollout_id: string;
  rollout_paused_at: string | null;
  rollout_pause_reason: string | null;
  rollout_cache_ttl_seconds: number;
  /** When set, the channel is paused: /updates answers channel_paused and devices keep their current bundle. */
  paused_at: string | null;
  auto_pause_enabled: boolean;
  auto_pause_window_minutes: number;
  auto_pause_failure_rate_bps: number | null;
  auto_pause_confidence: string;
  auto_pause_min_attempts: number | null;
  auto_pause_min_failures: number | null;
  auto_pause_action: "pause" | "rollback" | "notify";
  auto_pause_cooldown_minutes: number;
  auto_pause_last_triggered_at: string | null;
  auto_pause_last_checked_at: string | null;
  rollout_version_info: { name: string; id: number } | null;
  version: { name: string; id: number } | null;
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getChannelWithVersionsByName.StandardQuery;
};
export declare namespace getChannelWithVersionsByName {
  type Params = { appId: string; name: string };
  type Row = {
    id: bigint;
    created_at: string;
    name: string;
    app_id: string;
    owner_org: string;
    created_by: string;
    updated_at: string;
    public: boolean;
    ios: boolean;
    android: boolean;
    disable_auto_update_under_native: boolean;
    disable_auto_update: "major" | "minor" | "patch" | "version_number" | "none";
    /** How /updates serves the channel bundle: all (zip+delta), zip, delta, or zip/delta only when the device is still on the store builtin version. */
    update_package: "all" | "zip" | "delta" | "zip_from_builtin" | "delta_from_builtin";
    allow_device_self_set: boolean;
    allow_emulator: boolean;
    allow_device: boolean;
    allow_dev: boolean;
    allow_prod: boolean;
    rollout_version: bigint | null;
    rollout_percentage_bps: number;
    rollout_enabled: boolean;
    rollout_id: string;
    rollout_paused_at: string | null;
    rollout_pause_reason: string | null;
    rollout_cache_ttl_seconds: number;
    /** When set, the channel is paused: /updates answers channel_paused and devices keep their current bundle. */
    paused_at: string | null;
    auto_pause_enabled: boolean;
    auto_pause_window_minutes: number;
    auto_pause_failure_rate_bps: number | null;
    auto_pause_confidence: string;
    auto_pause_min_attempts: number | null;
    auto_pause_min_failures: number | null;
    auto_pause_action: "pause" | "rollback" | "notify";
    auto_pause_cooldown_minutes: number;
    auto_pause_last_triggered_at: string | null;
    auto_pause_last_checked_at: string | null;
    rollout_version_info: { name: string; id: number } | null;
    version: { name: string; id: number } | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "created_by"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "public"; decode(value: string): boolean }, { readonly name: "ios"; decode(value: string): boolean }, { readonly name: "android"; decode(value: string): boolean }, { readonly name: "disable_auto_update_under_native"; decode(value: string): boolean }, { readonly name: "disable_auto_update"; decode(value: string): "major" | "minor" | "patch" | "version_number" | "none" }, { readonly name: "update_package"; decode(value: string): "all" | "zip" | "delta" | "zip_from_builtin" | "delta_from_builtin" }, { readonly name: "allow_device_self_set"; decode(value: string): boolean }, { readonly name: "allow_emulator"; decode(value: string): boolean }, { readonly name: "allow_device"; decode(value: string): boolean }, { readonly name: "allow_dev"; decode(value: string): boolean }, { readonly name: "allow_prod"; decode(value: string): boolean }, { readonly name: "rollout_version"; decode(value: string): bigint }, { readonly name: "rollout_percentage_bps"; decode(value: string): number }, { readonly name: "rollout_enabled"; decode(value: string): boolean }, { readonly name: "rollout_id"; decode(value: string): string }, { readonly name: "rollout_paused_at"; decode(value: string): string }, { readonly name: "rollout_pause_reason"; decode(value: string): string }, { readonly name: "rollout_cache_ttl_seconds"; decode(value: string): number }, { readonly name: "paused_at"; decode(value: string): string }, { readonly name: "auto_pause_enabled"; decode(value: string): boolean }, { readonly name: "auto_pause_window_minutes"; decode(value: string): number }, { readonly name: "auto_pause_failure_rate_bps"; decode(value: string): number }, { readonly name: "auto_pause_confidence"; decode(value: string): string }, { readonly name: "auto_pause_min_attempts"; decode(value: string): number }, { readonly name: "auto_pause_min_failures"; decode(value: string): number }, { readonly name: "auto_pause_action"; decode(value: string): "pause" | "rollback" | "notify" }, { readonly name: "auto_pause_cooldown_minutes"; decode(value: string): number }, { readonly name: "auto_pause_last_triggered_at"; decode(value: string): string }, { readonly name: "auto_pause_last_checked_at"; decode(value: string): string }, { readonly name: "rollout_version_info"; decode(value: string): { name: string; id: number } }, { readonly name: "version"; decode(value: string): { name: string; id: number } }] } }
}

/**
 * ```sql
 * SELECT
 *   current_user AS role,
 *   pg_catalog.current_setting('request.jwt.claims', true) AS claims,
 *   pg_catalog.current_setting('request.jwt.claim.sub', true) AS sub,
 *   pg_catalog.current_setting('request.jwt.claim.role', true) AS "claimRole",
 *   pg_catalog.current_setting('request.headers', true) AS headers
 * ```
 */
export const getCurrentRlsSessionSettings = reylo.definePostgresQuery({
  sql: "SELECT\n  current_user AS role,\n  pg_catalog.current_setting('request.jwt.claims', true) AS claims,\n  pg_catalog.current_setting('request.jwt.claim.sub', true) AS sub,\n  pg_catalog.current_setting('request.jwt.claim.role', true) AS \"claimRole\",\n  pg_catalog.current_setting('request.headers', true) AS headers\n",
  params: [],
  cardinality: "one",
  readOnly: true,
  text: "SELECT\n  current_user AS role,\n  pg_catalog.current_setting('request.jwt.claims', true) AS claims,\n  pg_catalog.current_setting('request.jwt.claim.sub', true) AS sub,\n  pg_catalog.current_setting('request.jwt.claim.role', true) AS \"claimRole\",\n  pg_catalog.current_setting('request.headers', true) AS headers",
  order: [],
  marks: [],
  inputs: {},
  columns: [["role","text"],["claims","text"],["sub","text"],["claimRole","text"],["headers","text"]],
  row: (v) => ({ "role": v[0], "claims": v[1], "sub": v[2], "claimRole": v[3], "headers": v[4] }),
  source: "supabase/functions/_backend/public/app_queries/app/get_current_rls_session_settings.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<Record<never, never>, { role: string; claims: string | null; sub: string | null; claimRole: string | null; headers: string | null }, "one", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": getCurrentRlsSessionSettings.StandardQuery;
};
export declare namespace getCurrentRlsSessionSettings {
  type Params = Record<never, never>;
  type Row = { role: string; claims: string | null; sub: string | null; claimRole: string | null; headers: string | null };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "role"; decode(value: string): string }, { readonly name: "claims"; decode(value: string): string }, { readonly name: "sub"; decode(value: string): string }, { readonly name: "claimRole"; decode(value: string): string }, { readonly name: "headers"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT management_email, name, website, onboarding
 * FROM public.orgs
 * WHERE id = :orgId::uuid
 * ```
 */
export const getOrgForOnboardingCompletion = reylo.definePostgresQuery({
  sql: "SELECT management_email, name, website, onboarding\nFROM public.orgs\nWHERE id = :orgId::uuid\n",
  params: ["orgId"],
  cardinality: "maybeOne",
  text: "SELECT management_email, name, website, onboarding\nFROM public.orgs\nWHERE id = $1::uuid",
  order: ["orgId"],
  marks: [[79,81]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["management_email","text"],["name","text"],["website","text"],["onboarding","json"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "management_email": v[0], "name": v[1], "website": v[2], "onboarding": v[3] }),
  source: "supabase/functions/_backend/public/app_queries/app/get_org_for_onboarding_completion.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string }, {
  management_email: string;
  name: string;
  website: string | null;
  /** Onboarding answers (extensible JSONB). Currently: {"intent": unknown|ota|builder|both|exploring|publish, "starting_out": boolean, "development_environment": hosted_builder|ai_assistant|hand_coded|other|local_project|exploring|skipped}. Used for segmentation and to tailor the org experience. */
  onboarding: Json;
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getOrgForOnboardingCompletion.StandardQuery;
};
export declare namespace getOrgForOnboardingCompletion {
  type Params = { orgId: string };
  type Row = {
    management_email: string;
    name: string;
    website: string | null;
    /** Onboarding answers (extensible JSONB). Currently: {"intent": unknown|ota|builder|both|exploring|publish, "starting_out": boolean, "development_environment": hosted_builder|ai_assistant|hand_coded|other|local_project|exploring|skipped}. Used for segmentation and to tailor the org experience. */
    onboarding: Json;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "management_email"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "website"; decode(value: string): string }, { readonly name: "onboarding"; decode(value: string): Json }] } }
}

/**
 * ```sql
 * SELECT app_id, envelope, public_key, public_key_sha256, revision, created_at, updated_at
 * FROM public.app_ota_key_vault
 * WHERE app_id = :appId
 * ```
 */
export const getOtaKeyVault = reylo.definePostgresQuery({
  sql: "SELECT app_id, envelope, public_key, public_key_sha256, revision, created_at, updated_at\nFROM public.app_ota_key_vault\nWHERE app_id = :appId\n",
  params: ["appId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT app_id, envelope, public_key, public_key_sha256, revision, created_at, updated_at\nFROM public.app_ota_key_vault\nWHERE app_id = $1",
  order: ["appId"],
  marks: [[134,136]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["app_id","text"],["envelope","json"],["public_key","text"],["public_key_sha256","text"],["revision","int8"],["created_at","timestamptz"],["updated_at","timestamptz"]],
  readers: { int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "app_id": v[0], "envelope": v[1], "public_key": v[2], "public_key_sha256": v[3], "revision": v[4], "created_at": v[5], "updated_at": v[6] }),
  source: "supabase/functions/_backend/public/app_queries/app/get_ota_key_vault.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, {
  app_id: string;
  /** Client-side AES-256-GCM envelope (PBKDF2-SHA256 key from the customer vault secret), AAD bound to app_id and public_key_sha256. */
  envelope: Json;
  public_key: string;
  /** SHA-256 of the PKCS#1 DER public key paired with the encrypted private key. */
  public_key_sha256: string;
  revision: bigint;
  created_at: string;
  updated_at: string;
}, "maybeOne", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": getOtaKeyVault.StandardQuery;
};
export declare namespace getOtaKeyVault {
  type Params = { appId: string };
  type Row = {
    app_id: string;
    /** Client-side AES-256-GCM envelope (PBKDF2-SHA256 key from the customer vault secret), AAD bound to app_id and public_key_sha256. */
    envelope: Json;
    public_key: string;
    /** SHA-256 of the PKCS#1 DER public key paired with the encrypted private key. */
    public_key_sha256: string;
    revision: bigint;
    created_at: string;
    updated_at: string;
  };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "envelope"; decode(value: string): Json }, { readonly name: "public_key"; decode(value: string): string }, { readonly name: "public_key_sha256"; decode(value: string): string }, { readonly name: "revision"; decode(value: string): bigint }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT created_at, expires_at, id, key_hash, name, rbac_id, updated_at, user_id
 * FROM public.apikeys
 * WHERE id = :apikeyId::bigint AND user_id = :userId::uuid
 * ```
 */
export const getOwnedApikeyPublic = reylo.definePostgresQuery({
  sql: "SELECT created_at, expires_at, id, key_hash, name, rbac_id, updated_at, user_id\nFROM public.apikeys\nWHERE id = :apikeyId::bigint AND user_id = :userId::uuid\n",
  params: ["apikeyId","userId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT created_at, expires_at, id, key_hash, name, rbac_id, updated_at, user_id\nFROM public.apikeys\nWHERE id = $1::bigint AND user_id = $2::uuid",
  order: ["apikeyId","userId"],
  marks: [[111,113],[136,138]],
  inputs: {"apikeyId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["created_at","timestamptz"],["expires_at","timestamptz"],["id","int8"],["key_hash","text"],["name","text"],["rbac_id","text"],["updated_at","timestamptz"],["user_id","text"]],
  readers: { int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "created_at": v[0], "expires_at": v[1], "id": v[2], "key_hash": v[3], "name": v[4], "rbac_id": v[5], "updated_at": v[6], "user_id": v[7] }),
  source: "supabase/functions/_backend/public/app_queries/apikey/get_owned_apikey_public.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ apikeyId: number | bigint | string; userId: string }, {
  created_at: string | null;
  /** When this API key expires. NULL means never expires. */
  expires_at: string | null;
  id: bigint;
  /** SHA-256 hash of the API key. When set, the key column is cleared to null for security. */
  key_hash: string | null;
  name: string;
  /** Stable UUID to bind RBAC roles to api keys. */
  rbac_id: string;
  updated_at: string | null;
  user_id: string;
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getOwnedApikeyPublic.StandardQuery;
};
export declare namespace getOwnedApikeyPublic {
  type Params = { apikeyId: number | bigint | string; userId: string };
  type Row = {
    created_at: string | null;
    /** When this API key expires. NULL means never expires. */
    expires_at: string | null;
    id: bigint;
    /** SHA-256 hash of the API key. When set, the key column is cleared to null for security. */
    key_hash: string | null;
    name: string;
    /** Stable UUID to bind RBAC roles to api keys. */
    rbac_id: string;
    updated_at: string | null;
    user_id: string;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "created_at"; decode(value: string): string }, { readonly name: "expires_at"; decode(value: string): string }, { readonly name: "id"; decode(value: string): bigint }, { readonly name: "key_hash"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "rbac_id"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "user_id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id, name, app_id, owner_org, storage_provider, deleted, r2_path, session_key, checksum, native_packages, min_update_version, updated_at
 * FROM public.app_versions
 * WHERE id = :versionId::bigint
 * ```
 */
export const getUploadSessionVersion = reylo.definePostgresQuery({
  sql: "SELECT id, name, app_id, owner_org, storage_provider, deleted, r2_path, session_key, checksum, native_packages, min_update_version, updated_at\nFROM public.app_versions\nWHERE id = :versionId::bigint\n",
  params: ["versionId"],
  cardinality: "maybeOne",
  text: "SELECT id, name, app_id, owner_org, storage_provider, deleted, r2_path, session_key, checksum, native_packages, min_update_version, updated_at\nFROM public.app_versions\nWHERE id = $1::bigint",
  order: ["versionId"],
  marks: [[179,181]],
  inputs: {"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","int8"],["name","text"],["app_id","text"],["owner_org","text"],["storage_provider","text"],["deleted","bool"],["r2_path","text"],["session_key","text"],["checksum","text"],["native_packages","json[]"],["min_update_version","text"],["updated_at","timestamptz"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "name": v[1], "app_id": v[2], "owner_org": v[3], "storage_provider": v[4], "deleted": v[5], "r2_path": v[6], "session_key": v[7], "checksum": v[8], "native_packages": v[9], "min_update_version": v[10], "updated_at": v[11] }),
  dimensions: reylo.arrayDimensions,
  source: "supabase/functions/_backend/public/app_queries/bundle/get_upload_session_version.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ versionId: number | bigint | string }, { id: bigint; name: string; app_id: string; owner_org: string; storage_provider: string; deleted: boolean; r2_path: string | null; session_key: string | null; checksum: string | null; native_packages: Json[] | null; min_update_version: string | null; updated_at: string | null }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getUploadSessionVersion.StandardQuery;
};
export declare namespace getUploadSessionVersion {
  type Params = { versionId: number | bigint | string };
  type Row = { id: bigint; name: string; app_id: string; owner_org: string; storage_provider: string; deleted: boolean; r2_path: string | null; session_key: string | null; checksum: string | null; native_packages: Json[] | null; min_update_version: string | null; updated_at: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "name"; decode(value: string): string }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "storage_provider"; decode(value: string): string }, { readonly name: "deleted"; decode(value: string): boolean }, { readonly name: "r2_path"; decode(value: string): string }, { readonly name: "session_key"; decode(value: string): string }, { readonly name: "checksum"; decode(value: string): string }, { readonly name: "native_packages"; decode(value: string): Json[] }, { readonly name: "min_update_version"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT email
 * FROM public.users
 * WHERE id = :userId::uuid
 * LIMIT 1
 * ```
 */
export const getUserEmailById = reylo.definePostgresQuery({
  sql: "SELECT email\nFROM public.users\nWHERE id = :userId::uuid\nLIMIT 1\n",
  params: ["userId"],
  cardinality: "maybeOne",
  text: "SELECT email\nFROM public.users\nWHERE id = $1::uuid\nLIMIT 1",
  order: ["userId"],
  marks: [[42,44]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["email","text"]],
  row: (v) => ({ "email": v[0] }),
  source: "supabase/functions/_backend/public/app_queries/app/get_user_email_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ userId: string }, { email: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getUserEmailById.StandardQuery;
};
export declare namespace getUserEmailById {
  type Params = { userId: string };
  type Row = { email: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "email"; decode(value: string): string }] } }
}

/**
 * ```sql
 * UPDATE public.ai_release_usage_daily
 * SET failures = failures + 1
 * WHERE day = :day::date AND org_id = :orgId::uuid AND app_id = :appId
 * ```
 */
export const incrementAiReleaseUsageFailures = reylo.definePostgresQuery({
  sql: "UPDATE public.ai_release_usage_daily\nSET failures = failures + 1\nWHERE day = :day::date AND org_id = :orgId::uuid AND app_id = :appId\n",
  params: ["day","orgId","appId"],
  cardinality: "none",
  text: "UPDATE public.ai_release_usage_daily\nSET failures = failures + 1\nWHERE day = $1::date AND org_id = $2::uuid AND app_id = $3",
  order: ["day","orgId","appId"],
  marks: [[77,79],[99,101],[121,123]],
  inputs: {"day":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/public/app_queries/bundle/increment_ai_release_usage_failures.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ day: string; orgId: string; appId: string }, never, "none", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "app_id" | "changelog_requests" | "day" | "failures" | "org_id" | "requests" | "successes"; table: "ai_release_usage_daily" };
  "23503": { constraint: "ai_release_usage_daily_org_id_fkey"; table: "ai_release_usage_daily" | "orgs" };
  "23505": { constraint: "ai_release_usage_daily_pkey"; table: "ai_release_usage_daily" };
  "23514": { constraint: "ai_release_usage_daily_changelog_requests_check" | "ai_release_usage_daily_check" | "ai_release_usage_daily_check1" | "ai_release_usage_daily_failures_check" | "ai_release_usage_daily_requests_check" | "ai_release_usage_daily_successes_check"; table: "ai_release_usage_daily" };
}>> & {
  readonly source: string;
  readonly "~standard": incrementAiReleaseUsageFailures.StandardQuery;
};
export declare namespace incrementAiReleaseUsageFailures {
  type Params = { day: string; orgId: string; appId: string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "app_id" | "changelog_requests" | "day" | "failures" | "org_id" | "requests" | "successes"; table: "ai_release_usage_daily" };
    "23503": { constraint: "ai_release_usage_daily_org_id_fkey"; table: "ai_release_usage_daily" | "orgs" };
    "23505": { constraint: "ai_release_usage_daily_pkey"; table: "ai_release_usage_daily" };
    "23514": { constraint: "ai_release_usage_daily_changelog_requests_check" | "ai_release_usage_daily_check" | "ai_release_usage_daily_check1" | "ai_release_usage_daily_failures_check" | "ai_release_usage_daily_requests_check" | "ai_release_usage_daily_successes_check"; table: "ai_release_usage_daily" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * UPDATE public.ai_release_usage_daily
 * SET successes = successes + 1
 * WHERE day = :day::date AND org_id = :orgId::uuid AND app_id = :appId
 * ```
 */
export const incrementAiReleaseUsageSuccesses = reylo.definePostgresQuery({
  sql: "UPDATE public.ai_release_usage_daily\nSET successes = successes + 1\nWHERE day = :day::date AND org_id = :orgId::uuid AND app_id = :appId\n",
  params: ["day","orgId","appId"],
  cardinality: "none",
  text: "UPDATE public.ai_release_usage_daily\nSET successes = successes + 1\nWHERE day = $1::date AND org_id = $2::uuid AND app_id = $3",
  order: ["day","orgId","appId"],
  marks: [[79,81],[101,103],[123,125]],
  inputs: {"day":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/public/app_queries/bundle/increment_ai_release_usage_successes.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ day: string; orgId: string; appId: string }, never, "none", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "app_id" | "changelog_requests" | "day" | "failures" | "org_id" | "requests" | "successes"; table: "ai_release_usage_daily" };
  "23503": { constraint: "ai_release_usage_daily_org_id_fkey"; table: "ai_release_usage_daily" | "orgs" };
  "23505": { constraint: "ai_release_usage_daily_pkey"; table: "ai_release_usage_daily" };
  "23514": { constraint: "ai_release_usage_daily_changelog_requests_check" | "ai_release_usage_daily_check" | "ai_release_usage_daily_check1" | "ai_release_usage_daily_failures_check" | "ai_release_usage_daily_requests_check" | "ai_release_usage_daily_successes_check"; table: "ai_release_usage_daily" };
}>> & {
  readonly source: string;
  readonly "~standard": incrementAiReleaseUsageSuccesses.StandardQuery;
};
export declare namespace incrementAiReleaseUsageSuccesses {
  type Params = { day: string; orgId: string; appId: string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "app_id" | "changelog_requests" | "day" | "failures" | "org_id" | "requests" | "successes"; table: "ai_release_usage_daily" };
    "23503": { constraint: "ai_release_usage_daily_org_id_fkey"; table: "ai_release_usage_daily" | "orgs" };
    "23505": { constraint: "ai_release_usage_daily_pkey"; table: "ai_release_usage_daily" };
    "23514": { constraint: "ai_release_usage_daily_changelog_requests_check" | "ai_release_usage_daily_check" | "ai_release_usage_daily_check1" | "ai_release_usage_daily_failures_check" | "ai_release_usage_daily_requests_check" | "ai_release_usage_daily_successes_check"; table: "ai_release_usage_daily" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT
 *     :userId::uuid AS user_id,
 *     :isHashed::boolean AS is_hashed,
 *     :plainKey::text AS plain_key,
 *     :name::text AS name,
 *     :expiresAt::nullable(timestamptz) AS expires_at
 * )
 * INSERT INTO public.apikeys (
 *   user_id,
 *   key,
 *   key_hash,
 *   name,
 *   expires_at
 * )
 * SELECT
 *   input.user_id,
 *   CASE WHEN input.is_hashed THEN NULL ELSE input.plain_key END,
 *   CASE WHEN input.is_hashed THEN encode(extensions.digest(input.plain_key, 'sha256'), 'hex') ELSE NULL END,
 *   input.name,
 *   input.expires_at
 * FROM input
 * RETURNING *
 * ```
 */
export const insertApikey = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT\n    :userId::uuid AS user_id,\n    :isHashed::boolean AS is_hashed,\n    :plainKey::text AS plain_key,\n    :name::text AS name,\n    :expiresAt::nullable(timestamptz) AS expires_at\n)\nINSERT INTO public.apikeys (\n  user_id,\n  key,\n  key_hash,\n  name,\n  expires_at\n)\nSELECT\n  input.user_id,\n  CASE WHEN input.is_hashed THEN NULL ELSE input.plain_key END,\n  CASE WHEN input.is_hashed THEN encode(extensions.digest(input.plain_key, 'sha256'), 'hex') ELSE NULL END,\n  input.name,\n  input.expires_at\nFROM input\nRETURNING *\n",
  params: ["userId","isHashed","plainKey","name","expiresAt"],
  cardinality: "one",
  text: "WITH input AS (\n  SELECT\n    $1::uuid AS user_id,\n    $2::boolean AS is_hashed,\n    $3::text AS plain_key,\n    $4::text AS name,\n    $5::timestamptz AS expires_at\n)\nINSERT INTO public.apikeys (\n  user_id,\n  key,\n  key_hash,\n  name,\n  expires_at\n)\nSELECT\n  input.user_id,\n  CASE WHEN input.is_hashed THEN NULL ELSE input.plain_key END,\n  CASE WHEN input.is_hashed THEN encode(extensions.digest(input.plain_key, 'sha256'), 'hex') ELSE NULL END,\n  input.name,\n  input.expires_at\nFROM input\nRETURNING *",
  order: ["userId","isHashed","plainKey","name","expiresAt"],
  marks: [[29,31],[54,56],[84,86],[111,113],[133,135]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"isHashed":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"plainKey":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"name":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"expiresAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":true}},
  columns: [["id","int8"],["created_at","timestamptz"],["user_id","text"],["key","text"],["updated_at","timestamptz"],["name","text"],["key_hash","text"],["expires_at","timestamptz"],["rbac_id","text"]],
  readers: { int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "created_at": v[1], "user_id": v[2], "key": v[3], "updated_at": v[4], "name": v[5], "key_hash": v[6], "expires_at": v[7], "rbac_id": v[8] }),
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/public/app_queries/apikey/insert_apikey.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ userId: string; isHashed: boolean; plainKey: string; name: string; expiresAt?: string | null }, {
  id: bigint;
  created_at: string | null;
  user_id: string;
  key: string | null;
  updated_at: string | null;
  name: string;
  /** SHA-256 hash of the API key. When set, the key column is cleared to null for security. */
  key_hash: string | null;
  /** When this API key expires. NULL means never expires. */
  expires_at: string | null;
  /** Stable UUID to bind RBAC roles to api keys. */
  rbac_id: string;
}, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": insertApikey.StandardQuery;
};
export declare namespace insertApikey {
  type Params = { userId: string; isHashed: boolean; plainKey: string; name: string; expiresAt?: string | null };
  type Row = {
    id: bigint;
    created_at: string | null;
    user_id: string;
    key: string | null;
    updated_at: string | null;
    name: string;
    /** SHA-256 hash of the API key. When set, the key column is cleared to null for security. */
    key_hash: string | null;
    /** When this API key expires. NULL means never expires. */
    expires_at: string | null;
    /** Stable UUID to bind RBAC roles to api keys. */
    rbac_id: string;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "user_id"; decode(value: string): string }, { readonly name: "key"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "key_hash"; decode(value: string): string }, { readonly name: "expires_at"; decode(value: string): string }, { readonly name: "rbac_id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * INSERT INTO public.audit_logs (
 *   table_name, record_id, operation, org_id, user_id, actor_type, actor_user_id,
 *   actor_apikey_id, actor_apikey_name, old_record, new_record, changed_fields
 * ) VALUES (
 *   :tableName,
 *   :recordId,
 *   :operation,
 *   :orgId::uuid,
 *   :userId::uuid,
 *   :actorType,
 *   :actorUserId::uuid,
 *   :actorApikeyId::nullable(bigint),
 *   :actorApikeyName::nullable(text),
 *   :oldRecord::nullable(jsonb),
 *   :newRecord::nullable(jsonb),
 *   :changedFields::nullable(text[])
 * )
 * ```
 */
export const insertOtaKeyVaultAuditLog = reylo.definePostgresQuery({
  sql: "INSERT INTO public.audit_logs (\n  table_name, record_id, operation, org_id, user_id, actor_type, actor_user_id,\n  actor_apikey_id, actor_apikey_name, old_record, new_record, changed_fields\n) VALUES (\n  :tableName,\n  :recordId,\n  :operation,\n  :orgId::uuid,\n  :userId::uuid,\n  :actorType,\n  :actorUserId::uuid,\n  :actorApikeyId::nullable(bigint),\n  :actorApikeyName::nullable(text),\n  :oldRecord::nullable(jsonb),\n  :newRecord::nullable(jsonb),\n  :changedFields::nullable(text[])\n)\n",
  params: ["tableName","recordId","operation","orgId","userId","actorType","actorUserId","actorApikeyId","actorApikeyName","oldRecord","newRecord","changedFields"],
  cardinality: "none",
  text: "INSERT INTO public.audit_logs (\n  table_name, record_id, operation, org_id, user_id, actor_type, actor_user_id,\n  actor_apikey_id, actor_apikey_name, old_record, new_record, changed_fields\n) VALUES (\n  $1,\n  $2,\n  $3,\n  $4::uuid,\n  $5::uuid,\n  $6,\n  $7::uuid,\n  $8::bigint,\n  $9::text,\n  $10::jsonb,\n  $11::jsonb,\n  $12::text[]\n)",
  order: ["tableName","recordId","operation","orgId","userId","actorType","actorUserId","actorApikeyId","actorApikeyName","oldRecord","newRecord","changedFields"],
  marks: [[202,204],[208,210],[214,216],[220,222],[232,234],[244,246],[250,252],[262,264],[276,278],[288,291],[302,305],[316,319]],
  inputs: {"tableName":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"recordId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"operation":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"actorType":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"actorUserId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"actorApikeyId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":true},"actorApikeyName":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"oldRecord":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":true},"newRecord":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":true},"changedFields":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":true}},
  columns: [],
  jsonWriter: reylo.jsonWriter,
  source: "supabase/functions/_backend/public/app_queries/app/insert_ota_key_vault_audit_log.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{
  /** Name of the table that was modified (orgs, apps, channels, app_versions, org_users) */
  tableName: string;
  /** Primary key of the affected record */
  recordId: string;
  /** Type of operation: INSERT, UPDATE, or DELETE */
  operation: string;
  /** Organization context for filtering. Kept without a foreign key so audit history survives organization deletion. */
  orgId: string;
  /** Legacy actor user id. Kept without a foreign key so audit history survives user deletion. */
  userId: string;
  /** Source of the action: user, apikey, system, or unknown for older rows that cannot be classified. */
  actorType: string;
  /** Snapshot of the user id behind the action. No foreign key by design. */
  actorUserId: string;
  /** Snapshot of the API key id used for the action. The API key secret is never stored here. */
  actorApikeyId?: number | bigint | string | null;
  /** Snapshot of the API key name at audit time. */
  actorApikeyName?: string | null;
  /** Previous state of the record (null for INSERT) */
  oldRecord?: JsonInput;
  /** New state of the record (null for DELETE) */
  newRecord?: JsonInput;
  /** Array of field names that changed (for UPDATE operations) */
  changedFields?: string[] | null;
}, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": insertOtaKeyVaultAuditLog.StandardQuery;
};
export declare namespace insertOtaKeyVaultAuditLog {
  type Params = {
    /** Name of the table that was modified (orgs, apps, channels, app_versions, org_users) */
    tableName: string;
    /** Primary key of the affected record */
    recordId: string;
    /** Type of operation: INSERT, UPDATE, or DELETE */
    operation: string;
    /** Organization context for filtering. Kept without a foreign key so audit history survives organization deletion. */
    orgId: string;
    /** Legacy actor user id. Kept without a foreign key so audit history survives user deletion. */
    userId: string;
    /** Source of the action: user, apikey, system, or unknown for older rows that cannot be classified. */
    actorType: string;
    /** Snapshot of the user id behind the action. No foreign key by design. */
    actorUserId: string;
    /** Snapshot of the API key id used for the action. The API key secret is never stored here. */
    actorApikeyId?: number | bigint | string | null;
    /** Snapshot of the API key name at audit time. */
    actorApikeyName?: string | null;
    /** Previous state of the record (null for INSERT) */
    oldRecord?: JsonInput;
    /** New state of the record (null for DELETE) */
    newRecord?: JsonInput;
    /** Array of field names that changed (for UPDATE operations) */
    changedFields?: string[] | null;
  };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT
 *     :appId::text AS app_id,
 *     :envelope::jsonb AS envelope,
 *     :publicKey::text AS public_key,
 *     :publicKeySha256::text AS public_key_sha256,
 *     :userId::uuid AS user_id
 * )
 * INSERT INTO public.app_ota_key_vault
 *   (app_id, envelope, public_key, public_key_sha256, created_by, updated_by)
 * SELECT
 *   input.app_id, input.envelope, input.public_key, input.public_key_sha256, input.user_id, input.user_id
 * FROM input
 * ON CONFLICT (app_id) DO UPDATE SET app_id = EXCLUDED.app_id
 * RETURNING
 *   app_id, envelope, public_key, public_key_sha256, revision, created_at, updated_at,
 *   (xmax = 0) AS inserted,
 *   (SELECT owner_org FROM public.apps WHERE app_id = public.app_ota_key_vault.app_id) AS owner_org
 * ```
 */
export const insertOtaKeyVaultOrNoop = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT\n    :appId::text AS app_id,\n    :envelope::jsonb AS envelope,\n    :publicKey::text AS public_key,\n    :publicKeySha256::text AS public_key_sha256,\n    :userId::uuid AS user_id\n)\nINSERT INTO public.app_ota_key_vault\n  (app_id, envelope, public_key, public_key_sha256, created_by, updated_by)\nSELECT\n  input.app_id, input.envelope, input.public_key, input.public_key_sha256, input.user_id, input.user_id\nFROM input\nON CONFLICT (app_id) DO UPDATE SET app_id = EXCLUDED.app_id\nRETURNING\n  app_id, envelope, public_key, public_key_sha256, revision, created_at, updated_at,\n  (xmax = 0) AS inserted,\n  (SELECT owner_org FROM public.apps WHERE app_id = public.app_ota_key_vault.app_id) AS owner_org\n",
  params: ["appId","envelope","publicKey","publicKeySha256","userId"],
  cardinality: "one",
  text: "WITH input AS (\n  SELECT\n    $1::text AS app_id,\n    $2::jsonb AS envelope,\n    $3::text AS public_key,\n    $4::text AS public_key_sha256,\n    $5::uuid AS user_id\n)\nINSERT INTO public.app_ota_key_vault\n  (app_id, envelope, public_key, public_key_sha256, created_by, updated_by)\nSELECT\n  input.app_id, input.envelope, input.public_key, input.public_key_sha256, input.user_id, input.user_id\nFROM input\nON CONFLICT (app_id) DO UPDATE SET app_id = EXCLUDED.app_id\nRETURNING\n  app_id, envelope, public_key, public_key_sha256, revision, created_at, updated_at,\n  (xmax = 0) AS inserted,\n  (SELECT owner_org FROM public.apps WHERE app_id = public.app_ota_key_vault.app_id) AS owner_org",
  order: ["appId","envelope","publicKey","publicKeySha256","userId"],
  marks: [[29,31],[53,55],[80,82],[108,110],[143,145]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"envelope":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false},"publicKey":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"publicKeySha256":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["app_id","text"],["envelope","json"],["public_key","text"],["public_key_sha256","text"],["revision","int8"],["created_at","timestamptz"],["updated_at","timestamptz"],["inserted","bool"],["owner_org","text"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "app_id": v[0], "envelope": v[1], "public_key": v[2], "public_key_sha256": v[3], "revision": v[4], "created_at": v[5], "updated_at": v[6], "inserted": v[7], "owner_org": v[8] }),
  jsonWriter: reylo.jsonWriter,
  source: "supabase/functions/_backend/public/app_queries/app/insert_ota_key_vault_or_noop.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; envelope: JsonInput; publicKey: string; publicKeySha256: string; userId: string }, {
  app_id: string;
  /** Client-side AES-256-GCM envelope (PBKDF2-SHA256 key from the customer vault secret), AAD bound to app_id and public_key_sha256. */
  envelope: Json;
  public_key: string;
  /** SHA-256 of the PKCS#1 DER public key paired with the encrypted private key. */
  public_key_sha256: string;
  revision: bigint;
  created_at: string;
  updated_at: string;
  inserted: boolean;
  owner_org: string | null;
}, "one", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "app_id" | "created_at" | "envelope" | "public_key" | "public_key_sha256" | "revision" | "updated_at"; table: "app_ota_key_vault" };
  "23503": { constraint: "app_ota_key_vault_app_id_fkey" | "app_ota_key_vault_created_by_fkey" | "app_ota_key_vault_updated_by_fkey"; table: "app_ota_key_vault" | "apps" | "users" };
  "23505": { constraint: "app_ota_key_vault_pkey"; table: "app_ota_key_vault" };
  "23514": { constraint: "app_ota_key_vault_envelope_size_check" | "app_ota_key_vault_fingerprint_check" | "app_ota_key_vault_revision_check"; table: "app_ota_key_vault" };
}>> & {
  readonly source: string;
  readonly "~standard": insertOtaKeyVaultOrNoop.StandardQuery;
};
export declare namespace insertOtaKeyVaultOrNoop {
  type Params = { appId: string; envelope: JsonInput; publicKey: string; publicKeySha256: string; userId: string };
  type Row = {
    app_id: string;
    /** Client-side AES-256-GCM envelope (PBKDF2-SHA256 key from the customer vault secret), AAD bound to app_id and public_key_sha256. */
    envelope: Json;
    public_key: string;
    /** SHA-256 of the PKCS#1 DER public key paired with the encrypted private key. */
    public_key_sha256: string;
    revision: bigint;
    created_at: string;
    updated_at: string;
    inserted: boolean;
    owner_org: string | null;
  };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "app_id" | "created_at" | "envelope" | "public_key" | "public_key_sha256" | "revision" | "updated_at"; table: "app_ota_key_vault" };
    "23503": { constraint: "app_ota_key_vault_app_id_fkey" | "app_ota_key_vault_created_by_fkey" | "app_ota_key_vault_updated_by_fkey"; table: "app_ota_key_vault" | "apps" | "users" };
    "23505": { constraint: "app_ota_key_vault_pkey"; table: "app_ota_key_vault" };
    "23514": { constraint: "app_ota_key_vault_envelope_size_check" | "app_ota_key_vault_fingerprint_check" | "app_ota_key_vault_revision_check"; table: "app_ota_key_vault" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "envelope"; decode(value: string): Json }, { readonly name: "public_key"; decode(value: string): string }, { readonly name: "public_key_sha256"; decode(value: string): string }, { readonly name: "revision"; decode(value: string): bigint }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "inserted"; decode(value: string): boolean }, { readonly name: "owner_org"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT gid
 * FROM public.get_orgs_v6()
 * ```
 */
export const listAccessibleOrgs = reylo.definePostgresQuery({
  sql: "SELECT gid\nFROM public.get_orgs_v6()\n",
  params: [],
  cardinality: "many",
  text: "SELECT gid\nFROM public.get_orgs_v6()",
  order: [],
  marks: [],
  inputs: {},
  columns: [["gid","text"]],
  row: (v) => ({ "gid": v[0] }),
  source: "supabase/functions/_backend/public/app_queries/app/list_accessible_orgs.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<Record<never, never>, { gid: string | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listAccessibleOrgs.StandardQuery;
};
export declare namespace listAccessibleOrgs {
  type Params = Record<never, never>;
  type Row = { gid: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "gid"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id, name, created_at
 * FROM public.app_versions
 * WHERE app_id = :appId AND deleted = false
 * ORDER BY created_at DESC, id DESC
 * ```
 */
export const listActiveBundlesForCleanup = reylo.definePostgresQuery({
  sql: "SELECT id, name, created_at\nFROM public.app_versions\nWHERE app_id = :appId AND deleted = false\nORDER BY created_at DESC, id DESC\n",
  params: ["appId"],
  cardinality: "many",
  text: "SELECT id, name, created_at\nFROM public.app_versions\nWHERE app_id = $1 AND deleted = false\nORDER BY created_at DESC, id DESC",
  order: ["appId"],
  marks: [[68,70]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int8"],["name","text"],["created_at","timestamptz"]],
  readers: { int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "name": v[1], "created_at": v[2] }),
  key: ["id"],
  ordered: true,
  source: "supabase/functions/_backend/public/app_queries/bundle/list_active_bundles_for_cleanup.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, { id: bigint; name: string; created_at: string | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listActiveBundlesForCleanup.StandardQuery;
};
export declare namespace listActiveBundlesForCleanup {
  type Params = { appId: string };
  type Row = { id: bigint; name: string; created_at: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "name"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }]; readonly ordered: true } }
}

/**
 * ```sql
 * SELECT id
 * FROM public.app_versions
 * WHERE app_id = :appId
 *   AND id = :versionId::bigint
 *   AND owner_org = :ownerOrg::uuid
 *   AND deleted = false
 * LIMIT 2
 * ```
 */
export const listActiveVersionByIdAndOrg = reylo.definePostgresQuery({
  sql: "SELECT id\nFROM public.app_versions\nWHERE app_id = :appId\n  AND id = :versionId::bigint\n  AND owner_org = :ownerOrg::uuid\n  AND deleted = false\nLIMIT 2\n",
  params: ["appId","versionId","ownerOrg"],
  cardinality: "maybeOne",
  text: "SELECT id\nFROM public.app_versions\nWHERE app_id = $1\n  AND id = $2::bigint\n  AND owner_org = $3::uuid\n  AND deleted = false\nLIMIT 2",
  order: ["appId","versionId","ownerOrg"],
  marks: [[50,52],[64,66],[93,95]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0] }),
  source: "supabase/functions/_backend/public/app_queries/channel/list_active_version_by_id_and_org.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; versionId: number | bigint | string; ownerOrg: string }, { id: bigint }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listActiveVersionByIdAndOrg.StandardQuery;
};
export declare namespace listActiveVersionByIdAndOrg {
  type Params = { appId: string; versionId: number | bigint | string; ownerOrg: string };
  type Row = { id: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * SELECT id
 * FROM public.app_versions
 * WHERE app_id = :appId
 *   AND name = :name
 *   AND owner_org = :ownerOrg::uuid
 *   AND deleted = false
 * LIMIT 2
 * ```
 */
export const listActiveVersionByNameAndOrg = reylo.definePostgresQuery({
  sql: "SELECT id\nFROM public.app_versions\nWHERE app_id = :appId\n  AND name = :name\n  AND owner_org = :ownerOrg::uuid\n  AND deleted = false\nLIMIT 2\n",
  params: ["appId","name","ownerOrg"],
  cardinality: "maybeOne",
  text: "SELECT id\nFROM public.app_versions\nWHERE app_id = $1\n  AND name = $2\n  AND owner_org = $3::uuid\n  AND deleted = false\nLIMIT 2",
  order: ["appId","name","ownerOrg"],
  marks: [[50,52],[66,68],[87,89]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"name":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0] }),
  source: "supabase/functions/_backend/public/app_queries/channel/list_active_version_by_name_and_org.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; name: string; ownerOrg: string }, { id: bigint }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listActiveVersionByNameAndOrg.StandardQuery;
};
export declare namespace listActiveVersionByNameAndOrg {
  type Params = { appId: string; name: string; ownerOrg: string };
  type Row = { id: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * SELECT DISTINCT principal_id::text AS principal_id, org_id::text AS org_id
 * FROM public.role_bindings
 * WHERE principal_type = public.rbac_principal_apikey()
 *   AND principal_id = ANY(:rbacIds::uuid[])
 *   AND org_id IS NOT NULL
 *   AND (expires_at IS NULL OR expires_at > now())
 * ```
 */
export const listApikeyBindingOrgIds = reylo.definePostgresQuery({
  sql: "SELECT DISTINCT principal_id::text AS principal_id, org_id::text AS org_id\nFROM public.role_bindings\nWHERE principal_type = public.rbac_principal_apikey()\n  AND principal_id = ANY(:rbacIds::uuid[])\n  AND org_id IS NOT NULL\n  AND (expires_at IS NULL OR expires_at > now())\n",
  params: ["rbacIds"],
  cardinality: "many",
  text: "SELECT DISTINCT principal_id::text AS principal_id, org_id::text AS org_id\nFROM public.role_bindings\nWHERE principal_type = public.rbac_principal_apikey()\n  AND principal_id = ANY($1::uuid[])\n  AND org_id IS NOT NULL\n  AND (expires_at IS NULL OR expires_at > now())",
  order: ["rbacIds"],
  marks: [[180,182]],
  inputs: {"rbacIds":{"type":{"kind":"array","element":{"type":{"kind":"uuid","label":"uuid"},"nullable":true},"label":"_uuid"},"kind":"text[]","nullable":false}},
  columns: [["principal_id","text"],["org_id","text"]],
  row: (v) => ({ "principal_id": v[0], "org_id": v[1] }),
  key: ["principal_id","org_id"],
  source: "supabase/functions/_backend/public/app_queries/apikey/list_apikey_binding_org_ids.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ rbacIds: string[] }, { principal_id: string; org_id: string }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listApikeyBindingOrgIds.StandardQuery;
};
export declare namespace listApikeyBindingOrgIds {
  type Params = { rbacIds: string[] };
  type Row = { principal_id: string; org_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "principal_id"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT apikey_rbac_id::text AS apikey_rbac_id, permission_key
 * FROM public.apikey_global_permissions
 * WHERE apikey_rbac_id = ANY(:rbacIds::uuid[])
 * ```
 */
export const listApikeyGlobalPermissions = reylo.definePostgresQuery({
  sql: "SELECT apikey_rbac_id::text AS apikey_rbac_id, permission_key\nFROM public.apikey_global_permissions\nWHERE apikey_rbac_id = ANY(:rbacIds::uuid[])\n",
  params: ["rbacIds"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT apikey_rbac_id::text AS apikey_rbac_id, permission_key\nFROM public.apikey_global_permissions\nWHERE apikey_rbac_id = ANY($1::uuid[])",
  order: ["rbacIds"],
  marks: [[127,129]],
  inputs: {"rbacIds":{"type":{"kind":"array","element":{"type":{"kind":"uuid","label":"uuid"},"nullable":true},"label":"_uuid"},"kind":"text[]","nullable":false}},
  columns: [["apikey_rbac_id","text"],["permission_key","text"]],
  row: (v) => ({ "apikey_rbac_id": v[0], "permission_key": v[1] }),
  source: "supabase/functions/_backend/public/app_queries/apikey/list_apikey_global_permissions.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ rbacIds: string[] }, { apikey_rbac_id: string; permission_key: string }, "many", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": listApikeyGlobalPermissions.StandardQuery;
};
export declare namespace listApikeyGlobalPermissions {
  type Params = { rbacIds: string[] };
  type Row = { apikey_rbac_id: string; permission_key: string };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "apikey_rbac_id"; decode(value: string): string }, { readonly name: "permission_key"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT DISTINCT r.name AS role_name, rb.org_id::text AS org_id
 * FROM public.role_bindings rb
 * JOIN public.roles r ON r.id = rb.role_id
 * WHERE rb.principal_type = public.rbac_principal_apikey()
 *   AND rb.principal_id = :apikeyRbacId::uuid
 *   AND rb.org_id IS NOT NULL
 *   AND (rb.expires_at IS NULL OR rb.expires_at > now())
 * ```
 */
export const listApikeyOrgRoleBindings = reylo.definePostgresQuery({
  sql: "SELECT DISTINCT r.name AS role_name, rb.org_id::text AS org_id\nFROM public.role_bindings rb\nJOIN public.roles r ON r.id = rb.role_id\nWHERE rb.principal_type = public.rbac_principal_apikey()\n  AND rb.principal_id = :apikeyRbacId::uuid\n  AND rb.org_id IS NOT NULL\n  AND (rb.expires_at IS NULL OR rb.expires_at > now())\n",
  params: ["apikeyRbacId"],
  cardinality: "many",
  text: "SELECT DISTINCT r.name AS role_name, rb.org_id::text AS org_id\nFROM public.role_bindings rb\nJOIN public.roles r ON r.id = rb.role_id\nWHERE rb.principal_type = public.rbac_principal_apikey()\n  AND rb.principal_id = $1::uuid\n  AND rb.org_id IS NOT NULL\n  AND (rb.expires_at IS NULL OR rb.expires_at > now())",
  order: ["apikeyRbacId"],
  marks: [[214,216]],
  inputs: {"apikeyRbacId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["role_name","text"],["org_id","text"]],
  row: (v) => ({ "role_name": v[0], "org_id": v[1] }),
  key: ["role_name","org_id"],
  source: "supabase/functions/_backend/public/app_queries/apikey/list_apikey_org_role_bindings.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ apikeyRbacId: string }, { role_name: string; org_id: string }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listApikeyOrgRoleBindings.StandardQuery;
};
export declare namespace listApikeyOrgRoleBindings {
  type Params = { apikeyRbacId: string };
  type Row = { role_name: string; org_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "role_name"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id, need_onboarding
 * FROM public.apps
 * WHERE owner_org = :ownerOrg::uuid AND app_id = :appId
 * LIMIT 2
 * ```
 */
export const listAppOnboardingStatusByOrgAndId = reylo.definePostgresQuery({
  sql: "SELECT id, need_onboarding\nFROM public.apps\nWHERE owner_org = :ownerOrg::uuid AND app_id = :appId\nLIMIT 2\n",
  params: ["ownerOrg","appId"],
  cardinality: "maybeOne",
  text: "SELECT id, need_onboarding\nFROM public.apps\nWHERE owner_org = $1::uuid AND app_id = $2\nLIMIT 2",
  order: ["ownerOrg","appId"],
  marks: [[62,64],[84,86]],
  inputs: {"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"],["need_onboarding","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "id": v[0], "need_onboarding": v[1] }),
  source: "supabase/functions/_backend/public/app_queries/app/list_app_onboarding_status_by_org_and_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ ownerOrg: string; appId: string }, {
  /** UUID scope id for RBAC (app-level roles reference this id). */
  id: string | null;
  /** True while the app is in the guided onboarding flow and may contain temporary onboarding/demo data. */
  need_onboarding: boolean;
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listAppOnboardingStatusByOrgAndId.StandardQuery;
};
export declare namespace listAppOnboardingStatusByOrgAndId {
  type Params = { ownerOrg: string; appId: string };
  type Row = {
    /** UUID scope id for RBAC (app-level roles reference this id). */
    id: string | null;
    /** True while the app is in the guided onboarding flow and may contain temporary onboarding/demo data. */
    need_onboarding: boolean;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "need_onboarding"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT *
 * FROM public.apps
 * WHERE owner_org = ANY(:orgIds::uuid[])
 * LIMIT LEAST(:limit::bigint, 1000) OFFSET :offset::bigint
 * ```
 */
export const listAppsByOrgs = reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.apps\nWHERE owner_org = ANY(:orgIds::uuid[])\nLIMIT LEAST(:limit::bigint, 1000) OFFSET :offset::bigint\n",
  params: ["orgIds","limit","offset"],
  cardinality: "many",
  text: "SELECT *\nFROM public.apps\nWHERE owner_org = ANY($1::uuid[])\nLIMIT LEAST($2::bigint, 1000) OFFSET $3::bigint",
  order: ["orgIds","limit","offset"],
  marks: [[48,50],[72,74],[97,99]],
  inputs: {"orgIds":{"type":{"kind":"array","element":{"type":{"kind":"uuid","label":"uuid"},"nullable":true},"label":"_uuid"},"kind":"text[]","nullable":false},"limit":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"offset":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["created_at","timestamptz"],["app_id","text"],["icon_url","text"],["user_id","text"],["name","text"],["last_version","text"],["updated_at","timestamptz"],["id","text"],["retention","int8"],["owner_org","text"],["default_upload_channel","text"],["transfer_history","json[]"],["channel_device_count","int8"],["manifest_bundle_count","int8"],["expose_metadata","bool"],["allow_preview","bool"],["allow_device_custom_id","bool"],["need_onboarding","bool"],["existing_app","bool"],["ios_store_url","text"],["android_store_url","text"],["build_timeout_seconds","int8"],["build_timeout_updated_at","timestamptz"],["block_provider_infra_requests","bool"],["rollout_channel_count","int8"],["rollout_paused_version_names","text[]"],["created_from_onboarding","bool"],["onboarding_completed_at","timestamptz"],["onboarding","json"],["device_data_collection","json"],["bundle_incompatible_alert","text"],["serving_regions","text[]"],["serving_region_mode","text"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "created_at": v[0], "app_id": v[1], "icon_url": v[2], "user_id": v[3], "name": v[4], "last_version": v[5], "updated_at": v[6], "id": v[7], "retention": v[8], "owner_org": v[9], "default_upload_channel": v[10], "transfer_history": v[11], "channel_device_count": v[12], "manifest_bundle_count": v[13], "expose_metadata": v[14], "allow_preview": v[15], "allow_device_custom_id": v[16], "need_onboarding": v[17], "existing_app": v[18], "ios_store_url": v[19], "android_store_url": v[20], "build_timeout_seconds": v[21], "build_timeout_updated_at": v[22], "block_provider_infra_requests": v[23], "rollout_channel_count": v[24], "rollout_paused_version_names": v[25], "created_from_onboarding": v[26], "onboarding_completed_at": v[27], "onboarding": v[28], "device_data_collection": v[29], "bundle_incompatible_alert": v[30], "serving_regions": v[31], "serving_region_mode": v[32] }),
  dimensions: reylo.arrayDimensions,
  key: ["app_id"],
  source: "supabase/functions/_backend/public/app_queries/app/list_apps_by_orgs.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgIds: string[]; limit: number | bigint | string; offset: number | bigint | string }, {
  created_at: string | null;
  app_id: string;
  icon_url: string;
  user_id: string | null;
  name: string | null;
  last_version: string | null;
  updated_at: string | null;
  /** UUID scope id for RBAC (app-level roles reference this id). */
  id: string | null;
  retention: bigint;
  owner_org: string;
  default_upload_channel: string;
  transfer_history: Json[] | null;
  channel_device_count: bigint;
  manifest_bundle_count: bigint;
  /** When true, bundle link and comment metadata are exposed to the plugin in update responses */
  expose_metadata: boolean;
  /** When true, bundle preview is enabled for this app */
  allow_preview: boolean;
  /** When true, devices can persist custom_id via unauthenticated /stats telemetry. When false, custom_id is ignored and a customIdBlocked stat is emitted. */
  allow_device_custom_id: boolean;
  /** True while the app is in the guided onboarding flow and may contain temporary onboarding/demo data. */
  need_onboarding: boolean;
  /** True when the customer already has an existing mobile app and the CLI should not scaffold a fresh Capacitor app during onboarding. */
  existing_app: boolean;
  /** Optional App Store URL collected during onboarding to prefill metadata for existing apps. */
  ios_store_url: string | null;
  /** Optional Google Play URL collected during onboarding to prefill metadata for existing apps. */
  android_store_url: string | null;
  /** Maximum native cloud build runtime in seconds before the job is cancelled and billable time is capped. */
  build_timeout_seconds: bigint;
  /** Timestamp when the native cloud build timeout setting last changed. */
  build_timeout_updated_at: string;
  /** When true, /updates, /stats, and /channel_self block known Google/Apple infrastructure IPs. Existing apps default to false; newly created apps default to true. */
  block_provider_infra_requests: boolean;
  rollout_channel_count: bigint;
  rollout_paused_version_names: (string | null)[];
  /** True when the app was created from the guided CLI onboarding flow. */
  created_from_onboarding: boolean;
  /** Timestamp when the guided onboarding flow was completed for this app. */
  onboarding_completed_at: string | null;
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
  /** Per-app flags for optional device telemetry persisted to stats/devices. Update routing may still use request fields when a flag is false. Missing keys default to true. */
  device_data_collection: Json;
  /** Default sends incompatible bundle alerts for default download channels. All includes every channel unless overridden. */
  bundle_incompatible_alert: "default" | "all";
  /** Requested regional plugin metadata reads. Activated by strongly consistent serving-policy publication. Does not restrict global replication or bundle storage. */
  serving_regions: (string | null)[];
  /** route accepts all ingress regions; block rejects trusted ingress outside serving_regions. Requested settings remain pending until published. */
  serving_region_mode: "route" | "block";
}, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listAppsByOrgs.StandardQuery;
};
export declare namespace listAppsByOrgs {
  type Params = { orgIds: string[]; limit: number | bigint | string; offset: number | bigint | string };
  type Row = {
    created_at: string | null;
    app_id: string;
    icon_url: string;
    user_id: string | null;
    name: string | null;
    last_version: string | null;
    updated_at: string | null;
    /** UUID scope id for RBAC (app-level roles reference this id). */
    id: string | null;
    retention: bigint;
    owner_org: string;
    default_upload_channel: string;
    transfer_history: Json[] | null;
    channel_device_count: bigint;
    manifest_bundle_count: bigint;
    /** When true, bundle link and comment metadata are exposed to the plugin in update responses */
    expose_metadata: boolean;
    /** When true, bundle preview is enabled for this app */
    allow_preview: boolean;
    /** When true, devices can persist custom_id via unauthenticated /stats telemetry. When false, custom_id is ignored and a customIdBlocked stat is emitted. */
    allow_device_custom_id: boolean;
    /** True while the app is in the guided onboarding flow and may contain temporary onboarding/demo data. */
    need_onboarding: boolean;
    /** True when the customer already has an existing mobile app and the CLI should not scaffold a fresh Capacitor app during onboarding. */
    existing_app: boolean;
    /** Optional App Store URL collected during onboarding to prefill metadata for existing apps. */
    ios_store_url: string | null;
    /** Optional Google Play URL collected during onboarding to prefill metadata for existing apps. */
    android_store_url: string | null;
    /** Maximum native cloud build runtime in seconds before the job is cancelled and billable time is capped. */
    build_timeout_seconds: bigint;
    /** Timestamp when the native cloud build timeout setting last changed. */
    build_timeout_updated_at: string;
    /** When true, /updates, /stats, and /channel_self block known Google/Apple infrastructure IPs. Existing apps default to false; newly created apps default to true. */
    block_provider_infra_requests: boolean;
    rollout_channel_count: bigint;
    rollout_paused_version_names: (string | null)[];
    /** True when the app was created from the guided CLI onboarding flow. */
    created_from_onboarding: boolean;
    /** Timestamp when the guided onboarding flow was completed for this app. */
    onboarding_completed_at: string | null;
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
    /** Per-app flags for optional device telemetry persisted to stats/devices. Update routing may still use request fields when a flag is false. Missing keys default to true. */
    device_data_collection: Json;
    /** Default sends incompatible bundle alerts for default download channels. All includes every channel unless overridden. */
    bundle_incompatible_alert: "default" | "all";
    /** Requested regional plugin metadata reads. Activated by strongly consistent serving-policy publication. Does not restrict global replication or bundle storage. */
    serving_regions: (string | null)[];
    /** route accepts all ingress regions; block rejects trusted ingress outside serving_regions. Requested settings remain pending until published. */
    serving_region_mode: "route" | "block";
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "created_at"; decode(value: string): string }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "icon_url"; decode(value: string): string }, { readonly name: "user_id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "last_version"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "id"; decode(value: string): string }, { readonly name: "retention"; decode(value: string): bigint }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "default_upload_channel"; decode(value: string): string }, { readonly name: "transfer_history"; decode(value: string): Json[] }, { readonly name: "channel_device_count"; decode(value: string): bigint }, { readonly name: "manifest_bundle_count"; decode(value: string): bigint }, { readonly name: "expose_metadata"; decode(value: string): boolean }, { readonly name: "allow_preview"; decode(value: string): boolean }, { readonly name: "allow_device_custom_id"; decode(value: string): boolean }, { readonly name: "need_onboarding"; decode(value: string): boolean }, { readonly name: "existing_app"; decode(value: string): boolean }, { readonly name: "ios_store_url"; decode(value: string): string }, { readonly name: "android_store_url"; decode(value: string): string }, { readonly name: "build_timeout_seconds"; decode(value: string): bigint }, { readonly name: "build_timeout_updated_at"; decode(value: string): string }, { readonly name: "block_provider_infra_requests"; decode(value: string): boolean }, { readonly name: "rollout_channel_count"; decode(value: string): bigint }, { readonly name: "rollout_paused_version_names"; decode(value: string): (string | null)[] }, { readonly name: "created_from_onboarding"; decode(value: string): boolean }, { readonly name: "onboarding_completed_at"; decode(value: string): string }, { readonly name: "onboarding"; decode(value: string): Json }, { readonly name: "device_data_collection"; decode(value: string): Json }, { readonly name: "bundle_incompatible_alert"; decode(value: string): "default" | "all" }, { readonly name: "serving_regions"; decode(value: string): (string | null)[] }, { readonly name: "serving_region_mode"; decode(value: string): "route" | "block" }] } }
}

/**
 * ```sql
 * SELECT id::text AS id, app_id, owner_org::text AS owner_org
 * FROM public.apps
 * WHERE id = ANY(:appUuids::uuid[])
 * ```
 */
export const listAppsByUuids = reylo.definePostgresQuery({
  sql: "SELECT id::text AS id, app_id, owner_org::text AS owner_org\nFROM public.apps\nWHERE id = ANY(:appUuids::uuid[])\n",
  params: ["appUuids"],
  cardinality: "many",
  text: "SELECT id::text AS id, app_id, owner_org::text AS owner_org\nFROM public.apps\nWHERE id = ANY($1::uuid[])",
  order: ["appUuids"],
  marks: [[92,94]],
  inputs: {"appUuids":{"type":{"kind":"array","element":{"type":{"kind":"uuid","label":"uuid"},"nullable":true},"label":"_uuid"},"kind":"text[]","nullable":false}},
  columns: [["id","text"],["app_id","text"],["owner_org","text"]],
  row: (v) => ({ "id": v[0], "app_id": v[1], "owner_org": v[2] }),
  key: ["app_id"],
  source: "supabase/functions/_backend/public/app_queries/apikey/list_apps_by_uuids.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appUuids: string[] }, { id: string; app_id: string; owner_org: string }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listAppsByUuids.StandardQuery;
};
export declare namespace listAppsByUuids {
  type Params = { appUuids: string[] };
  type Row = { id: string; app_id: string; owner_org: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT *
 * FROM public.apps
 * LIMIT LEAST(:limit::bigint, 1000) OFFSET :offset::bigint
 * ```
 */
export const listAppsPaginated = reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.apps\nLIMIT LEAST(:limit::bigint, 1000) OFFSET :offset::bigint\n",
  params: ["limit","offset"],
  cardinality: "many",
  text: "SELECT *\nFROM public.apps\nLIMIT LEAST($1::bigint, 1000) OFFSET $2::bigint",
  order: ["limit","offset"],
  marks: [[38,40],[63,65]],
  inputs: {"limit":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"offset":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["created_at","timestamptz"],["app_id","text"],["icon_url","text"],["user_id","text"],["name","text"],["last_version","text"],["updated_at","timestamptz"],["id","text"],["retention","int8"],["owner_org","text"],["default_upload_channel","text"],["transfer_history","json[]"],["channel_device_count","int8"],["manifest_bundle_count","int8"],["expose_metadata","bool"],["allow_preview","bool"],["allow_device_custom_id","bool"],["need_onboarding","bool"],["existing_app","bool"],["ios_store_url","text"],["android_store_url","text"],["build_timeout_seconds","int8"],["build_timeout_updated_at","timestamptz"],["block_provider_infra_requests","bool"],["rollout_channel_count","int8"],["rollout_paused_version_names","text[]"],["created_from_onboarding","bool"],["onboarding_completed_at","timestamptz"],["onboarding","json"],["device_data_collection","json"],["bundle_incompatible_alert","text"],["serving_regions","text[]"],["serving_region_mode","text"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "created_at": v[0], "app_id": v[1], "icon_url": v[2], "user_id": v[3], "name": v[4], "last_version": v[5], "updated_at": v[6], "id": v[7], "retention": v[8], "owner_org": v[9], "default_upload_channel": v[10], "transfer_history": v[11], "channel_device_count": v[12], "manifest_bundle_count": v[13], "expose_metadata": v[14], "allow_preview": v[15], "allow_device_custom_id": v[16], "need_onboarding": v[17], "existing_app": v[18], "ios_store_url": v[19], "android_store_url": v[20], "build_timeout_seconds": v[21], "build_timeout_updated_at": v[22], "block_provider_infra_requests": v[23], "rollout_channel_count": v[24], "rollout_paused_version_names": v[25], "created_from_onboarding": v[26], "onboarding_completed_at": v[27], "onboarding": v[28], "device_data_collection": v[29], "bundle_incompatible_alert": v[30], "serving_regions": v[31], "serving_region_mode": v[32] }),
  dimensions: reylo.arrayDimensions,
  key: ["app_id"],
  source: "supabase/functions/_backend/public/app_queries/app/list_apps_paginated.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ limit: number | bigint | string; offset: number | bigint | string }, {
  created_at: string | null;
  app_id: string;
  icon_url: string;
  user_id: string | null;
  name: string | null;
  last_version: string | null;
  updated_at: string | null;
  /** UUID scope id for RBAC (app-level roles reference this id). */
  id: string | null;
  retention: bigint;
  owner_org: string;
  default_upload_channel: string;
  transfer_history: Json[] | null;
  channel_device_count: bigint;
  manifest_bundle_count: bigint;
  /** When true, bundle link and comment metadata are exposed to the plugin in update responses */
  expose_metadata: boolean;
  /** When true, bundle preview is enabled for this app */
  allow_preview: boolean;
  /** When true, devices can persist custom_id via unauthenticated /stats telemetry. When false, custom_id is ignored and a customIdBlocked stat is emitted. */
  allow_device_custom_id: boolean;
  /** True while the app is in the guided onboarding flow and may contain temporary onboarding/demo data. */
  need_onboarding: boolean;
  /** True when the customer already has an existing mobile app and the CLI should not scaffold a fresh Capacitor app during onboarding. */
  existing_app: boolean;
  /** Optional App Store URL collected during onboarding to prefill metadata for existing apps. */
  ios_store_url: string | null;
  /** Optional Google Play URL collected during onboarding to prefill metadata for existing apps. */
  android_store_url: string | null;
  /** Maximum native cloud build runtime in seconds before the job is cancelled and billable time is capped. */
  build_timeout_seconds: bigint;
  /** Timestamp when the native cloud build timeout setting last changed. */
  build_timeout_updated_at: string;
  /** When true, /updates, /stats, and /channel_self block known Google/Apple infrastructure IPs. Existing apps default to false; newly created apps default to true. */
  block_provider_infra_requests: boolean;
  rollout_channel_count: bigint;
  rollout_paused_version_names: (string | null)[];
  /** True when the app was created from the guided CLI onboarding flow. */
  created_from_onboarding: boolean;
  /** Timestamp when the guided onboarding flow was completed for this app. */
  onboarding_completed_at: string | null;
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
  /** Per-app flags for optional device telemetry persisted to stats/devices. Update routing may still use request fields when a flag is false. Missing keys default to true. */
  device_data_collection: Json;
  /** Default sends incompatible bundle alerts for default download channels. All includes every channel unless overridden. */
  bundle_incompatible_alert: "default" | "all";
  /** Requested regional plugin metadata reads. Activated by strongly consistent serving-policy publication. Does not restrict global replication or bundle storage. */
  serving_regions: (string | null)[];
  /** route accepts all ingress regions; block rejects trusted ingress outside serving_regions. Requested settings remain pending until published. */
  serving_region_mode: "route" | "block";
}, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listAppsPaginated.StandardQuery;
};
export declare namespace listAppsPaginated {
  type Params = { limit: number | bigint | string; offset: number | bigint | string };
  type Row = {
    created_at: string | null;
    app_id: string;
    icon_url: string;
    user_id: string | null;
    name: string | null;
    last_version: string | null;
    updated_at: string | null;
    /** UUID scope id for RBAC (app-level roles reference this id). */
    id: string | null;
    retention: bigint;
    owner_org: string;
    default_upload_channel: string;
    transfer_history: Json[] | null;
    channel_device_count: bigint;
    manifest_bundle_count: bigint;
    /** When true, bundle link and comment metadata are exposed to the plugin in update responses */
    expose_metadata: boolean;
    /** When true, bundle preview is enabled for this app */
    allow_preview: boolean;
    /** When true, devices can persist custom_id via unauthenticated /stats telemetry. When false, custom_id is ignored and a customIdBlocked stat is emitted. */
    allow_device_custom_id: boolean;
    /** True while the app is in the guided onboarding flow and may contain temporary onboarding/demo data. */
    need_onboarding: boolean;
    /** True when the customer already has an existing mobile app and the CLI should not scaffold a fresh Capacitor app during onboarding. */
    existing_app: boolean;
    /** Optional App Store URL collected during onboarding to prefill metadata for existing apps. */
    ios_store_url: string | null;
    /** Optional Google Play URL collected during onboarding to prefill metadata for existing apps. */
    android_store_url: string | null;
    /** Maximum native cloud build runtime in seconds before the job is cancelled and billable time is capped. */
    build_timeout_seconds: bigint;
    /** Timestamp when the native cloud build timeout setting last changed. */
    build_timeout_updated_at: string;
    /** When true, /updates, /stats, and /channel_self block known Google/Apple infrastructure IPs. Existing apps default to false; newly created apps default to true. */
    block_provider_infra_requests: boolean;
    rollout_channel_count: bigint;
    rollout_paused_version_names: (string | null)[];
    /** True when the app was created from the guided CLI onboarding flow. */
    created_from_onboarding: boolean;
    /** Timestamp when the guided onboarding flow was completed for this app. */
    onboarding_completed_at: string | null;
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
    /** Per-app flags for optional device telemetry persisted to stats/devices. Update routing may still use request fields when a flag is false. Missing keys default to true. */
    device_data_collection: Json;
    /** Default sends incompatible bundle alerts for default download channels. All includes every channel unless overridden. */
    bundle_incompatible_alert: "default" | "all";
    /** Requested regional plugin metadata reads. Activated by strongly consistent serving-policy publication. Does not restrict global replication or bundle storage. */
    serving_regions: (string | null)[];
    /** route accepts all ingress regions; block rejects trusted ingress outside serving_regions. Requested settings remain pending until published. */
    serving_region_mode: "route" | "block";
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "created_at"; decode(value: string): string }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "icon_url"; decode(value: string): string }, { readonly name: "user_id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "last_version"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "id"; decode(value: string): string }, { readonly name: "retention"; decode(value: string): bigint }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "default_upload_channel"; decode(value: string): string }, { readonly name: "transfer_history"; decode(value: string): Json[] }, { readonly name: "channel_device_count"; decode(value: string): bigint }, { readonly name: "manifest_bundle_count"; decode(value: string): bigint }, { readonly name: "expose_metadata"; decode(value: string): boolean }, { readonly name: "allow_preview"; decode(value: string): boolean }, { readonly name: "allow_device_custom_id"; decode(value: string): boolean }, { readonly name: "need_onboarding"; decode(value: string): boolean }, { readonly name: "existing_app"; decode(value: string): boolean }, { readonly name: "ios_store_url"; decode(value: string): string }, { readonly name: "android_store_url"; decode(value: string): string }, { readonly name: "build_timeout_seconds"; decode(value: string): bigint }, { readonly name: "build_timeout_updated_at"; decode(value: string): string }, { readonly name: "block_provider_infra_requests"; decode(value: string): boolean }, { readonly name: "rollout_channel_count"; decode(value: string): bigint }, { readonly name: "rollout_paused_version_names"; decode(value: string): (string | null)[] }, { readonly name: "created_from_onboarding"; decode(value: string): boolean }, { readonly name: "onboarding_completed_at"; decode(value: string): string }, { readonly name: "onboarding"; decode(value: string): Json }, { readonly name: "device_data_collection"; decode(value: string): Json }, { readonly name: "bundle_incompatible_alert"; decode(value: string): "default" | "all" }, { readonly name: "serving_regions"; decode(value: string): (string | null)[] }, { readonly name: "serving_region_mode"; decode(value: string): "route" | "block" }] } }
}

/**
 * ```sql
 * SELECT id, name
 * FROM public.app_versions
 * WHERE app_id = :appId AND name = :name
 * LIMIT 2
 * ```
 */
export const listBundleByAppAndName = reylo.definePostgresQuery({
  sql: "SELECT id, name\nFROM public.app_versions\nWHERE app_id = :appId AND name = :name\nLIMIT 2\n",
  params: ["appId","name"],
  cardinality: "maybeOne",
  text: "SELECT id, name\nFROM public.app_versions\nWHERE app_id = $1 AND name = $2\nLIMIT 2",
  order: ["appId","name"],
  marks: [[56,58],[70,72]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"name":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int8"],["name","text"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "name": v[1] }),
  source: "supabase/functions/_backend/public/app_queries/device/list_bundle_by_app_and_name.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; name: string }, { id: bigint; name: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listBundleByAppAndName.StandardQuery;
};
export declare namespace listBundleByAppAndName {
  type Params = { appId: string; name: string };
  type Row = { id: bigint; name: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "name"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id, name
 * FROM public.app_versions
 * WHERE app_id = :appId AND id = ANY(:versionIds::bigint[])
 * ```
 */
export const listBundlesByAppAndIds = reylo.definePostgresQuery({
  sql: "SELECT id, name\nFROM public.app_versions\nWHERE app_id = :appId AND id = ANY(:versionIds::bigint[])\n",
  params: ["appId","versionIds"],
  cardinality: "many",
  text: "SELECT id, name\nFROM public.app_versions\nWHERE app_id = $1 AND id = ANY($2::bigint[])",
  order: ["appId","versionIds"],
  marks: [[56,58],[72,74]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"versionIds":{"type":{"kind":"array","element":{"type":{"kind":"integer","bits":64,"label":"int8"},"nullable":true},"label":"_int8"},"kind":"int8[]","nullable":false}},
  columns: [["id","int8"],["name","text"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "name": v[1] }),
  key: ["id"],
  source: "supabase/functions/_backend/public/app_queries/device/list_bundles_by_app_and_ids.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; versionIds: (number | bigint | string)[] }, { id: bigint; name: string }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listBundlesByAppAndIds.StandardQuery;
};
export declare namespace listBundlesByAppAndIds {
  type Params = { appId: string; versionIds: (number | bigint | string)[] };
  type Row = { id: bigint; name: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "name"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id, name
 * FROM public.app_versions
 * WHERE app_id = :appId AND name = ANY(:versionNames::text[])
 * ```
 */
export const listBundlesByAppAndNames = reylo.definePostgresQuery({
  sql: "SELECT id, name\nFROM public.app_versions\nWHERE app_id = :appId AND name = ANY(:versionNames::text[])\n",
  params: ["appId","versionNames"],
  cardinality: "many",
  text: "SELECT id, name\nFROM public.app_versions\nWHERE app_id = $1 AND name = ANY($2::text[])",
  order: ["appId","versionNames"],
  marks: [[56,58],[74,76]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"versionNames":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["id","int8"],["name","text"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "name": v[1] }),
  key: ["id"],
  source: "supabase/functions/_backend/public/app_queries/device/list_bundles_by_app_and_names.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; versionNames: string[] }, { id: bigint; name: string }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listBundlesByAppAndNames.StandardQuery;
};
export declare namespace listBundlesByAppAndNames {
  type Params = { appId: string; versionNames: string[] };
  type Row = { id: bigint; name: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "name"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id, disable_auto_update, version
 * FROM public.channels
 * WHERE app_id = :appId AND name = :channel
 * LIMIT 2
 * ```
 */
export const listChannelCurrentVersionRef = reylo.definePostgresQuery({
  sql: "SELECT id, disable_auto_update, version\nFROM public.channels\nWHERE app_id = :appId AND name = :channel\nLIMIT 2\n",
  params: ["appId","channel"],
  cardinality: "maybeOne",
  text: "SELECT id, disable_auto_update, version\nFROM public.channels\nWHERE app_id = $1 AND name = $2\nLIMIT 2",
  order: ["appId","channel"],
  marks: [[76,78],[90,92]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"channel":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int8"],["disable_auto_update","text"],["version","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "disable_auto_update": v[1], "version": v[2] }),
  source: "supabase/functions/_backend/public/app_queries/channel/list_channel_current_version_ref.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; channel: string }, { id: bigint; disable_auto_update: "major" | "minor" | "patch" | "version_number" | "none"; version: bigint | null }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listChannelCurrentVersionRef.StandardQuery;
};
export declare namespace listChannelCurrentVersionRef {
  type Params = { appId: string; channel: string };
  type Row = { id: bigint; disable_auto_update: "major" | "minor" | "patch" | "version_number" | "none"; version: bigint | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "disable_auto_update"; decode(value: string): "major" | "minor" | "patch" | "version_number" | "none" }, { readonly name: "version"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * SELECT id, public, owner_org
 * FROM public.channels
 * WHERE app_id = :appId AND name = :name
 * LIMIT 2
 * ```
 */
export const listChannelForDeviceOverride = reylo.definePostgresQuery({
  sql: "SELECT id, public, owner_org\nFROM public.channels\nWHERE app_id = :appId AND name = :name\nLIMIT 2\n",
  params: ["appId","name"],
  cardinality: "maybeOne",
  text: "SELECT id, public, owner_org\nFROM public.channels\nWHERE app_id = $1 AND name = $2\nLIMIT 2",
  order: ["appId","name"],
  marks: [[65,67],[79,81]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"name":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int8"],["public","bool"],["owner_org","text"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "public": v[1], "owner_org": v[2] }),
  source: "supabase/functions/_backend/public/app_queries/device/list_channel_for_device_override.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; name: string }, { id: bigint; public: boolean; owner_org: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listChannelForDeviceOverride.StandardQuery;
};
export declare namespace listChannelForDeviceOverride {
  type Params = { appId: string; name: string };
  type Row = { id: bigint; public: boolean; owner_org: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "public"; decode(value: string): boolean }, { readonly name: "owner_org"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT version, rollout_version
 * FROM public.channels
 * WHERE app_id = :appId
 * ```
 */
export const listChannelLinkedVersions = reylo.definePostgresQuery({
  sql: "SELECT version, rollout_version\nFROM public.channels\nWHERE app_id = :appId\n",
  params: ["appId"],
  cardinality: "many",
  text: "SELECT version, rollout_version\nFROM public.channels\nWHERE app_id = $1",
  order: ["appId"],
  marks: [[68,70]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["version","int8"],["rollout_version","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "version": v[0], "rollout_version": v[1] }),
  source: "supabase/functions/_backend/public/app_queries/bundle/list_channel_linked_versions.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, { version: bigint | null; rollout_version: bigint | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listChannelLinkedVersions.StandardQuery;
};
export declare namespace listChannelLinkedVersions {
  type Params = { appId: string };
  type Row = { version: bigint | null; rollout_version: bigint | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "version"; decode(value: string): bigint }, { readonly name: "rollout_version"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT :versionId::bigint AS version_id
 * )
 * SELECT c.name
 * FROM public.channels c
 * CROSS JOIN input
 * WHERE c.app_id = :appId AND (c.version = input.version_id OR c.rollout_version = input.version_id)
 * ORDER BY c.name
 * ```
 */
export const listChannelsLinkedToBundle = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :versionId::bigint AS version_id\n)\nSELECT c.name\nFROM public.channels c\nCROSS JOIN input\nWHERE c.app_id = :appId AND (c.version = input.version_id OR c.rollout_version = input.version_id)\nORDER BY c.name\n",
  params: ["versionId","appId"],
  cardinality: "many",
  text: "WITH input AS (\n  SELECT $1::bigint AS version_id\n)\nSELECT c.name\nFROM public.channels c\nCROSS JOIN input\nWHERE c.app_id = $2 AND (c.version = input.version_id OR c.rollout_version = input.version_id)\nORDER BY c.name",
  order: ["versionId","appId"],
  marks: [[25,27],[123,125]],
  inputs: {"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["name","text"]],
  row: (v) => ({ "name": v[0] }),
  key: ["name"],
  ordered: true,
  source: "supabase/functions/_backend/public/app_queries/bundle/list_channels_linked_to_bundle.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ versionId: number | bigint | string; appId: string }, { name: string }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listChannelsLinkedToBundle.StandardQuery;
};
export declare namespace listChannelsLinkedToBundle {
  type Params = { versionId: number | bigint | string; appId: string };
  type Row = { name: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "name"; decode(value: string): string }]; readonly ordered: true } }
}

/**
 * ```sql
 * SELECT
 *   c.id,
 *   c.created_at,
 *   c.name,
 *   c.app_id,
 *   c.owner_org,
 *   c.created_by,
 *   c.updated_at,
 *   c.public,
 *   c.ios,
 *   c.android,
 *   c.disable_auto_update_under_native,
 *   c.disable_auto_update,
 *   c.update_package,
 *   c.allow_device_self_set,
 *   c.allow_emulator,
 *   c.allow_device,
 *   c.allow_dev,
 *   c.allow_prod,
 *   c.rollout_version,
 *   c.rollout_percentage_bps,
 *   c.rollout_enabled,
 *   c.rollout_id,
 *   c.rollout_paused_at,
 *   c.rollout_pause_reason,
 *   c.rollout_cache_ttl_seconds,
 *   c.paused_at,
 *   c.auto_pause_enabled,
 *   c.auto_pause_window_minutes,
 *   c.auto_pause_failure_rate_bps,
 *   c.auto_pause_confidence,
 *   c.auto_pause_min_attempts,
 *   c.auto_pause_min_failures,
 *   c.auto_pause_action,
 *   c.auto_pause_cooldown_minutes,
 *   c.auto_pause_last_triggered_at,
 *   c.auto_pause_last_checked_at,
 *   (SELECT pg_catalog.json_build_object('name', v.name, 'id', v.id) FROM public.app_versions v WHERE v.id = c.rollout_version) AS rollout_version_info,
 *   (SELECT pg_catalog.json_build_object('name', v.name, 'id', v.id) FROM public.app_versions v WHERE v.id = c.version) AS version
 * FROM public.channels c
 * WHERE c.app_id = :appId
 * ORDER BY c.created_at ASC
 * LIMIT :limit::bigint OFFSET :offset::bigint
 * ```
 */
export const listChannelsWithVersions = reylo.definePostgresQuery({
  sql: "SELECT\n  c.id,\n  c.created_at,\n  c.name,\n  c.app_id,\n  c.owner_org,\n  c.created_by,\n  c.updated_at,\n  c.public,\n  c.ios,\n  c.android,\n  c.disable_auto_update_under_native,\n  c.disable_auto_update,\n  c.update_package,\n  c.allow_device_self_set,\n  c.allow_emulator,\n  c.allow_device,\n  c.allow_dev,\n  c.allow_prod,\n  c.rollout_version,\n  c.rollout_percentage_bps,\n  c.rollout_enabled,\n  c.rollout_id,\n  c.rollout_paused_at,\n  c.rollout_pause_reason,\n  c.rollout_cache_ttl_seconds,\n  c.paused_at,\n  c.auto_pause_enabled,\n  c.auto_pause_window_minutes,\n  c.auto_pause_failure_rate_bps,\n  c.auto_pause_confidence,\n  c.auto_pause_min_attempts,\n  c.auto_pause_min_failures,\n  c.auto_pause_action,\n  c.auto_pause_cooldown_minutes,\n  c.auto_pause_last_triggered_at,\n  c.auto_pause_last_checked_at,\n  (SELECT pg_catalog.json_build_object('name', v.name, 'id', v.id) FROM public.app_versions v WHERE v.id = c.rollout_version) AS rollout_version_info,\n  (SELECT pg_catalog.json_build_object('name', v.name, 'id', v.id) FROM public.app_versions v WHERE v.id = c.version) AS version\nFROM public.channels c\nWHERE c.app_id = :appId\nORDER BY c.created_at ASC\nLIMIT :limit::bigint OFFSET :offset::bigint\n",
  params: ["appId","limit","offset"],
  cardinality: "many",
  text: "SELECT\n  c.id,\n  c.created_at,\n  c.name,\n  c.app_id,\n  c.owner_org,\n  c.created_by,\n  c.updated_at,\n  c.public,\n  c.ios,\n  c.android,\n  c.disable_auto_update_under_native,\n  c.disable_auto_update,\n  c.update_package,\n  c.allow_device_self_set,\n  c.allow_emulator,\n  c.allow_device,\n  c.allow_dev,\n  c.allow_prod,\n  c.rollout_version,\n  c.rollout_percentage_bps,\n  c.rollout_enabled,\n  c.rollout_id,\n  c.rollout_paused_at,\n  c.rollout_pause_reason,\n  c.rollout_cache_ttl_seconds,\n  c.paused_at,\n  c.auto_pause_enabled,\n  c.auto_pause_window_minutes,\n  c.auto_pause_failure_rate_bps,\n  c.auto_pause_confidence,\n  c.auto_pause_min_attempts,\n  c.auto_pause_min_failures,\n  c.auto_pause_action,\n  c.auto_pause_cooldown_minutes,\n  c.auto_pause_last_triggered_at,\n  c.auto_pause_last_checked_at,\n  (SELECT pg_catalog.json_build_object('name', v.name, 'id', v.id) FROM public.app_versions v WHERE v.id = c.rollout_version) AS rollout_version_info,\n  (SELECT pg_catalog.json_build_object('name', v.name, 'id', v.id) FROM public.app_versions v WHERE v.id = c.version) AS version\nFROM public.channels c\nWHERE c.app_id = $1\nORDER BY c.created_at ASC\nLIMIT $2::bigint OFFSET $3::bigint",
  order: ["appId","limit","offset"],
  marks: [[1109,1111],[1144,1146],[1162,1164]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"limit":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"offset":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","int8"],["created_at","timestamptz"],["name","text"],["app_id","text"],["owner_org","text"],["created_by","text"],["updated_at","timestamptz"],["public","bool"],["ios","bool"],["android","bool"],["disable_auto_update_under_native","bool"],["disable_auto_update","text"],["update_package","text"],["allow_device_self_set","bool"],["allow_emulator","bool"],["allow_device","bool"],["allow_dev","bool"],["allow_prod","bool"],["rollout_version","int8"],["rollout_percentage_bps","int"],["rollout_enabled","bool"],["rollout_id","text"],["rollout_paused_at","timestamptz"],["rollout_pause_reason","text"],["rollout_cache_ttl_seconds","int"],["paused_at","timestamptz"],["auto_pause_enabled","bool"],["auto_pause_window_minutes","int"],["auto_pause_failure_rate_bps","int"],["auto_pause_confidence","decimal"],["auto_pause_min_attempts","int"],["auto_pause_min_failures","int"],["auto_pause_action","text"],["auto_pause_cooldown_minutes","int"],["auto_pause_last_triggered_at","timestamptz"],["auto_pause_last_checked_at","timestamptz"],["rollout_version_info","json"],["version","json"]],
  readers: { bool: reylo.readBool, int: reylo.readNumber, int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "created_at": v[1], "name": v[2], "app_id": v[3], "owner_org": v[4], "created_by": v[5], "updated_at": v[6], "public": v[7], "ios": v[8], "android": v[9], "disable_auto_update_under_native": v[10], "disable_auto_update": v[11], "update_package": v[12], "allow_device_self_set": v[13], "allow_emulator": v[14], "allow_device": v[15], "allow_dev": v[16], "allow_prod": v[17], "rollout_version": v[18], "rollout_percentage_bps": v[19], "rollout_enabled": v[20], "rollout_id": v[21], "rollout_paused_at": v[22], "rollout_pause_reason": v[23], "rollout_cache_ttl_seconds": v[24], "paused_at": v[25], "auto_pause_enabled": v[26], "auto_pause_window_minutes": v[27], "auto_pause_failure_rate_bps": v[28], "auto_pause_confidence": v[29], "auto_pause_min_attempts": v[30], "auto_pause_min_failures": v[31], "auto_pause_action": v[32], "auto_pause_cooldown_minutes": v[33], "auto_pause_last_triggered_at": v[34], "auto_pause_last_checked_at": v[35], "rollout_version_info": v[36], "version": v[37] }),
  nonFinite: [null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,{"keys":[["id","integer"]]},{"keys":[["id","integer"]]}],
  jsonNumbers: reylo.jsonNumbers,
  key: ["id"],
  source: "supabase/functions/_backend/public/app_queries/channel/list_channels_with_versions.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; limit: number | bigint | string; offset: number | bigint | string }, {
  id: bigint;
  created_at: string;
  name: string;
  app_id: string;
  owner_org: string;
  created_by: string;
  updated_at: string;
  public: boolean;
  ios: boolean;
  android: boolean;
  disable_auto_update_under_native: boolean;
  disable_auto_update: "major" | "minor" | "patch" | "version_number" | "none";
  /** How /updates serves the channel bundle: all (zip+delta), zip, delta, or zip/delta only when the device is still on the store builtin version. */
  update_package: "all" | "zip" | "delta" | "zip_from_builtin" | "delta_from_builtin";
  allow_device_self_set: boolean;
  allow_emulator: boolean;
  allow_device: boolean;
  allow_dev: boolean;
  allow_prod: boolean;
  rollout_version: bigint | null;
  rollout_percentage_bps: number;
  rollout_enabled: boolean;
  rollout_id: string;
  rollout_paused_at: string | null;
  rollout_pause_reason: string | null;
  rollout_cache_ttl_seconds: number;
  /** When set, the channel is paused: /updates answers channel_paused and devices keep their current bundle. */
  paused_at: string | null;
  auto_pause_enabled: boolean;
  auto_pause_window_minutes: number;
  auto_pause_failure_rate_bps: number | null;
  auto_pause_confidence: string;
  auto_pause_min_attempts: number | null;
  auto_pause_min_failures: number | null;
  auto_pause_action: "pause" | "rollback" | "notify";
  auto_pause_cooldown_minutes: number;
  auto_pause_last_triggered_at: string | null;
  auto_pause_last_checked_at: string | null;
  rollout_version_info: { name: string; id: number } | null;
  version: { name: string; id: number } | null;
}, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listChannelsWithVersions.StandardQuery;
};
export declare namespace listChannelsWithVersions {
  type Params = { appId: string; limit: number | bigint | string; offset: number | bigint | string };
  type Row = {
    id: bigint;
    created_at: string;
    name: string;
    app_id: string;
    owner_org: string;
    created_by: string;
    updated_at: string;
    public: boolean;
    ios: boolean;
    android: boolean;
    disable_auto_update_under_native: boolean;
    disable_auto_update: "major" | "minor" | "patch" | "version_number" | "none";
    /** How /updates serves the channel bundle: all (zip+delta), zip, delta, or zip/delta only when the device is still on the store builtin version. */
    update_package: "all" | "zip" | "delta" | "zip_from_builtin" | "delta_from_builtin";
    allow_device_self_set: boolean;
    allow_emulator: boolean;
    allow_device: boolean;
    allow_dev: boolean;
    allow_prod: boolean;
    rollout_version: bigint | null;
    rollout_percentage_bps: number;
    rollout_enabled: boolean;
    rollout_id: string;
    rollout_paused_at: string | null;
    rollout_pause_reason: string | null;
    rollout_cache_ttl_seconds: number;
    /** When set, the channel is paused: /updates answers channel_paused and devices keep their current bundle. */
    paused_at: string | null;
    auto_pause_enabled: boolean;
    auto_pause_window_minutes: number;
    auto_pause_failure_rate_bps: number | null;
    auto_pause_confidence: string;
    auto_pause_min_attempts: number | null;
    auto_pause_min_failures: number | null;
    auto_pause_action: "pause" | "rollback" | "notify";
    auto_pause_cooldown_minutes: number;
    auto_pause_last_triggered_at: string | null;
    auto_pause_last_checked_at: string | null;
    rollout_version_info: { name: string; id: number } | null;
    version: { name: string; id: number } | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "created_by"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "public"; decode(value: string): boolean }, { readonly name: "ios"; decode(value: string): boolean }, { readonly name: "android"; decode(value: string): boolean }, { readonly name: "disable_auto_update_under_native"; decode(value: string): boolean }, { readonly name: "disable_auto_update"; decode(value: string): "major" | "minor" | "patch" | "version_number" | "none" }, { readonly name: "update_package"; decode(value: string): "all" | "zip" | "delta" | "zip_from_builtin" | "delta_from_builtin" }, { readonly name: "allow_device_self_set"; decode(value: string): boolean }, { readonly name: "allow_emulator"; decode(value: string): boolean }, { readonly name: "allow_device"; decode(value: string): boolean }, { readonly name: "allow_dev"; decode(value: string): boolean }, { readonly name: "allow_prod"; decode(value: string): boolean }, { readonly name: "rollout_version"; decode(value: string): bigint }, { readonly name: "rollout_percentage_bps"; decode(value: string): number }, { readonly name: "rollout_enabled"; decode(value: string): boolean }, { readonly name: "rollout_id"; decode(value: string): string }, { readonly name: "rollout_paused_at"; decode(value: string): string }, { readonly name: "rollout_pause_reason"; decode(value: string): string }, { readonly name: "rollout_cache_ttl_seconds"; decode(value: string): number }, { readonly name: "paused_at"; decode(value: string): string }, { readonly name: "auto_pause_enabled"; decode(value: string): boolean }, { readonly name: "auto_pause_window_minutes"; decode(value: string): number }, { readonly name: "auto_pause_failure_rate_bps"; decode(value: string): number }, { readonly name: "auto_pause_confidence"; decode(value: string): string }, { readonly name: "auto_pause_min_attempts"; decode(value: string): number }, { readonly name: "auto_pause_min_failures"; decode(value: string): number }, { readonly name: "auto_pause_action"; decode(value: string): "pause" | "rollback" | "notify" }, { readonly name: "auto_pause_cooldown_minutes"; decode(value: string): number }, { readonly name: "auto_pause_last_triggered_at"; decode(value: string): string }, { readonly name: "auto_pause_last_checked_at"; decode(value: string): string }, { readonly name: "rollout_version_info"; decode(value: string): { name: string; id: number } }, { readonly name: "version"; decode(value: string): { name: string; id: number } }] } }
}

/**
 * ```sql
 * SELECT
 *   cd.channel_id,
 *   (SELECT ch.name FROM public.channels ch WHERE ch.id = cd.channel_id) AS channel_name
 * FROM public.channel_devices cd
 * WHERE cd.device_id = :deviceId AND cd.app_id = :appId
 * LIMIT 2
 * ```
 */
export const listDeviceChannelOverride = reylo.definePostgresQuery({
  sql: "SELECT\n  cd.channel_id,\n  (SELECT ch.name FROM public.channels ch WHERE ch.id = cd.channel_id) AS channel_name\nFROM public.channel_devices cd\nWHERE cd.device_id = :deviceId AND cd.app_id = :appId\nLIMIT 2\n",
  params: ["deviceId","appId"],
  cardinality: "maybeOne",
  text: "SELECT\n  cd.channel_id,\n  (SELECT ch.name FROM public.channels ch WHERE ch.id = cd.channel_id) AS channel_name\nFROM public.channel_devices cd\nWHERE cd.device_id = $1 AND cd.app_id = $2\nLIMIT 2",
  order: ["deviceId","appId"],
  marks: [[163,165],[182,184]],
  inputs: {"deviceId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["channel_id","int8"],["channel_name","text"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "channel_id": v[0], "channel_name": v[1] }),
  source: "supabase/functions/_backend/public/app_queries/device/list_device_channel_override.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ deviceId: string; appId: string }, { channel_id: bigint; channel_name: string | null }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listDeviceChannelOverride.StandardQuery;
};
export declare namespace listDeviceChannelOverride {
  type Params = { deviceId: string; appId: string };
  type Row = { channel_id: bigint; channel_name: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "channel_id"; decode(value: string): bigint }, { readonly name: "channel_name"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT
 *   cd.device_id,
 *   cd.channel_id,
 *   (SELECT ch.name FROM public.channels ch WHERE ch.id = cd.channel_id) AS channel_name
 * FROM public.channel_devices cd
 * WHERE cd.device_id = ANY(:deviceIds::text[]) AND cd.app_id = :appId
 * ```
 */
export const listDevicesChannelOverrides = reylo.definePostgresQuery({
  sql: "SELECT\n  cd.device_id,\n  cd.channel_id,\n  (SELECT ch.name FROM public.channels ch WHERE ch.id = cd.channel_id) AS channel_name\nFROM public.channel_devices cd\nWHERE cd.device_id = ANY(:deviceIds::text[]) AND cd.app_id = :appId\n",
  params: ["deviceIds","appId"],
  cardinality: "many",
  text: "SELECT\n  cd.device_id,\n  cd.channel_id,\n  (SELECT ch.name FROM public.channels ch WHERE ch.id = cd.channel_id) AS channel_name\nFROM public.channel_devices cd\nWHERE cd.device_id = ANY($1::text[]) AND cd.app_id = $2",
  order: ["deviceIds","appId"],
  marks: [[183,185],[211,213]],
  inputs: {"deviceIds":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["device_id","text"],["channel_id","int8"],["channel_name","text"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "device_id": v[0], "channel_id": v[1], "channel_name": v[2] }),
  key: ["device_id"],
  source: "supabase/functions/_backend/public/app_queries/device/list_devices_channel_overrides.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ deviceIds: string[]; appId: string }, { device_id: string; channel_id: bigint; channel_name: string | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listDevicesChannelOverrides.StandardQuery;
};
export declare namespace listDevicesChannelOverrides {
  type Params = { deviceIds: string[]; appId: string };
  type Row = { device_id: string; channel_id: bigint; channel_name: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "device_id"; decode(value: string): string }, { readonly name: "channel_id"; decode(value: string): bigint }, { readonly name: "channel_name"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id, version, rollout_version, public, paused_at
 * FROM public.channels
 * WHERE app_id = :appId AND name = :name
 * LIMIT 2
 * ```
 */
export const listExistingChannelForUpsert = reylo.definePostgresQuery({
  sql: "SELECT id, version, rollout_version, public, paused_at\nFROM public.channels\nWHERE app_id = :appId AND name = :name\nLIMIT 2\n",
  params: ["appId","name"],
  cardinality: "maybeOne",
  text: "SELECT id, version, rollout_version, public, paused_at\nFROM public.channels\nWHERE app_id = $1 AND name = $2\nLIMIT 2",
  order: ["appId","name"],
  marks: [[91,93],[105,107]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"name":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int8"],["version","int8"],["rollout_version","int8"],["public","bool"],["paused_at","timestamptz"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "version": v[1], "rollout_version": v[2], "public": v[3], "paused_at": v[4] }),
  source: "supabase/functions/_backend/public/app_queries/channel/list_existing_channel_for_upsert.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; name: string }, {
  id: bigint;
  version: bigint | null;
  rollout_version: bigint | null;
  public: boolean;
  /** When set, the channel is paused: /updates answers channel_paused and devices keep their current bundle. */
  paused_at: string | null;
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listExistingChannelForUpsert.StandardQuery;
};
export declare namespace listExistingChannelForUpsert {
  type Params = { appId: string; name: string };
  type Row = {
    id: bigint;
    version: bigint | null;
    rollout_version: bigint | null;
    public: boolean;
    /** When set, the channel is paused: /updates answers channel_paused and devices keep their current bundle. */
    paused_at: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "version"; decode(value: string): bigint }, { readonly name: "rollout_version"; decode(value: string): bigint }, { readonly name: "public"; decode(value: string): boolean }, { readonly name: "paused_at"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT *
 * FROM public.apps
 * WHERE owner_org = :ownerOrg::uuid AND need_onboarding = true
 * ORDER BY created_at DESC
 * LIMIT 2
 * ```
 */
export const listLatestPendingOnboardingAppsForOrg = reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.apps\nWHERE owner_org = :ownerOrg::uuid AND need_onboarding = true\nORDER BY created_at DESC\nLIMIT 2\n",
  params: ["ownerOrg"],
  cardinality: "many",
  text: "SELECT *\nFROM public.apps\nWHERE owner_org = $1::uuid AND need_onboarding = true\nORDER BY created_at DESC\nLIMIT 2",
  order: ["ownerOrg"],
  marks: [[44,46]],
  inputs: {"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["created_at","timestamptz"],["app_id","text"],["icon_url","text"],["user_id","text"],["name","text"],["last_version","text"],["updated_at","timestamptz"],["id","text"],["retention","int8"],["owner_org","text"],["default_upload_channel","text"],["transfer_history","json[]"],["channel_device_count","int8"],["manifest_bundle_count","int8"],["expose_metadata","bool"],["allow_preview","bool"],["allow_device_custom_id","bool"],["need_onboarding","bool"],["existing_app","bool"],["ios_store_url","text"],["android_store_url","text"],["build_timeout_seconds","int8"],["build_timeout_updated_at","timestamptz"],["block_provider_infra_requests","bool"],["rollout_channel_count","int8"],["rollout_paused_version_names","text[]"],["created_from_onboarding","bool"],["onboarding_completed_at","timestamptz"],["onboarding","json"],["device_data_collection","json"],["bundle_incompatible_alert","text"],["serving_regions","text[]"],["serving_region_mode","text"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "created_at": v[0], "app_id": v[1], "icon_url": v[2], "user_id": v[3], "name": v[4], "last_version": v[5], "updated_at": v[6], "id": v[7], "retention": v[8], "owner_org": v[9], "default_upload_channel": v[10], "transfer_history": v[11], "channel_device_count": v[12], "manifest_bundle_count": v[13], "expose_metadata": v[14], "allow_preview": v[15], "allow_device_custom_id": v[16], "need_onboarding": v[17], "existing_app": v[18], "ios_store_url": v[19], "android_store_url": v[20], "build_timeout_seconds": v[21], "build_timeout_updated_at": v[22], "block_provider_infra_requests": v[23], "rollout_channel_count": v[24], "rollout_paused_version_names": v[25], "created_from_onboarding": v[26], "onboarding_completed_at": v[27], "onboarding": v[28], "device_data_collection": v[29], "bundle_incompatible_alert": v[30], "serving_regions": v[31], "serving_region_mode": v[32] }),
  dimensions: reylo.arrayDimensions,
  key: ["app_id"],
  source: "supabase/functions/_backend/public/app_queries/app/list_latest_pending_onboarding_apps_for_org.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ ownerOrg: string }, {
  created_at: string | null;
  app_id: string;
  icon_url: string;
  user_id: string | null;
  name: string | null;
  last_version: string | null;
  updated_at: string | null;
  /** UUID scope id for RBAC (app-level roles reference this id). */
  id: string | null;
  retention: bigint;
  owner_org: string;
  default_upload_channel: string;
  transfer_history: Json[] | null;
  channel_device_count: bigint;
  manifest_bundle_count: bigint;
  /** When true, bundle link and comment metadata are exposed to the plugin in update responses */
  expose_metadata: boolean;
  /** When true, bundle preview is enabled for this app */
  allow_preview: boolean;
  /** When true, devices can persist custom_id via unauthenticated /stats telemetry. When false, custom_id is ignored and a customIdBlocked stat is emitted. */
  allow_device_custom_id: boolean;
  /** True while the app is in the guided onboarding flow and may contain temporary onboarding/demo data. */
  need_onboarding: boolean;
  /** True when the customer already has an existing mobile app and the CLI should not scaffold a fresh Capacitor app during onboarding. */
  existing_app: boolean;
  /** Optional App Store URL collected during onboarding to prefill metadata for existing apps. */
  ios_store_url: string | null;
  /** Optional Google Play URL collected during onboarding to prefill metadata for existing apps. */
  android_store_url: string | null;
  /** Maximum native cloud build runtime in seconds before the job is cancelled and billable time is capped. */
  build_timeout_seconds: bigint;
  /** Timestamp when the native cloud build timeout setting last changed. */
  build_timeout_updated_at: string;
  /** When true, /updates, /stats, and /channel_self block known Google/Apple infrastructure IPs. Existing apps default to false; newly created apps default to true. */
  block_provider_infra_requests: boolean;
  rollout_channel_count: bigint;
  rollout_paused_version_names: (string | null)[];
  /** True when the app was created from the guided CLI onboarding flow. */
  created_from_onboarding: boolean;
  /** Timestamp when the guided onboarding flow was completed for this app. */
  onboarding_completed_at: string | null;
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
  /** Per-app flags for optional device telemetry persisted to stats/devices. Update routing may still use request fields when a flag is false. Missing keys default to true. */
  device_data_collection: Json;
  /** Default sends incompatible bundle alerts for default download channels. All includes every channel unless overridden. */
  bundle_incompatible_alert: "default" | "all";
  /** Requested regional plugin metadata reads. Activated by strongly consistent serving-policy publication. Does not restrict global replication or bundle storage. */
  serving_regions: (string | null)[];
  /** route accepts all ingress regions; block rejects trusted ingress outside serving_regions. Requested settings remain pending until published. */
  serving_region_mode: "route" | "block";
}, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listLatestPendingOnboardingAppsForOrg.StandardQuery;
};
export declare namespace listLatestPendingOnboardingAppsForOrg {
  type Params = { ownerOrg: string };
  type Row = {
    created_at: string | null;
    app_id: string;
    icon_url: string;
    user_id: string | null;
    name: string | null;
    last_version: string | null;
    updated_at: string | null;
    /** UUID scope id for RBAC (app-level roles reference this id). */
    id: string | null;
    retention: bigint;
    owner_org: string;
    default_upload_channel: string;
    transfer_history: Json[] | null;
    channel_device_count: bigint;
    manifest_bundle_count: bigint;
    /** When true, bundle link and comment metadata are exposed to the plugin in update responses */
    expose_metadata: boolean;
    /** When true, bundle preview is enabled for this app */
    allow_preview: boolean;
    /** When true, devices can persist custom_id via unauthenticated /stats telemetry. When false, custom_id is ignored and a customIdBlocked stat is emitted. */
    allow_device_custom_id: boolean;
    /** True while the app is in the guided onboarding flow and may contain temporary onboarding/demo data. */
    need_onboarding: boolean;
    /** True when the customer already has an existing mobile app and the CLI should not scaffold a fresh Capacitor app during onboarding. */
    existing_app: boolean;
    /** Optional App Store URL collected during onboarding to prefill metadata for existing apps. */
    ios_store_url: string | null;
    /** Optional Google Play URL collected during onboarding to prefill metadata for existing apps. */
    android_store_url: string | null;
    /** Maximum native cloud build runtime in seconds before the job is cancelled and billable time is capped. */
    build_timeout_seconds: bigint;
    /** Timestamp when the native cloud build timeout setting last changed. */
    build_timeout_updated_at: string;
    /** When true, /updates, /stats, and /channel_self block known Google/Apple infrastructure IPs. Existing apps default to false; newly created apps default to true. */
    block_provider_infra_requests: boolean;
    rollout_channel_count: bigint;
    rollout_paused_version_names: (string | null)[];
    /** True when the app was created from the guided CLI onboarding flow. */
    created_from_onboarding: boolean;
    /** Timestamp when the guided onboarding flow was completed for this app. */
    onboarding_completed_at: string | null;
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
    /** Per-app flags for optional device telemetry persisted to stats/devices. Update routing may still use request fields when a flag is false. Missing keys default to true. */
    device_data_collection: Json;
    /** Default sends incompatible bundle alerts for default download channels. All includes every channel unless overridden. */
    bundle_incompatible_alert: "default" | "all";
    /** Requested regional plugin metadata reads. Activated by strongly consistent serving-policy publication. Does not restrict global replication or bundle storage. */
    serving_regions: (string | null)[];
    /** route accepts all ingress regions; block rejects trusted ingress outside serving_regions. Requested settings remain pending until published. */
    serving_region_mode: "route" | "block";
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "created_at"; decode(value: string): string }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "icon_url"; decode(value: string): string }, { readonly name: "user_id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "last_version"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "id"; decode(value: string): string }, { readonly name: "retention"; decode(value: string): bigint }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "default_upload_channel"; decode(value: string): string }, { readonly name: "transfer_history"; decode(value: string): Json[] }, { readonly name: "channel_device_count"; decode(value: string): bigint }, { readonly name: "manifest_bundle_count"; decode(value: string): bigint }, { readonly name: "expose_metadata"; decode(value: string): boolean }, { readonly name: "allow_preview"; decode(value: string): boolean }, { readonly name: "allow_device_custom_id"; decode(value: string): boolean }, { readonly name: "need_onboarding"; decode(value: string): boolean }, { readonly name: "existing_app"; decode(value: string): boolean }, { readonly name: "ios_store_url"; decode(value: string): string }, { readonly name: "android_store_url"; decode(value: string): string }, { readonly name: "build_timeout_seconds"; decode(value: string): bigint }, { readonly name: "build_timeout_updated_at"; decode(value: string): string }, { readonly name: "block_provider_infra_requests"; decode(value: string): boolean }, { readonly name: "rollout_channel_count"; decode(value: string): bigint }, { readonly name: "rollout_paused_version_names"; decode(value: string): (string | null)[] }, { readonly name: "created_from_onboarding"; decode(value: string): boolean }, { readonly name: "onboarding_completed_at"; decode(value: string): string }, { readonly name: "onboarding"; decode(value: string): Json }, { readonly name: "device_data_collection"; decode(value: string): Json }, { readonly name: "bundle_incompatible_alert"; decode(value: string): "default" | "all" }, { readonly name: "serving_regions"; decode(value: string): (string | null)[] }, { readonly name: "serving_region_mode"; decode(value: string): "route" | "block" }] } }
}

/**
 * ```sql
 * SELECT require_apikey_expiration, max_apikey_expiration_days
 * FROM public.orgs
 * WHERE id = ANY(:orgIds::uuid[])
 * ```
 */
export const listOrgApikeyExpirationPolicies = reylo.definePostgresQuery({
  sql: "SELECT require_apikey_expiration, max_apikey_expiration_days\nFROM public.orgs\nWHERE id = ANY(:orgIds::uuid[])\n",
  params: ["orgIds"],
  cardinality: "many",
  text: "SELECT require_apikey_expiration, max_apikey_expiration_days\nFROM public.orgs\nWHERE id = ANY($1::uuid[])",
  order: ["orgIds"],
  marks: [[93,95]],
  inputs: {"orgIds":{"type":{"kind":"array","element":{"type":{"kind":"uuid","label":"uuid"},"nullable":true},"label":"_uuid"},"kind":"text[]","nullable":false}},
  columns: [["require_apikey_expiration","bool"],["max_apikey_expiration_days","int"]],
  readers: { bool: reylo.readBool, int: reylo.readNumber },
  row: (v) => ({ "require_apikey_expiration": v[0], "max_apikey_expiration_days": v[1] }),
  source: "supabase/functions/_backend/public/app_queries/apikey/list_org_apikey_expiration_policies.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgIds: string[] }, {
  /** When true, API keys used with this organization must have an expiration date set. */
  require_apikey_expiration: boolean;
  /** Maximum number of days an API key can be valid when creating/updating keys limited to this org. NULL means no maximum. */
  max_apikey_expiration_days: number | null;
}, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listOrgApikeyExpirationPolicies.StandardQuery;
};
export declare namespace listOrgApikeyExpirationPolicies {
  type Params = { orgIds: string[] };
  type Row = {
    /** When true, API keys used with this organization must have an expiration date set. */
    require_apikey_expiration: boolean;
    /** Maximum number of days an API key can be valid when creating/updating keys limited to this org. NULL means no maximum. */
    max_apikey_expiration_days: number | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "require_apikey_expiration"; decode(value: string): boolean }, { readonly name: "max_apikey_expiration_days"; decode(value: string): number }] } }
}

/**
 * ```sql
 * SELECT created_at, expires_at, id, key_hash, name, rbac_id, updated_at, user_id
 * FROM public.apikeys
 * WHERE user_id = :userId::uuid
 * LIMIT 1000
 * ```
 */
export const listOwnedApikeys = reylo.definePostgresQuery({
  sql: "SELECT created_at, expires_at, id, key_hash, name, rbac_id, updated_at, user_id\nFROM public.apikeys\nWHERE user_id = :userId::uuid\nLIMIT 1000\n",
  params: ["userId"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT created_at, expires_at, id, key_hash, name, rbac_id, updated_at, user_id\nFROM public.apikeys\nWHERE user_id = $1::uuid\nLIMIT 1000",
  order: ["userId"],
  marks: [[116,118]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["created_at","timestamptz"],["expires_at","timestamptz"],["id","int8"],["key_hash","text"],["name","text"],["rbac_id","text"],["updated_at","timestamptz"],["user_id","text"]],
  readers: { int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "created_at": v[0], "expires_at": v[1], "id": v[2], "key_hash": v[3], "name": v[4], "rbac_id": v[5], "updated_at": v[6], "user_id": v[7] }),
  key: ["id"],
  source: "supabase/functions/_backend/public/app_queries/apikey/list_owned_apikeys.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ userId: string }, {
  created_at: string | null;
  /** When this API key expires. NULL means never expires. */
  expires_at: string | null;
  id: bigint;
  /** SHA-256 hash of the API key. When set, the key column is cleared to null for security. */
  key_hash: string | null;
  name: string;
  /** Stable UUID to bind RBAC roles to api keys. */
  rbac_id: string;
  updated_at: string | null;
  user_id: string;
}, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listOwnedApikeys.StandardQuery;
};
export declare namespace listOwnedApikeys {
  type Params = { userId: string };
  type Row = {
    created_at: string | null;
    /** When this API key expires. NULL means never expires. */
    expires_at: string | null;
    id: bigint;
    /** SHA-256 hash of the API key. When set, the key column is cleared to null for security. */
    key_hash: string | null;
    name: string;
    /** Stable UUID to bind RBAC roles to api keys. */
    rbac_id: string;
    updated_at: string | null;
    user_id: string;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "created_at"; decode(value: string): string }, { readonly name: "expires_at"; decode(value: string): string }, { readonly name: "id"; decode(value: string): bigint }, { readonly name: "key_hash"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "rbac_id"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "user_id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT *
 * FROM public.apps
 * WHERE owner_org = :ownerOrg::uuid AND app_id = :appId AND need_onboarding = true
 * LIMIT 2
 * ```
 */
export const listPendingOnboardingAppByOrgAndId = reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.apps\nWHERE owner_org = :ownerOrg::uuid AND app_id = :appId AND need_onboarding = true\nLIMIT 2\n",
  params: ["ownerOrg","appId"],
  cardinality: "maybeOne",
  text: "SELECT *\nFROM public.apps\nWHERE owner_org = $1::uuid AND app_id = $2 AND need_onboarding = true\nLIMIT 2",
  order: ["ownerOrg","appId"],
  marks: [[44,46],[66,68]],
  inputs: {"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["created_at","timestamptz"],["app_id","text"],["icon_url","text"],["user_id","text"],["name","text"],["last_version","text"],["updated_at","timestamptz"],["id","text"],["retention","int8"],["owner_org","text"],["default_upload_channel","text"],["transfer_history","json[]"],["channel_device_count","int8"],["manifest_bundle_count","int8"],["expose_metadata","bool"],["allow_preview","bool"],["allow_device_custom_id","bool"],["need_onboarding","bool"],["existing_app","bool"],["ios_store_url","text"],["android_store_url","text"],["build_timeout_seconds","int8"],["build_timeout_updated_at","timestamptz"],["block_provider_infra_requests","bool"],["rollout_channel_count","int8"],["rollout_paused_version_names","text[]"],["created_from_onboarding","bool"],["onboarding_completed_at","timestamptz"],["onboarding","json"],["device_data_collection","json"],["bundle_incompatible_alert","text"],["serving_regions","text[]"],["serving_region_mode","text"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "created_at": v[0], "app_id": v[1], "icon_url": v[2], "user_id": v[3], "name": v[4], "last_version": v[5], "updated_at": v[6], "id": v[7], "retention": v[8], "owner_org": v[9], "default_upload_channel": v[10], "transfer_history": v[11], "channel_device_count": v[12], "manifest_bundle_count": v[13], "expose_metadata": v[14], "allow_preview": v[15], "allow_device_custom_id": v[16], "need_onboarding": v[17], "existing_app": v[18], "ios_store_url": v[19], "android_store_url": v[20], "build_timeout_seconds": v[21], "build_timeout_updated_at": v[22], "block_provider_infra_requests": v[23], "rollout_channel_count": v[24], "rollout_paused_version_names": v[25], "created_from_onboarding": v[26], "onboarding_completed_at": v[27], "onboarding": v[28], "device_data_collection": v[29], "bundle_incompatible_alert": v[30], "serving_regions": v[31], "serving_region_mode": v[32] }),
  dimensions: reylo.arrayDimensions,
  source: "supabase/functions/_backend/public/app_queries/app/list_pending_onboarding_app_by_org_and_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ ownerOrg: string; appId: string }, {
  created_at: string | null;
  app_id: string;
  icon_url: string;
  user_id: string | null;
  name: string | null;
  last_version: string | null;
  updated_at: string | null;
  /** UUID scope id for RBAC (app-level roles reference this id). */
  id: string | null;
  retention: bigint;
  owner_org: string;
  default_upload_channel: string;
  transfer_history: Json[] | null;
  channel_device_count: bigint;
  manifest_bundle_count: bigint;
  /** When true, bundle link and comment metadata are exposed to the plugin in update responses */
  expose_metadata: boolean;
  /** When true, bundle preview is enabled for this app */
  allow_preview: boolean;
  /** When true, devices can persist custom_id via unauthenticated /stats telemetry. When false, custom_id is ignored and a customIdBlocked stat is emitted. */
  allow_device_custom_id: boolean;
  /** True while the app is in the guided onboarding flow and may contain temporary onboarding/demo data. */
  need_onboarding: boolean;
  /** True when the customer already has an existing mobile app and the CLI should not scaffold a fresh Capacitor app during onboarding. */
  existing_app: boolean;
  /** Optional App Store URL collected during onboarding to prefill metadata for existing apps. */
  ios_store_url: string | null;
  /** Optional Google Play URL collected during onboarding to prefill metadata for existing apps. */
  android_store_url: string | null;
  /** Maximum native cloud build runtime in seconds before the job is cancelled and billable time is capped. */
  build_timeout_seconds: bigint;
  /** Timestamp when the native cloud build timeout setting last changed. */
  build_timeout_updated_at: string;
  /** When true, /updates, /stats, and /channel_self block known Google/Apple infrastructure IPs. Existing apps default to false; newly created apps default to true. */
  block_provider_infra_requests: boolean;
  rollout_channel_count: bigint;
  rollout_paused_version_names: (string | null)[];
  /** True when the app was created from the guided CLI onboarding flow. */
  created_from_onboarding: boolean;
  /** Timestamp when the guided onboarding flow was completed for this app. */
  onboarding_completed_at: string | null;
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
  /** Per-app flags for optional device telemetry persisted to stats/devices. Update routing may still use request fields when a flag is false. Missing keys default to true. */
  device_data_collection: Json;
  /** Default sends incompatible bundle alerts for default download channels. All includes every channel unless overridden. */
  bundle_incompatible_alert: "default" | "all";
  /** Requested regional plugin metadata reads. Activated by strongly consistent serving-policy publication. Does not restrict global replication or bundle storage. */
  serving_regions: (string | null)[];
  /** route accepts all ingress regions; block rejects trusted ingress outside serving_regions. Requested settings remain pending until published. */
  serving_region_mode: "route" | "block";
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listPendingOnboardingAppByOrgAndId.StandardQuery;
};
export declare namespace listPendingOnboardingAppByOrgAndId {
  type Params = { ownerOrg: string; appId: string };
  type Row = {
    created_at: string | null;
    app_id: string;
    icon_url: string;
    user_id: string | null;
    name: string | null;
    last_version: string | null;
    updated_at: string | null;
    /** UUID scope id for RBAC (app-level roles reference this id). */
    id: string | null;
    retention: bigint;
    owner_org: string;
    default_upload_channel: string;
    transfer_history: Json[] | null;
    channel_device_count: bigint;
    manifest_bundle_count: bigint;
    /** When true, bundle link and comment metadata are exposed to the plugin in update responses */
    expose_metadata: boolean;
    /** When true, bundle preview is enabled for this app */
    allow_preview: boolean;
    /** When true, devices can persist custom_id via unauthenticated /stats telemetry. When false, custom_id is ignored and a customIdBlocked stat is emitted. */
    allow_device_custom_id: boolean;
    /** True while the app is in the guided onboarding flow and may contain temporary onboarding/demo data. */
    need_onboarding: boolean;
    /** True when the customer already has an existing mobile app and the CLI should not scaffold a fresh Capacitor app during onboarding. */
    existing_app: boolean;
    /** Optional App Store URL collected during onboarding to prefill metadata for existing apps. */
    ios_store_url: string | null;
    /** Optional Google Play URL collected during onboarding to prefill metadata for existing apps. */
    android_store_url: string | null;
    /** Maximum native cloud build runtime in seconds before the job is cancelled and billable time is capped. */
    build_timeout_seconds: bigint;
    /** Timestamp when the native cloud build timeout setting last changed. */
    build_timeout_updated_at: string;
    /** When true, /updates, /stats, and /channel_self block known Google/Apple infrastructure IPs. Existing apps default to false; newly created apps default to true. */
    block_provider_infra_requests: boolean;
    rollout_channel_count: bigint;
    rollout_paused_version_names: (string | null)[];
    /** True when the app was created from the guided CLI onboarding flow. */
    created_from_onboarding: boolean;
    /** Timestamp when the guided onboarding flow was completed for this app. */
    onboarding_completed_at: string | null;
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
    /** Per-app flags for optional device telemetry persisted to stats/devices. Update routing may still use request fields when a flag is false. Missing keys default to true. */
    device_data_collection: Json;
    /** Default sends incompatible bundle alerts for default download channels. All includes every channel unless overridden. */
    bundle_incompatible_alert: "default" | "all";
    /** Requested regional plugin metadata reads. Activated by strongly consistent serving-policy publication. Does not restrict global replication or bundle storage. */
    serving_regions: (string | null)[];
    /** route accepts all ingress regions; block rejects trusted ingress outside serving_regions. Requested settings remain pending until published. */
    serving_region_mode: "route" | "block";
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "created_at"; decode(value: string): string }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "icon_url"; decode(value: string): string }, { readonly name: "user_id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "last_version"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "id"; decode(value: string): string }, { readonly name: "retention"; decode(value: string): bigint }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "default_upload_channel"; decode(value: string): string }, { readonly name: "transfer_history"; decode(value: string): Json[] }, { readonly name: "channel_device_count"; decode(value: string): bigint }, { readonly name: "manifest_bundle_count"; decode(value: string): bigint }, { readonly name: "expose_metadata"; decode(value: string): boolean }, { readonly name: "allow_preview"; decode(value: string): boolean }, { readonly name: "allow_device_custom_id"; decode(value: string): boolean }, { readonly name: "need_onboarding"; decode(value: string): boolean }, { readonly name: "existing_app"; decode(value: string): boolean }, { readonly name: "ios_store_url"; decode(value: string): string }, { readonly name: "android_store_url"; decode(value: string): string }, { readonly name: "build_timeout_seconds"; decode(value: string): bigint }, { readonly name: "build_timeout_updated_at"; decode(value: string): string }, { readonly name: "block_provider_infra_requests"; decode(value: string): boolean }, { readonly name: "rollout_channel_count"; decode(value: string): bigint }, { readonly name: "rollout_paused_version_names"; decode(value: string): (string | null)[] }, { readonly name: "created_from_onboarding"; decode(value: string): boolean }, { readonly name: "onboarding_completed_at"; decode(value: string): string }, { readonly name: "onboarding"; decode(value: string): Json }, { readonly name: "device_data_collection"; decode(value: string): Json }, { readonly name: "bundle_incompatible_alert"; decode(value: string): "default" | "all" }, { readonly name: "serving_regions"; decode(value: string): (string | null)[] }, { readonly name: "serving_region_mode"; decode(value: string): "route" | "block" }] } }
}

/**
 * ```sql
 * SELECT name, left(comment, 500) AS comment, min_update_version
 * FROM public.app_versions
 * WHERE app_id = :appId
 * ORDER BY id DESC
 * LIMIT 30
 * ```
 */
export const listRecentBundlesForRecommend = reylo.definePostgresQuery({
  sql: "SELECT name, left(comment, 500) AS comment, min_update_version\nFROM public.app_versions\nWHERE app_id = :appId\nORDER BY id DESC\nLIMIT 30\n",
  params: ["appId"],
  cardinality: "many",
  text: "SELECT name, left(comment, 500) AS comment, min_update_version\nFROM public.app_versions\nWHERE app_id = $1\nORDER BY id DESC\nLIMIT 30",
  order: ["appId"],
  marks: [[103,105]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["name","text"],["comment","text"],["min_update_version","text"]],
  row: (v) => ({ "name": v[0], "comment": v[1], "min_update_version": v[2] }),
  key: ["name"],
  ordered: true,
  source: "supabase/functions/_backend/public/app_queries/bundle/list_recent_bundles_for_recommend.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, { name: string; comment: string | null; min_update_version: string | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listRecentBundlesForRecommend.StandardQuery;
};
export declare namespace listRecentBundlesForRecommend {
  type Params = { appId: string };
  type Row = { name: string; comment: string | null; min_update_version: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "name"; decode(value: string): string }, { readonly name: "comment"; decode(value: string): string }, { readonly name: "min_update_version"; decode(value: string): string }]; readonly ordered: true } }
}

/**
 * ```sql
 * SELECT id, public, version, rollout_version, rollout_enabled, rollout_percentage_bps
 * FROM public.channels
 * WHERE app_id = :appId AND name = :channel
 * LIMIT 2
 * ```
 */
export const listUploadTargetChannel = reylo.definePostgresQuery({
  sql: "SELECT id, public, version, rollout_version, rollout_enabled, rollout_percentage_bps\nFROM public.channels\nWHERE app_id = :appId AND name = :channel\nLIMIT 2\n",
  params: ["appId","channel"],
  cardinality: "maybeOne",
  text: "SELECT id, public, version, rollout_version, rollout_enabled, rollout_percentage_bps\nFROM public.channels\nWHERE app_id = $1 AND name = $2\nLIMIT 2",
  order: ["appId","channel"],
  marks: [[121,123],[135,137]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"channel":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int8"],["public","bool"],["version","int8"],["rollout_version","int8"],["rollout_enabled","bool"],["rollout_percentage_bps","int"]],
  readers: { bool: reylo.readBool, int: reylo.readNumber, int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "public": v[1], "version": v[2], "rollout_version": v[3], "rollout_enabled": v[4], "rollout_percentage_bps": v[5] }),
  source: "supabase/functions/_backend/public/app_queries/bundle/list_upload_target_channel.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; channel: string }, { id: bigint; public: boolean; version: bigint | null; rollout_version: bigint | null; rollout_enabled: boolean; rollout_percentage_bps: number }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listUploadTargetChannel.StandardQuery;
};
export declare namespace listUploadTargetChannel {
  type Params = { appId: string; channel: string };
  type Row = { id: bigint; public: boolean; version: bigint | null; rollout_version: bigint | null; rollout_enabled: boolean; rollout_percentage_bps: number };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "public"; decode(value: string): boolean }, { readonly name: "version"; decode(value: string): bigint }, { readonly name: "rollout_version"; decode(value: string): bigint }, { readonly name: "rollout_enabled"; decode(value: string): boolean }, { readonly name: "rollout_percentage_bps"; decode(value: string): number }] } }
}

/**
 * ```sql
 * SELECT name
 * FROM public.app_versions
 * WHERE id = :versionId::bigint
 *   AND app_id = :appId
 *   AND deleted = false
 * FOR UPDATE
 * ```
 */
export const lockActiveBundleName = reylo.definePostgresQuery({
  sql: "SELECT name\nFROM public.app_versions\nWHERE id = :versionId::bigint\n  AND app_id = :appId\n  AND deleted = false\nFOR UPDATE\n",
  params: ["versionId","appId"],
  cardinality: "maybeOne",
  text: "SELECT name\nFROM public.app_versions\nWHERE id = $1::bigint\n  AND app_id = $2\n  AND deleted = false\nFOR UPDATE",
  order: ["versionId","appId"],
  marks: [[48,50],[74,76]],
  inputs: {"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["name","text"]],
  row: (v) => ({ "name": v[0] }),
  source: "supabase/functions/_backend/public/app_queries/bundle/lock_active_bundle_name.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ versionId: number | bigint | string; appId: string }, { name: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": lockActiveBundleName.StandardQuery;
};
export declare namespace lockActiveBundleName {
  type Params = { versionId: number | bigint | string; appId: string };
  type Row = { name: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "name"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id, created_by_apikey_rbac_id
 * FROM public.app_versions
 * WHERE id = ANY(:versionIds::bigint[])
 *   AND app_id = :appId
 *   AND owner_org = :ownerOrg::uuid
 *   AND deleted = false
 * ORDER BY id
 * FOR UPDATE
 * ```
 */
export const lockActivePreviewBundles = reylo.definePostgresQuery({
  sql: "SELECT id, created_by_apikey_rbac_id\nFROM public.app_versions\nWHERE id = ANY(:versionIds::bigint[])\n  AND app_id = :appId\n  AND owner_org = :ownerOrg::uuid\n  AND deleted = false\nORDER BY id\nFOR UPDATE\n",
  params: ["versionIds","appId","ownerOrg"],
  cardinality: "many",
  text: "SELECT id, created_by_apikey_rbac_id\nFROM public.app_versions\nWHERE id = ANY($1::bigint[])\n  AND app_id = $2\n  AND owner_org = $3::uuid\n  AND deleted = false\nORDER BY id\nFOR UPDATE",
  order: ["versionIds","appId","ownerOrg"],
  marks: [[77,79],[106,108],[127,129]],
  inputs: {"versionIds":{"type":{"kind":"array","element":{"type":{"kind":"integer","bits":64,"label":"int8"},"nullable":true},"label":"_int8"},"kind":"int8[]","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","int8"],["created_by_apikey_rbac_id","text"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "created_by_apikey_rbac_id": v[1] }),
  key: ["id"],
  ordered: true,
  source: "supabase/functions/_backend/public/app_queries/channel/lock_active_preview_bundles.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ versionIds: (number | bigint | string)[]; appId: string; ownerOrg: string }, {
  id: bigint;
  /** Immutable API-key RBAC principal recorded only for bundles created by an active app_preview API key. Legacy bundles remain NULL and are not preview-key manageable. */
  created_by_apikey_rbac_id: string | null;
}, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": lockActivePreviewBundles.StandardQuery;
};
export declare namespace lockActivePreviewBundles {
  type Params = { versionIds: (number | bigint | string)[]; appId: string; ownerOrg: string };
  type Row = {
    id: bigint;
    /** Immutable API-key RBAC principal recorded only for bundles created by an active app_preview API key. Legacy bundles remain NULL and are not preview-key manageable. */
    created_by_apikey_rbac_id: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "created_by_apikey_rbac_id"; decode(value: string): string }]; readonly ordered: true } }
}

/**
 * ```sql
 * SELECT owner_org
 * FROM public.apps
 * WHERE app_id = :appId
 * FOR UPDATE
 * ```
 */
export const lockAppOwnerOrg = reylo.definePostgresQuery({
  sql: "SELECT owner_org\nFROM public.apps\nWHERE app_id = :appId\nFOR UPDATE\n",
  params: ["appId"],
  cardinality: "maybeOne",
  text: "SELECT owner_org\nFROM public.apps\nWHERE app_id = $1\nFOR UPDATE",
  order: ["appId"],
  marks: [[49,51]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["owner_org","text"]],
  row: (v) => ({ "owner_org": v[0] }),
  source: "supabase/functions/_backend/public/app_queries/channel/lock_app_owner_org.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, { owner_org: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": lockAppOwnerOrg.StandardQuery;
};
export declare namespace lockAppOwnerOrg {
  type Params = { appId: string };
  type Row = { owner_org: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "owner_org"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id
 * FROM public.app_versions
 * WHERE id = ANY(:versionIds::bigint[])
 * ORDER BY id
 * FOR UPDATE
 * ```
 */
export const lockBundlesForUpdateOrdered = reylo.definePostgresQuery({
  sql: "SELECT id\nFROM public.app_versions\nWHERE id = ANY(:versionIds::bigint[])\nORDER BY id\nFOR UPDATE\n",
  params: ["versionIds"],
  cardinality: "many",
  text: "SELECT id\nFROM public.app_versions\nWHERE id = ANY($1::bigint[])\nORDER BY id\nFOR UPDATE",
  order: ["versionIds"],
  marks: [[50,52]],
  inputs: {"versionIds":{"type":{"kind":"array","element":{"type":{"kind":"integer","bits":64,"label":"int8"},"nullable":true},"label":"_int8"},"kind":"int8[]","nullable":false}},
  columns: [["id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0] }),
  key: ["id"],
  ordered: true,
  source: "supabase/functions/_backend/public/app_queries/channel/lock_bundles_for_update_ordered.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ versionIds: (number | bigint | string)[] }, { id: bigint }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": lockBundlesForUpdateOrdered.StandardQuery;
};
export declare namespace lockBundlesForUpdateOrdered {
  type Params = { versionIds: (number | bigint | string)[] };
  type Row = { id: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }]; readonly ordered: true } }
}

/**
 * ```sql
 * SELECT name, owner_org
 * FROM public.channels
 * WHERE id = :channelId::bigint
 *   AND app_id = :appId
 * FOR UPDATE
 * ```
 */
export const lockChannelForBundleSet = reylo.definePostgresQuery({
  sql: "SELECT name, owner_org\nFROM public.channels\nWHERE id = :channelId::bigint\n  AND app_id = :appId\nFOR UPDATE\n",
  params: ["channelId","appId"],
  cardinality: "maybeOne",
  text: "SELECT name, owner_org\nFROM public.channels\nWHERE id = $1::bigint\n  AND app_id = $2\nFOR UPDATE",
  order: ["channelId","appId"],
  marks: [[55,57],[81,83]],
  inputs: {"channelId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["name","text"],["owner_org","text"]],
  row: (v) => ({ "name": v[0], "owner_org": v[1] }),
  source: "supabase/functions/_backend/public/app_queries/bundle/lock_channel_for_bundle_set.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ channelId: number | bigint | string; appId: string }, { name: string; owner_org: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": lockChannelForBundleSet.StandardQuery;
};
export declare namespace lockChannelForBundleSet {
  type Params = { channelId: number | bigint | string; appId: string };
  type Row = { name: string; owner_org: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "name"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id, app_id, owner_org, rbac_id, version, rollout_version
 * FROM public.channels
 * WHERE app_id = :appId
 *   AND name = :channel
 * FOR UPDATE
 * ```
 */
export const lockPreviewChannelByName = reylo.definePostgresQuery({
  sql: "SELECT id, app_id, owner_org, rbac_id, version, rollout_version\nFROM public.channels\nWHERE app_id = :appId\n  AND name = :channel\nFOR UPDATE\n",
  params: ["appId","channel"],
  cardinality: "maybeOne",
  text: "SELECT id, app_id, owner_org, rbac_id, version, rollout_version\nFROM public.channels\nWHERE app_id = $1\n  AND name = $2\nFOR UPDATE",
  order: ["appId","channel"],
  marks: [[100,102],[116,118]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"channel":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int8"],["app_id","text"],["owner_org","text"],["rbac_id","text"],["version","int8"],["rollout_version","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "app_id": v[1], "owner_org": v[2], "rbac_id": v[3], "version": v[4], "rollout_version": v[5] }),
  source: "supabase/functions/_backend/public/app_queries/channel/lock_preview_channel_by_name.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; channel: string }, {
  id: bigint;
  app_id: string;
  owner_org: string;
  /** Stable UUID to bind RBAC roles to channel scope. */
  rbac_id: string;
  version: bigint | null;
  rollout_version: bigint | null;
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": lockPreviewChannelByName.StandardQuery;
};
export declare namespace lockPreviewChannelByName {
  type Params = { appId: string; channel: string };
  type Row = {
    id: bigint;
    app_id: string;
    owner_org: string;
    /** Stable UUID to bind RBAC roles to channel scope. */
    rbac_id: string;
    version: bigint | null;
    rollout_version: bigint | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "rbac_id"; decode(value: string): string }, { readonly name: "version"; decode(value: string): bigint }, { readonly name: "rollout_version"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * SELECT public.lock_rbac_orgs(:ownerOrg::uuid)
 * ```
 */
export const lockRbacOrg = reylo.definePostgresQuery({
  sql: "SELECT public.lock_rbac_orgs(:ownerOrg::uuid)\n",
  params: ["ownerOrg"],
  cardinality: "one",
  value: true,
  text: "SELECT public.lock_rbac_orgs($1::uuid)",
  order: ["ownerOrg"],
  marks: [[29,31]],
  inputs: {"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["lock_rbac_orgs","text"]],
  row: (v) => ({ "lock_rbac_orgs": v[0] }),
  source: "supabase/functions/_backend/public/app_queries/channel/lock_rbac_org.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ ownerOrg: string }, string | null, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": lockRbacOrg.StandardQuery;
};
export declare namespace lockRbacOrg {
  type Params = { ownerOrg: string };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "lock_rbac_orgs"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT public.merge_app_onboarding_setup(
 *   :currentOnboarding::nullable(jsonb),
 *   :patch::jsonb
 * ) AS onboarding
 * ```
 */
export const mergeAppOnboardingSetup = reylo.definePostgresQuery({
  sql: "SELECT public.merge_app_onboarding_setup(\n  :currentOnboarding::nullable(jsonb),\n  :patch::jsonb\n) AS onboarding\n",
  params: ["currentOnboarding","patch"],
  cardinality: "one",
  readOnly: true,
  text: "SELECT public.merge_app_onboarding_setup(\n  $1::jsonb,\n  $2::jsonb\n) AS onboarding",
  order: ["currentOnboarding","patch"],
  marks: [[44,46],[57,59]],
  inputs: {"currentOnboarding":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":true},"patch":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false}},
  columns: [["onboarding","json"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "onboarding": v[0] }),
  jsonWriter: reylo.jsonWriter,
  source: "supabase/functions/_backend/public/app_queries/app/merge_app_onboarding_setup.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ currentOnboarding?: JsonInput; patch: JsonInput }, { onboarding: Json }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": mergeAppOnboardingSetup.StandardQuery;
};
export declare namespace mergeAppOnboardingSetup {
  type Params = { currentOnboarding?: JsonInput; patch: JsonInput };
  type Row = { onboarding: Json };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "onboarding"; decode(value: string): Json }] } }
}

/**
 * ```sql
 * SELECT r.*
 * FROM public.regenerate_hashed_apikey_for_user(p_apikey_id => :apikeyId::bigint, p_user_id => :userId::uuid) AS r
 * ```
 */
export const regenerateHashedApikeyForUser = reylo.definePostgresQuery({
  sql: "SELECT r.*\nFROM public.regenerate_hashed_apikey_for_user(p_apikey_id => :apikeyId::bigint, p_user_id => :userId::uuid) AS r\n",
  params: ["apikeyId","userId"],
  cardinality: "one",
  text: "SELECT r.*\nFROM public.regenerate_hashed_apikey_for_user(p_apikey_id => $1::bigint, p_user_id => $2::uuid) AS r",
  order: ["apikeyId","userId"],
  marks: [[72,74],[97,99]],
  inputs: {"apikeyId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","int8"],["created_at","timestamptz"],["user_id","text"],["key","text"],["updated_at","timestamptz"],["name","text"],["key_hash","text"],["expires_at","timestamptz"],["rbac_id","text"]],
  readers: { int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "created_at": v[1], "user_id": v[2], "key": v[3], "updated_at": v[4], "name": v[5], "key_hash": v[6], "expires_at": v[7], "rbac_id": v[8] }),
  source: "supabase/functions/_backend/public/app_queries/apikey/regenerate_hashed_apikey_for_user.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ apikeyId: number | bigint | string; userId: string }, { id: bigint | null; created_at: string | null; user_id: string | null; key: string | null; updated_at: string | null; name: string | null; key_hash: string | null; expires_at: string | null; rbac_id: string | null }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": regenerateHashedApikeyForUser.StandardQuery;
};
export declare namespace regenerateHashedApikeyForUser {
  type Params = { apikeyId: number | bigint | string; userId: string };
  type Row = { id: bigint | null; created_at: string | null; user_id: string | null; key: string | null; updated_at: string | null; name: string | null; key_hash: string | null; expires_at: string | null; rbac_id: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "user_id"; decode(value: string): string }, { readonly name: "key"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "key_hash"; decode(value: string): string }, { readonly name: "expires_at"; decode(value: string): string }, { readonly name: "rbac_id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * UPDATE public.apikeys
 * SET key = 'capgo_' || pg_catalog.gen_random_uuid()::text, key_hash = NULL
 * WHERE id = :apikeyId::bigint AND user_id = :userId::uuid
 * RETURNING *
 * ```
 */
export const regeneratePlainApikey = reylo.definePostgresQuery({
  sql: "UPDATE public.apikeys\nSET key = 'capgo_' || pg_catalog.gen_random_uuid()::text, key_hash = NULL\nWHERE id = :apikeyId::bigint AND user_id = :userId::uuid\nRETURNING *\n",
  params: ["apikeyId","userId"],
  cardinality: "maybeOne",
  text: "UPDATE public.apikeys\nSET key = 'capgo_' || pg_catalog.gen_random_uuid()::text, key_hash = NULL\nWHERE id = $1::bigint AND user_id = $2::uuid\nRETURNING *",
  order: ["apikeyId","userId"],
  marks: [[107,109],[132,134]],
  inputs: {"apikeyId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","int8"],["created_at","timestamptz"],["user_id","text"],["key","text"],["updated_at","timestamptz"],["name","text"],["key_hash","text"],["expires_at","timestamptz"],["rbac_id","text"]],
  readers: { int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "created_at": v[1], "user_id": v[2], "key": v[3], "updated_at": v[4], "name": v[5], "key_hash": v[6], "expires_at": v[7], "rbac_id": v[8] }),
  source: "supabase/functions/_backend/public/app_queries/apikey/regenerate_plain_apikey.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ apikeyId: number | bigint | string; userId: string }, {
  id: bigint;
  created_at: string | null;
  user_id: string;
  key: string | null;
  updated_at: string | null;
  name: string;
  /** SHA-256 hash of the API key. When set, the key column is cleared to null for security. */
  key_hash: string | null;
  /** When this API key expires. NULL means never expires. */
  expires_at: string | null;
  /** Stable UUID to bind RBAC roles to api keys. */
  rbac_id: string;
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": regeneratePlainApikey.StandardQuery;
};
export declare namespace regeneratePlainApikey {
  type Params = { apikeyId: number | bigint | string; userId: string };
  type Row = {
    id: bigint;
    created_at: string | null;
    user_id: string;
    key: string | null;
    updated_at: string | null;
    name: string;
    /** SHA-256 hash of the API key. When set, the key column is cleared to null for security. */
    key_hash: string | null;
    /** When this API key expires. NULL means never expires. */
    expires_at: string | null;
    /** Stable UUID to bind RBAC roles to api keys. */
    rbac_id: string;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "user_id"; decode(value: string): string }, { readonly name: "key"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "key_hash"; decode(value: string): string }, { readonly name: "expires_at"; decode(value: string): string }, { readonly name: "rbac_id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * UPDATE public.app_versions
 * SET r2_path = :bundlePath
 * WHERE id = :versionId::bigint
 *   AND storage_provider = 'r2-direct'
 *   AND deleted = false
 *   AND r2_path IS NULL
 * ```
 */
export const releaseUploadSessionClaim = reylo.definePostgresQuery({
  sql: "UPDATE public.app_versions\nSET r2_path = :bundlePath\nWHERE id = :versionId::bigint\n  AND storage_provider = 'r2-direct'\n  AND deleted = false\n  AND r2_path IS NULL\n",
  params: ["bundlePath","versionId"],
  cardinality: "none",
  text: "UPDATE public.app_versions\nSET r2_path = $1\nWHERE id = $2::bigint\n  AND storage_provider = 'r2-direct'\n  AND deleted = false\n  AND r2_path IS NULL",
  order: ["bundlePath","versionId"],
  marks: [[41,43],[55,57]],
  inputs: {"bundlePath":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":true},"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/public/app_queries/bundle/release_upload_session_claim.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ bundlePath?: string | null; versionId: number | bigint | string }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": releaseUploadSessionClaim.StandardQuery;
};
export declare namespace releaseUploadSessionClaim {
  type Params = { bundlePath?: string | null; versionId: number | bigint | string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * SELECT public.reset_onboarding_demo_app_data(:appUuid::uuid)
 * ```
 */
export const resetOnboardingDemoAppData = reylo.definePostgresQuery({
  sql: "SELECT public.reset_onboarding_demo_app_data(:appUuid::uuid)\n",
  params: ["appUuid"],
  cardinality: "one",
  value: true,
  text: "SELECT public.reset_onboarding_demo_app_data($1::uuid)",
  order: ["appUuid"],
  marks: [[45,47]],
  inputs: {"appUuid":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["reset_onboarding_demo_app_data","text"]],
  row: (v) => ({ "reset_onboarding_demo_app_data": v[0] }),
  source: "supabase/functions/_backend/public/app_queries/app/reset_onboarding_demo_app_data.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appUuid: string }, string | null, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": resetOnboardingDemoAppData.StandardQuery;
};
export declare namespace resetOnboardingDemoAppData {
  type Params = { appUuid: string };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "reset_onboarding_demo_app_data"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT
 *   pg_catalog.set_config('request.jwt.claims', :claims, true) AS request_jwt_claims,
 *   pg_catalog.set_config('request.jwt.claim.sub', :sub, true) AS request_jwt_claim_sub,
 *   pg_catalog.set_config('request.jwt.claim.role', :claimRole, true) AS request_jwt_claim_role,
 *   pg_catalog.set_config('request.headers', :headers, true) AS request_headers
 * ```
 */
export const restoreRlsSessionSettings = reylo.definePostgresQuery({
  sql: "SELECT\n  pg_catalog.set_config('request.jwt.claims', :claims, true) AS request_jwt_claims,\n  pg_catalog.set_config('request.jwt.claim.sub', :sub, true) AS request_jwt_claim_sub,\n  pg_catalog.set_config('request.jwt.claim.role', :claimRole, true) AS request_jwt_claim_role,\n  pg_catalog.set_config('request.headers', :headers, true) AS request_headers\n",
  params: ["claims","sub","claimRole","headers"],
  cardinality: "one",
  text: "SELECT\n  pg_catalog.set_config('request.jwt.claims', $1, true) AS request_jwt_claims,\n  pg_catalog.set_config('request.jwt.claim.sub', $2, true) AS request_jwt_claim_sub,\n  pg_catalog.set_config('request.jwt.claim.role', $3, true) AS request_jwt_claim_role,\n  pg_catalog.set_config('request.headers', $4, true) AS request_headers",
  order: ["claims","sub","claimRole","headers"],
  marks: [[53,55],[135,137],[221,223],[301,303]],
  inputs: {"claims":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"sub":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"claimRole":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"headers":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["request_jwt_claims","text"],["request_jwt_claim_sub","text"],["request_jwt_claim_role","text"],["request_headers","text"]],
  row: (v) => ({ "request_jwt_claims": v[0], "request_jwt_claim_sub": v[1], "request_jwt_claim_role": v[2], "request_headers": v[3] }),
  source: "supabase/functions/_backend/public/app_queries/app/restore_rls_session_settings.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ claims: string; sub: string; claimRole: string; headers: string }, { request_jwt_claims: string | null; request_jwt_claim_sub: string | null; request_jwt_claim_role: string | null; request_headers: string | null }, "one", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": restoreRlsSessionSettings.StandardQuery;
};
export declare namespace restoreRlsSessionSettings {
  type Params = { claims: string; sub: string; claimRole: string; headers: string };
  type Row = { request_jwt_claims: string | null; request_jwt_claim_sub: string | null; request_jwt_claim_role: string | null; request_headers: string | null };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "request_jwt_claims"; decode(value: string): string }, { readonly name: "request_jwt_claim_sub"; decode(value: string): string }, { readonly name: "request_jwt_claim_role"; decode(value: string): string }, { readonly name: "request_headers"; decode(value: string): string }] } }
}

/**
 * ```sql
 * WITH params AS (
 *   SELECT
 *     :appVersions::jsonb AS app_versions,
 *     :ownerOrg::uuid AS owner_org,
 *     :appId::text AS app_id,
 *     :userId::uuid AS user_id
 * ),
 * raw_input AS (
 *   SELECT version_data.*
 *   FROM params,
 *   jsonb_to_recordset(params.app_versions) AS version_data(
 *     name text,
 *     created_at timestamptz,
 *     comment text,
 *     link text,
 *     manifest_count int,
 *     manifest jsonb,
 *     native_packages jsonb
 *   )
 * ),
 * input AS (
 *   SELECT
 *     raw_input.name,
 *     raw_input.created_at,
 *     raw_input.comment,
 *     raw_input.link,
 *     raw_input.manifest_count,
 *     ARRAY(
 *       SELECT ROW(manifest_entry.file_name, manifest_entry.s3_path, manifest_entry.file_hash)::public.manifest_entry
 *       FROM jsonb_to_recordset(raw_input.manifest) AS manifest_entry(
 *         file_name text,
 *         s3_path text,
 *         file_hash text
 *       )
 *     ) AS manifest,
 *     ARRAY(
 *       SELECT native_package.value::jsonb
 *       FROM jsonb_array_elements(raw_input.native_packages) AS native_package(value)
 *     ) AS native_packages
 *   FROM raw_input
 * ),
 * inserted AS (
 *   INSERT INTO public.app_versions (
 *     owner_org,
 *     deleted,
 *     name,
 *     app_id,
 *     created_at,
 *     comment,
 *     link,
 *     user_id,
 *     manifest,
 *     manifest_count,
 *     native_packages
 *   )
 *   SELECT
 *     params.owner_org,
 *     false,
 *     input.name,
 *     params.app_id,
 *     input.created_at,
 *     input.comment,
 *     input.link,
 *     params.user_id,
 *     input.manifest,
 *     input.manifest_count,
 *     input.native_packages
 *   FROM input
 *   CROSS JOIN params
 *   ON CONFLICT (name, app_id) DO NOTHING
 *   RETURNING id, name
 * )
 * SELECT
 *   app_versions.id,
 *   app_versions.name,
 *   (
 *     app_versions.owner_org = params.owner_org
 *     AND app_versions.user_id = params.user_id
 *     AND app_versions.deleted IS FALSE
 *     AND app_versions.storage_provider = 'r2'
 *     AND app_versions.r2_path IS NULL
 *     AND app_versions.checksum IS NULL
 *     AND app_versions.session_key IS NULL
 *     AND app_versions.external_url IS NULL
 *     AND app_versions.comment IS NOT DISTINCT FROM input.comment
 *     AND app_versions.link IS NOT DISTINCT FROM input.link
 *     AND app_versions.manifest_count = input.manifest_count
 *   ) AS is_demo_shape
 * FROM input
 * CROSS JOIN params
 * INNER JOIN public.app_versions
 *   ON app_versions.app_id = params.app_id
 *   AND app_versions.name = input.name
 * ORDER BY input.name
 * ```
 */
export const seedDemoAppVersions = reylo.definePostgresQuery({
  sql: "WITH params AS (\n  SELECT\n    :appVersions::jsonb AS app_versions,\n    :ownerOrg::uuid AS owner_org,\n    :appId::text AS app_id,\n    :userId::uuid AS user_id\n),\nraw_input AS (\n  SELECT version_data.*\n  FROM params,\n  jsonb_to_recordset(params.app_versions) AS version_data(\n    name text,\n    created_at timestamptz,\n    comment text,\n    link text,\n    manifest_count int,\n    manifest jsonb,\n    native_packages jsonb\n  )\n),\ninput AS (\n  SELECT\n    raw_input.name,\n    raw_input.created_at,\n    raw_input.comment,\n    raw_input.link,\n    raw_input.manifest_count,\n    ARRAY(\n      SELECT ROW(manifest_entry.file_name, manifest_entry.s3_path, manifest_entry.file_hash)::public.manifest_entry\n      FROM jsonb_to_recordset(raw_input.manifest) AS manifest_entry(\n        file_name text,\n        s3_path text,\n        file_hash text\n      )\n    ) AS manifest,\n    ARRAY(\n      SELECT native_package.value::jsonb\n      FROM jsonb_array_elements(raw_input.native_packages) AS native_package(value)\n    ) AS native_packages\n  FROM raw_input\n),\ninserted AS (\n  INSERT INTO public.app_versions (\n    owner_org,\n    deleted,\n    name,\n    app_id,\n    created_at,\n    comment,\n    link,\n    user_id,\n    manifest,\n    manifest_count,\n    native_packages\n  )\n  SELECT\n    params.owner_org,\n    false,\n    input.name,\n    params.app_id,\n    input.created_at,\n    input.comment,\n    input.link,\n    params.user_id,\n    input.manifest,\n    input.manifest_count,\n    input.native_packages\n  FROM input\n  CROSS JOIN params\n  ON CONFLICT (name, app_id) DO NOTHING\n  RETURNING id, name\n)\nSELECT\n  app_versions.id,\n  app_versions.name,\n  (\n    app_versions.owner_org = params.owner_org\n    AND app_versions.user_id = params.user_id\n    AND app_versions.deleted IS FALSE\n    AND app_versions.storage_provider = 'r2'\n    AND app_versions.r2_path IS NULL\n    AND app_versions.checksum IS NULL\n    AND app_versions.session_key IS NULL\n    AND app_versions.external_url IS NULL\n    AND app_versions.comment IS NOT DISTINCT FROM input.comment\n    AND app_versions.link IS NOT DISTINCT FROM input.link\n    AND app_versions.manifest_count = input.manifest_count\n  ) AS is_demo_shape\nFROM input\nCROSS JOIN params\nINNER JOIN public.app_versions\n  ON app_versions.app_id = params.app_id\n  AND app_versions.name = input.name\nORDER BY input.name\n",
  params: ["appVersions","ownerOrg","appId","userId"],
  cardinality: "many",
  text: "WITH params AS (\n  SELECT\n    $1::jsonb AS app_versions,\n    $2::uuid AS owner_org,\n    $3::text AS app_id,\n    $4::uuid AS user_id\n),\nraw_input AS (\n  SELECT version_data.*\n  FROM params,\n  jsonb_to_recordset(params.app_versions) AS version_data(\n    name text,\n    created_at timestamptz,\n    comment text,\n    link text,\n    manifest_count int,\n    manifest jsonb,\n    native_packages jsonb\n  )\n),\ninput AS (\n  SELECT\n    raw_input.name,\n    raw_input.created_at,\n    raw_input.comment,\n    raw_input.link,\n    raw_input.manifest_count,\n    ARRAY(\n      SELECT ROW(manifest_entry.file_name, manifest_entry.s3_path, manifest_entry.file_hash)::public.manifest_entry\n      FROM jsonb_to_recordset(raw_input.manifest) AS manifest_entry(\n        file_name text,\n        s3_path text,\n        file_hash text\n      )\n    ) AS manifest,\n    ARRAY(\n      SELECT native_package.value::jsonb\n      FROM jsonb_array_elements(raw_input.native_packages) AS native_package(value)\n    ) AS native_packages\n  FROM raw_input\n),\ninserted AS (\n  INSERT INTO public.app_versions (\n    owner_org,\n    deleted,\n    name,\n    app_id,\n    created_at,\n    comment,\n    link,\n    user_id,\n    manifest,\n    manifest_count,\n    native_packages\n  )\n  SELECT\n    params.owner_org,\n    false,\n    input.name,\n    params.app_id,\n    input.created_at,\n    input.comment,\n    input.link,\n    params.user_id,\n    input.manifest,\n    input.manifest_count,\n    input.native_packages\n  FROM input\n  CROSS JOIN params\n  ON CONFLICT (name, app_id) DO NOTHING\n  RETURNING id, name\n)\nSELECT\n  app_versions.id,\n  app_versions.name,\n  (\n    app_versions.owner_org = params.owner_org\n    AND app_versions.user_id = params.user_id\n    AND app_versions.deleted IS FALSE\n    AND app_versions.storage_provider = 'r2'\n    AND app_versions.r2_path IS NULL\n    AND app_versions.checksum IS NULL\n    AND app_versions.session_key IS NULL\n    AND app_versions.external_url IS NULL\n    AND app_versions.comment IS NOT DISTINCT FROM input.comment\n    AND app_versions.link IS NOT DISTINCT FROM input.link\n    AND app_versions.manifest_count = input.manifest_count\n  ) AS is_demo_shape\nFROM input\nCROSS JOIN params\nINNER JOIN public.app_versions\n  ON app_versions.app_id = params.app_id\n  AND app_versions.name = input.name\nORDER BY input.name",
  order: ["appVersions","ownerOrg","appId","userId"],
  marks: [[30,32],[61,63],[88,90],[112,114]],
  inputs: {"appVersions":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","int8"],["name","text"],["is_demo_shape","bool"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "name": v[1], "is_demo_shape": v[2] }),
  jsonWriter: reylo.jsonWriter,
  source: "supabase/functions/_backend/public/app_queries/app/seed_demo_app_versions.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appVersions: JsonInput; ownerOrg: string; appId: string; userId: string }, { id: bigint; name: string; is_demo_shape: boolean | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": seedDemoAppVersions.StandardQuery;
};
export declare namespace seedDemoAppVersions {
  type Params = { appVersions: JsonInput; ownerOrg: string; appId: string; userId: string };
  type Row = { id: bigint; name: string; is_demo_shape: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "name"; decode(value: string): string }, { readonly name: "is_demo_shape"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT *
 *   FROM jsonb_to_recordset(:buildRows::jsonb) AS build_data(
 *     id uuid,
 *     platform text,
 *     requested_by uuid,
 *     status text,
 *     build_mode text,
 *     build_config jsonb,
 *     builder_job_id text,
 *     runner_wait_seconds bigint,
 *     created_at timestamptz,
 *     upload_expires_at timestamptz,
 *     upload_path text,
 *     upload_session_key text,
 *     upload_url text
 *   )
 * )
 * INSERT INTO public.build_requests (
 *   id,
 *   app_id,
 *   owner_org,
 *   platform,
 *   requested_by,
 *   status,
 *   build_mode,
 *   build_config,
 *   builder_job_id,
 *   runner_wait_seconds,
 *   created_at,
 *   upload_expires_at,
 *   upload_path,
 *   upload_session_key,
 *   upload_url
 * )
 * SELECT
 *   input.id,
 *   :appId::text,
 *   :ownerOrg::uuid,
 *   input.platform,
 *   input.requested_by,
 *   input.status,
 *   input.build_mode,
 *   input.build_config,
 *   input.builder_job_id,
 *   input.runner_wait_seconds,
 *   input.created_at,
 *   input.upload_expires_at,
 *   input.upload_path,
 *   input.upload_session_key,
 *   input.upload_url
 * FROM input
 * RETURNING id
 * ```
 */
export const seedDemoBuildRequests = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT *\n  FROM jsonb_to_recordset(:buildRows::jsonb) AS build_data(\n    id uuid,\n    platform text,\n    requested_by uuid,\n    status text,\n    build_mode text,\n    build_config jsonb,\n    builder_job_id text,\n    runner_wait_seconds bigint,\n    created_at timestamptz,\n    upload_expires_at timestamptz,\n    upload_path text,\n    upload_session_key text,\n    upload_url text\n  )\n)\nINSERT INTO public.build_requests (\n  id,\n  app_id,\n  owner_org,\n  platform,\n  requested_by,\n  status,\n  build_mode,\n  build_config,\n  builder_job_id,\n  runner_wait_seconds,\n  created_at,\n  upload_expires_at,\n  upload_path,\n  upload_session_key,\n  upload_url\n)\nSELECT\n  input.id,\n  :appId::text,\n  :ownerOrg::uuid,\n  input.platform,\n  input.requested_by,\n  input.status,\n  input.build_mode,\n  input.build_config,\n  input.builder_job_id,\n  input.runner_wait_seconds,\n  input.created_at,\n  input.upload_expires_at,\n  input.upload_path,\n  input.upload_session_key,\n  input.upload_url\nFROM input\nRETURNING id\n",
  params: ["buildRows","appId","ownerOrg"],
  cardinality: "many",
  text: "WITH input AS (\n  SELECT *\n  FROM jsonb_to_recordset($1::jsonb) AS build_data(\n    id uuid,\n    platform text,\n    requested_by uuid,\n    status text,\n    build_mode text,\n    build_config jsonb,\n    builder_job_id text,\n    runner_wait_seconds bigint,\n    created_at timestamptz,\n    upload_expires_at timestamptz,\n    upload_path text,\n    upload_session_key text,\n    upload_url text\n  )\n)\nINSERT INTO public.build_requests (\n  id,\n  app_id,\n  owner_org,\n  platform,\n  requested_by,\n  status,\n  build_mode,\n  build_config,\n  builder_job_id,\n  runner_wait_seconds,\n  created_at,\n  upload_expires_at,\n  upload_path,\n  upload_session_key,\n  upload_url\n)\nSELECT\n  input.id,\n  $2::text,\n  $3::uuid,\n  input.platform,\n  input.requested_by,\n  input.status,\n  input.build_mode,\n  input.build_config,\n  input.builder_job_id,\n  input.runner_wait_seconds,\n  input.created_at,\n  input.upload_expires_at,\n  input.upload_path,\n  input.upload_session_key,\n  input.upload_url\nFROM input\nRETURNING id",
  order: ["buildRows","appId","ownerOrg"],
  marks: [[53,55],[675,677],[687,689]],
  inputs: {"buildRows":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  jsonWriter: reylo.jsonWriter,
  source: "supabase/functions/_backend/public/app_queries/app/seed_demo_build_requests.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ buildRows: JsonInput; appId: string; ownerOrg: string }, { id: string }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": seedDemoBuildRequests.StandardQuery;
};
export declare namespace seedDemoBuildRequests {
  type Params = { buildRows: JsonInput; appId: string; ownerOrg: string };
  type Row = { id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * WITH params AS (
 *   SELECT
 *     :channelRows::jsonb AS channel_rows,
 *     :userId::uuid AS user_id,
 *     :appId::text AS app_id,
 *     :ownerOrg::uuid AS owner_org
 * ),
 * input AS (
 *   SELECT channel_data.*
 *   FROM params,
 *   jsonb_to_recordset(params.channel_rows) AS channel_data(
 *     name text,
 *     public boolean,
 *     allow_device_self_set boolean,
 *     version_name text
 *   )
 * ),
 * inserted AS (
 *   INSERT INTO public.channels (
 *     created_by,
 *     app_id,
 *     name,
 *     public,
 *     disable_auto_update_under_native,
 *     disable_auto_update,
 *     ios,
 *     android,
 *     electron,
 *     allow_device_self_set,
 *     allow_emulator,
 *     allow_device,
 *     allow_dev,
 *     allow_prod,
 *     version,
 *     owner_org
 *   )
 *   SELECT
 *     params.user_id,
 *     params.app_id,
 *     input.name,
 *     input.public,
 *     true,
 *     'major'::public.disable_update,
 *     true,
 *     true,
 *     true,
 *     input.allow_device_self_set,
 *     true,
 *     true,
 *     input.name <> 'production',
 *     true,
 *     app_versions.id,
 *     params.owner_org
 *   FROM input
 *   CROSS JOIN params
 *   INNER JOIN public.app_versions
 *     ON app_versions.app_id = params.app_id
 *     AND app_versions.name = input.version_name
 *   ON CONFLICT DO NOTHING
 *   RETURNING id, name
 * )
 * SELECT
 *   channels.id,
 *   channels.name,
 *   (
 *     channels.created_by = params.user_id
 *     AND channels.owner_org = params.owner_org
 *     AND channels.public = input.public
 *     AND channels.disable_auto_update_under_native IS TRUE
 *     AND channels.disable_auto_update = 'major'::public.disable_update
 *     AND channels.ios IS TRUE
 *     AND channels.android IS TRUE
 *     AND channels.electron IS TRUE
 *     AND channels.allow_device_self_set = input.allow_device_self_set
 *     AND channels.allow_emulator IS TRUE
 *     AND channels.allow_device IS TRUE
 *     AND channels.allow_dev = (input.name <> 'production')
 *     AND channels.allow_prod IS TRUE
 *     AND app_versions.name = input.version_name
 *   ) AS is_demo_shape
 * FROM input
 * CROSS JOIN params
 * INNER JOIN public.channels
 *   ON channels.app_id = params.app_id
 *   AND channels.name = input.name
 * INNER JOIN public.app_versions
 *   ON app_versions.id = channels.version
 * ORDER BY input.name
 * ```
 */
export const seedDemoChannels = reylo.definePostgresQuery({
  sql: "WITH params AS (\n  SELECT\n    :channelRows::jsonb AS channel_rows,\n    :userId::uuid AS user_id,\n    :appId::text AS app_id,\n    :ownerOrg::uuid AS owner_org\n),\ninput AS (\n  SELECT channel_data.*\n  FROM params,\n  jsonb_to_recordset(params.channel_rows) AS channel_data(\n    name text,\n    public boolean,\n    allow_device_self_set boolean,\n    version_name text\n  )\n),\ninserted AS (\n  INSERT INTO public.channels (\n    created_by,\n    app_id,\n    name,\n    public,\n    disable_auto_update_under_native,\n    disable_auto_update,\n    ios,\n    android,\n    electron,\n    allow_device_self_set,\n    allow_emulator,\n    allow_device,\n    allow_dev,\n    allow_prod,\n    version,\n    owner_org\n  )\n  SELECT\n    params.user_id,\n    params.app_id,\n    input.name,\n    input.public,\n    true,\n    'major'::public.disable_update,\n    true,\n    true,\n    true,\n    input.allow_device_self_set,\n    true,\n    true,\n    input.name <> 'production',\n    true,\n    app_versions.id,\n    params.owner_org\n  FROM input\n  CROSS JOIN params\n  INNER JOIN public.app_versions\n    ON app_versions.app_id = params.app_id\n    AND app_versions.name = input.version_name\n  ON CONFLICT DO NOTHING\n  RETURNING id, name\n)\nSELECT\n  channels.id,\n  channels.name,\n  (\n    channels.created_by = params.user_id\n    AND channels.owner_org = params.owner_org\n    AND channels.public = input.public\n    AND channels.disable_auto_update_under_native IS TRUE\n    AND channels.disable_auto_update = 'major'::public.disable_update\n    AND channels.ios IS TRUE\n    AND channels.android IS TRUE\n    AND channels.electron IS TRUE\n    AND channels.allow_device_self_set = input.allow_device_self_set\n    AND channels.allow_emulator IS TRUE\n    AND channels.allow_device IS TRUE\n    AND channels.allow_dev = (input.name <> 'production')\n    AND channels.allow_prod IS TRUE\n    AND app_versions.name = input.version_name\n  ) AS is_demo_shape\nFROM input\nCROSS JOIN params\nINNER JOIN public.channels\n  ON channels.app_id = params.app_id\n  AND channels.name = input.name\nINNER JOIN public.app_versions\n  ON app_versions.id = channels.version\nORDER BY input.name\n",
  params: ["channelRows","userId","appId","ownerOrg"],
  cardinality: "many",
  text: "WITH params AS (\n  SELECT\n    $1::jsonb AS channel_rows,\n    $2::uuid AS user_id,\n    $3::text AS app_id,\n    $4::uuid AS owner_org\n),\ninput AS (\n  SELECT channel_data.*\n  FROM params,\n  jsonb_to_recordset(params.channel_rows) AS channel_data(\n    name text,\n    public boolean,\n    allow_device_self_set boolean,\n    version_name text\n  )\n),\ninserted AS (\n  INSERT INTO public.channels (\n    created_by,\n    app_id,\n    name,\n    public,\n    disable_auto_update_under_native,\n    disable_auto_update,\n    ios,\n    android,\n    electron,\n    allow_device_self_set,\n    allow_emulator,\n    allow_device,\n    allow_dev,\n    allow_prod,\n    version,\n    owner_org\n  )\n  SELECT\n    params.user_id,\n    params.app_id,\n    input.name,\n    input.public,\n    true,\n    'major'::public.disable_update,\n    true,\n    true,\n    true,\n    input.allow_device_self_set,\n    true,\n    true,\n    input.name <> 'production',\n    true,\n    app_versions.id,\n    params.owner_org\n  FROM input\n  CROSS JOIN params\n  INNER JOIN public.app_versions\n    ON app_versions.app_id = params.app_id\n    AND app_versions.name = input.version_name\n  ON CONFLICT DO NOTHING\n  RETURNING id, name\n)\nSELECT\n  channels.id,\n  channels.name,\n  (\n    channels.created_by = params.user_id\n    AND channels.owner_org = params.owner_org\n    AND channels.public = input.public\n    AND channels.disable_auto_update_under_native IS TRUE\n    AND channels.disable_auto_update = 'major'::public.disable_update\n    AND channels.ios IS TRUE\n    AND channels.android IS TRUE\n    AND channels.electron IS TRUE\n    AND channels.allow_device_self_set = input.allow_device_self_set\n    AND channels.allow_emulator IS TRUE\n    AND channels.allow_device IS TRUE\n    AND channels.allow_dev = (input.name <> 'production')\n    AND channels.allow_prod IS TRUE\n    AND app_versions.name = input.version_name\n  ) AS is_demo_shape\nFROM input\nCROSS JOIN params\nINNER JOIN public.channels\n  ON channels.app_id = params.app_id\n  AND channels.name = input.name\nINNER JOIN public.app_versions\n  ON app_versions.id = channels.version\nORDER BY input.name",
  order: ["channelRows","userId","appId","ownerOrg"],
  marks: [[30,32],[61,63],[86,88],[110,112]],
  inputs: {"channelRows":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false},"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","int8"],["name","text"],["is_demo_shape","bool"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "name": v[1], "is_demo_shape": v[2] }),
  jsonWriter: reylo.jsonWriter,
  source: "supabase/functions/_backend/public/app_queries/app/seed_demo_channels.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ channelRows: JsonInput; userId: string; appId: string; ownerOrg: string }, { id: bigint; name: string; is_demo_shape: boolean | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": seedDemoChannels.StandardQuery;
};
export declare namespace seedDemoChannels {
  type Params = { channelRows: JsonInput; userId: string; appId: string; ownerOrg: string };
  type Row = { id: bigint; name: string; is_demo_shape: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "name"; decode(value: string): string }, { readonly name: "is_demo_shape"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * INSERT INTO public.daily_bandwidth (app_id, date, bandwidth)
 * SELECT :appId::text, date, bandwidth
 * FROM jsonb_to_recordset(:dailyBandwidthRows::jsonb) AS daily_data(date date, bandwidth bigint)
 * ON CONFLICT (app_id, date) DO NOTHING
 * ```
 */
export const seedDemoDailyBandwidth = reylo.definePostgresQuery({
  sql: "INSERT INTO public.daily_bandwidth (app_id, date, bandwidth)\nSELECT :appId::text, date, bandwidth\nFROM jsonb_to_recordset(:dailyBandwidthRows::jsonb) AS daily_data(date date, bandwidth bigint)\nON CONFLICT (app_id, date) DO NOTHING\n",
  params: ["appId","dailyBandwidthRows"],
  cardinality: "none",
  text: "INSERT INTO public.daily_bandwidth (app_id, date, bandwidth)\nSELECT $1::text, date, bandwidth\nFROM jsonb_to_recordset($2::jsonb) AS daily_data(date date, bandwidth bigint)\nON CONFLICT (app_id, date) DO NOTHING",
  order: ["appId","dailyBandwidthRows"],
  marks: [[68,70],[118,120]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"dailyBandwidthRows":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false}},
  columns: [],
  jsonWriter: reylo.jsonWriter,
  source: "supabase/functions/_backend/public/app_queries/app/seed_demo_daily_bandwidth.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; dailyBandwidthRows: JsonInput }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": seedDemoDailyBandwidth.StandardQuery;
};
export declare namespace seedDemoDailyBandwidth {
  type Params = { appId: string; dailyBandwidthRows: JsonInput };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * INSERT INTO public.daily_mau (app_id, date, mau)
 * SELECT :appId::text, date, mau
 * FROM jsonb_to_recordset(:dailyMauRows::jsonb) AS daily_data(date date, mau bigint)
 * ON CONFLICT (app_id, date) DO NOTHING
 * ```
 */
export const seedDemoDailyMau = reylo.definePostgresQuery({
  sql: "INSERT INTO public.daily_mau (app_id, date, mau)\nSELECT :appId::text, date, mau\nFROM jsonb_to_recordset(:dailyMauRows::jsonb) AS daily_data(date date, mau bigint)\nON CONFLICT (app_id, date) DO NOTHING\n",
  params: ["appId","dailyMauRows"],
  cardinality: "none",
  text: "INSERT INTO public.daily_mau (app_id, date, mau)\nSELECT $1::text, date, mau\nFROM jsonb_to_recordset($2::jsonb) AS daily_data(date date, mau bigint)\nON CONFLICT (app_id, date) DO NOTHING",
  order: ["appId","dailyMauRows"],
  marks: [[56,58],[100,102]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"dailyMauRows":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false}},
  columns: [],
  jsonWriter: reylo.jsonWriter,
  source: "supabase/functions/_backend/public/app_queries/app/seed_demo_daily_mau.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; dailyMauRows: JsonInput }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": seedDemoDailyMau.StandardQuery;
};
export declare namespace seedDemoDailyMau {
  type Params = { appId: string; dailyMauRows: JsonInput };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * INSERT INTO public.daily_storage_hourly (app_id, owner_org, cycle_start, date, storage_byte_hours)
 * SELECT :appId::text, :ownerOrg::uuid, date, date, storage_byte_hours
 * FROM jsonb_to_recordset(:dailyStorageRows::jsonb) AS daily_data(date date, storage_byte_hours double precision)
 * ON CONFLICT DO NOTHING
 * ```
 */
export const seedDemoDailyStorageHourly = reylo.definePostgresQuery({
  sql: "INSERT INTO public.daily_storage_hourly (app_id, owner_org, cycle_start, date, storage_byte_hours)\nSELECT :appId::text, :ownerOrg::uuid, date, date, storage_byte_hours\nFROM jsonb_to_recordset(:dailyStorageRows::jsonb) AS daily_data(date date, storage_byte_hours double precision)\nON CONFLICT DO NOTHING\n",
  params: ["appId","ownerOrg","dailyStorageRows"],
  cardinality: "none",
  text: "INSERT INTO public.daily_storage_hourly (app_id, owner_org, cycle_start, date, storage_byte_hours)\nSELECT $1::text, $2::uuid, date, date, storage_byte_hours\nFROM jsonb_to_recordset($3::jsonb) AS daily_data(date date, storage_byte_hours double precision)\nON CONFLICT DO NOTHING",
  order: ["appId","ownerOrg","dailyStorageRows"],
  marks: [[106,108],[116,118],[181,183]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"dailyStorageRows":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false}},
  columns: [],
  jsonWriter: reylo.jsonWriter,
  source: "supabase/functions/_backend/public/app_queries/app/seed_demo_daily_storage_hourly.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; ownerOrg: string; dailyStorageRows: JsonInput }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": seedDemoDailyStorageHourly.StandardQuery;
};
export declare namespace seedDemoDailyStorageHourly {
  type Params = { appId: string; ownerOrg: string; dailyStorageRows: JsonInput };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * WITH params AS (
 *   SELECT
 *     :dailyVersionRows::jsonb AS daily_version_rows,
 *     :appId::text AS app_id
 * ),
 * input AS (
 *   SELECT daily_data.*
 *   FROM params,
 *   jsonb_to_recordset(params.daily_version_rows) AS daily_data(
 *     date date,
 *     version_name text,
 *     get bigint,
 *     install bigint,
 *     fail bigint,
 *     uninstall bigint
 *   )
 * )
 * INSERT INTO public.daily_version (
 *   app_id,
 *   date,
 *   version_id,
 *   version_name,
 *   get,
 *   install,
 *   fail,
 *   uninstall
 * )
 * SELECT
 *   params.app_id,
 *   input.date,
 *   app_versions.id,
 *   input.version_name,
 *   input.get,
 *   input.install,
 *   input.fail,
 *   input.uninstall
 * FROM input
 * CROSS JOIN params
 * INNER JOIN public.app_versions
 *   ON app_versions.app_id = params.app_id
 *   AND app_versions.name = input.version_name
 * ON CONFLICT (app_id, date, version_name) DO NOTHING
 * ```
 */
export const seedDemoDailyVersion = reylo.definePostgresQuery({
  sql: "WITH params AS (\n  SELECT\n    :dailyVersionRows::jsonb AS daily_version_rows,\n    :appId::text AS app_id\n),\ninput AS (\n  SELECT daily_data.*\n  FROM params,\n  jsonb_to_recordset(params.daily_version_rows) AS daily_data(\n    date date,\n    version_name text,\n    get bigint,\n    install bigint,\n    fail bigint,\n    uninstall bigint\n  )\n)\nINSERT INTO public.daily_version (\n  app_id,\n  date,\n  version_id,\n  version_name,\n  get,\n  install,\n  fail,\n  uninstall\n)\nSELECT\n  params.app_id,\n  input.date,\n  app_versions.id,\n  input.version_name,\n  input.get,\n  input.install,\n  input.fail,\n  input.uninstall\nFROM input\nCROSS JOIN params\nINNER JOIN public.app_versions\n  ON app_versions.app_id = params.app_id\n  AND app_versions.name = input.version_name\nON CONFLICT (app_id, date, version_name) DO NOTHING\n",
  params: ["dailyVersionRows","appId"],
  cardinality: "none",
  text: "WITH params AS (\n  SELECT\n    $1::jsonb AS daily_version_rows,\n    $2::text AS app_id\n),\ninput AS (\n  SELECT daily_data.*\n  FROM params,\n  jsonb_to_recordset(params.daily_version_rows) AS daily_data(\n    date date,\n    version_name text,\n    get bigint,\n    install bigint,\n    fail bigint,\n    uninstall bigint\n  )\n)\nINSERT INTO public.daily_version (\n  app_id,\n  date,\n  version_id,\n  version_name,\n  get,\n  install,\n  fail,\n  uninstall\n)\nSELECT\n  params.app_id,\n  input.date,\n  app_versions.id,\n  input.version_name,\n  input.get,\n  input.install,\n  input.fail,\n  input.uninstall\nFROM input\nCROSS JOIN params\nINNER JOIN public.app_versions\n  ON app_versions.app_id = params.app_id\n  AND app_versions.name = input.version_name\nON CONFLICT (app_id, date, version_name) DO NOTHING",
  order: ["dailyVersionRows","appId"],
  marks: [[30,32],[67,69]],
  inputs: {"dailyVersionRows":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  jsonWriter: reylo.jsonWriter,
  source: "supabase/functions/_backend/public/app_queries/app/seed_demo_daily_version.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ dailyVersionRows: JsonInput; appId: string }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": seedDemoDailyVersion.StandardQuery;
};
export declare namespace seedDemoDailyVersion {
  type Params = { dailyVersionRows: JsonInput; appId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * INSERT INTO public.delta_files AS df (app_id, s3_path, file_name, file_hash, file_size, path_key, entry_key)
 * SELECT DISTINCT ON (input.entry_key)
 *   input.app_id, input.s3_path, input.file_name, input.file_hash, input.file_size, input.path_key, input.entry_key
 * FROM (
 *   SELECT
 *     app_versions.id AS version_id,
 *     app_versions.app_id,
 *     entry.ord,
 *     data.file_name,
 *     data.s3_path,
 *     data.file_hash,
 *     COALESCE(data.file_size, 0) AS file_size,
 *     public.delta_path_key(data.s3_path) AS path_key,
 *     public.delta_entry_key(data.s3_path, data.file_name, data.file_hash) AS entry_key
 *   FROM jsonb_array_elements(:manifestRows::jsonb) WITH ORDINALITY AS entry(value, ord)
 *   CROSS JOIN LATERAL jsonb_to_record(entry.value) AS data(
 *     version_name text,
 *     file_name text,
 *     s3_path text,
 *     file_hash text,
 *     file_size bigint
 *   )
 *   INNER JOIN public.app_versions
 *     ON app_versions.app_id = :appId::text
 *     AND app_versions.name = data.version_name
 * ) AS input
 * ORDER BY input.entry_key, input.file_size DESC
 * ON CONFLICT (entry_key) DO UPDATE SET file_size = EXCLUDED.file_size
 * WHERE df.file_size = 0 AND EXCLUDED.file_size > 0
 * ```
 */
export const seedDemoDeltaFiles = reylo.definePostgresQuery({
  sql: "INSERT INTO public.delta_files AS df (app_id, s3_path, file_name, file_hash, file_size, path_key, entry_key)\nSELECT DISTINCT ON (input.entry_key)\n  input.app_id, input.s3_path, input.file_name, input.file_hash, input.file_size, input.path_key, input.entry_key\nFROM (\n  SELECT\n    app_versions.id AS version_id,\n    app_versions.app_id,\n    entry.ord,\n    data.file_name,\n    data.s3_path,\n    data.file_hash,\n    COALESCE(data.file_size, 0) AS file_size,\n    public.delta_path_key(data.s3_path) AS path_key,\n    public.delta_entry_key(data.s3_path, data.file_name, data.file_hash) AS entry_key\n  FROM jsonb_array_elements(:manifestRows::jsonb) WITH ORDINALITY AS entry(value, ord)\n  CROSS JOIN LATERAL jsonb_to_record(entry.value) AS data(\n    version_name text,\n    file_name text,\n    s3_path text,\n    file_hash text,\n    file_size bigint\n  )\n  INNER JOIN public.app_versions\n    ON app_versions.app_id = :appId::text\n    AND app_versions.name = data.version_name\n) AS input\nORDER BY input.entry_key, input.file_size DESC\nON CONFLICT (entry_key) DO UPDATE SET file_size = EXCLUDED.file_size\nWHERE df.file_size = 0 AND EXCLUDED.file_size > 0\n",
  params: ["manifestRows","appId"],
  cardinality: "none",
  text: "INSERT INTO public.delta_files AS df (app_id, s3_path, file_name, file_hash, file_size, path_key, entry_key)\nSELECT DISTINCT ON (input.entry_key)\n  input.app_id, input.s3_path, input.file_name, input.file_hash, input.file_size, input.path_key, input.entry_key\nFROM (\n  SELECT\n    app_versions.id AS version_id,\n    app_versions.app_id,\n    entry.ord,\n    data.file_name,\n    data.s3_path,\n    data.file_hash,\n    COALESCE(data.file_size, 0) AS file_size,\n    public.delta_path_key(data.s3_path) AS path_key,\n    public.delta_entry_key(data.s3_path, data.file_name, data.file_hash) AS entry_key\n  FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS entry(value, ord)\n  CROSS JOIN LATERAL jsonb_to_record(entry.value) AS data(\n    version_name text,\n    file_name text,\n    s3_path text,\n    file_hash text,\n    file_size bigint\n  )\n  INNER JOIN public.app_versions\n    ON app_versions.app_id = $2::text\n    AND app_versions.name = data.version_name\n) AS input\nORDER BY input.entry_key, input.file_size DESC\nON CONFLICT (entry_key) DO UPDATE SET file_size = EXCLUDED.file_size\nWHERE df.file_size = 0 AND EXCLUDED.file_size > 0",
  order: ["manifestRows","appId"],
  marks: [[622,624],[897,899]],
  inputs: {"manifestRows":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  jsonWriter: reylo.jsonWriter,
  source: "supabase/functions/_backend/public/app_queries/app/seed_demo_delta_files.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ manifestRows: JsonInput; appId: string }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": seedDemoDeltaFiles.StandardQuery;
};
export declare namespace seedDemoDeltaFiles {
  type Params = { manifestRows: JsonInput; appId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * WITH params AS (
 *   SELECT
 *     :deployRows::jsonb AS deploy_rows,
 *     :appId::text AS app_id,
 *     :userId::uuid AS user_id,
 *     :ownerOrg::uuid AS owner_org
 * ),
 * input AS (
 *   SELECT deploy_data.*
 *   FROM params,
 *   jsonb_to_recordset(params.deploy_rows) AS deploy_data(
 *     channel_name text,
 *     version_name text,
 *     created_at timestamptz,
 *     deployed_at timestamptz
 *   )
 * )
 * INSERT INTO public.deploy_history (
 *   app_id,
 *   channel_id,
 *   version_id,
 *   created_by,
 *   owner_org,
 *   created_at,
 *   deployed_at
 * )
 * SELECT
 *   params.app_id,
 *   channels.id,
 *   app_versions.id,
 *   params.user_id,
 *   params.owner_org,
 *   input.created_at,
 *   input.deployed_at
 * FROM input
 * CROSS JOIN params
 * INNER JOIN public.channels
 *   ON channels.app_id = params.app_id
 *   AND channels.name = input.channel_name
 * INNER JOIN public.app_versions
 *   ON app_versions.app_id = params.app_id
 *   AND app_versions.name = input.version_name
 * RETURNING id
 * ```
 */
export const seedDemoDeployHistory = reylo.definePostgresQuery({
  sql: "WITH params AS (\n  SELECT\n    :deployRows::jsonb AS deploy_rows,\n    :appId::text AS app_id,\n    :userId::uuid AS user_id,\n    :ownerOrg::uuid AS owner_org\n),\ninput AS (\n  SELECT deploy_data.*\n  FROM params,\n  jsonb_to_recordset(params.deploy_rows) AS deploy_data(\n    channel_name text,\n    version_name text,\n    created_at timestamptz,\n    deployed_at timestamptz\n  )\n)\nINSERT INTO public.deploy_history (\n  app_id,\n  channel_id,\n  version_id,\n  created_by,\n  owner_org,\n  created_at,\n  deployed_at\n)\nSELECT\n  params.app_id,\n  channels.id,\n  app_versions.id,\n  params.user_id,\n  params.owner_org,\n  input.created_at,\n  input.deployed_at\nFROM input\nCROSS JOIN params\nINNER JOIN public.channels\n  ON channels.app_id = params.app_id\n  AND channels.name = input.channel_name\nINNER JOIN public.app_versions\n  ON app_versions.app_id = params.app_id\n  AND app_versions.name = input.version_name\nRETURNING id\n",
  params: ["deployRows","appId","userId","ownerOrg"],
  cardinality: "many",
  text: "WITH params AS (\n  SELECT\n    $1::jsonb AS deploy_rows,\n    $2::text AS app_id,\n    $3::uuid AS user_id,\n    $4::uuid AS owner_org\n),\ninput AS (\n  SELECT deploy_data.*\n  FROM params,\n  jsonb_to_recordset(params.deploy_rows) AS deploy_data(\n    channel_name text,\n    version_name text,\n    created_at timestamptz,\n    deployed_at timestamptz\n  )\n)\nINSERT INTO public.deploy_history (\n  app_id,\n  channel_id,\n  version_id,\n  created_by,\n  owner_org,\n  created_at,\n  deployed_at\n)\nSELECT\n  params.app_id,\n  channels.id,\n  app_versions.id,\n  params.user_id,\n  params.owner_org,\n  input.created_at,\n  input.deployed_at\nFROM input\nCROSS JOIN params\nINNER JOIN public.channels\n  ON channels.app_id = params.app_id\n  AND channels.name = input.channel_name\nINNER JOIN public.app_versions\n  ON app_versions.app_id = params.app_id\n  AND app_versions.name = input.version_name\nRETURNING id",
  order: ["deployRows","appId","userId","ownerOrg"],
  marks: [[30,32],[60,62],[84,86],[109,111]],
  inputs: {"deployRows":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0] }),
  jsonWriter: reylo.jsonWriter,
  source: "supabase/functions/_backend/public/app_queries/app/seed_demo_deploy_history.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ deployRows: JsonInput; appId: string; userId: string; ownerOrg: string }, { id: bigint }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": seedDemoDeployHistory.StandardQuery;
};
export declare namespace seedDemoDeployHistory {
  type Params = { deployRows: JsonInput; appId: string; userId: string; ownerOrg: string };
  type Row = { id: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * WITH params AS (
 *   SELECT
 *     :deviceRows::jsonb AS device_rows,
 *     :appId::text AS app_id
 * ),
 * input AS (
 *   SELECT device_data.*
 *   FROM params,
 *   jsonb_to_recordset(params.device_rows) AS device_data(
 *     device_id text,
 *     platform text,
 *     plugin_version text,
 *     version_name text,
 *     version_build text,
 *     os_version text,
 *     is_emulator boolean,
 *     is_prod boolean,
 *     updated_at timestamptz
 *   )
 * )
 * INSERT INTO public.devices (
 *   app_id,
 *   device_id,
 *   platform,
 *   plugin_version,
 *   version,
 *   version_name,
 *   version_build,
 *   os_version,
 *   is_emulator,
 *   is_prod,
 *   updated_at
 * )
 * SELECT
 *   params.app_id,
 *   input.device_id,
 *   input.platform::public.platform_os,
 *   input.plugin_version,
 *   app_versions.id,
 *   input.version_name,
 *   input.version_build,
 *   input.os_version,
 *   input.is_emulator,
 *   input.is_prod,
 *   input.updated_at
 * FROM input
 * CROSS JOIN params
 * INNER JOIN public.app_versions
 *   ON app_versions.app_id = params.app_id
 *   AND app_versions.name = input.version_name
 * RETURNING id
 * ```
 */
export const seedDemoDevices = reylo.definePostgresQuery({
  sql: "WITH params AS (\n  SELECT\n    :deviceRows::jsonb AS device_rows,\n    :appId::text AS app_id\n),\ninput AS (\n  SELECT device_data.*\n  FROM params,\n  jsonb_to_recordset(params.device_rows) AS device_data(\n    device_id text,\n    platform text,\n    plugin_version text,\n    version_name text,\n    version_build text,\n    os_version text,\n    is_emulator boolean,\n    is_prod boolean,\n    updated_at timestamptz\n  )\n)\nINSERT INTO public.devices (\n  app_id,\n  device_id,\n  platform,\n  plugin_version,\n  version,\n  version_name,\n  version_build,\n  os_version,\n  is_emulator,\n  is_prod,\n  updated_at\n)\nSELECT\n  params.app_id,\n  input.device_id,\n  input.platform::public.platform_os,\n  input.plugin_version,\n  app_versions.id,\n  input.version_name,\n  input.version_build,\n  input.os_version,\n  input.is_emulator,\n  input.is_prod,\n  input.updated_at\nFROM input\nCROSS JOIN params\nINNER JOIN public.app_versions\n  ON app_versions.app_id = params.app_id\n  AND app_versions.name = input.version_name\nRETURNING id\n",
  params: ["deviceRows","appId"],
  cardinality: "many",
  text: "WITH params AS (\n  SELECT\n    $1::jsonb AS device_rows,\n    $2::text AS app_id\n),\ninput AS (\n  SELECT device_data.*\n  FROM params,\n  jsonb_to_recordset(params.device_rows) AS device_data(\n    device_id text,\n    platform text,\n    plugin_version text,\n    version_name text,\n    version_build text,\n    os_version text,\n    is_emulator boolean,\n    is_prod boolean,\n    updated_at timestamptz\n  )\n)\nINSERT INTO public.devices (\n  app_id,\n  device_id,\n  platform,\n  plugin_version,\n  version,\n  version_name,\n  version_build,\n  os_version,\n  is_emulator,\n  is_prod,\n  updated_at\n)\nSELECT\n  params.app_id,\n  input.device_id,\n  input.platform::public.platform_os,\n  input.plugin_version,\n  app_versions.id,\n  input.version_name,\n  input.version_build,\n  input.os_version,\n  input.is_emulator,\n  input.is_prod,\n  input.updated_at\nFROM input\nCROSS JOIN params\nINNER JOIN public.app_versions\n  ON app_versions.app_id = params.app_id\n  AND app_versions.name = input.version_name\nRETURNING id",
  order: ["deviceRows","appId"],
  marks: [[30,32],[60,62]],
  inputs: {"deviceRows":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0] }),
  jsonWriter: reylo.jsonWriter,
  source: "supabase/functions/_backend/public/app_queries/app/seed_demo_devices.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ deviceRows: JsonInput; appId: string }, { id: bigint }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": seedDemoDevices.StandardQuery;
};
export declare namespace seedDemoDevices {
  type Params = { deviceRows: JsonInput; appId: string };
  type Row = { id: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * INSERT INTO public.version_files (app_version_id, file_ids)
 * SELECT input.version_id, array_agg(df.id ORDER BY input.ord)
 * FROM (
 *   SELECT
 *     app_versions.id AS version_id,
 *     app_versions.app_id,
 *     entry.ord,
 *     data.file_name,
 *     data.s3_path,
 *     data.file_hash,
 *     COALESCE(data.file_size, 0) AS file_size,
 *     public.delta_path_key(data.s3_path) AS path_key,
 *     public.delta_entry_key(data.s3_path, data.file_name, data.file_hash) AS entry_key
 *   FROM jsonb_array_elements(:manifestRows::jsonb) WITH ORDINALITY AS entry(value, ord)
 *   CROSS JOIN LATERAL jsonb_to_record(entry.value) AS data(
 *     version_name text,
 *     file_name text,
 *     s3_path text,
 *     file_hash text,
 *     file_size bigint
 *   )
 *   INNER JOIN public.app_versions
 *     ON app_versions.app_id = :appId::text
 *     AND app_versions.name = data.version_name
 * ) AS input
 * INNER JOIN public.delta_files AS df ON df.entry_key = input.entry_key
 * GROUP BY input.version_id
 * ON CONFLICT (app_version_id) DO UPDATE SET file_ids = EXCLUDED.file_ids
 * ```
 */
export const seedDemoVersionFiles = reylo.definePostgresQuery({
  sql: "INSERT INTO public.version_files (app_version_id, file_ids)\nSELECT input.version_id, array_agg(df.id ORDER BY input.ord)\nFROM (\n  SELECT\n    app_versions.id AS version_id,\n    app_versions.app_id,\n    entry.ord,\n    data.file_name,\n    data.s3_path,\n    data.file_hash,\n    COALESCE(data.file_size, 0) AS file_size,\n    public.delta_path_key(data.s3_path) AS path_key,\n    public.delta_entry_key(data.s3_path, data.file_name, data.file_hash) AS entry_key\n  FROM jsonb_array_elements(:manifestRows::jsonb) WITH ORDINALITY AS entry(value, ord)\n  CROSS JOIN LATERAL jsonb_to_record(entry.value) AS data(\n    version_name text,\n    file_name text,\n    s3_path text,\n    file_hash text,\n    file_size bigint\n  )\n  INNER JOIN public.app_versions\n    ON app_versions.app_id = :appId::text\n    AND app_versions.name = data.version_name\n) AS input\nINNER JOIN public.delta_files AS df ON df.entry_key = input.entry_key\nGROUP BY input.version_id\nON CONFLICT (app_version_id) DO UPDATE SET file_ids = EXCLUDED.file_ids\n",
  params: ["manifestRows","appId"],
  cardinality: "none",
  text: "INSERT INTO public.version_files (app_version_id, file_ids)\nSELECT input.version_id, array_agg(df.id ORDER BY input.ord)\nFROM (\n  SELECT\n    app_versions.id AS version_id,\n    app_versions.app_id,\n    entry.ord,\n    data.file_name,\n    data.s3_path,\n    data.file_hash,\n    COALESCE(data.file_size, 0) AS file_size,\n    public.delta_path_key(data.s3_path) AS path_key,\n    public.delta_entry_key(data.s3_path, data.file_name, data.file_hash) AS entry_key\n  FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS entry(value, ord)\n  CROSS JOIN LATERAL jsonb_to_record(entry.value) AS data(\n    version_name text,\n    file_name text,\n    s3_path text,\n    file_hash text,\n    file_size bigint\n  )\n  INNER JOIN public.app_versions\n    ON app_versions.app_id = $2::text\n    AND app_versions.name = data.version_name\n) AS input\nINNER JOIN public.delta_files AS df ON df.entry_key = input.entry_key\nGROUP BY input.version_id\nON CONFLICT (app_version_id) DO UPDATE SET file_ids = EXCLUDED.file_ids",
  order: ["manifestRows","appId"],
  marks: [[483,485],[758,760]],
  inputs: {"manifestRows":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  jsonWriter: reylo.jsonWriter,
  source: "supabase/functions/_backend/public/app_queries/app/seed_demo_version_files.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ manifestRows: JsonInput; appId: string }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": seedDemoVersionFiles.StandardQuery;
};
export declare namespace seedDemoVersionFiles {
  type Params = { manifestRows: JsonInput; appId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * SELECT set_config('request.headers', :headersJson, true)
 * ```
 */
export const setRequestHeadersConfig = reylo.definePostgresQuery({
  sql: "SELECT set_config('request.headers', :headersJson, true)\n",
  params: ["headersJson"],
  cardinality: "one",
  value: true,
  text: "SELECT set_config('request.headers', $1, true)",
  order: ["headersJson"],
  marks: [[37,39]],
  inputs: {"headersJson":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["set_config","text"]],
  row: (v) => ({ "set_config": v[0] }),
  source: "supabase/functions/_backend/public/app_queries/bundle/set_request_headers_config.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ headersJson: string }, string | null, "one", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": setRequestHeadersConfig.StandardQuery;
};
export declare namespace setRequestHeadersConfig {
  type Params = { headersJson: string };
  type Row = string | null;
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "set_config"; decode(value: string): string }] } }
}

/**
 * ```sql
 * UPDATE public.app_versions
 * SET deleted = true
 * WHERE id = :id::bigint
 * RETURNING id
 * ```
 */
export const softDeleteBundleById = reylo.definePostgresQuery({
  sql: "UPDATE public.app_versions\nSET deleted = true\nWHERE id = :id::bigint\nRETURNING id\n",
  params: ["id"],
  cardinality: "maybeOne",
  text: "UPDATE public.app_versions\nSET deleted = true\nWHERE id = $1::bigint\nRETURNING id",
  order: ["id"],
  marks: [[57,59]],
  inputs: {"id":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0] }),
  source: "supabase/functions/_backend/public/app_queries/bundle/soft_delete_bundle_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ id: number | bigint | string }, { id: bigint }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": softDeleteBundleById.StandardQuery;
};
export declare namespace softDeleteBundleById {
  type Params = { id: number | bigint | string };
  type Row = { id: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * UPDATE public.app_versions
 * SET deleted = true
 * WHERE id = ANY(:versionIds::bigint[])
 *   AND app_id = :appId
 *   AND owner_org = :ownerOrg::uuid
 *   AND deleted = false
 *   AND created_by_apikey_rbac_id = :apikeyRbacId::uuid
 * RETURNING id
 * ```
 */
export const softDeletePreviewBundles = reylo.definePostgresQuery({
  sql: "UPDATE public.app_versions\nSET deleted = true\nWHERE id = ANY(:versionIds::bigint[])\n  AND app_id = :appId\n  AND owner_org = :ownerOrg::uuid\n  AND deleted = false\n  AND created_by_apikey_rbac_id = :apikeyRbacId::uuid\nRETURNING id\n",
  params: ["versionIds","appId","ownerOrg","apikeyRbacId"],
  cardinality: "many",
  text: "UPDATE public.app_versions\nSET deleted = true\nWHERE id = ANY($1::bigint[])\n  AND app_id = $2\n  AND owner_org = $3::uuid\n  AND deleted = false\n  AND created_by_apikey_rbac_id = $4::uuid\nRETURNING id",
  order: ["versionIds","appId","ownerOrg","apikeyRbacId"],
  marks: [[61,63],[90,92],[111,113],[176,178]],
  inputs: {"versionIds":{"type":{"kind":"array","element":{"type":{"kind":"integer","bits":64,"label":"int8"},"nullable":true},"label":"_int8"},"kind":"int8[]","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"apikeyRbacId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0] }),
  source: "supabase/functions/_backend/public/app_queries/channel/soft_delete_preview_bundles.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ versionIds: (number | bigint | string)[]; appId: string; ownerOrg: string; apikeyRbacId: string }, { id: bigint }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": softDeletePreviewBundles.StandardQuery;
};
export declare namespace softDeletePreviewBundles {
  type Params = { versionIds: (number | bigint | string)[]; appId: string; ownerOrg: string; apikeyRbacId: string };
  type Row = { id: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * UPDATE public.app_ota_key_vault
 * SET revision = revision
 * WHERE app_id = :appId
 * RETURNING app_id, envelope, public_key, public_key_sha256, revision, created_at, updated_at
 * ```
 */
export const touchOtaKeyVaultCurrent = reylo.definePostgresQuery({
  sql: "UPDATE public.app_ota_key_vault\nSET revision = revision\nWHERE app_id = :appId\nRETURNING app_id, envelope, public_key, public_key_sha256, revision, created_at, updated_at\n",
  params: ["appId"],
  cardinality: "maybeOne",
  text: "UPDATE public.app_ota_key_vault\nSET revision = revision\nWHERE app_id = $1\nRETURNING app_id, envelope, public_key, public_key_sha256, revision, created_at, updated_at",
  order: ["appId"],
  marks: [[71,73]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["app_id","text"],["envelope","json"],["public_key","text"],["public_key_sha256","text"],["revision","int8"],["created_at","timestamptz"],["updated_at","timestamptz"]],
  readers: { int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "app_id": v[0], "envelope": v[1], "public_key": v[2], "public_key_sha256": v[3], "revision": v[4], "created_at": v[5], "updated_at": v[6] }),
  source: "supabase/functions/_backend/public/app_queries/app/touch_ota_key_vault_current.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, {
  app_id: string;
  /** Client-side AES-256-GCM envelope (PBKDF2-SHA256 key from the customer vault secret), AAD bound to app_id and public_key_sha256. */
  envelope: Json;
  public_key: string;
  /** SHA-256 of the PKCS#1 DER public key paired with the encrypted private key. */
  public_key_sha256: string;
  revision: bigint;
  created_at: string;
  updated_at: string;
}, "maybeOne", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "app_id" | "created_at" | "envelope" | "public_key" | "public_key_sha256" | "revision" | "updated_at"; table: "app_ota_key_vault" };
  "23503": { constraint: "app_ota_key_vault_app_id_fkey" | "app_ota_key_vault_created_by_fkey" | "app_ota_key_vault_updated_by_fkey"; table: "app_ota_key_vault" | "apps" | "users" };
  "23505": { constraint: "app_ota_key_vault_pkey"; table: "app_ota_key_vault" };
  "23514": { constraint: "app_ota_key_vault_envelope_size_check" | "app_ota_key_vault_fingerprint_check" | "app_ota_key_vault_revision_check"; table: "app_ota_key_vault" };
}>> & {
  readonly source: string;
  readonly "~standard": touchOtaKeyVaultCurrent.StandardQuery;
};
export declare namespace touchOtaKeyVaultCurrent {
  type Params = { appId: string };
  type Row = {
    app_id: string;
    /** Client-side AES-256-GCM envelope (PBKDF2-SHA256 key from the customer vault secret), AAD bound to app_id and public_key_sha256. */
    envelope: Json;
    public_key: string;
    /** SHA-256 of the PKCS#1 DER public key paired with the encrypted private key. */
    public_key_sha256: string;
    revision: bigint;
    created_at: string;
    updated_at: string;
  };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "app_id" | "created_at" | "envelope" | "public_key" | "public_key_sha256" | "revision" | "updated_at"; table: "app_ota_key_vault" };
    "23503": { constraint: "app_ota_key_vault_app_id_fkey" | "app_ota_key_vault_created_by_fkey" | "app_ota_key_vault_updated_by_fkey"; table: "app_ota_key_vault" | "apps" | "users" };
    "23505": { constraint: "app_ota_key_vault_pkey"; table: "app_ota_key_vault" };
    "23514": { constraint: "app_ota_key_vault_envelope_size_check" | "app_ota_key_vault_fingerprint_check" | "app_ota_key_vault_revision_check"; table: "app_ota_key_vault" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "envelope"; decode(value: string): Json }, { readonly name: "public_key"; decode(value: string): string }, { readonly name: "public_key_sha256"; decode(value: string): string }, { readonly name: "revision"; decode(value: string): bigint }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT public.track_onboarding_demo_data(:appId::text, :ownerOrg::uuid, :relationName::text, :rowKeys::text[], :seedId::uuid)
 * ```
 */
export const trackOnboardingDemoData = reylo.definePostgresQuery({
  sql: "SELECT public.track_onboarding_demo_data(:appId::text, :ownerOrg::uuid, :relationName::text, :rowKeys::text[], :seedId::uuid)\n",
  params: ["appId","ownerOrg","relationName","rowKeys","seedId"],
  cardinality: "one",
  value: true,
  text: "SELECT public.track_onboarding_demo_data($1::text, $2::uuid, $3::text, $4::text[], $5::uuid)",
  order: ["appId","ownerOrg","relationName","rowKeys","seedId"],
  marks: [[41,43],[51,53],[61,63],[71,73],[83,85]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"relationName":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"rowKeys":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"seedId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["track_onboarding_demo_data","text"]],
  row: (v) => ({ "track_onboarding_demo_data": v[0] }),
  source: "supabase/functions/_backend/public/app_queries/app/track_onboarding_demo_data.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; ownerOrg: string; relationName: string; rowKeys: string[]; seedId: string }, string | null, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": trackOnboardingDemoData.StandardQuery;
};
export declare namespace trackOnboardingDemoData {
  type Params = { appId: string; ownerOrg: string; relationName: string; rowKeys: string[]; seedId: string };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "track_onboarding_demo_data"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT public.try_complete_pending_onboarding_if_setup_done(:appId) AS completed
 * ```
 */
export const tryCompletePendingOnboarding = reylo.definePostgresQuery({
  sql: "SELECT public.try_complete_pending_onboarding_if_setup_done(:appId) AS completed\n",
  params: ["appId"],
  cardinality: "one",
  text: "SELECT public.try_complete_pending_onboarding_if_setup_done($1) AS completed",
  order: ["appId"],
  marks: [[60,62]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false}},
  columns: [["completed","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "completed": v[0] }),
  source: "supabase/functions/_backend/public/app_queries/app/try_complete_pending_onboarding.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, { completed: boolean | null }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": tryCompletePendingOnboarding.StandardQuery;
};
export declare namespace tryCompletePendingOnboarding {
  type Params = { appId: string };
  type Row = { completed: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "completed"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * UPDATE public.apps
 * SET onboarding = :onboarding::jsonb,
 *     updated_at = now()
 * WHERE app_id = :appId
 * RETURNING *
 * ```
 */
export const updateAppOnboarding = reylo.definePostgresQuery({
  sql: "UPDATE public.apps\nSET onboarding = :onboarding::jsonb,\n    updated_at = now()\nWHERE app_id = :appId\nRETURNING *\n",
  params: ["onboarding","appId"],
  cardinality: "maybeOne",
  text: "UPDATE public.apps\nSET onboarding = $1::jsonb,\n    updated_at = now()\nWHERE app_id = $2\nRETURNING *",
  order: ["onboarding","appId"],
  marks: [[36,38],[85,87]],
  inputs: {"onboarding":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["created_at","timestamptz"],["app_id","text"],["icon_url","text"],["user_id","text"],["name","text"],["last_version","text"],["updated_at","timestamptz"],["id","text"],["retention","int8"],["owner_org","text"],["default_upload_channel","text"],["transfer_history","json[]"],["channel_device_count","int8"],["manifest_bundle_count","int8"],["expose_metadata","bool"],["allow_preview","bool"],["allow_device_custom_id","bool"],["need_onboarding","bool"],["existing_app","bool"],["ios_store_url","text"],["android_store_url","text"],["build_timeout_seconds","int8"],["build_timeout_updated_at","timestamptz"],["block_provider_infra_requests","bool"],["rollout_channel_count","int8"],["rollout_paused_version_names","text[]"],["created_from_onboarding","bool"],["onboarding_completed_at","timestamptz"],["onboarding","json"],["device_data_collection","json"],["bundle_incompatible_alert","text"],["serving_regions","text[]"],["serving_region_mode","text"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "created_at": v[0], "app_id": v[1], "icon_url": v[2], "user_id": v[3], "name": v[4], "last_version": v[5], "updated_at": v[6], "id": v[7], "retention": v[8], "owner_org": v[9], "default_upload_channel": v[10], "transfer_history": v[11], "channel_device_count": v[12], "manifest_bundle_count": v[13], "expose_metadata": v[14], "allow_preview": v[15], "allow_device_custom_id": v[16], "need_onboarding": v[17], "existing_app": v[18], "ios_store_url": v[19], "android_store_url": v[20], "build_timeout_seconds": v[21], "build_timeout_updated_at": v[22], "block_provider_infra_requests": v[23], "rollout_channel_count": v[24], "rollout_paused_version_names": v[25], "created_from_onboarding": v[26], "onboarding_completed_at": v[27], "onboarding": v[28], "device_data_collection": v[29], "bundle_incompatible_alert": v[30], "serving_regions": v[31], "serving_region_mode": v[32] }),
  jsonWriter: reylo.jsonWriter,
  dimensions: reylo.arrayDimensions,
  source: "supabase/functions/_backend/public/app_queries/app/update_app_onboarding.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{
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
}, {
  created_at: string | null;
  app_id: string;
  icon_url: string;
  user_id: string | null;
  name: string | null;
  last_version: string | null;
  updated_at: string | null;
  /** UUID scope id for RBAC (app-level roles reference this id). */
  id: string | null;
  retention: bigint;
  owner_org: string;
  default_upload_channel: string;
  transfer_history: Json[] | null;
  channel_device_count: bigint;
  manifest_bundle_count: bigint;
  /** When true, bundle link and comment metadata are exposed to the plugin in update responses */
  expose_metadata: boolean;
  /** When true, bundle preview is enabled for this app */
  allow_preview: boolean;
  /** When true, devices can persist custom_id via unauthenticated /stats telemetry. When false, custom_id is ignored and a customIdBlocked stat is emitted. */
  allow_device_custom_id: boolean;
  /** True while the app is in the guided onboarding flow and may contain temporary onboarding/demo data. */
  need_onboarding: boolean;
  /** True when the customer already has an existing mobile app and the CLI should not scaffold a fresh Capacitor app during onboarding. */
  existing_app: boolean;
  /** Optional App Store URL collected during onboarding to prefill metadata for existing apps. */
  ios_store_url: string | null;
  /** Optional Google Play URL collected during onboarding to prefill metadata for existing apps. */
  android_store_url: string | null;
  /** Maximum native cloud build runtime in seconds before the job is cancelled and billable time is capped. */
  build_timeout_seconds: bigint;
  /** Timestamp when the native cloud build timeout setting last changed. */
  build_timeout_updated_at: string;
  /** When true, /updates, /stats, and /channel_self block known Google/Apple infrastructure IPs. Existing apps default to false; newly created apps default to true. */
  block_provider_infra_requests: boolean;
  rollout_channel_count: bigint;
  rollout_paused_version_names: (string | null)[];
  /** True when the app was created from the guided CLI onboarding flow. */
  created_from_onboarding: boolean;
  /** Timestamp when the guided onboarding flow was completed for this app. */
  onboarding_completed_at: string | null;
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
  /** Per-app flags for optional device telemetry persisted to stats/devices. Update routing may still use request fields when a flag is false. Missing keys default to true. */
  device_data_collection: Json;
  /** Default sends incompatible bundle alerts for default download channels. All includes every channel unless overridden. */
  bundle_incompatible_alert: "default" | "all";
  /** Requested regional plugin metadata reads. Activated by strongly consistent serving-policy publication. Does not restrict global replication or bundle storage. */
  serving_regions: (string | null)[];
  /** route accepts all ingress regions; block rejects trusted ingress outside serving_regions. Requested settings remain pending until published. */
  serving_region_mode: "route" | "block";
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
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
  type Row = {
    created_at: string | null;
    app_id: string;
    icon_url: string;
    user_id: string | null;
    name: string | null;
    last_version: string | null;
    updated_at: string | null;
    /** UUID scope id for RBAC (app-level roles reference this id). */
    id: string | null;
    retention: bigint;
    owner_org: string;
    default_upload_channel: string;
    transfer_history: Json[] | null;
    channel_device_count: bigint;
    manifest_bundle_count: bigint;
    /** When true, bundle link and comment metadata are exposed to the plugin in update responses */
    expose_metadata: boolean;
    /** When true, bundle preview is enabled for this app */
    allow_preview: boolean;
    /** When true, devices can persist custom_id via unauthenticated /stats telemetry. When false, custom_id is ignored and a customIdBlocked stat is emitted. */
    allow_device_custom_id: boolean;
    /** True while the app is in the guided onboarding flow and may contain temporary onboarding/demo data. */
    need_onboarding: boolean;
    /** True when the customer already has an existing mobile app and the CLI should not scaffold a fresh Capacitor app during onboarding. */
    existing_app: boolean;
    /** Optional App Store URL collected during onboarding to prefill metadata for existing apps. */
    ios_store_url: string | null;
    /** Optional Google Play URL collected during onboarding to prefill metadata for existing apps. */
    android_store_url: string | null;
    /** Maximum native cloud build runtime in seconds before the job is cancelled and billable time is capped. */
    build_timeout_seconds: bigint;
    /** Timestamp when the native cloud build timeout setting last changed. */
    build_timeout_updated_at: string;
    /** When true, /updates, /stats, and /channel_self block known Google/Apple infrastructure IPs. Existing apps default to false; newly created apps default to true. */
    block_provider_infra_requests: boolean;
    rollout_channel_count: bigint;
    rollout_paused_version_names: (string | null)[];
    /** True when the app was created from the guided CLI onboarding flow. */
    created_from_onboarding: boolean;
    /** Timestamp when the guided onboarding flow was completed for this app. */
    onboarding_completed_at: string | null;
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
    /** Per-app flags for optional device telemetry persisted to stats/devices. Update routing may still use request fields when a flag is false. Missing keys default to true. */
    device_data_collection: Json;
    /** Default sends incompatible bundle alerts for default download channels. All includes every channel unless overridden. */
    bundle_incompatible_alert: "default" | "all";
    /** Requested regional plugin metadata reads. Activated by strongly consistent serving-policy publication. Does not restrict global replication or bundle storage. */
    serving_regions: (string | null)[];
    /** route accepts all ingress regions; block rejects trusted ingress outside serving_regions. Requested settings remain pending until published. */
    serving_region_mode: "route" | "block";
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "created_at"; decode(value: string): string }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "icon_url"; decode(value: string): string }, { readonly name: "user_id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "last_version"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "id"; decode(value: string): string }, { readonly name: "retention"; decode(value: string): bigint }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "default_upload_channel"; decode(value: string): string }, { readonly name: "transfer_history"; decode(value: string): Json[] }, { readonly name: "channel_device_count"; decode(value: string): bigint }, { readonly name: "manifest_bundle_count"; decode(value: string): bigint }, { readonly name: "expose_metadata"; decode(value: string): boolean }, { readonly name: "allow_preview"; decode(value: string): boolean }, { readonly name: "allow_device_custom_id"; decode(value: string): boolean }, { readonly name: "need_onboarding"; decode(value: string): boolean }, { readonly name: "existing_app"; decode(value: string): boolean }, { readonly name: "ios_store_url"; decode(value: string): string }, { readonly name: "android_store_url"; decode(value: string): string }, { readonly name: "build_timeout_seconds"; decode(value: string): bigint }, { readonly name: "build_timeout_updated_at"; decode(value: string): string }, { readonly name: "block_provider_infra_requests"; decode(value: string): boolean }, { readonly name: "rollout_channel_count"; decode(value: string): bigint }, { readonly name: "rollout_paused_version_names"; decode(value: string): (string | null)[] }, { readonly name: "created_from_onboarding"; decode(value: string): boolean }, { readonly name: "onboarding_completed_at"; decode(value: string): string }, { readonly name: "onboarding"; decode(value: string): Json }, { readonly name: "device_data_collection"; decode(value: string): Json }, { readonly name: "bundle_incompatible_alert"; decode(value: string): "default" | "all" }, { readonly name: "serving_regions"; decode(value: string): (string | null)[] }, { readonly name: "serving_region_mode"; decode(value: string): "route" | "block" }] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT :onboarding::jsonb AS onboarding
 * )
 * UPDATE public.apps
 * SET onboarding = input.onboarding,
 *     updated_at = now()
 * FROM input
 * WHERE public.apps.app_id = :appId
 *   AND public.apps.onboarding IS DISTINCT FROM input.onboarding
 * ```
 */
export const updateAppOnboardingIfChanged = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :onboarding::jsonb AS onboarding\n)\nUPDATE public.apps\nSET onboarding = input.onboarding,\n    updated_at = now()\nFROM input\nWHERE public.apps.app_id = :appId\n  AND public.apps.onboarding IS DISTINCT FROM input.onboarding\n",
  params: ["onboarding","appId"],
  cardinality: "none",
  text: "WITH input AS (\n  SELECT $1::jsonb AS onboarding\n)\nUPDATE public.apps\nSET onboarding = input.onboarding,\n    updated_at = now()\nFROM input\nWHERE public.apps.app_id = $2\n  AND public.apps.onboarding IS DISTINCT FROM input.onboarding",
  order: ["onboarding","appId"],
  marks: [[25,27],[166,168]],
  inputs: {"onboarding":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  jsonWriter: reylo.jsonWriter,
  source: "supabase/functions/_backend/public/app_queries/app/update_app_onboarding_if_changed.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ onboarding: JsonInput; appId: string }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": updateAppOnboardingIfChanged.StandardQuery;
};
export declare namespace updateAppOnboardingIfChanged {
  type Params = { onboarding: JsonInput; appId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * UPDATE public.channels
 * SET version = :versionId::bigint
 * WHERE id = :channelId::bigint
 *   AND app_id = :appId
 *   AND owner_org = :ownerOrg::uuid
 * RETURNING id
 * ```
 */
export const updateChannelVersion = reylo.definePostgresQuery({
  sql: "UPDATE public.channels\nSET version = :versionId::bigint\nWHERE id = :channelId::bigint\n  AND app_id = :appId\n  AND owner_org = :ownerOrg::uuid\nRETURNING id\n",
  params: ["versionId","channelId","appId","ownerOrg"],
  cardinality: "maybeOne",
  text: "UPDATE public.channels\nSET version = $1::bigint\nWHERE id = $2::bigint\n  AND app_id = $3\n  AND owner_org = $4::uuid\nRETURNING id",
  order: ["versionId","channelId","appId","ownerOrg"],
  marks: [[37,39],[59,61],[85,87],[106,108]],
  inputs: {"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"channelId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0] }),
  source: "supabase/functions/_backend/public/app_queries/bundle/update_channel_version.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ versionId: number | bigint | string; channelId: number | bigint | string; appId: string; ownerOrg: string }, { id: bigint }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": updateChannelVersion.StandardQuery;
};
export declare namespace updateChannelVersion {
  type Params = { versionId: number | bigint | string; channelId: number | bigint | string; appId: string; ownerOrg: string };
  type Row = { id: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * WITH old AS (
 *   SELECT app_id, public_key_sha256, revision
 *   FROM public.app_ota_key_vault
 *   WHERE app_id = :appId AND revision = :expectedRevision::bigint
 *   FOR UPDATE
 * )
 * UPDATE public.app_ota_key_vault v
 * SET
 *   envelope = :envelope::jsonb,
 *   public_key = :publicKey,
 *   public_key_sha256 = :publicKeySha256,
 *   updated_by = :userId::uuid,
 *   updated_at = now(),
 *   revision = nextval('public.app_ota_key_vault_revision_seq')
 * FROM old
 * WHERE v.app_id = old.app_id AND v.revision = old.revision
 * RETURNING
 *   v.app_id, v.envelope, v.public_key, v.public_key_sha256, v.revision, v.created_at, v.updated_at,
 *   old.public_key_sha256 AS old_public_key_sha256,
 *   (SELECT owner_org FROM public.apps WHERE app_id = v.app_id) AS owner_org
 * ```
 */
export const updateOtaKeyVaultCas = reylo.definePostgresQuery({
  sql: "WITH old AS (\n  SELECT app_id, public_key_sha256, revision\n  FROM public.app_ota_key_vault\n  WHERE app_id = :appId AND revision = :expectedRevision::bigint\n  FOR UPDATE\n)\nUPDATE public.app_ota_key_vault v\nSET\n  envelope = :envelope::jsonb,\n  public_key = :publicKey,\n  public_key_sha256 = :publicKeySha256,\n  updated_by = :userId::uuid,\n  updated_at = now(),\n  revision = nextval('public.app_ota_key_vault_revision_seq')\nFROM old\nWHERE v.app_id = old.app_id AND v.revision = old.revision\nRETURNING\n  v.app_id, v.envelope, v.public_key, v.public_key_sha256, v.revision, v.created_at, v.updated_at,\n  old.public_key_sha256 AS old_public_key_sha256,\n  (SELECT owner_org FROM public.apps WHERE app_id = v.app_id) AS owner_org\n",
  params: ["appId","expectedRevision","envelope","publicKey","publicKeySha256","userId"],
  cardinality: "maybeOne",
  text: "WITH old AS (\n  SELECT app_id, public_key_sha256, revision\n  FROM public.app_ota_key_vault\n  WHERE app_id = $1 AND revision = $2::bigint\n  FOR UPDATE\n)\nUPDATE public.app_ota_key_vault v\nSET\n  envelope = $3::jsonb,\n  public_key = $4,\n  public_key_sha256 = $5,\n  updated_by = $6::uuid,\n  updated_at = now(),\n  revision = nextval('public.app_ota_key_vault_revision_seq')\nFROM old\nWHERE v.app_id = old.app_id AND v.revision = old.revision\nRETURNING\n  v.app_id, v.envelope, v.public_key, v.public_key_sha256, v.revision, v.created_at, v.updated_at,\n  old.public_key_sha256 AS old_public_key_sha256,\n  (SELECT owner_org FROM public.apps WHERE app_id = v.app_id) AS owner_org",
  order: ["appId","expectedRevision","envelope","publicKey","publicKeySha256","userId"],
  marks: [[108,110],[126,128],[203,205],[229,231],[255,257],[274,276]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"expectedRevision":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"envelope":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false},"publicKey":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"publicKeySha256":{"type":{"kind":"text","code_points":[[1,1114111]],"pattern":"[0-9a-f]{64}","label":"text"},"kind":"text","nullable":false},"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["app_id","text"],["envelope","json"],["public_key","text"],["public_key_sha256","text"],["revision","int8"],["created_at","timestamptz"],["updated_at","timestamptz"],["old_public_key_sha256","text"],["owner_org","text"]],
  readers: { int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "app_id": v[0], "envelope": v[1], "public_key": v[2], "public_key_sha256": v[3], "revision": v[4], "created_at": v[5], "updated_at": v[6], "old_public_key_sha256": v[7], "owner_org": v[8] }),
  jsonWriter: reylo.jsonWriter,
  source: "supabase/functions/_backend/public/app_queries/app/update_ota_key_vault_cas.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{
  appId: string;
  expectedRevision: number | bigint | string;
  /** Client-side AES-256-GCM envelope (PBKDF2-SHA256 key from the customer vault secret), AAD bound to app_id and public_key_sha256. */
  envelope: JsonInput;
  publicKey: string;
  /** SHA-256 of the PKCS#1 DER public key paired with the encrypted private key. */
  publicKeySha256: string;
  userId: string;
}, {
  app_id: string;
  /** Client-side AES-256-GCM envelope (PBKDF2-SHA256 key from the customer vault secret), AAD bound to app_id and public_key_sha256. */
  envelope: Json;
  public_key: string;
  /** SHA-256 of the PKCS#1 DER public key paired with the encrypted private key. */
  public_key_sha256: string;
  revision: bigint;
  created_at: string;
  updated_at: string;
  /** SHA-256 of the PKCS#1 DER public key paired with the encrypted private key. */
  old_public_key_sha256: string;
  owner_org: string | null;
}, "maybeOne", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "app_id" | "created_at" | "envelope" | "public_key" | "public_key_sha256" | "revision" | "updated_at"; table: "app_ota_key_vault" };
  "23503": { constraint: "app_ota_key_vault_app_id_fkey" | "app_ota_key_vault_created_by_fkey" | "app_ota_key_vault_updated_by_fkey"; table: "app_ota_key_vault" | "apps" | "users" };
  "23505": { constraint: "app_ota_key_vault_pkey"; table: "app_ota_key_vault" };
  "23514": { constraint: "app_ota_key_vault_envelope_size_check" | "app_ota_key_vault_fingerprint_check" | "app_ota_key_vault_revision_check"; table: "app_ota_key_vault" };
}>> & {
  readonly source: string;
  readonly "~standard": updateOtaKeyVaultCas.StandardQuery;
};
export declare namespace updateOtaKeyVaultCas {
  type Params = {
    appId: string;
    expectedRevision: number | bigint | string;
    /** Client-side AES-256-GCM envelope (PBKDF2-SHA256 key from the customer vault secret), AAD bound to app_id and public_key_sha256. */
    envelope: JsonInput;
    publicKey: string;
    /** SHA-256 of the PKCS#1 DER public key paired with the encrypted private key. */
    publicKeySha256: string;
    userId: string;
  };
  type Row = {
    app_id: string;
    /** Client-side AES-256-GCM envelope (PBKDF2-SHA256 key from the customer vault secret), AAD bound to app_id and public_key_sha256. */
    envelope: Json;
    public_key: string;
    /** SHA-256 of the PKCS#1 DER public key paired with the encrypted private key. */
    public_key_sha256: string;
    revision: bigint;
    created_at: string;
    updated_at: string;
    /** SHA-256 of the PKCS#1 DER public key paired with the encrypted private key. */
    old_public_key_sha256: string;
    owner_org: string | null;
  };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "app_id" | "created_at" | "envelope" | "public_key" | "public_key_sha256" | "revision" | "updated_at"; table: "app_ota_key_vault" };
    "23503": { constraint: "app_ota_key_vault_app_id_fkey" | "app_ota_key_vault_created_by_fkey" | "app_ota_key_vault_updated_by_fkey"; table: "app_ota_key_vault" | "apps" | "users" };
    "23505": { constraint: "app_ota_key_vault_pkey"; table: "app_ota_key_vault" };
    "23514": { constraint: "app_ota_key_vault_envelope_size_check" | "app_ota_key_vault_fingerprint_check" | "app_ota_key_vault_revision_check"; table: "app_ota_key_vault" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "envelope"; decode(value: string): Json }, { readonly name: "public_key"; decode(value: string): string }, { readonly name: "public_key_sha256"; decode(value: string): string }, { readonly name: "revision"; decode(value: string): bigint }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "old_public_key_sha256"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }] } }
}

/**
 * ```sql
 * UPDATE public.apikeys
 * SET name = COALESCE(:name::nullable(text), name),
 *     expires_at = CASE WHEN :updateExpiresAt::boolean THEN :expiresAt::nullable(timestamptz) ELSE expires_at END
 * WHERE apikeys.id = :apikeyId::bigint AND apikeys.user_id = :userId::uuid
 * RETURNING apikeys.id
 * ```
 */
export const updateOwnedApikeyFields = reylo.definePostgresQuery({
  sql: "UPDATE public.apikeys\nSET name = COALESCE(:name::nullable(text), name),\n    expires_at = CASE WHEN :updateExpiresAt::boolean THEN :expiresAt::nullable(timestamptz) ELSE expires_at END\nWHERE apikeys.id = :apikeyId::bigint AND apikeys.user_id = :userId::uuid\nRETURNING apikeys.id\n",
  params: ["name","updateExpiresAt","expiresAt","apikeyId","userId"],
  cardinality: "maybeOne",
  text: "UPDATE public.apikeys\nSET name = COALESCE($1::text, name),\n    expires_at = CASE WHEN $2::boolean THEN $3::timestamptz ELSE expires_at END\nWHERE apikeys.id = $4::bigint AND apikeys.user_id = $5::uuid\nRETURNING apikeys.id",
  order: ["name","updateExpiresAt","expiresAt","apikeyId","userId"],
  marks: [[42,44],[86,88],[103,105],[158,160],[191,193]],
  inputs: {"name":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"updateExpiresAt":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"expiresAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":true},"apikeyId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/public/app_queries/apikey/update_owned_apikey_fields.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ name?: string | null; updateExpiresAt: boolean; expiresAt?: string | null; apikeyId: number | bigint | string; userId: string }, { id: bigint }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": updateOwnedApikeyFields.StandardQuery;
};
export declare namespace updateOwnedApikeyFields {
  type Params = { name?: string | null; updateExpiresAt: boolean; expiresAt?: string | null; apikeyId: number | bigint | string; userId: string };
  type Row = { id: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * INSERT INTO public.ai_release_usage_daily (day, org_id, app_id, requests, changelog_requests)
 * VALUES (:day::date, :orgId::uuid, :appId, 1, :changelogRequests::int)
 * ON CONFLICT (day, org_id, app_id) DO UPDATE SET
 *   requests = public.ai_release_usage_daily.requests + 1,
 *   changelog_requests = public.ai_release_usage_daily.changelog_requests + EXCLUDED.changelog_requests
 * ```
 */
export const upsertAiReleaseUsageRequest = reylo.definePostgresQuery({
  sql: "INSERT INTO public.ai_release_usage_daily (day, org_id, app_id, requests, changelog_requests)\nVALUES (:day::date, :orgId::uuid, :appId, 1, :changelogRequests::int)\nON CONFLICT (day, org_id, app_id) DO UPDATE SET\n  requests = public.ai_release_usage_daily.requests + 1,\n  changelog_requests = public.ai_release_usage_daily.changelog_requests + EXCLUDED.changelog_requests\n",
  params: ["day","orgId","appId","changelogRequests"],
  cardinality: "none",
  text: "INSERT INTO public.ai_release_usage_daily (day, org_id, app_id, requests, changelog_requests)\nVALUES ($1::date, $2::uuid, $3, 1, $4::int)\nON CONFLICT (day, org_id, app_id) DO UPDATE SET\n  requests = public.ai_release_usage_daily.requests + 1,\n  changelog_requests = public.ai_release_usage_daily.changelog_requests + EXCLUDED.changelog_requests",
  order: ["day","orgId","appId","changelogRequests"],
  marks: [[102,104],[112,114],[122,124],[129,131]],
  inputs: {"day":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"changelogRequests":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false}},
  columns: [],
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/public/app_queries/bundle/upsert_ai_release_usage_request.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ day: string; orgId: string; appId: string; changelogRequests: number }, never, "none", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "app_id" | "changelog_requests" | "day" | "failures" | "org_id" | "requests" | "successes"; table: "ai_release_usage_daily" };
  "23503": { constraint: "ai_release_usage_daily_org_id_fkey"; table: "ai_release_usage_daily" | "orgs" };
  "23505": { constraint: "ai_release_usage_daily_pkey"; table: "ai_release_usage_daily" };
  "23514": { constraint: "ai_release_usage_daily_changelog_requests_check" | "ai_release_usage_daily_check" | "ai_release_usage_daily_check1" | "ai_release_usage_daily_failures_check" | "ai_release_usage_daily_requests_check" | "ai_release_usage_daily_successes_check"; table: "ai_release_usage_daily" };
}>> & {
  readonly source: string;
  readonly "~standard": upsertAiReleaseUsageRequest.StandardQuery;
};
export declare namespace upsertAiReleaseUsageRequest {
  type Params = { day: string; orgId: string; appId: string; changelogRequests: number };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "app_id" | "changelog_requests" | "day" | "failures" | "org_id" | "requests" | "successes"; table: "ai_release_usage_daily" };
    "23503": { constraint: "ai_release_usage_daily_org_id_fkey"; table: "ai_release_usage_daily" | "orgs" };
    "23505": { constraint: "ai_release_usage_daily_pkey"; table: "ai_release_usage_daily" };
    "23514": { constraint: "ai_release_usage_daily_changelog_requests_check" | "ai_release_usage_daily_check" | "ai_release_usage_daily_check1" | "ai_release_usage_daily_failures_check" | "ai_release_usage_daily_requests_check" | "ai_release_usage_daily_successes_check"; table: "ai_release_usage_daily" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * INSERT INTO public.apikey_global_permissions (
 *   apikey_rbac_id,
 *   permission_key,
 *   granted_by,
 *   reason
 * )
 * VALUES (
 *   :apikeyRbacId::uuid,
 *   public.rbac_perm_org_create(),
 *   :grantedBy::uuid,
 *   'Granted from API key management'
 * )
 * ON CONFLICT (apikey_rbac_id, permission_key) DO UPDATE
 * SET
 *   granted_by = EXCLUDED.granted_by,
 *   reason = EXCLUDED.reason
 * ```
 */
export const upsertApikeyOrgCreatePermission = reylo.definePostgresQuery({
  sql: "INSERT INTO public.apikey_global_permissions (\n  apikey_rbac_id,\n  permission_key,\n  granted_by,\n  reason\n)\nVALUES (\n  :apikeyRbacId::uuid,\n  public.rbac_perm_org_create(),\n  :grantedBy::uuid,\n  'Granted from API key management'\n)\nON CONFLICT (apikey_rbac_id, permission_key) DO UPDATE\nSET\n  granted_by = EXCLUDED.granted_by,\n  reason = EXCLUDED.reason\n",
  params: ["apikeyRbacId","grantedBy"],
  cardinality: "none",
  text: "INSERT INTO public.apikey_global_permissions (\n  apikey_rbac_id,\n  permission_key,\n  granted_by,\n  reason\n)\nVALUES (\n  $1::uuid,\n  public.rbac_perm_org_create(),\n  $2::uuid,\n  'Granted from API key management'\n)\nON CONFLICT (apikey_rbac_id, permission_key) DO UPDATE\nSET\n  granted_by = EXCLUDED.granted_by,\n  reason = EXCLUDED.reason",
  order: ["apikeyRbacId","grantedBy"],
  marks: [[119,121],[164,166]],
  inputs: {"apikeyRbacId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"grantedBy":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/public/app_queries/apikey/upsert_apikey_org_create_permission.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ apikeyRbacId: string; grantedBy: string }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": upsertApikeyOrgCreatePermission.StandardQuery;
};
export declare namespace upsertApikeyOrgCreatePermission {
  type Params = { apikeyRbacId: string; grantedBy: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * INSERT INTO public.app_versions_meta (id, app_id, owner_org, size, checksum)
 * VALUES (:versionId::bigint, :appId, :ownerOrg::uuid, :size::bigint, :checksum)
 * ON CONFLICT (id) DO UPDATE SET
 *   app_id = EXCLUDED.app_id,
 *   owner_org = EXCLUDED.owner_org,
 *   size = CASE
 *     WHEN EXCLUDED.size > 0 THEN EXCLUDED.size
 *     WHEN public.app_versions_meta.size > 0 THEN public.app_versions_meta.size
 *     ELSE EXCLUDED.size
 *   END,
 *   checksum = COALESCE(NULLIF(EXCLUDED.checksum, ''), public.app_versions_meta.checksum)
 * ```
 */
export const upsertBundleVersionMeta = reylo.definePostgresQuery({
  sql: "INSERT INTO public.app_versions_meta (id, app_id, owner_org, size, checksum)\nVALUES (:versionId::bigint, :appId, :ownerOrg::uuid, :size::bigint, :checksum)\nON CONFLICT (id) DO UPDATE SET\n  app_id = EXCLUDED.app_id,\n  owner_org = EXCLUDED.owner_org,\n  size = CASE\n    WHEN EXCLUDED.size > 0 THEN EXCLUDED.size\n    WHEN public.app_versions_meta.size > 0 THEN public.app_versions_meta.size\n    ELSE EXCLUDED.size\n  END,\n  checksum = COALESCE(NULLIF(EXCLUDED.checksum, ''), public.app_versions_meta.checksum)\n",
  params: ["versionId","appId","ownerOrg","size","checksum"],
  cardinality: "none",
  text: "INSERT INTO public.app_versions_meta (id, app_id, owner_org, size, checksum)\nVALUES ($1::bigint, $2, $3::uuid, $4::bigint, $5)\nON CONFLICT (id) DO UPDATE SET\n  app_id = EXCLUDED.app_id,\n  owner_org = EXCLUDED.owner_org,\n  size = CASE\n    WHEN EXCLUDED.size > 0 THEN EXCLUDED.size\n    WHEN public.app_versions_meta.size > 0 THEN public.app_versions_meta.size\n    ELSE EXCLUDED.size\n  END,\n  checksum = COALESCE(NULLIF(EXCLUDED.checksum, ''), public.app_versions_meta.checksum)",
  order: ["versionId","appId","ownerOrg","size","checksum"],
  marks: [[85,87],[97,99],[101,103],[111,113],[123,125]],
  inputs: {"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"size":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"checksum":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/public/app_queries/bundle/upsert_bundle_version_meta.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ versionId: number | bigint | string; appId: string; ownerOrg: string; size: number | bigint | string; checksum: string }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": upsertBundleVersionMeta.StandardQuery;
};
export declare namespace upsertBundleVersionMeta {
  type Params = { versionId: number | bigint | string; appId: string; ownerOrg: string; size: number | bigint | string; checksum: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}
