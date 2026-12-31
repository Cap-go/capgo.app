// Written by `reylo generate typescript` from backend/functions/_backend/utils/shared_queries/ops: edit the queries and run it again, never this file.
import * as reylo from "reylo/module";
import type { Json, Query, QueryColumns } from "reylo";

export const advisoryXactLockById = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT pg_catalog.pg_advisory_xact_lock(:lockId::bigint)\n",
  params: ["lockId"],
  cardinality: "one",
  value: true,
  text: "SELECT pg_catalog.pg_advisory_xact_lock($1::bigint)",
  order: ["lockId"],
  marks: [[40,42]],
  inputs: {"lockId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["pg_advisory_xact_lock","text"]],
  row: (v) => ({ "pg_advisory_xact_lock": v[0] }),
  outer: {},
  source: "backend/functions/_backend/utils/shared_queries/ops/advisory_xact_lock_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<advisoryXactLockById.Params, advisoryXactLockById.Row, "one", "postgres", advisoryXactLockById.QueryError> & QueryColumns<advisoryXactLockById.Row> & {
  readonly source: string;
  readonly "~standard": advisoryXactLockById.StandardQuery;
};
export declare namespace advisoryXactLockById {
  type Params = { lockId: number | bigint | string };
  type Row = string;
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "pg_advisory_xact_lock"; decode(value: string): string }] } }
}

export const advisoryXactLockByKey = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(:lockKey, 0))\n",
  params: ["lockKey"],
  cardinality: "one",
  value: true,
  text: "SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 0))",
  order: ["lockKey"],
  marks: [[68,70]],
  inputs: {"lockKey":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["pg_advisory_xact_lock","text"]],
  row: (v) => ({ "pg_advisory_xact_lock": v[0] }),
  outer: {},
  source: "backend/functions/_backend/utils/shared_queries/ops/advisory_xact_lock_by_key.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<advisoryXactLockByKey.Params, advisoryXactLockByKey.Row, "one", "postgres", advisoryXactLockByKey.QueryError> & QueryColumns<advisoryXactLockByKey.Row> & {
  readonly source: string;
  readonly "~standard": advisoryXactLockByKey.StandardQuery;
};
export declare namespace advisoryXactLockByKey {
  type Params = { lockKey: string };
  type Row = string | null;
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "pg_advisory_xact_lock"; decode(value: string): string }] } }
}

