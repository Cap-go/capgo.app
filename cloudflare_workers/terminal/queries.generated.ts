// Written by `reylo generate typescript` from queries: edit the queries and run it again, never this file.
import * as reylo from "reylo/module";
import type { Json, Query } from "reylo";

/**
 * ```sql
 * SELECT public.is_allowed_capgkey(:apiKey::text, :modes::text[], :appId::varchar) AS ok
 * ```
 */
export const checkAllowedCapgkey = reylo.definePostgresQuery({
  sql: "SELECT public.is_allowed_capgkey(:apiKey::text, :modes::text[], :appId::varchar) AS ok\n",
  params: ["apiKey","modes","appId"],
  cardinality: "one",
  text: "SELECT public.is_allowed_capgkey($1::text, $2::text[], $3::varchar) AS ok",
  order: ["apiKey","modes","appId"],
  marks: [[33,35],[43,45],[55,57]],
  inputs: {"apiKey":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"modes":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false}},
  columns: [["ok","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "ok": v[0] }),
  source: "cloudflare_workers/terminal/queries/check_allowed_capgkey.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ apiKey: string; modes: string[]; appId: string }, { ok: boolean | null }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": checkAllowedCapgkey.StandardQuery;
};
export declare namespace checkAllowedCapgkey {
  type Params = { apiKey: string; modes: string[]; appId: string };
  type Row = { ok: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "ok"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT public.rbac_check_permission_direct(
 *   'app.build_native',
 *   :userId::uuid,
 *   :orgId::uuid,
 *   :appId::varchar,
 *   NULL::bigint,
 *   :apiKey::text
 * ) AS ok
 * ```
 */
export const checkBuildNativePermission = reylo.definePostgresQuery({
  sql: "SELECT public.rbac_check_permission_direct(\n  'app.build_native',\n  :userId::uuid,\n  :orgId::uuid,\n  :appId::varchar,\n  NULL::bigint,\n  :apiKey::text\n) AS ok\n",
  params: ["userId","orgId","appId","apiKey"],
  cardinality: "one",
  text: "SELECT public.rbac_check_permission_direct(\n  'app.build_native',\n  $1::uuid,\n  $2::uuid,\n  $3::varchar,\n  NULL::bigint,\n  $4::text\n) AS ok",
  order: ["userId","orgId","appId","apiKey"],
  marks: [[68,70],[80,82],[92,94],[123,125]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"apiKey":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["ok","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "ok": v[0] }),
  source: "cloudflare_workers/terminal/queries/check_build_native_permission.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ userId: string; orgId: string; appId: string; apiKey: string }, { ok: boolean | null }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": checkBuildNativePermission.StandardQuery;
};
export declare namespace checkBuildNativePermission {
  type Params = { userId: string; orgId: string; appId: string; apiKey: string };
  type Row = { ok: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "ok"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT public.terminal_session_consume_ws_token(
 *   :sessionKey::text,
 *   :tokenHash::text
 * ) AS started_at_ms
 * ```
 */
export const consumeTerminalWsToken = reylo.definePostgresQuery({
  sql: "SELECT public.terminal_session_consume_ws_token(\n  :sessionKey::text,\n  :tokenHash::text\n) AS started_at_ms\n",
  params: ["sessionKey","tokenHash"],
  cardinality: "one",
  text: "SELECT public.terminal_session_consume_ws_token(\n  $1::text,\n  $2::text\n) AS started_at_ms",
  order: ["sessionKey","tokenHash"],
  marks: [[51,53],[63,65]],
  inputs: {"sessionKey":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"tokenHash":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["started_at_ms","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "started_at_ms": v[0] }),
  source: "cloudflare_workers/terminal/queries/consume_terminal_ws_token.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ sessionKey: string; tokenHash: string }, { started_at_ms: bigint | null }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": consumeTerminalWsToken.StandardQuery;
};
export declare namespace consumeTerminalWsToken {
  type Params = { sessionKey: string; tokenHash: string };
  type Row = { started_at_ms: bigint | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "started_at_ms"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * SELECT id, user_id, rbac_id, expires_at
 * FROM public.find_apikey_by_value(:apiKey::text)
 * ```
 */
export const findApikeyByValue = reylo.definePostgresQuery({
  sql: "SELECT id, user_id, rbac_id, expires_at\nFROM public.find_apikey_by_value(:apiKey::text)\n",
  params: ["apiKey"],
  cardinality: "many",
  text: "SELECT id, user_id, rbac_id, expires_at\nFROM public.find_apikey_by_value($1::text)",
  order: ["apiKey"],
  marks: [[73,75]],
  inputs: {"apiKey":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int8"],["user_id","text"],["rbac_id","text"],["expires_at","timestamptz"]],
  readers: { int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "user_id": v[1], "rbac_id": v[2], "expires_at": v[3] }),
  source: "cloudflare_workers/terminal/queries/find_apikey_by_value.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ apiKey: string }, { id: bigint | null; user_id: string | null; rbac_id: string | null; expires_at: string | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": findApikeyByValue.StandardQuery;
};
export declare namespace findApikeyByValue {
  type Params = { apiKey: string };
  type Row = { id: bigint | null; user_id: string | null; rbac_id: string | null; expires_at: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "user_id"; decode(value: string): string }, { readonly name: "rbac_id"; decode(value: string): string }, { readonly name: "expires_at"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT public.terminal_session_finish(
 *   :sessionKey::text,
 *   :reason::text,
 *   NULL::timestamptz
 * ) AS minutes
 * ```
 */
export const finishTerminalSession = reylo.definePostgresQuery({
  sql: "SELECT public.terminal_session_finish(\n  :sessionKey::text,\n  :reason::text,\n  NULL::timestamptz\n) AS minutes\n",
  params: ["sessionKey","reason"],
  cardinality: "one",
  text: "SELECT public.terminal_session_finish(\n  $1::text,\n  $2::text,\n  NULL::timestamptz\n) AS minutes",
  order: ["sessionKey","reason"],
  marks: [[41,43],[53,55]],
  inputs: {"sessionKey":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"reason":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["minutes","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "minutes": v[0] }),
  source: "cloudflare_workers/terminal/queries/finish_terminal_session.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ sessionKey: string; reason: string }, { minutes: number | null }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": finishTerminalSession.StandardQuery;
};
export declare namespace finishTerminalSession {
  type Params = { sessionKey: string; reason: string };
  type Row = { minutes: number | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "minutes"; decode(value: string): number }] } }
}

/**
 * ```sql
 * SELECT public.terminal_session_finish(
 *   :sessionKey::text,
 *   :reason::text,
 *   :endedAt::timestamptz
 * ) AS minutes
 * ```
 */
export const finishTerminalSessionAt = reylo.definePostgresQuery({
  sql: "SELECT public.terminal_session_finish(\n  :sessionKey::text,\n  :reason::text,\n  :endedAt::timestamptz\n) AS minutes\n",
  params: ["sessionKey","reason","endedAt"],
  cardinality: "one",
  text: "SELECT public.terminal_session_finish(\n  $1::text,\n  $2::text,\n  $3::timestamptz\n) AS minutes",
  order: ["sessionKey","reason","endedAt"],
  marks: [[41,43],[53,55],[65,67]],
  inputs: {"sessionKey":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"reason":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"endedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [["minutes","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "minutes": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  source: "cloudflare_workers/terminal/queries/finish_terminal_session_at.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ sessionKey: string; reason: string; endedAt: string }, { minutes: number | null }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": finishTerminalSessionAt.StandardQuery;
};
export declare namespace finishTerminalSessionAt {
  type Params = { sessionKey: string; reason: string; endedAt: string };
  type Row = { minutes: number | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "minutes"; decode(value: string): number }] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT :rbacId::uuid AS rbac_id, :appId::varchar AS app_id, :orgId::uuid AS org_id
 * )
 * SELECT
 *   (SELECT bool_or(rb.expires_at IS NULL)
 *     FROM public.role_bindings AS rb
 *     INNER JOIN public.apps AS a ON a.id = rb.app_id
 *     WHERE rb.principal_type = public.rbac_principal_apikey()
 *       AND rb.principal_id = input.rbac_id
 *       AND rb.scope_type = public.rbac_scope_app()
 *       AND a.app_id = input.app_id) AS app_forever,
 *   (SELECT floor(extract(epoch FROM max(rb.expires_at)) * 1000)::bigint
 *     FROM public.role_bindings AS rb
 *     INNER JOIN public.apps AS a ON a.id = rb.app_id
 *     WHERE rb.principal_type = public.rbac_principal_apikey()
 *       AND rb.principal_id = input.rbac_id
 *       AND rb.scope_type = public.rbac_scope_app()
 *       AND a.app_id = input.app_id) AS app_until_ms,
 *   (SELECT bool_or(rb.expires_at IS NULL)
 *     FROM public.role_bindings AS rb
 *     WHERE rb.principal_type = public.rbac_principal_apikey()
 *       AND rb.principal_id = input.rbac_id
 *       AND rb.scope_type = public.rbac_scope_org()
 *       AND rb.org_id = input.org_id) AS org_forever,
 *   (SELECT floor(extract(epoch FROM max(rb.expires_at)) * 1000)::bigint
 *     FROM public.role_bindings AS rb
 *     WHERE rb.principal_type = public.rbac_principal_apikey()
 *       AND rb.principal_id = input.rbac_id
 *       AND rb.scope_type = public.rbac_scope_org()
 *       AND rb.org_id = input.org_id) AS org_until_ms
 * FROM input
 * ```
 */
export const getApikeyScopeBindings = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :rbacId::uuid AS rbac_id, :appId::varchar AS app_id, :orgId::uuid AS org_id\n)\nSELECT\n  (SELECT bool_or(rb.expires_at IS NULL)\n    FROM public.role_bindings AS rb\n    INNER JOIN public.apps AS a ON a.id = rb.app_id\n    WHERE rb.principal_type = public.rbac_principal_apikey()\n      AND rb.principal_id = input.rbac_id\n      AND rb.scope_type = public.rbac_scope_app()\n      AND a.app_id = input.app_id) AS app_forever,\n  (SELECT floor(extract(epoch FROM max(rb.expires_at)) * 1000)::bigint\n    FROM public.role_bindings AS rb\n    INNER JOIN public.apps AS a ON a.id = rb.app_id\n    WHERE rb.principal_type = public.rbac_principal_apikey()\n      AND rb.principal_id = input.rbac_id\n      AND rb.scope_type = public.rbac_scope_app()\n      AND a.app_id = input.app_id) AS app_until_ms,\n  (SELECT bool_or(rb.expires_at IS NULL)\n    FROM public.role_bindings AS rb\n    WHERE rb.principal_type = public.rbac_principal_apikey()\n      AND rb.principal_id = input.rbac_id\n      AND rb.scope_type = public.rbac_scope_org()\n      AND rb.org_id = input.org_id) AS org_forever,\n  (SELECT floor(extract(epoch FROM max(rb.expires_at)) * 1000)::bigint\n    FROM public.role_bindings AS rb\n    WHERE rb.principal_type = public.rbac_principal_apikey()\n      AND rb.principal_id = input.rbac_id\n      AND rb.scope_type = public.rbac_scope_org()\n      AND rb.org_id = input.org_id) AS org_until_ms\nFROM input\n",
  params: ["rbacId","appId","orgId"],
  cardinality: "one",
  text: "WITH input AS (\n  SELECT $1::uuid AS rbac_id, $2::varchar AS app_id, $3::uuid AS org_id\n)\nSELECT\n  (SELECT bool_or(rb.expires_at IS NULL)\n    FROM public.role_bindings AS rb\n    INNER JOIN public.apps AS a ON a.id = rb.app_id\n    WHERE rb.principal_type = public.rbac_principal_apikey()\n      AND rb.principal_id = input.rbac_id\n      AND rb.scope_type = public.rbac_scope_app()\n      AND a.app_id = input.app_id) AS app_forever,\n  (SELECT floor(extract(epoch FROM max(rb.expires_at)) * 1000)::bigint\n    FROM public.role_bindings AS rb\n    INNER JOIN public.apps AS a ON a.id = rb.app_id\n    WHERE rb.principal_type = public.rbac_principal_apikey()\n      AND rb.principal_id = input.rbac_id\n      AND rb.scope_type = public.rbac_scope_app()\n      AND a.app_id = input.app_id) AS app_until_ms,\n  (SELECT bool_or(rb.expires_at IS NULL)\n    FROM public.role_bindings AS rb\n    WHERE rb.principal_type = public.rbac_principal_apikey()\n      AND rb.principal_id = input.rbac_id\n      AND rb.scope_type = public.rbac_scope_org()\n      AND rb.org_id = input.org_id) AS org_forever,\n  (SELECT floor(extract(epoch FROM max(rb.expires_at)) * 1000)::bigint\n    FROM public.role_bindings AS rb\n    WHERE rb.principal_type = public.rbac_principal_apikey()\n      AND rb.principal_id = input.rbac_id\n      AND rb.scope_type = public.rbac_scope_org()\n      AND rb.org_id = input.org_id) AS org_until_ms\nFROM input",
  order: ["rbacId","appId","orgId"],
  marks: [[25,27],[46,48],[69,71]],
  inputs: {"rbacId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["app_forever","bool"],["app_until_ms","int8"],["org_forever","bool"],["org_until_ms","int8"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8 },
  row: (v) => ({ "app_forever": v[0], "app_until_ms": v[1], "org_forever": v[2], "org_until_ms": v[3] }),
  source: "cloudflare_workers/terminal/queries/get_apikey_scope_bindings.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ rbacId: string; appId: string; orgId: string }, { app_forever: boolean | null; app_until_ms: bigint | null; org_forever: boolean | null; org_until_ms: bigint | null }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getApikeyScopeBindings.StandardQuery;
};
export declare namespace getApikeyScopeBindings {
  type Params = { rbacId: string; appId: string; orgId: string };
  type Row = { app_forever: boolean | null; app_until_ms: bigint | null; org_forever: boolean | null; org_until_ms: bigint | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_forever"; decode(value: string): boolean }, { readonly name: "app_until_ms"; decode(value: string): bigint }, { readonly name: "org_forever"; decode(value: string): boolean }, { readonly name: "org_until_ms"; decode(value: string): bigint }] } }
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
  source: "cloudflare_workers/terminal/queries/get_app_owner_org.sql",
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
 * SELECT t.status,
 *   floor(extract(epoch FROM t.started_at) * 1000)::bigint AS started_at_ms,
 *   t.max_duration_minutes
 * FROM public.terminal_sessions t
 * WHERE t.session_key = :sessionKey::text
 * ```
 */
export const getTerminalSessionStatus = reylo.definePostgresQuery({
  sql: "SELECT t.status,\n  floor(extract(epoch FROM t.started_at) * 1000)::bigint AS started_at_ms,\n  t.max_duration_minutes\nFROM public.terminal_sessions t\nWHERE t.session_key = :sessionKey::text\n",
  params: ["sessionKey"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT t.status,\n  floor(extract(epoch FROM t.started_at) * 1000)::bigint AS started_at_ms,\n  t.max_duration_minutes\nFROM public.terminal_sessions t\nWHERE t.session_key = $1::text",
  order: ["sessionKey"],
  marks: [[171,173]],
  inputs: {"sessionKey":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["status","text"],["started_at_ms","int8"],["max_duration_minutes","int"]],
  readers: { int: reylo.readNumber, int8: reylo.readInt8 },
  row: (v) => ({ "status": v[0], "started_at_ms": v[1], "max_duration_minutes": v[2] }),
  source: "cloudflare_workers/terminal/queries/get_terminal_session_status.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ sessionKey: string }, { status: "active" | "sleeping" | "ended" | "teardown"; started_at_ms: bigint; max_duration_minutes: number }, "maybeOne", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": getTerminalSessionStatus.StandardQuery;
};
export declare namespace getTerminalSessionStatus {
  type Params = { sessionKey: string };
  type Row = { status: "active" | "sleeping" | "ended" | "teardown"; started_at_ms: bigint; max_duration_minutes: number };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "status"; decode(value: string): "active" | "sleeping" | "ended" | "teardown" }, { readonly name: "started_at_ms"; decode(value: string): bigint }, { readonly name: "max_duration_minutes"; decode(value: string): number }] } }
}

/**
 * ```sql
 * SELECT public.terminal_session_reserve(
 *   :sessionKey::text,
 *   :orgId::uuid,
 *   :appId::text,
 *   :apikeyId::bigint,
 *   :maxDurationMinutes::integer,
 *   :maxConcurrency::integer
 * ) AS result
 * ```
 */
export const reserveTerminalSession = reylo.definePostgresQuery({
  sql: "SELECT public.terminal_session_reserve(\n  :sessionKey::text,\n  :orgId::uuid,\n  :appId::text,\n  :apikeyId::bigint,\n  :maxDurationMinutes::integer,\n  :maxConcurrency::integer\n) AS result\n",
  params: ["sessionKey","orgId","appId","apikeyId","maxDurationMinutes","maxConcurrency"],
  cardinality: "one",
  text: "SELECT public.terminal_session_reserve(\n  $1::text,\n  $2::uuid,\n  $3::text,\n  $4::bigint,\n  $5::integer,\n  $6::integer\n) AS result",
  order: ["sessionKey","orgId","appId","apikeyId","maxDurationMinutes","maxConcurrency"],
  marks: [[42,44],[54,56],[66,68],[78,80],[92,94],[107,109]],
  inputs: {"sessionKey":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"apikeyId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"maxDurationMinutes":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false},"maxConcurrency":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false}},
  columns: [["result","json"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "result": v[0] }),
  source: "cloudflare_workers/terminal/queries/reserve_terminal_session.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ sessionKey: string; orgId: string; appId: string; apikeyId: number | bigint | string; maxDurationMinutes: number; maxConcurrency: number }, { result: Json }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": reserveTerminalSession.StandardQuery;
};
export declare namespace reserveTerminalSession {
  type Params = { sessionKey: string; orgId: string; appId: string; apikeyId: number | bigint | string; maxDurationMinutes: number; maxConcurrency: number };
  type Row = { result: Json };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "result"; decode(value: string): Json }] } }
}

/**
 * ```sql
 * SELECT public.terminal_session_set_ws_token(
 *   :sessionKey::text,
 *   :tokenHash::text,
 *   :ttlSeconds::integer
 * ) AS ok
 * ```
 */
export const setTerminalWsToken = reylo.definePostgresQuery({
  sql: "SELECT public.terminal_session_set_ws_token(\n  :sessionKey::text,\n  :tokenHash::text,\n  :ttlSeconds::integer\n) AS ok\n",
  params: ["sessionKey","tokenHash","ttlSeconds"],
  cardinality: "one",
  text: "SELECT public.terminal_session_set_ws_token(\n  $1::text,\n  $2::text,\n  $3::integer\n) AS ok",
  order: ["sessionKey","tokenHash","ttlSeconds"],
  marks: [[47,49],[59,61],[71,73]],
  inputs: {"sessionKey":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"tokenHash":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"ttlSeconds":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false}},
  columns: [["ok","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "ok": v[0] }),
  source: "cloudflare_workers/terminal/queries/set_terminal_ws_token.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ sessionKey: string; tokenHash: string; ttlSeconds: number }, { ok: boolean | null }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": setTerminalWsToken.StandardQuery;
};
export declare namespace setTerminalWsToken {
  type Params = { sessionKey: string; tokenHash: string; ttlSeconds: number };
  type Row = { ok: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "ok"; decode(value: string): boolean }] } }
}
