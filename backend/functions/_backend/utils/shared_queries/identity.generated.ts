// Written by `reylo generate typescript` from backend/functions/_backend/utils/shared_queries/identity: edit the queries and run it again, never this file.
import * as reylo from "reylo/module";
import type { Json, Query, QueryColumns } from "reylo";

export const groupMembersRef = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT group_id, user_id, added_by, added_at\nFROM public.group_members\n",
  params: [],
  cardinality: "many",
  text: "SELECT group_id, user_id, added_by, added_at\nFROM public.group_members",
  order: [],
  marks: [],
  inputs: {},
  columns: [["group_id","text"],["user_id","text"],["added_by","text"],["added_at","timestamptz"]],
  readers: { timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "group_id": v[0], "user_id": v[1], "added_by": v[2], "added_at": v[3] }),
  key: ["group_id","user_id"],
  outer: {},
  source: "backend/functions/_backend/utils/shared_queries/identity/group_members_ref.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<groupMembersRef.Params, groupMembersRef.Row, "many", "postgres", groupMembersRef.QueryError> & QueryColumns<groupMembersRef.Row> & {
  readonly source: string;
  readonly "~standard": groupMembersRef.StandardQuery;
};
export declare namespace groupMembersRef {
  type Params = Record<string, never>;
  type Row = { group_id: string; user_id: string; added_by: string | null; added_at: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "group_id"; decode(value: string): string }, { readonly name: "user_id"; decode(value: string): string }, { readonly name: "added_by"; decode(value: string): string }, { readonly name: "added_at"; decode(value: string): string }] } }
}

export const groupsRef = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, org_id, name, description, is_system, created_by, created_at\nFROM public.groups\n",
  params: [],
  cardinality: "many",
  text: "SELECT id, org_id, name, description, is_system, created_by, created_at\nFROM public.groups",
  order: [],
  marks: [],
  inputs: {},
  columns: [["id","text"],["org_id","text"],["name","text"],["description","text"],["is_system","bool"],["created_by","text"],["created_at","timestamptz"]],
  readers: { bool: reylo.readBool, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "org_id": v[1], "name": v[2], "description": v[3], "is_system": v[4], "created_by": v[5], "created_at": v[6] }),
  key: ["id"],
  outer: {},
  source: "backend/functions/_backend/utils/shared_queries/identity/groups_ref.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<groupsRef.Params, groupsRef.Row, "many", "postgres", groupsRef.QueryError> & QueryColumns<groupsRef.Row> & {
  readonly source: string;
  readonly "~standard": groupsRef.StandardQuery;
};
export declare namespace groupsRef {
  type Params = Record<string, never>;
  type Row = { id: string; org_id: string; name: string; description: string | null; is_system: boolean; created_by: string | null; created_at: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "description"; decode(value: string): string }, { readonly name: "is_system"; decode(value: string): boolean }, { readonly name: "created_by"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }] } }
}