export const buildRequestsRef = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, app_id, owner_org, requested_by, platform, build_mode, status, builder_job_id, queue_priority,\n  uses_stored_credentials, upload_session_key, upload_path, upload_expires_at, runner_wait_seconds, ai_analyzed,\n  ios_dependency_manager, xcode_version, is_trial, created_at, updated_at, started_at, completed_at\nFROM public.build_requests\n",
  params: [],
  cardinality: "many",
  readOnly: true,
  text: "SELECT id, app_id, owner_org, requested_by, platform, build_mode, status, builder_job_id, queue_priority,\n  uses_stored_credentials, upload_session_key, upload_path, upload_expires_at, runner_wait_seconds, ai_analyzed,\n  ios_dependency_manager, xcode_version, is_trial, created_at, updated_at, started_at, completed_at\nFROM public.build_requests",
  order: [],
  marks: [],
  inputs: {},
  columns: [["id","text"],["app_id","text"],["owner_org","text"],["requested_by","text"],["platform","text"],["build_mode","text"],["status","text"],["builder_job_id","text"],["queue_priority","int"],["uses_stored_credentials","bool"],["upload_session_key","text"],["upload_path","text"],["upload_expires_at","timestamptz"],["runner_wait_seconds","int8"],["ai_analyzed","bool"],["ios_dependency_manager","text"],["xcode_version","text"],["is_trial","bool"],["created_at","timestamptz"],["updated_at","timestamptz"],["started_at","timestamptz"],["completed_at","timestamptz"]],
  readers: { bool: reylo.readBool, int: reylo.readNumber, int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "app_id": v[1], "owner_org": v[2], "requested_by": v[3], "platform": v[4], "build_mode": v[5], "status": v[6], "builder_job_id": v[7], "queue_priority": v[8], "uses_stored_credentials": v[9], "upload_session_key": v[10], "upload_path": v[11], "upload_expires_at": v[12], "runner_wait_seconds": v[13], "ai_analyzed": v[14], "ios_dependency_manager": v[15], "xcode_version": v[16], "is_trial": v[17], "created_at": v[18], "updated_at": v[19], "started_at": v[20], "completed_at": v[21] }),
  key: ["id"],
  outer: {},
  source: "backend/functions/_backend/utils/shared_queries/ops/build_requests_ref.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<buildRequestsRef.Params, buildRequestsRef.Row, "many", "postgres", buildRequestsRef.QueryError> & QueryColumns<buildRequestsRef.Row> & {
  readonly source: string;
  readonly "~standard": buildRequestsRef.StandardQuery;
};
export declare namespace buildRequestsRef {
  type Params = Record<string, never>;
  type Row = {
    id: string;
    app_id: string;
    owner_org: string;
    requested_by: string;
    platform: "ios" | "android";
    build_mode: string;
    status: string;
    builder_job_id: string | null;
    /** Plan base queue priority captured when the build job was created. Used for support and status APIs; the builder stores its own copy on the job. */
    queue_priority: number | null;
    uses_stored_credentials: boolean;
    upload_session_key: string;
    upload_path: string;
    upload_expires_at: string;
    /** Self-hosted runner wait time reported by builder, in seconds. Informational only; not used for billing. */
    runner_wait_seconds: bigint;
    /** Set true after a successful AI analysis of this failed build. Enforces one-analysis-per-job for cost control. */
    ai_analyzed: boolean;
    /** iOS dependency manager detected by the CLI (cocoapods or spm). NULL for Android builds or CLIs that do not report it. */
    ios_dependency_manager: "cocoapods" | "spm" | null;
    /** Xcode version of the builder runner that ran the build (its major is the iOS SDK). NULL until a runner claims the build or when the builder does not report it. */
    xcode_version: string | null;
    /** Trial build: requested without signing credentials, not billed. Set by the backend only. */
    is_trial: boolean;
    created_at: string;
    updated_at: string;
    /** Builder-reported job start (UTC). Used for capacity reconstruction. */
    started_at: string | null;
    /** Builder-reported job completion (UTC). Used for capacity reconstruction. */
    completed_at: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "requested_by"; decode(value: string): string }, { readonly name: "platform"; decode(value: string): "ios" | "android" }, { readonly name: "build_mode"; decode(value: string): string }, { readonly name: "status"; decode(value: string): string }, { readonly name: "builder_job_id"; decode(value: string): string }, { readonly name: "queue_priority"; decode(value: string): number }, { readonly name: "uses_stored_credentials"; decode(value: string): boolean }, { readonly name: "upload_session_key"; decode(value: string): string }, { readonly name: "upload_path"; decode(value: string): string }, { readonly name: "upload_expires_at"; decode(value: string): string }, { readonly name: "runner_wait_seconds"; decode(value: string): bigint }, { readonly name: "ai_analyzed"; decode(value: string): boolean }, { readonly name: "ios_dependency_manager"; decode(value: string): "cocoapods" | "spm" }, { readonly name: "xcode_version"; decode(value: string): string }, { readonly name: "is_trial"; decode(value: string): boolean }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "started_at"; decode(value: string): string }, { readonly name: "completed_at"; decode(value: string): string }] } }
}

export const lockRbacOrg = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.lock_rbac_orgs(:orgId::uuid)\n",
  params: ["orgId"],
  cardinality: "one",
  value: true,
  text: "SELECT public.lock_rbac_orgs($1::uuid)",
  order: ["orgId"],
  marks: [[29,31]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["lock_rbac_orgs","text"]],
  row: (v) => ({ "lock_rbac_orgs": v[0] }),
  outer: {},
  source: "backend/functions/_backend/utils/shared_queries/ops/lock_rbac_org.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<lockRbacOrg.Params, lockRbacOrg.Row, "one", "postgres", lockRbacOrg.QueryError> & QueryColumns<lockRbacOrg.Row> & {
  readonly source: string;
  readonly "~standard": lockRbacOrg.StandardQuery;
};
export declare namespace lockRbacOrg {
  type Params = { orgId: string };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "lock_rbac_orgs"; decode(value: string): string }] } }
}

