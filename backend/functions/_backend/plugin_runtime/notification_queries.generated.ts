// Written by `reylo generate typescript` from backend/functions/_backend/plugin_runtime/notification_queries: edit the queries and run it again, never this file.
import * as reylo from "reylo/module";
import type { Json, Query, QueryColumns } from "reylo";

export const deleteNotificationClaim = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "DELETE FROM public.notifications\nWHERE event = :eventName\n  AND uniq_id = :uniqId\n  AND owner_org = :orgId\n",
  params: ["eventName","uniqId","orgId"],
  cardinality: "none",
  text: "DELETE FROM public.notifications\nWHERE event = $1\n  AND uniq_id = $2\n  AND owner_org = $3",
  order: ["eventName","uniqId","orgId"],
  marks: [[47,49],[66,68],[87,89]],
  inputs: {"eventName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"uniqId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/plugin_runtime/notification_queries/delete_notification_claim.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deleteNotificationClaim.Params, deleteNotificationClaim.Row, "none", "postgres", deleteNotificationClaim.QueryError> & QueryColumns<deleteNotificationClaim.Row> & {
  readonly source: string;
  readonly "~standard": deleteNotificationClaim.StandardQuery;
};
export declare namespace deleteNotificationClaim {
  type Params = { eventName: string; uniqId: string; orgId: string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "event" | "last_send_at" | "owner_org" | "total_send" | "uniq_id"; table: "notifications" };
    "23503": { constraint: "owner_org_id_fkey"; table: "notifications" | "orgs" };
    "23505": { constraint: "notifications_pkey"; table: "notifications" };
    "23514": { table: "notifications" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const getNotification = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT\n  last_send_at,\n  last_send_at::text AS last_send_at_exact,\n  total_send\nFROM public.notifications\nWHERE owner_org = :orgId\n  AND event = :eventName\n  AND uniq_id = :uniqId\nLIMIT 1\n",
  params: ["orgId","eventName","uniqId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT\n  last_send_at,\n  last_send_at::text AS last_send_at_exact,\n  total_send\nFROM public.notifications\nWHERE owner_org = $1\n  AND event = $2\n  AND uniq_id = $3\nLIMIT 1",
  order: ["orgId","eventName","uniqId"],
  marks: [[124,126],[141,143],[160,162]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"eventName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"uniqId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["last_send_at","timestamptz"],["last_send_at_exact","text"],["total_send","int8"]],
  readers: { int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "last_send_at": v[0], "last_send_at_exact": v[1], "total_send": v[2] }),
  outer: {"limit":true},
  source: "backend/functions/_backend/plugin_runtime/notification_queries/get_notification.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getNotification.Params, getNotification.Row, "maybeOne", "postgres", getNotification.QueryError> & QueryColumns<getNotification.Row> & {
  readonly source: string;
  readonly "~standard": getNotification.StandardQuery;
};
export declare namespace getNotification {
  type Params = { orgId: string; eventName: string; uniqId: string };
  type Row = { last_send_at: string; last_send_at_exact: string; total_send: bigint };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "last_send_at"; decode(value: string): string }, { readonly name: "last_send_at_exact"; decode(value: string): string }, { readonly name: "total_send"; decode(value: string): bigint }] } }
}

export const getOrgEmailPreferences = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT\n  orgs.management_email,\n  orgs.email_preferences\nFROM public.orgs\nWHERE orgs.id = :orgId\nLIMIT 1\n",
  params: ["orgId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT\n  orgs.management_email,\n  orgs.email_preferences\nFROM public.orgs\nWHERE orgs.id = $1\nLIMIT 1",
  order: ["orgId"],
  marks: [[90,92]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["management_email","text"],["email_preferences","json"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "management_email": v[0], "email_preferences": v[1] }),
  outer: {"limit":true},
  source: "backend/functions/_backend/plugin_runtime/notification_queries/get_org_email_preferences.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getOrgEmailPreferences.Params, getOrgEmailPreferences.Row, "maybeOne", "postgres", getOrgEmailPreferences.QueryError> & QueryColumns<getOrgEmailPreferences.Row> & {
  readonly source: string;
  readonly "~standard": getOrgEmailPreferences.StandardQuery;
};
export declare namespace getOrgEmailPreferences {
  type Params = { orgId: string };
  type Row = {
    management_email: string;
    /** JSONB object containing email notification preferences for the organization. When enabled, emails are also sent to the management_email if it differs from admin user emails. Keys: usage_limit, credit_usage, onboarding, weekly_stats, monthly_stats, billing_period_stats, deploy_stats_24h, bundle_created, bundle_deployed, device_error, channel_self_rejected. All default to true. */
    email_preferences: Json;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "management_email"; decode(value: string): string }, { readonly name: "email_preferences"; decode(value: string): Json }] } }
}

