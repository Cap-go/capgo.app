// Written by `reylo generate typescript` from queries: edit the queries and run it again, never this file.
import * as reylo from "reylo/module";
import type { Json, JsonInput, Query } from "reylo";

/**
 * ```sql
 * SELECT public.expire_simulator_sessions(:orgId::uuid)
 * ```
 */
export const callExpireSimulatorSessions = reylo.definePostgresQuery({
  sql: "SELECT public.expire_simulator_sessions(:orgId::uuid)\n",
  params: ["orgId"],
  cardinality: "one",
  value: true,
  text: "SELECT public.expire_simulator_sessions($1::uuid)",
  order: ["orgId"],
  marks: [[40,42]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["expire_simulator_sessions","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "expire_simulator_sessions": v[0] }),
  source: "supabase/functions/_backend/public/queries/builds/call_expire_simulator_sessions.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string }, number | null, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": callExpireSimulatorSessions.StandardQuery;
};
export declare namespace callExpireSimulatorSessions {
  type Params = { orgId: string };
  type Row = number | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "expire_simulator_sessions"; decode(value: string): number }] } }
}

/**
 * ```sql
 * SELECT public.has_2fa_enabled(user_id => :userId::uuid) AS has_2fa_enabled
 * ```
 */
export const callHas2faEnabled = reylo.definePostgresQuery({
  sql: "SELECT public.has_2fa_enabled(user_id => :userId::uuid) AS has_2fa_enabled\n",
  params: ["userId"],
  cardinality: "one",
  text: "SELECT public.has_2fa_enabled(user_id => $1::uuid) AS has_2fa_enabled",
  order: ["userId"],
  marks: [[41,43]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["has_2fa_enabled","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "has_2fa_enabled": v[0] }),
  source: "supabase/functions/_backend/public/queries/organization/call_has_2fa_enabled.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ userId: string }, { has_2fa_enabled: boolean | null }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": callHas2faEnabled.StandardQuery;
};
export declare namespace callHas2faEnabled {
  type Params = { userId: string };
  type Row = { has_2fa_enabled: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "has_2fa_enabled"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT public.invite_user_to_org_rbac(:email::varchar, :orgId::uuid, :roleName::text) AS invite_user_to_org_rbac
 * ```
 */
export const callInviteUserToOrgRbac = reylo.definePostgresQuery({
  sql: "SELECT public.invite_user_to_org_rbac(:email::varchar, :orgId::uuid, :roleName::text) AS invite_user_to_org_rbac\n",
  params: ["email","orgId","roleName"],
  cardinality: "one",
  text: "SELECT public.invite_user_to_org_rbac($1::varchar, $2::uuid, $3::text) AS invite_user_to_org_rbac",
  order: ["email","orgId","roleName"],
  marks: [[38,40],[51,53],[61,63]],
  inputs: {"email":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"roleName":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["invite_user_to_org_rbac","text"]],
  row: (v) => ({ "invite_user_to_org_rbac": v[0] }),
  source: "supabase/functions/_backend/public/queries/organization/call_invite_user_to_org_rbac.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ email: string; orgId: string; roleName: string }, { invite_user_to_org_rbac: string | null }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": callInviteUserToOrgRbac.StandardQuery;
};
export declare namespace callInviteUserToOrgRbac {
  type Params = { email: string; orgId: string; roleName: string };
  type Row = { invite_user_to_org_rbac: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "invite_user_to_org_rbac"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT public.lock_rbac_orgs(:orgId::uuid)
 * ```
 */
export const callLockRbacOrgs = reylo.definePostgresQuery({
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
  source: "supabase/functions/_backend/public/queries/organization/call_lock_rbac_orgs.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string }, string | null, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": callLockRbacOrgs.StandardQuery;
};
export declare namespace callLockRbacOrgs {
  type Params = { orgId: string };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "lock_rbac_orgs"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT public.strip_html(:value) AS strip_html
 * ```
 */
export const callStripHtml = reylo.definePostgresQuery({
  sql: "SELECT public.strip_html(:value) AS strip_html\n",
  params: ["value"],
  cardinality: "one",
  readOnly: true,
  text: "SELECT public.strip_html($1) AS strip_html",
  order: ["value"],
  marks: [[25,27]],
  inputs: {"value":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["strip_html","text"]],
  row: (v) => ({ "strip_html": v[0] }),
  source: "supabase/functions/_backend/public/queries/organization/call_strip_html.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ value: string }, { strip_html: string | null }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": callStripHtml.StandardQuery;
};
export declare namespace callStripHtml {
  type Params = { value: string };
  type Row = { strip_html: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "strip_html"; decode(value: string): string }] } }
}

/**
 * ```sql
 * UPDATE public.app_build_credentials
 * SET owner_org = :ownerOrg,
 *     ciphertext = :ciphertext,
 *     key_version = :keyVersion,
 *     summary = :summary::jsonb,
 *     created_by = COALESCE(created_by, :createdBy::nullable(uuid)),
 *     updated_by = :updatedBy,
 *     updated_at = :updatedAt::timestamptz
 * WHERE app_id = :appId AND platform = :platform AND ciphertext = :expectedCiphertext
 * RETURNING id, updated_at, false AS inserted
 * ```
 */
export const casUpdateAppBuildCredentials = reylo.definePostgresQuery({
  sql: "UPDATE public.app_build_credentials\nSET owner_org = :ownerOrg,\n    ciphertext = :ciphertext,\n    key_version = :keyVersion,\n    summary = :summary::jsonb,\n    created_by = COALESCE(created_by, :createdBy::nullable(uuid)),\n    updated_by = :updatedBy,\n    updated_at = :updatedAt::timestamptz\nWHERE app_id = :appId AND platform = :platform AND ciphertext = :expectedCiphertext\nRETURNING id, updated_at, false AS inserted\n",
  params: ["ownerOrg","ciphertext","keyVersion","summary","createdBy","updatedBy","updatedAt","appId","platform","expectedCiphertext"],
  cardinality: "maybeOne",
  text: "UPDATE public.app_build_credentials\nSET owner_org = $1,\n    ciphertext = $2,\n    key_version = $3,\n    summary = $4::jsonb,\n    created_by = COALESCE(created_by, $5::uuid),\n    updated_by = $6,\n    updated_at = $7::timestamptz\nWHERE app_id = $8 AND platform = $9 AND ciphertext = $10\nRETURNING id, updated_at, false AS inserted",
  order: ["ownerOrg","ciphertext","keyVersion","summary","createdBy","updatedBy","updatedAt","appId","platform","expectedCiphertext"],
  marks: [[52,54],[73,75],[95,97],[113,115],[162,164],[190,192],[211,213],[242,244],[260,262],[280,283]],
  inputs: {"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"ciphertext":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"keyVersion":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"summary":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false},"createdBy":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true},"updatedBy":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true},"updatedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"platform":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"expectedCiphertext":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"],["updated_at","timestamptz"],["inserted","bool"]],
  readers: { bool: reylo.readBool, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "updated_at": v[1], "inserted": v[2] }),
  jsonWriter: reylo.jsonWriter,
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/public/queries/builds/cas_update_app_build_credentials.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{
  ownerOrg: string;
  /** AES-256-GCM envelope (v1:<iv>:<ciphertext>) of the credentials JSON, AAD bound to app_id and platform. Never decrypted in SQL. */
  ciphertext: string;
  /** Fingerprint of the BUILD_CREDENTIALS_ENCRYPTION_KEY that sealed ciphertext, used for key rotation. */
  keyVersion: string;
  /** Non-secret facts only: credential key names, iOS distribution, team id, upload method. Never secret values. */
  summary: JsonInput;
  createdBy?: string | null;
  updatedBy?: string | null;
  updatedAt: string;
  appId: string;
  platform: string;
  expectedCiphertext: string;
}, { id: string; updated_at: string; inserted: false }, "maybeOne", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "app_id" | "ciphertext" | "created_at" | "id" | "key_version" | "owner_org" | "platform" | "summary" | "updated_at"; table: "app_build_credentials" };
  "23503": { constraint: "app_build_credentials_app_id_fkey" | "app_build_credentials_created_by_fkey" | "app_build_credentials_updated_by_fkey"; table: "app_build_credentials" | "apps" | "users" };
  "23505": { constraint: "app_build_credentials_app_platform_key" | "app_build_credentials_pkey"; table: "app_build_credentials" };
  "23514": { constraint: "app_build_credentials_platform_check"; table: "app_build_credentials" };
}>> & {
  readonly source: string;
  readonly "~standard": casUpdateAppBuildCredentials.StandardQuery;
};
export declare namespace casUpdateAppBuildCredentials {
  type Params = {
    ownerOrg: string;
    /** AES-256-GCM envelope (v1:<iv>:<ciphertext>) of the credentials JSON, AAD bound to app_id and platform. Never decrypted in SQL. */
    ciphertext: string;
    /** Fingerprint of the BUILD_CREDENTIALS_ENCRYPTION_KEY that sealed ciphertext, used for key rotation. */
    keyVersion: string;
    /** Non-secret facts only: credential key names, iOS distribution, team id, upload method. Never secret values. */
    summary: JsonInput;
    createdBy?: string | null;
    updatedBy?: string | null;
    updatedAt: string;
    appId: string;
    platform: string;
    expectedCiphertext: string;
  };
  type Row = { id: string; updated_at: string; inserted: false };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "app_id" | "ciphertext" | "created_at" | "id" | "key_version" | "owner_org" | "platform" | "summary" | "updated_at"; table: "app_build_credentials" };
    "23503": { constraint: "app_build_credentials_app_id_fkey" | "app_build_credentials_created_by_fkey" | "app_build_credentials_updated_by_fkey"; table: "app_build_credentials" | "apps" | "users" };
    "23505": { constraint: "app_build_credentials_app_platform_key" | "app_build_credentials_pkey"; table: "app_build_credentials" };
    "23514": { constraint: "app_build_credentials_platform_check"; table: "app_build_credentials" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "inserted"; decode(value: string): false }] } }
}

/**
 * ```sql
 * SELECT public.apikey_has_global_permission(:apikey::text, public.rbac_perm_org_create()) AS allowed
 * ```
 */
export const checkApikeyGlobalOrgCreatePermission = reylo.definePostgresQuery({
  sql: "SELECT public.apikey_has_global_permission(:apikey::text, public.rbac_perm_org_create()) AS allowed\n",
  params: ["apikey"],
  cardinality: "one",
  text: "SELECT public.apikey_has_global_permission($1::text, public.rbac_perm_org_create()) AS allowed",
  order: ["apikey"],
  marks: [[43,45]],
  inputs: {"apikey":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["allowed","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "allowed": v[0] }),
  source: "supabase/functions/_backend/public/queries/organization/check_apikey_global_org_create_permission.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ apikey: string }, { allowed: boolean | null }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": checkApikeyGlobalOrgCreatePermission.StandardQuery;
};
export declare namespace checkApikeyGlobalOrgCreatePermission {
  type Params = { apikey: string };
  type Row = { allowed: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "allowed"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT EXISTS (
 *   SELECT 1
 *   FROM public.role_bindings
 *   WHERE principal_type = public.rbac_principal_apikey()
 *     AND principal_id = :rbacId::uuid
 *     AND scope_type <> public.rbac_scope_org()
 *     AND (expires_at IS NULL OR expires_at > now())
 * ) AS has_app_scope
 * ```
 */
export const checkApikeyHasAppScopedBinding = reylo.definePostgresQuery({
  sql: "SELECT EXISTS (\n  SELECT 1\n  FROM public.role_bindings\n  WHERE principal_type = public.rbac_principal_apikey()\n    AND principal_id = :rbacId::uuid\n    AND scope_type <> public.rbac_scope_org()\n    AND (expires_at IS NULL OR expires_at > now())\n) AS has_app_scope\n",
  params: ["rbacId"],
  cardinality: "one",
  text: "SELECT EXISTS (\n  SELECT 1\n  FROM public.role_bindings\n  WHERE principal_type = public.rbac_principal_apikey()\n    AND principal_id = $1::uuid\n    AND scope_type <> public.rbac_scope_org()\n    AND (expires_at IS NULL OR expires_at > now())\n) AS has_app_scope",
  order: ["rbacId"],
  marks: [[134,136]],
  inputs: {"rbacId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["has_app_scope","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "has_app_scope": v[0] }),
  source: "supabase/functions/_backend/public/queries/webhooks/check_apikey_has_app_scoped_binding.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ rbacId: string }, { has_app_scope: boolean }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": checkApikeyHasAppScopedBinding.StandardQuery;
};
export declare namespace checkApikeyHasAppScopedBinding {
  type Params = { rbacId: string };
  type Row = { has_app_scope: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "has_app_scope"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT public.apikey_has_current_org_create_capability(:rbacId::uuid) AS allowed
 * ```
 */
export const checkApikeyOrgCreateCapability = reylo.definePostgresQuery({
  sql: "SELECT public.apikey_has_current_org_create_capability(:rbacId::uuid) AS allowed\n",
  params: ["rbacId"],
  cardinality: "one",
  readOnly: true,
  text: "SELECT public.apikey_has_current_org_create_capability($1::uuid) AS allowed",
  order: ["rbacId"],
  marks: [[55,57]],
  inputs: {"rbacId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["allowed","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "allowed": v[0] }),
  source: "supabase/functions/_backend/public/queries/builds/check_apikey_org_create_capability.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ rbacId: string }, { allowed: boolean | null }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": checkApikeyOrgCreateCapability.StandardQuery;
};
export declare namespace checkApikeyOrgCreateCapability {
  type Params = { rbacId: string };
  type Row = { allowed: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "allowed"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT EXISTS (
 *   SELECT 1
 *   FROM public.apps
 *   WHERE app_id = :appId
 * ) AS exists
 * ```
 */
export const checkAppExistsForSupportLogs = reylo.definePostgresQuery({
  sql: "SELECT EXISTS (\n  SELECT 1\n  FROM public.apps\n  WHERE app_id = :appId\n) AS exists\n",
  params: ["appId"],
  cardinality: "one",
  text: "SELECT EXISTS (\n  SELECT 1\n  FROM public.apps\n  WHERE app_id = $1\n) AS exists",
  order: ["appId"],
  marks: [[63,65]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["exists","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "exists": v[0] }),
  source: "supabase/functions/_backend/public/queries/builds/check_app_exists_for_support_logs.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, { exists: boolean }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": checkAppExistsForSupportLogs.StandardQuery;
};
export declare namespace checkAppExistsForSupportLogs {
  type Params = { appId: string };
  type Row = { exists: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "exists"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT
 *   k.user_id::text AS user_id,
 *   k.name AS name,
 *   public.is_apikey_expired(k.expires_at) AS expired,
 *   public.rbac_has_permission(
 *     public.rbac_principal_apikey(),
 *     k.rbac_id,
 *     :permission,
 *     a.owner_org,
 *     a.app_id,
 *     NULL::bigint
 *   ) AS allowed
 * FROM public.apikeys AS k
 * JOIN public.apps AS a ON a.app_id = :appId
 * WHERE k.id = :apikeyId
 * LIMIT 1
 * ```
 */
export const checkBuildCredentialsUploadTokenAuth = reylo.definePostgresQuery({
  sql: "SELECT\n  k.user_id::text AS user_id,\n  k.name AS name,\n  public.is_apikey_expired(k.expires_at) AS expired,\n  public.rbac_has_permission(\n    public.rbac_principal_apikey(),\n    k.rbac_id,\n    :permission,\n    a.owner_org,\n    a.app_id,\n    NULL::bigint\n  ) AS allowed\nFROM public.apikeys AS k\nJOIN public.apps AS a ON a.app_id = :appId\nWHERE k.id = :apikeyId\nLIMIT 1\n",
  params: ["permission","appId","apikeyId"],
  cardinality: "maybeOne",
  text: "SELECT\n  k.user_id::text AS user_id,\n  k.name AS name,\n  public.is_apikey_expired(k.expires_at) AS expired,\n  public.rbac_has_permission(\n    public.rbac_principal_apikey(),\n    k.rbac_id,\n    $1,\n    a.owner_org,\n    a.app_id,\n    NULL::bigint\n  ) AS allowed\nFROM public.apikeys AS k\nJOIN public.apps AS a ON a.app_id = $2\nWHERE k.id = $3\nLIMIT 1",
  order: ["permission","appId","apikeyId"],
  marks: [[193,195],[321,323],[337,339]],
  inputs: {"permission":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"apikeyId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["user_id","text"],["name","text"],["expired","bool"],["allowed","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "user_id": v[0], "name": v[1], "expired": v[2], "allowed": v[3] }),
  source: "supabase/functions/_backend/public/queries/builds/check_build_credentials_upload_token_auth.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ permission: string; appId: string; apikeyId: number | bigint | string }, { user_id: string; name: string; expired: boolean | null; allowed: boolean | null }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": checkBuildCredentialsUploadTokenAuth.StandardQuery;
};
export declare namespace checkBuildCredentialsUploadTokenAuth {
  type Params = { permission: string; appId: string; apikeyId: number | bigint | string };
  type Row = { user_id: string; name: string; expired: boolean | null; allowed: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "user_id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "expired"; decode(value: string): boolean }, { readonly name: "allowed"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT public.is_allowed_action_org_action(orgid => :orgId, actions => :actions::public.action_type[], appid => :appId) AS allowed
 * ```
 */
export const checkOrgBuildTimeActionAllowed = reylo.definePostgresQuery({
  sql: "SELECT public.is_allowed_action_org_action(orgid => :orgId, actions => :actions::public.action_type[], appid => :appId) AS allowed\n",
  params: ["orgId","actions","appId"],
  cardinality: "one",
  text: "SELECT public.is_allowed_action_org_action(orgid => $1, actions => $2::public.action_type[], appid => $3) AS allowed",
  order: ["orgId","actions","appId"],
  marks: [[52,54],[67,69],[102,104]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"actions":{"type":{"kind":"array","element":{"type":{"kind":"enum","type":{"kind":"text"},"values":[{"value":"mau"},{"value":"storage"},{"value":"bandwidth"},{"value":"build_time"}],"label":"public.action_type"},"nullable":true},"label":"public._action_type"},"kind":"text[]","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false}},
  columns: [["allowed","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "allowed": v[0] }),
  source: "supabase/functions/_backend/public/queries/builds/check_org_build_time_action_allowed.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string; actions: ("mau" | "storage" | "bandwidth" | "build_time")[]; appId: string }, { allowed: boolean | null }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": checkOrgBuildTimeActionAllowed.StandardQuery;
};
export declare namespace checkOrgBuildTimeActionAllowed {
  type Params = { orgId: string; actions: ("mau" | "storage" | "bandwidth" | "build_time")[]; appId: string };
  type Row = { allowed: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "allowed"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT input.ord, public.is_paying_and_good_plan_org(orgid => input.org_id) AS is_paying_and_good_plan_org
 * FROM unnest(:orgIds::uuid[]) WITH ORDINALITY AS input(org_id, ord)
 * ORDER BY input.ord
 * ```
 */
export const checkOrgsPayingAndGoodPlan = reylo.definePostgresQuery({
  sql: "SELECT input.ord, public.is_paying_and_good_plan_org(orgid => input.org_id) AS is_paying_and_good_plan_org\nFROM unnest(:orgIds::uuid[]) WITH ORDINALITY AS input(org_id, ord)\nORDER BY input.ord\n",
  params: ["orgIds"],
  cardinality: "many",
  text: "SELECT input.ord, public.is_paying_and_good_plan_org(orgid => input.org_id) AS is_paying_and_good_plan_org\nFROM unnest($1::uuid[]) WITH ORDINALITY AS input(org_id, ord)\nORDER BY input.ord",
  order: ["orgIds"],
  marks: [[119,121]],
  inputs: {"orgIds":{"type":{"kind":"array","element":{"type":{"kind":"uuid","label":"uuid"},"nullable":true},"label":"_uuid"},"kind":"text[]","nullable":false}},
  columns: [["ord","int8"],["is_paying_and_good_plan_org","bool"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8 },
  row: (v) => ({ "ord": v[0], "is_paying_and_good_plan_org": v[1] }),
  source: "supabase/functions/_backend/public/queries/statistics/check_orgs_paying_and_good_plan.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgIds: string[] }, { ord: bigint; is_paying_and_good_plan_org: boolean | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": checkOrgsPayingAndGoodPlan.StandardQuery;
};
export declare namespace checkOrgsPayingAndGoodPlan {
  type Params = { orgIds: string[] };
  type Row = { ord: bigint; is_paying_and_good_plan_org: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "ord"; decode(value: string): bigint }, { readonly name: "is_paying_and_good_plan_org"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT
 *   to_regclass(:queueTable) IS NOT NULL AS queue_table_exists,
 *   to_regclass(:archiveTable) IS NOT NULL AS archive_table_exists
 * ```
 */
export const checkPgmqTablesExist = reylo.definePostgresQuery({
  sql: "SELECT\n  to_regclass(:queueTable) IS NOT NULL AS queue_table_exists,\n  to_regclass(:archiveTable) IS NOT NULL AS archive_table_exists\n",
  params: ["queueTable","archiveTable"],
  cardinality: "one",
  readOnly: true,
  text: "SELECT\n  to_regclass($1) IS NOT NULL AS queue_table_exists,\n  to_regclass($2) IS NOT NULL AS archive_table_exists",
  order: ["queueTable","archiveTable"],
  marks: [[21,23],[74,76]],
  inputs: {"queueTable":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"archiveTable":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["queue_table_exists","bool"],["archive_table_exists","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "queue_table_exists": v[0], "archive_table_exists": v[1] }),
  source: "supabase/functions/_backend/public/queries/queue_health/check_pgmq_tables_exist.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ queueTable: string; archiveTable: string }, { queue_table_exists: boolean; archive_table_exists: boolean }, "one", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": checkPgmqTablesExist.StandardQuery;
};
export declare namespace checkPgmqTablesExist {
  type Params = { queueTable: string; archiveTable: string };
  type Row = { queue_table_exists: boolean; archive_table_exists: boolean };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "queue_table_exists"; decode(value: string): boolean }, { readonly name: "archive_table_exists"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * UPDATE public.build_requests
 * SET ai_analyzed = true
 * WHERE builder_job_id = :jobId AND app_id = :appId AND ai_analyzed = false
 * RETURNING builder_job_id
 * ```
 */
export const claimBuildAiAnalyzed = reylo.definePostgresQuery({
  sql: "UPDATE public.build_requests\nSET ai_analyzed = true\nWHERE builder_job_id = :jobId AND app_id = :appId AND ai_analyzed = false\nRETURNING builder_job_id\n",
  params: ["jobId","appId"],
  cardinality: "many",
  text: "UPDATE public.build_requests\nSET ai_analyzed = true\nWHERE builder_job_id = $1 AND app_id = $2 AND ai_analyzed = false\nRETURNING builder_job_id",
  order: ["jobId","appId"],
  marks: [[75,77],[91,93]],
  inputs: {"jobId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["builder_job_id","text"]],
  row: (v) => ({ "builder_job_id": v[0] }),
  source: "supabase/functions/_backend/public/queries/builds/claim_build_ai_analyzed.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ jobId: string; appId: string }, { builder_job_id: string | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": claimBuildAiAnalyzed.StandardQuery;
};
export declare namespace claimBuildAiAnalyzed {
  type Params = { jobId: string; appId: string };
  type Row = { builder_job_id: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "builder_job_id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * WITH pruned AS (
 *   DELETE FROM public.build_credentials_upload_token_uses
 *   WHERE nonce IN (
 *     SELECT nonce FROM public.build_credentials_upload_token_uses
 *     WHERE expires_at < now()
 *     ORDER BY expires_at
 *     LIMIT 100
 *   )
 * )
 * INSERT INTO public.build_credentials_upload_token_uses (nonce, app_id, expires_at)
 * VALUES (:nonce, :appId, to_timestamp(:expSeconds))
 * ON CONFLICT (nonce) DO NOTHING
 * RETURNING nonce
 * ```
 */
export const consumeBuildCredentialsUploadToken = reylo.definePostgresQuery({
  sql: "WITH pruned AS (\n  DELETE FROM public.build_credentials_upload_token_uses\n  WHERE nonce IN (\n    SELECT nonce FROM public.build_credentials_upload_token_uses\n    WHERE expires_at < now()\n    ORDER BY expires_at\n    LIMIT 100\n  )\n)\nINSERT INTO public.build_credentials_upload_token_uses (nonce, app_id, expires_at)\nVALUES (:nonce, :appId, to_timestamp(:expSeconds))\nON CONFLICT (nonce) DO NOTHING\nRETURNING nonce\n",
  params: ["nonce","appId","expSeconds"],
  cardinality: "maybeOne",
  text: "WITH pruned AS (\n  DELETE FROM public.build_credentials_upload_token_uses\n  WHERE nonce IN (\n    SELECT nonce FROM public.build_credentials_upload_token_uses\n    WHERE expires_at < now()\n    ORDER BY expires_at\n    LIMIT 100\n  )\n)\nINSERT INTO public.build_credentials_upload_token_uses (nonce, app_id, expires_at)\nVALUES ($1, $2, to_timestamp($3))\nON CONFLICT (nonce) DO NOTHING\nRETURNING nonce",
  order: ["nonce","appId","expSeconds"],
  marks: [[322,324],[326,328],[343,345]],
  inputs: {"nonce":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"expSeconds":{"type":{"kind":"float","exponent_bits":11,"mantissa_bits":52,"infinity":true,"nan":true,"label":"float8"},"kind":"float","nullable":false}},
  columns: [["nonce","text"]],
  row: (v) => ({ "nonce": v[0] }),
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  source: "supabase/functions/_backend/public/queries/builds/consume_build_credentials_upload_token.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ nonce: string; appId: string; expSeconds: number }, { nonce: string }, "maybeOne", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "app_id" | "expires_at" | "nonce" | "used_at"; table: "build_credentials_upload_token_uses" };
  "23505": { constraint: "build_credentials_upload_token_uses_pkey"; table: "build_credentials_upload_token_uses" };
  "23514": { table: "build_credentials_upload_token_uses" };
}>> & {
  readonly source: string;
  readonly "~standard": consumeBuildCredentialsUploadToken.StandardQuery;
};
export declare namespace consumeBuildCredentialsUploadToken {
  type Params = { nonce: string; appId: string; expSeconds: number };
  type Row = { nonce: string };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "app_id" | "expires_at" | "nonce" | "used_at"; table: "build_credentials_upload_token_uses" };
    "23505": { constraint: "build_credentials_upload_token_uses_pkey"; table: "build_credentials_upload_token_uses" };
    "23514": { table: "build_credentials_upload_token_uses" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "nonce"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT COUNT(*)::bigint AS count
 * FROM public.app_versions
 * ```
 */
export const countAppVersionsCanary = reylo.definePostgresQuery({
  sql: "SELECT COUNT(*)::bigint AS count\nFROM public.app_versions\n",
  params: [],
  cardinality: "one",
  text: "SELECT COUNT(*)::bigint AS count\nFROM public.app_versions",
  order: [],
  marks: [],
  inputs: {},
  columns: [["count","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "count": v[0] }),
  source: "supabase/functions/_backend/public/queries/replication/count_app_versions_canary.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<Record<never, never>, { count: bigint }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": countAppVersionsCanary.StandardQuery;
};
export declare namespace countAppVersionsCanary {
  type Params = Record<never, never>;
  type Row = { count: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "count"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * SELECT count(*)::int AS count
 * FROM public.webhook_deliveries
 * WHERE webhook_id = :webhookId
 * ```
 */
export const countWebhookDeliveries = reylo.definePostgresQuery({
  sql: "SELECT count(*)::int AS count\nFROM public.webhook_deliveries\nWHERE webhook_id = :webhookId\n",
  params: ["webhookId"],
  cardinality: "one",
  readOnly: true,
  text: "SELECT count(*)::int AS count\nFROM public.webhook_deliveries\nWHERE webhook_id = $1",
  order: ["webhookId"],
  marks: [[80,82]],
  inputs: {"webhookId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["count","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "count": v[0] }),
  source: "supabase/functions/_backend/public/queries/webhooks/count_webhook_deliveries.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ webhookId: string }, { count: number }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": countWebhookDeliveries.StandardQuery;
};
export declare namespace countWebhookDeliveries {
  type Params = { webhookId: string };
  type Row = { count: number };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "count"; decode(value: string): number }] } }
}

/**
 * ```sql
 * SELECT count(*)::int AS count
 * FROM public.webhook_deliveries
 * WHERE webhook_id = :webhookId AND status = :status
 * ```
 */
export const countWebhookDeliveriesByStatus = reylo.definePostgresQuery({
  sql: "SELECT count(*)::int AS count\nFROM public.webhook_deliveries\nWHERE webhook_id = :webhookId AND status = :status\n",
  params: ["webhookId","status"],
  cardinality: "one",
  readOnly: true,
  text: "SELECT count(*)::int AS count\nFROM public.webhook_deliveries\nWHERE webhook_id = $1 AND status = $2",
  order: ["webhookId","status"],
  marks: [[80,82],[96,98]],
  inputs: {"webhookId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"status":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["count","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "count": v[0] }),
  source: "supabase/functions/_backend/public/queries/webhooks/count_webhook_deliveries_by_status.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ webhookId: string; status: string }, { count: number }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": countWebhookDeliveriesByStatus.StandardQuery;
};
export declare namespace countWebhookDeliveriesByStatus {
  type Params = { webhookId: string; status: string };
  type Row = { count: number };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "count"; decode(value: string): number }] } }
}

/**
 * ```sql
 * DELETE FROM public.app_build_credentials AS cred
 * WHERE cred.app_id = :appId AND cred.platform = :platform
 * RETURNING cred.id,
 *   COALESCE((SELECT a.owner_org FROM public.apps AS a WHERE a.app_id = cred.app_id), cred.owner_org) AS owner_org,
 *   cred.summary,
 *   cred.updated_at
 * ```
 */
export const deleteAppBuildCredentials = reylo.definePostgresQuery({
  sql: "DELETE FROM public.app_build_credentials AS cred\nWHERE cred.app_id = :appId AND cred.platform = :platform\nRETURNING cred.id,\n  COALESCE((SELECT a.owner_org FROM public.apps AS a WHERE a.app_id = cred.app_id), cred.owner_org) AS owner_org,\n  cred.summary,\n  cred.updated_at\n",
  params: ["appId","platform"],
  cardinality: "maybeOne",
  text: "DELETE FROM public.app_build_credentials AS cred\nWHERE cred.app_id = $1 AND cred.platform = $2\nRETURNING cred.id,\n  COALESCE((SELECT a.owner_org FROM public.apps AS a WHERE a.app_id = cred.app_id), cred.owner_org) AS owner_org,\n  cred.summary,\n  cred.updated_at",
  order: ["appId","platform"],
  marks: [[69,71],[92,94]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"platform":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"],["owner_org","text"],["summary","json"],["updated_at","timestamptz"]],
  readers: { json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "owner_org": v[1], "summary": v[2], "updated_at": v[3] }),
  source: "supabase/functions/_backend/public/queries/builds/delete_app_build_credentials.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; platform: string }, {
  id: string;
  owner_org: string;
  /** Non-secret facts only: credential key names, iOS distribution, team id, upload method. Never secret values. */
  summary: Json;
  updated_at: string;
}, "maybeOne", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "app_id" | "ciphertext" | "created_at" | "id" | "key_version" | "owner_org" | "platform" | "summary" | "updated_at"; table: "app_build_credentials" };
  "23503": { constraint: "app_build_credentials_app_id_fkey" | "app_build_credentials_created_by_fkey" | "app_build_credentials_updated_by_fkey"; table: "app_build_credentials" | "apps" | "users" };
  "23505": { constraint: "app_build_credentials_app_platform_key" | "app_build_credentials_pkey"; table: "app_build_credentials" };
  "23514": { constraint: "app_build_credentials_platform_check"; table: "app_build_credentials" };
}>> & {
  readonly source: string;
  readonly "~standard": deleteAppBuildCredentials.StandardQuery;
};
export declare namespace deleteAppBuildCredentials {
  type Params = { appId: string; platform: string };
  type Row = {
    id: string;
    owner_org: string;
    /** Non-secret facts only: credential key names, iOS distribution, team id, upload method. Never secret values. */
    summary: Json;
    updated_at: string;
  };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "app_id" | "ciphertext" | "created_at" | "id" | "key_version" | "owner_org" | "platform" | "summary" | "updated_at"; table: "app_build_credentials" };
    "23503": { constraint: "app_build_credentials_app_id_fkey" | "app_build_credentials_created_by_fkey" | "app_build_credentials_updated_by_fkey"; table: "app_build_credentials" | "apps" | "users" };
    "23505": { constraint: "app_build_credentials_app_platform_key" | "app_build_credentials_pkey"; table: "app_build_credentials" };
    "23514": { constraint: "app_build_credentials_platform_check"; table: "app_build_credentials" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "summary"; decode(value: string): Json }, { readonly name: "updated_at"; decode(value: string): string }] } }
}

/**
 * ```sql
 * DELETE FROM public.app_code_sync AS cs
 * WHERE cs.app_id = :appId
 * RETURNING cs.owner_org AS row_owner_org,
 *   COALESCE((SELECT a.owner_org FROM public.apps AS a WHERE a.app_id = cs.app_id), cs.owner_org) AS current_owner_org,
 *   cs.repository,
 *   cs.branch
 * ```
 */
export const deleteAppCodeSync = reylo.definePostgresQuery({
  sql: "DELETE FROM public.app_code_sync AS cs\nWHERE cs.app_id = :appId\nRETURNING cs.owner_org AS row_owner_org,\n  COALESCE((SELECT a.owner_org FROM public.apps AS a WHERE a.app_id = cs.app_id), cs.owner_org) AS current_owner_org,\n  cs.repository,\n  cs.branch\n",
  params: ["appId"],
  cardinality: "maybeOne",
  text: "DELETE FROM public.app_code_sync AS cs\nWHERE cs.app_id = $1\nRETURNING cs.owner_org AS row_owner_org,\n  COALESCE((SELECT a.owner_org FROM public.apps AS a WHERE a.app_id = cs.app_id), cs.owner_org) AS current_owner_org,\n  cs.repository,\n  cs.branch",
  order: ["appId"],
  marks: [[57,59]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["row_owner_org","text"],["current_owner_org","text"],["repository","text"],["branch","text"]],
  row: (v) => ({ "row_owner_org": v[0], "current_owner_org": v[1], "repository": v[2], "branch": v[3] }),
  source: "supabase/functions/_backend/public/queries/builds/delete_app_code_sync.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, { row_owner_org: string; current_owner_org: string; repository: string; branch: string }, "maybeOne", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "app_id" | "branch" | "ciphertext" | "created_at" | "key_version" | "owner_org" | "provider" | "repository" | "updated_at"; table: "app_code_sync" };
  "23503": { constraint: "app_code_sync_app_id_fkey" | "app_code_sync_created_by_fkey" | "app_code_sync_updated_by_fkey"; table: "app_code_sync" | "apps" | "users" };
  "23505": { constraint: "app_code_sync_pkey"; table: "app_code_sync" };
  "23514": { constraint: "app_code_sync_provider_check" | "app_code_sync_repository_check"; table: "app_code_sync" };
}>> & {
  readonly source: string;
  readonly "~standard": deleteAppCodeSync.StandardQuery;
};
export declare namespace deleteAppCodeSync {
  type Params = { appId: string };
  type Row = { row_owner_org: string; current_owner_org: string; repository: string; branch: string };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "app_id" | "branch" | "ciphertext" | "created_at" | "key_version" | "owner_org" | "provider" | "repository" | "updated_at"; table: "app_code_sync" };
    "23503": { constraint: "app_code_sync_app_id_fkey" | "app_code_sync_created_by_fkey" | "app_code_sync_updated_by_fkey"; table: "app_code_sync" | "apps" | "users" };
    "23505": { constraint: "app_code_sync_pkey"; table: "app_code_sync" };
    "23514": { constraint: "app_code_sync_provider_check" | "app_code_sync_repository_check"; table: "app_code_sync" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "row_owner_org"; decode(value: string): string }, { readonly name: "current_owner_org"; decode(value: string): string }, { readonly name: "repository"; decode(value: string): string }, { readonly name: "branch"; decode(value: string): string }] } }
}

/**
 * ```sql
 * DELETE FROM public.build_ios_devices
 * WHERE app_id = :appId AND upper(udid) = :udid
 * RETURNING udid
 * ```
 */
export const deleteBuildIosDevice = reylo.definePostgresQuery({
  sql: "DELETE FROM public.build_ios_devices\nWHERE app_id = :appId AND upper(udid) = :udid\nRETURNING udid\n",
  params: ["appId","udid"],
  cardinality: "many",
  text: "DELETE FROM public.build_ios_devices\nWHERE app_id = $1 AND upper(udid) = $2\nRETURNING udid",
  order: ["appId","udid"],
  marks: [[52,54],[73,75]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"udid":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["udid","text"]],
  row: (v) => ({ "udid": v[0] }),
  source: "supabase/functions/_backend/public/queries/builds/delete_build_ios_device.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; udid: string }, { udid: string }, "many", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "app_id" | "created_at" | "id" | "name" | "os_version" | "owner_org" | "product" | "status" | "udid" | "updated_at"; table: "build_ios_devices" };
  "23503": { constraint: "build_ios_devices_app_id_fkey"; table: "apps" | "build_ios_devices" };
  "23505": { constraint: "build_ios_devices_app_udid_key" | "build_ios_devices_pkey"; table: "build_ios_devices" };
  "23514": { constraint: "build_ios_devices_status_check" | "build_ios_devices_udid_check"; table: "build_ios_devices" };
}>> & {
  readonly source: string;
  readonly "~standard": deleteBuildIosDevice.StandardQuery;
};
export declare namespace deleteBuildIosDevice {
  type Params = { appId: string; udid: string };
  type Row = { udid: string };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "app_id" | "created_at" | "id" | "name" | "os_version" | "owner_org" | "product" | "status" | "udid" | "updated_at"; table: "build_ios_devices" };
    "23503": { constraint: "build_ios_devices_app_id_fkey"; table: "apps" | "build_ios_devices" };
    "23505": { constraint: "build_ios_devices_app_udid_key" | "build_ios_devices_pkey"; table: "build_ios_devices" };
    "23514": { constraint: "build_ios_devices_status_check" | "build_ios_devices_udid_check"; table: "build_ios_devices" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "udid"; decode(value: string): string }] } }
}

/**
 * ```sql
 * DELETE FROM public.org_users
 * WHERE user_id = :userId::uuid
 *   AND org_id = :orgId::uuid
 *   AND app_id IS NULL
 *   AND channel_id IS NULL
 * RETURNING org_id, user_id
 * ```
 */
export const deleteOrgBaseMembership = reylo.definePostgresQuery({
  sql: "DELETE FROM public.org_users\nWHERE user_id = :userId::uuid\n  AND org_id = :orgId::uuid\n  AND app_id IS NULL\n  AND channel_id IS NULL\nRETURNING org_id, user_id\n",
  params: ["userId","orgId"],
  cardinality: "many",
  text: "DELETE FROM public.org_users\nWHERE user_id = $1::uuid\n  AND org_id = $2::uuid\n  AND app_id IS NULL\n  AND channel_id IS NULL\nRETURNING org_id, user_id",
  order: ["userId","orgId"],
  marks: [[45,47],[69,71]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["org_id","text"],["user_id","text"]],
  row: (v) => ({ "org_id": v[0], "user_id": v[1] }),
  source: "supabase/functions/_backend/public/queries/organization/delete_org_base_membership.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ userId: string; orgId: string }, { org_id: string; user_id: string }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": deleteOrgBaseMembership.StandardQuery;
};
export declare namespace deleteOrgBaseMembership {
  type Params = { userId: string; orgId: string };
  type Row = { org_id: string; user_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "org_id"; decode(value: string): string }, { readonly name: "user_id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * DELETE FROM public.orgs
 * WHERE id = :orgId
 * RETURNING id
 * ```
 */
export const deleteOrgById = reylo.definePostgresQuery({
  sql: "DELETE FROM public.orgs\nWHERE id = :orgId\nRETURNING id\n",
  params: ["orgId"],
  cardinality: "maybeOne",
  text: "DELETE FROM public.orgs\nWHERE id = $1\nRETURNING id",
  order: ["orgId"],
  marks: [[35,37]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  source: "supabase/functions/_backend/public/queries/organization/delete_org_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string }, { id: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": deleteOrgById.StandardQuery;
};
export declare namespace deleteOrgById {
  type Params = { orgId: string };
  type Row = { id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * DELETE FROM public.stripe_info
 * WHERE customer_id = :customerId
 * ```
 */
export const deletePendingStripeInfo = reylo.definePostgresQuery({
  sql: "DELETE FROM public.stripe_info\nWHERE customer_id = :customerId\n",
  params: ["customerId"],
  cardinality: "none",
  text: "DELETE FROM public.stripe_info\nWHERE customer_id = $1",
  order: ["customerId"],
  marks: [[51,53]],
  inputs: {"customerId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/public/queries/organization/delete_pending_stripe_info.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ customerId: string }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": deletePendingStripeInfo.StandardQuery;
};
export declare namespace deletePendingStripeInfo {
  type Params = { customerId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * DELETE FROM public.webhooks
 * WHERE id = :webhookId AND org_id = :orgId
 * RETURNING id
 * ```
 */
export const deleteWebhookByIdAndOrg = reylo.definePostgresQuery({
  sql: "DELETE FROM public.webhooks\nWHERE id = :webhookId AND org_id = :orgId\nRETURNING id\n",
  params: ["webhookId","orgId"],
  cardinality: "maybeOne",
  text: "DELETE FROM public.webhooks\nWHERE id = $1 AND org_id = $2\nRETURNING id",
  order: ["webhookId","orgId"],
  marks: [[39,41],[55,57]],
  inputs: {"webhookId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  source: "supabase/functions/_backend/public/queries/webhooks/delete_webhook_by_id_and_org.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ webhookId: string; orgId: string }, { id: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": deleteWebhookByIdAndOrg.StandardQuery;
};
export declare namespace deleteWebhookByIdAndOrg {
  type Params = { webhookId: string; orgId: string };
  type Row = { id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id
 * FROM public.users
 * WHERE email = :email
 * LIMIT 2
 * ```
 *
 * Postgres reads every row of users: no index serves its filter (email)::text = :email.
 */
export const findUserIdByEmail = reylo.definePostgresQuery({
  sql: "SELECT id\nFROM public.users\nWHERE email = :email\nLIMIT 2\n",
  params: ["email"],
  cardinality: "many",
  text: "SELECT id\nFROM public.users\nWHERE email = $1\nLIMIT 2",
  order: ["email"],
  marks: [[42,44]],
  inputs: {"email":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  key: ["id"],
  source: "supabase/functions/_backend/public/queries/organization/find_user_id_by_email.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ email: string }, { id: string }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": findUserIdByEmail.StandardQuery;
};
export declare namespace findUserIdByEmail {
  type Params = { email: string };
  type Row = { id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT app_id
 * FROM public.get_accessible_apps_for_apikey_v2(apikey => :apikey::text)
 * ```
 */
export const getAccessibleAppsForApikeyRpc = reylo.definePostgresQuery({
  sql: "SELECT app_id\nFROM public.get_accessible_apps_for_apikey_v2(apikey => :apikey::text)\n",
  params: ["apikey"],
  cardinality: "many",
  text: "SELECT app_id\nFROM public.get_accessible_apps_for_apikey_v2(apikey => $1::text)",
  order: ["apikey"],
  marks: [[70,72]],
  inputs: {"apikey":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["app_id","text"]],
  row: (v) => ({ "app_id": v[0] }),
  source: "supabase/functions/_backend/public/queries/statistics/get_accessible_apps_for_apikey_rpc.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ apikey: string }, { app_id: string | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getAccessibleAppsForApikeyRpc.StandardQuery;
};
export declare namespace getAccessibleAppsForApikeyRpc {
  type Params = { apikey: string };
  type Row = { app_id: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id, platform, ciphertext, key_version, summary, created_at, updated_at, created_by
 * FROM public.app_build_credentials
 * WHERE app_id = :appId AND platform = :platform
 * ```
 */
export const getAppBuildCredentialsBeforeWrite = reylo.definePostgresQuery({
  sql: "SELECT id, platform, ciphertext, key_version, summary, created_at, updated_at, created_by\nFROM public.app_build_credentials\nWHERE app_id = :appId AND platform = :platform\n",
  params: ["appId","platform"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT id, platform, ciphertext, key_version, summary, created_at, updated_at, created_by\nFROM public.app_build_credentials\nWHERE app_id = $1 AND platform = $2",
  order: ["appId","platform"],
  marks: [[139,141],[157,159]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"platform":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"],["platform","text"],["ciphertext","text"],["key_version","text"],["summary","json"],["created_at","timestamptz"],["updated_at","timestamptz"],["created_by","text"]],
  readers: { json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "platform": v[1], "ciphertext": v[2], "key_version": v[3], "summary": v[4], "created_at": v[5], "updated_at": v[6], "created_by": v[7] }),
  source: "supabase/functions/_backend/public/queries/builds/get_app_build_credentials_before_write.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; platform: string }, {
  id: string;
  platform: "ios" | "android";
  /** AES-256-GCM envelope (v1:<iv>:<ciphertext>) of the credentials JSON, AAD bound to app_id and platform. Never decrypted in SQL. */
  ciphertext: string;
  /** Fingerprint of the BUILD_CREDENTIALS_ENCRYPTION_KEY that sealed ciphertext, used for key rotation. */
  key_version: string;
  /** Non-secret facts only: credential key names, iOS distribution, team id, upload method. Never secret values. */
  summary: Json;
  created_at: string;
  updated_at: string;
  created_by: string | null;
}, "maybeOne", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": getAppBuildCredentialsBeforeWrite.StandardQuery;
};
export declare namespace getAppBuildCredentialsBeforeWrite {
  type Params = { appId: string; platform: string };
  type Row = {
    id: string;
    platform: "ios" | "android";
    /** AES-256-GCM envelope (v1:<iv>:<ciphertext>) of the credentials JSON, AAD bound to app_id and platform. Never decrypted in SQL. */
    ciphertext: string;
    /** Fingerprint of the BUILD_CREDENTIALS_ENCRYPTION_KEY that sealed ciphertext, used for key rotation. */
    key_version: string;
    /** Non-secret facts only: credential key names, iOS distribution, team id, upload method. Never secret values. */
    summary: Json;
    created_at: string;
    updated_at: string;
    created_by: string | null;
  };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "platform"; decode(value: string): "ios" | "android" }, { readonly name: "ciphertext"; decode(value: string): string }, { readonly name: "key_version"; decode(value: string): string }, { readonly name: "summary"; decode(value: string): Json }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "created_by"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT build_timeout_seconds, build_timeout_updated_at
 * FROM public.apps
 * WHERE app_id = :appId
 * LIMIT 2
 * ```
 */
export const getAppBuildTimeoutSettings = reylo.definePostgresQuery({
  sql: "SELECT build_timeout_seconds, build_timeout_updated_at\nFROM public.apps\nWHERE app_id = :appId\nLIMIT 2\n",
  params: ["appId"],
  cardinality: "maybeOne",
  text: "SELECT build_timeout_seconds, build_timeout_updated_at\nFROM public.apps\nWHERE app_id = $1\nLIMIT 2",
  order: ["appId"],
  marks: [[87,89]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["build_timeout_seconds","int8"],["build_timeout_updated_at","timestamptz"]],
  readers: { int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "build_timeout_seconds": v[0], "build_timeout_updated_at": v[1] }),
  source: "supabase/functions/_backend/public/queries/builds/get_app_build_timeout_settings.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, {
  /** Maximum native cloud build runtime in seconds before the job is cancelled and billable time is capped. */
  build_timeout_seconds: bigint;
  /** Timestamp when the native cloud build timeout setting last changed. */
  build_timeout_updated_at: string;
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getAppBuildTimeoutSettings.StandardQuery;
};
export declare namespace getAppBuildTimeoutSettings {
  type Params = { appId: string };
  type Row = {
    /** Maximum native cloud build runtime in seconds before the job is cancelled and billable time is capped. */
    build_timeout_seconds: bigint;
    /** Timestamp when the native cloud build timeout setting last changed. */
    build_timeout_updated_at: string;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "build_timeout_seconds"; decode(value: string): bigint }, { readonly name: "build_timeout_updated_at"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT app_id, owner_org, provider, repository, branch, ciphertext, key_version, account_login, updated_at::text AS updated_at
 * FROM public.app_code_sync
 * WHERE app_id = :appId
 * ```
 */
export const getAppCodeSync = reylo.definePostgresQuery({
  sql: "SELECT app_id, owner_org, provider, repository, branch, ciphertext, key_version, account_login, updated_at::text AS updated_at\nFROM public.app_code_sync\nWHERE app_id = :appId\n",
  params: ["appId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT app_id, owner_org, provider, repository, branch, ciphertext, key_version, account_login, updated_at::text AS updated_at\nFROM public.app_code_sync\nWHERE app_id = $1",
  order: ["appId"],
  marks: [[168,170]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["app_id","text"],["owner_org","text"],["provider","text"],["repository","text"],["branch","text"],["ciphertext","text"],["key_version","text"],["account_login","text"],["updated_at","text"]],
  row: (v) => ({ "app_id": v[0], "owner_org": v[1], "provider": v[2], "repository": v[3], "branch": v[4], "ciphertext": v[5], "key_version": v[6], "account_login": v[7], "updated_at": v[8] }),
  source: "supabase/functions/_backend/public/queries/builds/get_app_code_sync.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, {
  app_id: string;
  owner_org: string;
  provider: "github";
  repository: string;
  branch: string;
  /** AES-256-GCM envelope of the repository access token, AAD bound to app_id. Never decrypted in SQL. */
  ciphertext: string;
  key_version: string;
  account_login: string | null;
  updated_at: string;
}, "maybeOne", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": getAppCodeSync.StandardQuery;
};
export declare namespace getAppCodeSync {
  type Params = { appId: string };
  type Row = {
    app_id: string;
    owner_org: string;
    provider: "github";
    repository: string;
    branch: string;
    /** AES-256-GCM envelope of the repository access token, AAD bound to app_id. Never decrypted in SQL. */
    ciphertext: string;
    key_version: string;
    account_login: string | null;
    updated_at: string;
  };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "provider"; decode(value: string): "github" }, { readonly name: "repository"; decode(value: string): string }, { readonly name: "branch"; decode(value: string): string }, { readonly name: "ciphertext"; decode(value: string): string }, { readonly name: "key_version"; decode(value: string): string }, { readonly name: "account_login"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT name, icon_url, owner_org
 * FROM public.apps
 * WHERE app_id = :appId
 * ```
 */
export const getAppForIosRegistration = reylo.definePostgresQuery({
  sql: "SELECT name, icon_url, owner_org\nFROM public.apps\nWHERE app_id = :appId\n",
  params: ["appId"],
  cardinality: "maybeOne",
  text: "SELECT name, icon_url, owner_org\nFROM public.apps\nWHERE app_id = $1",
  order: ["appId"],
  marks: [[65,67]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["name","text"],["icon_url","text"],["owner_org","text"]],
  row: (v) => ({ "name": v[0], "icon_url": v[1], "owner_org": v[2] }),
  source: "supabase/functions/_backend/public/queries/builds/get_app_for_ios_registration.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, { name: string | null; icon_url: string; owner_org: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getAppForIosRegistration.StandardQuery;
};
export declare namespace getAppForIosRegistration {
  type Params = { appId: string };
  type Row = { name: string | null; icon_url: string; owner_org: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "name"; decode(value: string): string }, { readonly name: "icon_url"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT icon_url, owner_org
 * FROM public.apps
 * WHERE app_id = :appId
 * ```
 */
export const getAppIconForPhonePage = reylo.definePostgresQuery({
  sql: "SELECT icon_url, owner_org\nFROM public.apps\nWHERE app_id = :appId\n",
  params: ["appId"],
  cardinality: "maybeOne",
  text: "SELECT icon_url, owner_org\nFROM public.apps\nWHERE app_id = $1",
  order: ["appId"],
  marks: [[59,61]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["icon_url","text"],["owner_org","text"]],
  row: (v) => ({ "icon_url": v[0], "owner_org": v[1] }),
  source: "supabase/functions/_backend/public/queries/builds/get_app_icon_for_phone_page.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, { icon_url: string; owner_org: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getAppIconForPhonePage.StandardQuery;
};
export declare namespace getAppIconForPhonePage {
  type Params = { appId: string };
  type Row = { icon_url: string; owner_org: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "icon_url"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT *
 * FROM public.get_app_metrics(p_org_id => :orgId::uuid, p_app_id => :appId::varchar, p_start_date => :startDate::date, p_end_date => :endDate::date)
 * ORDER BY app_id ASC, date ASC
 * ```
 */
export const getAppMetricsForApp = reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.get_app_metrics(p_org_id => :orgId::uuid, p_app_id => :appId::varchar, p_start_date => :startDate::date, p_end_date => :endDate::date)\nORDER BY app_id ASC, date ASC\n",
  params: ["orgId","appId","startDate","endDate"],
  cardinality: "many",
  text: "SELECT *\nFROM public.get_app_metrics(p_org_id => $1::uuid, p_app_id => $2::varchar, p_start_date => $3::date, p_end_date => $4::date)\nORDER BY app_id ASC, date ASC",
  order: ["orgId","appId","startDate","endDate"],
  marks: [[49,51],[71,73],[100,102],[124,126]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"startDate":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false},"endDate":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false}},
  columns: [["app_id","text"],["date","date"],["mau","int8"],["storage","int8"],["bandwidth","int8"],["build_time_unit","int8"],["get","int8"],["fail","int8"],["install","int8"],["uninstall","int8"]],
  readers: { date: reylo.readDate, int8: reylo.readInt8 },
  row: (v) => ({ "app_id": v[0], "date": v[1], "mau": v[2], "storage": v[3], "bandwidth": v[4], "build_time_unit": v[5], "get": v[6], "fail": v[7], "install": v[8], "uninstall": v[9] }),
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/public/queries/statistics/get_app_metrics_for_app.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string; appId: string; startDate: string; endDate: string }, { app_id: string | null; date: string | null; mau: bigint | null; storage: bigint | null; bandwidth: bigint | null; build_time_unit: bigint | null; get: bigint | null; fail: bigint | null; install: bigint | null; uninstall: bigint | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getAppMetricsForApp.StandardQuery;
};
export declare namespace getAppMetricsForApp {
  type Params = { orgId: string; appId: string; startDate: string; endDate: string };
  type Row = { app_id: string | null; date: string | null; mau: bigint | null; storage: bigint | null; bandwidth: bigint | null; build_time_unit: bigint | null; get: bigint | null; fail: bigint | null; install: bigint | null; uninstall: bigint | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "date"; decode(value: string): string }, { readonly name: "mau"; decode(value: string): bigint }, { readonly name: "storage"; decode(value: string): bigint }, { readonly name: "bandwidth"; decode(value: string): bigint }, { readonly name: "build_time_unit"; decode(value: string): bigint }, { readonly name: "get"; decode(value: string): bigint }, { readonly name: "fail"; decode(value: string): bigint }, { readonly name: "install"; decode(value: string): bigint }, { readonly name: "uninstall"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * SELECT *
 * FROM public.get_app_metrics(org_id => :orgId::uuid, start_date => :startDate::date, end_date => :endDate::date)
 * ORDER BY app_id ASC, date ASC
 * ```
 */
export const getAppMetricsForOrg = reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.get_app_metrics(org_id => :orgId::uuid, start_date => :startDate::date, end_date => :endDate::date)\nORDER BY app_id ASC, date ASC\n",
  params: ["orgId","startDate","endDate"],
  cardinality: "many",
  text: "SELECT *\nFROM public.get_app_metrics(org_id => $1::uuid, start_date => $2::date, end_date => $3::date)\nORDER BY app_id ASC, date ASC",
  order: ["orgId","startDate","endDate"],
  marks: [[47,49],[71,73],[93,95]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"startDate":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false},"endDate":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false}},
  columns: [["app_id","text"],["date","date"],["mau","int8"],["storage","int8"],["bandwidth","int8"],["build_time_unit","int8"],["get","int8"],["fail","int8"],["install","int8"],["uninstall","int8"]],
  readers: { date: reylo.readDate, int8: reylo.readInt8 },
  row: (v) => ({ "app_id": v[0], "date": v[1], "mau": v[2], "storage": v[3], "bandwidth": v[4], "build_time_unit": v[5], "get": v[6], "fail": v[7], "install": v[8], "uninstall": v[9] }),
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/public/queries/statistics/get_app_metrics_for_org.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string; startDate: string; endDate: string }, { app_id: string | null; date: string | null; mau: bigint | null; storage: bigint | null; bandwidth: bigint | null; build_time_unit: bigint | null; get: bigint | null; fail: bigint | null; install: bigint | null; uninstall: bigint | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getAppMetricsForOrg.StandardQuery;
};
export declare namespace getAppMetricsForOrg {
  type Params = { orgId: string; startDate: string; endDate: string };
  type Row = { app_id: string | null; date: string | null; mau: bigint | null; storage: bigint | null; bandwidth: bigint | null; build_time_unit: bigint | null; get: bigint | null; fail: bigint | null; install: bigint | null; uninstall: bigint | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "date"; decode(value: string): string }, { readonly name: "mau"; decode(value: string): bigint }, { readonly name: "storage"; decode(value: string): bigint }, { readonly name: "bandwidth"; decode(value: string): bigint }, { readonly name: "build_time_unit"; decode(value: string): bigint }, { readonly name: "get"; decode(value: string): bigint }, { readonly name: "fail"; decode(value: string): bigint }, { readonly name: "install"; decode(value: string): bigint }, { readonly name: "uninstall"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * SELECT owner_org
 * FROM public.apps
 * WHERE app_id = :appId
 * ```
 */
export const getAppOwnerOrgForBuild = reylo.definePostgresQuery({
  sql: "SELECT owner_org\nFROM public.apps\nWHERE app_id = :appId\n",
  params: ["appId"],
  cardinality: "maybeOne",
  text: "SELECT owner_org\nFROM public.apps\nWHERE app_id = $1",
  order: ["appId"],
  marks: [[49,51]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["owner_org","text"]],
  row: (v) => ({ "owner_org": v[0] }),
  source: "supabase/functions/_backend/public/queries/builds/get_app_owner_org_for_build.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, { owner_org: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getAppOwnerOrgForBuild.StandardQuery;
};
export declare namespace getAppOwnerOrgForBuild {
  type Params = { appId: string };
  type Row = { owner_org: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "owner_org"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT br.platform, br.status, a.name, a.owner_org, br.build_config
 * FROM public.build_requests AS br
 * JOIN public.apps AS a ON a.app_id = br.app_id
 * WHERE br.app_id = :appId AND br.builder_job_id = :jobId
 * ORDER BY br.created_at DESC
 * LIMIT 1
 * ```
 */
export const getBuildForInstallLink = reylo.definePostgresQuery({
  sql: "SELECT br.platform, br.status, a.name, a.owner_org, br.build_config\nFROM public.build_requests AS br\nJOIN public.apps AS a ON a.app_id = br.app_id\nWHERE br.app_id = :appId AND br.builder_job_id = :jobId\nORDER BY br.created_at DESC\nLIMIT 1\n",
  params: ["appId","jobId"],
  cardinality: "maybeOne",
  text: "SELECT br.platform, br.status, a.name, a.owner_org, br.build_config\nFROM public.build_requests AS br\nJOIN public.apps AS a ON a.app_id = br.app_id\nWHERE br.app_id = $1 AND br.builder_job_id = $2\nORDER BY br.created_at DESC\nLIMIT 1",
  order: ["appId","jobId"],
  marks: [[165,167],[192,194]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"jobId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["platform","text"],["status","text"],["name","text"],["owner_org","text"],["build_config","json"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "platform": v[0], "status": v[1], "name": v[2], "owner_org": v[3], "build_config": v[4] }),
  source: "supabase/functions/_backend/public/queries/builds/get_build_for_install_link.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; jobId: string }, { platform: "ios" | "android"; status: string; name: string | null; owner_org: string; build_config: Json }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getBuildForInstallLink.StandardQuery;
};
export declare namespace getBuildForInstallLink {
  type Params = { appId: string; jobId: string };
  type Row = { platform: "ios" | "android"; status: string; name: string | null; owner_org: string; build_config: Json };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "platform"; decode(value: string): "ios" | "android" }, { readonly name: "status"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "build_config"; decode(value: string): Json }] } }
}

/**
 * ```sql
 * SELECT a.name, a.icon_url, a.owner_org, br.owner_org AS build_owner_org, br.build_mode, br.build_config, br.created_at, br.completed_at
 * FROM public.apps AS a
 * LEFT JOIN public.build_requests AS br
 *   ON br.app_id = a.app_id AND br.builder_job_id = :jobId
 * WHERE a.app_id = :appId
 * ORDER BY br.created_at DESC NULLS LAST
 * LIMIT 1
 * ```
 */
export const getBuildInstallPageMeta = reylo.definePostgresQuery({
  sql: "SELECT a.name, a.icon_url, a.owner_org, br.owner_org AS build_owner_org, br.build_mode, br.build_config, br.created_at, br.completed_at\nFROM public.apps AS a\nLEFT JOIN public.build_requests AS br\n  ON br.app_id = a.app_id AND br.builder_job_id = :jobId\nWHERE a.app_id = :appId\nORDER BY br.created_at DESC NULLS LAST\nLIMIT 1\n",
  params: ["jobId","appId"],
  cardinality: "maybeOne",
  text: "SELECT a.name, a.icon_url, a.owner_org, br.owner_org AS build_owner_org, br.build_mode, br.build_config, br.created_at, br.completed_at\nFROM public.apps AS a\nLEFT JOIN public.build_requests AS br\n  ON br.app_id = a.app_id AND br.builder_job_id = $1\nWHERE a.app_id = $2\nORDER BY br.created_at DESC NULLS LAST\nLIMIT 1",
  order: ["jobId","appId"],
  marks: [[246,248],[266,268]],
  inputs: {"jobId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["name","text"],["icon_url","text"],["owner_org","text"],["build_owner_org","text"],["build_mode","text"],["build_config","json"],["created_at","timestamptz"],["completed_at","timestamptz"]],
  readers: { json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "name": v[0], "icon_url": v[1], "owner_org": v[2], "build_owner_org": v[3], "build_mode": v[4], "build_config": v[5], "created_at": v[6], "completed_at": v[7] }),
  source: "supabase/functions/_backend/public/queries/builds/get_build_install_page_meta.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ jobId: string; appId: string }, {
  name: string | null;
  icon_url: string;
  owner_org: string;
  build_owner_org: string | null;
  build_mode: string | null;
  build_config: Json;
  created_at: string | null;
  /** Builder-reported job completion (UTC). Used for capacity reconstruction. */
  completed_at: string | null;
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getBuildInstallPageMeta.StandardQuery;
};
export declare namespace getBuildInstallPageMeta {
  type Params = { jobId: string; appId: string };
  type Row = {
    name: string | null;
    icon_url: string;
    owner_org: string;
    build_owner_org: string | null;
    build_mode: string | null;
    build_config: Json;
    created_at: string | null;
    /** Builder-reported job completion (UTC). Used for capacity reconstruction. */
    completed_at: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "name"; decode(value: string): string }, { readonly name: "icon_url"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "build_owner_org"; decode(value: string): string }, { readonly name: "build_mode"; decode(value: string): string }, { readonly name: "build_config"; decode(value: string): Json }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "completed_at"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT owner_org
 * FROM public.build_requests
 * WHERE app_id = :appId AND builder_job_id = :jobId
 * ORDER BY created_at DESC
 * LIMIT 1
 * ```
 */
export const getBuildOwnerOrgByJob = reylo.definePostgresQuery({
  sql: "SELECT owner_org\nFROM public.build_requests\nWHERE app_id = :appId AND builder_job_id = :jobId\nORDER BY created_at DESC\nLIMIT 1\n",
  params: ["appId","jobId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT owner_org\nFROM public.build_requests\nWHERE app_id = $1 AND builder_job_id = $2\nORDER BY created_at DESC\nLIMIT 1",
  order: ["appId","jobId"],
  marks: [[59,61],[83,85]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"jobId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["owner_org","text"]],
  row: (v) => ({ "owner_org": v[0] }),
  source: "supabase/functions/_backend/public/queries/builds/get_build_owner_org_by_job.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; jobId: string }, { owner_org: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getBuildOwnerOrgByJob.StandardQuery;
};
export declare namespace getBuildOwnerOrgByJob {
  type Params = { appId: string; jobId: string };
  type Row = { owner_org: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "owner_org"; decode(value: string): string }] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT :appId::nullable(text) AS app_id
 * )
 * SELECT platform
 * FROM public.build_requests, input
 * WHERE builder_job_id = :jobId
 *   AND requested_by = :userId
 *   AND (input.app_id IS NULL OR public.build_requests.app_id = input.app_id)
 * LIMIT 2
 * ```
 */
export const getBuildPlatformForSupportLogs = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :appId::nullable(text) AS app_id\n)\nSELECT platform\nFROM public.build_requests, input\nWHERE builder_job_id = :jobId\n  AND requested_by = :userId\n  AND (input.app_id IS NULL OR public.build_requests.app_id = input.app_id)\nLIMIT 2\n",
  params: ["appId","jobId","userId"],
  cardinality: "many",
  readOnly: true,
  text: "WITH input AS (\n  SELECT $1::text AS app_id\n)\nSELECT platform\nFROM public.build_requests, input\nWHERE builder_job_id = $2\n  AND requested_by = $3\n  AND (input.app_id IS NULL OR public.build_requests.app_id = input.app_id)\nLIMIT 2",
  order: ["appId","jobId","userId"],
  marks: [[25,27],[119,121],[143,145]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"jobId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["platform","text"]],
  row: (v) => ({ "platform": v[0] }),
  source: "supabase/functions/_backend/public/queries/builds/get_build_platform_for_support_logs.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId?: string | null; jobId: string; userId: string }, { platform: "ios" | "android" }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getBuildPlatformForSupportLogs.StandardQuery;
};
export declare namespace getBuildPlatformForSupportLogs {
  type Params = { appId?: string | null; jobId: string; userId: string };
  type Row = { platform: "ios" | "android" };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "platform"; decode(value: string): "ios" | "android" }] } }
}

/**
 * ```sql
 * SELECT app_id
 * FROM public.build_requests
 * WHERE builder_job_id = :jobId
 * LIMIT 2
 * ```
 */
export const getBuildRequestAppByJob = reylo.definePostgresQuery({
  sql: "SELECT app_id\nFROM public.build_requests\nWHERE builder_job_id = :jobId\nLIMIT 2\n",
  params: ["jobId"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT app_id\nFROM public.build_requests\nWHERE builder_job_id = $1\nLIMIT 2",
  order: ["jobId"],
  marks: [[64,66]],
  inputs: {"jobId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["app_id","text"]],
  row: (v) => ({ "app_id": v[0] }),
  source: "supabase/functions/_backend/public/queries/builds/get_build_request_app_by_job.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ jobId: string }, { app_id: string }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getBuildRequestAppByJob.StandardQuery;
};
export declare namespace getBuildRequestAppByJob {
  type Params = { jobId: string };
  type Row = { app_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT app_id
 * FROM public.build_requests
 * WHERE builder_job_id = :jobId AND app_id = :appId
 * LIMIT 2
 * ```
 */
export const getBuildRequestAppForCancel = reylo.definePostgresQuery({
  sql: "SELECT app_id\nFROM public.build_requests\nWHERE builder_job_id = :jobId AND app_id = :appId\nLIMIT 2\n",
  params: ["jobId","appId"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT app_id\nFROM public.build_requests\nWHERE builder_job_id = $1 AND app_id = $2\nLIMIT 2",
  order: ["jobId","appId"],
  marks: [[64,66],[80,82]],
  inputs: {"jobId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["app_id","text"]],
  row: (v) => ({ "app_id": v[0] }),
  source: "supabase/functions/_backend/public/queries/builds/get_build_request_app_for_cancel.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ jobId: string; appId: string }, { app_id: string }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getBuildRequestAppForCancel.StandardQuery;
};
export declare namespace getBuildRequestAppForCancel {
  type Params = { jobId: string; appId: string };
  type Row = { app_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT app_id, status, owner_org
 * FROM public.build_requests
 * WHERE builder_job_id = :jobId AND app_id = :appId
 * LIMIT 2
 * ```
 */
export const getBuildRequestForAiAnalyze = reylo.definePostgresQuery({
  sql: "SELECT app_id, status, owner_org\nFROM public.build_requests\nWHERE builder_job_id = :jobId AND app_id = :appId\nLIMIT 2\n",
  params: ["jobId","appId"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT app_id, status, owner_org\nFROM public.build_requests\nWHERE builder_job_id = $1 AND app_id = $2\nLIMIT 2",
  order: ["jobId","appId"],
  marks: [[83,85],[99,101]],
  inputs: {"jobId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["app_id","text"],["status","text"],["owner_org","text"]],
  row: (v) => ({ "app_id": v[0], "status": v[1], "owner_org": v[2] }),
  source: "supabase/functions/_backend/public/queries/builds/get_build_request_for_ai_analyze.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ jobId: string; appId: string }, { app_id: string; status: string; owner_org: string }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getBuildRequestForAiAnalyze.StandardQuery;
};
export declare namespace getBuildRequestForAiAnalyze {
  type Params = { jobId: string; appId: string };
  type Row = { app_id: string; status: string; owner_org: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "status"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT status, platform, build_mode, owner_org, requested_by
 * FROM public.build_requests
 * WHERE builder_job_id = :jobId AND app_id = :appId
 * LIMIT 2
 * ```
 */
export const getBuildRequestForFail = reylo.definePostgresQuery({
  sql: "SELECT status, platform, build_mode, owner_org, requested_by\nFROM public.build_requests\nWHERE builder_job_id = :jobId AND app_id = :appId\nLIMIT 2\n",
  params: ["jobId","appId"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT status, platform, build_mode, owner_org, requested_by\nFROM public.build_requests\nWHERE builder_job_id = $1 AND app_id = $2\nLIMIT 2",
  order: ["jobId","appId"],
  marks: [[111,113],[127,129]],
  inputs: {"jobId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["status","text"],["platform","text"],["build_mode","text"],["owner_org","text"],["requested_by","text"]],
  row: (v) => ({ "status": v[0], "platform": v[1], "build_mode": v[2], "owner_org": v[3], "requested_by": v[4] }),
  source: "supabase/functions/_backend/public/queries/builds/get_build_request_for_fail.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ jobId: string; appId: string }, { status: string; platform: "ios" | "android"; build_mode: string; owner_org: string; requested_by: string }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getBuildRequestForFail.StandardQuery;
};
export declare namespace getBuildRequestForFail {
  type Params = { jobId: string; appId: string };
  type Row = { status: string; platform: "ios" | "android"; build_mode: string; owner_org: string; requested_by: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "status"; decode(value: string): string }, { readonly name: "platform"; decode(value: string): "ios" | "android" }, { readonly name: "build_mode"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "requested_by"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id, app_id, owner_org, requested_by, status, platform, build_mode, uses_stored_credentials
 * FROM public.build_requests
 * WHERE builder_job_id = :jobId AND app_id = :appId
 * LIMIT 2
 * ```
 */
export const getBuildRequestForStart = reylo.definePostgresQuery({
  sql: "SELECT id, app_id, owner_org, requested_by, status, platform, build_mode, uses_stored_credentials\nFROM public.build_requests\nWHERE builder_job_id = :jobId AND app_id = :appId\nLIMIT 2\n",
  params: ["jobId","appId"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT id, app_id, owner_org, requested_by, status, platform, build_mode, uses_stored_credentials\nFROM public.build_requests\nWHERE builder_job_id = $1 AND app_id = $2\nLIMIT 2",
  order: ["jobId","appId"],
  marks: [[148,150],[164,166]],
  inputs: {"jobId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"],["app_id","text"],["owner_org","text"],["requested_by","text"],["status","text"],["platform","text"],["build_mode","text"],["uses_stored_credentials","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "id": v[0], "app_id": v[1], "owner_org": v[2], "requested_by": v[3], "status": v[4], "platform": v[5], "build_mode": v[6], "uses_stored_credentials": v[7] }),
  key: ["id"],
  source: "supabase/functions/_backend/public/queries/builds/get_build_request_for_start.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ jobId: string; appId: string }, { id: string; app_id: string; owner_org: string; requested_by: string; status: string; platform: "ios" | "android"; build_mode: string; uses_stored_credentials: boolean }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getBuildRequestForStart.StandardQuery;
};
export declare namespace getBuildRequestForStart {
  type Params = { jobId: string; appId: string };
  type Row = { id: string; app_id: string; owner_org: string; requested_by: string; status: string; platform: "ios" | "android"; build_mode: string; uses_stored_credentials: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "requested_by"; decode(value: string): string }, { readonly name: "status"; decode(value: string): string }, { readonly name: "platform"; decode(value: string): "ios" | "android" }, { readonly name: "build_mode"; decode(value: string): string }, { readonly name: "uses_stored_credentials"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT app_id, owner_org, requested_by, platform, status, build_mode, queue_priority, created_at
 * FROM public.build_requests
 * WHERE builder_job_id = :jobId
 * LIMIT 2
 * ```
 */
export const getBuildRequestForStatus = reylo.definePostgresQuery({
  sql: "SELECT app_id, owner_org, requested_by, platform, status, build_mode, queue_priority, created_at\nFROM public.build_requests\nWHERE builder_job_id = :jobId\nLIMIT 2\n",
  params: ["jobId"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT app_id, owner_org, requested_by, platform, status, build_mode, queue_priority, created_at\nFROM public.build_requests\nWHERE builder_job_id = $1\nLIMIT 2",
  order: ["jobId"],
  marks: [[147,149]],
  inputs: {"jobId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["app_id","text"],["owner_org","text"],["requested_by","text"],["platform","text"],["status","text"],["build_mode","text"],["queue_priority","int"],["created_at","timestamptz"]],
  readers: { int: reylo.readNumber, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "app_id": v[0], "owner_org": v[1], "requested_by": v[2], "platform": v[3], "status": v[4], "build_mode": v[5], "queue_priority": v[6], "created_at": v[7] }),
  source: "supabase/functions/_backend/public/queries/builds/get_build_request_for_status.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ jobId: string }, {
  app_id: string;
  owner_org: string;
  requested_by: string;
  platform: "ios" | "android";
  status: string;
  build_mode: string;
  /** Plan base queue priority captured when the build job was created. Used for support and status APIs; the builder stores its own copy on the job. */
  queue_priority: number | null;
  created_at: string;
}, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getBuildRequestForStatus.StandardQuery;
};
export declare namespace getBuildRequestForStatus {
  type Params = { jobId: string };
  type Row = {
    app_id: string;
    owner_org: string;
    requested_by: string;
    platform: "ios" | "android";
    status: string;
    build_mode: string;
    /** Plan base queue priority captured when the build job was created. Used for support and status APIs; the builder stores its own copy on the job. */
    queue_priority: number | null;
    created_at: string;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "requested_by"; decode(value: string): string }, { readonly name: "platform"; decode(value: string): "ios" | "android" }, { readonly name: "status"; decode(value: string): string }, { readonly name: "build_mode"; decode(value: string): string }, { readonly name: "queue_priority"; decode(value: string): number }, { readonly name: "created_at"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT app_id, status, upload_expires_at, uses_stored_credentials
 * FROM public.build_requests
 * WHERE builder_job_id = :jobId AND app_id = :appId
 * LIMIT 2
 * ```
 */
export const getBuildRequestForUploadUrl = reylo.definePostgresQuery({
  sql: "SELECT app_id, status, upload_expires_at, uses_stored_credentials\nFROM public.build_requests\nWHERE builder_job_id = :jobId AND app_id = :appId\nLIMIT 2\n",
  params: ["jobId","appId"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT app_id, status, upload_expires_at, uses_stored_credentials\nFROM public.build_requests\nWHERE builder_job_id = $1 AND app_id = $2\nLIMIT 2",
  order: ["jobId","appId"],
  marks: [[116,118],[132,134]],
  inputs: {"jobId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["app_id","text"],["status","text"],["upload_expires_at","timestamptz"],["uses_stored_credentials","bool"]],
  readers: { bool: reylo.readBool, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "app_id": v[0], "status": v[1], "upload_expires_at": v[2], "uses_stored_credentials": v[3] }),
  source: "supabase/functions/_backend/public/queries/builds/get_build_request_for_upload_url.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ jobId: string; appId: string }, { app_id: string; status: string; upload_expires_at: string; uses_stored_credentials: boolean }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getBuildRequestForUploadUrl.StandardQuery;
};
export declare namespace getBuildRequestForUploadUrl {
  type Params = { jobId: string; appId: string };
  type Row = { app_id: string; status: string; upload_expires_at: string; uses_stored_credentials: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "status"; decode(value: string): string }, { readonly name: "upload_expires_at"; decode(value: string): string }, { readonly name: "uses_stored_credentials"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT first_name, last_name, email
 * FROM public.users
 * WHERE id = :userId
 * ```
 */
export const getCodeSyncAuthor = reylo.definePostgresQuery({
  sql: "SELECT first_name, last_name, email\nFROM public.users\nWHERE id = :userId\n",
  params: ["userId"],
  cardinality: "maybeOne",
  text: "SELECT first_name, last_name, email\nFROM public.users\nWHERE id = $1",
  order: ["userId"],
  marks: [[65,67]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["first_name","text"],["last_name","text"],["email","text"]],
  row: (v) => ({ "first_name": v[0], "last_name": v[1], "email": v[2] }),
  source: "supabase/functions/_backend/public/queries/builds/get_code_sync_author.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ userId: string }, { first_name: string | null; last_name: string | null; email: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getCodeSyncAuthor.StandardQuery;
};
export declare namespace getCodeSyncAuthor {
  type Params = { userId: string };
  type Row = { first_name: string | null; last_name: string | null; email: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "first_name"; decode(value: string): string }, { readonly name: "last_name"; decode(value: string): string }, { readonly name: "email"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT secret_ciphertext
 * FROM public.notification_provider_configs
 * WHERE app_id = :appId
 *   AND provider = :provider
 * LIMIT 1
 * ```
 */
export const getExistingNotificationProviderSecret = reylo.definePostgresQuery({
  sql: "SELECT secret_ciphertext\nFROM public.notification_provider_configs\nWHERE app_id = :appId\n  AND provider = :provider\nLIMIT 1\n",
  params: ["appId","provider"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT secret_ciphertext\nFROM public.notification_provider_configs\nWHERE app_id = $1\n  AND provider = $2\nLIMIT 1",
  order: ["appId","provider"],
  marks: [[82,84],[102,104]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"provider":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["secret_ciphertext","text"]],
  row: (v) => ({ "secret_ciphertext": v[0] }),
  source: "supabase/functions/_backend/public/queries/notifications/get_existing_notification_provider_secret.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; provider: string }, {
  /** AES-GCM encrypted push credential material for hosted Capgo. Null when using worker env secret_ref (self-host). */
  secret_ciphertext: string | null;
}, "maybeOne", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": getExistingNotificationProviderSecret.StandardQuery;
};
export declare namespace getExistingNotificationProviderSecret {
  type Params = { appId: string; provider: string };
  type Row = {
    /** AES-GCM encrypted push credential material for hosted Capgo. Null when using worker env secret_ref (self-host). */
    secret_ciphertext: string | null;
  };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "secret_ciphertext"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT name, stripe_id, stripe_id_us, mau
 * FROM public.plans
 * WHERE mau >= :estimatedMau
 * ORDER BY mau ASC
 * LIMIT 1
 * ```
 *
 * Postgres reads every row of plans: no index serves its filter mau >= :estimatedMau.
 */
export const getInitialPlanForMau = reylo.definePostgresQuery({
  sql: "SELECT name, stripe_id, stripe_id_us, mau\nFROM public.plans\nWHERE mau >= :estimatedMau\nORDER BY mau ASC\nLIMIT 1\n",
  params: ["estimatedMau"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT name, stripe_id, stripe_id_us, mau\nFROM public.plans\nWHERE mau >= $1\nORDER BY mau ASC\nLIMIT 1",
  order: ["estimatedMau"],
  marks: [[73,75]],
  inputs: {"estimatedMau":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["name","text"],["stripe_id","text"],["stripe_id_us","text"],["mau","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "name": v[0], "stripe_id": v[1], "stripe_id_us": v[2], "mau": v[3] }),
  source: "supabase/functions/_backend/public/queries/organization/get_initial_plan_for_mau.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ estimatedMau: number | bigint | string }, {
  name: string;
  stripe_id: string;
  /** Stripe product id on the US Stripe account. */
  stripe_id_us: string | null;
  mau: bigint;
}, "maybeOne", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": getInitialPlanForMau.StandardQuery;
};
export declare namespace getInitialPlanForMau {
  type Params = { estimatedMau: number | bigint | string };
  type Row = {
    name: string;
    stripe_id: string;
    /** Stripe product id on the US Stripe account. */
    stripe_id_us: string | null;
    mau: bigint;
  };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "name"; decode(value: string): string }, { readonly name: "stripe_id"; decode(value: string): string }, { readonly name: "stripe_id_us"; decode(value: string): string }, { readonly name: "mau"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT
 *     :callerPrincipalId::uuid AS caller_principal_id,
 *     :orgId::uuid AS org_id,
 *     :targetUserId::uuid AS target_user_id,
 *     :authType::text AS auth_type
 * ),
 * active_caller_bindings AS (
 *   SELECT role_bindings.role_id, role_bindings.scope_type
 *   FROM public.role_bindings role_bindings, input
 *   WHERE role_bindings.principal_id = input.caller_principal_id
 *     AND role_bindings.org_id = input.org_id
 *     AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())
 *     AND (
 *       (input.auth_type = 'apikey' AND role_bindings.principal_type = public.rbac_principal_apikey())
 *       OR (input.auth_type = 'jwt' AND role_bindings.principal_type = public.rbac_principal_user())
 *     )
 *
 *   UNION ALL
 *
 *   SELECT role_bindings.role_id, role_bindings.scope_type
 *   FROM public.group_members group_members
 *   CROSS JOIN input
 *   INNER JOIN public.groups groups
 *     ON groups.id = group_members.group_id
 *     AND groups.org_id = input.org_id
 *   INNER JOIN public.role_bindings role_bindings
 *     ON role_bindings.principal_type = public.rbac_principal_group()
 *     AND role_bindings.principal_id = group_members.group_id
 *     AND role_bindings.org_id = groups.org_id
 *   WHERE input.auth_type = 'jwt'
 *     AND group_members.user_id = input.caller_principal_id
 *     AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())
 * ),
 * active_target_bindings AS (
 *   SELECT role_bindings.role_id, role_bindings.scope_type
 *   FROM public.role_bindings role_bindings, input
 *   WHERE role_bindings.principal_type = public.rbac_principal_user()
 *     AND role_bindings.principal_id = input.target_user_id
 *     AND role_bindings.org_id = input.org_id
 *     AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())
 *
 *   UNION ALL
 *
 *   SELECT role_bindings.role_id, role_bindings.scope_type
 *   FROM public.group_members group_members
 *   CROSS JOIN input
 *   INNER JOIN public.groups groups
 *     ON groups.id = group_members.group_id
 *     AND groups.org_id = input.org_id
 *   INNER JOIN public.role_bindings role_bindings
 *     ON role_bindings.principal_type = public.rbac_principal_group()
 *     AND role_bindings.principal_id = group_members.group_id
 *     AND role_bindings.org_id = groups.org_id
 *   WHERE group_members.user_id = input.target_user_id
 *     AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())
 * )
 * SELECT
 *   COALESCE((
 *     SELECT MAX(roles.priority_rank)
 *     FROM active_caller_bindings
 *     INNER JOIN public.roles roles
 *       ON roles.id = active_caller_bindings.role_id
 *       AND roles.scope_type = active_caller_bindings.scope_type
 *   ), 0) AS caller_max_rank,
 *   COALESCE((
 *     SELECT MAX(roles.priority_rank)
 *     FROM active_target_bindings
 *     INNER JOIN public.roles roles
 *       ON roles.id = active_target_bindings.role_id
 *       AND roles.scope_type = active_target_bindings.scope_type
 *   ), 0) AS target_max_rank
 * ```
 */
export const getMemberRemovalRanks = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT\n    :callerPrincipalId::uuid AS caller_principal_id,\n    :orgId::uuid AS org_id,\n    :targetUserId::uuid AS target_user_id,\n    :authType::text AS auth_type\n),\nactive_caller_bindings AS (\n  SELECT role_bindings.role_id, role_bindings.scope_type\n  FROM public.role_bindings role_bindings, input\n  WHERE role_bindings.principal_id = input.caller_principal_id\n    AND role_bindings.org_id = input.org_id\n    AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())\n    AND (\n      (input.auth_type = 'apikey' AND role_bindings.principal_type = public.rbac_principal_apikey())\n      OR (input.auth_type = 'jwt' AND role_bindings.principal_type = public.rbac_principal_user())\n    )\n\n  UNION ALL\n\n  SELECT role_bindings.role_id, role_bindings.scope_type\n  FROM public.group_members group_members\n  CROSS JOIN input\n  INNER JOIN public.groups groups\n    ON groups.id = group_members.group_id\n    AND groups.org_id = input.org_id\n  INNER JOIN public.role_bindings role_bindings\n    ON role_bindings.principal_type = public.rbac_principal_group()\n    AND role_bindings.principal_id = group_members.group_id\n    AND role_bindings.org_id = groups.org_id\n  WHERE input.auth_type = 'jwt'\n    AND group_members.user_id = input.caller_principal_id\n    AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())\n),\nactive_target_bindings AS (\n  SELECT role_bindings.role_id, role_bindings.scope_type\n  FROM public.role_bindings role_bindings, input\n  WHERE role_bindings.principal_type = public.rbac_principal_user()\n    AND role_bindings.principal_id = input.target_user_id\n    AND role_bindings.org_id = input.org_id\n    AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())\n\n  UNION ALL\n\n  SELECT role_bindings.role_id, role_bindings.scope_type\n  FROM public.group_members group_members\n  CROSS JOIN input\n  INNER JOIN public.groups groups\n    ON groups.id = group_members.group_id\n    AND groups.org_id = input.org_id\n  INNER JOIN public.role_bindings role_bindings\n    ON role_bindings.principal_type = public.rbac_principal_group()\n    AND role_bindings.principal_id = group_members.group_id\n    AND role_bindings.org_id = groups.org_id\n  WHERE group_members.user_id = input.target_user_id\n    AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())\n)\nSELECT\n  COALESCE((\n    SELECT MAX(roles.priority_rank)\n    FROM active_caller_bindings\n    INNER JOIN public.roles roles\n      ON roles.id = active_caller_bindings.role_id\n      AND roles.scope_type = active_caller_bindings.scope_type\n  ), 0) AS caller_max_rank,\n  COALESCE((\n    SELECT MAX(roles.priority_rank)\n    FROM active_target_bindings\n    INNER JOIN public.roles roles\n      ON roles.id = active_target_bindings.role_id\n      AND roles.scope_type = active_target_bindings.scope_type\n  ), 0) AS target_max_rank\n",
  params: ["callerPrincipalId","orgId","targetUserId","authType"],
  cardinality: "one",
  text: "WITH input AS (\n  SELECT\n    $1::uuid AS caller_principal_id,\n    $2::uuid AS org_id,\n    $3::uuid AS target_user_id,\n    $4::text AS auth_type\n),\nactive_caller_bindings AS (\n  SELECT role_bindings.role_id, role_bindings.scope_type\n  FROM public.role_bindings role_bindings, input\n  WHERE role_bindings.principal_id = input.caller_principal_id\n    AND role_bindings.org_id = input.org_id\n    AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())\n    AND (\n      (input.auth_type = 'apikey' AND role_bindings.principal_type = public.rbac_principal_apikey())\n      OR (input.auth_type = 'jwt' AND role_bindings.principal_type = public.rbac_principal_user())\n    )\n\n  UNION ALL\n\n  SELECT role_bindings.role_id, role_bindings.scope_type\n  FROM public.group_members group_members\n  CROSS JOIN input\n  INNER JOIN public.groups groups\n    ON groups.id = group_members.group_id\n    AND groups.org_id = input.org_id\n  INNER JOIN public.role_bindings role_bindings\n    ON role_bindings.principal_type = public.rbac_principal_group()\n    AND role_bindings.principal_id = group_members.group_id\n    AND role_bindings.org_id = groups.org_id\n  WHERE input.auth_type = 'jwt'\n    AND group_members.user_id = input.caller_principal_id\n    AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())\n),\nactive_target_bindings AS (\n  SELECT role_bindings.role_id, role_bindings.scope_type\n  FROM public.role_bindings role_bindings, input\n  WHERE role_bindings.principal_type = public.rbac_principal_user()\n    AND role_bindings.principal_id = input.target_user_id\n    AND role_bindings.org_id = input.org_id\n    AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())\n\n  UNION ALL\n\n  SELECT role_bindings.role_id, role_bindings.scope_type\n  FROM public.group_members group_members\n  CROSS JOIN input\n  INNER JOIN public.groups groups\n    ON groups.id = group_members.group_id\n    AND groups.org_id = input.org_id\n  INNER JOIN public.role_bindings role_bindings\n    ON role_bindings.principal_type = public.rbac_principal_group()\n    AND role_bindings.principal_id = group_members.group_id\n    AND role_bindings.org_id = groups.org_id\n  WHERE group_members.user_id = input.target_user_id\n    AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())\n)\nSELECT\n  COALESCE((\n    SELECT MAX(roles.priority_rank)\n    FROM active_caller_bindings\n    INNER JOIN public.roles roles\n      ON roles.id = active_caller_bindings.role_id\n      AND roles.scope_type = active_caller_bindings.scope_type\n  ), 0) AS caller_max_rank,\n  COALESCE((\n    SELECT MAX(roles.priority_rank)\n    FROM active_target_bindings\n    INNER JOIN public.roles roles\n      ON roles.id = active_target_bindings.role_id\n      AND roles.scope_type = active_target_bindings.scope_type\n  ), 0) AS target_max_rank",
  order: ["callerPrincipalId","orgId","targetUserId","authType"],
  marks: [[29,31],[66,68],[90,92],[122,124]],
  inputs: {"callerPrincipalId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"targetUserId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"authType":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["caller_max_rank","int"],["target_max_rank","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "caller_max_rank": v[0], "target_max_rank": v[1] }),
  source: "supabase/functions/_backend/public/queries/organization/get_member_removal_ranks.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ callerPrincipalId: string; orgId: string; targetUserId: string; authType: string }, { caller_max_rank: number; target_max_rank: number }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getMemberRemovalRanks.StandardQuery;
};
export declare namespace getMemberRemovalRanks {
  type Params = { callerPrincipalId: string; orgId: string; targetUserId: string; authType: string };
  type Row = { caller_max_rank: number; target_max_rank: number };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "caller_max_rank"; decode(value: string): number }, { readonly name: "target_max_rank"; decode(value: string): number }] } }
}

/**
 * ```sql
 * SELECT app_id, push_update_enabled, push_update_install_mode, push_update_channel
 * FROM public.notification_app_settings
 * WHERE app_id = :appId
 * LIMIT 1
 * ```
 */
export const getNotificationAppSettings = reylo.definePostgresQuery({
  sql: "SELECT app_id, push_update_enabled, push_update_install_mode, push_update_channel\nFROM public.notification_app_settings\nWHERE app_id = :appId\nLIMIT 1\n",
  params: ["appId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT app_id, push_update_enabled, push_update_install_mode, push_update_channel\nFROM public.notification_app_settings\nWHERE app_id = $1\nLIMIT 1",
  order: ["appId"],
  marks: [[135,137]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["app_id","text"],["push_update_enabled","bool"],["push_update_install_mode","text"],["push_update_channel","text"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "app_id": v[0], "push_update_enabled": v[1], "push_update_install_mode": v[2], "push_update_channel": v[3] }),
  source: "supabase/functions/_backend/public/queries/notifications/get_notification_app_settings.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, { app_id: string; push_update_enabled: boolean; push_update_install_mode: "next" | "set"; push_update_channel: string | null }, "maybeOne", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": getNotificationAppSettings.StandardQuery;
};
export declare namespace getNotificationAppSettings {
  type Params = { appId: string };
  type Row = { app_id: string; push_update_enabled: boolean; push_update_install_mode: "next" | "set"; push_update_channel: string | null };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "push_update_enabled"; decode(value: string): boolean }, { readonly name: "push_update_install_mode"; decode(value: string): "next" | "set" }, { readonly name: "push_update_channel"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT org_id, user_id
 * FROM public.org_users
 * WHERE user_id = :userId::uuid
 *   AND org_id = :orgId::uuid
 *   AND app_id IS NULL
 *   AND channel_id IS NULL
 * LIMIT 1
 * ```
 */
export const getOrgBaseMembership = reylo.definePostgresQuery({
  sql: "SELECT org_id, user_id\nFROM public.org_users\nWHERE user_id = :userId::uuid\n  AND org_id = :orgId::uuid\n  AND app_id IS NULL\n  AND channel_id IS NULL\nLIMIT 1\n",
  params: ["userId","orgId"],
  cardinality: "maybeOne",
  text: "SELECT org_id, user_id\nFROM public.org_users\nWHERE user_id = $1::uuid\n  AND org_id = $2::uuid\n  AND app_id IS NULL\n  AND channel_id IS NULL\nLIMIT 1",
  order: ["userId","orgId"],
  marks: [[61,63],[85,87]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["org_id","text"],["user_id","text"]],
  row: (v) => ({ "org_id": v[0], "user_id": v[1] }),
  source: "supabase/functions/_backend/public/queries/organization/get_org_base_membership.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ userId: string; orgId: string }, { org_id: string; user_id: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getOrgBaseMembership.StandardQuery;
};
export declare namespace getOrgBaseMembership {
  type Params = { userId: string; orgId: string };
  type Row = { org_id: string; user_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "org_id"; decode(value: string): string }, { readonly name: "user_id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT *
 * FROM public.orgs
 * WHERE id = :orgId::uuid
 * ```
 */
export const getOrgById = reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.orgs\nWHERE id = :orgId::uuid\n",
  params: ["orgId"],
  cardinality: "maybeOne",
  text: "SELECT *\nFROM public.orgs\nWHERE id = $1::uuid",
  order: ["orgId"],
  marks: [[37,39]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["created_by","text"],["created_at","timestamptz"],["updated_at","timestamptz"],["logo","text"],["name","text"],["management_email","text"],["customer_id","text"],["stats_updated_at","timestamp"],["last_stats_updated_at","timestamp"],["enforcing_2fa","bool"],["email_preferences","json"],["password_policy_config","json"],["enforce_hashed_api_keys","bool"],["require_apikey_expiration","bool"],["max_apikey_expiration_days","int"],["enforce_encrypted_bundles","bool"],["required_encryption_key","text"],["has_usage_credits","bool"],["website","text"],["stats_refresh_requested_at","timestamp"],["onboarding","json"],["auto_top_up_enabled","bool"],["auto_top_up_threshold","decimal"],["auto_top_up_last_attempt_at","timestamptz"],["support_channel_type","text"],["support_channel_url","text"],["support_channel_set_at","timestamptz"],["auto_top_up_monthly_limit","decimal"],["signup_plugin","text"],["default_channels_enabled","bool"]],
  readers: { bool: reylo.readBool, int: reylo.readNumber, json: reylo.readJson, timestamp: reylo.readTimestamp, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "created_by": v[1], "created_at": v[2], "updated_at": v[3], "logo": v[4], "name": v[5], "management_email": v[6], "customer_id": v[7], "stats_updated_at": v[8], "last_stats_updated_at": v[9], "enforcing_2fa": v[10], "email_preferences": v[11], "password_policy_config": v[12], "enforce_hashed_api_keys": v[13], "require_apikey_expiration": v[14], "max_apikey_expiration_days": v[15], "enforce_encrypted_bundles": v[16], "required_encryption_key": v[17], "has_usage_credits": v[18], "website": v[19], "stats_refresh_requested_at": v[20], "onboarding": v[21], "auto_top_up_enabled": v[22], "auto_top_up_threshold": v[23], "auto_top_up_last_attempt_at": v[24], "support_channel_type": v[25], "support_channel_url": v[26], "support_channel_set_at": v[27], "auto_top_up_monthly_limit": v[28], "signup_plugin": v[29], "default_channels_enabled": v[30] }),
  source: "supabase/functions/_backend/public/queries/organization/get_org_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string }, {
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
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getOrgById.StandardQuery;
};
export declare namespace getOrgById {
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
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "created_by"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "logo"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "management_email"; decode(value: string): string }, { readonly name: "customer_id"; decode(value: string): string }, { readonly name: "stats_updated_at"; decode(value: string): string }, { readonly name: "last_stats_updated_at"; decode(value: string): string }, { readonly name: "enforcing_2fa"; decode(value: string): boolean }, { readonly name: "email_preferences"; decode(value: string): Json }, { readonly name: "password_policy_config"; decode(value: string): Record<string, Json> }, { readonly name: "enforce_hashed_api_keys"; decode(value: string): boolean }, { readonly name: "require_apikey_expiration"; decode(value: string): boolean }, { readonly name: "max_apikey_expiration_days"; decode(value: string): number }, { readonly name: "enforce_encrypted_bundles"; decode(value: string): boolean }, { readonly name: "required_encryption_key"; decode(value: string): string }, { readonly name: "has_usage_credits"; decode(value: string): boolean }, { readonly name: "website"; decode(value: string): string }, { readonly name: "stats_refresh_requested_at"; decode(value: string): string }, { readonly name: "onboarding"; decode(value: string): Json }, { readonly name: "auto_top_up_enabled"; decode(value: string): boolean }, { readonly name: "auto_top_up_threshold"; decode(value: string): string }, { readonly name: "auto_top_up_last_attempt_at"; decode(value: string): string }, { readonly name: "support_channel_type"; decode(value: string): "slack" | "discord" | "teams" }, { readonly name: "support_channel_url"; decode(value: string): string }, { readonly name: "support_channel_set_at"; decode(value: string): string }, { readonly name: "auto_top_up_monthly_limit"; decode(value: string): string }, { readonly name: "signup_plugin"; decode(value: string): string }, { readonly name: "default_channels_enabled"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT orgs.created_by
 * FROM public.orgs
 * WHERE orgs.id = :orgId
 * ```
 */
export const getOrgCreatedBy = reylo.definePostgresQuery({
  sql: "SELECT orgs.created_by\nFROM public.orgs\nWHERE orgs.id = :orgId\n",
  params: ["orgId"],
  cardinality: "maybeOne",
  text: "SELECT orgs.created_by\nFROM public.orgs\nWHERE orgs.id = $1",
  order: ["orgId"],
  marks: [[56,58]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["created_by","text"]],
  row: (v) => ({ "created_by": v[0] }),
  source: "supabase/functions/_backend/public/queries/organization/get_org_created_by.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string }, { created_by: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getOrgCreatedBy.StandardQuery;
};
export declare namespace getOrgCreatedBy {
  type Params = { orgId: string };
  type Row = { created_by: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "created_by"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT *
 * FROM public.get_org_members(guild_id => :orgId::uuid)
 * ```
 */
export const getOrgMembersRpc = reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.get_org_members(guild_id => :orgId::uuid)\n",
  params: ["orgId"],
  cardinality: "many",
  text: "SELECT *\nFROM public.get_org_members(guild_id => $1::uuid)",
  order: ["orgId"],
  marks: [[49,51]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["aid","int8"],["uid","text"],["email","text"],["image_url","text"],["role","text"],["is_tmp","bool"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8 },
  row: (v) => ({ "aid": v[0], "uid": v[1], "email": v[2], "image_url": v[3], "role": v[4], "is_tmp": v[5] }),
  source: "supabase/functions/_backend/public/queries/organization/get_org_members_rpc.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string }, { aid: bigint | null; uid: string | null; email: string | null; image_url: string | null; role: string | null; is_tmp: boolean | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getOrgMembersRpc.StandardQuery;
};
export declare namespace getOrgMembersRpc {
  type Params = { orgId: string };
  type Row = { aid: bigint | null; uid: string | null; email: string | null; image_url: string | null; role: string | null; is_tmp: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "aid"; decode(value: string): bigint }, { readonly name: "uid"; decode(value: string): string }, { readonly name: "email"; decode(value: string): string }, { readonly name: "image_url"; decode(value: string): string }, { readonly name: "role"; decode(value: string): string }, { readonly name: "is_tmp"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT
 *   COALESCE(current_plan.name, solo_plan.name) AS plan_name,
 *   COALESCE(current_plan.native_build_concurrency, solo_plan.native_build_concurrency) AS native_build_concurrency
 * FROM public.orgs o
 * LEFT JOIN public.stripe_info si ON o.customer_id = si.customer_id
 * LEFT JOIN public.plans current_plan ON si.product_id IN (current_plan.stripe_id, current_plan.stripe_id_us)
 * LEFT JOIN public.plans solo_plan ON solo_plan.name = 'Solo'
 * WHERE o.id = :orgId
 * LIMIT 1
 * ```
 *
 * Postgres reads every row of plans: no index serves its join on ((si.product_id)::text = (current_plan.stripe_id)::text) OR ((si.product_id)::text = (current_plan.stripe_id_us)::text).
 */
export const getOrgNativeBuildConcurrencyLimit = reylo.definePostgresQuery({
  sql: "SELECT\n  COALESCE(current_plan.name, solo_plan.name) AS plan_name,\n  COALESCE(current_plan.native_build_concurrency, solo_plan.native_build_concurrency) AS native_build_concurrency\nFROM public.orgs o\nLEFT JOIN public.stripe_info si ON o.customer_id = si.customer_id\nLEFT JOIN public.plans current_plan ON si.product_id IN (current_plan.stripe_id, current_plan.stripe_id_us)\nLEFT JOIN public.plans solo_plan ON solo_plan.name = 'Solo'\nWHERE o.id = :orgId\nLIMIT 1\n",
  params: ["orgId"],
  cardinality: "maybeOne",
  text: "SELECT\n  COALESCE(current_plan.name, solo_plan.name) AS plan_name,\n  COALESCE(current_plan.native_build_concurrency, solo_plan.native_build_concurrency) AS native_build_concurrency\nFROM public.orgs o\nLEFT JOIN public.stripe_info si ON o.customer_id = si.customer_id\nLEFT JOIN public.plans current_plan ON si.product_id IN (current_plan.stripe_id, current_plan.stripe_id_us)\nLEFT JOIN public.plans solo_plan ON solo_plan.name = 'Solo'\nWHERE o.id = $1\nLIMIT 1",
  order: ["orgId"],
  marks: [[447,449]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["plan_name","text"],["native_build_concurrency","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "plan_name": v[0], "native_build_concurrency": v[1] }),
  source: "supabase/functions/_backend/public/queries/builds/get_org_native_build_concurrency_limit.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string }, { plan_name: string | null; native_build_concurrency: number | null }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getOrgNativeBuildConcurrencyLimit.StandardQuery;
};
export declare namespace getOrgNativeBuildConcurrencyLimit {
  type Params = { orgId: string };
  type Row = { plan_name: string | null; native_build_concurrency: number | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "plan_name"; decode(value: string): string }, { readonly name: "native_build_concurrency"; decode(value: string): number }] } }
}

/**
 * ```sql
 * SELECT
 *   COALESCE(current_plan.name, solo_plan.name) AS plan_name,
 *   COALESCE(current_plan.native_build_queue_priority, solo_plan.native_build_queue_priority) AS native_build_queue_priority
 * FROM public.orgs o
 * LEFT JOIN public.stripe_info si ON o.customer_id = si.customer_id
 * LEFT JOIN public.plans current_plan ON si.product_id IN (current_plan.stripe_id, current_plan.stripe_id_us)
 * LEFT JOIN public.plans solo_plan ON solo_plan.name = 'Solo'
 * WHERE o.id = :orgId
 * LIMIT 1
 * ```
 *
 * Postgres reads every row of plans: no index serves its join on ((si.product_id)::text = (current_plan.stripe_id)::text) OR ((si.product_id)::text = (current_plan.stripe_id_us)::text).
 */
export const getOrgNativeBuildQueuePriority = reylo.definePostgresQuery({
  sql: "SELECT\n  COALESCE(current_plan.name, solo_plan.name) AS plan_name,\n  COALESCE(current_plan.native_build_queue_priority, solo_plan.native_build_queue_priority) AS native_build_queue_priority\nFROM public.orgs o\nLEFT JOIN public.stripe_info si ON o.customer_id = si.customer_id\nLEFT JOIN public.plans current_plan ON si.product_id IN (current_plan.stripe_id, current_plan.stripe_id_us)\nLEFT JOIN public.plans solo_plan ON solo_plan.name = 'Solo'\nWHERE o.id = :orgId\nLIMIT 1\n",
  params: ["orgId"],
  cardinality: "maybeOne",
  text: "SELECT\n  COALESCE(current_plan.name, solo_plan.name) AS plan_name,\n  COALESCE(current_plan.native_build_queue_priority, solo_plan.native_build_queue_priority) AS native_build_queue_priority\nFROM public.orgs o\nLEFT JOIN public.stripe_info si ON o.customer_id = si.customer_id\nLEFT JOIN public.plans current_plan ON si.product_id IN (current_plan.stripe_id, current_plan.stripe_id_us)\nLEFT JOIN public.plans solo_plan ON solo_plan.name = 'Solo'\nWHERE o.id = $1\nLIMIT 1",
  order: ["orgId"],
  marks: [[456,458]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["plan_name","text"],["native_build_queue_priority","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "plan_name": v[0], "native_build_queue_priority": v[1] }),
  source: "supabase/functions/_backend/public/queries/builds/get_org_native_build_queue_priority.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string }, { plan_name: string | null; native_build_queue_priority: number | null }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getOrgNativeBuildQueuePriority.StandardQuery;
};
export declare namespace getOrgNativeBuildQueuePriority {
  type Params = { orgId: string };
  type Row = { plan_name: string | null; native_build_queue_priority: number | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "plan_name"; decode(value: string): string }, { readonly name: "native_build_queue_priority"; decode(value: string): number }] } }
}

/**
 * ```sql
 * SELECT id, name, scope_type, description, priority_rank::float8 AS priority_rank, is_assignable, created_at, created_by
 * FROM public.roles
 * WHERE roles.name = :roleName AND roles.scope_type = 'org'
 * LIMIT 1
 * ```
 */
export const getOrgRoleByName = reylo.definePostgresQuery({
  sql: "SELECT id, name, scope_type, description, priority_rank::float8 AS priority_rank, is_assignable, created_at, created_by\nFROM public.roles\nWHERE roles.name = :roleName AND roles.scope_type = 'org'\nLIMIT 1\n",
  params: ["roleName"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT id, name, scope_type, description, priority_rank::float8 AS priority_rank, is_assignable, created_at, created_by\nFROM public.roles\nWHERE roles.name = $1 AND roles.scope_type = 'org'\nLIMIT 1",
  order: ["roleName"],
  marks: [[157,159]],
  inputs: {"roleName":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"],["name","text"],["scope_type","text"],["description","text"],["priority_rank","float"],["is_assignable","bool"],["created_at","timestamptz"],["created_by","text"]],
  readers: { bool: reylo.readBool, float: reylo.readNumber, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "name": v[1], "scope_type": v[2], "description": v[3], "priority_rank": v[4], "is_assignable": v[5], "created_at": v[6], "created_by": v[7] }),
  source: "supabase/functions/_backend/public/queries/organization/get_org_role_by_name.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ roleName: string }, { id: string; name: string; scope_type: string; description: string | null; priority_rank: number; is_assignable: boolean; created_at: string; created_by: string | null }, "maybeOne", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": getOrgRoleByName.StandardQuery;
};
export declare namespace getOrgRoleByName {
  type Params = { roleName: string };
  type Row = { id: string; name: string; scope_type: string; description: string | null; priority_rank: number; is_assignable: boolean; created_at: string; created_by: string | null };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "scope_type"; decode(value: string): string }, { readonly name: "description"; decode(value: string): string }, { readonly name: "priority_rank"; decode(value: string): number }, { readonly name: "is_assignable"; decode(value: string): boolean }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "created_by"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id
 * FROM public.roles
 * WHERE name = public.rbac_role_org_super_admin()
 *   AND scope_type = public.rbac_scope_org()
 * LIMIT 1
 * ```
 */
export const getOrgSuperAdminRoleId = reylo.definePostgresQuery({
  sql: "SELECT id\nFROM public.roles\nWHERE name = public.rbac_role_org_super_admin()\n  AND scope_type = public.rbac_scope_org()\nLIMIT 1\n",
  params: [],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT id\nFROM public.roles\nWHERE name = public.rbac_role_org_super_admin()\n  AND scope_type = public.rbac_scope_org()\nLIMIT 1",
  order: [],
  marks: [],
  inputs: {},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  source: "supabase/functions/_backend/public/queries/organization/get_org_super_admin_role_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<Record<never, never>, { id: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getOrgSuperAdminRoleId.StandardQuery;
};
export declare namespace getOrgSuperAdminRoleId {
  type Params = Record<never, never>;
  type Row = { id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id, app_id, platform, status, url, emulator_id, started_at, device_stopped_at, requested_by, max_duration_minutes
 * FROM public.simulator_sessions
 * WHERE id = :sessionId::uuid AND owner_org = :orgId AND app_id = :appId
 * ```
 */
export const getOwnedSimulatorSession = reylo.definePostgresQuery({
  sql: "SELECT id, app_id, platform, status, url, emulator_id, started_at, device_stopped_at, requested_by, max_duration_minutes\nFROM public.simulator_sessions\nWHERE id = :sessionId::uuid AND owner_org = :orgId AND app_id = :appId\n",
  params: ["sessionId","orgId","appId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT id, app_id, platform, status, url, emulator_id, started_at, device_stopped_at, requested_by, max_duration_minutes\nFROM public.simulator_sessions\nWHERE id = $1::uuid AND owner_org = $2 AND app_id = $3",
  order: ["sessionId","orgId","appId"],
  marks: [[163,165],[188,190],[204,206]],
  inputs: {"sessionId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"],["app_id","text"],["platform","text"],["status","text"],["url","text"],["emulator_id","text"],["started_at","timestamptz"],["device_stopped_at","timestamptz"],["requested_by","text"],["max_duration_minutes","int"]],
  readers: { int: reylo.readNumber, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "app_id": v[1], "platform": v[2], "status": v[3], "url": v[4], "emulator_id": v[5], "started_at": v[6], "device_stopped_at": v[7], "requested_by": v[8], "max_duration_minutes": v[9] }),
  source: "supabase/functions/_backend/public/queries/builds/get_owned_simulator_session.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ sessionId: string; orgId: string; appId: string }, { id: string; app_id: string; platform: "ios" | "android"; status: "new" | "queued" | "starting" | "in-progress" | "stopped" | "errored"; url: string | null; emulator_id: string | null; started_at: string | null; device_stopped_at: string | null; requested_by: string | null; max_duration_minutes: number }, "maybeOne", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": getOwnedSimulatorSession.StandardQuery;
};
export declare namespace getOwnedSimulatorSession {
  type Params = { sessionId: string; orgId: string; appId: string };
  type Row = { id: string; app_id: string; platform: "ios" | "android"; status: "new" | "queued" | "starting" | "in-progress" | "stopped" | "errored"; url: string | null; emulator_id: string | null; started_at: string | null; device_stopped_at: string | null; requested_by: string | null; max_duration_minutes: number };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "platform"; decode(value: string): "ios" | "android" }, { readonly name: "status"; decode(value: string): "new" | "queued" | "starting" | "in-progress" | "stopped" | "errored" }, { readonly name: "url"; decode(value: string): string }, { readonly name: "emulator_id"; decode(value: string): string }, { readonly name: "started_at"; decode(value: string): string }, { readonly name: "device_stopped_at"; decode(value: string): string }, { readonly name: "requested_by"; decode(value: string): string }, { readonly name: "max_duration_minutes"; decode(value: string): number }] } }
}

/**
 * ```sql
 * SELECT
 *   s.subname,
 *   s.subenabled,
 *   COALESCE(bool_or(ss.pid IS NOT NULL), false) AS has_apply_worker,
 *   COALESCE(bool_or(ss.last_msg_receipt_time IS NOT NULL), false) AS has_recent_receipt,
 *   MAX(EXTRACT(EPOCH FROM (now() - ss.last_msg_receipt_time)))
 *     FILTER (WHERE ss.last_msg_receipt_time IS NOT NULL) AS apply_lag_seconds,
 *   MAX(ss.last_msg_receipt_time) AS last_msg_receipt_time
 * FROM pg_subscription s
 * LEFT JOIN pg_stat_subscription ss ON ss.subname = s.subname
 * GROUP BY s.subname, s.subenabled
 * ORDER BY s.subname
 * ```
 */
export const getSubscriptionHealth = reylo.definePostgresQuery({
  sql: "SELECT\n  s.subname,\n  s.subenabled,\n  COALESCE(bool_or(ss.pid IS NOT NULL), false) AS has_apply_worker,\n  COALESCE(bool_or(ss.last_msg_receipt_time IS NOT NULL), false) AS has_recent_receipt,\n  MAX(EXTRACT(EPOCH FROM (now() - ss.last_msg_receipt_time)))\n    FILTER (WHERE ss.last_msg_receipt_time IS NOT NULL) AS apply_lag_seconds,\n  MAX(ss.last_msg_receipt_time) AS last_msg_receipt_time\nFROM pg_subscription s\nLEFT JOIN pg_stat_subscription ss ON ss.subname = s.subname\nGROUP BY s.subname, s.subenabled\nORDER BY s.subname\n",
  params: [],
  cardinality: "many",
  readOnly: true,
  text: "SELECT\n  s.subname,\n  s.subenabled,\n  COALESCE(bool_or(ss.pid IS NOT NULL), false) AS has_apply_worker,\n  COALESCE(bool_or(ss.last_msg_receipt_time IS NOT NULL), false) AS has_recent_receipt,\n  MAX(EXTRACT(EPOCH FROM (now() - ss.last_msg_receipt_time)))\n    FILTER (WHERE ss.last_msg_receipt_time IS NOT NULL) AS apply_lag_seconds,\n  MAX(ss.last_msg_receipt_time) AS last_msg_receipt_time\nFROM pg_subscription s\nLEFT JOIN pg_stat_subscription ss ON ss.subname = s.subname\nGROUP BY s.subname, s.subenabled\nORDER BY s.subname",
  order: [],
  marks: [],
  inputs: {},
  columns: [["subname","text"],["subenabled","bool"],["has_apply_worker","bool"],["has_recent_receipt","bool"],["apply_lag_seconds","decimal"],["last_msg_receipt_time","timestamptz"]],
  readers: { bool: reylo.readBool, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "subname": v[0], "subenabled": v[1], "has_apply_worker": v[2], "has_recent_receipt": v[3], "apply_lag_seconds": v[4], "last_msg_receipt_time": v[5] }),
  key: ["subname","subenabled"],
  source: "supabase/functions/_backend/public/queries/replication/get_subscription_health.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<Record<never, never>, { subname: string; subenabled: boolean; has_apply_worker: boolean; has_recent_receipt: boolean; apply_lag_seconds: string | null; last_msg_receipt_time: string | null }, "many", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": getSubscriptionHealth.StandardQuery;
};
export declare namespace getSubscriptionHealth {
  type Params = Record<never, never>;
  type Row = { subname: string; subenabled: boolean; has_apply_worker: boolean; has_recent_receipt: boolean; apply_lag_seconds: string | null; last_msg_receipt_time: string | null };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "subname"; decode(value: string): string }, { readonly name: "subenabled"; decode(value: string): boolean }, { readonly name: "has_apply_worker"; decode(value: string): boolean }, { readonly name: "has_recent_receipt"; decode(value: string): boolean }, { readonly name: "apply_lag_seconds"; decode(value: string): string }, { readonly name: "last_msg_receipt_time"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT email
 * FROM public.users
 * WHERE id = :userId
 * ```
 */
export const getUserEmailForSupportLogs = reylo.definePostgresQuery({
  sql: "SELECT email\nFROM public.users\nWHERE id = :userId\n",
  params: ["userId"],
  cardinality: "maybeOne",
  text: "SELECT email\nFROM public.users\nWHERE id = $1",
  order: ["userId"],
  marks: [[42,44]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["email","text"]],
  row: (v) => ({ "email": v[0] }),
  source: "supabase/functions/_backend/public/queries/builds/get_user_email_for_support_logs.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ userId: string }, { email: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getUserEmailForSupportLogs.StandardQuery;
};
export declare namespace getUserEmailForSupportLogs {
  type Params = { userId: string };
  type Row = { email: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "email"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id, email
 * FROM public.users
 * WHERE id = :userId
 * ```
 */
export const getUserIdAndEmailById = reylo.definePostgresQuery({
  sql: "SELECT id, email\nFROM public.users\nWHERE id = :userId\n",
  params: ["userId"],
  cardinality: "maybeOne",
  text: "SELECT id, email\nFROM public.users\nWHERE id = $1",
  order: ["userId"],
  marks: [[46,48]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["email","text"]],
  row: (v) => ({ "id": v[0], "email": v[1] }),
  source: "supabase/functions/_backend/public/queries/organization/get_user_id_and_email_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ userId: string }, { id: string; email: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getUserIdAndEmailById.StandardQuery;
};
export declare namespace getUserIdAndEmailById {
  type Params = { userId: string };
  type Row = { id: string; email: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "email"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT *
 * FROM public.get_user_org_ids()
 * ```
 */
export const getUserOrgIdsRpc = reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.get_user_org_ids()\n",
  params: [],
  cardinality: "many",
  text: "SELECT *\nFROM public.get_user_org_ids()",
  order: [],
  marks: [],
  inputs: {},
  columns: [["org_id","text"]],
  row: (v) => ({ "org_id": v[0] }),
  source: "supabase/functions/_backend/public/queries/statistics/get_user_org_ids_rpc.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<Record<never, never>, { org_id: string | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getUserOrgIdsRpc.StandardQuery;
};
export declare namespace getUserOrgIdsRpc {
  type Params = Record<never, never>;
  type Row = { org_id: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "org_id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id, principal_type, principal_id, role_id, scope_type, org_id, app_id, bundle_id::float8 AS bundle_id, channel_id, granted_by, granted_at, expires_at, reason, is_direct, parent_binding_id
 * FROM public.role_bindings
 * WHERE role_bindings.principal_type = 'user'
 *   AND role_bindings.principal_id = :targetUserId
 *   AND role_bindings.scope_type = 'org'
 *   AND role_bindings.org_id = :orgId
 *   AND role_bindings.app_id IS NULL
 *   AND role_bindings.channel_id IS NULL
 * LIMIT 1
 * ```
 */
export const getUserOrgRoleBinding = reylo.definePostgresQuery({
  sql: "SELECT id, principal_type, principal_id, role_id, scope_type, org_id, app_id, bundle_id::float8 AS bundle_id, channel_id, granted_by, granted_at, expires_at, reason, is_direct, parent_binding_id\nFROM public.role_bindings\nWHERE role_bindings.principal_type = 'user'\n  AND role_bindings.principal_id = :targetUserId\n  AND role_bindings.scope_type = 'org'\n  AND role_bindings.org_id = :orgId\n  AND role_bindings.app_id IS NULL\n  AND role_bindings.channel_id IS NULL\nLIMIT 1\n",
  params: ["targetUserId","orgId"],
  cardinality: "maybeOne",
  text: "SELECT id, principal_type, principal_id, role_id, scope_type, org_id, app_id, bundle_id::float8 AS bundle_id, channel_id, granted_by, granted_at, expires_at, reason, is_direct, parent_binding_id\nFROM public.role_bindings\nWHERE role_bindings.principal_type = 'user'\n  AND role_bindings.principal_id = $1\n  AND role_bindings.scope_type = 'org'\n  AND role_bindings.org_id = $2\n  AND role_bindings.app_id IS NULL\n  AND role_bindings.channel_id IS NULL\nLIMIT 1",
  order: ["targetUserId","orgId"],
  marks: [[300,302],[371,373]],
  inputs: {"targetUserId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["principal_type","text"],["principal_id","text"],["role_id","text"],["scope_type","text"],["org_id","text"],["app_id","text"],["bundle_id","float"],["channel_id","text"],["granted_by","text"],["granted_at","timestamptz"],["expires_at","timestamptz"],["reason","text"],["is_direct","bool"],["parent_binding_id","text"]],
  readers: { bool: reylo.readBool, float: reylo.readNumber, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "principal_type": v[1], "principal_id": v[2], "role_id": v[3], "scope_type": v[4], "org_id": v[5], "app_id": v[6], "bundle_id": v[7], "channel_id": v[8], "granted_by": v[9], "granted_at": v[10], "expires_at": v[11], "reason": v[12], "is_direct": v[13], "parent_binding_id": v[14] }),
  source: "supabase/functions/_backend/public/queries/organization/get_user_org_role_binding.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ targetUserId: string; orgId: string }, { id: string; principal_type: string; principal_id: string; role_id: string; scope_type: string; org_id: string; app_id: string | null; bundle_id: number | null; channel_id: string | null; granted_by: string; granted_at: string; expires_at: string | null; reason: string | null; is_direct: boolean; parent_binding_id: string | null }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getUserOrgRoleBinding.StandardQuery;
};
export declare namespace getUserOrgRoleBinding {
  type Params = { targetUserId: string; orgId: string };
  type Row = { id: string; principal_type: string; principal_id: string; role_id: string; scope_type: string; org_id: string; app_id: string | null; bundle_id: number | null; channel_id: string | null; granted_by: string; granted_at: string; expires_at: string | null; reason: string | null; is_direct: boolean; parent_binding_id: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "principal_type"; decode(value: string): string }, { readonly name: "principal_id"; decode(value: string): string }, { readonly name: "role_id"; decode(value: string): string }, { readonly name: "scope_type"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "bundle_id"; decode(value: string): number }, { readonly name: "channel_id"; decode(value: string): string }, { readonly name: "granted_by"; decode(value: string): string }, { readonly name: "granted_at"; decode(value: string): string }, { readonly name: "expires_at"; decode(value: string): string }, { readonly name: "reason"; decode(value: string): string }, { readonly name: "is_direct"; decode(value: string): boolean }, { readonly name: "parent_binding_id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id, email, first_name, last_name, country, discord_username, format_locale, enable_notifications, opt_for_newsletters, email_preferences, image_url, created_at
 * FROM public.users
 * WHERE id = :userId
 * ```
 */
export const getUserProfileById = reylo.definePostgresQuery({
  sql: "SELECT id, email, first_name, last_name, country, discord_username, format_locale, enable_notifications, opt_for_newsletters, email_preferences, image_url, created_at\nFROM public.users\nWHERE id = :userId\n",
  params: ["userId"],
  cardinality: "maybeOne",
  text: "SELECT id, email, first_name, last_name, country, discord_username, format_locale, enable_notifications, opt_for_newsletters, email_preferences, image_url, created_at\nFROM public.users\nWHERE id = $1",
  order: ["userId"],
  marks: [[196,198]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["email","text"],["first_name","text"],["last_name","text"],["country","text"],["discord_username","text"],["format_locale","text"],["enable_notifications","bool"],["opt_for_newsletters","bool"],["email_preferences","json"],["image_url","text"],["created_at","timestamptz"]],
  readers: { bool: reylo.readBool, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "email": v[1], "first_name": v[2], "last_name": v[3], "country": v[4], "discord_username": v[5], "format_locale": v[6], "enable_notifications": v[7], "opt_for_newsletters": v[8], "email_preferences": v[9], "image_url": v[10], "created_at": v[11] }),
  source: "supabase/functions/_backend/public/queries/user/get_user_profile_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ userId: string }, {
  id: string;
  email: string;
  first_name: string | null;
  last_name: string | null;
  country: string | null;
  /** Optional Discord username supplied by the user for future experience enrichment. */
  discord_username: string | null;
  /** Optional BCP 47 locale tag used for date and number formatting. Language stays independent from formatting. */
  format_locale: string | null;
  enable_notifications: boolean;
  opt_for_newsletters: boolean;
  /** Per-user email notification preferences. Keys: usage_limit, credit_usage, onboarding, builder_onboarding, weekly_stats, monthly_stats, billing_period_stats, deploy_stats_24h, bundle_created, bundle_deployed, device_error, channel_self_rejected, cli_realtime_feed, bundle_incompatible, security_updates. Values are booleans. security_updates defaults false (opt-in). */
  email_preferences: Json;
  image_url: string | null;
  created_at: string | null;
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getUserProfileById.StandardQuery;
};
export declare namespace getUserProfileById {
  type Params = { userId: string };
  type Row = {
    id: string;
    email: string;
    first_name: string | null;
    last_name: string | null;
    country: string | null;
    /** Optional Discord username supplied by the user for future experience enrichment. */
    discord_username: string | null;
    /** Optional BCP 47 locale tag used for date and number formatting. Language stays independent from formatting. */
    format_locale: string | null;
    enable_notifications: boolean;
    opt_for_newsletters: boolean;
    /** Per-user email notification preferences. Keys: usage_limit, credit_usage, onboarding, builder_onboarding, weekly_stats, monthly_stats, billing_period_stats, deploy_stats_24h, bundle_created, bundle_deployed, device_error, channel_self_rejected, cli_realtime_feed, bundle_incompatible, security_updates. Values are booleans. security_updates defaults false (opt-in). */
    email_preferences: Json;
    image_url: string | null;
    created_at: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "email"; decode(value: string): string }, { readonly name: "first_name"; decode(value: string): string }, { readonly name: "last_name"; decode(value: string): string }, { readonly name: "country"; decode(value: string): string }, { readonly name: "discord_username"; decode(value: string): string }, { readonly name: "format_locale"; decode(value: string): string }, { readonly name: "enable_notifications"; decode(value: string): boolean }, { readonly name: "opt_for_newsletters"; decode(value: string): boolean }, { readonly name: "email_preferences"; decode(value: string): Json }, { readonly name: "image_url"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT *
 * FROM public.webhooks
 * WHERE id = :webhookId
 * ```
 */
export const getWebhookByIdFull = reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.webhooks\nWHERE id = :webhookId\n",
  params: ["webhookId"],
  cardinality: "maybeOne",
  text: "SELECT *\nFROM public.webhooks\nWHERE id = $1",
  order: ["webhookId"],
  marks: [[41,43]],
  inputs: {"webhookId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["org_id","text"],["name","text"],["url","text"],["secret","text"],["enabled","bool"],["events","text[]"],["created_at","timestamptz"],["updated_at","timestamptz"],["created_by","text"],["delivery_version","text"],["source","text"],["expires_at","timestamptz"],["mcp_event","text"],["mcp_arguments","json"],["mcp_verified_at","timestamptz"]],
  readers: { bool: reylo.readBool, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "org_id": v[1], "name": v[2], "url": v[3], "secret": v[4], "enabled": v[5], "events": v[6], "created_at": v[7], "updated_at": v[8], "created_by": v[9], "delivery_version": v[10], "source": v[11], "expires_at": v[12], "mcp_event": v[13], "mcp_arguments": v[14], "mcp_verified_at": v[15] }),
  dimensions: reylo.arrayDimensions,
  source: "supabase/functions/_backend/public/queries/webhooks/get_webhook_by_id_full.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ webhookId: string }, {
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
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getWebhookByIdFull.StandardQuery;
};
export declare namespace getWebhookByIdFull {
  type Params = { webhookId: string };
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

/**
 * ```sql
 * SELECT
 *   count(*) FILTER (WHERE status = 'success')::int AS success,
 *   count(*) FILTER (WHERE status = 'failed')::int AS failed,
 *   count(*) FILTER (WHERE status = 'pending')::int AS pending
 * FROM (
 *   SELECT status
 *   FROM public.webhook_deliveries
 *   WHERE webhook_id = :webhookId
 *     AND created_at >= :since::timestamptz
 *   LIMIT 1000
 * ) recent
 * ```
 */
export const getWebhookDeliveryStats24h = reylo.definePostgresQuery({
  sql: "SELECT\n  count(*) FILTER (WHERE status = 'success')::int AS success,\n  count(*) FILTER (WHERE status = 'failed')::int AS failed,\n  count(*) FILTER (WHERE status = 'pending')::int AS pending\nFROM (\n  SELECT status\n  FROM public.webhook_deliveries\n  WHERE webhook_id = :webhookId\n    AND created_at >= :since::timestamptz\n  LIMIT 1000\n) recent\n",
  params: ["webhookId","since"],
  cardinality: "one",
  readOnly: true,
  text: "SELECT\n  count(*) FILTER (WHERE status = 'success')::int AS success,\n  count(*) FILTER (WHERE status = 'failed')::int AS failed,\n  count(*) FILTER (WHERE status = 'pending')::int AS pending\nFROM (\n  SELECT status\n  FROM public.webhook_deliveries\n  WHERE webhook_id = $1\n    AND created_at >= $2::timestamptz\n  LIMIT 1000\n) recent",
  order: ["webhookId","since"],
  marks: [[267,269],[292,294]],
  inputs: {"webhookId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"since":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [["success","int"],["failed","int"],["pending","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "success": v[0], "failed": v[1], "pending": v[2] }),
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/public/queries/webhooks/get_webhook_delivery_stats_24h.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ webhookId: string; since: string }, { success: number; failed: number; pending: number }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getWebhookDeliveryStats24h.StandardQuery;
};
export declare namespace getWebhookDeliveryStats24h {
  type Params = { webhookId: string; since: string };
  type Row = { success: number; failed: number; pending: number };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "success"; decode(value: string): number }, { readonly name: "failed"; decode(value: string): number }, { readonly name: "pending"; decode(value: string): number }] } }
}

/**
 * ```sql
 * SELECT id, org_id, source
 * FROM public.webhooks
 * WHERE id = :webhookId
 * ```
 */
export const getWebhookForUpdate = reylo.definePostgresQuery({
  sql: "SELECT id, org_id, source\nFROM public.webhooks\nWHERE id = :webhookId\n",
  params: ["webhookId"],
  cardinality: "maybeOne",
  text: "SELECT id, org_id, source\nFROM public.webhooks\nWHERE id = $1",
  order: ["webhookId"],
  marks: [[58,60]],
  inputs: {"webhookId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["org_id","text"],["source","text"]],
  row: (v) => ({ "id": v[0], "org_id": v[1], "source": v[2] }),
  source: "supabase/functions/_backend/public/queries/webhooks/get_webhook_for_update.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ webhookId: string }, {
  id: string;
  org_id: string;
  /** console = dashboard webhooks; mcp = MCP Events subscriptions. */
  source: "console" | "mcp";
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getWebhookForUpdate.StandardQuery;
};
export declare namespace getWebhookForUpdate {
  type Params = { webhookId: string };
  type Row = {
    id: string;
    org_id: string;
    /** console = dashboard webhooks; mcp = MCP Events subscriptions. */
    source: "console" | "mcp";
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "source"; decode(value: string): "console" | "mcp" }] } }
}

/**
 * ```sql
 * SELECT id, org_id
 * FROM public.webhooks
 * WHERE id = :webhookId
 * ```
 */
export const getWebhookOrgById = reylo.definePostgresQuery({
  sql: "SELECT id, org_id\nFROM public.webhooks\nWHERE id = :webhookId\n",
  params: ["webhookId"],
  cardinality: "maybeOne",
  text: "SELECT id, org_id\nFROM public.webhooks\nWHERE id = $1",
  order: ["webhookId"],
  marks: [[50,52]],
  inputs: {"webhookId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["org_id","text"]],
  row: (v) => ({ "id": v[0], "org_id": v[1] }),
  source: "supabase/functions/_backend/public/queries/webhooks/get_webhook_org_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ webhookId: string }, { id: string; org_id: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getWebhookOrgById.StandardQuery;
};
export declare namespace getWebhookOrgById {
  type Params = { webhookId: string };
  type Row = { id: string; org_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id, org_id, name, url, enabled, events, delivery_version, created_at, updated_at, created_by, source, expires_at, mcp_event, mcp_arguments, mcp_verified_at
 * FROM public.webhooks
 * WHERE id = :webhookId AND org_id = :orgId
 * ```
 */
export const getWebhookPublicById = reylo.definePostgresQuery({
  sql: "SELECT id, org_id, name, url, enabled, events, delivery_version, created_at, updated_at, created_by, source, expires_at, mcp_event, mcp_arguments, mcp_verified_at\nFROM public.webhooks\nWHERE id = :webhookId AND org_id = :orgId\n",
  params: ["webhookId","orgId"],
  cardinality: "maybeOne",
  text: "SELECT id, org_id, name, url, enabled, events, delivery_version, created_at, updated_at, created_by, source, expires_at, mcp_event, mcp_arguments, mcp_verified_at\nFROM public.webhooks\nWHERE id = $1 AND org_id = $2",
  order: ["webhookId","orgId"],
  marks: [[195,197],[211,213]],
  inputs: {"webhookId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["org_id","text"],["name","text"],["url","text"],["enabled","bool"],["events","text[]"],["delivery_version","text"],["created_at","timestamptz"],["updated_at","timestamptz"],["created_by","text"],["source","text"],["expires_at","timestamptz"],["mcp_event","text"],["mcp_arguments","json"],["mcp_verified_at","timestamptz"]],
  readers: { bool: reylo.readBool, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "org_id": v[1], "name": v[2], "url": v[3], "enabled": v[4], "events": v[5], "delivery_version": v[6], "created_at": v[7], "updated_at": v[8], "created_by": v[9], "source": v[10], "expires_at": v[11], "mcp_event": v[12], "mcp_arguments": v[13], "mcp_verified_at": v[14] }),
  dimensions: reylo.arrayDimensions,
  source: "supabase/functions/_backend/public/queries/webhooks/get_webhook_public_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ webhookId: string; orgId: string }, {
  id: string;
  org_id: string;
  name: string;
  url: string;
  enabled: boolean;
  events: (string | null)[];
  /** Webhook delivery format version. legacy preserves existing Capgo payloads; standard uses Standard Webhooks payload and headers. */
  delivery_version: string;
  created_at: string;
  updated_at: string;
  created_by: string;
  /** console = dashboard webhooks; mcp = MCP Events subscriptions. */
  source: "console" | "mcp";
  expires_at: string | null;
  mcp_event: string | null;
  mcp_arguments: Json;
  mcp_verified_at: string | null;
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getWebhookPublicById.StandardQuery;
};
export declare namespace getWebhookPublicById {
  type Params = { webhookId: string; orgId: string };
  type Row = {
    id: string;
    org_id: string;
    name: string;
    url: string;
    enabled: boolean;
    events: (string | null)[];
    /** Webhook delivery format version. legacy preserves existing Capgo payloads; standard uses Standard Webhooks payload and headers. */
    delivery_version: string;
    created_at: string;
    updated_at: string;
    created_by: string;
    /** console = dashboard webhooks; mcp = MCP Events subscriptions. */
    source: "console" | "mcp";
    expires_at: string | null;
    mcp_event: string | null;
    mcp_arguments: Json;
    mcp_verified_at: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "url"; decode(value: string): string }, { readonly name: "enabled"; decode(value: string): boolean }, { readonly name: "events"; decode(value: string): (string | null)[] }, { readonly name: "delivery_version"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "created_by"; decode(value: string): string }, { readonly name: "source"; decode(value: string): "console" | "mcp" }, { readonly name: "expires_at"; decode(value: string): string }, { readonly name: "mcp_event"; decode(value: string): string }, { readonly name: "mcp_arguments"; decode(value: string): Json }, { readonly name: "mcp_verified_at"; decode(value: string): string }] } }
}

/**
 * ```sql
 * INSERT INTO public.role_bindings (
 *   principal_type,
 *   principal_id,
 *   role_id,
 *   scope_type,
 *   org_id,
 *   granted_by,
 *   granted_at,
 *   reason,
 *   is_direct
 * )
 * VALUES (
 *   public.rbac_principal_apikey(),
 *   :apikeyRbacId::uuid,
 *   :roleId::uuid,
 *   public.rbac_scope_org(),
 *   :orgId::uuid,
 *   :grantedBy::uuid,
 *   pg_catalog.now(),
 *   'Auto-granted to API key on org creation',
 *   true
 * )
 * ON CONFLICT DO NOTHING
 * ```
 */
export const grantApikeyOrgSuperAdminBinding = reylo.definePostgresQuery({
  sql: "INSERT INTO public.role_bindings (\n  principal_type,\n  principal_id,\n  role_id,\n  scope_type,\n  org_id,\n  granted_by,\n  granted_at,\n  reason,\n  is_direct\n)\nVALUES (\n  public.rbac_principal_apikey(),\n  :apikeyRbacId::uuid,\n  :roleId::uuid,\n  public.rbac_scope_org(),\n  :orgId::uuid,\n  :grantedBy::uuid,\n  pg_catalog.now(),\n  'Auto-granted to API key on org creation',\n  true\n)\nON CONFLICT DO NOTHING\n",
  params: ["apikeyRbacId","roleId","orgId","grantedBy"],
  cardinality: "none",
  text: "INSERT INTO public.role_bindings (\n  principal_type,\n  principal_id,\n  role_id,\n  scope_type,\n  org_id,\n  granted_by,\n  granted_at,\n  reason,\n  is_direct\n)\nVALUES (\n  public.rbac_principal_apikey(),\n  $1::uuid,\n  $2::uuid,\n  public.rbac_scope_org(),\n  $3::uuid,\n  $4::uuid,\n  pg_catalog.now(),\n  'Auto-granted to API key on org creation',\n  true\n)\nON CONFLICT DO NOTHING",
  order: ["apikeyRbacId","roleId","orgId","grantedBy"],
  marks: [[201,203],[213,215],[252,254],[264,266]],
  inputs: {"apikeyRbacId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"roleId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"grantedBy":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/public/queries/organization/grant_apikey_org_super_admin_binding.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ apikeyRbacId: string; roleId: string; orgId: string; grantedBy: string }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": grantApikeyOrgSuperAdminBinding.StandardQuery;
};
export declare namespace grantApikeyOrgSuperAdminBinding {
  type Params = { apikeyRbacId: string; roleId: string; orgId: string; grantedBy: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * INSERT INTO public.app_build_credentials
 *   (app_id, owner_org, platform, ciphertext, key_version, summary, created_by, updated_by, updated_at)
 * VALUES (:appId, :ownerOrg, :platform, :ciphertext, :keyVersion, :summary::jsonb, :createdBy::nullable(uuid), :updatedBy, :updatedAt::timestamptz)
 * RETURNING id, updated_at, true AS inserted
 * ```
 */
export const insertAppBuildCredentials = reylo.definePostgresQuery({
  sql: "INSERT INTO public.app_build_credentials\n  (app_id, owner_org, platform, ciphertext, key_version, summary, created_by, updated_by, updated_at)\nVALUES (:appId, :ownerOrg, :platform, :ciphertext, :keyVersion, :summary::jsonb, :createdBy::nullable(uuid), :updatedBy, :updatedAt::timestamptz)\nRETURNING id, updated_at, true AS inserted\n",
  params: ["appId","ownerOrg","platform","ciphertext","keyVersion","summary","createdBy","updatedBy","updatedAt"],
  cardinality: "one",
  text: "INSERT INTO public.app_build_credentials\n  (app_id, owner_org, platform, ciphertext, key_version, summary, created_by, updated_by, updated_at)\nVALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::uuid, $8, $9::timestamptz)\nRETURNING id, updated_at, true AS inserted",
  order: ["appId","ownerOrg","platform","ciphertext","keyVersion","summary","createdBy","updatedBy","updatedAt"],
  marks: [[151,153],[155,157],[159,161],[163,165],[167,169],[171,173],[182,184],[192,194],[196,198]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"platform":{"type":{"kind":"enum","type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"values":[{"value":"ios"},{"value":"android"}]},"kind":"text","nullable":false},"ciphertext":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"keyVersion":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"summary":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false},"createdBy":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true},"updatedBy":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true},"updatedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [["id","text"],["updated_at","timestamptz"],["inserted","bool"]],
  readers: { bool: reylo.readBool, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "updated_at": v[1], "inserted": v[2] }),
  jsonWriter: reylo.jsonWriter,
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/public/queries/builds/insert_app_build_credentials.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{
  appId: string;
  ownerOrg: string;
  platform: "ios" | "android";
  /** AES-256-GCM envelope (v1:<iv>:<ciphertext>) of the credentials JSON, AAD bound to app_id and platform. Never decrypted in SQL. */
  ciphertext: string;
  /** Fingerprint of the BUILD_CREDENTIALS_ENCRYPTION_KEY that sealed ciphertext, used for key rotation. */
  keyVersion: string;
  /** Non-secret facts only: credential key names, iOS distribution, team id, upload method. Never secret values. */
  summary: JsonInput;
  createdBy?: string | null;
  updatedBy?: string | null;
  updatedAt: string;
}, { id: string; updated_at: string; inserted: true }, "one", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "app_id" | "ciphertext" | "created_at" | "id" | "key_version" | "owner_org" | "platform" | "summary" | "updated_at"; table: "app_build_credentials" };
  "23503": { constraint: "app_build_credentials_app_id_fkey" | "app_build_credentials_created_by_fkey" | "app_build_credentials_updated_by_fkey"; table: "app_build_credentials" | "apps" | "users" };
  "23505": { constraint: "app_build_credentials_app_platform_key" | "app_build_credentials_pkey"; table: "app_build_credentials" };
  "23514": { constraint: "app_build_credentials_platform_check"; table: "app_build_credentials" };
}>> & {
  readonly source: string;
  readonly "~standard": insertAppBuildCredentials.StandardQuery;
};
export declare namespace insertAppBuildCredentials {
  type Params = {
    appId: string;
    ownerOrg: string;
    platform: "ios" | "android";
    /** AES-256-GCM envelope (v1:<iv>:<ciphertext>) of the credentials JSON, AAD bound to app_id and platform. Never decrypted in SQL. */
    ciphertext: string;
    /** Fingerprint of the BUILD_CREDENTIALS_ENCRYPTION_KEY that sealed ciphertext, used for key rotation. */
    keyVersion: string;
    /** Non-secret facts only: credential key names, iOS distribution, team id, upload method. Never secret values. */
    summary: JsonInput;
    createdBy?: string | null;
    updatedBy?: string | null;
    updatedAt: string;
  };
  type Row = { id: string; updated_at: string; inserted: true };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "app_id" | "ciphertext" | "created_at" | "id" | "key_version" | "owner_org" | "platform" | "summary" | "updated_at"; table: "app_build_credentials" };
    "23503": { constraint: "app_build_credentials_app_id_fkey" | "app_build_credentials_created_by_fkey" | "app_build_credentials_updated_by_fkey"; table: "app_build_credentials" | "apps" | "users" };
    "23505": { constraint: "app_build_credentials_app_platform_key" | "app_build_credentials_pkey"; table: "app_build_credentials" };
    "23514": { constraint: "app_build_credentials_platform_check"; table: "app_build_credentials" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "inserted"; decode(value: string): true }] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT :userId::uuid AS user_id
 * )
 * INSERT INTO public.audit_logs (
 *   table_name, record_id, operation, org_id, user_id, actor_type, actor_user_id,
 *   actor_apikey_id, actor_apikey_name, old_record, new_record, changed_fields
 * )
 * SELECT
 *   'app_build_credentials',
 *   :recordId,
 *   :operation,
 *   :orgId,
 *   input.user_id,
 *   :actorType,
 *   input.user_id,
 *   :actorApikeyId::nullable(int8),
 *   :actorApikeyName::nullable(text),
 *   :oldRecord::nullable(jsonb),
 *   :newRecord::nullable(jsonb),
 *   :changedFields::nullable(text[])
 * FROM input
 * ```
 */
export const insertBuildCredentialsAuditLog = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :userId::uuid AS user_id\n)\nINSERT INTO public.audit_logs (\n  table_name, record_id, operation, org_id, user_id, actor_type, actor_user_id,\n  actor_apikey_id, actor_apikey_name, old_record, new_record, changed_fields\n)\nSELECT\n  'app_build_credentials',\n  :recordId,\n  :operation,\n  :orgId,\n  input.user_id,\n  :actorType,\n  input.user_id,\n  :actorApikeyId::nullable(int8),\n  :actorApikeyName::nullable(text),\n  :oldRecord::nullable(jsonb),\n  :newRecord::nullable(jsonb),\n  :changedFields::nullable(text[])\nFROM input\n",
  params: ["userId","recordId","operation","orgId","actorType","actorApikeyId","actorApikeyName","oldRecord","newRecord","changedFields"],
  cardinality: "none",
  text: "WITH input AS (\n  SELECT $1::uuid AS user_id\n)\nINSERT INTO public.audit_logs (\n  table_name, record_id, operation, org_id, user_id, actor_type, actor_user_id,\n  actor_apikey_id, actor_apikey_name, old_record, new_record, changed_fields\n)\nSELECT\n  'app_build_credentials',\n  $2,\n  $3,\n  $4,\n  input.user_id,\n  $5,\n  input.user_id,\n  $6::int8,\n  $7::text,\n  $8::jsonb,\n  $9::jsonb,\n  $10::text[]\nFROM input",
  order: ["userId","recordId","operation","orgId","actorType","actorApikeyId","actorApikeyName","oldRecord","newRecord","changedFields"],
  marks: [[25,27],[274,276],[280,282],[286,288],[309,311],[332,334],[344,346],[356,358],[369,371],[382,385]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"recordId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"operation":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"actorType":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"actorApikeyId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":true},"actorApikeyName":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"oldRecord":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":true},"newRecord":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":true},"changedFields":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":true}},
  columns: [],
  jsonWriter: reylo.jsonWriter,
  source: "supabase/functions/_backend/public/queries/builds/insert_build_credentials_audit_log.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ userId: string; recordId: string; operation: string; orgId: string; actorType: string; actorApikeyId?: number | bigint | string | null; actorApikeyName?: string | null; oldRecord?: JsonInput; newRecord?: JsonInput; changedFields?: string[] | null }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": insertBuildCredentialsAuditLog.StandardQuery;
};
export declare namespace insertBuildCredentialsAuditLog {
  type Params = { userId: string; recordId: string; operation: string; orgId: string; actorType: string; actorApikeyId?: number | bigint | string | null; actorApikeyName?: string | null; oldRecord?: JsonInput; newRecord?: JsonInput; changedFields?: string[] | null };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * INSERT INTO public.build_requests (
 *   app_id, owner_org, requested_by, platform, build_mode, build_config, ios_dependency_manager,
 *   status, builder_job_id, upload_session_key, upload_path, upload_url, upload_expires_at, uses_stored_credentials, queue_priority
 * )
 * VALUES (
 *   :appId, :ownerOrg, :requestedBy, :platform, :buildMode, :buildConfig::nullable(jsonb), :iosDependencyManager::nullable(text),
 *   'pending', :builderJobId, :uploadSessionKey, :uploadPath, :uploadUrl, :uploadExpiresAt::timestamptz, :usesStoredCredentials, :queuePriority
 * )
 * RETURNING id, status
 * ```
 */
export const insertBuildRequest = reylo.definePostgresQuery({
  sql: "INSERT INTO public.build_requests (\n  app_id, owner_org, requested_by, platform, build_mode, build_config, ios_dependency_manager,\n  status, builder_job_id, upload_session_key, upload_path, upload_url, upload_expires_at, uses_stored_credentials, queue_priority\n)\nVALUES (\n  :appId, :ownerOrg, :requestedBy, :platform, :buildMode, :buildConfig::nullable(jsonb), :iosDependencyManager::nullable(text),\n  'pending', :builderJobId, :uploadSessionKey, :uploadPath, :uploadUrl, :uploadExpiresAt::timestamptz, :usesStoredCredentials, :queuePriority\n)\nRETURNING id, status\n",
  params: ["appId","ownerOrg","requestedBy","platform","buildMode","buildConfig","iosDependencyManager","builderJobId","uploadSessionKey","uploadPath","uploadUrl","uploadExpiresAt","usesStoredCredentials","queuePriority"],
  cardinality: "one",
  text: "INSERT INTO public.build_requests (\n  app_id, owner_org, requested_by, platform, build_mode, build_config, ios_dependency_manager,\n  status, builder_job_id, upload_session_key, upload_path, upload_url, upload_expires_at, uses_stored_credentials, queue_priority\n)\nVALUES (\n  $1, $2, $3, $4, $5, $6::jsonb, $7::text,\n  'pending', $8, $9, $10, $11, $12::timestamptz, $13, $14\n)\nRETURNING id, status",
  order: ["appId","ownerOrg","requestedBy","platform","buildMode","buildConfig","iosDependencyManager","builderJobId","uploadSessionKey","uploadPath","uploadUrl","uploadExpiresAt","usesStoredCredentials","queuePriority"],
  marks: [[274,276],[278,280],[282,284],[286,288],[290,292],[294,296],[305,307],[328,330],[332,334],[336,339],[341,344],[346,349],[364,367],[369,372]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"requestedBy":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"platform":{"type":{"kind":"enum","type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"values":[{"value":"ios"},{"value":"android"}]},"kind":"text","nullable":false},"buildMode":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"buildConfig":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":true},"iosDependencyManager":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"builderJobId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":true},"uploadSessionKey":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"uploadPath":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"uploadUrl":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"uploadExpiresAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"usesStoredCredentials":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"queuePriority":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":true}},
  columns: [["id","text"],["status","text"]],
  row: (v) => ({ "id": v[0], "status": v[1] }),
  jsonWriter: reylo.jsonWriter,
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/public/queries/builds/insert_build_request.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{
  appId: string;
  ownerOrg: string;
  requestedBy: string;
  platform: "ios" | "android";
  buildMode: string;
  buildConfig?: JsonInput;
  /** iOS dependency manager detected by the CLI (cocoapods or spm). NULL for Android builds or CLIs that do not report it. */
  iosDependencyManager?: string | null;
  builderJobId?: string | null;
  uploadSessionKey: string;
  uploadPath: string;
  uploadUrl: string;
  uploadExpiresAt: string;
  usesStoredCredentials: boolean;
  /** Plan base queue priority captured when the build job was created. Used for support and status APIs; the builder stores its own copy on the job. */
  queuePriority?: number | null;
}, { id: string; status: string }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": insertBuildRequest.StandardQuery;
};
export declare namespace insertBuildRequest {
  type Params = {
    appId: string;
    ownerOrg: string;
    requestedBy: string;
    platform: "ios" | "android";
    buildMode: string;
    buildConfig?: JsonInput;
    /** iOS dependency manager detected by the CLI (cocoapods or spm). NULL for Android builds or CLIs that do not report it. */
    iosDependencyManager?: string | null;
    builderJobId?: string | null;
    uploadSessionKey: string;
    uploadPath: string;
    uploadUrl: string;
    uploadExpiresAt: string;
    usesStoredCredentials: boolean;
    /** Plan base queue priority captured when the build job was created. Used for support and status APIs; the builder stores its own copy on the job. */
    queuePriority?: number | null;
  };
  type Row = { id: string; status: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "status"; decode(value: string): string }] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT :userId::uuid AS user_id
 * )
 * INSERT INTO public.audit_logs (
 *   table_name, record_id, operation, org_id, user_id, actor_type, actor_user_id, old_record, new_record
 * )
 * SELECT
 *   'app_code_sync',
 *   :appId,
 *   :operation,
 *   :orgId,
 *   input.user_id,
 *   'user',
 *   input.user_id,
 *   :oldRecord::nullable(jsonb),
 *   :newRecord::nullable(jsonb)
 * FROM input
 * ```
 */
export const insertCodeSyncAuditLog = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :userId::uuid AS user_id\n)\nINSERT INTO public.audit_logs (\n  table_name, record_id, operation, org_id, user_id, actor_type, actor_user_id, old_record, new_record\n)\nSELECT\n  'app_code_sync',\n  :appId,\n  :operation,\n  :orgId,\n  input.user_id,\n  'user',\n  input.user_id,\n  :oldRecord::nullable(jsonb),\n  :newRecord::nullable(jsonb)\nFROM input\n",
  params: ["userId","appId","operation","orgId","oldRecord","newRecord"],
  cardinality: "none",
  text: "WITH input AS (\n  SELECT $1::uuid AS user_id\n)\nINSERT INTO public.audit_logs (\n  table_name, record_id, operation, org_id, user_id, actor_type, actor_user_id, old_record, new_record\n)\nSELECT\n  'app_code_sync',\n  $2,\n  $3,\n  $4,\n  input.user_id,\n  'user',\n  input.user_id,\n  $5::jsonb,\n  $6::jsonb\nFROM input",
  order: ["userId","appId","operation","orgId","oldRecord","newRecord"],
  marks: [[25,27],[212,214],[218,220],[224,226],[274,276],[287,289]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"operation":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"oldRecord":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":true},"newRecord":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":true}},
  columns: [],
  jsonWriter: reylo.jsonWriter,
  source: "supabase/functions/_backend/public/queries/builds/insert_code_sync_audit_log.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ userId: string; appId: string; operation: string; orgId: string; oldRecord?: JsonInput; newRecord?: JsonInput }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": insertCodeSyncAuditLog.StandardQuery;
};
export declare namespace insertCodeSyncAuditLog {
  type Params = { userId: string; appId: string; operation: string; orgId: string; oldRecord?: JsonInput; newRecord?: JsonInput };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT :status::text AS status
 * )
 * INSERT INTO public.notification_campaigns (
 *   owner_org, app_id, name, kind, status, audience, payload, scheduled_at, queued_at, created_by
 * )
 * SELECT
 *   :ownerOrg::uuid,
 *   :appId,
 *   :name,
 *   :kind,
 *   input.status,
 *   :audience::jsonb,
 *   :payload::jsonb,
 *   :scheduledAt::nullable(timestamptz),
 *   CASE WHEN input.status = 'queued' THEN now() ELSE NULL END,
 *   :createdBy::nullable(uuid)
 * FROM input
 * RETURNING id, created_at, updated_at, owner_org::text, app_id, name, kind, status, audience, payload, scheduled_at, queued_at, completed_at, counters
 * ```
 */
export const insertNotificationCampaign = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :status::text AS status\n)\nINSERT INTO public.notification_campaigns (\n  owner_org, app_id, name, kind, status, audience, payload, scheduled_at, queued_at, created_by\n)\nSELECT\n  :ownerOrg::uuid,\n  :appId,\n  :name,\n  :kind,\n  input.status,\n  :audience::jsonb,\n  :payload::jsonb,\n  :scheduledAt::nullable(timestamptz),\n  CASE WHEN input.status = 'queued' THEN now() ELSE NULL END,\n  :createdBy::nullable(uuid)\nFROM input\nRETURNING id, created_at, updated_at, owner_org::text, app_id, name, kind, status, audience, payload, scheduled_at, queued_at, completed_at, counters\n",
  params: ["status","ownerOrg","appId","name","kind","audience","payload","scheduledAt","createdBy"],
  cardinality: "one",
  text: "WITH input AS (\n  SELECT $1::text AS status\n)\nINSERT INTO public.notification_campaigns (\n  owner_org, app_id, name, kind, status, audience, payload, scheduled_at, queued_at, created_by\n)\nSELECT\n  $2::uuid,\n  $3,\n  $4,\n  $5,\n  input.status,\n  $6::jsonb,\n  $7::jsonb,\n  $8::timestamptz,\n  CASE WHEN input.status = 'queued' THEN now() ELSE NULL END,\n  $9::uuid\nFROM input\nRETURNING id, created_at, updated_at, owner_org::text, app_id, name, kind, status, audience, payload, scheduled_at, queued_at, completed_at, counters",
  order: ["status","ownerOrg","appId","name","kind","audience","payload","scheduledAt","createdBy"],
  marks: [[25,27],[197,199],[209,211],[215,217],[221,223],[243,245],[256,258],[269,271],[350,352]],
  inputs: {"status":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"size":{"max":50},"label":"varchar"},"kind":"text","nullable":false},"name":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"kind":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"audience":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false},"payload":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false},"scheduledAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":true},"createdBy":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true}},
  columns: [["id","text"],["created_at","timestamptz"],["updated_at","timestamptz"],["owner_org","text"],["app_id","text"],["name","text"],["kind","text"],["status","text"],["audience","json"],["payload","json"],["scheduled_at","timestamptz"],["queued_at","timestamptz"],["completed_at","timestamptz"],["counters","json"]],
  readers: { json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "created_at": v[1], "updated_at": v[2], "owner_org": v[3], "app_id": v[4], "name": v[5], "kind": v[6], "status": v[7], "audience": v[8], "payload": v[9], "scheduled_at": v[10], "queued_at": v[11], "completed_at": v[12], "counters": v[13] }),
  jsonWriter: reylo.jsonWriter,
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/public/queries/notifications/insert_notification_campaign.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ status: string; ownerOrg: string; appId: string; name: string; kind: string; audience: JsonInput; payload: JsonInput; scheduledAt?: string | null; createdBy?: string | null }, { id: string; created_at: string; updated_at: string; owner_org: string; app_id: string; name: string; kind: "alert" | "background" | "badge" | "update_check"; status: "draft" | "scheduled" | "queued" | "sending" | "sent" | "paused" | "failed" | "cancelled"; audience: Json; payload: Json; scheduled_at: string | null; queued_at: string | null; completed_at: string | null; counters: Json }, "one", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "app_id" | "audience" | "counters" | "created_at" | "id" | "kind" | "name" | "owner_org" | "payload" | "status" | "updated_at"; table: "notification_campaigns" };
  "23503": { constraint: "notification_campaigns_app_id_fkey" | "notification_campaigns_owner_org_app_id_fkey" | "notification_campaigns_owner_org_fkey"; table: "apps" | "notification_campaigns" | "orgs" };
  "23505": { constraint: "notification_campaigns_pkey"; table: "notification_campaigns" };
  "23514": { constraint: "notification_campaigns_kind_check" | "notification_campaigns_status_check"; table: "notification_campaigns" };
}>> & {
  readonly source: string;
  readonly "~standard": insertNotificationCampaign.StandardQuery;
};
export declare namespace insertNotificationCampaign {
  type Params = { status: string; ownerOrg: string; appId: string; name: string; kind: string; audience: JsonInput; payload: JsonInput; scheduledAt?: string | null; createdBy?: string | null };
  type Row = { id: string; created_at: string; updated_at: string; owner_org: string; app_id: string; name: string; kind: "alert" | "background" | "badge" | "update_check"; status: "draft" | "scheduled" | "queued" | "sending" | "sent" | "paused" | "failed" | "cancelled"; audience: Json; payload: Json; scheduled_at: string | null; queued_at: string | null; completed_at: string | null; counters: Json };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "app_id" | "audience" | "counters" | "created_at" | "id" | "kind" | "name" | "owner_org" | "payload" | "status" | "updated_at"; table: "notification_campaigns" };
    "23503": { constraint: "notification_campaigns_app_id_fkey" | "notification_campaigns_owner_org_app_id_fkey" | "notification_campaigns_owner_org_fkey"; table: "apps" | "notification_campaigns" | "orgs" };
    "23505": { constraint: "notification_campaigns_pkey"; table: "notification_campaigns" };
    "23514": { constraint: "notification_campaigns_kind_check" | "notification_campaigns_status_check"; table: "notification_campaigns" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "kind"; decode(value: string): "alert" | "background" | "badge" | "update_check" }, { readonly name: "status"; decode(value: string): "draft" | "scheduled" | "queued" | "sending" | "sent" | "paused" | "failed" | "cancelled" }, { readonly name: "audience"; decode(value: string): Json }, { readonly name: "payload"; decode(value: string): Json }, { readonly name: "scheduled_at"; decode(value: string): string }, { readonly name: "queued_at"; decode(value: string): string }, { readonly name: "completed_at"; decode(value: string): string }, { readonly name: "counters"; decode(value: string): Json }] } }
}

/**
 * ```sql
 * INSERT INTO public.orgs (
 *   id,
 *   name,
 *   created_by,
 *   management_email,
 *   website,
 *   onboarding,
 *   default_channels_enabled
 * )
 * VALUES (
 *   :id::uuid,
 *   :name::varchar,
 *   :createdBy::uuid,
 *   :managementEmail::varchar,
 *   :website::nullable(varchar),
 *   :onboarding::jsonb,
 *   true
 * )
 * ```
 */
export const insertOrganization = reylo.definePostgresQuery({
  sql: "INSERT INTO public.orgs (\n  id,\n  name,\n  created_by,\n  management_email,\n  website,\n  onboarding,\n  default_channels_enabled\n)\nVALUES (\n  :id::uuid,\n  :name::varchar,\n  :createdBy::uuid,\n  :managementEmail::varchar,\n  :website::nullable(varchar),\n  :onboarding::jsonb,\n  true\n)\n",
  params: ["id","name","createdBy","managementEmail","website","onboarding"],
  cardinality: "none",
  text: "INSERT INTO public.orgs (\n  id,\n  name,\n  created_by,\n  management_email,\n  website,\n  onboarding,\n  default_channels_enabled\n)\nVALUES (\n  $1::uuid,\n  $2::varchar,\n  $3::uuid,\n  $4::varchar,\n  $5::varchar,\n  $6::jsonb,\n  true\n)",
  order: ["id","name","createdBy","managementEmail","website","onboarding"],
  marks: [[139,141],[151,153],[166,168],[178,180],[193,195],[208,210]],
  inputs: {"id":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"name":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"createdBy":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"managementEmail":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"website":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":true},"onboarding":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false}},
  columns: [],
  jsonWriter: reylo.jsonWriter,
  source: "supabase/functions/_backend/public/queries/organization/insert_organization.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{
  id: string;
  name: string;
  createdBy: string;
  managementEmail: string;
  website?: string | null;
  /** Onboarding answers (extensible JSONB). Currently: {"intent": unknown|ota|builder|both|exploring|publish, "starting_out": boolean, "development_environment": hosted_builder|ai_assistant|hand_coded|other|local_project|exploring|skipped}. Used for segmentation and to tailor the org experience. */
  onboarding: JsonInput;
}, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": insertOrganization.StandardQuery;
};
export declare namespace insertOrganization {
  type Params = {
    id: string;
    name: string;
    createdBy: string;
    managementEmail: string;
    website?: string | null;
    /** Onboarding answers (extensible JSONB). Currently: {"intent": unknown|ota|builder|both|exploring|publish, "starting_out": boolean, "development_environment": hosted_builder|ai_assistant|hand_coded|other|local_project|exploring|skipped}. Used for segmentation and to tailor the org experience. */
    onboarding: JsonInput;
  };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * INSERT INTO public.stripe_info (customer_id, product_id, billing_account, trial_at, status, is_good_plan)
 * VALUES (:customerId, :productId, :billingAccount, :trialAt::timestamptz, NULL, true)
 * ```
 */
export const insertPendingStripeInfo = reylo.definePostgresQuery({
  sql: "INSERT INTO public.stripe_info (customer_id, product_id, billing_account, trial_at, status, is_good_plan)\nVALUES (:customerId, :productId, :billingAccount, :trialAt::timestamptz, NULL, true)\n",
  params: ["customerId","productId","billingAccount","trialAt"],
  cardinality: "none",
  text: "INSERT INTO public.stripe_info (customer_id, product_id, billing_account, trial_at, status, is_good_plan)\nVALUES ($1, $2, $3, $4::timestamptz, NULL, true)",
  order: ["customerId","productId","billingAccount","trialAt"],
  marks: [[114,116],[118,120],[122,124],[126,128]],
  inputs: {"customerId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"productId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"billingAccount":{"type":{"kind":"enum","type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"values":[{"value":"ee"},{"value":"us"}]},"kind":"text","nullable":false},"trialAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [],
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/public/queries/organization/insert_pending_stripe_info.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{
  customerId: string;
  productId: string;
  /** Stripe account: ee (Capgo OÜ legacy) or us (CodepushGo LLC). */
  billingAccount: "ee" | "us";
  trialAt: string;
}, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": insertPendingStripeInfo.StandardQuery;
};
export declare namespace insertPendingStripeInfo {
  type Params = {
    customerId: string;
    productId: string;
    /** Stripe account: ee (Capgo OÜ legacy) or us (CodepushGo LLC). */
    billingAccount: "ee" | "us";
    trialAt: string;
  };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * INSERT INTO public.simulator_sessions (
 *   owner_org, app_id, platform, name, status, requested_by, max_duration_minutes
 * )
 * VALUES (:orgId, :appId, :platform, :name::nullable(text), 'starting', :userId, 40)
 * RETURNING id
 * ```
 */
export const insertSimulatorSession = reylo.definePostgresQuery({
  sql: "INSERT INTO public.simulator_sessions (\n  owner_org, app_id, platform, name, status, requested_by, max_duration_minutes\n)\nVALUES (:orgId, :appId, :platform, :name::nullable(text), 'starting', :userId, 40)\nRETURNING id\n",
  params: ["orgId","appId","platform","name","userId"],
  cardinality: "one",
  text: "INSERT INTO public.simulator_sessions (\n  owner_org, app_id, platform, name, status, requested_by, max_duration_minutes\n)\nVALUES ($1, $2, $3, $4::text, 'starting', $5, 40)\nRETURNING id",
  order: ["orgId","appId","platform","name","userId"],
  marks: [[130,132],[134,136],[138,140],[142,144],[164,166]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"platform":{"type":{"kind":"enum","type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"values":[{"value":"ios"},{"value":"android"}]},"kind":"text","nullable":false},"name":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  source: "supabase/functions/_backend/public/queries/builds/insert_simulator_session.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string; appId: string; platform: "ios" | "android"; name?: string | null; userId?: string | null }, { id: string }, "one", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "app_id" | "created_at" | "id" | "max_duration_minutes" | "owner_org" | "platform" | "status" | "updated_at"; table: "simulator_sessions" };
  "23503": { constraint: "simulator_sessions_app_id_fkey" | "simulator_sessions_owner_org_fkey" | "simulator_sessions_requested_by_fkey"; table: "apps" | "orgs" | "simulator_sessions" | "users" };
  "23505": { constraint: "simulator_sessions_pkey"; table: "simulator_sessions" };
  "23514": { constraint: "simulator_sessions_max_duration_minutes_check" | "simulator_sessions_platform_check" | "simulator_sessions_status_check"; table: "simulator_sessions" };
}>> & {
  readonly source: string;
  readonly "~standard": insertSimulatorSession.StandardQuery;
};
export declare namespace insertSimulatorSession {
  type Params = { orgId: string; appId: string; platform: "ios" | "android"; name?: string | null; userId?: string | null };
  type Row = { id: string };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "app_id" | "created_at" | "id" | "max_duration_minutes" | "owner_org" | "platform" | "status" | "updated_at"; table: "simulator_sessions" };
    "23503": { constraint: "simulator_sessions_app_id_fkey" | "simulator_sessions_owner_org_fkey" | "simulator_sessions_requested_by_fkey"; table: "apps" | "orgs" | "simulator_sessions" | "users" };
    "23505": { constraint: "simulator_sessions_pkey"; table: "simulator_sessions" };
    "23514": { constraint: "simulator_sessions_max_duration_minutes_check" | "simulator_sessions_platform_check" | "simulator_sessions_status_check"; table: "simulator_sessions" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * INSERT INTO public.webhooks (org_id, name, url, events, enabled, delivery_version, created_by)
 * VALUES (:orgId, :name, :url, :events::text[], :enabled, :deliveryVersion, :createdBy)
 * RETURNING id, org_id, name, url, enabled, events, delivery_version, created_at, updated_at, created_by, source, expires_at, mcp_event, mcp_arguments, mcp_verified_at, secret
 * ```
 */
export const insertWebhook = reylo.definePostgresQuery({
  sql: "INSERT INTO public.webhooks (org_id, name, url, events, enabled, delivery_version, created_by)\nVALUES (:orgId, :name, :url, :events::text[], :enabled, :deliveryVersion, :createdBy)\nRETURNING id, org_id, name, url, enabled, events, delivery_version, created_at, updated_at, created_by, source, expires_at, mcp_event, mcp_arguments, mcp_verified_at, secret\n",
  params: ["orgId","name","url","events","enabled","deliveryVersion","createdBy"],
  cardinality: "one",
  text: "INSERT INTO public.webhooks (org_id, name, url, events, enabled, delivery_version, created_by)\nVALUES ($1, $2, $3, $4::text[], $5, $6, $7)\nRETURNING id, org_id, name, url, enabled, events, delivery_version, created_at, updated_at, created_by, source, expires_at, mcp_event, mcp_arguments, mcp_verified_at, secret",
  order: ["orgId","name","url","events","enabled","deliveryVersion","createdBy"],
  marks: [[103,105],[107,109],[111,113],[115,117],[127,129],[131,133],[135,137]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"name":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"url":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"events":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"enabled":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"deliveryVersion":{"type":{"kind":"text","code_points":[[1,1114111]],"pattern":"(legacy|standard)","label":"text"},"kind":"text","nullable":false},"createdBy":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["org_id","text"],["name","text"],["url","text"],["enabled","bool"],["events","text[]"],["delivery_version","text"],["created_at","timestamptz"],["updated_at","timestamptz"],["created_by","text"],["source","text"],["expires_at","timestamptz"],["mcp_event","text"],["mcp_arguments","json"],["mcp_verified_at","timestamptz"],["secret","text"]],
  readers: { bool: reylo.readBool, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "org_id": v[1], "name": v[2], "url": v[3], "enabled": v[4], "events": v[5], "delivery_version": v[6], "created_at": v[7], "updated_at": v[8], "created_by": v[9], "source": v[10], "expires_at": v[11], "mcp_event": v[12], "mcp_arguments": v[13], "mcp_verified_at": v[14], "secret": v[15] }),
  dimensions: reylo.arrayDimensions,
  source: "supabase/functions/_backend/public/queries/webhooks/insert_webhook.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{
  orgId: string;
  name: string;
  url: string;
  events: string[];
  enabled: boolean;
  /** Webhook delivery format version. legacy preserves existing Capgo payloads; standard uses Standard Webhooks payload and headers. */
  deliveryVersion: string;
  createdBy: string;
}, {
  id: string;
  org_id: string;
  name: string;
  url: string;
  enabled: boolean;
  events: (string | null)[];
  /** Webhook delivery format version. legacy preserves existing Capgo payloads; standard uses Standard Webhooks payload and headers. */
  delivery_version: string;
  created_at: string;
  updated_at: string;
  created_by: string;
  /** console = dashboard webhooks; mcp = MCP Events subscriptions. */
  source: "console" | "mcp";
  expires_at: string | null;
  mcp_event: string | null;
  mcp_arguments: Json;
  mcp_verified_at: string | null;
  /** Standard Webhooks HMAC-SHA256 secret in whsec_ base64 format. */
  secret: string;
}, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": insertWebhook.StandardQuery;
};
export declare namespace insertWebhook {
  type Params = {
    orgId: string;
    name: string;
    url: string;
    events: string[];
    enabled: boolean;
    /** Webhook delivery format version. legacy preserves existing Capgo payloads; standard uses Standard Webhooks payload and headers. */
    deliveryVersion: string;
    createdBy: string;
  };
  type Row = {
    id: string;
    org_id: string;
    name: string;
    url: string;
    enabled: boolean;
    events: (string | null)[];
    /** Webhook delivery format version. legacy preserves existing Capgo payloads; standard uses Standard Webhooks payload and headers. */
    delivery_version: string;
    created_at: string;
    updated_at: string;
    created_by: string;
    /** console = dashboard webhooks; mcp = MCP Events subscriptions. */
    source: "console" | "mcp";
    expires_at: string | null;
    mcp_event: string | null;
    mcp_arguments: Json;
    mcp_verified_at: string | null;
    /** Standard Webhooks HMAC-SHA256 secret in whsec_ base64 format. */
    secret: string;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "url"; decode(value: string): string }, { readonly name: "enabled"; decode(value: string): boolean }, { readonly name: "events"; decode(value: string): (string | null)[] }, { readonly name: "delivery_version"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "created_by"; decode(value: string): string }, { readonly name: "source"; decode(value: string): "console" | "mcp" }, { readonly name: "expires_at"; decode(value: string): string }, { readonly name: "mcp_event"; decode(value: string): string }, { readonly name: "mcp_arguments"; decode(value: string): Json }, { readonly name: "mcp_verified_at"; decode(value: string): string }, { readonly name: "secret"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id, emulator_id, started_at, created_at, max_duration_minutes
 * FROM public.simulator_sessions
 * WHERE owner_org = :orgId
 *   AND status IN ('new', 'queued', 'starting', 'in-progress')
 *   AND emulator_id IS NOT NULL
 *   AND device_stopped_at IS NULL
 * ```
 */
export const listActiveOrgSimulatorSessions = reylo.definePostgresQuery({
  sql: "SELECT id, emulator_id, started_at, created_at, max_duration_minutes\nFROM public.simulator_sessions\nWHERE owner_org = :orgId\n  AND status IN ('new', 'queued', 'starting', 'in-progress')\n  AND emulator_id IS NOT NULL\n  AND device_stopped_at IS NULL\n",
  params: ["orgId"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT id, emulator_id, started_at, created_at, max_duration_minutes\nFROM public.simulator_sessions\nWHERE owner_org = $1\n  AND status IN ('new', 'queued', 'starting', 'in-progress')\n  AND emulator_id IS NOT NULL\n  AND device_stopped_at IS NULL",
  order: ["orgId"],
  marks: [[118,120]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["emulator_id","text"],["started_at","timestamptz"],["created_at","timestamptz"],["max_duration_minutes","int"]],
  readers: { int: reylo.readNumber, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "emulator_id": v[1], "started_at": v[2], "created_at": v[3], "max_duration_minutes": v[4] }),
  key: ["id"],
  source: "supabase/functions/_backend/public/queries/builds/list_active_org_simulator_sessions.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string }, { id: string; emulator_id: string; started_at: string | null; created_at: string; max_duration_minutes: number }, "many", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": listActiveOrgSimulatorSessions.StandardQuery;
};
export declare namespace listActiveOrgSimulatorSessions {
  type Params = { orgId: string };
  type Row = { id: string; emulator_id: string; started_at: string | null; created_at: string; max_duration_minutes: number };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "emulator_id"; decode(value: string): string }, { readonly name: "started_at"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "max_duration_minutes"; decode(value: string): number }] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT :platform::nullable(text) AS target_platform
 * )
 * SELECT c.id, c.platform, c.ciphertext, c.key_version, c.summary, c.created_at, c.updated_at, c.created_by
 * FROM public.app_build_credentials AS c, input
 * WHERE c.app_id = :appId
 *   AND (input.target_platform IS NULL OR c.platform = input.target_platform)
 * ```
 */
export const listAppBuildCredentials = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :platform::nullable(text) AS target_platform\n)\nSELECT c.id, c.platform, c.ciphertext, c.key_version, c.summary, c.created_at, c.updated_at, c.created_by\nFROM public.app_build_credentials AS c, input\nWHERE c.app_id = :appId\n  AND (input.target_platform IS NULL OR c.platform = input.target_platform)\n",
  params: ["platform","appId"],
  cardinality: "many",
  readOnly: true,
  text: "WITH input AS (\n  SELECT $1::text AS target_platform\n)\nSELECT c.id, c.platform, c.ciphertext, c.key_version, c.summary, c.created_at, c.updated_at, c.created_by\nFROM public.app_build_credentials AS c, input\nWHERE c.app_id = $2\n  AND (input.target_platform IS NULL OR c.platform = input.target_platform)",
  order: ["platform","appId"],
  marks: [[25,27],[224,226]],
  inputs: {"platform":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"],["platform","text"],["ciphertext","text"],["key_version","text"],["summary","json"],["created_at","timestamptz"],["updated_at","timestamptz"],["created_by","text"]],
  readers: { json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "platform": v[1], "ciphertext": v[2], "key_version": v[3], "summary": v[4], "created_at": v[5], "updated_at": v[6], "created_by": v[7] }),
  key: ["id"],
  source: "supabase/functions/_backend/public/queries/builds/list_app_build_credentials.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ platform?: string | null; appId: string }, {
  id: string;
  platform: "ios" | "android";
  /** AES-256-GCM envelope (v1:<iv>:<ciphertext>) of the credentials JSON, AAD bound to app_id and platform. Never decrypted in SQL. */
  ciphertext: string;
  /** Fingerprint of the BUILD_CREDENTIALS_ENCRYPTION_KEY that sealed ciphertext, used for key rotation. */
  key_version: string;
  /** Non-secret facts only: credential key names, iOS distribution, team id, upload method. Never secret values. */
  summary: Json;
  created_at: string;
  updated_at: string;
  created_by: string | null;
}, "many", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": listAppBuildCredentials.StandardQuery;
};
export declare namespace listAppBuildCredentials {
  type Params = { platform?: string | null; appId: string };
  type Row = {
    id: string;
    platform: "ios" | "android";
    /** AES-256-GCM envelope (v1:<iv>:<ciphertext>) of the credentials JSON, AAD bound to app_id and platform. Never decrypted in SQL. */
    ciphertext: string;
    /** Fingerprint of the BUILD_CREDENTIALS_ENCRYPTION_KEY that sealed ciphertext, used for key rotation. */
    key_version: string;
    /** Non-secret facts only: credential key names, iOS distribution, team id, upload method. Never secret values. */
    summary: Json;
    created_at: string;
    updated_at: string;
    created_by: string | null;
  };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "platform"; decode(value: string): "ios" | "android" }, { readonly name: "ciphertext"; decode(value: string): string }, { readonly name: "key_version"; decode(value: string): string }, { readonly name: "summary"; decode(value: string): Json }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "created_by"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT s.id, s.platform, s.status, s.url, s.started_at, s.finished_at,
 *        l.build_time_unit, l.billable_seconds
 * FROM public.simulator_sessions s
 * LEFT JOIN public.build_logs l ON l.build_id = s.id::varchar AND l.org_id = s.owner_org
 * WHERE s.owner_org = :orgId AND s.app_id = :appId
 * ORDER BY s.created_at DESC
 * LIMIT 50
 * ```
 */
export const listAppSimulatorSessions = reylo.definePostgresQuery({
  sql: "SELECT s.id, s.platform, s.status, s.url, s.started_at, s.finished_at,\n       l.build_time_unit, l.billable_seconds\nFROM public.simulator_sessions s\nLEFT JOIN public.build_logs l ON l.build_id = s.id::varchar AND l.org_id = s.owner_org\nWHERE s.owner_org = :orgId AND s.app_id = :appId\nORDER BY s.created_at DESC\nLIMIT 50\n",
  params: ["orgId","appId"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT s.id, s.platform, s.status, s.url, s.started_at, s.finished_at,\n       l.build_time_unit, l.billable_seconds\nFROM public.simulator_sessions s\nLEFT JOIN public.build_logs l ON l.build_id = s.id::varchar AND l.org_id = s.owner_org\nWHERE s.owner_org = $1 AND s.app_id = $2\nORDER BY s.created_at DESC\nLIMIT 50",
  order: ["orgId","appId"],
  marks: [[256,258],[274,276]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"],["platform","text"],["status","text"],["url","text"],["started_at","timestamptz"],["finished_at","timestamptz"],["build_time_unit","int8"],["billable_seconds","int8"]],
  readers: { int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "platform": v[1], "status": v[2], "url": v[3], "started_at": v[4], "finished_at": v[5], "build_time_unit": v[6], "billable_seconds": v[7] }),
  key: ["id"],
  source: "supabase/functions/_backend/public/queries/builds/list_app_simulator_sessions.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string; appId: string }, { id: string; platform: "ios" | "android"; status: "new" | "queued" | "starting" | "in-progress" | "stopped" | "errored"; url: string | null; started_at: string | null; finished_at: string | null; build_time_unit: bigint | null; billable_seconds: bigint | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listAppSimulatorSessions.StandardQuery;
};
export declare namespace listAppSimulatorSessions {
  type Params = { orgId: string; appId: string };
  type Row = { id: string; platform: "ios" | "android"; status: "new" | "queued" | "starting" | "in-progress" | "stopped" | "errored"; url: string | null; started_at: string | null; finished_at: string | null; build_time_unit: bigint | null; billable_seconds: bigint | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "platform"; decode(value: string): "ios" | "android" }, { readonly name: "status"; decode(value: string): "new" | "queued" | "starting" | "in-progress" | "stopped" | "errored" }, { readonly name: "url"; decode(value: string): string }, { readonly name: "started_at"; decode(value: string): string }, { readonly name: "finished_at"; decode(value: string): string }, { readonly name: "build_time_unit"; decode(value: string): bigint }, { readonly name: "billable_seconds"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * SELECT status, apple_device_id
 * FROM public.build_ios_devices
 * WHERE app_id = :appId
 * ```
 */
export const listBuildIosDeviceStatuses = reylo.definePostgresQuery({
  sql: "SELECT status, apple_device_id\nFROM public.build_ios_devices\nWHERE app_id = :appId\n",
  params: ["appId"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT status, apple_device_id\nFROM public.build_ios_devices\nWHERE app_id = $1",
  order: ["appId"],
  marks: [[76,78]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["status","text"],["apple_device_id","text"]],
  row: (v) => ({ "status": v[0], "apple_device_id": v[1] }),
  source: "supabase/functions/_backend/public/queries/builds/list_build_ios_device_statuses.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, {
  status: "pending" | "registered" | "failed";
  /** App Store Connect device resource id once registered with Apple. */
  apple_device_id: string | null;
}, "many", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": listBuildIosDeviceStatuses.StandardQuery;
};
export declare namespace listBuildIosDeviceStatuses {
  type Params = { appId: string };
  type Row = {
    status: "pending" | "registered" | "failed";
    /** App Store Connect device resource id once registered with Apple. */
    apple_device_id: string | null;
  };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "status"; decode(value: string): "pending" | "registered" | "failed" }, { readonly name: "apple_device_id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT udid, name, product, os_version, status, last_error, created_at
 * FROM public.build_ios_devices
 * WHERE app_id = :appId
 * ORDER BY created_at
 * ```
 */
export const listBuildIosDevices = reylo.definePostgresQuery({
  sql: "SELECT udid, name, product, os_version, status, last_error, created_at\nFROM public.build_ios_devices\nWHERE app_id = :appId\nORDER BY created_at\n",
  params: ["appId"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT udid, name, product, os_version, status, last_error, created_at\nFROM public.build_ios_devices\nWHERE app_id = $1\nORDER BY created_at",
  order: ["appId"],
  marks: [[116,118]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["udid","text"],["name","text"],["product","text"],["os_version","text"],["status","text"],["last_error","text"],["created_at","timestamptz"]],
  readers: { timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "udid": v[0], "name": v[1], "product": v[2], "os_version": v[3], "status": v[4], "last_error": v[5], "created_at": v[6] }),
  key: ["udid"],
  source: "supabase/functions/_backend/public/queries/builds/list_build_ios_devices.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, { udid: string; name: string; product: string; os_version: string; status: "pending" | "registered" | "failed"; last_error: string | null; created_at: string }, "many", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": listBuildIosDevices.StandardQuery;
};
export declare namespace listBuildIosDevices {
  type Params = { appId: string };
  type Row = { udid: string; name: string; product: string; os_version: string; status: "pending" | "registered" | "failed"; last_error: string | null; created_at: string };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "udid"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "product"; decode(value: string): string }, { readonly name: "os_version"; decode(value: string): string }, { readonly name: "status"; decode(value: string): "pending" | "registered" | "failed" }, { readonly name: "last_error"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id, udid, name, status, apple_device_id
 * FROM public.build_ios_devices
 * WHERE app_id = :appId
 * ORDER BY created_at
 * ```
 */
export const listBuildIosDevicesForSigning = reylo.definePostgresQuery({
  sql: "SELECT id, udid, name, status, apple_device_id\nFROM public.build_ios_devices\nWHERE app_id = :appId\nORDER BY created_at\n",
  params: ["appId"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT id, udid, name, status, apple_device_id\nFROM public.build_ios_devices\nWHERE app_id = $1\nORDER BY created_at",
  order: ["appId"],
  marks: [[92,94]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"],["udid","text"],["name","text"],["status","text"],["apple_device_id","text"]],
  row: (v) => ({ "id": v[0], "udid": v[1], "name": v[2], "status": v[3], "apple_device_id": v[4] }),
  key: ["id"],
  source: "supabase/functions/_backend/public/queries/builds/list_build_ios_devices_for_signing.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, {
  id: string;
  udid: string;
  name: string;
  status: "pending" | "registered" | "failed";
  /** App Store Connect device resource id once registered with Apple. */
  apple_device_id: string | null;
}, "many", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": listBuildIosDevicesForSigning.StandardQuery;
};
export declare namespace listBuildIosDevicesForSigning {
  type Params = { appId: string };
  type Row = {
    id: string;
    udid: string;
    name: string;
    status: "pending" | "registered" | "failed";
    /** App Store Connect device resource id once registered with Apple. */
    apple_device_id: string | null;
  };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "udid"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "status"; decode(value: string): "pending" | "registered" | "failed" }, { readonly name: "apple_device_id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT provider, status, config, secret_ref, secret_ciphertext
 * FROM public.notification_provider_configs
 * WHERE app_id = :appId
 *   AND status = 'configured'
 * ORDER BY provider ASC
 * ```
 */
export const listConfiguredNotificationProviders = reylo.definePostgresQuery({
  sql: "SELECT provider, status, config, secret_ref, secret_ciphertext\nFROM public.notification_provider_configs\nWHERE app_id = :appId\n  AND status = 'configured'\nORDER BY provider ASC\n",
  params: ["appId"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT provider, status, config, secret_ref, secret_ciphertext\nFROM public.notification_provider_configs\nWHERE app_id = $1\n  AND status = 'configured'\nORDER BY provider ASC",
  order: ["appId"],
  marks: [[120,122]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["provider","text"],["status","text"],["config","json"],["secret_ref","text"],["secret_ciphertext","text"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "provider": v[0], "status": v[1], "config": v[2], "secret_ref": v[3], "secret_ciphertext": v[4] }),
  key: ["provider"],
  ordered: true,
  source: "supabase/functions/_backend/public/queries/notifications/list_configured_notification_providers.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, {
  provider: "fcm" | "apns";
  status: "draft" | "configured" | "disabled" | "error";
  config: Json;
  secret_ref: string | null;
  /** AES-GCM encrypted push credential material for hosted Capgo. Null when using worker env secret_ref (self-host). */
  secret_ciphertext: string | null;
}, "many", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": listConfiguredNotificationProviders.StandardQuery;
};
export declare namespace listConfiguredNotificationProviders {
  type Params = { appId: string };
  type Row = {
    provider: "fcm" | "apns";
    status: "draft" | "configured" | "disabled" | "error";
    config: Json;
    secret_ref: string | null;
    /** AES-GCM encrypted push credential material for hosted Capgo. Null when using worker env secret_ref (self-host). */
    secret_ciphertext: string | null;
  };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "provider"; decode(value: string): "fcm" | "apns" }, { readonly name: "status"; decode(value: string): "draft" | "configured" | "disabled" | "error" }, { readonly name: "config"; decode(value: string): Json }, { readonly name: "secret_ref"; decode(value: string): string }, { readonly name: "secret_ciphertext"; decode(value: string): string }]; readonly ordered: true } }
}

/**
 * ```sql
 * SELECT date, app_id, version_name, get, install, uninstall
 * FROM public.daily_version
 * WHERE app_id = :appId
 *   AND date >= :fromDate::date
 *   AND date <= :toDate::date
 *   AND version_name IS NOT NULL
 * ORDER BY date ASC
 * LIMIT 1000
 * ```
 */
export const listDailyVersionBundleUsage = reylo.definePostgresQuery({
  sql: "SELECT date, app_id, version_name, get, install, uninstall\nFROM public.daily_version\nWHERE app_id = :appId\n  AND date >= :fromDate::date\n  AND date <= :toDate::date\n  AND version_name IS NOT NULL\nORDER BY date ASC\nLIMIT 1000\n",
  params: ["appId","fromDate","toDate"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT date, app_id, version_name, get, install, uninstall\nFROM public.daily_version\nWHERE app_id = $1\n  AND date >= $2::date\n  AND date <= $3::date\n  AND version_name IS NOT NULL\nORDER BY date ASC\nLIMIT 1000",
  order: ["appId","fromDate","toDate"],
  marks: [[100,102],[117,119],[140,142]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"fromDate":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false},"toDate":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false}},
  columns: [["date","date"],["app_id","text"],["version_name","text"],["get","int8"],["install","int8"],["uninstall","int8"]],
  readers: { date: reylo.readDate, int8: reylo.readInt8 },
  row: (v) => ({ "date": v[0], "app_id": v[1], "version_name": v[2], "get": v[3], "install": v[4], "uninstall": v[5] }),
  valueChecks: { time: reylo.timeCheck },
  key: ["date","app_id","version_name"],
  source: "supabase/functions/_backend/public/queries/statistics/list_daily_version_bundle_usage.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; fromDate: string; toDate: string }, { date: string; app_id: string; version_name: string; get: bigint | null; install: bigint | null; uninstall: bigint | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listDailyVersionBundleUsage.StandardQuery;
};
export declare namespace listDailyVersionBundleUsage {
  type Params = { appId: string; fromDate: string; toDate: string };
  type Row = { date: string; app_id: string; version_name: string; get: bigint | null; install: bigint | null; uninstall: bigint | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "date"; decode(value: string): string }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "version_name"; decode(value: string): string }, { readonly name: "get"; decode(value: string): bigint }, { readonly name: "install"; decode(value: string): bigint }, { readonly name: "uninstall"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * SELECT task_type::text AS task_type,
 *        target,
 *        second_interval,
 *        minute_interval,
 *        hour_interval,
 *        run_at_hour,
 *        run_on_dow,
 *        run_on_day
 * FROM public.cron_tasks
 * WHERE enabled = true
 *   AND task_type IN ('function_queue', 'queue')
 * ```
 *
 * Postgres reads every row of cron_tasks: no index serves its filter task_type = ANY ('{function_queue,queue}'::cron_task_type[]).
 */
export const listEnabledQueueCronTasks = reylo.definePostgresQuery({
  sql: "SELECT task_type::text AS task_type,\n       target,\n       second_interval,\n       minute_interval,\n       hour_interval,\n       run_at_hour,\n       run_on_dow,\n       run_on_day\nFROM public.cron_tasks\nWHERE enabled = true\n  AND task_type IN ('function_queue', 'queue')\n",
  params: [],
  cardinality: "many",
  readOnly: true,
  text: "SELECT task_type::text AS task_type,\n       target,\n       second_interval,\n       minute_interval,\n       hour_interval,\n       run_at_hour,\n       run_on_dow,\n       run_on_day\nFROM public.cron_tasks\nWHERE enabled = true\n  AND task_type IN ('function_queue', 'queue')",
  order: [],
  marks: [],
  inputs: {},
  columns: [["task_type","text"],["target","text"],["second_interval","int"],["minute_interval","int"],["hour_interval","int"],["run_at_hour","int"],["run_on_dow","int"],["run_on_day","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "task_type": v[0], "target": v[1], "second_interval": v[2], "minute_interval": v[3], "hour_interval": v[4], "run_at_hour": v[5], "run_on_dow": v[6], "run_on_day": v[7] }),
  source: "supabase/functions/_backend/public/queries/queue_health/list_enabled_queue_cron_tasks.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<Record<never, never>, { task_type: string; target: string; second_interval: number | null; minute_interval: number | null; hour_interval: number | null; run_at_hour: number | null; run_on_dow: number | null; run_on_day: number | null }, "many", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": listEnabledQueueCronTasks.StandardQuery;
};
export declare namespace listEnabledQueueCronTasks {
  type Params = Record<never, never>;
  type Row = { task_type: string; target: string; second_interval: number | null; minute_interval: number | null; hour_interval: number | null; run_at_hour: number | null; run_on_dow: number | null; run_on_day: number | null };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "task_type"; decode(value: string): string }, { readonly name: "target"; decode(value: string): string }, { readonly name: "second_interval"; decode(value: string): number }, { readonly name: "minute_interval"; decode(value: string): number }, { readonly name: "hour_interval"; decode(value: string): number }, { readonly name: "run_at_hour"; decode(value: string): number }, { readonly name: "run_on_dow"; decode(value: string): number }, { readonly name: "run_on_day"; decode(value: string): number }] } }
}

/**
 * ```sql
 * SELECT builder_job_id, platform
 * FROM public.build_requests
 * WHERE app_id = :appId
 *   AND owner_org = :ownerOrg
 *   AND status IN ('succeeded', 'released', 'completed')
 *   AND builder_job_id = ANY(:jobIds::text[])
 * ```
 */
export const listFinishedBuildRequestsByJobs = reylo.definePostgresQuery({
  sql: "SELECT builder_job_id, platform\nFROM public.build_requests\nWHERE app_id = :appId\n  AND owner_org = :ownerOrg\n  AND status IN ('succeeded', 'released', 'completed')\n  AND builder_job_id = ANY(:jobIds::text[])\n",
  params: ["appId","ownerOrg","jobIds"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT builder_job_id, platform\nFROM public.build_requests\nWHERE app_id = $1\n  AND owner_org = $2\n  AND status IN ('succeeded', 'released', 'completed')\n  AND builder_job_id = ANY($3::text[])",
  order: ["appId","ownerOrg","jobIds"],
  marks: [[74,76],[95,97],[180,182]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"jobIds":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["builder_job_id","text"],["platform","text"]],
  row: (v) => ({ "builder_job_id": v[0], "platform": v[1] }),
  source: "supabase/functions/_backend/public/queries/builds/list_finished_build_requests_by_jobs.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; ownerOrg: string; jobIds: string[] }, { builder_job_id: string; platform: "ios" | "android" }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listFinishedBuildRequestsByJobs.StandardQuery;
};
export declare namespace listFinishedBuildRequestsByJobs {
  type Params = { appId: string; ownerOrg: string; jobIds: string[] };
  type Row = { builder_job_id: string; platform: "ios" | "android" };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "builder_job_id"; decode(value: string): string }, { readonly name: "platform"; decode(value: string): "ios" | "android" }] } }
}

/**
 * ```sql
 * SELECT id, created_at, updated_at, owner_org::text, app_id, name, kind, status, audience, payload, scheduled_at, queued_at, completed_at, counters
 * FROM public.notification_campaigns
 * WHERE app_id = :appId
 * ORDER BY created_at DESC
 * LIMIT 100
 * ```
 */
export const listNotificationCampaigns = reylo.definePostgresQuery({
  sql: "SELECT id, created_at, updated_at, owner_org::text, app_id, name, kind, status, audience, payload, scheduled_at, queued_at, completed_at, counters\nFROM public.notification_campaigns\nWHERE app_id = :appId\nORDER BY created_at DESC\nLIMIT 100\n",
  params: ["appId"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT id, created_at, updated_at, owner_org::text, app_id, name, kind, status, audience, payload, scheduled_at, queued_at, completed_at, counters\nFROM public.notification_campaigns\nWHERE app_id = $1\nORDER BY created_at DESC\nLIMIT 100",
  order: ["appId"],
  marks: [[197,199]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"],["created_at","timestamptz"],["updated_at","timestamptz"],["owner_org","text"],["app_id","text"],["name","text"],["kind","text"],["status","text"],["audience","json"],["payload","json"],["scheduled_at","timestamptz"],["queued_at","timestamptz"],["completed_at","timestamptz"],["counters","json"]],
  readers: { json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "created_at": v[1], "updated_at": v[2], "owner_org": v[3], "app_id": v[4], "name": v[5], "kind": v[6], "status": v[7], "audience": v[8], "payload": v[9], "scheduled_at": v[10], "queued_at": v[11], "completed_at": v[12], "counters": v[13] }),
  key: ["id"],
  source: "supabase/functions/_backend/public/queries/notifications/list_notification_campaigns.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, { id: string; created_at: string; updated_at: string; owner_org: string; app_id: string; name: string; kind: "alert" | "background" | "badge" | "update_check"; status: "draft" | "scheduled" | "queued" | "sending" | "sent" | "paused" | "failed" | "cancelled"; audience: Json; payload: Json; scheduled_at: string | null; queued_at: string | null; completed_at: string | null; counters: Json }, "many", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": listNotificationCampaigns.StandardQuery;
};
export declare namespace listNotificationCampaigns {
  type Params = { appId: string };
  type Row = { id: string; created_at: string; updated_at: string; owner_org: string; app_id: string; name: string; kind: "alert" | "background" | "badge" | "update_check"; status: "draft" | "scheduled" | "queued" | "sending" | "sent" | "paused" | "failed" | "cancelled"; audience: Json; payload: Json; scheduled_at: string | null; queued_at: string | null; completed_at: string | null; counters: Json };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "kind"; decode(value: string): "alert" | "background" | "badge" | "update_check" }, { readonly name: "status"; decode(value: string): "draft" | "scheduled" | "queued" | "sending" | "sent" | "paused" | "failed" | "cancelled" }, { readonly name: "audience"; decode(value: string): Json }, { readonly name: "payload"; decode(value: string): Json }, { readonly name: "scheduled_at"; decode(value: string): string }, { readonly name: "queued_at"; decode(value: string): string }, { readonly name: "completed_at"; decode(value: string): string }, { readonly name: "counters"; decode(value: string): Json }] } }
}

/**
 * ```sql
 * SELECT id, created_at, updated_at, owner_org::text, app_id, provider, status, config, secret_ref, secret_ciphertext
 * FROM public.notification_provider_configs
 * WHERE app_id = :appId
 * ORDER BY provider ASC
 * ```
 */
export const listNotificationProviderConfigs = reylo.definePostgresQuery({
  sql: "SELECT id, created_at, updated_at, owner_org::text, app_id, provider, status, config, secret_ref, secret_ciphertext\nFROM public.notification_provider_configs\nWHERE app_id = :appId\nORDER BY provider ASC\n",
  params: ["appId"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT id, created_at, updated_at, owner_org::text, app_id, provider, status, config, secret_ref, secret_ciphertext\nFROM public.notification_provider_configs\nWHERE app_id = $1\nORDER BY provider ASC",
  order: ["appId"],
  marks: [[173,175]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"],["created_at","timestamptz"],["updated_at","timestamptz"],["owner_org","text"],["app_id","text"],["provider","text"],["status","text"],["config","json"],["secret_ref","text"],["secret_ciphertext","text"]],
  readers: { json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "created_at": v[1], "updated_at": v[2], "owner_org": v[3], "app_id": v[4], "provider": v[5], "status": v[6], "config": v[7], "secret_ref": v[8], "secret_ciphertext": v[9] }),
  key: ["id"],
  source: "supabase/functions/_backend/public/queries/notifications/list_notification_provider_configs.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, {
  id: string;
  created_at: string;
  updated_at: string;
  owner_org: string;
  app_id: string;
  provider: "fcm" | "apns";
  status: "draft" | "configured" | "disabled" | "error";
  config: Json;
  secret_ref: string | null;
  /** AES-GCM encrypted push credential material for hosted Capgo. Null when using worker env secret_ref (self-host). */
  secret_ciphertext: string | null;
}, "many", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": listNotificationProviderConfigs.StandardQuery;
};
export declare namespace listNotificationProviderConfigs {
  type Params = { appId: string };
  type Row = {
    id: string;
    created_at: string;
    updated_at: string;
    owner_org: string;
    app_id: string;
    provider: "fcm" | "apns";
    status: "draft" | "configured" | "disabled" | "error";
    config: Json;
    secret_ref: string | null;
    /** AES-GCM encrypted push credential material for hosted Capgo. Null when using worker env secret_ref (self-host). */
    secret_ciphertext: string | null;
  };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "provider"; decode(value: string): "fcm" | "apns" }, { readonly name: "status"; decode(value: string): "draft" | "configured" | "disabled" | "error" }, { readonly name: "config"; decode(value: string): Json }, { readonly name: "secret_ref"; decode(value: string): string }, { readonly name: "secret_ciphertext"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id, org_id, name, url, enabled, events, delivery_version, created_at, updated_at, created_by, source, expires_at, mcp_event, mcp_arguments, mcp_verified_at
 * FROM public.webhooks
 * WHERE org_id = :orgId
 * ORDER BY created_at DESC
 * LIMIT :limit OFFSET :offset
 * ```
 */
export const listOrgWebhooksPublic = reylo.definePostgresQuery({
  sql: "SELECT id, org_id, name, url, enabled, events, delivery_version, created_at, updated_at, created_by, source, expires_at, mcp_event, mcp_arguments, mcp_verified_at\nFROM public.webhooks\nWHERE org_id = :orgId\nORDER BY created_at DESC\nLIMIT :limit OFFSET :offset\n",
  params: ["orgId","limit","offset"],
  cardinality: "many",
  text: "SELECT id, org_id, name, url, enabled, events, delivery_version, created_at, updated_at, created_by, source, expires_at, mcp_event, mcp_arguments, mcp_verified_at\nFROM public.webhooks\nWHERE org_id = $1\nORDER BY created_at DESC\nLIMIT $2 OFFSET $3",
  order: ["orgId","limit","offset"],
  marks: [[199,201],[233,235],[243,245]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"limit":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"offset":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","text"],["org_id","text"],["name","text"],["url","text"],["enabled","bool"],["events","text[]"],["delivery_version","text"],["created_at","timestamptz"],["updated_at","timestamptz"],["created_by","text"],["source","text"],["expires_at","timestamptz"],["mcp_event","text"],["mcp_arguments","json"],["mcp_verified_at","timestamptz"]],
  readers: { bool: reylo.readBool, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "org_id": v[1], "name": v[2], "url": v[3], "enabled": v[4], "events": v[5], "delivery_version": v[6], "created_at": v[7], "updated_at": v[8], "created_by": v[9], "source": v[10], "expires_at": v[11], "mcp_event": v[12], "mcp_arguments": v[13], "mcp_verified_at": v[14] }),
  dimensions: reylo.arrayDimensions,
  key: ["id"],
  source: "supabase/functions/_backend/public/queries/webhooks/list_org_webhooks_public.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string; limit: number | bigint | string; offset: number | bigint | string }, {
  id: string;
  org_id: string;
  name: string;
  url: string;
  enabled: boolean;
  events: (string | null)[];
  /** Webhook delivery format version. legacy preserves existing Capgo payloads; standard uses Standard Webhooks payload and headers. */
  delivery_version: string;
  created_at: string;
  updated_at: string;
  created_by: string;
  /** console = dashboard webhooks; mcp = MCP Events subscriptions. */
  source: "console" | "mcp";
  expires_at: string | null;
  mcp_event: string | null;
  mcp_arguments: Json;
  mcp_verified_at: string | null;
}, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listOrgWebhooksPublic.StandardQuery;
};
export declare namespace listOrgWebhooksPublic {
  type Params = { orgId: string; limit: number | bigint | string; offset: number | bigint | string };
  type Row = {
    id: string;
    org_id: string;
    name: string;
    url: string;
    enabled: boolean;
    events: (string | null)[];
    /** Webhook delivery format version. legacy preserves existing Capgo payloads; standard uses Standard Webhooks payload and headers. */
    delivery_version: string;
    created_at: string;
    updated_at: string;
    created_by: string;
    /** console = dashboard webhooks; mcp = MCP Events subscriptions. */
    source: "console" | "mcp";
    expires_at: string | null;
    mcp_event: string | null;
    mcp_arguments: Json;
    mcp_verified_at: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "url"; decode(value: string): string }, { readonly name: "enabled"; decode(value: string): boolean }, { readonly name: "events"; decode(value: string): (string | null)[] }, { readonly name: "delivery_version"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "created_by"; decode(value: string): string }, { readonly name: "source"; decode(value: string): "console" | "mcp" }, { readonly name: "expires_at"; decode(value: string): string }, { readonly name: "mcp_event"; decode(value: string): string }, { readonly name: "mcp_arguments"; decode(value: string): Json }, { readonly name: "mcp_verified_at"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT *
 * FROM public.orgs
 * LIMIT :limit OFFSET :offset
 * ```
 */
export const listOrgsPage = reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.orgs\nLIMIT :limit OFFSET :offset\n",
  params: ["limit","offset"],
  cardinality: "many",
  text: "SELECT *\nFROM public.orgs\nLIMIT $1 OFFSET $2",
  order: ["limit","offset"],
  marks: [[32,34],[42,44]],
  inputs: {"limit":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"offset":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","text"],["created_by","text"],["created_at","timestamptz"],["updated_at","timestamptz"],["logo","text"],["name","text"],["management_email","text"],["customer_id","text"],["stats_updated_at","timestamp"],["last_stats_updated_at","timestamp"],["enforcing_2fa","bool"],["email_preferences","json"],["password_policy_config","json"],["enforce_hashed_api_keys","bool"],["require_apikey_expiration","bool"],["max_apikey_expiration_days","int"],["enforce_encrypted_bundles","bool"],["required_encryption_key","text"],["has_usage_credits","bool"],["website","text"],["stats_refresh_requested_at","timestamp"],["onboarding","json"],["auto_top_up_enabled","bool"],["auto_top_up_threshold","decimal"],["auto_top_up_last_attempt_at","timestamptz"],["support_channel_type","text"],["support_channel_url","text"],["support_channel_set_at","timestamptz"],["auto_top_up_monthly_limit","decimal"],["signup_plugin","text"],["default_channels_enabled","bool"]],
  readers: { bool: reylo.readBool, int: reylo.readNumber, json: reylo.readJson, timestamp: reylo.readTimestamp, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "created_by": v[1], "created_at": v[2], "updated_at": v[3], "logo": v[4], "name": v[5], "management_email": v[6], "customer_id": v[7], "stats_updated_at": v[8], "last_stats_updated_at": v[9], "enforcing_2fa": v[10], "email_preferences": v[11], "password_policy_config": v[12], "enforce_hashed_api_keys": v[13], "require_apikey_expiration": v[14], "max_apikey_expiration_days": v[15], "enforce_encrypted_bundles": v[16], "required_encryption_key": v[17], "has_usage_credits": v[18], "website": v[19], "stats_refresh_requested_at": v[20], "onboarding": v[21], "auto_top_up_enabled": v[22], "auto_top_up_threshold": v[23], "auto_top_up_last_attempt_at": v[24], "support_channel_type": v[25], "support_channel_url": v[26], "support_channel_set_at": v[27], "auto_top_up_monthly_limit": v[28], "signup_plugin": v[29], "default_channels_enabled": v[30] }),
  key: ["id"],
  source: "supabase/functions/_backend/public/queries/organization/list_orgs_page.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ limit: number | bigint | string; offset: number | bigint | string }, {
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
}, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listOrgsPage.StandardQuery;
};
export declare namespace listOrgsPage {
  type Params = { limit: number | bigint | string; offset: number | bigint | string };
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
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "created_by"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "logo"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "management_email"; decode(value: string): string }, { readonly name: "customer_id"; decode(value: string): string }, { readonly name: "stats_updated_at"; decode(value: string): string }, { readonly name: "last_stats_updated_at"; decode(value: string): string }, { readonly name: "enforcing_2fa"; decode(value: string): boolean }, { readonly name: "email_preferences"; decode(value: string): Json }, { readonly name: "password_policy_config"; decode(value: string): Record<string, Json> }, { readonly name: "enforce_hashed_api_keys"; decode(value: string): boolean }, { readonly name: "require_apikey_expiration"; decode(value: string): boolean }, { readonly name: "max_apikey_expiration_days"; decode(value: string): number }, { readonly name: "enforce_encrypted_bundles"; decode(value: string): boolean }, { readonly name: "required_encryption_key"; decode(value: string): string }, { readonly name: "has_usage_credits"; decode(value: string): boolean }, { readonly name: "website"; decode(value: string): string }, { readonly name: "stats_refresh_requested_at"; decode(value: string): string }, { readonly name: "onboarding"; decode(value: string): Json }, { readonly name: "auto_top_up_enabled"; decode(value: string): boolean }, { readonly name: "auto_top_up_threshold"; decode(value: string): string }, { readonly name: "auto_top_up_last_attempt_at"; decode(value: string): string }, { readonly name: "support_channel_type"; decode(value: string): "slack" | "discord" | "teams" }, { readonly name: "support_channel_url"; decode(value: string): string }, { readonly name: "support_channel_set_at"; decode(value: string): string }, { readonly name: "auto_top_up_monthly_limit"; decode(value: string): string }, { readonly name: "signup_plugin"; decode(value: string): string }, { readonly name: "default_channels_enabled"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT queue_name
 * FROM pgmq.list_queues()
 * ORDER BY queue_name
 * ```
 */
export const listPgmqQueues = reylo.definePostgresQuery({
  sql: "SELECT queue_name\nFROM pgmq.list_queues()\nORDER BY queue_name\n",
  params: [],
  cardinality: "many",
  text: "SELECT queue_name\nFROM pgmq.list_queues()\nORDER BY queue_name",
  order: [],
  marks: [],
  inputs: {},
  columns: [["queue_name","text"]],
  row: (v) => ({ "queue_name": v[0] }),
  source: "supabase/functions/_backend/public/queries/queue_health/list_pgmq_queues.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<Record<never, never>, { queue_name: string | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listPgmqQueues.StandardQuery;
};
export declare namespace listPgmqQueues {
  type Params = Record<never, never>;
  type Row = { queue_name: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "queue_name"; decode(value: string): string }] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT apps.app_id, apps.owner_org
 *   FROM public.apps
 *   WHERE apps.app_id = ANY(:appIds::varchar[])
 * ),
 * org_access AS (
 *   SELECT orgs.owner_org, public.request_has_org_read_access(orgs.owner_org) AS org_read
 *   FROM (SELECT DISTINCT input.owner_org FROM input WHERE input.owner_org IS NOT NULL) AS orgs
 * )
 * SELECT
 *   input.app_id,
 *   input.owner_org,
 *   COALESCE(org_access.org_read, false) AS org_read,
 *   CASE WHEN input.owner_org IS NULL THEN false
 *     ELSE public.request_has_app_read_access(input.owner_org, input.app_id)
 *   END AS app_read
 * FROM input
 * LEFT JOIN org_access ON org_access.owner_org = input.owner_org
 * ```
 */
export const listStatsAppsAccess = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT apps.app_id, apps.owner_org\n  FROM public.apps\n  WHERE apps.app_id = ANY(:appIds::varchar[])\n),\norg_access AS (\n  SELECT orgs.owner_org, public.request_has_org_read_access(orgs.owner_org) AS org_read\n  FROM (SELECT DISTINCT input.owner_org FROM input WHERE input.owner_org IS NOT NULL) AS orgs\n)\nSELECT\n  input.app_id,\n  input.owner_org,\n  COALESCE(org_access.org_read, false) AS org_read,\n  CASE WHEN input.owner_org IS NULL THEN false\n    ELSE public.request_has_app_read_access(input.owner_org, input.app_id)\n  END AS app_read\nFROM input\nLEFT JOIN org_access ON org_access.owner_org = input.owner_org\n",
  params: ["appIds"],
  cardinality: "many",
  text: "WITH input AS (\n  SELECT apps.app_id, apps.owner_org\n  FROM public.apps\n  WHERE apps.app_id = ANY($1::varchar[])\n),\norg_access AS (\n  SELECT orgs.owner_org, public.request_has_org_read_access(orgs.owner_org) AS org_read\n  FROM (SELECT DISTINCT input.owner_org FROM input WHERE input.owner_org IS NOT NULL) AS orgs\n)\nSELECT\n  input.app_id,\n  input.owner_org,\n  COALESCE(org_access.org_read, false) AS org_read,\n  CASE WHEN input.owner_org IS NULL THEN false\n    ELSE public.request_has_app_read_access(input.owner_org, input.app_id)\n  END AS app_read\nFROM input\nLEFT JOIN org_access ON org_access.owner_org = input.owner_org",
  order: ["appIds"],
  marks: [[98,100]],
  inputs: {"appIds":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"nullable":true},"label":"_varchar"},"kind":"text[]","nullable":false}},
  columns: [["app_id","text"],["owner_org","text"],["org_read","bool"],["app_read","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "app_id": v[0], "owner_org": v[1], "org_read": v[2], "app_read": v[3] }),
  key: ["app_id"],
  source: "supabase/functions/_backend/public/queries/statistics/list_stats_apps_access.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appIds: string[] }, { app_id: string; owner_org: string; org_read: boolean; app_read: boolean | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listStatsAppsAccess.StandardQuery;
};
export declare namespace listStatsAppsAccess {
  type Params = { appIds: string[] };
  type Row = { app_id: string; owner_org: string; org_read: boolean; app_read: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "org_read"; decode(value: string): boolean }, { readonly name: "app_read"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT *
 * FROM public.webhook_deliveries
 * WHERE webhook_id = :webhookId
 * ORDER BY created_at DESC
 * LIMIT :limit OFFSET :offset
 * ```
 */
export const listWebhookDeliveries = reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.webhook_deliveries\nWHERE webhook_id = :webhookId\nORDER BY created_at DESC\nLIMIT :limit OFFSET :offset\n",
  params: ["webhookId","limit","offset"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT *\nFROM public.webhook_deliveries\nWHERE webhook_id = $1\nORDER BY created_at DESC\nLIMIT $2 OFFSET $3",
  order: ["webhookId","limit","offset"],
  marks: [[59,61],[93,95],[103,105]],
  inputs: {"webhookId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"limit":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"offset":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","text"],["webhook_id","text"],["org_id","text"],["audit_log_id","int8"],["event_type","text"],["status","text"],["request_payload","json"],["response_status","int"],["response_body","text"],["response_headers","json"],["attempt_count","int"],["max_attempts","int"],["next_retry_at","timestamptz"],["created_at","timestamptz"],["completed_at","timestamptz"],["duration_ms","int"],["delivery_version","text"]],
  readers: { int: reylo.readNumber, int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "webhook_id": v[1], "org_id": v[2], "audit_log_id": v[3], "event_type": v[4], "status": v[5], "request_payload": v[6], "response_status": v[7], "response_body": v[8], "response_headers": v[9], "attempt_count": v[10], "max_attempts": v[11], "next_retry_at": v[12], "created_at": v[13], "completed_at": v[14], "duration_ms": v[15], "delivery_version": v[16] }),
  key: ["id"],
  source: "supabase/functions/_backend/public/queries/webhooks/list_webhook_deliveries.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ webhookId: string; limit: number | bigint | string; offset: number | bigint | string }, {
  id: string;
  webhook_id: string;
  org_id: string;
  audit_log_id: bigint | null;
  event_type: string;
  status: string;
  request_payload: Json;
  response_status: number | null;
  response_body: string | null;
  response_headers: Json;
  attempt_count: number;
  max_attempts: number;
  next_retry_at: string | null;
  created_at: string;
  completed_at: string | null;
  duration_ms: number | null;
  /** Delivery format version used for this webhook attempt. */
  delivery_version: string;
}, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listWebhookDeliveries.StandardQuery;
};
export declare namespace listWebhookDeliveries {
  type Params = { webhookId: string; limit: number | bigint | string; offset: number | bigint | string };
  type Row = {
    id: string;
    webhook_id: string;
    org_id: string;
    audit_log_id: bigint | null;
    event_type: string;
    status: string;
    request_payload: Json;
    response_status: number | null;
    response_body: string | null;
    response_headers: Json;
    attempt_count: number;
    max_attempts: number;
    next_retry_at: string | null;
    created_at: string;
    completed_at: string | null;
    duration_ms: number | null;
    /** Delivery format version used for this webhook attempt. */
    delivery_version: string;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "webhook_id"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "audit_log_id"; decode(value: string): bigint }, { readonly name: "event_type"; decode(value: string): string }, { readonly name: "status"; decode(value: string): string }, { readonly name: "request_payload"; decode(value: string): Json }, { readonly name: "response_status"; decode(value: string): number }, { readonly name: "response_body"; decode(value: string): string }, { readonly name: "response_headers"; decode(value: string): Json }, { readonly name: "attempt_count"; decode(value: string): number }, { readonly name: "max_attempts"; decode(value: string): number }, { readonly name: "next_retry_at"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "completed_at"; decode(value: string): string }, { readonly name: "duration_ms"; decode(value: string): number }, { readonly name: "delivery_version"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT *
 * FROM public.webhook_deliveries
 * WHERE webhook_id = :webhookId AND status = :status
 * ORDER BY created_at DESC
 * LIMIT :limit OFFSET :offset
 * ```
 */
export const listWebhookDeliveriesByStatus = reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.webhook_deliveries\nWHERE webhook_id = :webhookId AND status = :status\nORDER BY created_at DESC\nLIMIT :limit OFFSET :offset\n",
  params: ["webhookId","status","limit","offset"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT *\nFROM public.webhook_deliveries\nWHERE webhook_id = $1 AND status = $2\nORDER BY created_at DESC\nLIMIT $3 OFFSET $4",
  order: ["webhookId","status","limit","offset"],
  marks: [[59,61],[75,77],[109,111],[119,121]],
  inputs: {"webhookId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"status":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"limit":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"offset":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","text"],["webhook_id","text"],["org_id","text"],["audit_log_id","int8"],["event_type","text"],["status","text"],["request_payload","json"],["response_status","int"],["response_body","text"],["response_headers","json"],["attempt_count","int"],["max_attempts","int"],["next_retry_at","timestamptz"],["created_at","timestamptz"],["completed_at","timestamptz"],["duration_ms","int"],["delivery_version","text"]],
  readers: { int: reylo.readNumber, int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "webhook_id": v[1], "org_id": v[2], "audit_log_id": v[3], "event_type": v[4], "status": v[5], "request_payload": v[6], "response_status": v[7], "response_body": v[8], "response_headers": v[9], "attempt_count": v[10], "max_attempts": v[11], "next_retry_at": v[12], "created_at": v[13], "completed_at": v[14], "duration_ms": v[15], "delivery_version": v[16] }),
  key: ["id"],
  source: "supabase/functions/_backend/public/queries/webhooks/list_webhook_deliveries_by_status.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ webhookId: string; status: string; limit: number | bigint | string; offset: number | bigint | string }, {
  id: string;
  webhook_id: string;
  org_id: string;
  audit_log_id: bigint | null;
  event_type: string;
  status: string;
  request_payload: Json;
  response_status: number | null;
  response_body: string | null;
  response_headers: Json;
  attempt_count: number;
  max_attempts: number;
  next_retry_at: string | null;
  created_at: string;
  completed_at: string | null;
  duration_ms: number | null;
  /** Delivery format version used for this webhook attempt. */
  delivery_version: string;
}, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listWebhookDeliveriesByStatus.StandardQuery;
};
export declare namespace listWebhookDeliveriesByStatus {
  type Params = { webhookId: string; status: string; limit: number | bigint | string; offset: number | bigint | string };
  type Row = {
    id: string;
    webhook_id: string;
    org_id: string;
    audit_log_id: bigint | null;
    event_type: string;
    status: string;
    request_payload: Json;
    response_status: number | null;
    response_body: string | null;
    response_headers: Json;
    attempt_count: number;
    max_attempts: number;
    next_retry_at: string | null;
    created_at: string;
    completed_at: string | null;
    duration_ms: number | null;
    /** Delivery format version used for this webhook attempt. */
    delivery_version: string;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "webhook_id"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "audit_log_id"; decode(value: string): bigint }, { readonly name: "event_type"; decode(value: string): string }, { readonly name: "status"; decode(value: string): string }, { readonly name: "request_payload"; decode(value: string): Json }, { readonly name: "response_status"; decode(value: string): number }, { readonly name: "response_body"; decode(value: string): string }, { readonly name: "response_headers"; decode(value: string): Json }, { readonly name: "attempt_count"; decode(value: string): number }, { readonly name: "max_attempts"; decode(value: string): number }, { readonly name: "next_retry_at"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "completed_at"; decode(value: string): string }, { readonly name: "duration_ms"; decode(value: string): number }, { readonly name: "delivery_version"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT owner_org
 * FROM public.apps
 * WHERE app_id = :appId
 * FOR SHARE
 * ```
 */
export const lockAppOwnerForShare = reylo.definePostgresQuery({
  sql: "SELECT owner_org\nFROM public.apps\nWHERE app_id = :appId\nFOR SHARE\n",
  params: ["appId"],
  cardinality: "maybeOne",
  text: "SELECT owner_org\nFROM public.apps\nWHERE app_id = $1\nFOR SHARE",
  order: ["appId"],
  marks: [[49,51]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["owner_org","text"]],
  row: (v) => ({ "owner_org": v[0] }),
  source: "supabase/functions/_backend/public/queries/builds/lock_app_owner_for_share.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, { owner_org: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": lockAppOwnerForShare.StandardQuery;
};
export declare namespace lockAppOwnerForShare {
  type Params = { appId: string };
  type Row = { owner_org: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "owner_org"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT owner_org
 * FROM public.apps
 * WHERE app_id = :appId
 * FOR UPDATE
 * ```
 */
export const lockAppOwnerForUpdate = reylo.definePostgresQuery({
  sql: "SELECT owner_org\nFROM public.apps\nWHERE app_id = :appId\nFOR UPDATE\n",
  params: ["appId"],
  cardinality: "maybeOne",
  text: "SELECT owner_org\nFROM public.apps\nWHERE app_id = $1\nFOR UPDATE",
  order: ["appId"],
  marks: [[49,51]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["owner_org","text"]],
  row: (v) => ({ "owner_org": v[0] }),
  source: "supabase/functions/_backend/public/queries/builds/lock_app_owner_for_update.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, { owner_org: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": lockAppOwnerForUpdate.StandardQuery;
};
export declare namespace lockAppOwnerForUpdate {
  type Params = { appId: string };
  type Row = { owner_org: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "owner_org"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id
 * FROM public.orgs
 * WHERE id = :orgId
 * FOR UPDATE
 * ```
 */
export const lockOrgForUpdate = reylo.definePostgresQuery({
  sql: "SELECT id\nFROM public.orgs\nWHERE id = :orgId\nFOR UPDATE\n",
  params: ["orgId"],
  cardinality: "maybeOne",
  text: "SELECT id\nFROM public.orgs\nWHERE id = $1\nFOR UPDATE",
  order: ["orgId"],
  marks: [[38,40]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  source: "supabase/functions/_backend/public/queries/builds/lock_org_for_update.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string }, { id: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": lockOrgForUpdate.StandardQuery;
};
export declare namespace lockOrgForUpdate {
  type Params = { orgId: string };
  type Row = { id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * UPDATE public.build_ios_devices
 * SET status = 'failed', last_error = :lastError, updated_at = now()
 * WHERE id = :id
 * ```
 */
export const markBuildIosDeviceFailedById = reylo.definePostgresQuery({
  sql: "UPDATE public.build_ios_devices\nSET status = 'failed', last_error = :lastError, updated_at = now()\nWHERE id = :id\n",
  params: ["lastError","id"],
  cardinality: "none",
  text: "UPDATE public.build_ios_devices\nSET status = 'failed', last_error = $1, updated_at = now()\nWHERE id = $2",
  order: ["lastError","id"],
  marks: [[68,70],[102,104]],
  inputs: {"lastError":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"id":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/public/queries/builds/mark_build_ios_device_failed_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ lastError?: string | null; id: string }, never, "none", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "app_id" | "created_at" | "id" | "name" | "os_version" | "owner_org" | "product" | "status" | "udid" | "updated_at"; table: "build_ios_devices" };
  "23503": { constraint: "build_ios_devices_app_id_fkey"; table: "apps" | "build_ios_devices" };
  "23505": { constraint: "build_ios_devices_app_udid_key" | "build_ios_devices_pkey"; table: "build_ios_devices" };
  "23514": { constraint: "build_ios_devices_status_check" | "build_ios_devices_udid_check"; table: "build_ios_devices" };
}>> & {
  readonly source: string;
  readonly "~standard": markBuildIosDeviceFailedById.StandardQuery;
};
export declare namespace markBuildIosDeviceFailedById {
  type Params = { lastError?: string | null; id: string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "app_id" | "created_at" | "id" | "name" | "os_version" | "owner_org" | "product" | "status" | "udid" | "updated_at"; table: "build_ios_devices" };
    "23503": { constraint: "build_ios_devices_app_id_fkey"; table: "apps" | "build_ios_devices" };
    "23505": { constraint: "build_ios_devices_app_udid_key" | "build_ios_devices_pkey"; table: "build_ios_devices" };
    "23514": { constraint: "build_ios_devices_status_check" | "build_ios_devices_udid_check"; table: "build_ios_devices" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * UPDATE public.build_ios_devices
 * SET status = 'failed', last_error = :lastError, updated_at = now()
 * WHERE app_id = :appId AND udid = :udid AND status <> 'registered'
 * ```
 */
export const markBuildIosDeviceFailedByUdid = reylo.definePostgresQuery({
  sql: "UPDATE public.build_ios_devices\nSET status = 'failed', last_error = :lastError, updated_at = now()\nWHERE app_id = :appId AND udid = :udid AND status <> 'registered'\n",
  params: ["lastError","appId","udid"],
  cardinality: "none",
  text: "UPDATE public.build_ios_devices\nSET status = 'failed', last_error = $1, updated_at = now()\nWHERE app_id = $2 AND udid = $3 AND status <> 'registered'",
  order: ["lastError","appId","udid"],
  marks: [[68,70],[106,108],[120,122]],
  inputs: {"lastError":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"udid":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/public/queries/builds/mark_build_ios_device_failed_by_udid.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ lastError?: string | null; appId: string; udid: string }, never, "none", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "app_id" | "created_at" | "id" | "name" | "os_version" | "owner_org" | "product" | "status" | "udid" | "updated_at"; table: "build_ios_devices" };
  "23503": { constraint: "build_ios_devices_app_id_fkey"; table: "apps" | "build_ios_devices" };
  "23505": { constraint: "build_ios_devices_app_udid_key" | "build_ios_devices_pkey"; table: "build_ios_devices" };
  "23514": { constraint: "build_ios_devices_status_check" | "build_ios_devices_udid_check"; table: "build_ios_devices" };
}>> & {
  readonly source: string;
  readonly "~standard": markBuildIosDeviceFailedByUdid.StandardQuery;
};
export declare namespace markBuildIosDeviceFailedByUdid {
  type Params = { lastError?: string | null; appId: string; udid: string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "app_id" | "created_at" | "id" | "name" | "os_version" | "owner_org" | "product" | "status" | "udid" | "updated_at"; table: "build_ios_devices" };
    "23503": { constraint: "build_ios_devices_app_id_fkey"; table: "apps" | "build_ios_devices" };
    "23505": { constraint: "build_ios_devices_app_udid_key" | "build_ios_devices_pkey"; table: "build_ios_devices" };
    "23514": { constraint: "build_ios_devices_status_check" | "build_ios_devices_udid_check"; table: "build_ios_devices" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * UPDATE public.build_ios_devices
 * SET status = 'registered', apple_device_id = :appleDeviceId, last_error = NULL, updated_at = now()
 * WHERE id = :id
 * ```
 */
export const markBuildIosDeviceRegisteredById = reylo.definePostgresQuery({
  sql: "UPDATE public.build_ios_devices\nSET status = 'registered', apple_device_id = :appleDeviceId, last_error = NULL, updated_at = now()\nWHERE id = :id\n",
  params: ["appleDeviceId","id"],
  cardinality: "none",
  text: "UPDATE public.build_ios_devices\nSET status = 'registered', apple_device_id = $1, last_error = NULL, updated_at = now()\nWHERE id = $2",
  order: ["appleDeviceId","id"],
  marks: [[77,79],[130,132]],
  inputs: {"appleDeviceId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"id":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/public/queries/builds/mark_build_ios_device_registered_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{
  /** App Store Connect device resource id once registered with Apple. */
  appleDeviceId?: string | null;
  id: string;
}, never, "none", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "app_id" | "created_at" | "id" | "name" | "os_version" | "owner_org" | "product" | "status" | "udid" | "updated_at"; table: "build_ios_devices" };
  "23503": { constraint: "build_ios_devices_app_id_fkey"; table: "apps" | "build_ios_devices" };
  "23505": { constraint: "build_ios_devices_app_udid_key" | "build_ios_devices_pkey"; table: "build_ios_devices" };
  "23514": { constraint: "build_ios_devices_status_check" | "build_ios_devices_udid_check"; table: "build_ios_devices" };
}>> & {
  readonly source: string;
  readonly "~standard": markBuildIosDeviceRegisteredById.StandardQuery;
};
export declare namespace markBuildIosDeviceRegisteredById {
  type Params = {
    /** App Store Connect device resource id once registered with Apple. */
    appleDeviceId?: string | null;
    id: string;
  };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "app_id" | "created_at" | "id" | "name" | "os_version" | "owner_org" | "product" | "status" | "udid" | "updated_at"; table: "build_ios_devices" };
    "23503": { constraint: "build_ios_devices_app_id_fkey"; table: "apps" | "build_ios_devices" };
    "23505": { constraint: "build_ios_devices_app_udid_key" | "build_ios_devices_pkey"; table: "build_ios_devices" };
    "23514": { constraint: "build_ios_devices_status_check" | "build_ios_devices_udid_check"; table: "build_ios_devices" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * UPDATE public.build_ios_devices
 * SET status = 'registered', apple_device_id = :appleDeviceId, last_error = NULL, updated_at = now()
 * WHERE app_id = :appId AND udid = :udid
 * ```
 */
export const markBuildIosDeviceRegisteredByUdid = reylo.definePostgresQuery({
  sql: "UPDATE public.build_ios_devices\nSET status = 'registered', apple_device_id = :appleDeviceId, last_error = NULL, updated_at = now()\nWHERE app_id = :appId AND udid = :udid\n",
  params: ["appleDeviceId","appId","udid"],
  cardinality: "none",
  text: "UPDATE public.build_ios_devices\nSET status = 'registered', apple_device_id = $1, last_error = NULL, updated_at = now()\nWHERE app_id = $2 AND udid = $3",
  order: ["appleDeviceId","appId","udid"],
  marks: [[77,79],[134,136],[148,150]],
  inputs: {"appleDeviceId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"udid":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/public/queries/builds/mark_build_ios_device_registered_by_udid.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{
  /** App Store Connect device resource id once registered with Apple. */
  appleDeviceId?: string | null;
  appId: string;
  udid: string;
}, never, "none", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "app_id" | "created_at" | "id" | "name" | "os_version" | "owner_org" | "product" | "status" | "udid" | "updated_at"; table: "build_ios_devices" };
  "23503": { constraint: "build_ios_devices_app_id_fkey"; table: "apps" | "build_ios_devices" };
  "23505": { constraint: "build_ios_devices_app_udid_key" | "build_ios_devices_pkey"; table: "build_ios_devices" };
  "23514": { constraint: "build_ios_devices_status_check" | "build_ios_devices_udid_check"; table: "build_ios_devices" };
}>> & {
  readonly source: string;
  readonly "~standard": markBuildIosDeviceRegisteredByUdid.StandardQuery;
};
export declare namespace markBuildIosDeviceRegisteredByUdid {
  type Params = {
    /** App Store Connect device resource id once registered with Apple. */
    appleDeviceId?: string | null;
    appId: string;
    udid: string;
  };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "app_id" | "created_at" | "id" | "name" | "os_version" | "owner_org" | "product" | "status" | "udid" | "updated_at"; table: "build_ios_devices" };
    "23503": { constraint: "build_ios_devices_app_id_fkey"; table: "apps" | "build_ios_devices" };
    "23505": { constraint: "build_ios_devices_app_udid_key" | "build_ios_devices_pkey"; table: "build_ios_devices" };
    "23514": { constraint: "build_ios_devices_status_check" | "build_ios_devices_udid_check"; table: "build_ios_devices" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * UPDATE public.build_requests
 * SET status = 'cancelled', updated_at = :updatedAt::timestamptz
 * WHERE builder_job_id = :jobId AND app_id = :appId AND NOT (status = ANY(:terminalStatuses::text[]))
 * ```
 */
export const markBuildRequestCancelled = reylo.definePostgresQuery({
  sql: "UPDATE public.build_requests\nSET status = 'cancelled', updated_at = :updatedAt::timestamptz\nWHERE builder_job_id = :jobId AND app_id = :appId AND NOT (status = ANY(:terminalStatuses::text[]))\n",
  params: ["updatedAt","jobId","appId","terminalStatuses"],
  cardinality: "none",
  text: "UPDATE public.build_requests\nSET status = 'cancelled', updated_at = $1::timestamptz\nWHERE builder_job_id = $2 AND app_id = $3 AND NOT (status = ANY($4::text[]))",
  order: ["updatedAt","jobId","appId","terminalStatuses"],
  marks: [[68,70],[107,109],[123,125],[148,150]],
  inputs: {"updatedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"jobId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"terminalStatuses":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [],
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/public/queries/builds/mark_build_request_cancelled.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ updatedAt: string; jobId: string; appId: string; terminalStatuses: string[] }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": markBuildRequestCancelled.StandardQuery;
};
export declare namespace markBuildRequestCancelled {
  type Params = { updatedAt: string; jobId: string; appId: string; terminalStatuses: string[] };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * UPDATE public.build_requests
 * SET status = 'failed', last_error = :errorMessage, updated_at = :updatedAt::timestamptz
 * WHERE builder_job_id = :jobId AND app_id = :appId AND status = :previousStatus
 * RETURNING id
 * ```
 */
export const markBuildRequestFailedCas = reylo.definePostgresQuery({
  sql: "UPDATE public.build_requests\nSET status = 'failed', last_error = :errorMessage, updated_at = :updatedAt::timestamptz\nWHERE builder_job_id = :jobId AND app_id = :appId AND status = :previousStatus\nRETURNING id\n",
  params: ["errorMessage","updatedAt","jobId","appId","previousStatus"],
  cardinality: "many",
  text: "UPDATE public.build_requests\nSET status = 'failed', last_error = $1, updated_at = $2::timestamptz\nWHERE builder_job_id = $3 AND app_id = $4 AND status = $5\nRETURNING id",
  order: ["errorMessage","updatedAt","jobId","appId","previousStatus"],
  marks: [[65,67],[82,84],[121,123],[137,139],[153,155]],
  inputs: {"errorMessage":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"updatedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"jobId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"previousStatus":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/public/queries/builds/mark_build_request_failed_cas.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ errorMessage?: string | null; updatedAt: string; jobId: string; appId: string; previousStatus: string }, { id: string }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": markBuildRequestFailedCas.StandardQuery;
};
export declare namespace markBuildRequestFailedCas {
  type Params = { errorMessage?: string | null; updatedAt: string; jobId: string; appId: string; previousStatus: string };
  type Row = { id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * UPDATE public.build_requests
 * SET status = 'failed', last_error = :errorMessage, updated_at = :updatedAt::timestamptz
 * WHERE builder_job_id = :jobId AND app_id = :appId AND NOT (status = ANY(:terminalStatuses::text[]))
 * RETURNING platform
 * ```
 */
export const markBuildRequestFailedUnguarded = reylo.definePostgresQuery({
  sql: "UPDATE public.build_requests\nSET status = 'failed', last_error = :errorMessage, updated_at = :updatedAt::timestamptz\nWHERE builder_job_id = :jobId AND app_id = :appId AND NOT (status = ANY(:terminalStatuses::text[]))\nRETURNING platform\n",
  params: ["errorMessage","updatedAt","jobId","appId","terminalStatuses"],
  cardinality: "many",
  text: "UPDATE public.build_requests\nSET status = 'failed', last_error = $1, updated_at = $2::timestamptz\nWHERE builder_job_id = $3 AND app_id = $4 AND NOT (status = ANY($5::text[]))\nRETURNING platform",
  order: ["errorMessage","updatedAt","jobId","appId","terminalStatuses"],
  marks: [[65,67],[82,84],[121,123],[137,139],[162,164]],
  inputs: {"errorMessage":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"updatedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"jobId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"terminalStatuses":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["platform","text"]],
  row: (v) => ({ "platform": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/public/queries/builds/mark_build_request_failed_unguarded.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ errorMessage?: string | null; updatedAt: string; jobId: string; appId: string; terminalStatuses: string[] }, { platform: "ios" | "android" }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": markBuildRequestFailedUnguarded.StandardQuery;
};
export declare namespace markBuildRequestFailedUnguarded {
  type Params = { errorMessage?: string | null; updatedAt: string; jobId: string; appId: string; terminalStatuses: string[] };
  type Row = { platform: "ios" | "android" };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "platform"; decode(value: string): "ios" | "android" }] } }
}

/**
 * ```sql
 * UPDATE public.build_requests
 * SET status = :startedStatus, updated_at = :updatedAt::timestamptz
 * WHERE builder_job_id = :jobId AND app_id = :appId AND status = :previousStatus
 * RETURNING id
 * ```
 */
export const markBuildRequestStartedCas = reylo.definePostgresQuery({
  sql: "UPDATE public.build_requests\nSET status = :startedStatus, updated_at = :updatedAt::timestamptz\nWHERE builder_job_id = :jobId AND app_id = :appId AND status = :previousStatus\nRETURNING id\n",
  params: ["startedStatus","updatedAt","jobId","appId","previousStatus"],
  cardinality: "many",
  text: "UPDATE public.build_requests\nSET status = $1, updated_at = $2::timestamptz\nWHERE builder_job_id = $3 AND app_id = $4 AND status = $5\nRETURNING id",
  order: ["startedStatus","updatedAt","jobId","appId","previousStatus"],
  marks: [[42,44],[59,61],[98,100],[114,116],[130,132]],
  inputs: {"startedStatus":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"updatedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"jobId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"previousStatus":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/public/queries/builds/mark_build_request_started_cas.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ startedStatus: string; updatedAt: string; jobId: string; appId: string; previousStatus: string }, { id: string }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": markBuildRequestStartedCas.StandardQuery;
};
export declare namespace markBuildRequestStartedCas {
  type Params = { startedStatus: string; updatedAt: string; jobId: string; appId: string; previousStatus: string };
  type Row = { id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * UPDATE public.simulator_sessions
 * SET device_stopped_at = COALESCE(device_stopped_at, :stoppedAt::timestamptz),
 *     updated_at = now()
 * WHERE id = :id::uuid
 * RETURNING device_stopped_at
 * ```
 */
export const recordSimulatorDeviceStop = reylo.definePostgresQuery({
  sql: "UPDATE public.simulator_sessions\nSET device_stopped_at = COALESCE(device_stopped_at, :stoppedAt::timestamptz),\n    updated_at = now()\nWHERE id = :id::uuid\nRETURNING device_stopped_at\n",
  params: ["stoppedAt","id"],
  cardinality: "maybeOne",
  text: "UPDATE public.simulator_sessions\nSET device_stopped_at = COALESCE(device_stopped_at, $1::timestamptz),\n    updated_at = now()\nWHERE id = $2::uuid\nRETURNING device_stopped_at",
  order: ["stoppedAt","id"],
  marks: [[85,87],[137,139]],
  inputs: {"stoppedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"id":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["device_stopped_at","timestamptz"]],
  readers: { timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "device_stopped_at": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/public/queries/builds/record_simulator_device_stop.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ stoppedAt: string; id: string }, { device_stopped_at: string }, "maybeOne", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "app_id" | "created_at" | "id" | "max_duration_minutes" | "owner_org" | "platform" | "status" | "updated_at"; table: "simulator_sessions" };
  "23503": { constraint: "simulator_sessions_app_id_fkey" | "simulator_sessions_owner_org_fkey" | "simulator_sessions_requested_by_fkey"; table: "apps" | "orgs" | "simulator_sessions" | "users" };
  "23505": { constraint: "simulator_sessions_pkey"; table: "simulator_sessions" };
  "23514": { constraint: "simulator_sessions_max_duration_minutes_check" | "simulator_sessions_platform_check" | "simulator_sessions_status_check"; table: "simulator_sessions" };
}>> & {
  readonly source: string;
  readonly "~standard": recordSimulatorDeviceStop.StandardQuery;
};
export declare namespace recordSimulatorDeviceStop {
  type Params = { stoppedAt: string; id: string };
  type Row = { device_stopped_at: string };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "app_id" | "created_at" | "id" | "max_duration_minutes" | "owner_org" | "platform" | "status" | "updated_at"; table: "simulator_sessions" };
    "23503": { constraint: "simulator_sessions_app_id_fkey" | "simulator_sessions_owner_org_fkey" | "simulator_sessions_requested_by_fkey"; table: "apps" | "orgs" | "simulator_sessions" | "users" };
    "23505": { constraint: "simulator_sessions_pkey"; table: "simulator_sessions" };
    "23514": { constraint: "simulator_sessions_max_duration_minutes_check" | "simulator_sessions_platform_check" | "simulator_sessions_status_check"; table: "simulator_sessions" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "device_stopped_at"; decode(value: string): string }] } }
}

/**
 * ```sql
 * UPDATE public.build_requests
 * SET ai_analyzed = false
 * WHERE builder_job_id = :jobId AND app_id = :appId
 * RETURNING builder_job_id
 * ```
 */
export const refundBuildAiAnalyzed = reylo.definePostgresQuery({
  sql: "UPDATE public.build_requests\nSET ai_analyzed = false\nWHERE builder_job_id = :jobId AND app_id = :appId\nRETURNING builder_job_id\n",
  params: ["jobId","appId"],
  cardinality: "many",
  text: "UPDATE public.build_requests\nSET ai_analyzed = false\nWHERE builder_job_id = $1 AND app_id = $2\nRETURNING builder_job_id",
  order: ["jobId","appId"],
  marks: [[76,78],[92,94]],
  inputs: {"jobId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["builder_job_id","text"]],
  row: (v) => ({ "builder_job_id": v[0] }),
  source: "supabase/functions/_backend/public/queries/builds/refund_build_ai_analyzed.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ jobId: string; appId: string }, { builder_job_id: string | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": refundBuildAiAnalyzed.StandardQuery;
};
export declare namespace refundBuildAiAnalyzed {
  type Params = { jobId: string; appId: string };
  type Row = { builder_job_id: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "builder_job_id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * UPDATE public.app_build_credentials
 * SET ciphertext = :ciphertext, key_version = :keyVersion
 * WHERE id = :id AND key_version = :expectedKeyVersion AND ciphertext = :expectedCiphertext
 * RETURNING ciphertext
 * ```
 */
export const resealAppBuildCredentials = reylo.definePostgresQuery({
  sql: "UPDATE public.app_build_credentials\nSET ciphertext = :ciphertext, key_version = :keyVersion\nWHERE id = :id AND key_version = :expectedKeyVersion AND ciphertext = :expectedCiphertext\nRETURNING ciphertext\n",
  params: ["ciphertext","keyVersion","id","expectedKeyVersion","expectedCiphertext"],
  cardinality: "maybeOne",
  text: "UPDATE public.app_build_credentials\nSET ciphertext = $1, key_version = $2\nWHERE id = $3 AND key_version = $4 AND ciphertext = $5\nRETURNING ciphertext",
  order: ["ciphertext","keyVersion","id","expectedKeyVersion","expectedCiphertext"],
  marks: [[53,55],[71,73],[85,87],[106,108],[126,128]],
  inputs: {"ciphertext":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"keyVersion":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"id":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"expectedKeyVersion":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"expectedCiphertext":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["ciphertext","text"]],
  row: (v) => ({ "ciphertext": v[0] }),
  source: "supabase/functions/_backend/public/queries/builds/reseal_app_build_credentials.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{
  /** AES-256-GCM envelope (v1:<iv>:<ciphertext>) of the credentials JSON, AAD bound to app_id and platform. Never decrypted in SQL. */
  ciphertext: string;
  /** Fingerprint of the BUILD_CREDENTIALS_ENCRYPTION_KEY that sealed ciphertext, used for key rotation. */
  keyVersion: string;
  id: string;
  expectedKeyVersion: string;
  expectedCiphertext: string;
}, {
  /** AES-256-GCM envelope (v1:<iv>:<ciphertext>) of the credentials JSON, AAD bound to app_id and platform. Never decrypted in SQL. */
  ciphertext: string;
}, "maybeOne", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "app_id" | "ciphertext" | "created_at" | "id" | "key_version" | "owner_org" | "platform" | "summary" | "updated_at"; table: "app_build_credentials" };
  "23503": { constraint: "app_build_credentials_app_id_fkey" | "app_build_credentials_created_by_fkey" | "app_build_credentials_updated_by_fkey"; table: "app_build_credentials" | "apps" | "users" };
  "23505": { constraint: "app_build_credentials_app_platform_key" | "app_build_credentials_pkey"; table: "app_build_credentials" };
  "23514": { constraint: "app_build_credentials_platform_check"; table: "app_build_credentials" };
}>> & {
  readonly source: string;
  readonly "~standard": resealAppBuildCredentials.StandardQuery;
};
export declare namespace resealAppBuildCredentials {
  type Params = {
    /** AES-256-GCM envelope (v1:<iv>:<ciphertext>) of the credentials JSON, AAD bound to app_id and platform. Never decrypted in SQL. */
    ciphertext: string;
    /** Fingerprint of the BUILD_CREDENTIALS_ENCRYPTION_KEY that sealed ciphertext, used for key rotation. */
    keyVersion: string;
    id: string;
    expectedKeyVersion: string;
    expectedCiphertext: string;
  };
  type Row = {
    /** AES-256-GCM envelope (v1:<iv>:<ciphertext>) of the credentials JSON, AAD bound to app_id and platform. Never decrypted in SQL. */
    ciphertext: string;
  };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "app_id" | "ciphertext" | "created_at" | "id" | "key_version" | "owner_org" | "platform" | "summary" | "updated_at"; table: "app_build_credentials" };
    "23503": { constraint: "app_build_credentials_app_id_fkey" | "app_build_credentials_created_by_fkey" | "app_build_credentials_updated_by_fkey"; table: "app_build_credentials" | "apps" | "users" };
    "23505": { constraint: "app_build_credentials_app_platform_key" | "app_build_credentials_pkey"; table: "app_build_credentials" };
    "23514": { constraint: "app_build_credentials_platform_check"; table: "app_build_credentials" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "ciphertext"; decode(value: string): string }] } }
}

/**
 * ```sql
 * UPDATE public.app_code_sync
 * SET ciphertext = :ciphertext, key_version = :keyVersion
 * WHERE app_id = :appId AND key_version = :expectedKeyVersion
 * ```
 */
export const resealAppCodeSync = reylo.definePostgresQuery({
  sql: "UPDATE public.app_code_sync\nSET ciphertext = :ciphertext, key_version = :keyVersion\nWHERE app_id = :appId AND key_version = :expectedKeyVersion\n",
  params: ["ciphertext","keyVersion","appId","expectedKeyVersion"],
  cardinality: "none",
  text: "UPDATE public.app_code_sync\nSET ciphertext = $1, key_version = $2\nWHERE app_id = $3 AND key_version = $4",
  order: ["ciphertext","keyVersion","appId","expectedKeyVersion"],
  marks: [[45,47],[63,65],[81,83],[102,104]],
  inputs: {"ciphertext":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"keyVersion":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"expectedKeyVersion":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/public/queries/builds/reseal_app_code_sync.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{
  /** AES-256-GCM envelope of the repository access token, AAD bound to app_id. Never decrypted in SQL. */
  ciphertext: string;
  keyVersion: string;
  appId: string;
  expectedKeyVersion: string;
}, never, "none", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "app_id" | "branch" | "ciphertext" | "created_at" | "key_version" | "owner_org" | "provider" | "repository" | "updated_at"; table: "app_code_sync" };
  "23503": { constraint: "app_code_sync_app_id_fkey" | "app_code_sync_created_by_fkey" | "app_code_sync_updated_by_fkey"; table: "app_code_sync" | "apps" | "users" };
  "23505": { constraint: "app_code_sync_pkey"; table: "app_code_sync" };
  "23514": { constraint: "app_code_sync_provider_check" | "app_code_sync_repository_check"; table: "app_code_sync" };
}>> & {
  readonly source: string;
  readonly "~standard": resealAppCodeSync.StandardQuery;
};
export declare namespace resealAppCodeSync {
  type Params = {
    /** AES-256-GCM envelope of the repository access token, AAD bound to app_id. Never decrypted in SQL. */
    ciphertext: string;
    keyVersion: string;
    appId: string;
    expectedKeyVersion: string;
  };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "app_id" | "branch" | "ciphertext" | "created_at" | "key_version" | "owner_org" | "provider" | "repository" | "updated_at"; table: "app_code_sync" };
    "23503": { constraint: "app_code_sync_app_id_fkey" | "app_code_sync_created_by_fkey" | "app_code_sync_updated_by_fkey"; table: "app_code_sync" | "apps" | "users" };
    "23505": { constraint: "app_code_sync_pkey"; table: "app_code_sync" };
    "23514": { constraint: "app_code_sync_provider_check" | "app_code_sync_repository_check"; table: "app_code_sync" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * UPDATE public.build_requests
 * SET
 *   status = CASE
 *     WHEN status = 'pending' THEN 'starting'
 *     ELSE status
 *   END,
 *   updated_at = now()
 * WHERE id = :buildRequestId::uuid
 *   AND owner_org = :orgId
 *   AND app_id = :appId
 *   AND builder_job_id = :jobId
 *   AND NOT (status = ANY(:terminalStatuses::varchar[]))
 * RETURNING status
 * ```
 */
export const reserveNativeBuildSlot = reylo.definePostgresQuery({
  sql: "UPDATE public.build_requests\nSET\n  status = CASE\n    WHEN status = 'pending' THEN 'starting'\n    ELSE status\n  END,\n  updated_at = now()\nWHERE id = :buildRequestId::uuid\n  AND owner_org = :orgId\n  AND app_id = :appId\n  AND builder_job_id = :jobId\n  AND NOT (status = ANY(:terminalStatuses::varchar[]))\nRETURNING status\n",
  params: ["buildRequestId","orgId","appId","jobId","terminalStatuses"],
  cardinality: "maybeOne",
  text: "UPDATE public.build_requests\nSET\n  status = CASE\n    WHEN status = 'pending' THEN 'starting'\n    ELSE status\n  END,\n  updated_at = now()\nWHERE id = $1::uuid\n  AND owner_org = $2\n  AND app_id = $3\n  AND builder_job_id = $4\n  AND NOT (status = ANY($5::varchar[]))\nRETURNING status",
  order: ["buildRequestId","orgId","appId","jobId","terminalStatuses"],
  marks: [[148,150],[175,177],[193,195],[219,221],[246,248]],
  inputs: {"buildRequestId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"jobId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"terminalStatuses":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"nullable":true},"label":"_varchar"},"kind":"text[]","nullable":false}},
  columns: [["status","text"]],
  row: (v) => ({ "status": v[0] }),
  source: "supabase/functions/_backend/public/queries/builds/reserve_native_build_slot.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ buildRequestId: string; orgId: string; appId: string; jobId: string; terminalStatuses: string[] }, { status: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": reserveNativeBuildSlot.StandardQuery;
};
export declare namespace reserveNativeBuildSlot {
  type Params = { buildRequestId: string; orgId: string; appId: string; jobId: string; terminalStatuses: string[] };
  type Row = { status: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "status"; decode(value: string): string }] } }
}

/**
 * ```sql
 * UPDATE public.webhook_deliveries
 * SET status = 'pending',
 *     attempt_count = 0,
 *     response_status = NULL,
 *     response_body = NULL,
 *     completed_at = NULL,
 *     duration_ms = NULL,
 *     next_retry_at = NULL
 * WHERE id = :deliveryId AND org_id = :orgId AND status = 'failed'
 * RETURNING id
 * ```
 */
export const resetFailedWebhookDelivery = reylo.definePostgresQuery({
  sql: "UPDATE public.webhook_deliveries\nSET status = 'pending',\n    attempt_count = 0,\n    response_status = NULL,\n    response_body = NULL,\n    completed_at = NULL,\n    duration_ms = NULL,\n    next_retry_at = NULL\nWHERE id = :deliveryId AND org_id = :orgId AND status = 'failed'\nRETURNING id\n",
  params: ["deliveryId","orgId"],
  cardinality: "maybeOne",
  text: "UPDATE public.webhook_deliveries\nSET status = 'pending',\n    attempt_count = 0,\n    response_status = NULL,\n    response_body = NULL,\n    completed_at = NULL,\n    duration_ms = NULL,\n    next_retry_at = NULL\nWHERE id = $1 AND org_id = $2 AND status = 'failed'\nRETURNING id",
  order: ["deliveryId","orgId"],
  marks: [[219,221],[235,237]],
  inputs: {"deliveryId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  source: "supabase/functions/_backend/public/queries/webhooks/reset_failed_webhook_delivery.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ deliveryId: string; orgId: string }, { id: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": resetFailedWebhookDelivery.StandardQuery;
};
export declare namespace resetFailedWebhookDelivery {
  type Params = { deliveryId: string; orgId: string };
  type Row = { id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * UPDATE public.webhook_deliveries
 * SET status = 'failed',
 *     attempt_count = :attemptCount,
 *     response_status = :responseStatus::nullable(int4),
 *     response_body = :responseBody::nullable(text),
 *     completed_at = :completedAt::nullable(timestamptz),
 *     duration_ms = :durationMs::nullable(int4),
 *     next_retry_at = :nextRetryAt::nullable(timestamptz)
 * WHERE id = :deliveryId AND org_id = :orgId AND status = 'pending'
 * ```
 */
export const rollbackWebhookDeliveryToFailed = reylo.definePostgresQuery({
  sql: "UPDATE public.webhook_deliveries\nSET status = 'failed',\n    attempt_count = :attemptCount,\n    response_status = :responseStatus::nullable(int4),\n    response_body = :responseBody::nullable(text),\n    completed_at = :completedAt::nullable(timestamptz),\n    duration_ms = :durationMs::nullable(int4),\n    next_retry_at = :nextRetryAt::nullable(timestamptz)\nWHERE id = :deliveryId AND org_id = :orgId AND status = 'pending'\n",
  params: ["attemptCount","responseStatus","responseBody","completedAt","durationMs","nextRetryAt","deliveryId","orgId"],
  cardinality: "none",
  text: "UPDATE public.webhook_deliveries\nSET status = 'failed',\n    attempt_count = $1,\n    response_status = $2::int4,\n    response_body = $3::text,\n    completed_at = $4::timestamptz,\n    duration_ms = $5::int4,\n    next_retry_at = $6::timestamptz\nWHERE id = $7 AND org_id = $8 AND status = 'pending'",
  order: ["attemptCount","responseStatus","responseBody","completedAt","durationMs","nextRetryAt","deliveryId","orgId"],
  marks: [[76,78],[102,104],[132,134],[161,163],[196,198],[226,228],[253,255],[269,271]],
  inputs: {"attemptCount":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false},"responseStatus":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":true},"responseBody":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"completedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":true},"durationMs":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":true},"nextRetryAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":true},"deliveryId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/public/queries/webhooks/rollback_webhook_delivery_to_failed.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ attemptCount: number; responseStatus?: number | null; responseBody?: string | null; completedAt?: string | null; durationMs?: number | null; nextRetryAt?: string | null; deliveryId: string; orgId: string }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": rollbackWebhookDeliveryToFailed.StandardQuery;
};
export declare namespace rollbackWebhookDeliveryToFailed {
  type Params = { attemptCount: number; responseStatus?: number | null; responseBody?: string | null; completedAt?: string | null; durationMs?: number | null; nextRetryAt?: string | null; deliveryId: string; orgId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * UPDATE public.webhook_deliveries
 * SET attempt_count = 1
 * WHERE id = :deliveryId
 * ```
 */
export const setTestWebhookDeliveryAttemptCount = reylo.definePostgresQuery({
  sql: "UPDATE public.webhook_deliveries\nSET attempt_count = 1\nWHERE id = :deliveryId\n",
  params: ["deliveryId"],
  cardinality: "none",
  text: "UPDATE public.webhook_deliveries\nSET attempt_count = 1\nWHERE id = $1",
  order: ["deliveryId"],
  marks: [[66,68]],
  inputs: {"deliveryId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/public/queries/webhooks/set_test_webhook_delivery_attempt_count.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ deliveryId: string }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": setTestWebhookDeliveryAttemptCount.StandardQuery;
};
export declare namespace setTestWebhookDeliveryAttemptCount {
  type Params = { deliveryId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * UPDATE public.app_code_sync
 * SET branch = :branch,
 *     account_login = :accountLogin,
 *     updated_by = :updatedBy,
 *     updated_at = GREATEST(now(), public.app_code_sync.updated_at + interval '1 microsecond')
 * WHERE app_id = :appId
 *   AND owner_org = :ownerOrg
 *   AND repository = :repository
 *   AND updated_at = :expectedUpdatedAt::timestamptz
 * RETURNING app_id, owner_org, provider, repository, branch, ciphertext, key_version, account_login, updated_at::text AS updated_at
 * ```
 */
export const updateAppCodeSyncBranch = reylo.definePostgresQuery({
  sql: "UPDATE public.app_code_sync\nSET branch = :branch,\n    account_login = :accountLogin,\n    updated_by = :updatedBy,\n    updated_at = GREATEST(now(), public.app_code_sync.updated_at + interval '1 microsecond')\nWHERE app_id = :appId\n  AND owner_org = :ownerOrg\n  AND repository = :repository\n  AND updated_at = :expectedUpdatedAt::timestamptz\nRETURNING app_id, owner_org, provider, repository, branch, ciphertext, key_version, account_login, updated_at::text AS updated_at\n",
  params: ["branch","accountLogin","updatedBy","appId","ownerOrg","repository","expectedUpdatedAt"],
  cardinality: "maybeOne",
  text: "UPDATE public.app_code_sync\nSET branch = $1,\n    account_login = $2,\n    updated_by = $3,\n    updated_at = GREATEST(now(), public.app_code_sync.updated_at + interval '1 microsecond')\nWHERE app_id = $4\n  AND owner_org = $5\n  AND repository = $6\n  AND updated_at = $7::timestamptz\nRETURNING app_id, owner_org, provider, repository, branch, ciphertext, key_version, account_login, updated_at::text AS updated_at",
  order: ["branch","accountLogin","updatedBy","appId","ownerOrg","repository","expectedUpdatedAt"],
  marks: [[41,43],[65,67],[86,88],[198,200],[219,221],[241,243],[263,265]],
  inputs: {"branch":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"accountLogin":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"updatedBy":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"repository":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"expectedUpdatedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [["app_id","text"],["owner_org","text"],["provider","text"],["repository","text"],["branch","text"],["ciphertext","text"],["key_version","text"],["account_login","text"],["updated_at","text"]],
  row: (v) => ({ "app_id": v[0], "owner_org": v[1], "provider": v[2], "repository": v[3], "branch": v[4], "ciphertext": v[5], "key_version": v[6], "account_login": v[7], "updated_at": v[8] }),
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/public/queries/builds/update_app_code_sync_branch.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ branch: string; accountLogin?: string | null; updatedBy?: string | null; appId: string; ownerOrg: string; repository: string; expectedUpdatedAt: string }, {
  app_id: string;
  owner_org: string;
  provider: "github";
  repository: string;
  branch: string;
  /** AES-256-GCM envelope of the repository access token, AAD bound to app_id. Never decrypted in SQL. */
  ciphertext: string;
  key_version: string;
  account_login: string | null;
  updated_at: string;
}, "maybeOne", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "app_id" | "branch" | "ciphertext" | "created_at" | "key_version" | "owner_org" | "provider" | "repository" | "updated_at"; table: "app_code_sync" };
  "23503": { constraint: "app_code_sync_app_id_fkey" | "app_code_sync_created_by_fkey" | "app_code_sync_updated_by_fkey"; table: "app_code_sync" | "apps" | "users" };
  "23505": { constraint: "app_code_sync_pkey"; table: "app_code_sync" };
  "23514": { constraint: "app_code_sync_provider_check" | "app_code_sync_repository_check"; table: "app_code_sync" };
}>> & {
  readonly source: string;
  readonly "~standard": updateAppCodeSyncBranch.StandardQuery;
};
export declare namespace updateAppCodeSyncBranch {
  type Params = { branch: string; accountLogin?: string | null; updatedBy?: string | null; appId: string; ownerOrg: string; repository: string; expectedUpdatedAt: string };
  type Row = {
    app_id: string;
    owner_org: string;
    provider: "github";
    repository: string;
    branch: string;
    /** AES-256-GCM envelope of the repository access token, AAD bound to app_id. Never decrypted in SQL. */
    ciphertext: string;
    key_version: string;
    account_login: string | null;
    updated_at: string;
  };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "app_id" | "branch" | "ciphertext" | "created_at" | "key_version" | "owner_org" | "provider" | "repository" | "updated_at"; table: "app_code_sync" };
    "23503": { constraint: "app_code_sync_app_id_fkey" | "app_code_sync_created_by_fkey" | "app_code_sync_updated_by_fkey"; table: "app_code_sync" | "apps" | "users" };
    "23505": { constraint: "app_code_sync_pkey"; table: "app_code_sync" };
    "23514": { constraint: "app_code_sync_provider_check" | "app_code_sync_repository_check"; table: "app_code_sync" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "provider"; decode(value: string): "github" }, { readonly name: "repository"; decode(value: string): string }, { readonly name: "branch"; decode(value: string): string }, { readonly name: "ciphertext"; decode(value: string): string }, { readonly name: "key_version"; decode(value: string): string }, { readonly name: "account_login"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }] } }
}

/**
 * ```sql
 * UPDATE public.build_requests
 * SET status = :effectiveStatus,
 *     last_error = :effectiveError::nullable(text),
 *     runner_wait_seconds = :runnerWaitSeconds,
 *     started_at = COALESCE(:startedAt::nullable(timestamptz), started_at),
 *     completed_at = COALESCE(:completedAt::nullable(timestamptz), completed_at),
 *     xcode_version = COALESCE(:xcodeVersion::nullable(text), xcode_version),
 *     updated_at = :updatedAt::timestamptz
 * WHERE builder_job_id = :jobId AND app_id = :appId AND status = :previousStatus
 * RETURNING id
 * ```
 */
export const updateBuildRequestStatusCas = reylo.definePostgresQuery({
  sql: "UPDATE public.build_requests\nSET status = :effectiveStatus,\n    last_error = :effectiveError::nullable(text),\n    runner_wait_seconds = :runnerWaitSeconds,\n    started_at = COALESCE(:startedAt::nullable(timestamptz), started_at),\n    completed_at = COALESCE(:completedAt::nullable(timestamptz), completed_at),\n    xcode_version = COALESCE(:xcodeVersion::nullable(text), xcode_version),\n    updated_at = :updatedAt::timestamptz\nWHERE builder_job_id = :jobId AND app_id = :appId AND status = :previousStatus\nRETURNING id\n",
  params: ["effectiveStatus","effectiveError","runnerWaitSeconds","startedAt","completedAt","xcodeVersion","updatedAt","jobId","appId","previousStatus"],
  cardinality: "many",
  text: "UPDATE public.build_requests\nSET status = $1,\n    last_error = $2::text,\n    runner_wait_seconds = $3,\n    started_at = COALESCE($4::timestamptz, started_at),\n    completed_at = COALESCE($5::timestamptz, completed_at),\n    xcode_version = COALESCE($6::text, xcode_version),\n    updated_at = $7::timestamptz\nWHERE builder_job_id = $8 AND app_id = $9 AND status = $10\nRETURNING id",
  order: ["effectiveStatus","effectiveError","runnerWaitSeconds","startedAt","completedAt","xcodeVersion","updatedAt","jobId","appId","previousStatus"],
  marks: [[42,44],[63,65],[99,101],[129,131],[187,189],[248,250],[291,293],[330,332],[346,348],[362,365]],
  inputs: {"effectiveStatus":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"effectiveError":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"runnerWaitSeconds":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"startedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":true},"completedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":true},"xcodeVersion":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"updatedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"jobId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"previousStatus":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/public/queries/builds/update_build_request_status_cas.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{
  effectiveStatus: string;
  effectiveError?: string | null;
  /** Self-hosted runner wait time reported by builder, in seconds. Informational only; not used for billing. */
  runnerWaitSeconds: number | bigint | string;
  startedAt?: string | null;
  completedAt?: string | null;
  xcodeVersion?: string | null;
  updatedAt: string;
  jobId: string;
  appId: string;
  previousStatus: string;
}, { id: string }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": updateBuildRequestStatusCas.StandardQuery;
};
export declare namespace updateBuildRequestStatusCas {
  type Params = {
    effectiveStatus: string;
    effectiveError?: string | null;
    /** Self-hosted runner wait time reported by builder, in seconds. Informational only; not used for billing. */
    runnerWaitSeconds: number | bigint | string;
    startedAt?: string | null;
    completedAt?: string | null;
    xcodeVersion?: string | null;
    updatedAt: string;
    jobId: string;
    appId: string;
    previousStatus: string;
  };
  type Row = { id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT :status::text AS status
 * )
 * UPDATE public.simulator_sessions
 * SET status = input.status,
 *     url = COALESCE(:url::nullable(text), url),
 *     emulator_id = COALESCE(:emulatorId::nullable(text), emulator_id),
 *     started_at = CASE WHEN input.status = 'in-progress' AND started_at IS NULL THEN now() ELSE started_at END,
 *     finished_at = CASE WHEN input.status IN ('stopped', 'errored') THEN COALESCE(:finishedAt::nullable(timestamptz), now()) ELSE finished_at END,
 *     updated_at = now()
 * FROM input
 * WHERE id = :id::uuid
 * RETURNING id
 * ```
 */
export const updateSimulatorSessionStatus = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :status::text AS status\n)\nUPDATE public.simulator_sessions\nSET status = input.status,\n    url = COALESCE(:url::nullable(text), url),\n    emulator_id = COALESCE(:emulatorId::nullable(text), emulator_id),\n    started_at = CASE WHEN input.status = 'in-progress' AND started_at IS NULL THEN now() ELSE started_at END,\n    finished_at = CASE WHEN input.status IN ('stopped', 'errored') THEN COALESCE(:finishedAt::nullable(timestamptz), now()) ELSE finished_at END,\n    updated_at = now()\nFROM input\nWHERE id = :id::uuid\nRETURNING id\n",
  params: ["status","url","emulatorId","finishedAt","id"],
  cardinality: "maybeOne",
  text: "WITH input AS (\n  SELECT $1::text AS status\n)\nUPDATE public.simulator_sessions\nSET status = input.status,\n    url = COALESCE($2::text, url),\n    emulator_id = COALESCE($3::text, emulator_id),\n    started_at = CASE WHEN input.status = 'in-progress' AND started_at IS NULL THEN now() ELSE started_at END,\n    finished_at = CASE WHEN input.status IN ('stopped', 'errored') THEN COALESCE($4::timestamptz, now()) ELSE finished_at END,\n    updated_at = now()\nFROM input\nWHERE id = $5::uuid\nRETURNING id",
  order: ["status","url","emulatorId","finishedAt","id"],
  marks: [[25,27],[125,127],[168,170],[384,386],[475,477]],
  inputs: {"status":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"url":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"emulatorId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"finishedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":true},"id":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/public/queries/builds/update_simulator_session_status.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ status: string; url?: string | null; emulatorId?: string | null; finishedAt?: string | null; id: string }, { id: string }, "maybeOne", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "app_id" | "created_at" | "id" | "max_duration_minutes" | "owner_org" | "platform" | "status" | "updated_at"; table: "simulator_sessions" };
  "23503": { constraint: "simulator_sessions_app_id_fkey" | "simulator_sessions_owner_org_fkey" | "simulator_sessions_requested_by_fkey"; table: "apps" | "orgs" | "simulator_sessions" | "users" };
  "23505": { constraint: "simulator_sessions_pkey"; table: "simulator_sessions" };
  "23514": { constraint: "simulator_sessions_max_duration_minutes_check" | "simulator_sessions_platform_check" | "simulator_sessions_status_check"; table: "simulator_sessions" };
}>> & {
  readonly source: string;
  readonly "~standard": updateSimulatorSessionStatus.StandardQuery;
};
export declare namespace updateSimulatorSessionStatus {
  type Params = { status: string; url?: string | null; emulatorId?: string | null; finishedAt?: string | null; id: string };
  type Row = { id: string };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "app_id" | "created_at" | "id" | "max_duration_minutes" | "owner_org" | "platform" | "status" | "updated_at"; table: "simulator_sessions" };
    "23503": { constraint: "simulator_sessions_app_id_fkey" | "simulator_sessions_owner_org_fkey" | "simulator_sessions_requested_by_fkey"; table: "apps" | "orgs" | "simulator_sessions" | "users" };
    "23505": { constraint: "simulator_sessions_pkey"; table: "simulator_sessions" };
    "23514": { constraint: "simulator_sessions_max_duration_minutes_check" | "simulator_sessions_platform_check" | "simulator_sessions_status_check"; table: "simulator_sessions" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * UPDATE public.webhooks
 * SET name = COALESCE(:name::nullable(text), name),
 *     url = COALESCE(:url::nullable(text), url),
 *     events = COALESCE(:events::nullable(text[]), events),
 *     enabled = COALESCE(:enabled::nullable(bool), enabled),
 *     delivery_version = COALESCE(:deliveryVersion::nullable(text), delivery_version)
 * WHERE id = :webhookId
 * RETURNING id, org_id, name, url, enabled, events, delivery_version, created_at, updated_at, created_by, source, expires_at, mcp_event, mcp_arguments, mcp_verified_at
 * ```
 */
export const updateWebhook = reylo.definePostgresQuery({
  sql: "UPDATE public.webhooks\nSET name = COALESCE(:name::nullable(text), name),\n    url = COALESCE(:url::nullable(text), url),\n    events = COALESCE(:events::nullable(text[]), events),\n    enabled = COALESCE(:enabled::nullable(bool), enabled),\n    delivery_version = COALESCE(:deliveryVersion::nullable(text), delivery_version)\nWHERE id = :webhookId\nRETURNING id, org_id, name, url, enabled, events, delivery_version, created_at, updated_at, created_by, source, expires_at, mcp_event, mcp_arguments, mcp_verified_at\n",
  params: ["name","url","events","enabled","deliveryVersion","webhookId"],
  cardinality: "maybeOne",
  text: "UPDATE public.webhooks\nSET name = COALESCE($1::text, name),\n    url = COALESCE($2::text, url),\n    events = COALESCE($3::text[], events),\n    enabled = COALESCE($4::bool, enabled),\n    delivery_version = COALESCE($5::text, delivery_version)\nWHERE id = $6\nRETURNING id, org_id, name, url, enabled, events, delivery_version, created_at, updated_at, created_by, source, expires_at, mcp_event, mcp_arguments, mcp_verified_at",
  order: ["name","url","events","enabled","deliveryVersion","webhookId"],
  marks: [[43,45],[79,81],[117,119],[161,163],[213,215],[252,254]],
  inputs: {"name":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"url":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"events":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":true},"enabled":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":true},"deliveryVersion":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"webhookId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["org_id","text"],["name","text"],["url","text"],["enabled","bool"],["events","text[]"],["delivery_version","text"],["created_at","timestamptz"],["updated_at","timestamptz"],["created_by","text"],["source","text"],["expires_at","timestamptz"],["mcp_event","text"],["mcp_arguments","json"],["mcp_verified_at","timestamptz"]],
  readers: { bool: reylo.readBool, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "org_id": v[1], "name": v[2], "url": v[3], "enabled": v[4], "events": v[5], "delivery_version": v[6], "created_at": v[7], "updated_at": v[8], "created_by": v[9], "source": v[10], "expires_at": v[11], "mcp_event": v[12], "mcp_arguments": v[13], "mcp_verified_at": v[14] }),
  dimensions: reylo.arrayDimensions,
  source: "supabase/functions/_backend/public/queries/webhooks/update_webhook.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ name?: string | null; url?: string | null; events?: string[] | null; enabled?: boolean | null; deliveryVersion?: string | null; webhookId: string }, {
  id: string;
  org_id: string;
  name: string;
  url: string;
  enabled: boolean;
  events: (string | null)[];
  /** Webhook delivery format version. legacy preserves existing Capgo payloads; standard uses Standard Webhooks payload and headers. */
  delivery_version: string;
  created_at: string;
  updated_at: string;
  created_by: string;
  /** console = dashboard webhooks; mcp = MCP Events subscriptions. */
  source: "console" | "mcp";
  expires_at: string | null;
  mcp_event: string | null;
  mcp_arguments: Json;
  mcp_verified_at: string | null;
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": updateWebhook.StandardQuery;
};
export declare namespace updateWebhook {
  type Params = { name?: string | null; url?: string | null; events?: string[] | null; enabled?: boolean | null; deliveryVersion?: string | null; webhookId: string };
  type Row = {
    id: string;
    org_id: string;
    name: string;
    url: string;
    enabled: boolean;
    events: (string | null)[];
    /** Webhook delivery format version. legacy preserves existing Capgo payloads; standard uses Standard Webhooks payload and headers. */
    delivery_version: string;
    created_at: string;
    updated_at: string;
    created_by: string;
    /** console = dashboard webhooks; mcp = MCP Events subscriptions. */
    source: "console" | "mcp";
    expires_at: string | null;
    mcp_event: string | null;
    mcp_arguments: Json;
    mcp_verified_at: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "url"; decode(value: string): string }, { readonly name: "enabled"; decode(value: string): boolean }, { readonly name: "events"; decode(value: string): (string | null)[] }, { readonly name: "delivery_version"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "created_by"; decode(value: string): string }, { readonly name: "source"; decode(value: string): "console" | "mcp" }, { readonly name: "expires_at"; decode(value: string): string }, { readonly name: "mcp_event"; decode(value: string): string }, { readonly name: "mcp_arguments"; decode(value: string): Json }, { readonly name: "mcp_verified_at"; decode(value: string): string }] } }
}

/**
 * ```sql
 * INSERT INTO public.app_build_credentials
 *   (app_id, owner_org, platform, ciphertext, key_version, summary, created_by, updated_by, updated_at)
 * VALUES (:appId, :ownerOrg, :platform, :ciphertext, :keyVersion, :summary::jsonb, :createdBy::nullable(uuid), :updatedBy, :updatedAt::timestamptz)
 * ON CONFLICT (app_id, platform) DO UPDATE SET
 *   owner_org = EXCLUDED.owner_org,
 *   ciphertext = EXCLUDED.ciphertext,
 *   key_version = EXCLUDED.key_version,
 *   summary = EXCLUDED.summary,
 *   updated_by = EXCLUDED.updated_by,
 *   updated_at = EXCLUDED.updated_at
 * RETURNING id, updated_at, (xmax = 0) AS inserted
 * ```
 */
export const upsertAppBuildCredentials = reylo.definePostgresQuery({
  sql: "INSERT INTO public.app_build_credentials\n  (app_id, owner_org, platform, ciphertext, key_version, summary, created_by, updated_by, updated_at)\nVALUES (:appId, :ownerOrg, :platform, :ciphertext, :keyVersion, :summary::jsonb, :createdBy::nullable(uuid), :updatedBy, :updatedAt::timestamptz)\nON CONFLICT (app_id, platform) DO UPDATE SET\n  owner_org = EXCLUDED.owner_org,\n  ciphertext = EXCLUDED.ciphertext,\n  key_version = EXCLUDED.key_version,\n  summary = EXCLUDED.summary,\n  updated_by = EXCLUDED.updated_by,\n  updated_at = EXCLUDED.updated_at\nRETURNING id, updated_at, (xmax = 0) AS inserted\n",
  params: ["appId","ownerOrg","platform","ciphertext","keyVersion","summary","createdBy","updatedBy","updatedAt"],
  cardinality: "one",
  text: "INSERT INTO public.app_build_credentials\n  (app_id, owner_org, platform, ciphertext, key_version, summary, created_by, updated_by, updated_at)\nVALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::uuid, $8, $9::timestamptz)\nON CONFLICT (app_id, platform) DO UPDATE SET\n  owner_org = EXCLUDED.owner_org,\n  ciphertext = EXCLUDED.ciphertext,\n  key_version = EXCLUDED.key_version,\n  summary = EXCLUDED.summary,\n  updated_by = EXCLUDED.updated_by,\n  updated_at = EXCLUDED.updated_at\nRETURNING id, updated_at, (xmax = 0) AS inserted",
  order: ["appId","ownerOrg","platform","ciphertext","keyVersion","summary","createdBy","updatedBy","updatedAt"],
  marks: [[151,153],[155,157],[159,161],[163,165],[167,169],[171,173],[182,184],[192,194],[196,198]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"platform":{"type":{"kind":"enum","type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"values":[{"value":"ios"},{"value":"android"}]},"kind":"text","nullable":false},"ciphertext":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"keyVersion":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"summary":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false},"createdBy":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true},"updatedBy":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true},"updatedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [["id","text"],["updated_at","timestamptz"],["inserted","bool"]],
  readers: { bool: reylo.readBool, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "updated_at": v[1], "inserted": v[2] }),
  jsonWriter: reylo.jsonWriter,
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/public/queries/builds/upsert_app_build_credentials.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{
  appId: string;
  ownerOrg: string;
  platform: "ios" | "android";
  /** AES-256-GCM envelope (v1:<iv>:<ciphertext>) of the credentials JSON, AAD bound to app_id and platform. Never decrypted in SQL. */
  ciphertext: string;
  /** Fingerprint of the BUILD_CREDENTIALS_ENCRYPTION_KEY that sealed ciphertext, used for key rotation. */
  keyVersion: string;
  /** Non-secret facts only: credential key names, iOS distribution, team id, upload method. Never secret values. */
  summary: JsonInput;
  createdBy?: string | null;
  updatedBy?: string | null;
  updatedAt: string;
}, { id: string; updated_at: string; inserted: boolean }, "one", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "app_id" | "ciphertext" | "created_at" | "id" | "key_version" | "owner_org" | "platform" | "summary" | "updated_at"; table: "app_build_credentials" };
  "23503": { constraint: "app_build_credentials_app_id_fkey" | "app_build_credentials_created_by_fkey" | "app_build_credentials_updated_by_fkey"; table: "app_build_credentials" | "apps" | "users" };
  "23505": { constraint: "app_build_credentials_app_platform_key" | "app_build_credentials_pkey"; table: "app_build_credentials" };
  "23514": { constraint: "app_build_credentials_platform_check"; table: "app_build_credentials" };
}>> & {
  readonly source: string;
  readonly "~standard": upsertAppBuildCredentials.StandardQuery;
};
export declare namespace upsertAppBuildCredentials {
  type Params = {
    appId: string;
    ownerOrg: string;
    platform: "ios" | "android";
    /** AES-256-GCM envelope (v1:<iv>:<ciphertext>) of the credentials JSON, AAD bound to app_id and platform. Never decrypted in SQL. */
    ciphertext: string;
    /** Fingerprint of the BUILD_CREDENTIALS_ENCRYPTION_KEY that sealed ciphertext, used for key rotation. */
    keyVersion: string;
    /** Non-secret facts only: credential key names, iOS distribution, team id, upload method. Never secret values. */
    summary: JsonInput;
    createdBy?: string | null;
    updatedBy?: string | null;
    updatedAt: string;
  };
  type Row = { id: string; updated_at: string; inserted: boolean };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "app_id" | "ciphertext" | "created_at" | "id" | "key_version" | "owner_org" | "platform" | "summary" | "updated_at"; table: "app_build_credentials" };
    "23503": { constraint: "app_build_credentials_app_id_fkey" | "app_build_credentials_created_by_fkey" | "app_build_credentials_updated_by_fkey"; table: "app_build_credentials" | "apps" | "users" };
    "23505": { constraint: "app_build_credentials_app_platform_key" | "app_build_credentials_pkey"; table: "app_build_credentials" };
    "23514": { constraint: "app_build_credentials_platform_check"; table: "app_build_credentials" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "inserted"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT :userId::uuid AS user_id
 * )
 * INSERT INTO public.app_code_sync (
 *   app_id, owner_org, provider, repository, branch, ciphertext, key_version, account_login, created_by, updated_by
 * )
 * SELECT
 *   :appId,
 *   :ownerOrg,
 *   'github',
 *   :repository,
 *   :branch,
 *   :ciphertext,
 *   :keyVersion,
 *   :accountLogin,
 *   input.user_id,
 *   input.user_id
 * FROM input
 * ON CONFLICT (app_id) DO UPDATE SET
 *   owner_org = EXCLUDED.owner_org,
 *   repository = EXCLUDED.repository,
 *   branch = EXCLUDED.branch,
 *   ciphertext = EXCLUDED.ciphertext,
 *   key_version = EXCLUDED.key_version,
 *   account_login = EXCLUDED.account_login,
 *   updated_by = EXCLUDED.updated_by,
 *   updated_at = GREATEST(now(), public.app_code_sync.updated_at + interval '1 microsecond')
 * RETURNING app_id, owner_org, provider, repository, branch, ciphertext, key_version, account_login, updated_at::text AS updated_at
 * ```
 */
export const upsertAppCodeSync = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :userId::uuid AS user_id\n)\nINSERT INTO public.app_code_sync (\n  app_id, owner_org, provider, repository, branch, ciphertext, key_version, account_login, created_by, updated_by\n)\nSELECT\n  :appId,\n  :ownerOrg,\n  'github',\n  :repository,\n  :branch,\n  :ciphertext,\n  :keyVersion,\n  :accountLogin,\n  input.user_id,\n  input.user_id\nFROM input\nON CONFLICT (app_id) DO UPDATE SET\n  owner_org = EXCLUDED.owner_org,\n  repository = EXCLUDED.repository,\n  branch = EXCLUDED.branch,\n  ciphertext = EXCLUDED.ciphertext,\n  key_version = EXCLUDED.key_version,\n  account_login = EXCLUDED.account_login,\n  updated_by = EXCLUDED.updated_by,\n  updated_at = GREATEST(now(), public.app_code_sync.updated_at + interval '1 microsecond')\nRETURNING app_id, owner_org, provider, repository, branch, ciphertext, key_version, account_login, updated_at::text AS updated_at\n",
  params: ["userId","appId","ownerOrg","repository","branch","ciphertext","keyVersion","accountLogin"],
  cardinality: "one",
  text: "WITH input AS (\n  SELECT $1::uuid AS user_id\n)\nINSERT INTO public.app_code_sync (\n  app_id, owner_org, provider, repository, branch, ciphertext, key_version, account_login, created_by, updated_by\n)\nSELECT\n  $2,\n  $3,\n  'github',\n  $4,\n  $5,\n  $6,\n  $7,\n  $8,\n  input.user_id,\n  input.user_id\nFROM input\nON CONFLICT (app_id) DO UPDATE SET\n  owner_org = EXCLUDED.owner_org,\n  repository = EXCLUDED.repository,\n  branch = EXCLUDED.branch,\n  ciphertext = EXCLUDED.ciphertext,\n  key_version = EXCLUDED.key_version,\n  account_login = EXCLUDED.account_login,\n  updated_by = EXCLUDED.updated_by,\n  updated_at = GREATEST(now(), public.app_code_sync.updated_at + interval '1 microsecond')\nRETURNING app_id, owner_org, provider, repository, branch, ciphertext, key_version, account_login, updated_at::text AS updated_at",
  order: ["userId","appId","ownerOrg","repository","branch","ciphertext","keyVersion","accountLogin"],
  marks: [[25,27],[207,209],[213,215],[231,233],[237,239],[243,245],[249,251],[255,257]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"repository":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"branch":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"ciphertext":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"keyVersion":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"accountLogin":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true}},
  columns: [["app_id","text"],["owner_org","text"],["provider","text"],["repository","text"],["branch","text"],["ciphertext","text"],["key_version","text"],["account_login","text"],["updated_at","text"]],
  row: (v) => ({ "app_id": v[0], "owner_org": v[1], "provider": v[2], "repository": v[3], "branch": v[4], "ciphertext": v[5], "key_version": v[6], "account_login": v[7], "updated_at": v[8] }),
  source: "supabase/functions/_backend/public/queries/builds/upsert_app_code_sync.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ userId: string; appId: string; ownerOrg: string; repository: string; branch: string; ciphertext: string; keyVersion: string; accountLogin?: string | null }, {
  app_id: string;
  owner_org: string;
  provider: "github";
  repository: string;
  branch: string;
  /** AES-256-GCM envelope of the repository access token, AAD bound to app_id. Never decrypted in SQL. */
  ciphertext: string;
  key_version: string;
  account_login: string | null;
  updated_at: string;
}, "one", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "app_id" | "branch" | "ciphertext" | "created_at" | "key_version" | "owner_org" | "provider" | "repository" | "updated_at"; table: "app_code_sync" };
  "23503": { constraint: "app_code_sync_app_id_fkey" | "app_code_sync_created_by_fkey" | "app_code_sync_updated_by_fkey"; table: "app_code_sync" | "apps" | "users" };
  "23505": { constraint: "app_code_sync_pkey"; table: "app_code_sync" };
  "23514": { constraint: "app_code_sync_provider_check" | "app_code_sync_repository_check"; table: "app_code_sync" };
}>> & {
  readonly source: string;
  readonly "~standard": upsertAppCodeSync.StandardQuery;
};
export declare namespace upsertAppCodeSync {
  type Params = { userId: string; appId: string; ownerOrg: string; repository: string; branch: string; ciphertext: string; keyVersion: string; accountLogin?: string | null };
  type Row = {
    app_id: string;
    owner_org: string;
    provider: "github";
    repository: string;
    branch: string;
    /** AES-256-GCM envelope of the repository access token, AAD bound to app_id. Never decrypted in SQL. */
    ciphertext: string;
    key_version: string;
    account_login: string | null;
    updated_at: string;
  };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "app_id" | "branch" | "ciphertext" | "created_at" | "key_version" | "owner_org" | "provider" | "repository" | "updated_at"; table: "app_code_sync" };
    "23503": { constraint: "app_code_sync_app_id_fkey" | "app_code_sync_created_by_fkey" | "app_code_sync_updated_by_fkey"; table: "app_code_sync" | "apps" | "users" };
    "23505": { constraint: "app_code_sync_pkey"; table: "app_code_sync" };
    "23514": { constraint: "app_code_sync_provider_check" | "app_code_sync_repository_check"; table: "app_code_sync" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "provider"; decode(value: string): "github" }, { readonly name: "repository"; decode(value: string): string }, { readonly name: "branch"; decode(value: string): string }, { readonly name: "ciphertext"; decode(value: string): string }, { readonly name: "key_version"; decode(value: string): string }, { readonly name: "account_login"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT :appId::text AS app_id, :udid::text AS udid
 * ),
 * current AS (
 *   SELECT count(*)::int AS n
 *   FROM public.build_ios_devices d, input
 *   WHERE d.app_id = input.app_id
 * )
 * INSERT INTO public.build_ios_devices (app_id, owner_org, udid, name, product, os_version)
 * SELECT input.app_id, :ownerOrg, input.udid, :deviceName, :product, :osVersion
 * FROM input
 * WHERE (SELECT n FROM current) < :maxDevices
 *    OR EXISTS (
 *      SELECT 1 FROM public.build_ios_devices d
 *      WHERE d.app_id = input.app_id AND d.udid = input.udid
 *    )
 * ON CONFLICT (app_id, udid) DO UPDATE SET
 *   name = EXCLUDED.name,
 *   product = EXCLUDED.product,
 *   os_version = EXCLUDED.os_version,
 *   owner_org = EXCLUDED.owner_org,
 *   status = CASE WHEN public.build_ios_devices.status = 'registered' THEN 'registered' ELSE 'pending' END,
 *   last_error = CASE WHEN public.build_ios_devices.status = 'registered' THEN public.build_ios_devices.last_error ELSE NULL END,
 *   updated_at = now()
 * RETURNING true AS inserted
 * ```
 */
export const upsertBuildIosDeviceIfUnderLimit = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :appId::text AS app_id, :udid::text AS udid\n),\ncurrent AS (\n  SELECT count(*)::int AS n\n  FROM public.build_ios_devices d, input\n  WHERE d.app_id = input.app_id\n)\nINSERT INTO public.build_ios_devices (app_id, owner_org, udid, name, product, os_version)\nSELECT input.app_id, :ownerOrg, input.udid, :deviceName, :product, :osVersion\nFROM input\nWHERE (SELECT n FROM current) < :maxDevices\n   OR EXISTS (\n     SELECT 1 FROM public.build_ios_devices d\n     WHERE d.app_id = input.app_id AND d.udid = input.udid\n   )\nON CONFLICT (app_id, udid) DO UPDATE SET\n  name = EXCLUDED.name,\n  product = EXCLUDED.product,\n  os_version = EXCLUDED.os_version,\n  owner_org = EXCLUDED.owner_org,\n  status = CASE WHEN public.build_ios_devices.status = 'registered' THEN 'registered' ELSE 'pending' END,\n  last_error = CASE WHEN public.build_ios_devices.status = 'registered' THEN public.build_ios_devices.last_error ELSE NULL END,\n  updated_at = now()\nRETURNING true AS inserted\n",
  params: ["appId","udid","ownerOrg","deviceName","product","osVersion","maxDevices"],
  cardinality: "maybeOne",
  text: "WITH input AS (\n  SELECT $1::text AS app_id, $2::text AS udid\n),\ncurrent AS (\n  SELECT count(*)::int AS n\n  FROM public.build_ios_devices d, input\n  WHERE d.app_id = input.app_id\n)\nINSERT INTO public.build_ios_devices (app_id, owner_org, udid, name, product, os_version)\nSELECT input.app_id, $3, input.udid, $4, $5, $6\nFROM input\nWHERE (SELECT n FROM current) < $7\n   OR EXISTS (\n     SELECT 1 FROM public.build_ios_devices d\n     WHERE d.app_id = input.app_id AND d.udid = input.udid\n   )\nON CONFLICT (app_id, udid) DO UPDATE SET\n  name = EXCLUDED.name,\n  product = EXCLUDED.product,\n  os_version = EXCLUDED.os_version,\n  owner_org = EXCLUDED.owner_org,\n  status = CASE WHEN public.build_ios_devices.status = 'registered' THEN 'registered' ELSE 'pending' END,\n  last_error = CASE WHEN public.build_ios_devices.status = 'registered' THEN public.build_ios_devices.last_error ELSE NULL END,\n  updated_at = now()\nRETURNING true AS inserted",
  order: ["appId","udid","ownerOrg","deviceName","product","osVersion","maxDevices"],
  marks: [[25,27],[45,47],[292,294],[308,310],[312,314],[316,318],[362,364]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"udid":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"deviceName":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"product":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"osVersion":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"maxDevices":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false}},
  columns: [["inserted","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "inserted": v[0] }),
  source: "supabase/functions/_backend/public/queries/builds/upsert_build_ios_device_if_under_limit.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; udid: string; ownerOrg: string; deviceName: string; product: string; osVersion: string; maxDevices: number }, { inserted: true }, "maybeOne", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "app_id" | "created_at" | "id" | "name" | "os_version" | "owner_org" | "product" | "status" | "udid" | "updated_at"; table: "build_ios_devices" };
  "23503": { constraint: "build_ios_devices_app_id_fkey"; table: "apps" | "build_ios_devices" };
  "23505": { constraint: "build_ios_devices_app_udid_key" | "build_ios_devices_pkey"; table: "build_ios_devices" };
  "23514": { constraint: "build_ios_devices_status_check" | "build_ios_devices_udid_check"; table: "build_ios_devices" };
}>> & {
  readonly source: string;
  readonly "~standard": upsertBuildIosDeviceIfUnderLimit.StandardQuery;
};
export declare namespace upsertBuildIosDeviceIfUnderLimit {
  type Params = { appId: string; udid: string; ownerOrg: string; deviceName: string; product: string; osVersion: string; maxDevices: number };
  type Row = { inserted: true };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "app_id" | "created_at" | "id" | "name" | "os_version" | "owner_org" | "product" | "status" | "udid" | "updated_at"; table: "build_ios_devices" };
    "23503": { constraint: "build_ios_devices_app_id_fkey"; table: "apps" | "build_ios_devices" };
    "23505": { constraint: "build_ios_devices_app_udid_key" | "build_ios_devices_pkey"; table: "build_ios_devices" };
    "23514": { constraint: "build_ios_devices_status_check" | "build_ios_devices_udid_check"; table: "build_ios_devices" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "inserted"; decode(value: string): true }] } }
}

/**
 * ```sql
 * INSERT INTO public.notification_app_settings (
 *   owner_org, app_id, push_update_enabled, push_update_install_mode, push_update_channel, created_by
 * )
 * VALUES (
 *   :ownerOrg::uuid,
 *   :appId,
 *   :pushUpdateEnabled,
 *   :pushUpdateInstallMode,
 *   :pushUpdateChannel::nullable(text),
 *   :createdBy::nullable(uuid)
 * )
 * ON CONFLICT (app_id)
 * DO UPDATE SET
 *   updated_at = now(),
 *   push_update_enabled = EXCLUDED.push_update_enabled,
 *   push_update_install_mode = EXCLUDED.push_update_install_mode,
 *   push_update_channel = EXCLUDED.push_update_channel
 * RETURNING app_id, push_update_enabled, push_update_install_mode, push_update_channel
 * ```
 */
export const upsertNotificationAppSettings = reylo.definePostgresQuery({
  sql: "INSERT INTO public.notification_app_settings (\n  owner_org, app_id, push_update_enabled, push_update_install_mode, push_update_channel, created_by\n)\nVALUES (\n  :ownerOrg::uuid,\n  :appId,\n  :pushUpdateEnabled,\n  :pushUpdateInstallMode,\n  :pushUpdateChannel::nullable(text),\n  :createdBy::nullable(uuid)\n)\nON CONFLICT (app_id)\nDO UPDATE SET\n  updated_at = now(),\n  push_update_enabled = EXCLUDED.push_update_enabled,\n  push_update_install_mode = EXCLUDED.push_update_install_mode,\n  push_update_channel = EXCLUDED.push_update_channel\nRETURNING app_id, push_update_enabled, push_update_install_mode, push_update_channel\n",
  params: ["ownerOrg","appId","pushUpdateEnabled","pushUpdateInstallMode","pushUpdateChannel","createdBy"],
  cardinality: "one",
  text: "INSERT INTO public.notification_app_settings (\n  owner_org, app_id, push_update_enabled, push_update_install_mode, push_update_channel, created_by\n)\nVALUES (\n  $1::uuid,\n  $2,\n  $3,\n  $4,\n  $5::text,\n  $6::uuid\n)\nON CONFLICT (app_id)\nDO UPDATE SET\n  updated_at = now(),\n  push_update_enabled = EXCLUDED.push_update_enabled,\n  push_update_install_mode = EXCLUDED.push_update_install_mode,\n  push_update_channel = EXCLUDED.push_update_channel\nRETURNING app_id, push_update_enabled, push_update_install_mode, push_update_channel",
  order: ["ownerOrg","appId","pushUpdateEnabled","pushUpdateInstallMode","pushUpdateChannel","createdBy"],
  marks: [[160,162],[172,174],[178,180],[184,186],[190,192],[202,204]],
  inputs: {"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"size":{"max":50},"label":"varchar"},"kind":"text","nullable":false},"pushUpdateEnabled":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"pushUpdateInstallMode":{"type":{"kind":"enum","type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"values":[{"value":"next"},{"value":"set"}]},"kind":"text","nullable":false},"pushUpdateChannel":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"createdBy":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true}},
  columns: [["app_id","text"],["push_update_enabled","bool"],["push_update_install_mode","text"],["push_update_channel","text"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "app_id": v[0], "push_update_enabled": v[1], "push_update_install_mode": v[2], "push_update_channel": v[3] }),
  source: "supabase/functions/_backend/public/queries/notifications/upsert_notification_app_settings.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ ownerOrg: string; appId: string; pushUpdateEnabled: boolean; pushUpdateInstallMode: "next" | "set"; pushUpdateChannel?: string | null; createdBy?: string | null }, { app_id: string; push_update_enabled: boolean; push_update_install_mode: "next" | "set"; push_update_channel: string | null }, "one", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "app_id" | "created_at" | "id" | "owner_org" | "push_update_enabled" | "push_update_install_mode" | "updated_at"; table: "notification_app_settings" };
  "23503": { constraint: "notification_app_settings_app_id_fkey" | "notification_app_settings_owner_org_app_id_fkey" | "notification_app_settings_owner_org_fkey"; table: "apps" | "notification_app_settings" | "orgs" };
  "23505": { constraint: "notification_app_settings_app_key" | "notification_app_settings_pkey"; table: "notification_app_settings" };
  "23514": { constraint: "notification_app_settings_install_mode_check"; table: "notification_app_settings" };
}>> & {
  readonly source: string;
  readonly "~standard": upsertNotificationAppSettings.StandardQuery;
};
export declare namespace upsertNotificationAppSettings {
  type Params = { ownerOrg: string; appId: string; pushUpdateEnabled: boolean; pushUpdateInstallMode: "next" | "set"; pushUpdateChannel?: string | null; createdBy?: string | null };
  type Row = { app_id: string; push_update_enabled: boolean; push_update_install_mode: "next" | "set"; push_update_channel: string | null };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "app_id" | "created_at" | "id" | "owner_org" | "push_update_enabled" | "push_update_install_mode" | "updated_at"; table: "notification_app_settings" };
    "23503": { constraint: "notification_app_settings_app_id_fkey" | "notification_app_settings_owner_org_app_id_fkey" | "notification_app_settings_owner_org_fkey"; table: "apps" | "notification_app_settings" | "orgs" };
    "23505": { constraint: "notification_app_settings_app_key" | "notification_app_settings_pkey"; table: "notification_app_settings" };
    "23514": { constraint: "notification_app_settings_install_mode_check"; table: "notification_app_settings" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "push_update_enabled"; decode(value: string): boolean }, { readonly name: "push_update_install_mode"; decode(value: string): "next" | "set" }, { readonly name: "push_update_channel"; decode(value: string): string }] } }
}

/**
 * ```sql
 * INSERT INTO public.notification_provider_configs (
 *   owner_org, app_id, provider, status, config, secret_ref, secret_ciphertext, created_by
 * )
 * VALUES (
 *   :ownerOrg::uuid,
 *   :appId,
 *   :provider,
 *   :status,
 *   :config::jsonb,
 *   :secretRef::nullable(text),
 *   :secretCiphertext::nullable(text),
 *   :createdBy::nullable(uuid)
 * )
 * ON CONFLICT (app_id, provider)
 * DO UPDATE SET
 *   updated_at = now(),
 *   status = EXCLUDED.status,
 *   config = EXCLUDED.config,
 *   secret_ref = EXCLUDED.secret_ref,
 *   secret_ciphertext = COALESCE(EXCLUDED.secret_ciphertext, notification_provider_configs.secret_ciphertext)
 * RETURNING id, created_at, updated_at, owner_org::text, app_id, provider, status, config, secret_ref, secret_ciphertext
 * ```
 */
export const upsertNotificationProviderConfig = reylo.definePostgresQuery({
  sql: "INSERT INTO public.notification_provider_configs (\n  owner_org, app_id, provider, status, config, secret_ref, secret_ciphertext, created_by\n)\nVALUES (\n  :ownerOrg::uuid,\n  :appId,\n  :provider,\n  :status,\n  :config::jsonb,\n  :secretRef::nullable(text),\n  :secretCiphertext::nullable(text),\n  :createdBy::nullable(uuid)\n)\nON CONFLICT (app_id, provider)\nDO UPDATE SET\n  updated_at = now(),\n  status = EXCLUDED.status,\n  config = EXCLUDED.config,\n  secret_ref = EXCLUDED.secret_ref,\n  secret_ciphertext = COALESCE(EXCLUDED.secret_ciphertext, notification_provider_configs.secret_ciphertext)\nRETURNING id, created_at, updated_at, owner_org::text, app_id, provider, status, config, secret_ref, secret_ciphertext\n",
  params: ["ownerOrg","appId","provider","status","config","secretRef","secretCiphertext","createdBy"],
  cardinality: "one",
  text: "INSERT INTO public.notification_provider_configs (\n  owner_org, app_id, provider, status, config, secret_ref, secret_ciphertext, created_by\n)\nVALUES (\n  $1::uuid,\n  $2,\n  $3,\n  $4,\n  $5::jsonb,\n  $6::text,\n  $7::text,\n  $8::uuid\n)\nON CONFLICT (app_id, provider)\nDO UPDATE SET\n  updated_at = now(),\n  status = EXCLUDED.status,\n  config = EXCLUDED.config,\n  secret_ref = EXCLUDED.secret_ref,\n  secret_ciphertext = COALESCE(EXCLUDED.secret_ciphertext, notification_provider_configs.secret_ciphertext)\nRETURNING id, created_at, updated_at, owner_org::text, app_id, provider, status, config, secret_ref, secret_ciphertext",
  order: ["ownerOrg","appId","provider","status","config","secretRef","secretCiphertext","createdBy"],
  marks: [[153,155],[165,167],[171,173],[177,179],[183,185],[196,198],[208,210],[220,222]],
  inputs: {"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"size":{"max":50},"label":"varchar"},"kind":"text","nullable":false},"provider":{"type":{"kind":"enum","type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"values":[{"value":"fcm"},{"value":"apns"}]},"kind":"text","nullable":false},"status":{"type":{"kind":"enum","type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"values":[{"value":"draft"},{"value":"configured"},{"value":"disabled"},{"value":"error"}]},"kind":"text","nullable":false},"config":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false},"secretRef":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"secretCiphertext":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"createdBy":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true}},
  columns: [["id","text"],["created_at","timestamptz"],["updated_at","timestamptz"],["owner_org","text"],["app_id","text"],["provider","text"],["status","text"],["config","json"],["secret_ref","text"],["secret_ciphertext","text"]],
  readers: { json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "created_at": v[1], "updated_at": v[2], "owner_org": v[3], "app_id": v[4], "provider": v[5], "status": v[6], "config": v[7], "secret_ref": v[8], "secret_ciphertext": v[9] }),
  jsonWriter: reylo.jsonWriter,
  source: "supabase/functions/_backend/public/queries/notifications/upsert_notification_provider_config.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{
  ownerOrg: string;
  appId: string;
  provider: "fcm" | "apns";
  status: "draft" | "configured" | "disabled" | "error";
  config: JsonInput;
  secretRef?: string | null;
  /** AES-GCM encrypted push credential material for hosted Capgo. Null when using worker env secret_ref (self-host). */
  secretCiphertext?: string | null;
  createdBy?: string | null;
}, {
  id: string;
  created_at: string;
  updated_at: string;
  owner_org: string;
  app_id: string;
  provider: "fcm" | "apns";
  status: "draft" | "configured" | "disabled" | "error";
  config: Json;
  secret_ref: string | null;
  /** AES-GCM encrypted push credential material for hosted Capgo. Null when using worker env secret_ref (self-host). */
  secret_ciphertext: string | null;
}, "one", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "app_id" | "config" | "created_at" | "id" | "owner_org" | "provider" | "status" | "updated_at"; table: "notification_provider_configs" };
  "23503": { constraint: "notification_provider_configs_app_id_fkey" | "notification_provider_configs_owner_org_app_id_fkey" | "notification_provider_configs_owner_org_fkey"; table: "apps" | "notification_provider_configs" | "orgs" };
  "23505": { constraint: "notification_provider_configs_app_provider_key" | "notification_provider_configs_pkey"; table: "notification_provider_configs" };
  "23514": { constraint: "notification_provider_configs_provider_check" | "notification_provider_configs_status_check"; table: "notification_provider_configs" };
}>> & {
  readonly source: string;
  readonly "~standard": upsertNotificationProviderConfig.StandardQuery;
};
export declare namespace upsertNotificationProviderConfig {
  type Params = {
    ownerOrg: string;
    appId: string;
    provider: "fcm" | "apns";
    status: "draft" | "configured" | "disabled" | "error";
    config: JsonInput;
    secretRef?: string | null;
    /** AES-GCM encrypted push credential material for hosted Capgo. Null when using worker env secret_ref (self-host). */
    secretCiphertext?: string | null;
    createdBy?: string | null;
  };
  type Row = {
    id: string;
    created_at: string;
    updated_at: string;
    owner_org: string;
    app_id: string;
    provider: "fcm" | "apns";
    status: "draft" | "configured" | "disabled" | "error";
    config: Json;
    secret_ref: string | null;
    /** AES-GCM encrypted push credential material for hosted Capgo. Null when using worker env secret_ref (self-host). */
    secret_ciphertext: string | null;
  };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "app_id" | "config" | "created_at" | "id" | "owner_org" | "provider" | "status" | "updated_at"; table: "notification_provider_configs" };
    "23503": { constraint: "notification_provider_configs_app_id_fkey" | "notification_provider_configs_owner_org_app_id_fkey" | "notification_provider_configs_owner_org_fkey"; table: "apps" | "notification_provider_configs" | "orgs" };
    "23505": { constraint: "notification_provider_configs_app_provider_key" | "notification_provider_configs_pkey"; table: "notification_provider_configs" };
    "23514": { constraint: "notification_provider_configs_provider_check" | "notification_provider_configs_status_check"; table: "notification_provider_configs" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "provider"; decode(value: string): "fcm" | "apns" }, { readonly name: "status"; decode(value: string): "draft" | "configured" | "disabled" | "error" }, { readonly name: "config"; decode(value: string): Json }, { readonly name: "secret_ref"; decode(value: string): string }, { readonly name: "secret_ciphertext"; decode(value: string): string }] } }
}