export const lockRbacOrgsPair = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.lock_rbac_orgs(:firstOrgId::uuid, :secondOrgId::uuid)\n",
  params: ["firstOrgId","secondOrgId"],
  cardinality: "one",
  value: true,
  text: "SELECT public.lock_rbac_orgs($1::uuid, $2::uuid)",
  order: ["firstOrgId","secondOrgId"],
  marks: [[29,31],[39,41]],
  inputs: {"firstOrgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"secondOrgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["lock_rbac_orgs","text"]],
  row: (v) => ({ "lock_rbac_orgs": v[0] }),
  outer: {},
  source: "backend/functions/_backend/utils/shared_queries/ops/lock_rbac_orgs_pair.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<lockRbacOrgsPair.Params, lockRbacOrgsPair.Row, "one", "postgres", lockRbacOrgsPair.QueryError> & QueryColumns<lockRbacOrgsPair.Row> & {
  readonly source: string;
  readonly "~standard": lockRbacOrgsPair.StandardQuery;
};
export declare namespace lockRbacOrgsPair {
  type Params = { firstOrgId: string; secondOrgId: string };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "lock_rbac_orgs"; decode(value: string): string }] } }
}

export const lockUserOrgApikeyPrincipals = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.lock_rbac_apikey_principals(ARRAY(\n  SELECT rb.principal_id\n  FROM public.role_bindings rb\n  JOIN public.apikeys a ON a.rbac_id = rb.principal_id\n  WHERE rb.principal_type = public.rbac_principal_apikey()\n    AND rb.org_id = ANY(:orgIds::uuid[])\n    AND a.user_id = :userId::uuid\n))\n",
  params: ["orgIds","userId"],
  cardinality: "one",
  value: true,
  text: "SELECT public.lock_rbac_apikey_principals(ARRAY(\n  SELECT rb.principal_id\n  FROM public.role_bindings rb\n  JOIN public.apikeys a ON a.rbac_id = rb.principal_id\n  WHERE rb.principal_type = public.rbac_principal_apikey()\n    AND rb.org_id = ANY($1::uuid[])\n    AND a.user_id = $2::uuid\n))",
  order: ["orgIds","userId"],
  marks: [[243,245],[275,277]],
  inputs: {"orgIds":{"type":{"kind":"array","element":{"type":{"kind":"uuid","label":"uuid"},"nullable":true},"label":"_uuid"},"kind":"text[]","nullable":false},"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["lock_rbac_apikey_principals","text"]],
  row: (v) => ({ "lock_rbac_apikey_principals": v[0] }),
  outer: {},
  source: "backend/functions/_backend/utils/shared_queries/ops/lock_user_org_apikey_principals.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<lockUserOrgApikeyPrincipals.Params, lockUserOrgApikeyPrincipals.Row, "one", "postgres", lockUserOrgApikeyPrincipals.QueryError> & QueryColumns<lockUserOrgApikeyPrincipals.Row> & {
  readonly source: string;
  readonly "~standard": lockUserOrgApikeyPrincipals.StandardQuery;
};
export declare namespace lockUserOrgApikeyPrincipals {
  type Params = { orgIds: string[]; userId: string };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "lock_rbac_apikey_principals"; decode(value: string): string }] } }
}

export const selectOne = /*#__PURE__*/ reylo.definePostgresQuery({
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
  outer: {},
  source: "backend/functions/_backend/utils/shared_queries/ops/select_one.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<selectOne.Params, selectOne.Row, "one", "postgres", selectOne.QueryError> & QueryColumns<selectOne.Row> & {
  readonly source: string;
  readonly "~standard": selectOne.StandardQuery;
};
export declare namespace selectOne {
  type Params = Record<string, never>;
  type Row = { ok: 1 };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "ok"; decode(value: string): 1 }] } }
}

export const setLocalConfig = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT pg_catalog.set_config(:name, :value, true) AS value\n",
  params: ["name","value"],
  cardinality: "one",
  text: "SELECT pg_catalog.set_config($1, $2, true) AS value",
  order: ["name","value"],
  marks: [[29,31],[33,35]],
  inputs: {"name":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"value":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["value","text"]],
  row: (v) => ({ "value": v[0] }),
  outer: {},
  source: "backend/functions/_backend/utils/shared_queries/ops/set_local_config.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<setLocalConfig.Params, setLocalConfig.Row, "one", "postgres", setLocalConfig.QueryError> & QueryColumns<setLocalConfig.Row> & {
  readonly source: string;
  readonly "~standard": setLocalConfig.StandardQuery;
};
export declare namespace setLocalConfig {
  type Params = { name: string; value: string };
  type Row = { value: string | null };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "value"; decode(value: string): string }] } }
}

