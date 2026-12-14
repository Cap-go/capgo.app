// Written by `reylo generate typescript` from queries: edit the queries and run it again, never this file.
import * as reylo from "reylo/module";
import type { Query } from "reylo";

/**
 * ```sql
 * SELECT pg_advisory_xact_lock(hashtextextended(:lockKey, 0))
 * ```
 */
export const acquireIpRateLimitLock = reylo.definePostgresQuery({
  sql: "SELECT pg_advisory_xact_lock(hashtextextended(:lockKey, 0))\n",
  params: ["lockKey"],
  cardinality: "one",
  value: true,
  text: "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
  order: ["lockKey"],
  marks: [[46,48]],
  inputs: {"lockKey":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["pg_advisory_xact_lock","text"]],
  row: (v) => ({ "pg_advisory_xact_lock": v[0] }),
  source: "supabase/functions/_backend/mcp/queries/acquire_ip_rate_limit_lock.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ lockKey: string }, string | null, "one", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": acquireIpRateLimitLock.StandardQuery;
};
export declare namespace acquireIpRateLimitLock {
  type Params = { lockKey: string };
  type Row = string | null;
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "pg_advisory_xact_lock"; decode(value: string): string }] } }
}

/**
 * ```sql
 * UPDATE public.agent_identity_registrations
 * SET ip_hash = NULL
 * WHERE ip_hash IS NOT NULL
 *   AND created_at < now() - interval '1 day'
 * ```
 */
export const clearStaleAgentIdentityIpHashes = reylo.definePostgresQuery({
  sql: "UPDATE public.agent_identity_registrations\nSET ip_hash = NULL\nWHERE ip_hash IS NOT NULL\n  AND created_at < now() - interval '1 day'\n",
  params: [],
  cardinality: "none",
  text: "UPDATE public.agent_identity_registrations\nSET ip_hash = NULL\nWHERE ip_hash IS NOT NULL\n  AND created_at < now() - interval '1 day'",
  order: [],
  marks: [],
  inputs: {},
  columns: [],
  source: "supabase/functions/_backend/mcp/queries/clear_stale_agent_identity_ip_hashes.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<Record<never, never>, never, "none", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "claim_token_hash" | "created_at" | "encrypted_private_key" | "expires_at" | "id" | "login_hint" | "public_key" | "registration_type" | "status" | "user_code_attempts"; table: "agent_identity_registrations" };
  "23503": { constraint: "agent_identity_registrations_apikey_id_fkey" | "agent_identity_registrations_code_verified_by_fkey" | "agent_identity_registrations_user_id_fkey"; table: "agent_identity_registrations" | "apikeys" | "users" };
  "23505": { constraint: "agent_identity_registrations_claim_attempt_token_hash_idx" | "agent_identity_registrations_claim_token_hash_idx" | "agent_identity_registrations_pkey"; table: "agent_identity_registrations" };
  "23514": { constraint: "agent_identity_registrations_status_check" | "agent_identity_registrations_type_check"; table: "agent_identity_registrations" };
}>> & {
  readonly source: string;
  readonly "~standard": clearStaleAgentIdentityIpHashes.StandardQuery;
};
export declare namespace clearStaleAgentIdentityIpHashes {
  type Params = Record<never, never>;
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "claim_token_hash" | "created_at" | "encrypted_private_key" | "expires_at" | "id" | "login_hint" | "public_key" | "registration_type" | "status" | "user_code_attempts"; table: "agent_identity_registrations" };
    "23503": { constraint: "agent_identity_registrations_apikey_id_fkey" | "agent_identity_registrations_code_verified_by_fkey" | "agent_identity_registrations_user_id_fkey"; table: "agent_identity_registrations" | "apikeys" | "users" };
    "23505": { constraint: "agent_identity_registrations_claim_attempt_token_hash_idx" | "agent_identity_registrations_claim_token_hash_idx" | "agent_identity_registrations_pkey"; table: "agent_identity_registrations" };
    "23514": { constraint: "agent_identity_registrations_status_check" | "agent_identity_registrations_type_check"; table: "agent_identity_registrations" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * UPDATE public.mcp_oauth_requests r
 * SET status = 'exchanged',
 *     exchanged_at = now()
 * WHERE r.code_hash = :codeHash
 *   AND r.status = 'approved'
 *   AND r.code_expires_at > now()
 * RETURNING r.id, r.user_id, r.client_id, r.redirect_uri, r.code_challenge, r.encrypted_token, r.scope,
 *   (SELECT a.created_at FROM public.apikeys a WHERE a.id = r.apikey_id) AS apikey_created_at,
 *   (SELECT a.expires_at FROM public.apikeys a WHERE a.id = r.apikey_id) AS apikey_expires_at,
 *   (SELECT a.rbac_id FROM public.apikeys a WHERE a.id = r.apikey_id) AS apikey_rbac_id
 * ```
 */
export const consumeMcpOauthAuthorizationCode = reylo.definePostgresQuery({
  sql: "UPDATE public.mcp_oauth_requests r\nSET status = 'exchanged',\n    exchanged_at = now()\nWHERE r.code_hash = :codeHash\n  AND r.status = 'approved'\n  AND r.code_expires_at > now()\nRETURNING r.id, r.user_id, r.client_id, r.redirect_uri, r.code_challenge, r.encrypted_token, r.scope,\n  (SELECT a.created_at FROM public.apikeys a WHERE a.id = r.apikey_id) AS apikey_created_at,\n  (SELECT a.expires_at FROM public.apikeys a WHERE a.id = r.apikey_id) AS apikey_expires_at,\n  (SELECT a.rbac_id FROM public.apikeys a WHERE a.id = r.apikey_id) AS apikey_rbac_id\n",
  params: ["codeHash"],
  cardinality: "maybeOne",
  text: "UPDATE public.mcp_oauth_requests r\nSET status = 'exchanged',\n    exchanged_at = now()\nWHERE r.code_hash = $1\n  AND r.status = 'approved'\n  AND r.code_expires_at > now()\nRETURNING r.id, r.user_id, r.client_id, r.redirect_uri, r.code_challenge, r.encrypted_token, r.scope,\n  (SELECT a.created_at FROM public.apikeys a WHERE a.id = r.apikey_id) AS apikey_created_at,\n  (SELECT a.expires_at FROM public.apikeys a WHERE a.id = r.apikey_id) AS apikey_expires_at,\n  (SELECT a.rbac_id FROM public.apikeys a WHERE a.id = r.apikey_id) AS apikey_rbac_id",
  order: ["codeHash"],
  marks: [[106,108]],
  inputs: {"codeHash":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"],["user_id","text"],["client_id","text"],["redirect_uri","text"],["code_challenge","text"],["encrypted_token","text"],["scope","text"],["apikey_created_at","timestamptz"],["apikey_expires_at","timestamptz"],["apikey_rbac_id","text"]],
  readers: { timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "user_id": v[1], "client_id": v[2], "redirect_uri": v[3], "code_challenge": v[4], "encrypted_token": v[5], "scope": v[6], "apikey_created_at": v[7], "apikey_expires_at": v[8], "apikey_rbac_id": v[9] }),
  source: "supabase/functions/_backend/mcp/queries/consume_mcp_oauth_authorization_code.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ codeHash: string }, { id: string; user_id: string | null; client_id: string; redirect_uri: string; code_challenge: string; encrypted_token: string | null; scope: string | null; apikey_created_at: string | null; apikey_expires_at: string | null; apikey_rbac_id: string | null }, "maybeOne", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "client_id" | "client_name" | "code_challenge" | "created_at" | "expires_at" | "id" | "issuer" | "redirect_uri" | "status"; table: "mcp_oauth_requests" };
  "23503": { constraint: "mcp_oauth_requests_apikey_id_fkey" | "mcp_oauth_requests_user_id_fkey"; table: "apikeys" | "mcp_oauth_requests" | "users" };
  "23505": { constraint: "mcp_oauth_requests_code_hash_idx" | "mcp_oauth_requests_pkey" | "mcp_oauth_requests_refresh_token_hash_idx"; table: "mcp_oauth_requests" };
  "23514": { constraint: "mcp_oauth_requests_status_check"; table: "mcp_oauth_requests" };
}>> & {
  readonly source: string;
  readonly "~standard": consumeMcpOauthAuthorizationCode.StandardQuery;
};
export declare namespace consumeMcpOauthAuthorizationCode {
  type Params = { codeHash: string };
  type Row = { id: string; user_id: string | null; client_id: string; redirect_uri: string; code_challenge: string; encrypted_token: string | null; scope: string | null; apikey_created_at: string | null; apikey_expires_at: string | null; apikey_rbac_id: string | null };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "client_id" | "client_name" | "code_challenge" | "created_at" | "expires_at" | "id" | "issuer" | "redirect_uri" | "status"; table: "mcp_oauth_requests" };
    "23503": { constraint: "mcp_oauth_requests_apikey_id_fkey" | "mcp_oauth_requests_user_id_fkey"; table: "apikeys" | "mcp_oauth_requests" | "users" };
    "23505": { constraint: "mcp_oauth_requests_code_hash_idx" | "mcp_oauth_requests_pkey" | "mcp_oauth_requests_refresh_token_hash_idx"; table: "mcp_oauth_requests" };
    "23514": { constraint: "mcp_oauth_requests_status_check"; table: "mcp_oauth_requests" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "user_id"; decode(value: string): string }, { readonly name: "client_id"; decode(value: string): string }, { readonly name: "redirect_uri"; decode(value: string): string }, { readonly name: "code_challenge"; decode(value: string): string }, { readonly name: "encrypted_token"; decode(value: string): string }, { readonly name: "scope"; decode(value: string): string }, { readonly name: "apikey_created_at"; decode(value: string): string }, { readonly name: "apikey_expires_at"; decode(value: string): string }, { readonly name: "apikey_rbac_id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT count(*)::int AS count
 * FROM public.agent_identity_registrations
 * WHERE ip_hash = :ipHash
 *   AND created_at > now() - make_interval(secs => :windowSeconds)
 * ```
 */
export const countRecentAgentIdentityRegistrationsByIp = reylo.definePostgresQuery({
  sql: "SELECT count(*)::int AS count\nFROM public.agent_identity_registrations\nWHERE ip_hash = :ipHash\n  AND created_at > now() - make_interval(secs => :windowSeconds)\n",
  params: ["ipHash","windowSeconds"],
  cardinality: "one",
  readOnly: true,
  text: "SELECT count(*)::int AS count\nFROM public.agent_identity_registrations\nWHERE ip_hash = $1\n  AND created_at > now() - make_interval(secs => $2)",
  order: ["ipHash","windowSeconds"],
  marks: [[87,89],[139,141]],
  inputs: {"ipHash":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"windowSeconds":{"type":{"kind":"float","exponent_bits":11,"mantissa_bits":52,"infinity":true,"nan":true,"label":"float8"},"kind":"float","nullable":false}},
  columns: [["count","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "count": v[0] }),
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  source: "supabase/functions/_backend/mcp/queries/count_recent_agent_identity_registrations_by_ip.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ ipHash: string; windowSeconds: number }, { count: number }, "one", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": countRecentAgentIdentityRegistrationsByIp.StandardQuery;
};
export declare namespace countRecentAgentIdentityRegistrationsByIp {
  type Params = { ipHash: string; windowSeconds: number };
  type Row = { count: number };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "count"; decode(value: string): number }] } }
}

/**
 * ```sql
 * SELECT count(*)::int AS count
 * FROM public.mcp_oauth_clients
 * WHERE ip_hash = :ipHash
 *   AND created_at > now() - make_interval(secs => :windowSeconds)
 * ```
 */
export const countRecentMcpOauthClientsByIp = reylo.definePostgresQuery({
  sql: "SELECT count(*)::int AS count\nFROM public.mcp_oauth_clients\nWHERE ip_hash = :ipHash\n  AND created_at > now() - make_interval(secs => :windowSeconds)\n",
  params: ["ipHash","windowSeconds"],
  cardinality: "one",
  readOnly: true,
  text: "SELECT count(*)::int AS count\nFROM public.mcp_oauth_clients\nWHERE ip_hash = $1\n  AND created_at > now() - make_interval(secs => $2)",
  order: ["ipHash","windowSeconds"],
  marks: [[76,78],[128,130]],
  inputs: {"ipHash":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"windowSeconds":{"type":{"kind":"float","exponent_bits":11,"mantissa_bits":52,"infinity":true,"nan":true,"label":"float8"},"kind":"float","nullable":false}},
  columns: [["count","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "count": v[0] }),
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  source: "supabase/functions/_backend/mcp/queries/count_recent_mcp_oauth_clients_by_ip.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ ipHash: string; windowSeconds: number }, { count: number }, "one", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": countRecentMcpOauthClientsByIp.StandardQuery;
};
export declare namespace countRecentMcpOauthClientsByIp {
  type Params = { ipHash: string; windowSeconds: number };
  type Row = { count: number };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "count"; decode(value: string): number }] } }
}