export const listOrgMemberIdsByEmail = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT u.id\nFROM public.users u\nWHERE u.email = :email\n  AND EXISTS (\n    SELECT 1\n    FROM public.org_users ou\n    WHERE ou.user_id = u.id\n      AND ou.org_id = :orgId\n  )\n",
  params: ["email","orgId"],
  cardinality: "many",
  text: "SELECT u.id\nFROM public.users u\nWHERE u.email = $1\n  AND EXISTS (\n    SELECT 1\n    FROM public.org_users ou\n    WHERE ou.user_id = u.id\n      AND ou.org_id = $2\n  )",
  order: ["email","orgId"],
  marks: [[48,50],[158,160]],
  inputs: {"email":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  key: ["id"],
  outer: {},
  source: "backend/functions/_backend/utils/shared_queries/identity/list_org_member_ids_by_email.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listOrgMemberIdsByEmail.Params, listOrgMemberIdsByEmail.Row, "many", "postgres", listOrgMemberIdsByEmail.QueryError> & QueryColumns<listOrgMemberIdsByEmail.Row> & {
  readonly source: string;
  readonly "~standard": listOrgMemberIdsByEmail.StandardQuery;
};
export declare namespace listOrgMemberIdsByEmail {
  type Params = { email: string; orgId: string };
  type Row = { id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

export const listSsoUserIdsByEmail = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT DISTINCT au.id\nFROM auth_cf.users au\nINNER JOIN auth_cf.identities ai\n  ON ai.user_id = au.id\nWHERE lower(au.email) = lower(:email)\n  AND ai.provider LIKE 'sso:%'\n",
  params: ["email"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT DISTINCT au.id\nFROM auth_cf.users au\nINNER JOIN auth_cf.identities ai\n  ON ai.user_id = au.id\nWHERE lower(au.email) = lower($1)\n  AND ai.provider LIKE 'sso:%'",
  order: ["email"],
  marks: [[131,133]],
  inputs: {"email":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  key: ["id"],
  outer: {},
  source: "backend/functions/_backend/utils/shared_queries/identity/list_sso_user_ids_by_email.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listSsoUserIdsByEmail.Params, listSsoUserIdsByEmail.Row, "many", "postgres", listSsoUserIdsByEmail.QueryError> & QueryColumns<listSsoUserIdsByEmail.Row> & {
  readonly source: string;
  readonly "~standard": listSsoUserIdsByEmail.StandardQuery;
};
export declare namespace listSsoUserIdsByEmail {
  type Params = { email: string };
  type Row = { id: string };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

export const roleBindingsRef = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, principal_type, principal_id, role_id, scope_type, org_id, app_id, bundle_id, channel_id, granted_by,\n  granted_at, expires_at, reason, is_direct, parent_binding_id\nFROM public.role_bindings\n",
  params: [],
  cardinality: "many",
  text: "SELECT id, principal_type, principal_id, role_id, scope_type, org_id, app_id, bundle_id, channel_id, granted_by,\n  granted_at, expires_at, reason, is_direct, parent_binding_id\nFROM public.role_bindings",
  order: [],
  marks: [],
  inputs: {},
  columns: [["id","text"],["principal_type","text"],["principal_id","text"],["role_id","text"],["scope_type","text"],["org_id","text"],["app_id","text"],["bundle_id","int8"],["channel_id","text"],["granted_by","text"],["granted_at","timestamptz"],["expires_at","timestamptz"],["reason","text"],["is_direct","bool"],["parent_binding_id","text"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "principal_type": v[1], "principal_id": v[2], "role_id": v[3], "scope_type": v[4], "org_id": v[5], "app_id": v[6], "bundle_id": v[7], "channel_id": v[8], "granted_by": v[9], "granted_at": v[10], "expires_at": v[11], "reason": v[12], "is_direct": v[13], "parent_binding_id": v[14] }),
  key: ["id"],
  outer: {},
  source: "backend/functions/_backend/utils/shared_queries/identity/role_bindings_ref.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<roleBindingsRef.Params, roleBindingsRef.Row, "many", "postgres", roleBindingsRef.QueryError> & QueryColumns<roleBindingsRef.Row> & {
  readonly source: string;
  readonly "~standard": roleBindingsRef.StandardQuery;
};
export declare namespace roleBindingsRef {
  type Params = Record<string, never>;
  type Row = { id: string; principal_type: string; principal_id: string; role_id: string; scope_type: string; org_id: string | null; app_id: string | null; bundle_id: bigint | null; channel_id: string | null; granted_by: string; granted_at: string; expires_at: string | null; reason: string | null; is_direct: boolean; parent_binding_id: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "principal_type"; decode(value: string): string }, { readonly name: "principal_id"; decode(value: string): string }, { readonly name: "role_id"; decode(value: string): string }, { readonly name: "scope_type"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "bundle_id"; decode(value: string): bigint }, { readonly name: "channel_id"; decode(value: string): string }, { readonly name: "granted_by"; decode(value: string): string }, { readonly name: "granted_at"; decode(value: string): string }, { readonly name: "expires_at"; decode(value: string): string }, { readonly name: "reason"; decode(value: string): string }, { readonly name: "is_direct"; decode(value: string): boolean }, { readonly name: "parent_binding_id"; decode(value: string): string }] } }
}