export const insertNotificationClaim = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.notifications (event, uniq_id, owner_org, last_send_at, total_send)\nVALUES (:eventName, :uniqId, :orgId, :claimedAt, 1)\nON CONFLICT (owner_org, event, uniq_id) DO NOTHING\nRETURNING 1 AS ok\n",
  params: ["eventName","uniqId","orgId","claimedAt"],
  cardinality: "maybeOne",
  text: "INSERT INTO public.notifications (event, uniq_id, owner_org, last_send_at, total_send)\nVALUES ($1, $2, $3, $4, 1)\nON CONFLICT (owner_org, event, uniq_id) DO NOTHING\nRETURNING 1 AS ok",
  order: ["eventName","uniqId","orgId","claimedAt"],
  marks: [[95,97],[99,101],[103,105],[107,109]],
  inputs: {"eventName":{"type":{"kind":"string","code_points":[[1,1114111]],"size":{"max":255},"label":"varchar"},"kind":"text","nullable":false},"uniqId":{"type":{"kind":"string","code_points":[[1,1114111]],"size":{"max":255},"label":"varchar"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"claimedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [["ok","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "ok": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  source: "backend/functions/_backend/plugin_runtime/notification_queries/insert_notification_claim.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<insertNotificationClaim.Params, insertNotificationClaim.Row, "maybeOne", "postgres", insertNotificationClaim.QueryError> & QueryColumns<insertNotificationClaim.Row> & {
  readonly source: string;
  readonly "~standard": insertNotificationClaim.StandardQuery;
};
export declare namespace insertNotificationClaim {
  type Params = { eventName: string; uniqId: string; orgId: string; claimedAt: string };
  type Row = { ok: 1 };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "event" | "last_send_at" | "owner_org" | "total_send" | "uniq_id"; table: "notifications" };
    "23503": { constraint: "owner_org_id_fkey"; table: "notifications" | "orgs" };
    "23505": { constraint: "notifications_pkey"; table: "notifications" };
    "23514": { table: "notifications" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "ok"; decode(value: string): 1 }] } }
}

export const listGroupMemberUserIds = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT group_members.user_id\nFROM public.group_members\nWHERE group_members.group_id = ANY(:groupIds::uuid[])\n",
  params: ["groupIds"],
  cardinality: "many",
  text: "SELECT group_members.user_id\nFROM public.group_members\nWHERE group_members.group_id = ANY($1::uuid[])",
  order: ["groupIds"],
  marks: [[90,92]],
  inputs: {"groupIds":{"type":{"kind":"array","element":{"type":{"kind":"uuid","label":"uuid"},"nullable":true},"label":"_uuid"},"kind":"text[]","nullable":false}},
  columns: [["user_id","text"]],
  row: (v) => ({ "user_id": v[0] }),
  outer: {},
  source: "backend/functions/_backend/plugin_runtime/notification_queries/list_group_member_user_ids.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listGroupMemberUserIds.Params, listGroupMemberUserIds.Row, "many", "postgres", listGroupMemberUserIds.QueryError> & QueryColumns<listGroupMemberUserIds.Row> & {
  readonly source: string;
  readonly "~standard": listGroupMemberUserIds.StandardQuery;
};
export declare namespace listGroupMemberUserIds {
  type Params = { groupIds: string[] };
  type Row = { user_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "user_id"; decode(value: string): string }] } }
}

export const listOrgScopeRoleBindings = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT\n  role_bindings.principal_id,\n  role_bindings.expires_at\nFROM public.role_bindings\nINNER JOIN public.roles ON role_bindings.role_id = roles.id\nWHERE role_bindings.org_id = :orgId\n  AND role_bindings.principal_type = :principalType\n  AND role_bindings.scope_type = 'org'\n  AND roles.name = ANY(:adminRoleNames::text[])\n",
  params: ["orgId","principalType","adminRoleNames"],
  cardinality: "many",
  text: "SELECT\n  role_bindings.principal_id,\n  role_bindings.expires_at\nFROM public.role_bindings\nINNER JOIN public.roles ON role_bindings.role_id = roles.id\nWHERE role_bindings.org_id = $1\n  AND role_bindings.principal_type = $2\n  AND role_bindings.scope_type = 'org'\n  AND roles.name = ANY($3::text[])",
  order: ["orgId","principalType","adminRoleNames"],
  marks: [[179,181],[219,221],[284,286]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"principalType":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"adminRoleNames":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["principal_id","text"],["expires_at","timestamptz"]],
  readers: { timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "principal_id": v[0], "expires_at": v[1] }),
  outer: {},
  source: "backend/functions/_backend/plugin_runtime/notification_queries/list_org_scope_role_bindings.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listOrgScopeRoleBindings.Params, listOrgScopeRoleBindings.Row, "many", "postgres", listOrgScopeRoleBindings.QueryError> & QueryColumns<listOrgScopeRoleBindings.Row> & {
  readonly source: string;
  readonly "~standard": listOrgScopeRoleBindings.StandardQuery;
};
export declare namespace listOrgScopeRoleBindings {
  type Params = { orgId: string; principalType: string; adminRoleNames: string[] };
  type Row = { principal_id: string; expires_at: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "principal_id"; decode(value: string): string }, { readonly name: "expires_at"; decode(value: string): string }] } }
}