export const updateBuildRequestsIfStatusBatch = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH locked AS MATERIALIZED (\n  SELECT id\n  FROM public.build_requests\n  WHERE id = ANY(:ids::uuid[])\n  ORDER BY id\n  FOR UPDATE\n)\nUPDATE public.build_requests AS br\nSET\n  status = :status,\n  last_error = :lastError,\n  updated_at = :updatedAt::timestamptz\nFROM locked\nJOIN ROWS FROM (\n  pg_catalog.unnest(:ids::uuid[]),\n  pg_catalog.unnest(:previousStatuses::text[])\n) AS target(id, previous_status)\n  ON target.id = locked.id\nWHERE br.id = locked.id\n  AND br.status = target.previous_status\nRETURNING br.id\n",
  params: ["ids","status","lastError","updatedAt","previousStatuses"],
  cardinality: "many",
  text: "WITH locked AS MATERIALIZED (\n  SELECT id\n  FROM public.build_requests\n  WHERE id = ANY($1::uuid[])\n  ORDER BY id\n  FOR UPDATE\n)\nUPDATE public.build_requests AS br\nSET\n  status = $2,\n  last_error = $3,\n  updated_at = $4::timestamptz\nFROM locked\nJOIN ROWS FROM (\n  pg_catalog.unnest($1::uuid[]),\n  pg_catalog.unnest($5::text[])\n) AS target(id, previous_status)\n  ON target.id = locked.id\nWHERE br.id = locked.id\n  AND br.status = target.previous_status\nRETURNING br.id",
  order: ["ids","status","lastError","updatedAt","previousStatuses"],
  marks: [[88,90],[179,181],[198,200],[217,219],[282,284],[315,317]],
  inputs: {"ids":{"type":{"kind":"array","element":{"type":{"kind":"uuid","label":"uuid"},"nullable":true},"label":"_uuid"},"kind":"text[]","nullable":false},"status":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"lastError":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"updatedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"previousStatuses":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  source: "backend/functions/_backend/utils/shared_queries/ops/update_build_requests_if_status_batch.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<updateBuildRequestsIfStatusBatch.Params, updateBuildRequestsIfStatusBatch.Row, "many", "postgres", updateBuildRequestsIfStatusBatch.QueryError> & QueryColumns<updateBuildRequestsIfStatusBatch.Row> & {
  readonly source: string;
  readonly "~standard": updateBuildRequestsIfStatusBatch.StandardQuery;
};
export declare namespace updateBuildRequestsIfStatusBatch {
  type Params = { ids: string[]; status: string; lastError?: string | null; updatedAt: string; previousStatuses: string[] };
  type Row = { id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

export const webhooksFull = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.webhooks\n",
  params: [],
  cardinality: "many",
  text: "SELECT *\nFROM public.webhooks",
  order: [],
  marks: [],
  inputs: {},
  columns: [["id","text"],["org_id","text"],["name","text"],["url","text"],["secret","text"],["enabled","bool"],["events","text[]"],["created_at","timestamptz"],["updated_at","timestamptz"],["created_by","text"],["delivery_version","text"],["source","text"],["expires_at","timestamptz"],["mcp_event","text"],["mcp_arguments","json"],["mcp_verified_at","timestamptz"]],
  readers: { bool: reylo.readBool, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "org_id": v[1], "name": v[2], "url": v[3], "secret": v[4], "enabled": v[5], "events": v[6], "created_at": v[7], "updated_at": v[8], "created_by": v[9], "delivery_version": v[10], "source": v[11], "expires_at": v[12], "mcp_event": v[13], "mcp_arguments": v[14], "mcp_verified_at": v[15] }),
  dimensions: reylo.arrayDimensions,
  key: ["id"],
  outer: {},
  source: "backend/functions/_backend/utils/shared_queries/ops/webhooks_full.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<webhooksFull.Params, webhooksFull.Row, "many", "postgres", webhooksFull.QueryError> & QueryColumns<webhooksFull.Row> & {
  readonly source: string;
  readonly "~standard": webhooksFull.StandardQuery;
};
export declare namespace webhooksFull {
  type Params = Record<string, never>;
  type Row = {
    id: string;
    org_id: string;
    name: string;
    url: string;
    /** Standard Webhooks HMAC-SHA256 secret in whsec_ base64 format. */
    secret: string;
    enabled: boolean;
    events: (string | null)[];
    created_at: string;
    updated_at: string;
    created_by: string;
    /** Webhook delivery format version. legacy preserves existing Capgo payloads; standard uses Standard Webhooks payload and headers. */
    delivery_version: string;
    /** console = dashboard webhooks; mcp = MCP Events subscriptions. */
    source: "console" | "mcp";
    expires_at: string | null;
    mcp_event: string | null;
    mcp_arguments: Json;
    mcp_verified_at: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "url"; decode(value: string): string }, { readonly name: "secret"; decode(value: string): string }, { readonly name: "enabled"; decode(value: string): boolean }, { readonly name: "events"; decode(value: string): (string | null)[] }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "created_by"; decode(value: string): string }, { readonly name: "delivery_version"; decode(value: string): string }, { readonly name: "source"; decode(value: string): "console" | "mcp" }, { readonly name: "expires_at"; decode(value: string): string }, { readonly name: "mcp_event"; decode(value: string): string }, { readonly name: "mcp_arguments"; decode(value: string): Json }, { readonly name: "mcp_verified_at"; decode(value: string): string }] } }
}