/**
 * ```sql
 * SELECT count(*)::int AS count
 * FROM public.mcp_oauth_requests
 * WHERE ip_hash = :ipHash
 *   AND created_at > now() - make_interval(secs => :windowSeconds)
 * ```
 */
export const countRecentMcpOauthRequestsByIp = reylo.definePostgresQuery({
  sql: "SELECT count(*)::int AS count\nFROM public.mcp_oauth_requests\nWHERE ip_hash = :ipHash\n  AND created_at > now() - make_interval(secs => :windowSeconds)\n",
  params: ["ipHash","windowSeconds"],
  cardinality: "one",
  readOnly: true,
  text: "SELECT count(*)::int AS count\nFROM public.mcp_oauth_requests\nWHERE ip_hash = $1\n  AND created_at > now() - make_interval(secs => $2)",
  order: ["ipHash","windowSeconds"],
  marks: [[77,79],[129,131]],
  inputs: {"ipHash":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"windowSeconds":{"type":{"kind":"float","exponent_bits":11,"mantissa_bits":52,"infinity":true,"nan":true,"label":"float8"},"kind":"float","nullable":false}},
  columns: [["count","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "count": v[0] }),
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  source: "supabase/functions/_backend/mcp/queries/count_recent_mcp_oauth_requests_by_ip.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ ipHash: string; windowSeconds: number }, { count: number }, "one", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": countRecentMcpOauthRequestsByIp.StandardQuery;
};
export declare namespace countRecentMcpOauthRequestsByIp {
  type Params = { ipHash: string; windowSeconds: number };
  type Row = { count: number };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "count"; decode(value: string): number }] } }
}

/**
 * ```sql
 * DELETE FROM public.apikeys
 * WHERE id = :apikeyId
 * ```
 */