export const listUserEmailsByIds = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT users.email\nFROM public.users\nWHERE users.id = ANY(:userIds::uuid[])\n",
  params: ["userIds"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT users.email\nFROM public.users\nWHERE users.id = ANY($1::uuid[])",
  order: ["userIds"],
  marks: [[58,60]],
  inputs: {"userIds":{"type":{"kind":"array","element":{"type":{"kind":"uuid","label":"uuid"},"nullable":true},"label":"_uuid"},"kind":"text[]","nullable":false}},
  columns: [["email","text"]],
  row: (v) => ({ "email": v[0] }),
  outer: {},
  source: "backend/functions/_backend/plugin_runtime/notification_queries/list_user_emails_by_ids.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listUserEmailsByIds.Params, listUserEmailsByIds.Row, "many", "postgres", listUserEmailsByIds.QueryError> & QueryColumns<listUserEmailsByIds.Row> & {
  readonly source: string;
  readonly "~standard": listUserEmailsByIds.StandardQuery;
};
export declare namespace listUserEmailsByIds {
  type Params = { userIds: string[] };
  type Row = { email: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "email"; decode(value: string): string }] } }
}

export const listUsersEmailAndPreferences = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT\n  users.id,\n  users.email,\n  users.email_preferences\nFROM public.users\nWHERE users.id = ANY(:userIds::uuid[])\n",
  params: ["userIds"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT\n  users.id,\n  users.email,\n  users.email_preferences\nFROM public.users\nWHERE users.id = ANY($1::uuid[])",
  order: ["userIds"],
  marks: [[99,101]],
  inputs: {"userIds":{"type":{"kind":"array","element":{"type":{"kind":"uuid","label":"uuid"},"nullable":true},"label":"_uuid"},"kind":"text[]","nullable":false}},
  columns: [["id","text"],["email","text"],["email_preferences","json"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "id": v[0], "email": v[1], "email_preferences": v[2] }),
  key: ["id"],
  outer: {},
  source: "backend/functions/_backend/plugin_runtime/notification_queries/list_users_email_and_preferences.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listUsersEmailAndPreferences.Params, listUsersEmailAndPreferences.Row, "many", "postgres", listUsersEmailAndPreferences.QueryError> & QueryColumns<listUsersEmailAndPreferences.Row> & {
  readonly source: string;
  readonly "~standard": listUsersEmailAndPreferences.StandardQuery;
};
export declare namespace listUsersEmailAndPreferences {
  type Params = { userIds: string[] };
  type Row = {
    id: string;
    email: string;
    /** Per-user email notification preferences. Keys: usage_limit, credit_usage, onboarding, builder_onboarding, weekly_stats, monthly_stats, billing_period_stats, deploy_stats_24h, bundle_created, bundle_deployed, device_error, channel_self_rejected, cli_realtime_feed, bundle_incompatible, security_updates. Values are booleans. security_updates defaults false (opt-in). */
    email_preferences: Json;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "email"; decode(value: string): string }, { readonly name: "email_preferences"; decode(value: string): Json }] } }
}