export const rolesFull = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.roles\n",
  params: [],
  cardinality: "many",
  readOnly: true,
  text: "SELECT *\nFROM public.roles",
  order: [],
  marks: [],
  inputs: {},
  columns: [["id","text"],["name","text"],["scope_type","text"],["description","text"],["priority_rank","int"],["is_assignable","bool"],["created_at","timestamptz"],["created_by","text"]],
  readers: { bool: reylo.readBool, int: reylo.readNumber, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "name": v[1], "scope_type": v[2], "description": v[3], "priority_rank": v[4], "is_assignable": v[5], "created_at": v[6], "created_by": v[7] }),
  key: ["id"],
  outer: {},
  source: "backend/functions/_backend/utils/shared_queries/identity/roles_full.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<rolesFull.Params, rolesFull.Row, "many", "postgres", rolesFull.QueryError> & QueryColumns<rolesFull.Row> & {
  readonly source: string;
  readonly "~standard": rolesFull.StandardQuery;
};
export declare namespace rolesFull {
  type Params = Record<string, never>;
  type Row = { id: string; name: string; scope_type: string; description: string | null; priority_rank: number; is_assignable: boolean; created_at: string; created_by: string | null };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "scope_type"; decode(value: string): string }, { readonly name: "description"; decode(value: string): string }, { readonly name: "priority_rank"; decode(value: string): number }, { readonly name: "is_assignable"; decode(value: string): boolean }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "created_by"; decode(value: string): string }] } }
}

export const ssoProvidersRef = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, org_id, domain, provider_id, status, enforce_sso, dns_verification_token, dns_verified_at, metadata_url,\n  attribute_mapping, role_mapping, created_at, updated_at\nFROM public.sso_providers\n",
  params: [],
  cardinality: "many",
  readOnly: true,
  text: "SELECT id, org_id, domain, provider_id, status, enforce_sso, dns_verification_token, dns_verified_at, metadata_url,\n  attribute_mapping, role_mapping, created_at, updated_at\nFROM public.sso_providers",
  order: [],
  marks: [],
  inputs: {},
  columns: [["id","text"],["org_id","text"],["domain","text"],["provider_id","text"],["status","text"],["enforce_sso","bool"],["dns_verification_token","text"],["dns_verified_at","timestamptz"],["metadata_url","text"],["attribute_mapping","json"],["role_mapping","json"],["created_at","timestamptz"],["updated_at","timestamptz"]],
  readers: { bool: reylo.readBool, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "org_id": v[1], "domain": v[2], "provider_id": v[3], "status": v[4], "enforce_sso": v[5], "dns_verification_token": v[6], "dns_verified_at": v[7], "metadata_url": v[8], "attribute_mapping": v[9], "role_mapping": v[10], "created_at": v[11], "updated_at": v[12] }),
  key: ["id"],
  outer: {},
  source: "backend/functions/_backend/utils/shared_queries/identity/sso_providers_ref.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<ssoProvidersRef.Params, ssoProvidersRef.Row, "many", "postgres", ssoProvidersRef.QueryError> & QueryColumns<ssoProvidersRef.Row> & {
  readonly source: string;
  readonly "~standard": ssoProvidersRef.StandardQuery;
};
export declare namespace ssoProvidersRef {
  type Params = Record<string, never>;
  type Row = {
    id: string;
    org_id: string;
    domain: string;
    provider_id: string | null;
    status: "pending_verification" | "verified" | "active" | "disabled";
    enforce_sso: boolean;
    dns_verification_token: string;
    dns_verified_at: string | null;
    metadata_url: string | null;
    attribute_mapping: Json;
    /** Optional SAML attribute to org role/group mapping applied on every SSO login. NULL = legacy behavior (org_member for new members). */
    role_mapping: Record<string, Json> | null;
    created_at: string;
    updated_at: string;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "domain"; decode(value: string): string }, { readonly name: "provider_id"; decode(value: string): string }, { readonly name: "status"; decode(value: string): "pending_verification" | "verified" | "active" | "disabled" }, { readonly name: "enforce_sso"; decode(value: string): boolean }, { readonly name: "dns_verification_token"; decode(value: string): string }, { readonly name: "dns_verified_at"; decode(value: string): string }, { readonly name: "metadata_url"; decode(value: string): string }, { readonly name: "attribute_mapping"; decode(value: string): Json }, { readonly name: "role_mapping"; decode(value: string): Record<string, Json> }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }] } }
}