export const deleteApikeyById = reylo.definePostgresQuery({
  sql: "DELETE FROM public.apikeys\nWHERE id = :apikeyId\n",
  params: ["apikeyId"],
  cardinality: "none",
  text: "DELETE FROM public.apikeys\nWHERE id = $1",
  order: ["apikeyId"],
  marks: [[38,40]],
  inputs: {"apikeyId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/mcp/queries/delete_apikey_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ apikeyId: number | bigint | string }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": deleteApikeyById.StandardQuery;
};
export declare namespace deleteApikeyById {
  type Params = { apikeyId: number | bigint | string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * DELETE FROM public.apikeys
 * WHERE id IN (
 *   SELECT apikey_id
 *   FROM public.agent_identity_registrations
 *   WHERE status = 'approved'
 *     AND apikey_id IS NOT NULL
 *     AND expires_at < now() - interval '1 day'
 * )
 * ```
 */
export const deleteExpiredAgentIdentityApikeys = reylo.definePostgresQuery({
  sql: "DELETE FROM public.apikeys\nWHERE id IN (\n  SELECT apikey_id\n  FROM public.agent_identity_registrations\n  WHERE status = 'approved'\n    AND apikey_id IS NOT NULL\n    AND expires_at < now() - interval '1 day'\n)\n",
  params: [],
  cardinality: "none",
  text: "DELETE FROM public.apikeys\nWHERE id IN (\n  SELECT apikey_id\n  FROM public.agent_identity_registrations\n  WHERE status = 'approved'\n    AND apikey_id IS NOT NULL\n    AND expires_at < now() - interval '1 day'\n)",
  order: [],
  marks: [],
  inputs: {},
  columns: [],
  source: "supabase/functions/_backend/mcp/queries/delete_expired_agent_identity_apikeys.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<Record<never, never>, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": deleteExpiredAgentIdentityApikeys.StandardQuery;
};
export declare namespace deleteExpiredAgentIdentityApikeys {
  type Params = Record<never, never>;
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * DELETE FROM public.agent_identity_registrations
 * WHERE status <> 'exchanged'
 *   AND expires_at < now() - interval '1 day'
 * ```
 */
export const deleteExpiredAgentIdentityRegistrations = reylo.definePostgresQuery({
  sql: "DELETE FROM public.agent_identity_registrations\nWHERE status <> 'exchanged'\n  AND expires_at < now() - interval '1 day'\n",
  params: [],
  cardinality: "none",
  text: "DELETE FROM public.agent_identity_registrations\nWHERE status <> 'exchanged'\n  AND expires_at < now() - interval '1 day'",
  order: [],
  marks: [],
  inputs: {},
  columns: [],
  source: "supabase/functions/_backend/mcp/queries/delete_expired_agent_identity_registrations.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<Record<never, never>, never, "none", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "claim_token_hash" | "created_at" | "encrypted_private_key" | "expires_at" | "id" | "login_hint" | "public_key" | "registration_type" | "status" | "user_code_attempts"; table: "agent_identity_registrations" };
  "23503": { constraint: "agent_identity_registrations_apikey_id_fkey" | "agent_identity_registrations_code_verified_by_fkey" | "agent_identity_registrations_user_id_fkey"; table: "agent_identity_registrations" | "apikeys" | "users" };
  "23505": { constraint: "agent_identity_registrations_claim_attempt_token_hash_idx" | "agent_identity_registrations_claim_token_hash_idx" | "agent_identity_registrations_pkey"; table: "agent_identity_registrations" };
  "23514": { constraint: "agent_identity_registrations_status_check" | "agent_identity_registrations_type_check"; table: "agent_identity_registrations" };
}>> & {
  readonly source: string;
  readonly "~standard": deleteExpiredAgentIdentityRegistrations.StandardQuery;
};
export declare namespace deleteExpiredAgentIdentityRegistrations {
  type Params = Record<never, never>;
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "claim_token_hash" | "created_at" | "encrypted_private_key" | "expires_at" | "id" | "login_hint" | "public_key" | "registration_type" | "status" | "user_code_attempts"; table: "agent_identity_registrations" };
    "23503": { constraint: "agent_identity_registrations_apikey_id_fkey" | "agent_identity_registrations_code_verified_by_fkey" | "agent_identity_registrations_user_id_fkey"; table: "agent_identity_registrations" | "apikeys" | "users" };
    "23505": { constraint: "agent_identity_registrations_claim_attempt_token_hash_idx" | "agent_identity_registrations_claim_token_hash_idx" | "agent_identity_registrations_pkey"; table: "agent_identity_registrations" };
    "23514": { constraint: "agent_identity_registrations_status_check" | "agent_identity_registrations_type_check"; table: "agent_identity_registrations" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * DELETE FROM public.mcp_oauth_requests
 * WHERE status <> 'exchanged'
 *   AND expires_at < now() - interval '1 day'
 * ```
 */
export const deleteExpiredMcpOauthRequests = reylo.definePostgresQuery({
  sql: "DELETE FROM public.mcp_oauth_requests\nWHERE status <> 'exchanged'\n  AND expires_at < now() - interval '1 day'\n",
  params: [],
  cardinality: "none",
  text: "DELETE FROM public.mcp_oauth_requests\nWHERE status <> 'exchanged'\n  AND expires_at < now() - interval '1 day'",
  order: [],
  marks: [],
  inputs: {},
  columns: [],
  source: "supabase/functions/_backend/mcp/queries/delete_expired_mcp_oauth_requests.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<Record<never, never>, never, "none", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "client_id" | "client_name" | "code_challenge" | "created_at" | "expires_at" | "id" | "issuer" | "redirect_uri" | "status"; table: "mcp_oauth_requests" };
  "23503": { constraint: "mcp_oauth_requests_apikey_id_fkey" | "mcp_oauth_requests_user_id_fkey"; table: "apikeys" | "mcp_oauth_requests" | "users" };
  "23505": { constraint: "mcp_oauth_requests_code_hash_idx" | "mcp_oauth_requests_pkey" | "mcp_oauth_requests_refresh_token_hash_idx"; table: "mcp_oauth_requests" };
  "23514": { constraint: "mcp_oauth_requests_status_check"; table: "mcp_oauth_requests" };
}>> & {
  readonly source: string;
  readonly "~standard": deleteExpiredMcpOauthRequests.StandardQuery;
};
export declare namespace deleteExpiredMcpOauthRequests {
  type Params = Record<never, never>;
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "client_id" | "client_name" | "code_challenge" | "created_at" | "expires_at" | "id" | "issuer" | "redirect_uri" | "status"; table: "mcp_oauth_requests" };
    "23503": { constraint: "mcp_oauth_requests_apikey_id_fkey" | "mcp_oauth_requests_user_id_fkey"; table: "apikeys" | "mcp_oauth_requests" | "users" };
    "23505": { constraint: "mcp_oauth_requests_code_hash_idx" | "mcp_oauth_requests_pkey" | "mcp_oauth_requests_refresh_token_hash_idx"; table: "mcp_oauth_requests" };
    "23514": { constraint: "mcp_oauth_requests_status_check"; table: "mcp_oauth_requests" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * DELETE FROM public.apikeys a
 * WHERE (a.key = :token OR a.key_hash = :tokenHash)
 *   AND (
 *     EXISTS (SELECT 1 FROM public.mcp_oauth_requests r WHERE r.apikey_id = a.id)
 *     OR EXISTS (SELECT 1 FROM public.agent_identity_registrations g WHERE g.apikey_id = a.id)
 *   )
 * ```
 */
export const deleteMcpOrAgentApikeyByToken = reylo.definePostgresQuery({
  sql: "DELETE FROM public.apikeys a\nWHERE (a.key = :token OR a.key_hash = :tokenHash)\n  AND (\n    EXISTS (SELECT 1 FROM public.mcp_oauth_requests r WHERE r.apikey_id = a.id)\n    OR EXISTS (SELECT 1 FROM public.agent_identity_registrations g WHERE g.apikey_id = a.id)\n  )\n",
  params: ["token","tokenHash"],
  cardinality: "none",
  text: "DELETE FROM public.apikeys a\nWHERE (a.key = $1 OR a.key_hash = $2)\n  AND (\n    EXISTS (SELECT 1 FROM public.mcp_oauth_requests r WHERE r.apikey_id = a.id)\n    OR EXISTS (SELECT 1 FROM public.agent_identity_registrations g WHERE g.apikey_id = a.id)\n  )",
  order: ["token","tokenHash"],
  marks: [[44,46],[63,65]],
  inputs: {"token":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"tokenHash":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/mcp/queries/delete_mcp_or_agent_apikey_by_token.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ token: string; tokenHash: string }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": deleteMcpOrAgentApikeyByToken.StandardQuery;
};
export declare namespace deleteMcpOrAgentApikeyByToken {
  type Params = { token: string; tokenHash: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * DELETE FROM public.mcp_oauth_clients
 * WHERE last_used_at IS NULL
 *   AND created_at < now() - interval '7 days'
 * ```
 */
export const deleteUnusedMcpOauthClients = reylo.definePostgresQuery({
  sql: "DELETE FROM public.mcp_oauth_clients\nWHERE last_used_at IS NULL\n  AND created_at < now() - interval '7 days'\n",
  params: [],
  cardinality: "none",
  text: "DELETE FROM public.mcp_oauth_clients\nWHERE last_used_at IS NULL\n  AND created_at < now() - interval '7 days'",
  order: [],
  marks: [],
  inputs: {},
  columns: [],
  source: "supabase/functions/_backend/mcp/queries/delete_unused_mcp_oauth_clients.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<Record<never, never>, never, "none", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "client_id" | "client_name" | "created_at" | "redirect_uris"; table: "mcp_oauth_clients" };
  "23505": { constraint: "mcp_oauth_clients_pkey"; table: "mcp_oauth_clients" };
  "23514": { constraint: "mcp_oauth_clients_redirect_uris_not_empty"; table: "mcp_oauth_clients" };
}>> & {
  readonly source: string;
  readonly "~standard": deleteUnusedMcpOauthClients.StandardQuery;
};
export declare namespace deleteUnusedMcpOauthClients {
  type Params = Record<never, never>;
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "client_id" | "client_name" | "created_at" | "redirect_uris"; table: "mcp_oauth_clients" };
    "23505": { constraint: "mcp_oauth_clients_pkey"; table: "mcp_oauth_clients" };
    "23514": { constraint: "mcp_oauth_clients_redirect_uris_not_empty"; table: "mcp_oauth_clients" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * WITH target AS (
 *   SELECT id, encrypted_token, encrypted_private_key, apikey_id
 *   FROM public.agent_identity_registrations
 *   WHERE claim_token_hash = :claimTokenHash
 *     AND status = 'approved'
 *     AND expires_at > now()
 *   FOR UPDATE
 * )
 * UPDATE public.agent_identity_registrations r
 * SET status = 'exchanged',
 *     exchanged_at = now(),
 *     encrypted_token = NULL,
 *     encrypted_private_key = '',
 *     login_hint = ''
 * FROM target
 * WHERE r.id = target.id
 * RETURNING r.id,
 *   target.encrypted_token,
 *   target.encrypted_private_key,
 *   (SELECT a.expires_at FROM public.apikeys a WHERE a.id = target.apikey_id) AS apikey_expires_at
 * ```
 */
export const exchangeApprovedAgentIdentityRegistration = reylo.definePostgresQuery({
  sql: "WITH target AS (\n  SELECT id, encrypted_token, encrypted_private_key, apikey_id\n  FROM public.agent_identity_registrations\n  WHERE claim_token_hash = :claimTokenHash\n    AND status = 'approved'\n    AND expires_at > now()\n  FOR UPDATE\n)\nUPDATE public.agent_identity_registrations r\nSET status = 'exchanged',\n    exchanged_at = now(),\n    encrypted_token = NULL,\n    encrypted_private_key = '',\n    login_hint = ''\nFROM target\nWHERE r.id = target.id\nRETURNING r.id,\n  target.encrypted_token,\n  target.encrypted_private_key,\n  (SELECT a.expires_at FROM public.apikeys a WHERE a.id = target.apikey_id) AS apikey_expires_at\n",
  params: ["claimTokenHash"],
  cardinality: "maybeOne",
  text: "WITH target AS (\n  SELECT id, encrypted_token, encrypted_private_key, apikey_id\n  FROM public.agent_identity_registrations\n  WHERE claim_token_hash = $1\n    AND status = 'approved'\n    AND expires_at > now()\n  FOR UPDATE\n)\nUPDATE public.agent_identity_registrations r\nSET status = 'exchanged',\n    exchanged_at = now(),\n    encrypted_token = NULL,\n    encrypted_private_key = '',\n    login_hint = ''\nFROM target\nWHERE r.id = target.id\nRETURNING r.id,\n  target.encrypted_token,\n  target.encrypted_private_key,\n  (SELECT a.expires_at FROM public.apikeys a WHERE a.id = target.apikey_id) AS apikey_expires_at",
  order: ["claimTokenHash"],
  marks: [[150,152]],
  inputs: {"claimTokenHash":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"],["encrypted_token","text"],["encrypted_private_key","text"],["apikey_expires_at","timestamptz"]],
  readers: { timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "encrypted_token": v[1], "encrypted_private_key": v[2], "apikey_expires_at": v[3] }),
  source: "supabase/functions/_backend/mcp/queries/exchange_approved_agent_identity_registration.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ claimTokenHash: string }, { id: string; encrypted_token: string | null; encrypted_private_key: string; apikey_expires_at: string | null }, "maybeOne", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "claim_token_hash" | "created_at" | "encrypted_private_key" | "expires_at" | "id" | "login_hint" | "public_key" | "registration_type" | "status" | "user_code_attempts"; table: "agent_identity_registrations" };
  "23503": { constraint: "agent_identity_registrations_apikey_id_fkey" | "agent_identity_registrations_code_verified_by_fkey" | "agent_identity_registrations_user_id_fkey"; table: "agent_identity_registrations" | "apikeys" | "users" };
  "23505": { constraint: "agent_identity_registrations_claim_attempt_token_hash_idx" | "agent_identity_registrations_claim_token_hash_idx" | "agent_identity_registrations_pkey"; table: "agent_identity_registrations" };
  "23514": { constraint: "agent_identity_registrations_status_check" | "agent_identity_registrations_type_check"; table: "agent_identity_registrations" };
}>> & {
  readonly source: string;
  readonly "~standard": exchangeApprovedAgentIdentityRegistration.StandardQuery;
};
export declare namespace exchangeApprovedAgentIdentityRegistration {
  type Params = { claimTokenHash: string };
  type Row = { id: string; encrypted_token: string | null; encrypted_private_key: string; apikey_expires_at: string | null };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "claim_token_hash" | "created_at" | "encrypted_private_key" | "expires_at" | "id" | "login_hint" | "public_key" | "registration_type" | "status" | "user_code_attempts"; table: "agent_identity_registrations" };
    "23503": { constraint: "agent_identity_registrations_apikey_id_fkey" | "agent_identity_registrations_code_verified_by_fkey" | "agent_identity_registrations_user_id_fkey"; table: "agent_identity_registrations" | "apikeys" | "users" };
    "23505": { constraint: "agent_identity_registrations_claim_attempt_token_hash_idx" | "agent_identity_registrations_claim_token_hash_idx" | "agent_identity_registrations_pkey"; table: "agent_identity_registrations" };
    "23514": { constraint: "agent_identity_registrations_status_check" | "agent_identity_registrations_type_check"; table: "agent_identity_registrations" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "encrypted_token"; decode(value: string): string }, { readonly name: "encrypted_private_key"; decode(value: string): string }, { readonly name: "apikey_expires_at"; decode(value: string): string }] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT :lifetimeSeconds::integer AS lifetime_seconds
 * )
 * UPDATE public.apikeys a
 * SET expires_at = now() + make_interval(secs => LEAST(input.lifetime_seconds, COALESCE((
 *   SELECT min(o.max_apikey_expiration_days) * 86400
 *   FROM public.role_bindings rb
 *   JOIN public.orgs o ON o.id = rb.org_id
 *   WHERE rb.principal_type = public.rbac_principal_apikey()
 *     AND rb.principal_id = a.rbac_id
 * ), input.lifetime_seconds)))
 * FROM input
 * WHERE a.id = :apikeyId
 *   AND a.expires_at IS NOT NULL
 *   AND a.expires_at + make_interval(secs => :graceSeconds) > now()
 * RETURNING a.expires_at
 * ```
 */
export const extendMcpOauthApikeyExpiry = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :lifetimeSeconds::integer AS lifetime_seconds\n)\nUPDATE public.apikeys a\nSET expires_at = now() + make_interval(secs => LEAST(input.lifetime_seconds, COALESCE((\n  SELECT min(o.max_apikey_expiration_days) * 86400\n  FROM public.role_bindings rb\n  JOIN public.orgs o ON o.id = rb.org_id\n  WHERE rb.principal_type = public.rbac_principal_apikey()\n    AND rb.principal_id = a.rbac_id\n), input.lifetime_seconds)))\nFROM input\nWHERE a.id = :apikeyId\n  AND a.expires_at IS NOT NULL\n  AND a.expires_at + make_interval(secs => :graceSeconds) > now()\nRETURNING a.expires_at\n",
  params: ["lifetimeSeconds","apikeyId","graceSeconds"],
  cardinality: "maybeOne",
  text: "WITH input AS (\n  SELECT $1::integer AS lifetime_seconds\n)\nUPDATE public.apikeys a\nSET expires_at = now() + make_interval(secs => LEAST(input.lifetime_seconds, COALESCE((\n  SELECT min(o.max_apikey_expiration_days) * 86400\n  FROM public.role_bindings rb\n  JOIN public.orgs o ON o.id = rb.org_id\n  WHERE rb.principal_type = public.rbac_principal_apikey()\n    AND rb.principal_id = a.rbac_id\n), input.lifetime_seconds)))\nFROM input\nWHERE a.id = $2\n  AND a.expires_at IS NOT NULL\n  AND a.expires_at + make_interval(secs => $3) > now()\nRETURNING a.expires_at",
  order: ["lifetimeSeconds","apikeyId","graceSeconds"],
  marks: [[25,27],[442,444],[519,521]],
  inputs: {"lifetimeSeconds":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false},"apikeyId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"graceSeconds":{"type":{"kind":"float","exponent_bits":11,"mantissa_bits":52,"infinity":true,"nan":true,"label":"float8"},"kind":"float","nullable":false}},
  columns: [["expires_at","timestamptz"]],
  readers: { timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "expires_at": v[0] }),
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  source: "supabase/functions/_backend/mcp/queries/extend_mcp_oauth_apikey_expiry.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ lifetimeSeconds: number; apikeyId: number | bigint | string; graceSeconds: number }, {
  /** When this API key expires. NULL means never expires. */
  expires_at: string | null;
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": extendMcpOauthApikeyExpiry.StandardQuery;
};
export declare namespace extendMcpOauthApikeyExpiry {
  type Params = { lifetimeSeconds: number; apikeyId: number | bigint | string; graceSeconds: number };
  type Row = {
    /** When this API key expires. NULL means never expires. */
    expires_at: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "expires_at"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id, status, login_hint, COALESCE(expires_at <= now(), true) AS expired
 * FROM public.agent_identity_registrations
 * WHERE claim_token_hash = :claimTokenHash
 * ```
 */
export const getAgentIdentityRegistrationByClaimTokenHash = reylo.definePostgresQuery({
  sql: "SELECT id, status, login_hint, COALESCE(expires_at <= now(), true) AS expired\nFROM public.agent_identity_registrations\nWHERE claim_token_hash = :claimTokenHash\n",
  params: ["claimTokenHash"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT id, status, login_hint, COALESCE(expires_at <= now(), true) AS expired\nFROM public.agent_identity_registrations\nWHERE claim_token_hash = $1",
  order: ["claimTokenHash"],
  marks: [[144,146]],
  inputs: {"claimTokenHash":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"],["status","text"],["login_hint","text"],["expired","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "id": v[0], "status": v[1], "login_hint": v[2], "expired": v[3] }),
  source: "supabase/functions/_backend/mcp/queries/get_agent_identity_registration_by_claim_token_hash.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ claimTokenHash: string }, { id: string; status: "pending" | "approved" | "denied" | "exchanged"; login_hint: string; expired: boolean }, "maybeOne", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": getAgentIdentityRegistrationByClaimTokenHash.StandardQuery;
};
export declare namespace getAgentIdentityRegistrationByClaimTokenHash {
  type Params = { claimTokenHash: string };
  type Row = { id: string; status: "pending" | "approved" | "denied" | "exchanged"; login_hint: string; expired: boolean };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "status"; decode(value: string): "pending" | "approved" | "denied" | "exchanged" }, { readonly name: "login_hint"; decode(value: string): string }, { readonly name: "expired"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT client_id, client_name, client_uri, logo_uri, redirect_uris
 * FROM public.mcp_oauth_clients
 * WHERE client_id = :clientId
 * ```
 */
export const getMcpOauthClientById = reylo.definePostgresQuery({
  sql: "SELECT client_id, client_name, client_uri, logo_uri, redirect_uris\nFROM public.mcp_oauth_clients\nWHERE client_id = :clientId\n",
  params: ["clientId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT client_id, client_name, client_uri, logo_uri, redirect_uris\nFROM public.mcp_oauth_clients\nWHERE client_id = $1",
  order: ["clientId"],
  marks: [[115,117]],
  inputs: {"clientId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["client_id","text"],["client_name","text"],["client_uri","text"],["logo_uri","text"],["redirect_uris","text[]"]],
  row: (v) => ({ "client_id": v[0], "client_name": v[1], "client_uri": v[2], "logo_uri": v[3], "redirect_uris": v[4] }),
  dimensions: reylo.arrayDimensions,
  source: "supabase/functions/_backend/mcp/queries/get_mcp_oauth_client_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ clientId: string }, { client_id: string; client_name: string; client_uri: string | null; logo_uri: string | null; redirect_uris: (string | null)[] }, "maybeOne", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": getMcpOauthClientById.StandardQuery;
};
export declare namespace getMcpOauthClientById {
  type Params = { clientId: string };
  type Row = { client_id: string; client_name: string; client_uri: string | null; logo_uri: string | null; redirect_uris: (string | null)[] };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "client_id"; decode(value: string): string }, { readonly name: "client_name"; decode(value: string): string }, { readonly name: "client_uri"; decode(value: string): string }, { readonly name: "logo_uri"; decode(value: string): string }, { readonly name: "redirect_uris"; decode(value: string): (string | null)[] }] } }
}

/**
 * ```sql
 * SELECT client_name
 * FROM public.mcp_oauth_requests
 * WHERE apikey_id = :apikeyId
 * ORDER BY created_at DESC
 * LIMIT 1
 * ```
 */
export const getMcpOauthClientNameByApikey = reylo.definePostgresQuery({
  sql: "SELECT client_name\nFROM public.mcp_oauth_requests\nWHERE apikey_id = :apikeyId\nORDER BY created_at DESC\nLIMIT 1\n",
  params: ["apikeyId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT client_name\nFROM public.mcp_oauth_requests\nWHERE apikey_id = $1\nORDER BY created_at DESC\nLIMIT 1",
  order: ["apikeyId"],
  marks: [[68,70]],
  inputs: {"apikeyId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["client_name","text"]],
  row: (v) => ({ "client_name": v[0] }),
  source: "supabase/functions/_backend/mcp/queries/get_mcp_oauth_client_name_by_apikey.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ apikeyId: number | bigint | string }, { client_name: string }, "maybeOne", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": getMcpOauthClientNameByApikey.StandardQuery;
};
export declare namespace getMcpOauthClientNameByApikey {
  type Params = { apikeyId: number | bigint | string };
  type Row = { client_name: string };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "client_name"; decode(value: string): string }] } }
}

/**
 * ```sql
 * INSERT INTO public.agent_identity_registrations
 *   (login_hint, claim_token_hash, public_key, encrypted_private_key, claim_attempt_token_hash, user_code_hash,
 *    user_code_expires_at, ip_hash, expires_at)
 * VALUES (
 *   :loginHint,
 *   :claimTokenHash,
 *   :publicKey,
 *   :encryptedPrivateKey,
 *   :claimAttemptTokenHash,
 *   :userCodeHash,
 *   now() + make_interval(secs => :userCodeTtlSeconds),
 *   :ipHash,
 *   now() + make_interval(secs => :registrationTtlSeconds)
 * )
 * RETURNING id, expires_at
 * ```
 */
export const insertAgentIdentityRegistration = reylo.definePostgresQuery({
  sql: "INSERT INTO public.agent_identity_registrations\n  (login_hint, claim_token_hash, public_key, encrypted_private_key, claim_attempt_token_hash, user_code_hash,\n   user_code_expires_at, ip_hash, expires_at)\nVALUES (\n  :loginHint,\n  :claimTokenHash,\n  :publicKey,\n  :encryptedPrivateKey,\n  :claimAttemptTokenHash,\n  :userCodeHash,\n  now() + make_interval(secs => :userCodeTtlSeconds),\n  :ipHash,\n  now() + make_interval(secs => :registrationTtlSeconds)\n)\nRETURNING id, expires_at\n",
  params: ["loginHint","claimTokenHash","publicKey","encryptedPrivateKey","claimAttemptTokenHash","userCodeHash","userCodeTtlSeconds","ipHash","registrationTtlSeconds"],
  cardinality: "one",
  text: "INSERT INTO public.agent_identity_registrations\n  (login_hint, claim_token_hash, public_key, encrypted_private_key, claim_attempt_token_hash, user_code_hash,\n   user_code_expires_at, ip_hash, expires_at)\nVALUES (\n  $1,\n  $2,\n  $3,\n  $4,\n  $5,\n  $6,\n  now() + make_interval(secs => $7),\n  $8,\n  now() + make_interval(secs => $9)\n)\nRETURNING id, expires_at",
  order: ["loginHint","claimTokenHash","publicKey","encryptedPrivateKey","claimAttemptTokenHash","userCodeHash","userCodeTtlSeconds","ipHash","registrationTtlSeconds"],
  marks: [[215,217],[221,223],[227,229],[233,235],[239,241],[245,247],[281,283],[288,290],[324,326]],
  inputs: {"loginHint":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"claimTokenHash":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"publicKey":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"encryptedPrivateKey":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"claimAttemptTokenHash":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"userCodeHash":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"userCodeTtlSeconds":{"type":{"kind":"float","exponent_bits":11,"mantissa_bits":52,"infinity":true,"nan":true,"label":"float8"},"kind":"float","nullable":false},"ipHash":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"registrationTtlSeconds":{"type":{"kind":"float","exponent_bits":11,"mantissa_bits":52,"infinity":true,"nan":true,"label":"float8"},"kind":"float","nullable":false}},
  columns: [["id","text"],["expires_at","timestamptz"]],
  readers: { timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "expires_at": v[1] }),
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  source: "supabase/functions/_backend/mcp/queries/insert_agent_identity_registration.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ loginHint: string; claimTokenHash: string; publicKey: string; encryptedPrivateKey: string; claimAttemptTokenHash?: string | null; userCodeHash?: string | null; userCodeTtlSeconds: number; ipHash?: string | null; registrationTtlSeconds: number }, { id: string; expires_at: string }, "one", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "claim_token_hash" | "created_at" | "encrypted_private_key" | "expires_at" | "id" | "login_hint" | "public_key" | "registration_type" | "status" | "user_code_attempts"; table: "agent_identity_registrations" };
  "23503": { constraint: "agent_identity_registrations_apikey_id_fkey" | "agent_identity_registrations_code_verified_by_fkey" | "agent_identity_registrations_user_id_fkey"; table: "agent_identity_registrations" | "apikeys" | "users" };
  "23505": { constraint: "agent_identity_registrations_claim_attempt_token_hash_idx" | "agent_identity_registrations_claim_token_hash_idx" | "agent_identity_registrations_pkey"; table: "agent_identity_registrations" };
  "23514": { constraint: "agent_identity_registrations_status_check" | "agent_identity_registrations_type_check"; table: "agent_identity_registrations" };
}>> & {
  readonly source: string;
  readonly "~standard": insertAgentIdentityRegistration.StandardQuery;
};
export declare namespace insertAgentIdentityRegistration {
  type Params = { loginHint: string; claimTokenHash: string; publicKey: string; encryptedPrivateKey: string; claimAttemptTokenHash?: string | null; userCodeHash?: string | null; userCodeTtlSeconds: number; ipHash?: string | null; registrationTtlSeconds: number };
  type Row = { id: string; expires_at: string };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "claim_token_hash" | "created_at" | "encrypted_private_key" | "expires_at" | "id" | "login_hint" | "public_key" | "registration_type" | "status" | "user_code_attempts"; table: "agent_identity_registrations" };
    "23503": { constraint: "agent_identity_registrations_apikey_id_fkey" | "agent_identity_registrations_code_verified_by_fkey" | "agent_identity_registrations_user_id_fkey"; table: "agent_identity_registrations" | "apikeys" | "users" };
    "23505": { constraint: "agent_identity_registrations_claim_attempt_token_hash_idx" | "agent_identity_registrations_claim_token_hash_idx" | "agent_identity_registrations_pkey"; table: "agent_identity_registrations" };
    "23514": { constraint: "agent_identity_registrations_status_check" | "agent_identity_registrations_type_check"; table: "agent_identity_registrations" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "expires_at"; decode(value: string): string }] } }
}

/**
 * ```sql
 * INSERT INTO public.mcp_oauth_clients (client_id, client_name, client_uri, logo_uri, redirect_uris, ip_hash)
 * VALUES (:clientId, :clientName, :clientUri, :logoUri, :redirectUris::text[], :ipHash)
 * RETURNING created_at
 * ```
 */
export const insertMcpOauthClient = reylo.definePostgresQuery({
  sql: "INSERT INTO public.mcp_oauth_clients (client_id, client_name, client_uri, logo_uri, redirect_uris, ip_hash)\nVALUES (:clientId, :clientName, :clientUri, :logoUri, :redirectUris::text[], :ipHash)\nRETURNING created_at\n",
  params: ["clientId","clientName","clientUri","logoUri","redirectUris","ipHash"],
  cardinality: "one",
  text: "INSERT INTO public.mcp_oauth_clients (client_id, client_name, client_uri, logo_uri, redirect_uris, ip_hash)\nVALUES ($1, $2, $3, $4, $5::text[], $6)\nRETURNING created_at",
  order: ["clientId","clientName","clientUri","logoUri","redirectUris","ipHash"],
  marks: [[116,118],[120,122],[124,126],[128,130],[132,134],[144,146]],
  inputs: {"clientId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"clientName":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"clientUri":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"logoUri":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"redirectUris":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"ipHash":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true}},
  columns: [["created_at","timestamptz"]],
  readers: { timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "created_at": v[0] }),
  source: "supabase/functions/_backend/mcp/queries/insert_mcp_oauth_client.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ clientId: string; clientName: string; clientUri?: string | null; logoUri?: string | null; redirectUris: string[]; ipHash?: string | null }, { created_at: string }, "one", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "client_id" | "client_name" | "created_at" | "redirect_uris"; table: "mcp_oauth_clients" };
  "23505": { constraint: "mcp_oauth_clients_pkey"; table: "mcp_oauth_clients" };
  "23514": { constraint: "mcp_oauth_clients_redirect_uris_not_empty"; table: "mcp_oauth_clients" };
}>> & {
  readonly source: string;
  readonly "~standard": insertMcpOauthClient.StandardQuery;
};
export declare namespace insertMcpOauthClient {
  type Params = { clientId: string; clientName: string; clientUri?: string | null; logoUri?: string | null; redirectUris: string[]; ipHash?: string | null };
  type Row = { created_at: string };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "client_id" | "client_name" | "created_at" | "redirect_uris"; table: "mcp_oauth_clients" };
    "23505": { constraint: "mcp_oauth_clients_pkey"; table: "mcp_oauth_clients" };
    "23514": { constraint: "mcp_oauth_clients_redirect_uris_not_empty"; table: "mcp_oauth_clients" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "created_at"; decode(value: string): string }] } }
}

/**
 * ```sql
 * INSERT INTO public.mcp_oauth_requests (client_id, client_name, redirect_uri, state, scope, resource, code_challenge, issuer, ip_hash, expires_at)
 * VALUES (:clientId, :clientName, :redirectUri, :state, :scope, :resource, :codeChallenge, :issuer, :ipHash, now() + make_interval(secs => :ttlSeconds))
 * RETURNING id
 * ```
 */
export const insertMcpOauthRequest = reylo.definePostgresQuery({
  sql: "INSERT INTO public.mcp_oauth_requests (client_id, client_name, redirect_uri, state, scope, resource, code_challenge, issuer, ip_hash, expires_at)\nVALUES (:clientId, :clientName, :redirectUri, :state, :scope, :resource, :codeChallenge, :issuer, :ipHash, now() + make_interval(secs => :ttlSeconds))\nRETURNING id\n",
  params: ["clientId","clientName","redirectUri","state","scope","resource","codeChallenge","issuer","ipHash","ttlSeconds"],
  cardinality: "one",
  text: "INSERT INTO public.mcp_oauth_requests (client_id, client_name, redirect_uri, state, scope, resource, code_challenge, issuer, ip_hash, expires_at)\nVALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now() + make_interval(secs => $10))\nRETURNING id",
  order: ["clientId","clientName","redirectUri","state","scope","resource","codeChallenge","issuer","ipHash","ttlSeconds"],
  marks: [[154,156],[158,160],[162,164],[166,168],[170,172],[174,176],[178,180],[182,184],[186,188],[220,223]],
  inputs: {"clientId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"clientName":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"redirectUri":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"state":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"scope":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"resource":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"codeChallenge":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"issuer":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"ipHash":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"ttlSeconds":{"type":{"kind":"float","exponent_bits":11,"mantissa_bits":52,"infinity":true,"nan":true,"label":"float8"},"kind":"float","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  source: "supabase/functions/_backend/mcp/queries/insert_mcp_oauth_request.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ clientId: string; clientName: string; redirectUri: string; state?: string | null; scope?: string | null; resource?: string | null; codeChallenge: string; issuer: string; ipHash?: string | null; ttlSeconds: number }, { id: string }, "one", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "client_id" | "client_name" | "code_challenge" | "created_at" | "expires_at" | "id" | "issuer" | "redirect_uri" | "status"; table: "mcp_oauth_requests" };
  "23503": { constraint: "mcp_oauth_requests_apikey_id_fkey" | "mcp_oauth_requests_user_id_fkey"; table: "apikeys" | "mcp_oauth_requests" | "users" };
  "23505": { constraint: "mcp_oauth_requests_code_hash_idx" | "mcp_oauth_requests_pkey" | "mcp_oauth_requests_refresh_token_hash_idx"; table: "mcp_oauth_requests" };
  "23514": { constraint: "mcp_oauth_requests_status_check"; table: "mcp_oauth_requests" };
}>> & {
  readonly source: string;
  readonly "~standard": insertMcpOauthRequest.StandardQuery;
};
export declare namespace insertMcpOauthRequest {
  type Params = { clientId: string; clientName: string; redirectUri: string; state?: string | null; scope?: string | null; resource?: string | null; codeChallenge: string; issuer: string; ipHash?: string | null; ttlSeconds: number };
  type Row = { id: string };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "client_id" | "client_name" | "code_challenge" | "created_at" | "expires_at" | "id" | "issuer" | "redirect_uri" | "status"; table: "mcp_oauth_requests" };
    "23503": { constraint: "mcp_oauth_requests_apikey_id_fkey" | "mcp_oauth_requests_user_id_fkey"; table: "apikeys" | "mcp_oauth_requests" | "users" };
    "23505": { constraint: "mcp_oauth_requests_code_hash_idx" | "mcp_oauth_requests_pkey" | "mcp_oauth_requests_refresh_token_hash_idx"; table: "mcp_oauth_requests" };
    "23514": { constraint: "mcp_oauth_requests_status_check"; table: "mcp_oauth_requests" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT r.id
 * FROM public.mcp_oauth_requests r
 * JOIN public.apikeys a ON a.id = r.apikey_id
 * WHERE a.key = :token
 *    OR a.key_hash = :tokenHash
 * FOR UPDATE OF r, a
 * ```
 *
 * Postgres reads every row of mcp_oauth_requests: no index serves its join on r.apikey_id = a.id.
 */
export const lockMcpOauthGrantsByApikey = reylo.definePostgresQuery({
  sql: "SELECT r.id\nFROM public.mcp_oauth_requests r\nJOIN public.apikeys a ON a.id = r.apikey_id\nWHERE a.key = :token\n   OR a.key_hash = :tokenHash\nFOR UPDATE OF r, a\n",
  params: ["token","tokenHash"],
  cardinality: "many",
  text: "SELECT r.id\nFROM public.mcp_oauth_requests r\nJOIN public.apikeys a ON a.id = r.apikey_id\nWHERE a.key = $1\n   OR a.key_hash = $2\nFOR UPDATE OF r, a",
  order: ["token","tokenHash"],
  marks: [[103,105],[125,127]],
  inputs: {"token":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"tokenHash":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  key: ["id"],
  source: "supabase/functions/_backend/mcp/queries/lock_mcp_oauth_grants_by_apikey.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ token: string; tokenHash: string }, { id: string }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": lockMcpOauthGrantsByApikey.StandardQuery;
};
export declare namespace lockMcpOauthGrantsByApikey {
  type Params = { token: string; tokenHash: string };
  type Row = { id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT r.apikey_id, r.granted_key_hash, a.key, a.key_hash
 * FROM public.mcp_oauth_requests r
 * JOIN public.apikeys a ON a.id = r.apikey_id
 * WHERE :tokenHash::text IN (r.refresh_token_hash, r.previous_refresh_token_hash)
 * FOR UPDATE OF r, a
 * ```
 */
export const lockMcpOauthGrantsByRefreshToken = reylo.definePostgresQuery({
  sql: "SELECT r.apikey_id, r.granted_key_hash, a.key, a.key_hash\nFROM public.mcp_oauth_requests r\nJOIN public.apikeys a ON a.id = r.apikey_id\nWHERE :tokenHash::text IN (r.refresh_token_hash, r.previous_refresh_token_hash)\nFOR UPDATE OF r, a\n",
  params: ["tokenHash"],
  cardinality: "many",
  text: "SELECT r.apikey_id, r.granted_key_hash, a.key, a.key_hash\nFROM public.mcp_oauth_requests r\nJOIN public.apikeys a ON a.id = r.apikey_id\nWHERE $1::text IN (r.refresh_token_hash, r.previous_refresh_token_hash)\nFOR UPDATE OF r, a",
  order: ["tokenHash"],
  marks: [[141,143]],
  inputs: {"tokenHash":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["apikey_id","int8"],["granted_key_hash","text"],["key","text"],["key_hash","text"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "apikey_id": v[0], "granted_key_hash": v[1], "key": v[2], "key_hash": v[3] }),
  source: "supabase/functions/_backend/mcp/queries/lock_mcp_oauth_grants_by_refresh_token.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ tokenHash: string }, {
  apikey_id: bigint;
  /** SHA-256 of the API key value this grant re-issues. Revocation by refresh token deletes the key only while it still has this value (not after a regeneration). */
  granted_key_hash: string | null;
  key: string | null;
  /** SHA-256 hash of the API key. When set, the key column is cleared to null for security. */
  key_hash: string | null;
}, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": lockMcpOauthGrantsByRefreshToken.StandardQuery;
};
export declare namespace lockMcpOauthGrantsByRefreshToken {
  type Params = { tokenHash: string };
  type Row = {
    apikey_id: bigint;
    /** SHA-256 of the API key value this grant re-issues. Revocation by refresh token deletes the key only while it still has this value (not after a regeneration). */
    granted_key_hash: string | null;
    key: string | null;
    /** SHA-256 hash of the API key. When set, the key column is cleared to null for security. */
    key_hash: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "apikey_id"; decode(value: string): bigint }, { readonly name: "granted_key_hash"; decode(value: string): string }, { readonly name: "key"; decode(value: string): string }, { readonly name: "key_hash"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT r.id, r.client_id, r.scope, r.apikey_id, r.encrypted_refresh_token, r.apikey_lifetime_seconds, a.key, a.key_hash
 * FROM public.mcp_oauth_requests r
 * JOIN public.apikeys a ON a.id = r.apikey_id
 * WHERE r.refresh_token_hash = :refreshTokenHash
 *   AND r.refresh_expires_at > now()
 *   AND r.encrypted_refresh_token IS NOT NULL
 *   AND a.expires_at IS NOT NULL
 *   AND a.expires_at + make_interval(secs => :graceSeconds) > now()
 * FOR UPDATE OF r, a
 * ```
 */
export const lockMcpOauthRefreshGrant = reylo.definePostgresQuery({
  sql: "SELECT r.id, r.client_id, r.scope, r.apikey_id, r.encrypted_refresh_token, r.apikey_lifetime_seconds, a.key, a.key_hash\nFROM public.mcp_oauth_requests r\nJOIN public.apikeys a ON a.id = r.apikey_id\nWHERE r.refresh_token_hash = :refreshTokenHash\n  AND r.refresh_expires_at > now()\n  AND r.encrypted_refresh_token IS NOT NULL\n  AND a.expires_at IS NOT NULL\n  AND a.expires_at + make_interval(secs => :graceSeconds) > now()\nFOR UPDATE OF r, a\n",
  params: ["refreshTokenHash","graceSeconds"],
  cardinality: "maybeOne",
  text: "SELECT r.id, r.client_id, r.scope, r.apikey_id, r.encrypted_refresh_token, r.apikey_lifetime_seconds, a.key, a.key_hash\nFROM public.mcp_oauth_requests r\nJOIN public.apikeys a ON a.id = r.apikey_id\nWHERE r.refresh_token_hash = $1\n  AND r.refresh_expires_at > now()\n  AND r.encrypted_refresh_token IS NOT NULL\n  AND a.expires_at IS NOT NULL\n  AND a.expires_at + make_interval(secs => $2) > now()\nFOR UPDATE OF r, a",
  order: ["refreshTokenHash","graceSeconds"],
  marks: [[226,228],[382,384]],
  inputs: {"refreshTokenHash":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"graceSeconds":{"type":{"kind":"float","exponent_bits":11,"mantissa_bits":52,"infinity":true,"nan":true,"label":"float8"},"kind":"float","nullable":false}},
  columns: [["id","text"],["client_id","text"],["scope","text"],["apikey_id","int8"],["encrypted_refresh_token","text"],["apikey_lifetime_seconds","int"],["key","text"],["key_hash","text"]],
  readers: { int: reylo.readNumber, int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "client_id": v[1], "scope": v[2], "apikey_id": v[3], "encrypted_refresh_token": v[4], "apikey_lifetime_seconds": v[5], "key": v[6], "key_hash": v[7] }),
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  source: "supabase/functions/_backend/mcp/queries/lock_mcp_oauth_refresh_grant.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ refreshTokenHash: string; graceSeconds: number }, {
  id: string;
  client_id: string;
  scope: string | null;
  apikey_id: bigint;
  /** The API key, AES-GCM encrypted with a key derived from the current refresh token. */
  encrypted_refresh_token: string;
  /** Key lifetime chosen at consent; each refresh sets the key expiry to now() plus this. */
  apikey_lifetime_seconds: number | null;
  key: string | null;
  /** SHA-256 hash of the API key. When set, the key column is cleared to null for security. */
  key_hash: string | null;
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": lockMcpOauthRefreshGrant.StandardQuery;
};
export declare namespace lockMcpOauthRefreshGrant {
  type Params = { refreshTokenHash: string; graceSeconds: number };
  type Row = {
    id: string;
    client_id: string;
    scope: string | null;
    apikey_id: bigint;
    /** The API key, AES-GCM encrypted with a key derived from the current refresh token. */
    encrypted_refresh_token: string;
    /** Key lifetime chosen at consent; each refresh sets the key expiry to now() plus this. */
    apikey_lifetime_seconds: number | null;
    key: string | null;
    /** SHA-256 hash of the API key. When set, the key column is cleared to null for security. */
    key_hash: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "client_id"; decode(value: string): string }, { readonly name: "scope"; decode(value: string): string }, { readonly name: "apikey_id"; decode(value: string): bigint }, { readonly name: "encrypted_refresh_token"; decode(value: string): string }, { readonly name: "apikey_lifetime_seconds"; decode(value: string): number }, { readonly name: "key"; decode(value: string): string }, { readonly name: "key_hash"; decode(value: string): string }] } }
}

/**
 * ```sql
 * WITH previous AS (
 *   SELECT id, last_polled_at
 *   FROM public.agent_identity_registrations
 *   WHERE claim_token_hash = :claimTokenHash
 *   FOR UPDATE
 * )
 * UPDATE public.agent_identity_registrations r
 * SET last_polled_at = now()
 * FROM previous
 * WHERE r.id = previous.id
 * RETURNING r.id,
 *   r.status,
 *   r.expires_at <= now() AS expired,
 *   (r.user_code_expires_at IS NULL OR r.user_code_expires_at <= now()) AS code_expired,
 *   (previous.last_polled_at IS NOT NULL AND previous.last_polled_at > now() - make_interval(secs => :pollIntervalSeconds)) AS polled_too_fast
 * ```
 */
export const recordAgentIdentityPoll = reylo.definePostgresQuery({
  sql: "WITH previous AS (\n  SELECT id, last_polled_at\n  FROM public.agent_identity_registrations\n  WHERE claim_token_hash = :claimTokenHash\n  FOR UPDATE\n)\nUPDATE public.agent_identity_registrations r\nSET last_polled_at = now()\nFROM previous\nWHERE r.id = previous.id\nRETURNING r.id,\n  r.status,\n  r.expires_at <= now() AS expired,\n  (r.user_code_expires_at IS NULL OR r.user_code_expires_at <= now()) AS code_expired,\n  (previous.last_polled_at IS NOT NULL AND previous.last_polled_at > now() - make_interval(secs => :pollIntervalSeconds)) AS polled_too_fast\n",
  params: ["claimTokenHash","pollIntervalSeconds"],
  cardinality: "maybeOne",
  text: "WITH previous AS (\n  SELECT id, last_polled_at\n  FROM public.agent_identity_registrations\n  WHERE claim_token_hash = $1\n  FOR UPDATE\n)\nUPDATE public.agent_identity_registrations r\nSET last_polled_at = now()\nFROM previous\nWHERE r.id = previous.id\nRETURNING r.id,\n  r.status,\n  r.expires_at <= now() AS expired,\n  (r.user_code_expires_at IS NULL OR r.user_code_expires_at <= now()) AS code_expired,\n  (previous.last_polled_at IS NOT NULL AND previous.last_polled_at > now() - make_interval(secs => $2)) AS polled_too_fast",
  order: ["claimTokenHash","pollIntervalSeconds"],
  marks: [[117,119],[496,498]],
  inputs: {"claimTokenHash":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"pollIntervalSeconds":{"type":{"kind":"float","exponent_bits":11,"mantissa_bits":52,"infinity":true,"nan":true,"label":"float8"},"kind":"float","nullable":false}},
  columns: [["id","text"],["status","text"],["expired","bool"],["code_expired","bool"],["polled_too_fast","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "id": v[0], "status": v[1], "expired": v[2], "code_expired": v[3], "polled_too_fast": v[4] }),
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  source: "supabase/functions/_backend/mcp/queries/record_agent_identity_poll.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ claimTokenHash: string; pollIntervalSeconds: number }, { id: string; status: "pending" | "approved" | "denied" | "exchanged"; expired: boolean; code_expired: boolean | null; polled_too_fast: boolean | null }, "maybeOne", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "claim_token_hash" | "created_at" | "encrypted_private_key" | "expires_at" | "id" | "login_hint" | "public_key" | "registration_type" | "status" | "user_code_attempts"; table: "agent_identity_registrations" };
  "23503": { constraint: "agent_identity_registrations_apikey_id_fkey" | "agent_identity_registrations_code_verified_by_fkey" | "agent_identity_registrations_user_id_fkey"; table: "agent_identity_registrations" | "apikeys" | "users" };
  "23505": { constraint: "agent_identity_registrations_claim_attempt_token_hash_idx" | "agent_identity_registrations_claim_token_hash_idx" | "agent_identity_registrations_pkey"; table: "agent_identity_registrations" };
  "23514": { constraint: "agent_identity_registrations_status_check" | "agent_identity_registrations_type_check"; table: "agent_identity_registrations" };
}>> & {
  readonly source: string;
  readonly "~standard": recordAgentIdentityPoll.StandardQuery;
};
export declare namespace recordAgentIdentityPoll {
  type Params = { claimTokenHash: string; pollIntervalSeconds: number };
  type Row = { id: string; status: "pending" | "approved" | "denied" | "exchanged"; expired: boolean; code_expired: boolean | null; polled_too_fast: boolean | null };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "claim_token_hash" | "created_at" | "encrypted_private_key" | "expires_at" | "id" | "login_hint" | "public_key" | "registration_type" | "status" | "user_code_attempts"; table: "agent_identity_registrations" };
    "23503": { constraint: "agent_identity_registrations_apikey_id_fkey" | "agent_identity_registrations_code_verified_by_fkey" | "agent_identity_registrations_user_id_fkey"; table: "agent_identity_registrations" | "apikeys" | "users" };
    "23505": { constraint: "agent_identity_registrations_claim_attempt_token_hash_idx" | "agent_identity_registrations_claim_token_hash_idx" | "agent_identity_registrations_pkey"; table: "agent_identity_registrations" };
    "23514": { constraint: "agent_identity_registrations_status_check" | "agent_identity_registrations_type_check"; table: "agent_identity_registrations" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "status"; decode(value: string): "pending" | "approved" | "denied" | "exchanged" }, { readonly name: "expired"; decode(value: string): boolean }, { readonly name: "code_expired"; decode(value: string): boolean }, { readonly name: "polled_too_fast"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * UPDATE public.agent_identity_registrations
 * SET claim_attempt_token_hash = :claimAttemptTokenHash,
 *     user_code_hash = :userCodeHash,
 *     user_code_attempts = 0,
 *     code_verified_by = NULL,
 *     user_code_expires_at = now() + make_interval(secs => :userCodeTtlSeconds)
 * WHERE id = :id
 *   AND status = 'pending'
 *   AND expires_at > now()
 * RETURNING expires_at
 * ```
 */
export const refreshAgentIdentityClaimAttempt = reylo.definePostgresQuery({
  sql: "UPDATE public.agent_identity_registrations\nSET claim_attempt_token_hash = :claimAttemptTokenHash,\n    user_code_hash = :userCodeHash,\n    user_code_attempts = 0,\n    code_verified_by = NULL,\n    user_code_expires_at = now() + make_interval(secs => :userCodeTtlSeconds)\nWHERE id = :id\n  AND status = 'pending'\n  AND expires_at > now()\nRETURNING expires_at\n",
  params: ["claimAttemptTokenHash","userCodeHash","userCodeTtlSeconds","id"],
  cardinality: "maybeOne",
  text: "UPDATE public.agent_identity_registrations\nSET claim_attempt_token_hash = $1,\n    user_code_hash = $2,\n    user_code_attempts = 0,\n    code_verified_by = NULL,\n    user_code_expires_at = now() + make_interval(secs => $3)\nWHERE id = $4\n  AND status = 'pending'\n  AND expires_at > now()\nRETURNING expires_at",
  order: ["claimAttemptTokenHash","userCodeHash","userCodeTtlSeconds","id"],
  marks: [[74,76],[99,101],[217,219],[232,234]],
  inputs: {"claimAttemptTokenHash":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"userCodeHash":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"userCodeTtlSeconds":{"type":{"kind":"float","exponent_bits":11,"mantissa_bits":52,"infinity":true,"nan":true,"label":"float8"},"kind":"float","nullable":false},"id":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["expires_at","timestamptz"]],
  readers: { timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "expires_at": v[0] }),
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  source: "supabase/functions/_backend/mcp/queries/refresh_agent_identity_claim_attempt.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ claimAttemptTokenHash?: string | null; userCodeHash?: string | null; userCodeTtlSeconds: number; id: string }, { expires_at: string }, "maybeOne", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "claim_token_hash" | "created_at" | "encrypted_private_key" | "expires_at" | "id" | "login_hint" | "public_key" | "registration_type" | "status" | "user_code_attempts"; table: "agent_identity_registrations" };
  "23503": { constraint: "agent_identity_registrations_apikey_id_fkey" | "agent_identity_registrations_code_verified_by_fkey" | "agent_identity_registrations_user_id_fkey"; table: "agent_identity_registrations" | "apikeys" | "users" };
  "23505": { constraint: "agent_identity_registrations_claim_attempt_token_hash_idx" | "agent_identity_registrations_claim_token_hash_idx" | "agent_identity_registrations_pkey"; table: "agent_identity_registrations" };
  "23514": { constraint: "agent_identity_registrations_status_check" | "agent_identity_registrations_type_check"; table: "agent_identity_registrations" };
}>> & {
  readonly source: string;
  readonly "~standard": refreshAgentIdentityClaimAttempt.StandardQuery;
};
export declare namespace refreshAgentIdentityClaimAttempt {
  type Params = { claimAttemptTokenHash?: string | null; userCodeHash?: string | null; userCodeTtlSeconds: number; id: string };
  type Row = { expires_at: string };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "claim_token_hash" | "created_at" | "encrypted_private_key" | "expires_at" | "id" | "login_hint" | "public_key" | "registration_type" | "status" | "user_code_attempts"; table: "agent_identity_registrations" };
    "23503": { constraint: "agent_identity_registrations_apikey_id_fkey" | "agent_identity_registrations_code_verified_by_fkey" | "agent_identity_registrations_user_id_fkey"; table: "agent_identity_registrations" | "apikeys" | "users" };
    "23505": { constraint: "agent_identity_registrations_claim_attempt_token_hash_idx" | "agent_identity_registrations_claim_token_hash_idx" | "agent_identity_registrations_pkey"; table: "agent_identity_registrations" };
    "23514": { constraint: "agent_identity_registrations_status_check" | "agent_identity_registrations_type_check"; table: "agent_identity_registrations" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "expires_at"; decode(value: string): string }] } }
}

/**
 * ```sql
 * UPDATE public.mcp_oauth_requests
 * SET refresh_token_hash = :nextRefreshTokenHash,
 *     encrypted_refresh_token = :encryptedRefreshToken,
 *     refreshed_at = now(),
 *     refresh_expires_at = :apikeyExpiresAt::timestamptz + make_interval(secs => :graceSeconds),
 *     previous_refresh_token_hash = :previousRefreshTokenHash
 * WHERE id = :id
 * ```
 */
export const rotateMcpOauthRefreshToken = reylo.definePostgresQuery({
  sql: "UPDATE public.mcp_oauth_requests\nSET refresh_token_hash = :nextRefreshTokenHash,\n    encrypted_refresh_token = :encryptedRefreshToken,\n    refreshed_at = now(),\n    refresh_expires_at = :apikeyExpiresAt::timestamptz + make_interval(secs => :graceSeconds),\n    previous_refresh_token_hash = :previousRefreshTokenHash\nWHERE id = :id\n",
  params: ["nextRefreshTokenHash","encryptedRefreshToken","apikeyExpiresAt","graceSeconds","previousRefreshTokenHash","id"],
  cardinality: "none",
  text: "UPDATE public.mcp_oauth_requests\nSET refresh_token_hash = $1,\n    encrypted_refresh_token = $2,\n    refreshed_at = now(),\n    refresh_expires_at = $3::timestamptz + make_interval(secs => $4),\n    previous_refresh_token_hash = $5\nWHERE id = $6",
  order: ["nextRefreshTokenHash","encryptedRefreshToken","apikeyExpiresAt","graceSeconds","previousRefreshTokenHash","id"],
  marks: [[58,60],[92,94],[147,149],[187,189],[226,228],[240,242]],
  inputs: {"nextRefreshTokenHash":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"encryptedRefreshToken":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"apikeyExpiresAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"graceSeconds":{"type":{"kind":"float","exponent_bits":11,"mantissa_bits":52,"infinity":true,"nan":true,"label":"float8"},"kind":"float","nullable":false},"previousRefreshTokenHash":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"id":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  valueChecks: { time: reylo.timeCheck, nonFinite: reylo.nonFiniteCheck },
  source: "supabase/functions/_backend/mcp/queries/rotate_mcp_oauth_refresh_token.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{
  /** SHA-256 of the current refresh token. Rotated on every refresh. */
  nextRefreshTokenHash?: string | null;
  /** The API key, AES-GCM encrypted with a key derived from the current refresh token. */
  encryptedRefreshToken?: string | null;
  apikeyExpiresAt: string;
  graceSeconds: number;
  /** SHA-256 of the refresh token replaced by the last rotation. Only accepted by revocation, so revoking a token that a concurrent refresh just rotated still ends the grant. */
  previousRefreshTokenHash?: string | null;
  id: string;
}, never, "none", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "client_id" | "client_name" | "code_challenge" | "created_at" | "expires_at" | "id" | "issuer" | "redirect_uri" | "status"; table: "mcp_oauth_requests" };
  "23503": { constraint: "mcp_oauth_requests_apikey_id_fkey" | "mcp_oauth_requests_user_id_fkey"; table: "apikeys" | "mcp_oauth_requests" | "users" };
  "23505": { constraint: "mcp_oauth_requests_code_hash_idx" | "mcp_oauth_requests_pkey" | "mcp_oauth_requests_refresh_token_hash_idx"; table: "mcp_oauth_requests" };
  "23514": { constraint: "mcp_oauth_requests_status_check"; table: "mcp_oauth_requests" };
}>> & {
  readonly source: string;
  readonly "~standard": rotateMcpOauthRefreshToken.StandardQuery;
};
export declare namespace rotateMcpOauthRefreshToken {
  type Params = {
    /** SHA-256 of the current refresh token. Rotated on every refresh. */
    nextRefreshTokenHash?: string | null;
    /** The API key, AES-GCM encrypted with a key derived from the current refresh token. */
    encryptedRefreshToken?: string | null;
    apikeyExpiresAt: string;
    graceSeconds: number;
    /** SHA-256 of the refresh token replaced by the last rotation. Only accepted by revocation, so revoking a token that a concurrent refresh just rotated still ends the grant. */
    previousRefreshTokenHash?: string | null;
    id: string;
  };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "client_id" | "client_name" | "code_challenge" | "created_at" | "expires_at" | "id" | "issuer" | "redirect_uri" | "status"; table: "mcp_oauth_requests" };
    "23503": { constraint: "mcp_oauth_requests_apikey_id_fkey" | "mcp_oauth_requests_user_id_fkey"; table: "apikeys" | "mcp_oauth_requests" | "users" };
    "23505": { constraint: "mcp_oauth_requests_code_hash_idx" | "mcp_oauth_requests_pkey" | "mcp_oauth_requests_refresh_token_hash_idx"; table: "mcp_oauth_requests" };
    "23514": { constraint: "mcp_oauth_requests_status_check"; table: "mcp_oauth_requests" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * UPDATE public.mcp_oauth_requests
 * SET refresh_token_hash = :refreshTokenHash,
 *     encrypted_refresh_token = :encryptedRefreshToken,
 *     apikey_lifetime_seconds = :apikeyLifetimeSeconds,
 *     refresh_expires_at = :apikeyExpiresAt::timestamptz + make_interval(secs => :graceSeconds),
 *     granted_key_hash = :grantedKeyHash
 * WHERE id = :id
 *   AND status = 'exchanged'
 * RETURNING id
 * ```
 */
export const setMcpOauthRefreshToken = reylo.definePostgresQuery({
  sql: "UPDATE public.mcp_oauth_requests\nSET refresh_token_hash = :refreshTokenHash,\n    encrypted_refresh_token = :encryptedRefreshToken,\n    apikey_lifetime_seconds = :apikeyLifetimeSeconds,\n    refresh_expires_at = :apikeyExpiresAt::timestamptz + make_interval(secs => :graceSeconds),\n    granted_key_hash = :grantedKeyHash\nWHERE id = :id\n  AND status = 'exchanged'\nRETURNING id\n",
  params: ["refreshTokenHash","encryptedRefreshToken","apikeyLifetimeSeconds","apikeyExpiresAt","graceSeconds","grantedKeyHash","id"],
  cardinality: "maybeOne",
  text: "UPDATE public.mcp_oauth_requests\nSET refresh_token_hash = $1,\n    encrypted_refresh_token = $2,\n    apikey_lifetime_seconds = $3,\n    refresh_expires_at = $4::timestamptz + make_interval(secs => $5),\n    granted_key_hash = $6\nWHERE id = $7\n  AND status = 'exchanged'\nRETURNING id",
  order: ["refreshTokenHash","encryptedRefreshToken","apikeyLifetimeSeconds","apikeyExpiresAt","graceSeconds","grantedKeyHash","id"],
  marks: [[58,60],[92,94],[126,128],[155,157],[195,197],[223,225],[237,239]],
  inputs: {"refreshTokenHash":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"encryptedRefreshToken":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"apikeyLifetimeSeconds":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":true},"apikeyExpiresAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"graceSeconds":{"type":{"kind":"float","exponent_bits":11,"mantissa_bits":52,"infinity":true,"nan":true,"label":"float8"},"kind":"float","nullable":false},"grantedKeyHash":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"id":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  valueChecks: { time: reylo.timeCheck, nonFinite: reylo.nonFiniteCheck },
  source: "supabase/functions/_backend/mcp/queries/set_mcp_oauth_refresh_token.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{
  /** SHA-256 of the current refresh token. Rotated on every refresh. */
  refreshTokenHash?: string | null;
  /** The API key, AES-GCM encrypted with a key derived from the current refresh token. */
  encryptedRefreshToken?: string | null;
  /** Key lifetime chosen at consent; each refresh sets the key expiry to now() plus this. */
  apikeyLifetimeSeconds?: number | null;
  apikeyExpiresAt: string;
  graceSeconds: number;
  /** SHA-256 of the API key value this grant re-issues. Revocation by refresh token deletes the key only while it still has this value (not after a regeneration). */
  grantedKeyHash?: string | null;
  id: string;
}, { id: string }, "maybeOne", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "client_id" | "client_name" | "code_challenge" | "created_at" | "expires_at" | "id" | "issuer" | "redirect_uri" | "status"; table: "mcp_oauth_requests" };
  "23503": { constraint: "mcp_oauth_requests_apikey_id_fkey" | "mcp_oauth_requests_user_id_fkey"; table: "apikeys" | "mcp_oauth_requests" | "users" };
  "23505": { constraint: "mcp_oauth_requests_code_hash_idx" | "mcp_oauth_requests_pkey" | "mcp_oauth_requests_refresh_token_hash_idx"; table: "mcp_oauth_requests" };
  "23514": { constraint: "mcp_oauth_requests_status_check"; table: "mcp_oauth_requests" };
}>> & {
  readonly source: string;
  readonly "~standard": setMcpOauthRefreshToken.StandardQuery;
};
export declare namespace setMcpOauthRefreshToken {
  type Params = {
    /** SHA-256 of the current refresh token. Rotated on every refresh. */
    refreshTokenHash?: string | null;
    /** The API key, AES-GCM encrypted with a key derived from the current refresh token. */
    encryptedRefreshToken?: string | null;
    /** Key lifetime chosen at consent; each refresh sets the key expiry to now() plus this. */
    apikeyLifetimeSeconds?: number | null;
    apikeyExpiresAt: string;
    graceSeconds: number;
    /** SHA-256 of the API key value this grant re-issues. Revocation by refresh token deletes the key only while it still has this value (not after a regeneration). */
    grantedKeyHash?: string | null;
    id: string;
  };
  type Row = { id: string };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "client_id" | "client_name" | "code_challenge" | "created_at" | "expires_at" | "id" | "issuer" | "redirect_uri" | "status"; table: "mcp_oauth_requests" };
    "23503": { constraint: "mcp_oauth_requests_apikey_id_fkey" | "mcp_oauth_requests_user_id_fkey"; table: "apikeys" | "mcp_oauth_requests" | "users" };
    "23505": { constraint: "mcp_oauth_requests_code_hash_idx" | "mcp_oauth_requests_pkey" | "mcp_oauth_requests_refresh_token_hash_idx"; table: "mcp_oauth_requests" };
    "23514": { constraint: "mcp_oauth_requests_status_check"; table: "mcp_oauth_requests" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * UPDATE public.mcp_oauth_clients
 * SET last_used_at = now()
 * WHERE client_id = :clientId
 * ```
 */
export const touchMcpOauthClientLastUsed = reylo.definePostgresQuery({
  sql: "UPDATE public.mcp_oauth_clients\nSET last_used_at = now()\nWHERE client_id = :clientId\n",
  params: ["clientId"],
  cardinality: "none",
  text: "UPDATE public.mcp_oauth_clients\nSET last_used_at = now()\nWHERE client_id = $1",
  order: ["clientId"],
  marks: [[75,77]],
  inputs: {"clientId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/mcp/queries/touch_mcp_oauth_client_last_used.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ clientId: string }, never, "none", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "client_id" | "client_name" | "created_at" | "redirect_uris"; table: "mcp_oauth_clients" };
  "23505": { constraint: "mcp_oauth_clients_pkey"; table: "mcp_oauth_clients" };
  "23514": { constraint: "mcp_oauth_clients_redirect_uris_not_empty"; table: "mcp_oauth_clients" };
}>> & {
  readonly source: string;
  readonly "~standard": touchMcpOauthClientLastUsed.StandardQuery;
};
export declare namespace touchMcpOauthClientLastUsed {
  type Params = { clientId: string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "client_id" | "client_name" | "created_at" | "redirect_uris"; table: "mcp_oauth_clients" };
    "23505": { constraint: "mcp_oauth_clients_pkey"; table: "mcp_oauth_clients" };
    "23514": { constraint: "mcp_oauth_clients_redirect_uris_not_empty"; table: "mcp_oauth_clients" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}