export const rollbackInsertedNotificationClaim = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "DELETE FROM public.notifications\nWHERE event = :eventName\n  AND uniq_id = :uniqId\n  AND owner_org = :orgId\n  AND last_send_at = :claimedAt\n",
  params: ["eventName","uniqId","orgId","claimedAt"],
  cardinality: "none",
  text: "DELETE FROM public.notifications\nWHERE event = $1\n  AND uniq_id = $2\n  AND owner_org = $3\n  AND last_send_at = $4",
  order: ["eventName","uniqId","orgId","claimedAt"],
  marks: [[47,49],[66,68],[87,89],[111,113]],
  inputs: {"eventName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"uniqId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"claimedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [],
  valueChecks: { time: reylo.timeCheck },
  source: "backend/functions/_backend/plugin_runtime/notification_queries/rollback_inserted_notification_claim.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<rollbackInsertedNotificationClaim.Params, rollbackInsertedNotificationClaim.Row, "none", "postgres", rollbackInsertedNotificationClaim.QueryError> & QueryColumns<rollbackInsertedNotificationClaim.Row> & {
  readonly source: string;
  readonly "~standard": rollbackInsertedNotificationClaim.StandardQuery;
};
export declare namespace rollbackInsertedNotificationClaim {
  type Params = { eventName: string; uniqId: string; orgId: string; claimedAt: string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "event" | "last_send_at" | "owner_org" | "total_send" | "uniq_id"; table: "notifications" };
    "23503": { constraint: "owner_org_id_fkey"; table: "notifications" | "orgs" };
    "23505": { constraint: "notifications_pkey"; table: "notifications" };
    "23514": { table: "notifications" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const rollbackUpdatedNotificationClaim = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.notifications\nSET last_send_at = :previousLastSendAtExact::timestamptz,\n    total_send = :previousTotalSend\nWHERE event = :eventName\n  AND uniq_id = :uniqId\n  AND owner_org = :orgId\n  AND last_send_at = :claimedAt\n",
  params: ["previousLastSendAtExact","previousTotalSend","eventName","uniqId","orgId","claimedAt"],
  cardinality: "none",
  text: "UPDATE public.notifications\nSET last_send_at = $1::timestamptz,\n    total_send = $2\nWHERE event = $3\n  AND uniq_id = $4\n  AND owner_org = $5\n  AND last_send_at = $6",
  order: ["previousLastSendAtExact","previousTotalSend","eventName","uniqId","orgId","claimedAt"],
  marks: [[47,49],[81,83],[98,100],[117,119],[138,140],[162,164]],
  inputs: {"previousLastSendAtExact":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"previousTotalSend":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"eventName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"uniqId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"claimedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [],
  valueChecks: { time: reylo.timeCheck },
  source: "backend/functions/_backend/plugin_runtime/notification_queries/rollback_updated_notification_claim.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<rollbackUpdatedNotificationClaim.Params, rollbackUpdatedNotificationClaim.Row, "none", "postgres", rollbackUpdatedNotificationClaim.QueryError> & QueryColumns<rollbackUpdatedNotificationClaim.Row> & {
  readonly source: string;
  readonly "~standard": rollbackUpdatedNotificationClaim.StandardQuery;
};
export declare namespace rollbackUpdatedNotificationClaim {
  type Params = { previousLastSendAtExact: string; previousTotalSend: number | bigint | string; eventName: string; uniqId: string; orgId: string; claimedAt: string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "event" | "last_send_at" | "owner_org" | "total_send" | "uniq_id"; table: "notifications" };
    "23503": { constraint: "owner_org_id_fkey"; table: "notifications" | "orgs" };
    "23505": { constraint: "notifications_pkey"; table: "notifications" };
    "23514": { table: "notifications" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const updateNotificationClaim = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.notifications\nSET last_send_at = :claimedAt,\n    total_send = :totalSend\nWHERE event = :eventName\n  AND uniq_id = :uniqId\n  AND owner_org = :orgId\n  AND last_send_at = :previousLastSendAtExact::timestamptz\nRETURNING 1 AS ok\n",
  params: ["claimedAt","totalSend","eventName","uniqId","orgId","previousLastSendAtExact"],
  cardinality: "maybeOne",
  text: "UPDATE public.notifications\nSET last_send_at = $1,\n    total_send = $2\nWHERE event = $3\n  AND uniq_id = $4\n  AND owner_org = $5\n  AND last_send_at = $6::timestamptz\nRETURNING 1 AS ok",
  order: ["claimedAt","totalSend","eventName","uniqId","orgId","previousLastSendAtExact"],
  marks: [[47,49],[68,70],[85,87],[104,106],[125,127],[149,151]],
  inputs: {"claimedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"totalSend":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"eventName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"uniqId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"previousLastSendAtExact":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [["ok","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "ok": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  source: "backend/functions/_backend/plugin_runtime/notification_queries/update_notification_claim.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<updateNotificationClaim.Params, updateNotificationClaim.Row, "maybeOne", "postgres", updateNotificationClaim.QueryError> & QueryColumns<updateNotificationClaim.Row> & {
  readonly source: string;
  readonly "~standard": updateNotificationClaim.StandardQuery;
};
export declare namespace updateNotificationClaim {
  type Params = { claimedAt: string; totalSend: number | bigint | string; eventName: string; uniqId: string; orgId: string; previousLastSendAtExact: string };
  type Row = { ok: 1 };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "event" | "last_send_at" | "owner_org" | "total_send" | "uniq_id"; table: "notifications" };
    "23503": { constraint: "owner_org_id_fkey"; table: "notifications" | "orgs" };
    "23505": { constraint: "notifications_pkey"; table: "notifications" };
    "23514": { table: "notifications" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "ok"; decode(value: string): 1 }] } }
}