export const usersRef = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, email, first_name, last_name, image_url, country, created_at, updated_at, enable_notifications,\n  opt_for_newsletters, email_preferences, ban_time, created_via_invite, format_locale, discord_username, github_username,\n  github_id\nFROM public.users\n",
  params: [],
  cardinality: "many",
  text: "SELECT id, email, first_name, last_name, image_url, country, created_at, updated_at, enable_notifications,\n  opt_for_newsletters, email_preferences, ban_time, created_via_invite, format_locale, discord_username, github_username,\n  github_id\nFROM public.users",
  order: [],
  marks: [],
  inputs: {},
  columns: [["id","text"],["email","text"],["first_name","text"],["last_name","text"],["image_url","text"],["country","text"],["created_at","timestamptz"],["updated_at","timestamptz"],["enable_notifications","bool"],["opt_for_newsletters","bool"],["email_preferences","json"],["ban_time","timestamptz"],["created_via_invite","bool"],["format_locale","text"],["discord_username","text"],["github_username","text"],["github_id","int8"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "email": v[1], "first_name": v[2], "last_name": v[3], "image_url": v[4], "country": v[5], "created_at": v[6], "updated_at": v[7], "enable_notifications": v[8], "opt_for_newsletters": v[9], "email_preferences": v[10], "ban_time": v[11], "created_via_invite": v[12], "format_locale": v[13], "discord_username": v[14], "github_username": v[15], "github_id": v[16] }),
  key: ["id"],
  outer: {},
  source: "backend/functions/_backend/utils/shared_queries/identity/users_ref.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<usersRef.Params, usersRef.Row, "many", "postgres", usersRef.QueryError> & QueryColumns<usersRef.Row> & {
  readonly source: string;
  readonly "~standard": usersRef.StandardQuery;
};
export declare namespace usersRef {
  type Params = Record<string, never>;
  type Row = {
    id: string;
    email: string;
    first_name: string | null;
    last_name: string | null;
    image_url: string | null;
    country: string | null;
    created_at: string | null;
    updated_at: string | null;
    enable_notifications: boolean;
    opt_for_newsletters: boolean;
    /** Per-user email notification preferences. Keys: usage_limit, credit_usage, onboarding, builder_onboarding, weekly_stats, monthly_stats, billing_period_stats, deploy_stats_24h, bundle_created, bundle_deployed, device_error, channel_self_rejected, cli_realtime_feed, bundle_incompatible, security_updates. Values are booleans. security_updates defaults false (opt-in). */
    email_preferences: Json;
    ban_time: string | null;
    /** True when the account was created through /private/accept_invitation (invited members), false for normal self-signups. */
    created_via_invite: boolean;
    /** Optional BCP 47 locale tag used for date and number formatting. Language stays independent from formatting. */
    format_locale: string | null;
    /** Optional Discord username supplied by the user for future experience enrichment. */
    discord_username: string | null;
    /** Optional GitHub username supplied by the user for future experience enrichment. */
    github_username: string | null;
    github_id: bigint | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "email"; decode(value: string): string }, { readonly name: "first_name"; decode(value: string): string }, { readonly name: "last_name"; decode(value: string): string }, { readonly name: "image_url"; decode(value: string): string }, { readonly name: "country"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "enable_notifications"; decode(value: string): boolean }, { readonly name: "opt_for_newsletters"; decode(value: string): boolean }, { readonly name: "email_preferences"; decode(value: string): Json }, { readonly name: "ban_time"; decode(value: string): string }, { readonly name: "created_via_invite"; decode(value: string): boolean }, { readonly name: "format_locale"; decode(value: string): string }, { readonly name: "discord_username"; decode(value: string): string }, { readonly name: "github_username"; decode(value: string): string }, { readonly name: "github_id"; decode(value: string): bigint }] } }
}