export const webhooksRef = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, org_id, name, url, enabled, events, delivery_version, source, created_by, created_at, updated_at, expires_at,\n  mcp_event, mcp_verified_at\nFROM public.webhooks\n",
  params: [],
  cardinality: "many",
  text: "SELECT id, org_id, name, url, enabled, events, delivery_version, source, created_by, created_at, updated_at, expires_at,\n  mcp_event, mcp_verified_at\nFROM public.webhooks",
  order: [],
  marks: [],
  inputs: {},
  columns: [["id","text"],["org_id","text"],["name","text"],["url","text"],["enabled","bool"],["events","text[]"],["delivery_version","text"],["source","text"],["created_by","text"],["created_at","timestamptz"],["updated_at","timestamptz"],["expires_at","timestamptz"],["mcp_event","text"],["mcp_verified_at","timestamptz"]],
  readers: { bool: reylo.readBool, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "org_id": v[1], "name": v[2], "url": v[3], "enabled": v[4], "events": v[5], "delivery_version": v[6], "source": v[7], "created_by": v[8], "created_at": v[9], "updated_at": v[10], "expires_at": v[11], "mcp_event": v[12], "mcp_verified_at": v[13] }),
  dimensions: reylo.arrayDimensions,
  key: ["id"],
  outer: {},
  source: "backend/functions/_backend/utils/shared_queries/ops/webhooks_ref.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<webhooksRef.Params, webhooksRef.Row, "many", "postgres", webhooksRef.QueryError> & QueryColumns<webhooksRef.Row> & {
  readonly source: string;
  readonly "~standard": webhooksRef.StandardQuery;
};
export declare namespace webhooksRef {
  type Params = Record<string, never>;
  type Row = {
    id: string;
    org_id: string;
    name: string;
    url: string;
    enabled: boolean;
    events: (string | null)[];
    /** Webhook delivery format version. legacy preserves existing Capgo payloads; standard uses Standard Webhooks payload and headers. */
    delivery_version: string;
    /** console = dashboard webhooks; mcp = MCP Events subscriptions. */
    source: "console" | "mcp";
    created_by: string;
    created_at: string;
    updated_at: string;
    expires_at: string | null;
    mcp_event: string | null;
    mcp_verified_at: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "url"; decode(value: string): string }, { readonly name: "enabled"; decode(value: string): boolean }, { readonly name: "events"; decode(value: string): (string | null)[] }, { readonly name: "delivery_version"; decode(value: string): string }, { readonly name: "source"; decode(value: string): "console" | "mcp" }, { readonly name: "created_by"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "expires_at"; decode(value: string): string }, { readonly name: "mcp_event"; decode(value: string): string }, { readonly name: "mcp_verified_at"; decode(value: string): string }] } }
}
