// Written by `reylo generate typescript` from supabase/functions/_backend/private/auth_queries: edit the queries and run it again, never this file.
import * as reylo from "reylo/module";
import type { Json, JsonInput, Query, QueryColumns } from "reylo";

export const acceptTmpUserInvitation = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.accept_tmp_user_invitation(:inviteMagicString, :userId::uuid) AS accept_tmp_user_invitation\n",
  params: ["inviteMagicString","userId"],
  cardinality: "one",
  text: "SELECT public.accept_tmp_user_invitation($1, $2::uuid) AS accept_tmp_user_invitation",
  order: ["inviteMagicString","userId"],
  marks: [[41,43],[45,47]],
  inputs: {"inviteMagicString":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["accept_tmp_user_invitation","text"]],
  row: (v) => ({ "accept_tmp_user_invitation": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/invitations/accept_tmp_user_invitation.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<acceptTmpUserInvitation.Params, acceptTmpUserInvitation.Row, "one", "postgres", acceptTmpUserInvitation.QueryError> & QueryColumns<acceptTmpUserInvitation.Row> & {
  readonly source: string;
  readonly "~standard": acceptTmpUserInvitation.StandardQuery;
};
export declare namespace acceptTmpUserInvitation {
  type Params = { inviteMagicString: string; userId: string };
  type Row = { accept_tmp_user_invitation: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "accept_tmp_user_invitation"; decode(value: string): string }] } }
}

export const acquireSsoAdvisoryXactLock = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT pg_advisory_xact_lock(hashtext(:lockKey))\n",
  params: ["lockKey"],
  cardinality: "one",
  value: true,
  text: "SELECT pg_advisory_xact_lock(hashtext($1))",
  order: ["lockKey"],
  marks: [[38,40]],
  inputs: {"lockKey":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["pg_advisory_xact_lock","text"]],
  row: (v) => ({ "pg_advisory_xact_lock": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/sso/acquire_sso_advisory_xact_lock.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<acquireSsoAdvisoryXactLock.Params, acquireSsoAdvisoryXactLock.Row, "one", "postgres", acquireSsoAdvisoryXactLock.QueryError> & QueryColumns<acquireSsoAdvisoryXactLock.Row> & {
  readonly source: string;
  readonly "~standard": acquireSsoAdvisoryXactLock.StandardQuery;
};
export declare namespace acquireSsoAdvisoryXactLock {
  type Params = { lockKey: string };
  type Row = string | null;
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "pg_advisory_xact_lock"; decode(value: string): string }] } }
}

export const approveAgentIdentityRegistration = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.agent_identity_registrations\nSET status = 'approved',\n    approved_at = now(),\n    user_id = :userId,\n    apikey_id = :apikeyId,\n    encrypted_token = :encryptedToken,\n    claim_attempt_token_hash = NULL,\n    user_code_hash = NULL\nWHERE id = :registrationId\n",
  params: ["userId","apikeyId","encryptedToken","registrationId"],
  cardinality: "none",
  text: "UPDATE public.agent_identity_registrations\nSET status = 'approved',\n    approved_at = now(),\n    user_id = $1,\n    apikey_id = $2,\n    encrypted_token = $3,\n    claim_attempt_token_hash = NULL,\n    user_code_hash = NULL\nWHERE id = $4",
  order: ["userId","apikeyId","encryptedToken","registrationId"],
  marks: [[107,109],[127,129],[153,155],[231,233]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true},"apikeyId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":true},"encryptedToken":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"registrationId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/private/auth_queries/auth/approve_agent_identity_registration.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<approveAgentIdentityRegistration.Params, approveAgentIdentityRegistration.Row, "none", "postgres", approveAgentIdentityRegistration.QueryError> & QueryColumns<approveAgentIdentityRegistration.Row> & {
  readonly source: string;
  readonly "~standard": approveAgentIdentityRegistration.StandardQuery;
};
export declare namespace approveAgentIdentityRegistration {
  type Params = { userId?: string | null; apikeyId?: number | bigint | string | null; encryptedToken?: string | null; registrationId: string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "claim_token_hash" | "created_at" | "encrypted_private_key" | "expires_at" | "id" | "login_hint" | "public_key" | "registration_type" | "status" | "user_code_attempts"; table: "agent_identity_registrations" };
    "23503": { constraint: "agent_identity_registrations_apikey_id_fkey" | "agent_identity_registrations_code_verified_by_fkey" | "agent_identity_registrations_user_id_fkey"; table: "agent_identity_registrations" | "apikeys" | "users" };
    "23505": { constraint: "agent_identity_registrations_claim_attempt_token_hash_idx" | "agent_identity_registrations_claim_token_hash_idx" | "agent_identity_registrations_pkey"; table: "agent_identity_registrations" };
    "23514": { constraint: "agent_identity_registrations_status_check" | "agent_identity_registrations_type_check"; table: "agent_identity_registrations" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const approveMcpOauthRequest = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.mcp_oauth_requests\nSET status = 'approved',\n    user_id = :userId,\n    apikey_id = :apikeyId,\n    code_hash = :codeHash,\n    encrypted_token = :encryptedToken,\n    code_expires_at = now() + make_interval(secs => :codeTtlSeconds)\nWHERE id = :requestId\n  AND status = 'pending'\n  AND expires_at > now()\nRETURNING redirect_uri, state, client_id, issuer\n",
  params: ["userId","apikeyId","codeHash","encryptedToken","codeTtlSeconds","requestId"],
  cardinality: "maybeOne",
  text: "UPDATE public.mcp_oauth_requests\nSET status = 'approved',\n    user_id = $1,\n    apikey_id = $2,\n    code_hash = $3,\n    encrypted_token = $4,\n    code_expires_at = now() + make_interval(secs => $5)\nWHERE id = $6\n  AND status = 'pending'\n  AND expires_at > now()\nRETURNING redirect_uri, state, client_id, issuer",
  order: ["userId","apikeyId","codeHash","encryptedToken","codeTtlSeconds","requestId"],
  marks: [[72,74],[92,94],[112,114],[138,140],[194,196],[209,211]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true},"apikeyId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":true},"codeHash":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"encryptedToken":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"codeTtlSeconds":{"type":{"kind":"float","exponent_bits":11,"mantissa_bits":52,"infinity":true,"nan":true,"label":"float8"},"kind":"float","nullable":false},"requestId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["redirect_uri","text"],["state","text"],["client_id","text"],["issuer","text"]],
  row: (v) => ({ "redirect_uri": v[0], "state": v[1], "client_id": v[2], "issuer": v[3] }),
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  source: "supabase/functions/_backend/private/auth_queries/auth/approve_mcp_oauth_request.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<approveMcpOauthRequest.Params, approveMcpOauthRequest.Row, "maybeOne", "postgres", approveMcpOauthRequest.QueryError> & QueryColumns<approveMcpOauthRequest.Row> & {
  readonly source: string;
  readonly "~standard": approveMcpOauthRequest.StandardQuery;
};
export declare namespace approveMcpOauthRequest {
  type Params = { userId?: string | null; apikeyId?: number | bigint | string | null; codeHash?: string | null; encryptedToken?: string | null; codeTtlSeconds: number; requestId: string };
  type Row = { redirect_uri: string; state: string | null; client_id: string; issuer: string };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "client_id" | "client_name" | "code_challenge" | "created_at" | "expires_at" | "id" | "issuer" | "redirect_uri" | "status"; table: "mcp_oauth_requests" };
    "23503": { constraint: "mcp_oauth_requests_apikey_id_fkey" | "mcp_oauth_requests_user_id_fkey"; table: "apikeys" | "mcp_oauth_requests" | "users" };
    "23505": { constraint: "mcp_oauth_requests_code_hash_idx" | "mcp_oauth_requests_pkey" | "mcp_oauth_requests_refresh_token_hash_idx"; table: "mcp_oauth_requests" };
    "23514": { constraint: "mcp_oauth_requests_status_check"; table: "mcp_oauth_requests" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "redirect_uri"; decode(value: string): string }, { readonly name: "state"; decode(value: string): string }, { readonly name: "client_id"; decode(value: string): string }, { readonly name: "issuer"; decode(value: string): string }] } }
}

export const checkDomainSso = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.check_domain_sso(p_domain => :domain)\n",
  params: ["domain"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT *\nFROM public.check_domain_sso(p_domain => $1)",
  order: ["domain"],
  marks: [[50,52]],
  inputs: {"domain":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["has_sso","bool"],["provider_id","text"],["org_id","text"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "has_sso": v[0], "provider_id": v[1], "org_id": v[2] }),
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/sso/check_domain_sso.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<checkDomainSso.Params, checkDomainSso.Row, "many", "postgres", checkDomainSso.QueryError> & QueryColumns<checkDomainSso.Row> & {
  readonly source: string;
  readonly "~standard": checkDomainSso.StandardQuery;
};
export declare namespace checkDomainSso {
  type Params = { domain: string };
  type Row = { has_sso: boolean; provider_id: string | null; org_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "has_sso"; decode(value: string): boolean }, { readonly name: "provider_id"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }] } }
}

export const checkIsPlatformAdmin = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.is_platform_admin() AS is_admin\n",
  params: [],
  cardinality: "one",
  text: "SELECT public.is_platform_admin() AS is_admin",
  order: [],
  marks: [],
  inputs: {},
  columns: [["is_admin","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "is_admin": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/auth/check_is_platform_admin.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<checkIsPlatformAdmin.Params, checkIsPlatformAdmin.Row, "one", "postgres", checkIsPlatformAdmin.QueryError> & QueryColumns<checkIsPlatformAdmin.Row> & {
  readonly source: string;
  readonly "~standard": checkIsPlatformAdmin.StandardQuery;
};
export declare namespace checkIsPlatformAdmin {
  type Params = Record<string, never>;
  type Row = { is_admin: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "is_admin"; decode(value: string): boolean }] } }
}

export const checkPrincipalCanManageGroupRank = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.principal_can_manage_group_rank(\n  :principalType::text,\n  :principalId::uuid,\n  :groupId::uuid\n) AS allowed\n",
  params: ["principalType","principalId","groupId"],
  cardinality: "one",
  readOnly: true,
  text: "SELECT public.principal_can_manage_group_rank(\n  $1::text,\n  $2::uuid,\n  $3::uuid\n) AS allowed",
  order: ["principalType","principalId","groupId"],
  marks: [[49,51],[61,63],[73,75]],
  inputs: {"principalType":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"principalId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"groupId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["allowed","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "allowed": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/rbac/check_principal_can_manage_group_rank.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<checkPrincipalCanManageGroupRank.Params, checkPrincipalCanManageGroupRank.Row, "one", "postgres", checkPrincipalCanManageGroupRank.QueryError> & QueryColumns<checkPrincipalCanManageGroupRank.Row> & {
  readonly source: string;
  readonly "~standard": checkPrincipalCanManageGroupRank.StandardQuery;
};
export declare namespace checkPrincipalCanManageGroupRank {
  type Params = { principalType: string; principalId: string; groupId: string };
  type Row = { allowed: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "allowed"; decode(value: string): boolean }] } }
}

export const checkRbacPermissionForOrg = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.rbac_check_permission(p_permission_key => :permissionKey, p_org_id => :orgId::uuid) AS result\n",
  params: ["permissionKey","orgId"],
  cardinality: "one",
  text: "SELECT public.rbac_check_permission(p_permission_key => $1, p_org_id => $2::uuid) AS result",
  order: ["permissionKey","orgId"],
  marks: [[56,58],[72,74]],
  inputs: {"permissionKey":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["result","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "result": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/sso/check_rbac_permission_for_org.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<checkRbacPermissionForOrg.Params, checkRbacPermissionForOrg.Row, "one", "postgres", checkRbacPermissionForOrg.QueryError> & QueryColumns<checkRbacPermissionForOrg.Row> & {
  readonly source: string;
  readonly "~standard": checkRbacPermissionForOrg.StandardQuery;
};
export declare namespace checkRbacPermissionForOrg {
  type Params = { permissionKey: string; orgId: string };
  type Row = { result: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "result"; decode(value: string): boolean }] } }
}

export const checkRbacPermissionNoPasswordPolicy = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.rbac_check_permission_no_password_policy(\n  p_permission_key => :permissionKey,\n  p_org_id => :orgId\n) AS allowed\n",
  params: ["permissionKey","orgId"],
  cardinality: "one",
  text: "SELECT public.rbac_check_permission_no_password_policy(\n  p_permission_key => $1,\n  p_org_id => $2\n) AS allowed",
  order: ["permissionKey","orgId"],
  marks: [[78,80],[96,98]],
  inputs: {"permissionKey":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["allowed","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "allowed": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/auth/check_rbac_permission_no_password_policy.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<checkRbacPermissionNoPasswordPolicy.Params, checkRbacPermissionNoPasswordPolicy.Row, "one", "postgres", checkRbacPermissionNoPasswordPolicy.QueryError> & QueryColumns<checkRbacPermissionNoPasswordPolicy.Row> & {
  readonly source: string;
  readonly "~standard": checkRbacPermissionNoPasswordPolicy.StandardQuery;
};
export declare namespace checkRbacPermissionNoPasswordPolicy {
  type Params = { permissionKey: string; orgId: string };
  type Row = { allowed: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "allowed"; decode(value: string): boolean }] } }
}

export const clearOrgUserRbacRole = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.org_users\nSET rbac_role_name = NULL,\n    is_invite = false,\n    updated_at = now()\nWHERE org_users.user_id = :userId\n  AND org_users.org_id = :orgId\n  AND org_users.app_id IS NULL\n  AND org_users.channel_id IS NULL\n  AND org_users.is_invite = false\n",
  params: ["userId","orgId"],
  cardinality: "none",
  text: "UPDATE public.org_users\nSET rbac_role_name = NULL,\n    is_invite = false,\n    updated_at = now()\nWHERE org_users.user_id = $1\n  AND org_users.org_id = $2\n  AND org_users.app_id IS NULL\n  AND org_users.channel_id IS NULL\n  AND org_users.is_invite = false",
  order: ["userId","orgId"],
  marks: [[123,125],[151,153]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/private/auth_queries/rbac/clear_org_user_rbac_role.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<clearOrgUserRbacRole.Params, clearOrgUserRbacRole.Row, "none", "postgres", clearOrgUserRbacRole.QueryError> & QueryColumns<clearOrgUserRbacRole.Row> & {
  readonly source: string;
  readonly "~standard": clearOrgUserRbacRole.StandardQuery;
};
export declare namespace clearOrgUserRbacRole {
  type Params = { userId: string; orgId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const countOtherOrgSuperAdmins = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT count(*)::int AS count\nFROM public.role_bindings rb\nJOIN public.roles r ON r.id = rb.role_id\nWHERE rb.scope_type = public.rbac_scope_org()\n  AND rb.org_id = :orgId\n  AND rb.principal_type = public.rbac_principal_user()\n  AND rb.principal_id <> :userId\n  AND r.name = public.rbac_role_org_super_admin()\n  AND (rb.expires_at IS NULL OR rb.expires_at > now())\n",
  params: ["orgId","userId"],
  cardinality: "one",
  text: "SELECT count(*)::int AS count\nFROM public.role_bindings rb\nJOIN public.roles r ON r.id = rb.role_id\nWHERE rb.scope_type = public.rbac_scope_org()\n  AND rb.org_id = $1\n  AND rb.principal_type = public.rbac_principal_user()\n  AND rb.principal_id <> $2\n  AND r.name = public.rbac_role_org_super_admin()\n  AND (rb.expires_at IS NULL OR rb.expires_at > now())",
  order: ["orgId","userId"],
  marks: [[164,166],[247,249]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["count","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "count": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/sso/count_other_org_super_admins.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<countOtherOrgSuperAdmins.Params, countOtherOrgSuperAdmins.Row, "one", "postgres", countOtherOrgSuperAdmins.QueryError> & QueryColumns<countOtherOrgSuperAdmins.Row> & {
  readonly source: string;
  readonly "~standard": countOtherOrgSuperAdmins.StandardQuery;
};
export declare namespace countOtherOrgSuperAdmins {
  type Params = { orgId: string; userId: string };
  type Row = { count: number };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "count"; decode(value: string): number }] } }
}

export const countUsersByEmail = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT count(*)::int AS count\nFROM public.users\nWHERE email = :email\n",
  params: ["email"],
  cardinality: "one",
  text: "SELECT count(*)::int AS count\nFROM public.users\nWHERE email = $1",
  order: ["email"],
  marks: [[62,64]],
  inputs: {"email":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["count","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "count": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/invitations/count_users_by_email.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<countUsersByEmail.Params, countUsersByEmail.Row, "one", "postgres", countUsersByEmail.QueryError> & QueryColumns<countUsersByEmail.Row> & {
  readonly source: string;
  readonly "~standard": countUsersByEmail.StandardQuery;
};
export declare namespace countUsersByEmail {
  type Params = { email: string };
  type Row = { count: number };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "count"; decode(value: string): number }] } }
}

export const deleteAllUserOrgRoleBindings = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "DELETE FROM public.role_bindings\nWHERE principal_type = public.rbac_principal_user()\n  AND principal_id = :userId\n  AND org_id = :orgId\n",
  params: ["userId","orgId"],
  cardinality: "none",
  text: "DELETE FROM public.role_bindings\nWHERE principal_type = public.rbac_principal_user()\n  AND principal_id = $1\n  AND org_id = $2",
  order: ["userId","orgId"],
  marks: [[106,108],[124,126]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/private/auth_queries/sso/delete_all_user_org_role_bindings.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deleteAllUserOrgRoleBindings.Params, deleteAllUserOrgRoleBindings.Row, "none", "postgres", deleteAllUserOrgRoleBindings.QueryError> & QueryColumns<deleteAllUserOrgRoleBindings.Row> & {
  readonly source: string;
  readonly "~standard": deleteAllUserOrgRoleBindings.StandardQuery;
};
export declare namespace deleteAllUserOrgRoleBindings {
  type Params = { userId: string; orgId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const deleteAppChannelPermissionOverrides = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :bindingId::uuid AS binding_id,\n         :appId::uuid AS app_id,\n         :principalType::text AS principal_type,\n         :principalId::uuid AS principal_id\n)\nDELETE FROM public.channel_permission_overrides AS overrides\nUSING input,\n      public.channels AS channels\nINNER JOIN public.apps AS apps\n  ON apps.app_id = channels.app_id\nWHERE overrides.channel_id = channels.id\n  AND apps.id = input.app_id\n  AND overrides.principal_type = input.principal_type\n  AND overrides.principal_id = input.principal_id\n  AND NOT EXISTS (\n    SELECT 1\n    FROM public.role_bindings AS remaining_bindings\n    WHERE remaining_bindings.id <> input.binding_id\n      AND remaining_bindings.principal_type = input.principal_type\n      AND remaining_bindings.principal_id = input.principal_id\n      AND remaining_bindings.app_id = input.app_id\n      AND (remaining_bindings.expires_at IS NULL OR remaining_bindings.expires_at > now())\n      AND (\n        remaining_bindings.scope_type = 'app'\n        OR (\n          remaining_bindings.scope_type = 'channel'\n          AND remaining_bindings.channel_id = channels.rbac_id\n        )\n      )\n  )\n",
  params: ["bindingId","appId","principalType","principalId"],
  cardinality: "none",
  text: "WITH input AS (\n  SELECT $1::uuid AS binding_id,\n         $2::uuid AS app_id,\n         $3::text AS principal_type,\n         $4::uuid AS principal_id\n)\nDELETE FROM public.channel_permission_overrides AS overrides\nUSING input,\n      public.channels AS channels\nINNER JOIN public.apps AS apps\n  ON apps.app_id = channels.app_id\nWHERE overrides.channel_id = channels.id\n  AND apps.id = input.app_id\n  AND overrides.principal_type = input.principal_type\n  AND overrides.principal_id = input.principal_id\n  AND NOT EXISTS (\n    SELECT 1\n    FROM public.role_bindings AS remaining_bindings\n    WHERE remaining_bindings.id <> input.binding_id\n      AND remaining_bindings.principal_type = input.principal_type\n      AND remaining_bindings.principal_id = input.principal_id\n      AND remaining_bindings.app_id = input.app_id\n      AND (remaining_bindings.expires_at IS NULL OR remaining_bindings.expires_at > now())\n      AND (\n        remaining_bindings.scope_type = 'app'\n        OR (\n          remaining_bindings.scope_type = 'channel'\n          AND remaining_bindings.channel_id = channels.rbac_id\n        )\n      )\n  )",
  order: ["bindingId","appId","principalType","principalId"],
  marks: [[25,27],[58,60],[87,89],[124,126]],
  inputs: {"bindingId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"appId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"principalType":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"principalId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/private/auth_queries/rbac/delete_app_channel_permission_overrides.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deleteAppChannelPermissionOverrides.Params, deleteAppChannelPermissionOverrides.Row, "none", "postgres", deleteAppChannelPermissionOverrides.QueryError> & QueryColumns<deleteAppChannelPermissionOverrides.Row> & {
  readonly source: string;
  readonly "~standard": deleteAppChannelPermissionOverrides.StandardQuery;
};
export declare namespace deleteAppChannelPermissionOverrides {
  type Params = { bindingId: string; appId: string; principalType: string; principalId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const deleteAuthSessionsForUser = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "DELETE FROM auth_cf.sessions\nWHERE user_id = :userId\n",
  params: ["userId"],
  cardinality: "none",
  text: "DELETE FROM auth_cf.sessions\nWHERE user_id = $1",
  order: ["userId"],
  marks: [[45,47]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/private/auth_queries/sso/delete_auth_sessions_for_user.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deleteAuthSessionsForUser.Params, deleteAuthSessionsForUser.Row, "none", "postgres", deleteAuthSessionsForUser.QueryError> & QueryColumns<deleteAuthSessionsForUser.Row> & {
  readonly source: string;
  readonly "~standard": deleteAuthSessionsForUser.StandardQuery;
};
export declare namespace deleteAuthSessionsForUser {
  type Params = { userId: string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { table: "sessions" };
    "23514": { table: "sessions" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const deleteChannelPermissionOverridesForChannel = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :bindingId::uuid AS binding_id,\n         :appId::uuid AS app_id,\n         :channelId::uuid AS channel_id,\n         :principalType::text AS principal_type,\n         :principalId::uuid AS principal_id\n)\nDELETE FROM public.channel_permission_overrides AS overrides\nUSING input,\n      public.channels AS channels\nINNER JOIN public.apps AS apps\n  ON apps.app_id = channels.app_id\nWHERE overrides.channel_id = channels.id\n  AND apps.id = input.app_id\n  AND channels.rbac_id = input.channel_id\n  AND overrides.principal_type = input.principal_type\n  AND overrides.principal_id = input.principal_id\n  AND NOT EXISTS (\n    SELECT 1\n    FROM public.role_bindings AS remaining_bindings\n    WHERE remaining_bindings.id <> input.binding_id\n      AND remaining_bindings.principal_type = input.principal_type\n      AND remaining_bindings.principal_id = input.principal_id\n      AND remaining_bindings.app_id = input.app_id\n      AND (remaining_bindings.expires_at IS NULL OR remaining_bindings.expires_at > now())\n      AND (\n        remaining_bindings.scope_type = 'app'\n        OR (\n          remaining_bindings.scope_type = 'channel'\n          AND remaining_bindings.channel_id = input.channel_id\n        )\n      )\n  )\n",
  params: ["bindingId","appId","channelId","principalType","principalId"],
  cardinality: "none",
  text: "WITH input AS (\n  SELECT $1::uuid AS binding_id,\n         $2::uuid AS app_id,\n         $3::uuid AS channel_id,\n         $4::text AS principal_type,\n         $5::uuid AS principal_id\n)\nDELETE FROM public.channel_permission_overrides AS overrides\nUSING input,\n      public.channels AS channels\nINNER JOIN public.apps AS apps\n  ON apps.app_id = channels.app_id\nWHERE overrides.channel_id = channels.id\n  AND apps.id = input.app_id\n  AND channels.rbac_id = input.channel_id\n  AND overrides.principal_type = input.principal_type\n  AND overrides.principal_id = input.principal_id\n  AND NOT EXISTS (\n    SELECT 1\n    FROM public.role_bindings AS remaining_bindings\n    WHERE remaining_bindings.id <> input.binding_id\n      AND remaining_bindings.principal_type = input.principal_type\n      AND remaining_bindings.principal_id = input.principal_id\n      AND remaining_bindings.app_id = input.app_id\n      AND (remaining_bindings.expires_at IS NULL OR remaining_bindings.expires_at > now())\n      AND (\n        remaining_bindings.scope_type = 'app'\n        OR (\n          remaining_bindings.scope_type = 'channel'\n          AND remaining_bindings.channel_id = input.channel_id\n        )\n      )\n  )",
  order: ["bindingId","appId","channelId","principalType","principalId"],
  marks: [[25,27],[58,60],[87,89],[120,122],[157,159]],
  inputs: {"bindingId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"appId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"channelId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"principalType":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"principalId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/private/auth_queries/rbac/delete_channel_permission_overrides_for_channel.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deleteChannelPermissionOverridesForChannel.Params, deleteChannelPermissionOverridesForChannel.Row, "none", "postgres", deleteChannelPermissionOverridesForChannel.QueryError> & QueryColumns<deleteChannelPermissionOverridesForChannel.Row> & {
  readonly source: string;
  readonly "~standard": deleteChannelPermissionOverridesForChannel.StandardQuery;
};
export declare namespace deleteChannelPermissionOverridesForChannel {
  type Params = { bindingId: string; appId: string; channelId: string; principalType: string; principalId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const deleteEmailIdentityAndClearPassword = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH deleted_identity AS (\n  DELETE FROM auth_cf.identities\n  WHERE id = :identityId\n    AND user_id = :userId\n    AND provider = 'email'\n  RETURNING user_id, id AS deleted_identity_id\n),\nupdated_user AS (\n  UPDATE auth_cf.users\n  SET encrypted_password = NULL,\n      updated_at = now()\n  WHERE id IN (SELECT user_id FROM deleted_identity)\n  RETURNING id\n)\nSELECT deleted_identity_id\nFROM deleted_identity\nWHERE EXISTS (SELECT 1 FROM updated_user)\n",
  params: ["identityId","userId"],
  cardinality: "many",
  text: "WITH deleted_identity AS (\n  DELETE FROM auth_cf.identities\n  WHERE id = $1\n    AND user_id = $2\n    AND provider = 'email'\n  RETURNING user_id, id AS deleted_identity_id\n),\nupdated_user AS (\n  UPDATE auth_cf.users\n  SET encrypted_password = NULL,\n      updated_at = now()\n  WHERE id IN (SELECT user_id FROM deleted_identity)\n  RETURNING id\n)\nSELECT deleted_identity_id\nFROM deleted_identity\nWHERE EXISTS (SELECT 1 FROM updated_user)",
  order: ["identityId","userId"],
  marks: [[73,75],[94,96]],
  inputs: {"identityId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["deleted_identity_id","text"]],
  row: (v) => ({ "deleted_identity_id": v[0] }),
  outer: {"writes":true},
  source: "supabase/functions/_backend/private/auth_queries/sso/delete_email_identity_and_clear_password.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deleteEmailIdentityAndClearPassword.Params, deleteEmailIdentityAndClearPassword.Row, "many", "postgres", deleteEmailIdentityAndClearPassword.QueryError> & QueryColumns<deleteEmailIdentityAndClearPassword.Row> & {
  readonly source: string;
  readonly "~standard": deleteEmailIdentityAndClearPassword.StandardQuery;
};
export declare namespace deleteEmailIdentityAndClearPassword {
  type Params = { identityId: string; userId: string };
  type Row = { deleted_identity_id: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "deleted_identity_id"; decode(value: string): string }] } }
}

export const deleteGroupById = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "DELETE FROM public.groups\nWHERE groups.id = :groupId\n",
  params: ["groupId"],
  cardinality: "none",
  text: "DELETE FROM public.groups\nWHERE groups.id = $1",
  order: ["groupId"],
  marks: [[44,46]],
  inputs: {"groupId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/private/auth_queries/rbac/delete_group_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deleteGroupById.Params, deleteGroupById.Row, "none", "postgres", deleteGroupById.QueryError> & QueryColumns<deleteGroupById.Row> & {
  readonly source: string;
  readonly "~standard": deleteGroupById.StandardQuery;
};
export declare namespace deleteGroupById {
  type Params = { groupId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const deleteGroupMember = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "DELETE FROM public.group_members\nWHERE group_members.group_id = :groupId\n  AND group_members.user_id = :userId\n",
  params: ["groupId","userId"],
  cardinality: "none",
  text: "DELETE FROM public.group_members\nWHERE group_members.group_id = $1\n  AND group_members.user_id = $2",
  order: ["groupId","userId"],
  marks: [[64,66],[97,99]],
  inputs: {"groupId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/private/auth_queries/rbac/delete_group_member.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deleteGroupMember.Params, deleteGroupMember.Row, "none", "postgres", deleteGroupMember.QueryError> & QueryColumns<deleteGroupMember.Row> & {
  readonly source: string;
  readonly "~standard": deleteGroupMember.StandardQuery;
};
export declare namespace deleteGroupMember {
  type Params = { groupId: string; userId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const deleteGroupRoleBindings = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "DELETE FROM public.role_bindings\nWHERE role_bindings.principal_type = 'group'\n  AND role_bindings.principal_id = :groupId\n",
  params: ["groupId"],
  cardinality: "none",
  text: "DELETE FROM public.role_bindings\nWHERE role_bindings.principal_type = 'group'\n  AND role_bindings.principal_id = $1",
  order: ["groupId"],
  marks: [[113,115]],
  inputs: {"groupId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/private/auth_queries/rbac/delete_group_role_bindings.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deleteGroupRoleBindings.Params, deleteGroupRoleBindings.Row, "none", "postgres", deleteGroupRoleBindings.QueryError> & QueryColumns<deleteGroupRoleBindings.Row> & {
  readonly source: string;
  readonly "~standard": deleteGroupRoleBindings.StandardQuery;
};
export declare namespace deleteGroupRoleBindings {
  type Params = { groupId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const deleteNonSsoIdentitiesForUser = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "DELETE FROM auth_cf.identities\nWHERE user_id = :userId\n  AND provider <> ALL(:authorizedSsoProviders::text[])\n",
  params: ["userId","authorizedSsoProviders"],
  cardinality: "none",
  text: "DELETE FROM auth_cf.identities\nWHERE user_id = $1\n  AND provider <> ALL($2::text[])",
  order: ["userId","authorizedSsoProviders"],
  marks: [[47,49],[72,74]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"authorizedSsoProviders":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/private/auth_queries/sso/delete_non_sso_identities_for_user.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deleteNonSsoIdentitiesForUser.Params, deleteNonSsoIdentitiesForUser.Row, "none", "postgres", deleteNonSsoIdentitiesForUser.QueryError> & QueryColumns<deleteNonSsoIdentitiesForUser.Row> & {
  readonly source: string;
  readonly "~standard": deleteNonSsoIdentitiesForUser.StandardQuery;
};
export declare namespace deleteNonSsoIdentitiesForUser {
  type Params = { userId: string; authorizedSsoProviders: string[] };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { table: "identities" };
    "23514": { table: "identities" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const deleteOrgChannelPermissionOverrides = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :bindingId::uuid AS binding_id,\n         :orgId::uuid AS org_id,\n         :principalType::text AS principal_type,\n         :principalId::uuid AS principal_id\n)\nDELETE FROM public.channel_permission_overrides AS overrides\nUSING input,\n      public.channels AS channels\nINNER JOIN public.apps AS apps\n  ON apps.app_id = channels.app_id\nWHERE overrides.channel_id = channels.id\n  AND apps.owner_org = input.org_id\n  AND overrides.principal_type = input.principal_type\n  AND overrides.principal_id = input.principal_id\n  AND NOT EXISTS (\n    SELECT 1\n    FROM public.role_bindings AS remaining_bindings\n    WHERE remaining_bindings.id <> input.binding_id\n      AND remaining_bindings.principal_type = input.principal_type\n      AND remaining_bindings.principal_id = input.principal_id\n      AND remaining_bindings.org_id = input.org_id\n      AND (remaining_bindings.expires_at IS NULL OR remaining_bindings.expires_at > now())\n  )\n",
  params: ["bindingId","orgId","principalType","principalId"],
  cardinality: "none",
  text: "WITH input AS (\n  SELECT $1::uuid AS binding_id,\n         $2::uuid AS org_id,\n         $3::text AS principal_type,\n         $4::uuid AS principal_id\n)\nDELETE FROM public.channel_permission_overrides AS overrides\nUSING input,\n      public.channels AS channels\nINNER JOIN public.apps AS apps\n  ON apps.app_id = channels.app_id\nWHERE overrides.channel_id = channels.id\n  AND apps.owner_org = input.org_id\n  AND overrides.principal_type = input.principal_type\n  AND overrides.principal_id = input.principal_id\n  AND NOT EXISTS (\n    SELECT 1\n    FROM public.role_bindings AS remaining_bindings\n    WHERE remaining_bindings.id <> input.binding_id\n      AND remaining_bindings.principal_type = input.principal_type\n      AND remaining_bindings.principal_id = input.principal_id\n      AND remaining_bindings.org_id = input.org_id\n      AND (remaining_bindings.expires_at IS NULL OR remaining_bindings.expires_at > now())\n  )",
  order: ["bindingId","orgId","principalType","principalId"],
  marks: [[25,27],[58,60],[87,89],[124,126]],
  inputs: {"bindingId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"principalType":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"principalId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/private/auth_queries/rbac/delete_org_channel_permission_overrides.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deleteOrgChannelPermissionOverrides.Params, deleteOrgChannelPermissionOverrides.Row, "none", "postgres", deleteOrgChannelPermissionOverrides.QueryError> & QueryColumns<deleteOrgChannelPermissionOverrides.Row> & {
  readonly source: string;
  readonly "~standard": deleteOrgChannelPermissionOverrides.StandardQuery;
};
export declare namespace deleteOrgChannelPermissionOverrides {
  type Params = { bindingId: string; orgId: string; principalType: string; principalId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const deleteOrgUserMembership = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "DELETE FROM public.org_users\nWHERE user_id = :userId\n  AND org_id = :orgId\n",
  params: ["userId","orgId"],
  cardinality: "none",
  text: "DELETE FROM public.org_users\nWHERE user_id = $1\n  AND org_id = $2",
  order: ["userId","orgId"],
  marks: [[45,47],[63,65]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/private/auth_queries/sso/delete_org_user_membership.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deleteOrgUserMembership.Params, deleteOrgUserMembership.Row, "none", "postgres", deleteOrgUserMembership.QueryError> & QueryColumns<deleteOrgUserMembership.Row> & {
  readonly source: string;
  readonly "~standard": deleteOrgUserMembership.StandardQuery;
};
export declare namespace deleteOrgUserMembership {
  type Params = { userId: string; orgId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const deleteOrgUsersForUser = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "DELETE FROM public.org_users\nWHERE user_id = :userId\n",
  params: ["userId"],
  cardinality: "none",
  text: "DELETE FROM public.org_users\nWHERE user_id = $1",
  order: ["userId"],
  marks: [[45,47]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/private/auth_queries/invitations/delete_org_users_for_user.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deleteOrgUsersForUser.Params, deleteOrgUsersForUser.Row, "none", "postgres", deleteOrgUsersForUser.QueryError> & QueryColumns<deleteOrgUsersForUser.Row> & {
  readonly source: string;
  readonly "~standard": deleteOrgUsersForUser.StandardQuery;
};
export declare namespace deleteOrgUsersForUser {
  type Params = { userId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const deleteRoleBindingById = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "DELETE FROM public.role_bindings\nWHERE role_bindings.id = :bindingId\n",
  params: ["bindingId"],
  cardinality: "none",
  text: "DELETE FROM public.role_bindings\nWHERE role_bindings.id = $1",
  order: ["bindingId"],
  marks: [[58,60]],
  inputs: {"bindingId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/private/auth_queries/rbac/delete_role_binding_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deleteRoleBindingById.Params, deleteRoleBindingById.Row, "none", "postgres", deleteRoleBindingById.QueryError> & QueryColumns<deleteRoleBindingById.Row> & {
  readonly source: string;
  readonly "~standard": deleteRoleBindingById.StandardQuery;
};
export declare namespace deleteRoleBindingById {
  type Params = { bindingId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const deleteRoleBindingsForUser = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "DELETE FROM public.role_bindings\nWHERE principal_type = :principalType\n  AND principal_id = :principalId\n",
  params: ["principalType","principalId"],
  cardinality: "none",
  text: "DELETE FROM public.role_bindings\nWHERE principal_type = $1\n  AND principal_id = $2",
  order: ["principalType","principalId"],
  marks: [[56,58],[80,82]],
  inputs: {"principalType":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"principalId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/private/auth_queries/invitations/delete_role_bindings_for_user.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deleteRoleBindingsForUser.Params, deleteRoleBindingsForUser.Row, "none", "postgres", deleteRoleBindingsForUser.QueryError> & QueryColumns<deleteRoleBindingsForUser.Row> & {
  readonly source: string;
  readonly "~standard": deleteRoleBindingsForUser.StandardQuery;
};
export declare namespace deleteRoleBindingsForUser {
  type Params = { principalType: string; principalId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const deleteSsoProviderById = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "DELETE FROM public.sso_providers\nWHERE id = :id\n",
  params: ["id"],
  cardinality: "none",
  text: "DELETE FROM public.sso_providers\nWHERE id = $1",
  order: ["id"],
  marks: [[44,46]],
  inputs: {"id":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/private/auth_queries/sso/delete_sso_provider_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deleteSsoProviderById.Params, deleteSsoProviderById.Row, "none", "postgres", deleteSsoProviderById.QueryError> & QueryColumns<deleteSsoProviderById.Row> & {
  readonly source: string;
  readonly "~standard": deleteSsoProviderById.StandardQuery;
};
export declare namespace deleteSsoProviderById {
  type Params = { id: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const deleteSsoProviderOrgLink = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "DELETE FROM public.sso_provider_org_links\nWHERE sso_provider_id = :providerId\n  AND org_id = :orgId\nRETURNING 1 AS ok\n",
  params: ["providerId","orgId"],
  cardinality: "maybeOne",
  text: "DELETE FROM public.sso_provider_org_links\nWHERE sso_provider_id = $1\n  AND org_id = $2\nRETURNING 1 AS ok",
  order: ["providerId","orgId"],
  marks: [[66,68],[84,86]],
  inputs: {"providerId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["ok","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "ok": v[0] }),
  source: "supabase/functions/_backend/private/auth_queries/sso/delete_sso_provider_org_link.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deleteSsoProviderOrgLink.Params, deleteSsoProviderOrgLink.Row, "maybeOne", "postgres", deleteSsoProviderOrgLink.QueryError> & QueryColumns<deleteSsoProviderOrgLink.Row> & {
  readonly source: string;
  readonly "~standard": deleteSsoProviderOrgLink.StandardQuery;
};
export declare namespace deleteSsoProviderOrgLink {
  type Params = { providerId: string; orgId: string };
  type Row = { ok: 1 };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "created_at" | "id" | "org_id" | "sso_provider_id" | "updated_at"; table: "sso_provider_org_links" };
    "23503": { constraint: "sso_provider_org_links_linked_by_fkey" | "sso_provider_org_links_org_id_fkey" | "sso_provider_org_links_sso_provider_id_fkey"; table: "orgs" | "sso_provider_org_links" | "sso_providers" | "users" };
    "23505": { constraint: "sso_provider_org_links_pkey" | "sso_provider_org_links_provider_org_key"; table: "sso_provider_org_links" };
    "23514": { constraint: "sso_provider_org_links_role_mapping_object_check"; table: "sso_provider_org_links" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "ok"; decode(value: string): 1 }] } }
}

export const deleteStaleSsoMappedAppRoleBindings = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "DELETE FROM public.role_bindings rb\nUSING public.roles r\nWHERE r.id = rb.role_id\n  AND rb.principal_type = public.rbac_principal_user()\n  AND rb.principal_id = :userId\n  AND rb.scope_type = public.rbac_scope_app()\n  AND rb.app_id = ANY(:managedAppIds::uuid[])\n  AND r.name IS DISTINCT FROM (:appRoles::jsonb ->> rb.app_id::text)\n",
  params: ["userId","managedAppIds","appRoles"],
  cardinality: "none",
  text: "DELETE FROM public.role_bindings rb\nUSING public.roles r\nWHERE r.id = rb.role_id\n  AND rb.principal_type = public.rbac_principal_user()\n  AND rb.principal_id = $1\n  AND rb.scope_type = public.rbac_scope_app()\n  AND rb.app_id = ANY($2::uuid[])\n  AND r.name IS DISTINCT FROM ($3::jsonb ->> rb.app_id::text)",
  order: ["userId","managedAppIds","appRoles"],
  marks: [[160,162],[231,233],[274,276]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"managedAppIds":{"type":{"kind":"array","element":{"type":{"kind":"uuid","label":"uuid"},"nullable":true},"label":"_uuid"},"kind":"text[]","nullable":false},"appRoles":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false}},
  columns: [],
  jsonWriter: reylo.jsonWriter,
  source: "supabase/functions/_backend/private/auth_queries/sso/delete_stale_sso_mapped_app_role_bindings.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deleteStaleSsoMappedAppRoleBindings.Params, deleteStaleSsoMappedAppRoleBindings.Row, "none", "postgres", deleteStaleSsoMappedAppRoleBindings.QueryError> & QueryColumns<deleteStaleSsoMappedAppRoleBindings.Row> & {
  readonly source: string;
  readonly "~standard": deleteStaleSsoMappedAppRoleBindings.StandardQuery;
};
export declare namespace deleteStaleSsoMappedAppRoleBindings {
  type Params = { userId: string; managedAppIds: string[]; appRoles: JsonInput };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const deleteUserById = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "DELETE FROM public.users\nWHERE id = :userId\n",
  params: ["userId"],
  cardinality: "none",
  text: "DELETE FROM public.users\nWHERE id = $1",
  order: ["userId"],
  marks: [[36,38]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/private/auth_queries/invitations/delete_user_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deleteUserById.Params, deleteUserById.Row, "none", "postgres", deleteUserById.QueryError> & QueryColumns<deleteUserById.Row> & {
  readonly source: string;
  readonly "~standard": deleteUserById.StandardQuery;
};
export declare namespace deleteUserById {
  type Params = { userId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const deleteUserGroupMembershipsInSet = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "DELETE FROM public.group_members\nWHERE user_id = :userId\n  AND group_id = ANY(:groupIds::uuid[])\n",
  params: ["userId","groupIds"],
  cardinality: "none",
  text: "DELETE FROM public.group_members\nWHERE user_id = $1\n  AND group_id = ANY($2::uuid[])",
  order: ["userId","groupIds"],
  marks: [[49,51],[73,75]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"groupIds":{"type":{"kind":"array","element":{"type":{"kind":"uuid","label":"uuid"},"nullable":true},"label":"_uuid"},"kind":"text[]","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/private/auth_queries/sso/delete_user_group_memberships_in_set.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deleteUserGroupMembershipsInSet.Params, deleteUserGroupMembershipsInSet.Row, "none", "postgres", deleteUserGroupMembershipsInSet.QueryError> & QueryColumns<deleteUserGroupMembershipsInSet.Row> & {
  readonly source: string;
  readonly "~standard": deleteUserGroupMembershipsInSet.StandardQuery;
};
export declare namespace deleteUserGroupMembershipsInSet {
  type Params = { userId: string; groupIds: string[] };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const deleteUserOrgGroupMemberships = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "DELETE FROM public.group_members gm\nUSING public.groups g\nWHERE g.id = gm.group_id\n  AND g.org_id = :orgId\n  AND gm.user_id = :userId\n",
  params: ["orgId","userId"],
  cardinality: "none",
  text: "DELETE FROM public.group_members gm\nUSING public.groups g\nWHERE g.id = gm.group_id\n  AND g.org_id = $1\n  AND gm.user_id = $2",
  order: ["orgId","userId"],
  marks: [[100,102],[122,124]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/private/auth_queries/sso/delete_user_org_group_memberships.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deleteUserOrgGroupMemberships.Params, deleteUserOrgGroupMemberships.Row, "none", "postgres", deleteUserOrgGroupMemberships.QueryError> & QueryColumns<deleteUserOrgGroupMemberships.Row> & {
  readonly source: string;
  readonly "~standard": deleteUserOrgGroupMemberships.StandardQuery;
};
export declare namespace deleteUserOrgGroupMemberships {
  type Params = { orgId: string; userId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const deleteUserOrgScopeRoleBindings = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "DELETE FROM public.role_bindings\nWHERE principal_type = public.rbac_principal_user()\n  AND principal_id = :userId\n  AND scope_type = public.rbac_scope_org()\n  AND org_id = :orgId\n",
  params: ["userId","orgId"],
  cardinality: "none",
  text: "DELETE FROM public.role_bindings\nWHERE principal_type = public.rbac_principal_user()\n  AND principal_id = $1\n  AND scope_type = public.rbac_scope_org()\n  AND org_id = $2",
  order: ["userId","orgId"],
  marks: [[106,108],[167,169]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/private/auth_queries/sso/delete_user_org_scope_role_bindings.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deleteUserOrgScopeRoleBindings.Params, deleteUserOrgScopeRoleBindings.Row, "none", "postgres", deleteUserOrgScopeRoleBindings.QueryError> & QueryColumns<deleteUserOrgScopeRoleBindings.Row> & {
  readonly source: string;
  readonly "~standard": deleteUserOrgScopeRoleBindings.StandardQuery;
};
export declare namespace deleteUserOrgScopeRoleBindings {
  type Params = { userId: string; orgId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const denyAgentIdentityRegistration = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.agent_identity_registrations\nSET status = 'denied',\n    claim_attempt_token_hash = NULL,\n    user_code_hash = NULL\nWHERE id = :registrationId\n",
  params: ["registrationId"],
  cardinality: "none",
  text: "UPDATE public.agent_identity_registrations\nSET status = 'denied',\n    claim_attempt_token_hash = NULL,\n    user_code_hash = NULL\nWHERE id = $1",
  order: ["registrationId"],
  marks: [[140,142]],
  inputs: {"registrationId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/private/auth_queries/auth/deny_agent_identity_registration.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<denyAgentIdentityRegistration.Params, denyAgentIdentityRegistration.Row, "none", "postgres", denyAgentIdentityRegistration.QueryError> & QueryColumns<denyAgentIdentityRegistration.Row> & {
  readonly source: string;
  readonly "~standard": denyAgentIdentityRegistration.StandardQuery;
};
export declare namespace denyAgentIdentityRegistration {
  type Params = { registrationId: string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "claim_token_hash" | "created_at" | "encrypted_private_key" | "expires_at" | "id" | "login_hint" | "public_key" | "registration_type" | "status" | "user_code_attempts"; table: "agent_identity_registrations" };
    "23503": { constraint: "agent_identity_registrations_apikey_id_fkey" | "agent_identity_registrations_code_verified_by_fkey" | "agent_identity_registrations_user_id_fkey"; table: "agent_identity_registrations" | "apikeys" | "users" };
    "23505": { constraint: "agent_identity_registrations_claim_attempt_token_hash_idx" | "agent_identity_registrations_claim_token_hash_idx" | "agent_identity_registrations_pkey"; table: "agent_identity_registrations" };
    "23514": { constraint: "agent_identity_registrations_status_check" | "agent_identity_registrations_type_check"; table: "agent_identity_registrations" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const denyMcpOauthRequest = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.mcp_oauth_requests\nSET status = 'denied'\nWHERE id = :requestId\n  AND status = 'pending'\nRETURNING redirect_uri, state, issuer\n",
  params: ["requestId"],
  cardinality: "maybeOne",
  text: "UPDATE public.mcp_oauth_requests\nSET status = 'denied'\nWHERE id = $1\n  AND status = 'pending'\nRETURNING redirect_uri, state, issuer",
  order: ["requestId"],
  marks: [[66,68]],
  inputs: {"requestId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["redirect_uri","text"],["state","text"],["issuer","text"]],
  row: (v) => ({ "redirect_uri": v[0], "state": v[1], "issuer": v[2] }),
  source: "supabase/functions/_backend/private/auth_queries/auth/deny_mcp_oauth_request.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<denyMcpOauthRequest.Params, denyMcpOauthRequest.Row, "maybeOne", "postgres", denyMcpOauthRequest.QueryError> & QueryColumns<denyMcpOauthRequest.Row> & {
  readonly source: string;
  readonly "~standard": denyMcpOauthRequest.StandardQuery;
};
export declare namespace denyMcpOauthRequest {
  type Params = { requestId: string };
  type Row = { redirect_uri: string; state: string | null; issuer: string };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "client_id" | "client_name" | "code_challenge" | "created_at" | "expires_at" | "id" | "issuer" | "redirect_uri" | "status"; table: "mcp_oauth_requests" };
    "23503": { constraint: "mcp_oauth_requests_apikey_id_fkey" | "mcp_oauth_requests_user_id_fkey"; table: "apikeys" | "mcp_oauth_requests" | "users" };
    "23505": { constraint: "mcp_oauth_requests_code_hash_idx" | "mcp_oauth_requests_pkey" | "mcp_oauth_requests_refresh_token_hash_idx"; table: "mcp_oauth_requests" };
    "23514": { constraint: "mcp_oauth_requests_status_check"; table: "mcp_oauth_requests" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "redirect_uri"; decode(value: string): string }, { readonly name: "state"; decode(value: string): string }, { readonly name: "issuer"; decode(value: string): string }] } }
}

export const findActiveSsoProviderByDomain = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, org_id, domain, status, provider_id, role_mapping\nFROM public.sso_providers\nWHERE domain = :domain\n  AND status = 'active'\n",
  params: ["domain"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT id, org_id, domain, status, provider_id, role_mapping\nFROM public.sso_providers\nWHERE domain = $1\n  AND status = 'active'",
  order: ["domain"],
  marks: [[102,104]],
  inputs: {"domain":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"],["org_id","text"],["domain","text"],["status","text"],["provider_id","text"],["role_mapping","json"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "id": v[0], "org_id": v[1], "domain": v[2], "status": v[3], "provider_id": v[4], "role_mapping": v[5] }),
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/sso/find_active_sso_provider_by_domain.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findActiveSsoProviderByDomain.Params, findActiveSsoProviderByDomain.Row, "maybeOne", "postgres", findActiveSsoProviderByDomain.QueryError> & QueryColumns<findActiveSsoProviderByDomain.Row> & {
  readonly source: string;
  readonly "~standard": findActiveSsoProviderByDomain.StandardQuery;
};
export declare namespace findActiveSsoProviderByDomain {
  type Params = { domain: string };
  type Row = {
    id: string;
    org_id: string;
    domain: string;
    status: "pending_verification" | "verified" | "active" | "disabled";
    provider_id: string | null;
    /** Optional SAML attribute to org role/group mapping applied on every SSO login. NULL = legacy behavior (org_member for new members). */
    role_mapping: Record<string, Json> | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "domain"; decode(value: string): string }, { readonly name: "status"; decode(value: string): "pending_verification" | "verified" | "active" | "disabled" }, { readonly name: "provider_id"; decode(value: string): string }, { readonly name: "role_mapping"; decode(value: string): Record<string, Json> }] } }
}

export const findActiveUserOrgRoleBinding = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT role_bindings.id\nFROM public.role_bindings\nWHERE role_bindings.principal_type = 'user'\n  AND role_bindings.principal_id = :userId\n  AND role_bindings.org_id = :orgId\n  AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())\nLIMIT 1\n",
  params: ["userId","orgId"],
  cardinality: "maybeOne",
  text: "SELECT role_bindings.id\nFROM public.role_bindings\nWHERE role_bindings.principal_type = 'user'\n  AND role_bindings.principal_id = $1\n  AND role_bindings.org_id = $2\n  AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())\nLIMIT 1",
  order: ["userId","orgId"],
  marks: [[129,131],[161,163]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/private/auth_queries/rbac/find_active_user_org_role_binding.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findActiveUserOrgRoleBinding.Params, findActiveUserOrgRoleBinding.Row, "maybeOne", "postgres", findActiveUserOrgRoleBinding.QueryError> & QueryColumns<findActiveUserOrgRoleBinding.Row> & {
  readonly source: string;
  readonly "~standard": findActiveUserOrgRoleBinding.StandardQuery;
};
export declare namespace findActiveUserOrgRoleBinding {
  type Params = { userId: string; orgId: string };
  type Row = { id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

export const findActiveUserOrgRoleBindingWithRole = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT role_bindings.id\nFROM public.role_bindings\nINNER JOIN public.roles ON (role_bindings.role_id = roles.id AND role_bindings.scope_type = roles.scope_type)\nWHERE role_bindings.principal_type = 'user'\n  AND role_bindings.principal_id = :principalId\n  AND role_bindings.org_id = :orgId\n  AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())\nLIMIT 1\n",
  params: ["principalId","orgId"],
  cardinality: "maybeOne",
  text: "SELECT role_bindings.id\nFROM public.role_bindings\nINNER JOIN public.roles ON (role_bindings.role_id = roles.id AND role_bindings.scope_type = roles.scope_type)\nWHERE role_bindings.principal_type = 'user'\n  AND role_bindings.principal_id = $1\n  AND role_bindings.org_id = $2\n  AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())\nLIMIT 1",
  order: ["principalId","orgId"],
  marks: [[239,241],[271,273]],
  inputs: {"principalId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/private/auth_queries/rbac/find_active_user_org_role_binding_with_role.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findActiveUserOrgRoleBindingWithRole.Params, findActiveUserOrgRoleBindingWithRole.Row, "maybeOne", "postgres", findActiveUserOrgRoleBindingWithRole.QueryError> & QueryColumns<findActiveUserOrgRoleBindingWithRole.Row> & {
  readonly source: string;
  readonly "~standard": findActiveUserOrgRoleBindingWithRole.StandardQuery;
};
export declare namespace findActiveUserOrgRoleBindingWithRole {
  type Params = { principalId: string; orgId: string };
  type Row = { id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

export const findAgentIdentityRegistration = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, login_hint, status, public_key, user_code_hash, user_code_attempts, code_verified_by, expires_at,\n  (status = 'pending' AND expires_at > now() AND user_code_expires_at > now()) AS usable\nFROM public.agent_identity_registrations\nWHERE claim_attempt_token_hash = :claimAttemptTokenHash\n",
  params: ["claimAttemptTokenHash"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT id, login_hint, status, public_key, user_code_hash, user_code_attempts, code_verified_by, expires_at,\n  (status = 'pending' AND expires_at > now() AND user_code_expires_at > now()) AS usable\nFROM public.agent_identity_registrations\nWHERE claim_attempt_token_hash = $1",
  order: ["claimAttemptTokenHash"],
  marks: [[272,274]],
  inputs: {"claimAttemptTokenHash":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"],["login_hint","text"],["status","text"],["public_key","text"],["user_code_hash","text"],["user_code_attempts","int"],["code_verified_by","text"],["expires_at","timestamptz"],["usable","bool"]],
  readers: { bool: reylo.readBool, int: reylo.readNumber, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "login_hint": v[1], "status": v[2], "public_key": v[3], "user_code_hash": v[4], "user_code_attempts": v[5], "code_verified_by": v[6], "expires_at": v[7], "usable": v[8] }),
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/auth/find_agent_identity_registration.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findAgentIdentityRegistration.Params, findAgentIdentityRegistration.Row, "maybeOne", "postgres", findAgentIdentityRegistration.QueryError> & QueryColumns<findAgentIdentityRegistration.Row> & {
  readonly source: string;
  readonly "~standard": findAgentIdentityRegistration.StandardQuery;
};
export declare namespace findAgentIdentityRegistration {
  type Params = { claimAttemptTokenHash: string };
  type Row = { id: string; login_hint: string; status: "pending" | "approved" | "denied" | "exchanged"; public_key: string; user_code_hash: string | null; user_code_attempts: number; code_verified_by: string | null; expires_at: string; usable: boolean | null };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "login_hint"; decode(value: string): string }, { readonly name: "status"; decode(value: string): "pending" | "approved" | "denied" | "exchanged" }, { readonly name: "public_key"; decode(value: string): string }, { readonly name: "user_code_hash"; decode(value: string): string }, { readonly name: "user_code_attempts"; decode(value: string): number }, { readonly name: "code_verified_by"; decode(value: string): string }, { readonly name: "expires_at"; decode(value: string): string }, { readonly name: "usable"; decode(value: string): boolean }] } }
}

export const findAgentIdentityRegistrationForUpdate = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, login_hint, status, public_key, user_code_hash, user_code_attempts, code_verified_by, expires_at,\n  (status = 'pending' AND expires_at > now() AND user_code_expires_at > now()) AS usable\nFROM public.agent_identity_registrations\nWHERE claim_attempt_token_hash = :claimAttemptTokenHash\nFOR UPDATE\n",
  params: ["claimAttemptTokenHash"],
  cardinality: "maybeOne",
  text: "SELECT id, login_hint, status, public_key, user_code_hash, user_code_attempts, code_verified_by, expires_at,\n  (status = 'pending' AND expires_at > now() AND user_code_expires_at > now()) AS usable\nFROM public.agent_identity_registrations\nWHERE claim_attempt_token_hash = $1\nFOR UPDATE",
  order: ["claimAttemptTokenHash"],
  marks: [[272,274]],
  inputs: {"claimAttemptTokenHash":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"],["login_hint","text"],["status","text"],["public_key","text"],["user_code_hash","text"],["user_code_attempts","int"],["code_verified_by","text"],["expires_at","timestamptz"],["usable","bool"]],
  readers: { bool: reylo.readBool, int: reylo.readNumber, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "login_hint": v[1], "status": v[2], "public_key": v[3], "user_code_hash": v[4], "user_code_attempts": v[5], "code_verified_by": v[6], "expires_at": v[7], "usable": v[8] }),
  outer: {"lock":true},
  source: "supabase/functions/_backend/private/auth_queries/auth/find_agent_identity_registration_for_update.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findAgentIdentityRegistrationForUpdate.Params, findAgentIdentityRegistrationForUpdate.Row, "maybeOne", "postgres", findAgentIdentityRegistrationForUpdate.QueryError> & QueryColumns<findAgentIdentityRegistrationForUpdate.Row> & {
  readonly source: string;
  readonly "~standard": findAgentIdentityRegistrationForUpdate.StandardQuery;
};
export declare namespace findAgentIdentityRegistrationForUpdate {
  type Params = { claimAttemptTokenHash: string };
  type Row = { id: string; login_hint: string; status: "pending" | "approved" | "denied" | "exchanged"; public_key: string; user_code_hash: string | null; user_code_attempts: number; code_verified_by: string | null; expires_at: string; usable: boolean | null };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "login_hint"; decode(value: string): string }, { readonly name: "status"; decode(value: string): "pending" | "approved" | "denied" | "exchanged" }, { readonly name: "public_key"; decode(value: string): string }, { readonly name: "user_code_hash"; decode(value: string): string }, { readonly name: "user_code_attempts"; decode(value: string): number }, { readonly name: "code_verified_by"; decode(value: string): string }, { readonly name: "expires_at"; decode(value: string): string }, { readonly name: "usable"; decode(value: string): boolean }] } }
}

export const findApikeyUserByRbacId = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT apikeys.user_id\nFROM public.apikeys\nWHERE apikeys.rbac_id = :rbacId\nLIMIT 1\n",
  params: ["rbacId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT apikeys.user_id\nFROM public.apikeys\nWHERE apikeys.rbac_id = $1\nLIMIT 1",
  order: ["rbacId"],
  marks: [[67,69]],
  inputs: {"rbacId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["user_id","text"]],
  row: (v) => ({ "user_id": v[0] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/private/auth_queries/rbac/find_apikey_user_by_rbac_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findApikeyUserByRbacId.Params, findApikeyUserByRbacId.Row, "maybeOne", "postgres", findApikeyUserByRbacId.QueryError> & QueryColumns<findApikeyUserByRbacId.Row> & {
  readonly source: string;
  readonly "~standard": findApikeyUserByRbacId.StandardQuery;
};
export declare namespace findApikeyUserByRbacId {
  type Params = { rbacId: string };
  type Row = { user_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "user_id"; decode(value: string): string }] } }
}

export const findAppByIdAndOrg = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT apps.id,\n       apps.app_id AS \"publicAppId\"\nFROM public.apps\nWHERE apps.id = :appId\n  AND apps.owner_org = :orgId\nLIMIT 1\n",
  params: ["appId","orgId"],
  cardinality: "maybeOne",
  text: "SELECT apps.id,\n       apps.app_id AS \"publicAppId\"\nFROM public.apps\nWHERE apps.id = $1\n  AND apps.owner_org = $2\nLIMIT 1",
  order: ["appId","orgId"],
  marks: [[85,87],[111,113]],
  inputs: {"appId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["publicAppId","text"]],
  row: (v) => ({ "id": v[0], "publicAppId": v[1] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/private/auth_queries/rbac/find_app_by_id_and_org.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findAppByIdAndOrg.Params, findAppByIdAndOrg.Row, "maybeOne", "postgres", findAppByIdAndOrg.QueryError> & QueryColumns<findAppByIdAndOrg.Row> & {
  readonly source: string;
  readonly "~standard": findAppByIdAndOrg.StandardQuery;
};
export declare namespace findAppByIdAndOrg {
  type Params = { appId: string; orgId: string };
  type Row = {
    /** UUID scope id for RBAC (app-level roles reference this id). */
    id: string;
    publicAppId: string;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "publicAppId"; decode(value: string): string }] } }
}

export const findAppPublicIdAndOrgById = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT apps.app_id AS \"publicAppId\",\n       apps.owner_org AS \"ownerOrg\"\nFROM public.apps\nWHERE apps.id = :appId\nLIMIT 1\n",
  params: ["appId"],
  cardinality: "maybeOne",
  text: "SELECT apps.app_id AS \"publicAppId\",\n       apps.owner_org AS \"ownerOrg\"\nFROM public.apps\nWHERE apps.id = $1\nLIMIT 1",
  order: ["appId"],
  marks: [[106,108]],
  inputs: {"appId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["publicAppId","text"],["ownerOrg","text"]],
  row: (v) => ({ "publicAppId": v[0], "ownerOrg": v[1] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/private/auth_queries/rbac/find_app_public_id_and_org_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findAppPublicIdAndOrgById.Params, findAppPublicIdAndOrgById.Row, "maybeOne", "postgres", findAppPublicIdAndOrgById.QueryError> & QueryColumns<findAppPublicIdAndOrgById.Row> & {
  readonly source: string;
  readonly "~standard": findAppPublicIdAndOrgById.StandardQuery;
};
export declare namespace findAppPublicIdAndOrgById {
  type Params = { appId: string };
  type Row = { publicAppId: string; ownerOrg: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "publicAppId"; decode(value: string): string }, { readonly name: "ownerOrg"; decode(value: string): string }] } }
}

export const findAppPublicIdAndOrgByIdAndOrg = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT apps.app_id AS \"publicAppId\",\n       apps.owner_org AS \"ownerOrg\"\nFROM public.apps\nWHERE apps.id = :appId\n  AND apps.owner_org = :orgId\nLIMIT 1\n",
  params: ["appId","orgId"],
  cardinality: "maybeOne",
  text: "SELECT apps.app_id AS \"publicAppId\",\n       apps.owner_org AS \"ownerOrg\"\nFROM public.apps\nWHERE apps.id = $1\n  AND apps.owner_org = $2\nLIMIT 1",
  order: ["appId","orgId"],
  marks: [[106,108],[132,134]],
  inputs: {"appId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["publicAppId","text"],["ownerOrg","text"]],
  row: (v) => ({ "publicAppId": v[0], "ownerOrg": v[1] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/private/auth_queries/rbac/find_app_public_id_and_org_by_id_and_org.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findAppPublicIdAndOrgByIdAndOrg.Params, findAppPublicIdAndOrgByIdAndOrg.Row, "maybeOne", "postgres", findAppPublicIdAndOrgByIdAndOrg.QueryError> & QueryColumns<findAppPublicIdAndOrgByIdAndOrg.Row> & {
  readonly source: string;
  readonly "~standard": findAppPublicIdAndOrgByIdAndOrg.StandardQuery;
};
export declare namespace findAppPublicIdAndOrgByIdAndOrg {
  type Params = { appId: string; orgId: string };
  type Row = { publicAppId: string; ownerOrg: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "publicAppId"; decode(value: string): string }, { readonly name: "ownerOrg"; decode(value: string): string }] } }
}

export const findAuthUserEmailByEmail = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT email\nFROM auth_cf.users\nWHERE email IS NOT NULL\n  AND lower(email) = lower(:email)\nORDER BY created_at ASC, id ASC\nLIMIT 1\n",
  params: ["email"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT email\nFROM auth_cf.users\nWHERE email IS NOT NULL\n  AND lower(email) = lower($1)\nORDER BY created_at ASC, id ASC\nLIMIT 1",
  order: ["email"],
  marks: [[83,85]],
  inputs: {"email":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["email","text"]],
  row: (v) => ({ "email": v[0] }),
  outer: {"order":true,"limit":true},
  source: "supabase/functions/_backend/private/auth_queries/auth/find_auth_user_email_by_email.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findAuthUserEmailByEmail.Params, findAuthUserEmailByEmail.Row, "maybeOne", "postgres", findAuthUserEmailByEmail.QueryError> & QueryColumns<findAuthUserEmailByEmail.Row> & {
  readonly source: string;
  readonly "~standard": findAuthUserEmailByEmail.StandardQuery;
};
export declare namespace findAuthUserEmailByEmail {
  type Params = { email: string };
  type Row = { email: string };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "email"; decode(value: string): string }] } }
}

export const findCanonicalAuthUserIdByEmail = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT au.id\nFROM auth_cf.users au\nLEFT JOIN public.users pu\n  ON pu.id = au.id\nWHERE lower(au.email) = lower(:email)\n  AND au.id <> :excludedUserId\n  AND au.email_confirmed_at IS NOT NULL\nORDER BY\n  CASE WHEN pu.id IS NOT NULL THEN 0 ELSE 1 END,\n  CASE WHEN EXISTS (\n    SELECT 1\n    FROM auth_cf.identities ai\n    WHERE ai.user_id = au.id\n      AND ai.provider = ANY(:trustedProviders::text[])\n  ) THEN 0 ELSE 1 END,\n  au.created_at ASC,\n  au.id ASC\nLIMIT 1\n",
  params: ["email","excludedUserId","trustedProviders"],
  cardinality: "maybeOne",
  text: "SELECT au.id\nFROM auth_cf.users au\nLEFT JOIN public.users pu\n  ON pu.id = au.id\nWHERE lower(au.email) = lower($1)\n  AND au.id <> $2\n  AND au.email_confirmed_at IS NOT NULL\nORDER BY\n  CASE WHEN pu.id IS NOT NULL THEN 0 ELSE 1 END,\n  CASE WHEN EXISTS (\n    SELECT 1\n    FROM auth_cf.identities ai\n    WHERE ai.user_id = au.id\n      AND ai.provider = ANY($3::text[])\n  ) THEN 0 ELSE 1 END,\n  au.created_at ASC,\n  au.id ASC\nLIMIT 1",
  order: ["email","excludedUserId","trustedProviders"],
  marks: [[110,112],[129,131],[352,354]],
  inputs: {"email":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"excludedUserId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"trustedProviders":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  outer: {"order":true,"limit":true},
  source: "supabase/functions/_backend/private/auth_queries/sso/find_canonical_auth_user_id_by_email.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findCanonicalAuthUserIdByEmail.Params, findCanonicalAuthUserIdByEmail.Row, "maybeOne", "postgres", findCanonicalAuthUserIdByEmail.QueryError> & QueryColumns<findCanonicalAuthUserIdByEmail.Row> & {
  readonly source: string;
  readonly "~standard": findCanonicalAuthUserIdByEmail.StandardQuery;
};
export declare namespace findCanonicalAuthUserIdByEmail {
  type Params = { email: string; excludedUserId: string; trustedProviders: string[] };
  type Row = { id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

export const findChannelByLegacyIdAndApp = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT channels.rbac_id AS \"rbacId\",\n       channels.id AS \"legacyId\"\nFROM public.channels\nWHERE channels.id = :legacyChannelId\n  AND channels.app_id = :publicAppId\n  AND channels.owner_org = :orgId\nLIMIT 1\n",
  params: ["legacyChannelId","publicAppId","orgId"],
  cardinality: "maybeOne",
  text: "SELECT channels.rbac_id AS \"rbacId\",\n       channels.id AS \"legacyId\"\nFROM public.channels\nWHERE channels.id = $1\n  AND channels.app_id = $2\n  AND channels.owner_org = $3\nLIMIT 1",
  order: ["legacyChannelId","publicAppId","orgId"],
  marks: [[111,113],[138,140],[168,170]],
  inputs: {"legacyChannelId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"publicAppId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["rbacId","text"],["legacyId","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "rbacId": v[0], "legacyId": v[1] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/private/auth_queries/rbac/find_channel_by_legacy_id_and_app.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findChannelByLegacyIdAndApp.Params, findChannelByLegacyIdAndApp.Row, "maybeOne", "postgres", findChannelByLegacyIdAndApp.QueryError> & QueryColumns<findChannelByLegacyIdAndApp.Row> & {
  readonly source: string;
  readonly "~standard": findChannelByLegacyIdAndApp.StandardQuery;
};
export declare namespace findChannelByLegacyIdAndApp {
  type Params = { legacyChannelId: number | bigint | string; publicAppId: string; orgId: string };
  type Row = {
    /** Stable UUID to bind RBAC roles to channel scope. */
    rbacId: string;
    legacyId: bigint;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "rbacId"; decode(value: string): string }, { readonly name: "legacyId"; decode(value: string): bigint }] } }
}

export const findChannelByRbacIdAndApp = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT channels.rbac_id AS \"rbacId\",\n       channels.id AS \"legacyId\"\nFROM public.channels\nWHERE channels.rbac_id = :channelRbacId\n  AND channels.app_id = :publicAppId\n  AND channels.owner_org = :orgId\nLIMIT 1\n",
  params: ["channelRbacId","publicAppId","orgId"],
  cardinality: "maybeOne",
  text: "SELECT channels.rbac_id AS \"rbacId\",\n       channels.id AS \"legacyId\"\nFROM public.channels\nWHERE channels.rbac_id = $1\n  AND channels.app_id = $2\n  AND channels.owner_org = $3\nLIMIT 1",
  order: ["channelRbacId","publicAppId","orgId"],
  marks: [[116,118],[143,145],[173,175]],
  inputs: {"channelRbacId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"publicAppId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["rbacId","text"],["legacyId","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "rbacId": v[0], "legacyId": v[1] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/private/auth_queries/rbac/find_channel_by_rbac_id_and_app.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findChannelByRbacIdAndApp.Params, findChannelByRbacIdAndApp.Row, "maybeOne", "postgres", findChannelByRbacIdAndApp.QueryError> & QueryColumns<findChannelByRbacIdAndApp.Row> & {
  readonly source: string;
  readonly "~standard": findChannelByRbacIdAndApp.StandardQuery;
};
export declare namespace findChannelByRbacIdAndApp {
  type Params = { channelRbacId: string; publicAppId: string; orgId: string };
  type Row = {
    /** Stable UUID to bind RBAC roles to channel scope. */
    rbacId: string;
    legacyId: bigint;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "rbacId"; decode(value: string): string }, { readonly name: "legacyId"; decode(value: string): bigint }] } }
}

export const findGroupInOrg = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, org_id, name, description, is_system, created_by, created_at\nFROM public.groups\nWHERE groups.id = :groupId\n  AND groups.org_id = :orgId\nLIMIT 1\n",
  params: ["groupId","orgId"],
  cardinality: "maybeOne",
  text: "SELECT id, org_id, name, description, is_system, created_by, created_at\nFROM public.groups\nWHERE groups.id = $1\n  AND groups.org_id = $2\nLIMIT 1",
  order: ["groupId","orgId"],
  marks: [[109,111],[134,136]],
  inputs: {"groupId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["org_id","text"],["name","text"],["description","text"],["is_system","bool"],["created_by","text"],["created_at","timestamptz"]],
  readers: { bool: reylo.readBool, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "org_id": v[1], "name": v[2], "description": v[3], "is_system": v[4], "created_by": v[5], "created_at": v[6] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/private/auth_queries/rbac/find_group_in_org.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findGroupInOrg.Params, findGroupInOrg.Row, "maybeOne", "postgres", findGroupInOrg.QueryError> & QueryColumns<findGroupInOrg.Row> & {
  readonly source: string;
  readonly "~standard": findGroupInOrg.StandardQuery;
};
export declare namespace findGroupInOrg {
  type Params = { groupId: string; orgId: string };
  type Row = { id: string; org_id: string; name: string; description: string | null; is_system: boolean; created_by: string | null; created_at: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "description"; decode(value: string): string }, { readonly name: "is_system"; decode(value: string): boolean }, { readonly name: "created_by"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }] } }
}

export const findGroupMemberUserId = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT group_members.user_id AS \"userId\"\nFROM public.group_members\nWHERE group_members.group_id = :groupId\n  AND group_members.user_id = :userId\nLIMIT 1\n",
  params: ["groupId","userId"],
  cardinality: "maybeOne",
  text: "SELECT group_members.user_id AS \"userId\"\nFROM public.group_members\nWHERE group_members.group_id = $1\n  AND group_members.user_id = $2\nLIMIT 1",
  order: ["groupId","userId"],
  marks: [[98,100],[131,133]],
  inputs: {"groupId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["userId","text"]],
  row: (v) => ({ "userId": v[0] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/private/auth_queries/rbac/find_group_member_user_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findGroupMemberUserId.Params, findGroupMemberUserId.Row, "maybeOne", "postgres", findGroupMemberUserId.QueryError> & QueryColumns<findGroupMemberUserId.Row> & {
  readonly source: string;
  readonly "~standard": findGroupMemberUserId.StandardQuery;
};
export declare namespace findGroupMemberUserId {
  type Params = { groupId: string; userId: string };
  type Row = { userId: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "userId"; decode(value: string): string }] } }
}

export const findOrgIdByIdLimitTwo = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id\nFROM public.orgs\nWHERE id = :orgId\nLIMIT 2\n",
  params: ["orgId"],
  cardinality: "maybeOne",
  text: "SELECT id\nFROM public.orgs\nWHERE id = $1\nLIMIT 2",
  order: ["orgId"],
  marks: [[38,40]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/private/auth_queries/invitations/find_org_id_by_id_limit_two.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findOrgIdByIdLimitTwo.Params, findOrgIdByIdLimitTwo.Row, "maybeOne", "postgres", findOrgIdByIdLimitTwo.QueryError> & QueryColumns<findOrgIdByIdLimitTwo.Row> & {
  readonly source: string;
  readonly "~standard": findOrgIdByIdLimitTwo.StandardQuery;
};
export declare namespace findOrgIdByIdLimitTwo {
  type Params = { orgId: string };
  type Row = { id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

export const findOrgOwnerSuperAdmin = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH target_org AS (\n  SELECT id, created_by\n  FROM public.orgs\n  WHERE id = :orgId\n),\ncurrent_admins AS (\n  SELECT\n    role_bindings.principal_id AS user_id,\n    auth_cf.users.email,\n    role_bindings.granted_at\n  FROM target_org\n  JOIN public.role_bindings\n    ON role_bindings.org_id = target_org.id\n    AND role_bindings.principal_type = public.rbac_principal_user()\n    AND role_bindings.scope_type = public.rbac_scope_org()\n    AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())\n  JOIN public.roles\n    ON roles.id = role_bindings.role_id\n    AND roles.name = public.rbac_role_org_super_admin()\n    AND roles.scope_type = public.rbac_scope_org()\n  JOIN auth_cf.users\n    ON auth_cf.users.id = role_bindings.principal_id\n    AND auth_cf.users.email IS NOT NULL\n)\nSELECT current_admins.user_id, current_admins.email\nFROM target_org\nJOIN current_admins ON true\nORDER BY\n  (current_admins.user_id = target_org.created_by) DESC,\n  current_admins.granted_at ASC,\n  current_admins.user_id ASC\nLIMIT 1\n",
  params: ["orgId"],
  cardinality: "maybeOne",
  text: "WITH target_org AS (\n  SELECT id, created_by\n  FROM public.orgs\n  WHERE id = $1\n),\ncurrent_admins AS (\n  SELECT\n    role_bindings.principal_id AS user_id,\n    auth_cf.users.email,\n    role_bindings.granted_at\n  FROM target_org\n  JOIN public.role_bindings\n    ON role_bindings.org_id = target_org.id\n    AND role_bindings.principal_type = public.rbac_principal_user()\n    AND role_bindings.scope_type = public.rbac_scope_org()\n    AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())\n  JOIN public.roles\n    ON roles.id = role_bindings.role_id\n    AND roles.name = public.rbac_role_org_super_admin()\n    AND roles.scope_type = public.rbac_scope_org()\n  JOIN auth_cf.users\n    ON auth_cf.users.id = role_bindings.principal_id\n    AND auth_cf.users.email IS NOT NULL\n)\nSELECT current_admins.user_id, current_admins.email\nFROM target_org\nJOIN current_admins ON true\nORDER BY\n  (current_admins.user_id = target_org.created_by) DESC,\n  current_admins.granted_at ASC,\n  current_admins.user_id ASC\nLIMIT 1",
  order: ["orgId"],
  marks: [[77,79]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["user_id","text"],["email","text"]],
  row: (v) => ({ "user_id": v[0], "email": v[1] }),
  outer: {"order":true,"limit":true},
  source: "supabase/functions/_backend/private/auth_queries/auth/find_org_owner_super_admin.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findOrgOwnerSuperAdmin.Params, findOrgOwnerSuperAdmin.Row, "maybeOne", "postgres", findOrgOwnerSuperAdmin.QueryError> & QueryColumns<findOrgOwnerSuperAdmin.Row> & {
  readonly source: string;
  readonly "~standard": findOrgOwnerSuperAdmin.StandardQuery;
};
export declare namespace findOrgOwnerSuperAdmin {
  type Params = { orgId: string };
  type Row = { user_id: string; email: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "user_id"; decode(value: string): string }, { readonly name: "email"; decode(value: string): string }] } }
}

export const findOrgRoleIdByName = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id\nFROM public.roles\nWHERE name = :roleName\n  AND scope_type = public.rbac_scope_org()\nLIMIT 1\n",
  params: ["roleName"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT id\nFROM public.roles\nWHERE name = $1\n  AND scope_type = public.rbac_scope_org()\nLIMIT 1",
  order: ["roleName"],
  marks: [[41,43]],
  inputs: {"roleName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/private/auth_queries/sso/find_org_role_id_by_name.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findOrgRoleIdByName.Params, findOrgRoleIdByName.Row, "maybeOne", "postgres", findOrgRoleIdByName.QueryError> & QueryColumns<findOrgRoleIdByName.Row> & {
  readonly source: string;
  readonly "~standard": findOrgRoleIdByName.StandardQuery;
};
export declare namespace findOrgRoleIdByName {
  type Params = { roleName: string };
  type Row = { id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

export const findOrgUserInviteMembership = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, is_invite, rbac_role_name\nFROM public.org_users\nWHERE org_id = :orgId\n  AND user_id = :userId\nLIMIT 1\n",
  params: ["orgId","userId"],
  cardinality: "maybeOne",
  text: "SELECT id, is_invite, rbac_role_name\nFROM public.org_users\nWHERE org_id = $1\n  AND user_id = $2\nLIMIT 1",
  order: ["orgId","userId"],
  marks: [[74,76],[93,95]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","int8"],["is_invite","bool"],["rbac_role_name","text"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "is_invite": v[1], "rbac_role_name": v[2] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/private/auth_queries/invitations/find_org_user_invite_membership.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findOrgUserInviteMembership.Params, findOrgUserInviteMembership.Row, "maybeOne", "postgres", findOrgUserInviteMembership.QueryError> & QueryColumns<findOrgUserInviteMembership.Row> & {
  readonly source: string;
  readonly "~standard": findOrgUserInviteMembership.StandardQuery;
};
export declare namespace findOrgUserInviteMembership {
  type Params = { orgId: string; userId: string };
  type Row = { id: bigint; is_invite: boolean; rbac_role_name: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "is_invite"; decode(value: string): boolean }, { readonly name: "rbac_role_name"; decode(value: string): string }] } }
}

export const findOwnedAppUuidByAppId = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id\nFROM public.apps\nWHERE app_id = :appId\n  AND owner_org = :orgId\n",
  params: ["appId","orgId"],
  cardinality: "maybeOne",
  text: "SELECT id\nFROM public.apps\nWHERE app_id = $1\n  AND owner_org = $2",
  order: ["appId","orgId"],
  marks: [[42,44],[63,65]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/sso/find_owned_app_uuid_by_app_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findOwnedAppUuidByAppId.Params, findOwnedAppUuidByAppId.Row, "maybeOne", "postgres", findOwnedAppUuidByAppId.QueryError> & QueryColumns<findOwnedAppUuidByAppId.Row> & {
  readonly source: string;
  readonly "~standard": findOwnedAppUuidByAppId.StandardQuery;
};
export declare namespace findOwnedAppUuidByAppId {
  type Params = { appId: string; orgId: string };
  type Row = {
    /** UUID scope id for RBAC (app-level roles reference this id). */
    id: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

export const findPendingOrgUserInvite = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT org_users.id\nFROM public.org_users\nWHERE org_users.user_id = :userId\n  AND org_users.org_id = :orgId\n  AND org_users.is_invite = true\nLIMIT 1\n",
  params: ["userId","orgId"],
  cardinality: "maybeOne",
  text: "SELECT org_users.id\nFROM public.org_users\nWHERE org_users.user_id = $1\n  AND org_users.org_id = $2\n  AND org_users.is_invite = true\nLIMIT 1",
  order: ["userId","orgId"],
  marks: [[68,70],[96,98]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/private/auth_queries/rbac/find_pending_org_user_invite.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findPendingOrgUserInvite.Params, findPendingOrgUserInvite.Row, "maybeOne", "postgres", findPendingOrgUserInvite.QueryError> & QueryColumns<findPendingOrgUserInvite.Row> & {
  readonly source: string;
  readonly "~standard": findPendingOrgUserInvite.StandardQuery;
};
export declare namespace findPendingOrgUserInvite {
  type Params = { userId: string; orgId: string };
  type Row = { id: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }] } }
}

export const findPublicUserIdAndEmail = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, email\nFROM public.users\nWHERE id = :userId\n",
  params: ["userId"],
  cardinality: "maybeOne",
  text: "SELECT id, email\nFROM public.users\nWHERE id = $1",
  order: ["userId"],
  marks: [[46,48]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["email","text"]],
  row: (v) => ({ "id": v[0], "email": v[1] }),
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/sso/find_public_user_id_and_email.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findPublicUserIdAndEmail.Params, findPublicUserIdAndEmail.Row, "maybeOne", "postgres", findPublicUserIdAndEmail.QueryError> & QueryColumns<findPublicUserIdAndEmail.Row> & {
  readonly source: string;
  readonly "~standard": findPublicUserIdAndEmail.StandardQuery;
};
export declare namespace findPublicUserIdAndEmail {
  type Params = { userId: string };
  type Row = { id: string; email: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "email"; decode(value: string): string }] } }
}

export const findRoleByName = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, name, scope_type, description, priority_rank::float8 AS priority_rank, is_assignable, created_at, created_by\nFROM public.roles\nWHERE roles.name = :roleName\nLIMIT 1\n",
  params: ["roleName"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT id, name, scope_type, description, priority_rank::float8 AS priority_rank, is_assignable, created_at, created_by\nFROM public.roles\nWHERE roles.name = $1\nLIMIT 1",
  order: ["roleName"],
  marks: [[157,159]],
  inputs: {"roleName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"],["name","text"],["scope_type","text"],["description","text"],["priority_rank","float"],["is_assignable","bool"],["created_at","timestamptz"],["created_by","text"]],
  readers: { bool: reylo.readBool, float: reylo.readNumber, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "name": v[1], "scope_type": v[2], "description": v[3], "priority_rank": v[4], "is_assignable": v[5], "created_at": v[6], "created_by": v[7] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/private/auth_queries/rbac/find_role_by_name.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findRoleByName.Params, findRoleByName.Row, "maybeOne", "postgres", findRoleByName.QueryError> & QueryColumns<findRoleByName.Row> & {
  readonly source: string;
  readonly "~standard": findRoleByName.StandardQuery;
};
export declare namespace findRoleByName {
  type Params = { roleName: string };
  type Row = { id: string; name: string; scope_type: string; description: string | null; priority_rank: number; is_assignable: boolean; created_at: string; created_by: string | null };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "scope_type"; decode(value: string): string }, { readonly name: "description"; decode(value: string): string }, { readonly name: "priority_rank"; decode(value: string): number }, { readonly name: "is_assignable"; decode(value: string): boolean }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "created_by"; decode(value: string): string }] } }
}

export const findTmpUserByEmailAndOrg = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.tmp_users\nWHERE email = :email\n  AND org_id = :orgId\n",
  params: ["email","orgId"],
  cardinality: "maybeOne",
  text: "SELECT *\nFROM public.tmp_users\nWHERE email = $1\n  AND org_id = $2",
  order: ["email","orgId"],
  marks: [[45,47],[63,65]],
  inputs: {"email":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","int"],["email","text"],["org_id","text"],["invite_magic_string","text"],["future_uuid","text"],["first_name","text"],["last_name","text"],["cancelled_at","timestamptz"],["created_at","timestamptz"],["updated_at","timestamptz"],["rbac_role_name","text"],["invited_by_user_id","text"]],
  readers: { int: reylo.readNumber, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "email": v[1], "org_id": v[2], "invite_magic_string": v[3], "future_uuid": v[4], "first_name": v[5], "last_name": v[6], "cancelled_at": v[7], "created_at": v[8], "updated_at": v[9], "rbac_role_name": v[10], "invited_by_user_id": v[11] }),
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/invitations/find_tmp_user_by_email_and_org.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findTmpUserByEmailAndOrg.Params, findTmpUserByEmailAndOrg.Row, "maybeOne", "postgres", findTmpUserByEmailAndOrg.QueryError> & QueryColumns<findTmpUserByEmailAndOrg.Row> & {
  readonly source: string;
  readonly "~standard": findTmpUserByEmailAndOrg.StandardQuery;
};
export declare namespace findTmpUserByEmailAndOrg {
  type Params = { email: string; orgId: string };
  type Row = {
    id: number;
    email: string;
    org_id: string;
    invite_magic_string: string;
    future_uuid: string;
    first_name: string;
    last_name: string;
    cancelled_at: string | null;
    created_at: string;
    updated_at: string;
    rbac_role_name: string;
    /** User who created or last legitimately updated the invitation role. Legacy pending rows without durable grantor evidence stay NULL; accept_tmp_user_invitation returns INVITER_NOT_FOUND until the invite is reissued or updated via update_tmp_invite_role_rbac. */
    invited_by_user_id: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): number }, { readonly name: "email"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "invite_magic_string"; decode(value: string): string }, { readonly name: "future_uuid"; decode(value: string): string }, { readonly name: "first_name"; decode(value: string): string }, { readonly name: "last_name"; decode(value: string): string }, { readonly name: "cancelled_at"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "rbac_role_name"; decode(value: string): string }, { readonly name: "invited_by_user_id"; decode(value: string): string }] } }
}

export const findTmpUserByMagicString = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.tmp_users\nWHERE invite_magic_string = :magicInviteString\nLIMIT 1\n",
  params: ["magicInviteString"],
  cardinality: "maybeOne",
  text: "SELECT *\nFROM public.tmp_users\nWHERE invite_magic_string = $1\nLIMIT 1",
  order: ["magicInviteString"],
  marks: [[59,61]],
  inputs: {"magicInviteString":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int"],["email","text"],["org_id","text"],["invite_magic_string","text"],["future_uuid","text"],["first_name","text"],["last_name","text"],["cancelled_at","timestamptz"],["created_at","timestamptz"],["updated_at","timestamptz"],["rbac_role_name","text"],["invited_by_user_id","text"]],
  readers: { int: reylo.readNumber, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "email": v[1], "org_id": v[2], "invite_magic_string": v[3], "future_uuid": v[4], "first_name": v[5], "last_name": v[6], "cancelled_at": v[7], "created_at": v[8], "updated_at": v[9], "rbac_role_name": v[10], "invited_by_user_id": v[11] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/private/auth_queries/invitations/find_tmp_user_by_magic_string.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findTmpUserByMagicString.Params, findTmpUserByMagicString.Row, "maybeOne", "postgres", findTmpUserByMagicString.QueryError> & QueryColumns<findTmpUserByMagicString.Row> & {
  readonly source: string;
  readonly "~standard": findTmpUserByMagicString.StandardQuery;
};
export declare namespace findTmpUserByMagicString {
  type Params = { magicInviteString: string };
  type Row = {
    id: number;
    email: string;
    org_id: string;
    invite_magic_string: string;
    future_uuid: string;
    first_name: string;
    last_name: string;
    cancelled_at: string | null;
    created_at: string;
    updated_at: string;
    rbac_role_name: string;
    /** User who created or last legitimately updated the invitation role. Legacy pending rows without durable grantor evidence stay NULL; accept_tmp_user_invitation returns INVITER_NOT_FOUND until the invite is reissued or updated via update_tmp_invite_role_rbac. */
    invited_by_user_id: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): number }, { readonly name: "email"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "invite_magic_string"; decode(value: string): string }, { readonly name: "future_uuid"; decode(value: string): string }, { readonly name: "first_name"; decode(value: string): string }, { readonly name: "last_name"; decode(value: string): string }, { readonly name: "cancelled_at"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "rbac_role_name"; decode(value: string): string }, { readonly name: "invited_by_user_id"; decode(value: string): string }] } }
}

export const findTmpUserIdentityByMagicString = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT future_uuid, email, org_id\nFROM public.tmp_users\nWHERE invite_magic_string = :magicInviteString\nLIMIT 1\n",
  params: ["magicInviteString"],
  cardinality: "maybeOne",
  text: "SELECT future_uuid, email, org_id\nFROM public.tmp_users\nWHERE invite_magic_string = $1\nLIMIT 1",
  order: ["magicInviteString"],
  marks: [[84,86]],
  inputs: {"magicInviteString":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["future_uuid","text"],["email","text"],["org_id","text"]],
  row: (v) => ({ "future_uuid": v[0], "email": v[1], "org_id": v[2] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/private/auth_queries/invitations/find_tmp_user_identity_by_magic_string.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findTmpUserIdentityByMagicString.Params, findTmpUserIdentityByMagicString.Row, "maybeOne", "postgres", findTmpUserIdentityByMagicString.QueryError> & QueryColumns<findTmpUserIdentityByMagicString.Row> & {
  readonly source: string;
  readonly "~standard": findTmpUserIdentityByMagicString.StandardQuery;
};
export declare namespace findTmpUserIdentityByMagicString {
  type Params = { magicInviteString: string };
  type Row = { future_uuid: string; email: string; org_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "future_uuid"; decode(value: string): string }, { readonly name: "email"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }] } }
}

export const findUserIdByEmail = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id\nFROM public.users\nWHERE email = :email\nLIMIT 1\n",
  params: ["email"],
  cardinality: "maybeOne",
  text: "SELECT id\nFROM public.users\nWHERE email = $1\nLIMIT 1",
  order: ["email"],
  marks: [[42,44]],
  inputs: {"email":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/private/auth_queries/invitations/find_user_id_by_email.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findUserIdByEmail.Params, findUserIdByEmail.Row, "maybeOne", "postgres", findUserIdByEmail.QueryError> & QueryColumns<findUserIdByEmail.Row> & {
  readonly source: string;
  readonly "~standard": findUserIdByEmail.StandardQuery;
};
export declare namespace findUserIdByEmail {
  type Params = { email: string };
  type Row = { id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

export const findUserIdById = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id\nFROM public.users\nWHERE id = :userId\n",
  params: ["userId"],
  cardinality: "maybeOne",
  text: "SELECT id\nFROM public.users\nWHERE id = $1",
  order: ["userId"],
  marks: [[39,41]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/invitations/find_user_id_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findUserIdById.Params, findUserIdById.Row, "maybeOne", "postgres", findUserIdById.QueryError> & QueryColumns<findUserIdById.Row> & {
  readonly source: string;
  readonly "~standard": findUserIdById.StandardQuery;
};
export declare namespace findUserIdById {
  type Params = { userId: string };
  type Row = { id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

export const findUserOrgScopeRoleBinding = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id\nFROM public.role_bindings\nWHERE principal_type = public.rbac_principal_user()\n  AND principal_id = :userId\n  AND scope_type = public.rbac_scope_org()\n  AND org_id = :orgId\nLIMIT 1\n",
  params: ["userId","orgId"],
  cardinality: "maybeOne",
  text: "SELECT id\nFROM public.role_bindings\nWHERE principal_type = public.rbac_principal_user()\n  AND principal_id = $1\n  AND scope_type = public.rbac_scope_org()\n  AND org_id = $2\nLIMIT 1",
  order: ["userId","orgId"],
  marks: [[109,111],[170,172]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/private/auth_queries/sso/find_user_org_scope_role_binding.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findUserOrgScopeRoleBinding.Params, findUserOrgScopeRoleBinding.Row, "maybeOne", "postgres", findUserOrgScopeRoleBinding.QueryError> & QueryColumns<findUserOrgScopeRoleBinding.Row> & {
  readonly source: string;
  readonly "~standard": findUserOrgScopeRoleBinding.StandardQuery;
};
export declare namespace findUserOrgScopeRoleBinding {
  type Params = { userId: string; orgId: string };
  type Row = { id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

export const findUserProfileByEmail = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, email, first_name, last_name\nFROM public.users\nWHERE email = :email\nLIMIT 1\n",
  params: ["email"],
  cardinality: "maybeOne",
  text: "SELECT id, email, first_name, last_name\nFROM public.users\nWHERE email = $1\nLIMIT 1",
  order: ["email"],
  marks: [[72,74]],
  inputs: {"email":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"],["email","text"],["first_name","text"],["last_name","text"]],
  row: (v) => ({ "id": v[0], "email": v[1], "first_name": v[2], "last_name": v[3] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/private/auth_queries/invitations/find_user_profile_by_email.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findUserProfileByEmail.Params, findUserProfileByEmail.Row, "maybeOne", "postgres", findUserProfileByEmail.QueryError> & QueryColumns<findUserProfileByEmail.Row> & {
  readonly source: string;
  readonly "~standard": findUserProfileByEmail.StandardQuery;
};
export declare namespace findUserProfileByEmail {
  type Params = { email: string };
  type Row = { id: string; email: string; first_name: string | null; last_name: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "email"; decode(value: string): string }, { readonly name: "first_name"; decode(value: string): string }, { readonly name: "last_name"; decode(value: string): string }] } }
}

export const getApikeyMaxPriorityRank = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT MAX(roles.priority_rank) AS max_rank\nFROM public.role_bindings\nINNER JOIN public.roles ON (role_bindings.role_id = roles.id AND role_bindings.scope_type = roles.scope_type)\nWHERE role_bindings.principal_type = 'apikey'\n  AND role_bindings.principal_id = :principalId\n  AND role_bindings.org_id = :orgId\n  AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())\n",
  params: ["principalId","orgId"],
  cardinality: "one",
  text: "SELECT MAX(roles.priority_rank) AS max_rank\nFROM public.role_bindings\nINNER JOIN public.roles ON (role_bindings.role_id = roles.id AND role_bindings.scope_type = roles.scope_type)\nWHERE role_bindings.principal_type = 'apikey'\n  AND role_bindings.principal_id = $1\n  AND role_bindings.org_id = $2\n  AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())",
  order: ["principalId","orgId"],
  marks: [[261,263],[293,295]],
  inputs: {"principalId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["max_rank","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "max_rank": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/rbac/get_apikey_max_priority_rank.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getApikeyMaxPriorityRank.Params, getApikeyMaxPriorityRank.Row, "one", "postgres", getApikeyMaxPriorityRank.QueryError> & QueryColumns<getApikeyMaxPriorityRank.Row> & {
  readonly source: string;
  readonly "~standard": getApikeyMaxPriorityRank.StandardQuery;
};
export declare namespace getApikeyMaxPriorityRank {
  type Params = { principalId: string; orgId: string };
  type Row = { max_rank: number | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "max_rank"; decode(value: string): number }] } }
}

export const getAuthUserEmailById = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT email\nFROM auth_cf.users\nWHERE id = :userId\n",
  params: ["userId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT email\nFROM auth_cf.users\nWHERE id = $1",
  order: ["userId"],
  marks: [[43,45]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["email","text"]],
  row: (v) => ({ "email": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/auth/get_auth_user_email_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getAuthUserEmailById.Params, getAuthUserEmailById.Row, "maybeOne", "postgres", getAuthUserEmailById.QueryError> & QueryColumns<getAuthUserEmailById.Row> & {
  readonly source: string;
  readonly "~standard": getAuthUserEmailById.StandardQuery;
};
export declare namespace getAuthUserEmailById {
  type Params = { userId: string };
  type Row = { email: string | null };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "email"; decode(value: string): string }] } }
}

export const getGroupById = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, org_id, name, description, is_system, created_by, created_at\nFROM public.groups\nWHERE groups.id = :groupId\nLIMIT 1\n",
  params: ["groupId"],
  cardinality: "maybeOne",
  text: "SELECT id, org_id, name, description, is_system, created_by, created_at\nFROM public.groups\nWHERE groups.id = $1\nLIMIT 1",
  order: ["groupId"],
  marks: [[109,111]],
  inputs: {"groupId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["org_id","text"],["name","text"],["description","text"],["is_system","bool"],["created_by","text"],["created_at","timestamptz"]],
  readers: { bool: reylo.readBool, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "org_id": v[1], "name": v[2], "description": v[3], "is_system": v[4], "created_by": v[5], "created_at": v[6] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/private/auth_queries/rbac/get_group_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getGroupById.Params, getGroupById.Row, "maybeOne", "postgres", getGroupById.QueryError> & QueryColumns<getGroupById.Row> & {
  readonly source: string;
  readonly "~standard": getGroupById.StandardQuery;
};
export declare namespace getGroupById {
  type Params = { groupId: string };
  type Row = { id: string; org_id: string; name: string; description: string | null; is_system: boolean; created_by: string | null; created_at: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "description"; decode(value: string): string }, { readonly name: "is_system"; decode(value: string): boolean }, { readonly name: "created_by"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }] } }
}

export const getGroupOrgId = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT groups.org_id AS \"orgId\"\nFROM public.groups\nWHERE groups.id = :groupId\nLIMIT 1\n",
  params: ["groupId"],
  cardinality: "maybeOne",
  text: "SELECT groups.org_id AS \"orgId\"\nFROM public.groups\nWHERE groups.id = $1\nLIMIT 1",
  order: ["groupId"],
  marks: [[69,71]],
  inputs: {"groupId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["orgId","text"]],
  row: (v) => ({ "orgId": v[0] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/private/auth_queries/rbac/get_group_org_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getGroupOrgId.Params, getGroupOrgId.Row, "maybeOne", "postgres", getGroupOrgId.QueryError> & QueryColumns<getGroupOrgId.Row> & {
  readonly source: string;
  readonly "~standard": getGroupOrgId.StandardQuery;
};
export declare namespace getGroupOrgId {
  type Params = { groupId: string };
  type Row = { orgId: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "orgId"; decode(value: string): string }] } }
}

export const getInviteByMagicLookup = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.get_invite_by_magic_lookup(lookup => :magicInviteString)\nLIMIT 1\n",
  params: ["magicInviteString"],
  cardinality: "maybeOne",
  text: "SELECT *\nFROM public.get_invite_by_magic_lookup(lookup => $1)\nLIMIT 1",
  order: ["magicInviteString"],
  marks: [[58,60]],
  inputs: {"magicInviteString":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["org_name","text"],["org_logo","text"],["role","text"]],
  row: (v) => ({ "org_name": v[0], "org_logo": v[1], "role": v[2] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/private/auth_queries/invitations/get_invite_by_magic_lookup.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getInviteByMagicLookup.Params, getInviteByMagicLookup.Row, "maybeOne", "postgres", getInviteByMagicLookup.QueryError> & QueryColumns<getInviteByMagicLookup.Row> & {
  readonly source: string;
  readonly "~standard": getInviteByMagicLookup.StandardQuery;
};
export declare namespace getInviteByMagicLookup {
  type Params = { magicInviteString: string };
  type Row = { org_name: string | null; org_logo: string | null; role: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "org_name"; decode(value: string): string }, { readonly name: "org_logo"; decode(value: string): string }, { readonly name: "role"; decode(value: string): string }] } }
}

export const getMcpOauthRequestById = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, client_id, client_name, redirect_uri, state, scope, status, expires_at\nFROM public.mcp_oauth_requests\nWHERE id = :requestId\n",
  params: ["requestId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT id, client_id, client_name, redirect_uri, state, scope, status, expires_at\nFROM public.mcp_oauth_requests\nWHERE id = $1",
  order: ["requestId"],
  marks: [[124,126]],
  inputs: {"requestId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["client_id","text"],["client_name","text"],["redirect_uri","text"],["state","text"],["scope","text"],["status","text"],["expires_at","timestamptz"]],
  readers: { timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "client_id": v[1], "client_name": v[2], "redirect_uri": v[3], "state": v[4], "scope": v[5], "status": v[6], "expires_at": v[7] }),
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/auth/get_mcp_oauth_request_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getMcpOauthRequestById.Params, getMcpOauthRequestById.Row, "maybeOne", "postgres", getMcpOauthRequestById.QueryError> & QueryColumns<getMcpOauthRequestById.Row> & {
  readonly source: string;
  readonly "~standard": getMcpOauthRequestById.StandardQuery;
};
export declare namespace getMcpOauthRequestById {
  type Params = { requestId: string };
  type Row = { id: string; client_id: string; client_name: string; redirect_uri: string; state: string | null; scope: string | null; status: "pending" | "approved" | "denied" | "exchanged"; expires_at: string };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "client_id"; decode(value: string): string }, { readonly name: "client_name"; decode(value: string): string }, { readonly name: "redirect_uri"; decode(value: string): string }, { readonly name: "state"; decode(value: string): string }, { readonly name: "scope"; decode(value: string): string }, { readonly name: "status"; decode(value: string): "pending" | "approved" | "denied" | "exchanged" }, { readonly name: "expires_at"; decode(value: string): string }] } }
}

export const getOrgCreatedBy = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT created_by\nFROM public.orgs\nWHERE id = :orgId\n",
  params: ["orgId"],
  cardinality: "maybeOne",
  text: "SELECT created_by\nFROM public.orgs\nWHERE id = $1",
  order: ["orgId"],
  marks: [[46,48]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["created_by","text"]],
  row: (v) => ({ "created_by": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/invitations/get_org_created_by.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getOrgCreatedBy.Params, getOrgCreatedBy.Row, "maybeOne", "postgres", getOrgCreatedBy.QueryError> & QueryColumns<getOrgCreatedBy.Row> & {
  readonly source: string;
  readonly "~standard": getOrgCreatedBy.StandardQuery;
};
export declare namespace getOrgCreatedBy {
  type Params = { orgId: string };
  type Row = { created_by: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "created_by"; decode(value: string): string }] } }
}

export const getOrgIdAndName = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, name\nFROM public.orgs\nWHERE id = :orgId\n",
  params: ["orgId"],
  cardinality: "maybeOne",
  text: "SELECT id, name\nFROM public.orgs\nWHERE id = $1",
  order: ["orgId"],
  marks: [[44,46]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["name","text"]],
  row: (v) => ({ "id": v[0], "name": v[1] }),
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/invitations/get_org_id_and_name.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getOrgIdAndName.Params, getOrgIdAndName.Row, "maybeOne", "postgres", getOrgIdAndName.QueryError> & QueryColumns<getOrgIdAndName.Row> & {
  readonly source: string;
  readonly "~standard": getOrgIdAndName.StandardQuery;
};
export declare namespace getOrgIdAndName {
  type Params = { orgId: string };
  type Row = { id: string; name: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }] } }
}

export const getOrgIdAndPasswordPolicyConfig = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, password_policy_config\nFROM public.orgs\nWHERE id = :orgId\n",
  params: ["orgId"],
  cardinality: "maybeOne",
  text: "SELECT id, password_policy_config\nFROM public.orgs\nWHERE id = $1",
  order: ["orgId"],
  marks: [[62,64]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["password_policy_config","json"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "id": v[0], "password_policy_config": v[1] }),
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/auth/get_org_id_and_password_policy_config.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getOrgIdAndPasswordPolicyConfig.Params, getOrgIdAndPasswordPolicyConfig.Row, "maybeOne", "postgres", getOrgIdAndPasswordPolicyConfig.QueryError> & QueryColumns<getOrgIdAndPasswordPolicyConfig.Row> & {
  readonly source: string;
  readonly "~standard": getOrgIdAndPasswordPolicyConfig.StandardQuery;
};
export declare namespace getOrgIdAndPasswordPolicyConfig {
  type Params = { orgId: string };
  type Row = {
    id: string;
    /** JSON configuration for password policy: {enabled: boolean, min_length: number, require_uppercase: boolean, require_number: boolean, require_special: boolean} */
    password_policy_config: Record<string, Json> | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "password_policy_config"; decode(value: string): Record<string, Json> }] } }
}

export const getOrgPasswordPolicyConfig = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT password_policy_config\nFROM public.orgs\nWHERE id = :orgId\n",
  params: ["orgId"],
  cardinality: "maybeOne",
  text: "SELECT password_policy_config\nFROM public.orgs\nWHERE id = $1",
  order: ["orgId"],
  marks: [[58,60]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["password_policy_config","json"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "password_policy_config": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/invitations/get_org_password_policy_config.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getOrgPasswordPolicyConfig.Params, getOrgPasswordPolicyConfig.Row, "maybeOne", "postgres", getOrgPasswordPolicyConfig.QueryError> & QueryColumns<getOrgPasswordPolicyConfig.Row> & {
  readonly source: string;
  readonly "~standard": getOrgPasswordPolicyConfig.StandardQuery;
};
export declare namespace getOrgPasswordPolicyConfig {
  type Params = { orgId: string };
  type Row = {
    /** JSON configuration for password policy: {enabled: boolean, min_length: number, require_uppercase: boolean, require_number: boolean, require_special: boolean} */
    password_policy_config: Record<string, Json> | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "password_policy_config"; decode(value: string): Record<string, Json> }] } }
}

export const getOrgSuperAdminPriorityRank = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT priority_rank\nFROM public.roles\nWHERE name = public.rbac_role_org_super_admin()\n  AND scope_type = public.rbac_scope_org()\n",
  params: [],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT priority_rank\nFROM public.roles\nWHERE name = public.rbac_role_org_super_admin()\n  AND scope_type = public.rbac_scope_org()",
  order: [],
  marks: [],
  inputs: {},
  columns: [["priority_rank","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "priority_rank": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/sso/get_org_super_admin_priority_rank.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getOrgSuperAdminPriorityRank.Params, getOrgSuperAdminPriorityRank.Row, "maybeOne", "postgres", getOrgSuperAdminPriorityRank.QueryError> & QueryColumns<getOrgSuperAdminPriorityRank.Row> & {
  readonly source: string;
  readonly "~standard": getOrgSuperAdminPriorityRank.StandardQuery;
};
export declare namespace getOrgSuperAdminPriorityRank {
  type Params = Record<string, never>;
  type Row = { priority_rank: number };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "priority_rank"; decode(value: string): number }] } }
}

export const getPasswordPolicyHash = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.get_password_policy_hash(policy_config => :policyConfig::jsonb) AS policy_hash\n",
  params: ["policyConfig"],
  cardinality: "one",
  readOnly: true,
  text: "SELECT public.get_password_policy_hash(policy_config => $1::jsonb) AS policy_hash",
  order: ["policyConfig"],
  marks: [[56,58]],
  inputs: {"policyConfig":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false}},
  columns: [["policy_hash","text"]],
  row: (v) => ({ "policy_hash": v[0] }),
  jsonWriter: reylo.jsonWriter,
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/auth/get_password_policy_hash.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getPasswordPolicyHash.Params, getPasswordPolicyHash.Row, "one", "postgres", getPasswordPolicyHash.QueryError> & QueryColumns<getPasswordPolicyHash.Row> & {
  readonly source: string;
  readonly "~standard": getPasswordPolicyHash.StandardQuery;
};
export declare namespace getPasswordPolicyHash {
  type Params = { policyConfig: JsonInput };
  type Row = { policy_hash: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "policy_hash"; decode(value: string): string }] } }
}

export const getRoleBindingById = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, principal_type, principal_id, role_id, scope_type, org_id, app_id, bundle_id::float8 AS bundle_id, channel_id, granted_by, granted_at, expires_at, reason, is_direct, parent_binding_id\nFROM public.role_bindings\nWHERE role_bindings.id = :bindingId\nLIMIT 1\n",
  params: ["bindingId"],
  cardinality: "maybeOne",
  text: "SELECT id, principal_type, principal_id, role_id, scope_type, org_id, app_id, bundle_id::float8 AS bundle_id, channel_id, granted_by, granted_at, expires_at, reason, is_direct, parent_binding_id\nFROM public.role_bindings\nWHERE role_bindings.id = $1\nLIMIT 1",
  order: ["bindingId"],
  marks: [[246,248]],
  inputs: {"bindingId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["principal_type","text"],["principal_id","text"],["role_id","text"],["scope_type","text"],["org_id","text"],["app_id","text"],["bundle_id","float"],["channel_id","text"],["granted_by","text"],["granted_at","timestamptz"],["expires_at","timestamptz"],["reason","text"],["is_direct","bool"],["parent_binding_id","text"]],
  readers: { bool: reylo.readBool, float: reylo.readNumber, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "principal_type": v[1], "principal_id": v[2], "role_id": v[3], "scope_type": v[4], "org_id": v[5], "app_id": v[6], "bundle_id": v[7], "channel_id": v[8], "granted_by": v[9], "granted_at": v[10], "expires_at": v[11], "reason": v[12], "is_direct": v[13], "parent_binding_id": v[14] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/private/auth_queries/rbac/get_role_binding_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getRoleBindingById.Params, getRoleBindingById.Row, "maybeOne", "postgres", getRoleBindingById.QueryError> & QueryColumns<getRoleBindingById.Row> & {
  readonly source: string;
  readonly "~standard": getRoleBindingById.StandardQuery;
};
export declare namespace getRoleBindingById {
  type Params = { bindingId: string };
  type Row = { id: string; principal_type: string; principal_id: string; role_id: string; scope_type: string; org_id: string | null; app_id: string | null; bundle_id: number | null; channel_id: string | null; granted_by: string; granted_at: string; expires_at: string | null; reason: string | null; is_direct: boolean; parent_binding_id: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "principal_type"; decode(value: string): string }, { readonly name: "principal_id"; decode(value: string): string }, { readonly name: "role_id"; decode(value: string): string }, { readonly name: "scope_type"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "bundle_id"; decode(value: string): number }, { readonly name: "channel_id"; decode(value: string): string }, { readonly name: "granted_by"; decode(value: string): string }, { readonly name: "granted_at"; decode(value: string): string }, { readonly name: "expires_at"; decode(value: string): string }, { readonly name: "reason"; decode(value: string): string }, { readonly name: "is_direct"; decode(value: string): boolean }, { readonly name: "parent_binding_id"; decode(value: string): string }] } }
}

export const getRoleBindingOrgId = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT role_bindings.org_id AS \"orgId\"\nFROM public.role_bindings\nWHERE role_bindings.id = :bindingId\nLIMIT 1\n",
  params: ["bindingId"],
  cardinality: "maybeOne",
  text: "SELECT role_bindings.org_id AS \"orgId\"\nFROM public.role_bindings\nWHERE role_bindings.id = $1\nLIMIT 1",
  order: ["bindingId"],
  marks: [[90,92]],
  inputs: {"bindingId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["orgId","text"]],
  row: (v) => ({ "orgId": v[0] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/private/auth_queries/rbac/get_role_binding_org_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getRoleBindingOrgId.Params, getRoleBindingOrgId.Row, "maybeOne", "postgres", getRoleBindingOrgId.QueryError> & QueryColumns<getRoleBindingOrgId.Row> & {
  readonly source: string;
  readonly "~standard": getRoleBindingOrgId.StandardQuery;
};
export declare namespace getRoleBindingOrgId {
  type Params = { bindingId: string };
  type Row = { orgId: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "orgId"; decode(value: string): string }] } }
}

export const getRolePriorityRank = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT roles.priority_rank\nFROM public.roles\nWHERE roles.id = :roleId\nLIMIT 1\n",
  params: ["roleId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT roles.priority_rank\nFROM public.roles\nWHERE roles.id = $1\nLIMIT 1",
  order: ["roleId"],
  marks: [[62,64]],
  inputs: {"roleId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["priority_rank","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "priority_rank": v[0] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/private/auth_queries/rbac/get_role_priority_rank.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getRolePriorityRank.Params, getRolePriorityRank.Row, "maybeOne", "postgres", getRolePriorityRank.QueryError> & QueryColumns<getRolePriorityRank.Row> & {
  readonly source: string;
  readonly "~standard": getRolePriorityRank.StandardQuery;
};
export declare namespace getRolePriorityRank {
  type Params = { roleId: string };
  type Row = { priority_rank: number };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "priority_rank"; decode(value: string): number }] } }
}

export const getSsoEnforcementByDomain = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.get_sso_enforcement_by_domain(p_domain => :domain)\n",
  params: ["domain"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT *\nFROM public.get_sso_enforcement_by_domain(p_domain => $1)",
  order: ["domain"],
  marks: [[63,65]],
  inputs: {"domain":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["org_id","text"],["enforce_sso","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "org_id": v[0], "enforce_sso": v[1] }),
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/sso/get_sso_enforcement_by_domain.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getSsoEnforcementByDomain.Params, getSsoEnforcementByDomain.Row, "many", "postgres", getSsoEnforcementByDomain.QueryError> & QueryColumns<getSsoEnforcementByDomain.Row> & {
  readonly source: string;
  readonly "~standard": getSsoEnforcementByDomain.StandardQuery;
};
export declare namespace getSsoEnforcementByDomain {
  type Params = { domain: string };
  type Row = { org_id: string; enforce_sso: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "org_id"; decode(value: string): string }, { readonly name: "enforce_sso"; decode(value: string): boolean }] } }
}

export const getSsoProviderForDelete = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, org_id, provider_id, domain, status, enforce_sso\nFROM public.sso_providers\nWHERE id = :id\n",
  params: ["id"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT id, org_id, provider_id, domain, status, enforce_sso\nFROM public.sso_providers\nWHERE id = $1",
  order: ["id"],
  marks: [[97,99]],
  inputs: {"id":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["org_id","text"],["provider_id","text"],["domain","text"],["status","text"],["enforce_sso","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "id": v[0], "org_id": v[1], "provider_id": v[2], "domain": v[3], "status": v[4], "enforce_sso": v[5] }),
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/sso/get_sso_provider_for_delete.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getSsoProviderForDelete.Params, getSsoProviderForDelete.Row, "maybeOne", "postgres", getSsoProviderForDelete.QueryError> & QueryColumns<getSsoProviderForDelete.Row> & {
  readonly source: string;
  readonly "~standard": getSsoProviderForDelete.StandardQuery;
};
export declare namespace getSsoProviderForDelete {
  type Params = { id: string };
  type Row = { id: string; org_id: string; provider_id: string | null; domain: string; status: "pending_verification" | "verified" | "active" | "disabled"; enforce_sso: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "provider_id"; decode(value: string): string }, { readonly name: "domain"; decode(value: string): string }, { readonly name: "status"; decode(value: string): "pending_verification" | "verified" | "active" | "disabled" }, { readonly name: "enforce_sso"; decode(value: string): boolean }] } }
}

export const getSsoProviderForDnsVerification = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, org_id, domain, dns_verification_token, status\nFROM public.sso_providers\nWHERE id = :providerId\n",
  params: ["providerId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT id, org_id, domain, dns_verification_token, status\nFROM public.sso_providers\nWHERE id = $1",
  order: ["providerId"],
  marks: [[95,97]],
  inputs: {"providerId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["org_id","text"],["domain","text"],["dns_verification_token","text"],["status","text"]],
  row: (v) => ({ "id": v[0], "org_id": v[1], "domain": v[2], "dns_verification_token": v[3], "status": v[4] }),
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/sso/get_sso_provider_for_dns_verification.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getSsoProviderForDnsVerification.Params, getSsoProviderForDnsVerification.Row, "maybeOne", "postgres", getSsoProviderForDnsVerification.QueryError> & QueryColumns<getSsoProviderForDnsVerification.Row> & {
  readonly source: string;
  readonly "~standard": getSsoProviderForDnsVerification.StandardQuery;
};
export declare namespace getSsoProviderForDnsVerification {
  type Params = { providerId: string };
  type Row = { id: string; org_id: string; domain: string; dns_verification_token: string; status: "pending_verification" | "verified" | "active" | "disabled" };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "domain"; decode(value: string): string }, { readonly name: "dns_verification_token"; decode(value: string): string }, { readonly name: "status"; decode(value: string): "pending_verification" | "verified" | "active" | "disabled" }] } }
}

export const getSsoProviderForLink = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, org_id, domain\nFROM public.sso_providers\nWHERE id = :id\n",
  params: ["id"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT id, org_id, domain\nFROM public.sso_providers\nWHERE id = $1",
  order: ["id"],
  marks: [[63,65]],
  inputs: {"id":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["org_id","text"],["domain","text"]],
  row: (v) => ({ "id": v[0], "org_id": v[1], "domain": v[2] }),
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/sso/get_sso_provider_for_link.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getSsoProviderForLink.Params, getSsoProviderForLink.Row, "maybeOne", "postgres", getSsoProviderForLink.QueryError> & QueryColumns<getSsoProviderForLink.Row> & {
  readonly source: string;
  readonly "~standard": getSsoProviderForLink.StandardQuery;
};
export declare namespace getSsoProviderForLink {
  type Params = { id: string };
  type Row = { id: string; org_id: string; domain: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "domain"; decode(value: string): string }] } }
}

export const getSsoProviderForPatch = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, org_id, domain, status, enforce_sso, provider_id, updated_at, metadata_url, metadata_xml, attribute_mapping, role_mapping\nFROM public.sso_providers\nWHERE id = :id\n",
  params: ["id"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT id, org_id, domain, status, enforce_sso, provider_id, updated_at, metadata_url, metadata_xml, attribute_mapping, role_mapping\nFROM public.sso_providers\nWHERE id = $1",
  order: ["id"],
  marks: [[170,172]],
  inputs: {"id":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["org_id","text"],["domain","text"],["status","text"],["enforce_sso","bool"],["provider_id","text"],["updated_at","timestamptz"],["metadata_url","text"],["metadata_xml","text"],["attribute_mapping","json"],["role_mapping","json"]],
  readers: { bool: reylo.readBool, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "org_id": v[1], "domain": v[2], "status": v[3], "enforce_sso": v[4], "provider_id": v[5], "updated_at": v[6], "metadata_url": v[7], "metadata_xml": v[8], "attribute_mapping": v[9], "role_mapping": v[10] }),
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/sso/get_sso_provider_for_patch.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getSsoProviderForPatch.Params, getSsoProviderForPatch.Row, "maybeOne", "postgres", getSsoProviderForPatch.QueryError> & QueryColumns<getSsoProviderForPatch.Row> & {
  readonly source: string;
  readonly "~standard": getSsoProviderForPatch.StandardQuery;
};
export declare namespace getSsoProviderForPatch {
  type Params = { id: string };
  type Row = {
    id: string;
    org_id: string;
    domain: string;
    status: "pending_verification" | "verified" | "active" | "disabled";
    enforce_sso: boolean;
    provider_id: string | null;
    updated_at: string;
    metadata_url: string | null;
    /** Raw IdP SAML metadata, used instead of metadata_url when the IdP metadata endpoint is not reachable. Sent to Supabase Auth on activation. */
    metadata_xml: string | null;
    attribute_mapping: Json;
    /** Optional SAML attribute to org role/group mapping applied on every SSO login. NULL = legacy behavior (org_member for new members). */
    role_mapping: Record<string, Json> | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "domain"; decode(value: string): string }, { readonly name: "status"; decode(value: string): "pending_verification" | "verified" | "active" | "disabled" }, { readonly name: "enforce_sso"; decode(value: string): boolean }, { readonly name: "provider_id"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "metadata_url"; decode(value: string): string }, { readonly name: "metadata_xml"; decode(value: string): string }, { readonly name: "attribute_mapping"; decode(value: string): Json }, { readonly name: "role_mapping"; decode(value: string): Record<string, Json> }] } }
}

export const getSsoProviderForPrelink = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, org_id, domain, status\nFROM public.sso_providers\nWHERE id = :providerId\n",
  params: ["providerId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT id, org_id, domain, status\nFROM public.sso_providers\nWHERE id = $1",
  order: ["providerId"],
  marks: [[71,73]],
  inputs: {"providerId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["org_id","text"],["domain","text"],["status","text"]],
  row: (v) => ({ "id": v[0], "org_id": v[1], "domain": v[2], "status": v[3] }),
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/sso/get_sso_provider_for_prelink.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getSsoProviderForPrelink.Params, getSsoProviderForPrelink.Row, "maybeOne", "postgres", getSsoProviderForPrelink.QueryError> & QueryColumns<getSsoProviderForPrelink.Row> & {
  readonly source: string;
  readonly "~standard": getSsoProviderForPrelink.StandardQuery;
};
export declare namespace getSsoProviderForPrelink {
  type Params = { providerId: string };
  type Row = { id: string; org_id: string; domain: string; status: "pending_verification" | "verified" | "active" | "disabled" };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "domain"; decode(value: string): string }, { readonly name: "status"; decode(value: string): "pending_verification" | "verified" | "active" | "disabled" }] } }
}

export const getSsoProviderForPrelinkRoute = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, org_id, domain, provider_id, status\nFROM public.sso_providers\nWHERE id = :providerId\n",
  params: ["providerId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT id, org_id, domain, provider_id, status\nFROM public.sso_providers\nWHERE id = $1",
  order: ["providerId"],
  marks: [[84,86]],
  inputs: {"providerId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["org_id","text"],["domain","text"],["provider_id","text"],["status","text"]],
  row: (v) => ({ "id": v[0], "org_id": v[1], "domain": v[2], "provider_id": v[3], "status": v[4] }),
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/sso/get_sso_provider_for_prelink_route.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getSsoProviderForPrelinkRoute.Params, getSsoProviderForPrelinkRoute.Row, "maybeOne", "postgres", getSsoProviderForPrelinkRoute.QueryError> & QueryColumns<getSsoProviderForPrelinkRoute.Row> & {
  readonly source: string;
  readonly "~standard": getSsoProviderForPrelinkRoute.StandardQuery;
};
export declare namespace getSsoProviderForPrelinkRoute {
  type Params = { providerId: string };
  type Row = { id: string; org_id: string; domain: string; provider_id: string | null; status: "pending_verification" | "verified" | "active" | "disabled" };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "domain"; decode(value: string): string }, { readonly name: "provider_id"; decode(value: string): string }, { readonly name: "status"; decode(value: string): "pending_verification" | "verified" | "active" | "disabled" }] } }
}

export const getUserMaxPriorityRank = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :principalId::uuid AS principal_id,\n         :orgId::uuid AS org_id\n),\nactive_caller_bindings AS (\n  SELECT role_bindings.role_id, role_bindings.scope_type\n  FROM input\n  INNER JOIN public.role_bindings role_bindings\n    ON role_bindings.principal_type = public.rbac_principal_user()\n    AND role_bindings.principal_id = input.principal_id\n    AND role_bindings.org_id = input.org_id\n    AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())\n\n  UNION ALL\n\n  SELECT role_bindings.role_id, role_bindings.scope_type\n  FROM input\n  INNER JOIN public.group_members group_members\n    ON group_members.user_id = input.principal_id\n  INNER JOIN public.groups groups\n    ON groups.id = group_members.group_id\n    AND groups.org_id = input.org_id\n  INNER JOIN public.role_bindings role_bindings\n    ON role_bindings.principal_type = public.rbac_principal_group()\n    AND role_bindings.principal_id = group_members.group_id\n    AND role_bindings.org_id = groups.org_id\n  WHERE role_bindings.expires_at IS NULL OR role_bindings.expires_at > now()\n)\nSELECT MAX(roles.priority_rank) AS max_rank\nFROM active_caller_bindings\nINNER JOIN public.roles roles\n  ON roles.id = active_caller_bindings.role_id\n  AND roles.scope_type = active_caller_bindings.scope_type\n",
  params: ["principalId","orgId"],
  cardinality: "one",
  text: "WITH input AS (\n  SELECT $1::uuid AS principal_id,\n         $2::uuid AS org_id\n),\nactive_caller_bindings AS (\n  SELECT role_bindings.role_id, role_bindings.scope_type\n  FROM input\n  INNER JOIN public.role_bindings role_bindings\n    ON role_bindings.principal_type = public.rbac_principal_user()\n    AND role_bindings.principal_id = input.principal_id\n    AND role_bindings.org_id = input.org_id\n    AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())\n\n  UNION ALL\n\n  SELECT role_bindings.role_id, role_bindings.scope_type\n  FROM input\n  INNER JOIN public.group_members group_members\n    ON group_members.user_id = input.principal_id\n  INNER JOIN public.groups groups\n    ON groups.id = group_members.group_id\n    AND groups.org_id = input.org_id\n  INNER JOIN public.role_bindings role_bindings\n    ON role_bindings.principal_type = public.rbac_principal_group()\n    AND role_bindings.principal_id = group_members.group_id\n    AND role_bindings.org_id = groups.org_id\n  WHERE role_bindings.expires_at IS NULL OR role_bindings.expires_at > now()\n)\nSELECT MAX(roles.priority_rank) AS max_rank\nFROM active_caller_bindings\nINNER JOIN public.roles roles\n  ON roles.id = active_caller_bindings.role_id\n  AND roles.scope_type = active_caller_bindings.scope_type",
  order: ["principalId","orgId"],
  marks: [[25,27],[60,62]],
  inputs: {"principalId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["max_rank","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "max_rank": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/rbac/get_user_max_priority_rank.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getUserMaxPriorityRank.Params, getUserMaxPriorityRank.Row, "one", "postgres", getUserMaxPriorityRank.QueryError> & QueryColumns<getUserMaxPriorityRank.Row> & {
  readonly source: string;
  readonly "~standard": getUserMaxPriorityRank.StandardQuery;
};
export declare namespace getUserMaxPriorityRank {
  type Params = { principalId: string; orgId: string };
  type Row = { max_rank: number | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "max_rank"; decode(value: string): number }] } }
}

export const getUserOrgRoleName = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT r.name\nFROM public.role_bindings rb\nJOIN public.roles r ON r.id = rb.role_id\nWHERE rb.principal_type = public.rbac_principal_user()\n  AND rb.principal_id = :userId\n  AND rb.scope_type = public.rbac_scope_org()\n  AND rb.org_id = :orgId\nLIMIT 1\n",
  params: ["userId","orgId"],
  cardinality: "maybeOne",
  text: "SELECT r.name\nFROM public.role_bindings rb\nJOIN public.roles r ON r.id = rb.role_id\nWHERE rb.principal_type = public.rbac_principal_user()\n  AND rb.principal_id = $1\n  AND rb.scope_type = public.rbac_scope_org()\n  AND rb.org_id = $2\nLIMIT 1",
  order: ["userId","orgId"],
  marks: [[163,165],[230,232]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["name","text"]],
  row: (v) => ({ "name": v[0] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/private/auth_queries/sso/get_user_org_role_name.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getUserOrgRoleName.Params, getUserOrgRoleName.Row, "maybeOne", "postgres", getUserOrgRoleName.QueryError> & QueryColumns<getUserOrgRoleName.Row> & {
  readonly source: string;
  readonly "~standard": getUserOrgRoleName.StandardQuery;
};
export declare namespace getUserOrgRoleName {
  type Params = { userId: string; orgId: string };
  type Row = { name: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "name"; decode(value: string): string }] } }
}

export const incrementAgentIdentityCodeAttempts = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.agent_identity_registrations\nSET user_code_attempts = user_code_attempts + 1\nWHERE id = :registrationId\n",
  params: ["registrationId"],
  cardinality: "none",
  text: "UPDATE public.agent_identity_registrations\nSET user_code_attempts = user_code_attempts + 1\nWHERE id = $1",
  order: ["registrationId"],
  marks: [[102,104]],
  inputs: {"registrationId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/private/auth_queries/auth/increment_agent_identity_code_attempts.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<incrementAgentIdentityCodeAttempts.Params, incrementAgentIdentityCodeAttempts.Row, "none", "postgres", incrementAgentIdentityCodeAttempts.QueryError> & QueryColumns<incrementAgentIdentityCodeAttempts.Row> & {
  readonly source: string;
  readonly "~standard": incrementAgentIdentityCodeAttempts.StandardQuery;
};
export declare namespace incrementAgentIdentityCodeAttempts {
  type Params = { registrationId: string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "claim_token_hash" | "created_at" | "encrypted_private_key" | "expires_at" | "id" | "login_hint" | "public_key" | "registration_type" | "status" | "user_code_attempts"; table: "agent_identity_registrations" };
    "23503": { constraint: "agent_identity_registrations_apikey_id_fkey" | "agent_identity_registrations_code_verified_by_fkey" | "agent_identity_registrations_user_id_fkey"; table: "agent_identity_registrations" | "apikeys" | "users" };
    "23505": { constraint: "agent_identity_registrations_claim_attempt_token_hash_idx" | "agent_identity_registrations_claim_token_hash_idx" | "agent_identity_registrations_pkey"; table: "agent_identity_registrations" };
    "23514": { constraint: "agent_identity_registrations_status_check" | "agent_identity_registrations_type_check"; table: "agent_identity_registrations" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const insertGroup = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.groups (org_id, name, description, created_by, is_system)\nVALUES (:orgId, :name, :description::nullable(text), :createdBy, false)\nRETURNING id, org_id, name, description, is_system, created_by, created_at\n",
  params: ["orgId","name","description","createdBy"],
  cardinality: "maybeOne",
  text: "INSERT INTO public.groups (org_id, name, description, created_by, is_system)\nVALUES ($1, $2, $3::text, $4, false)\nRETURNING id, org_id, name, description, is_system, created_by, created_at",
  order: ["orgId","name","description","createdBy"],
  marks: [[85,87],[89,91],[93,95],[103,105]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"name":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"description":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"createdBy":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true}},
  columns: [["id","text"],["org_id","text"],["name","text"],["description","text"],["is_system","bool"],["created_by","text"],["created_at","timestamptz"]],
  readers: { bool: reylo.readBool, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "org_id": v[1], "name": v[2], "description": v[3], "is_system": v[4], "created_by": v[5], "created_at": v[6] }),
  source: "supabase/functions/_backend/private/auth_queries/rbac/insert_group.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<insertGroup.Params, insertGroup.Row, "maybeOne", "postgres", insertGroup.QueryError> & QueryColumns<insertGroup.Row> & {
  readonly source: string;
  readonly "~standard": insertGroup.StandardQuery;
};
export declare namespace insertGroup {
  type Params = { orgId: string; name: string; description?: string | null; createdBy?: string | null };
  type Row = { id: string; org_id: string; name: string; description: string | null; is_system: boolean; created_by: string | null; created_at: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "description"; decode(value: string): string }, { readonly name: "is_system"; decode(value: string): boolean }, { readonly name: "created_by"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }] } }
}

export const insertGroupMember = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.group_members (group_id, user_id, added_by)\nVALUES (:groupId, :userId, :addedBy)\nON CONFLICT DO NOTHING\nRETURNING group_id, user_id, added_by, added_at\n",
  params: ["groupId","userId","addedBy"],
  cardinality: "maybeOne",
  text: "INSERT INTO public.group_members (group_id, user_id, added_by)\nVALUES ($1, $2, $3)\nON CONFLICT DO NOTHING\nRETURNING group_id, user_id, added_by, added_at",
  order: ["groupId","userId","addedBy"],
  marks: [[71,73],[75,77],[79,81]],
  inputs: {"groupId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"addedBy":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true}},
  columns: [["group_id","text"],["user_id","text"],["added_by","text"],["added_at","timestamptz"]],
  readers: { timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "group_id": v[0], "user_id": v[1], "added_by": v[2], "added_at": v[3] }),
  source: "supabase/functions/_backend/private/auth_queries/rbac/insert_group_member.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<insertGroupMember.Params, insertGroupMember.Row, "maybeOne", "postgres", insertGroupMember.QueryError> & QueryColumns<insertGroupMember.Row> & {
  readonly source: string;
  readonly "~standard": insertGroupMember.StandardQuery;
};
export declare namespace insertGroupMember {
  type Params = { groupId: string; userId: string; addedBy?: string | null };
  type Row = { group_id: string; user_id: string; added_by: string | null; added_at: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "group_id"; decode(value: string): string }, { readonly name: "user_id"; decode(value: string): string }, { readonly name: "added_by"; decode(value: string): string }, { readonly name: "added_at"; decode(value: string): string }] } }
}

export const insertInvitedUser = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.users (\n  id, email, first_name, last_name, country,\n  enable_notifications, opt_for_newsletters, created_via_invite\n)\nVALUES (\n  :id, :email, :firstName, :lastName, :country::nullable(text),\n  :enableNotifications, :optForNewsletters, :createdViaInvite\n)\nRETURNING *\n",
  params: ["id","email","firstName","lastName","country","enableNotifications","optForNewsletters","createdViaInvite"],
  cardinality: "one",
  text: "INSERT INTO public.users (\n  id, email, first_name, last_name, country,\n  enable_notifications, opt_for_newsletters, created_via_invite\n)\nVALUES (\n  $1, $2, $3, $4, $5::text,\n  $6, $7, $8\n)\nRETURNING *",
  order: ["id","email","firstName","lastName","country","enableNotifications","optForNewsletters","createdViaInvite"],
  marks: [[149,151],[153,155],[157,159],[161,163],[165,167],[177,179],[181,183],[185,187]],
  inputs: {"id":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"email":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"firstName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":true},"lastName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":true},"country":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"enableNotifications":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"optForNewsletters":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"createdViaInvite":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false}},
  columns: [["created_at","timestamptz"],["image_url","text"],["first_name","text"],["last_name","text"],["country","text"],["email","text"],["id","text"],["updated_at","timestamptz"],["enable_notifications","bool"],["opt_for_newsletters","bool"],["ban_time","timestamptz"],["email_preferences","json"],["created_via_invite","bool"],["format_locale","text"],["discord_username","text"],["github_username","text"],["github_id","int8"],["onboarding","json"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "created_at": v[0], "image_url": v[1], "first_name": v[2], "last_name": v[3], "country": v[4], "email": v[5], "id": v[6], "updated_at": v[7], "enable_notifications": v[8], "opt_for_newsletters": v[9], "ban_time": v[10], "email_preferences": v[11], "created_via_invite": v[12], "format_locale": v[13], "discord_username": v[14], "github_username": v[15], "github_id": v[16], "onboarding": v[17] }),
  source: "supabase/functions/_backend/private/auth_queries/invitations/insert_invited_user.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<insertInvitedUser.Params, insertInvitedUser.Row, "one", "postgres", insertInvitedUser.QueryError> & QueryColumns<insertInvitedUser.Row> & {
  readonly source: string;
  readonly "~standard": insertInvitedUser.StandardQuery;
};
export declare namespace insertInvitedUser {
  type Params = {
    id: string;
    email: string;
    firstName?: string | null;
    lastName?: string | null;
    country?: string | null;
    enableNotifications: boolean;
    optForNewsletters: boolean;
    /** True when the account was created through /private/accept_invitation (invited members), false for normal self-signups. */
    createdViaInvite: boolean;
  };
  type Row = {
    created_at: string | null;
    image_url: string | null;
    first_name: string | null;
    last_name: string | null;
    country: string | null;
    email: string;
    id: string;
    updated_at: string | null;
    enable_notifications: boolean;
    opt_for_newsletters: boolean;
    ban_time: string | null;
    /** Per-user email notification preferences. Keys: usage_limit, credit_usage, onboarding, builder_onboarding, weekly_stats, monthly_stats, billing_period_stats, deploy_stats_24h, bundle_created, bundle_deployed, device_error, channel_self_rejected, cli_realtime_feed, bundle_incompatible, security_updates. Values are booleans. security_updates defaults false (opt-in). */
    email_preferences: Json;
    /** True when the account was created through /private/accept_invitation (invited members), false for normal self-signups. */
    created_via_invite: boolean;
    /** Optional BCP 47 locale tag used for date and number formatting. Language stays independent from formatting. */
    format_locale: string | null;
    /** Optional Discord username supplied by the user for future experience enrichment. */
    discord_username: string | null;
    /** Optional GitHub username supplied by the user for future experience enrichment. */
    github_username: string | null;
    github_id: bigint | null;
    /** Persisted create-app onboarding wizard progress for resume and admin drop-off. Keys: status, step, flow, final_step, development_environment, intent, details_step, setup_stage, app_name, app_id, existing_app, existing_app_setup, store_url, imported_store_app_id, org_name, estimated_users_index, onboarding_attempt_id, last_run_id, abtests, updated_at, completed_at. */
    onboarding: Json;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "created_at"; decode(value: string): string }, { readonly name: "image_url"; decode(value: string): string }, { readonly name: "first_name"; decode(value: string): string }, { readonly name: "last_name"; decode(value: string): string }, { readonly name: "country"; decode(value: string): string }, { readonly name: "email"; decode(value: string): string }, { readonly name: "id"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "enable_notifications"; decode(value: string): boolean }, { readonly name: "opt_for_newsletters"; decode(value: string): boolean }, { readonly name: "ban_time"; decode(value: string): string }, { readonly name: "email_preferences"; decode(value: string): Json }, { readonly name: "created_via_invite"; decode(value: string): boolean }, { readonly name: "format_locale"; decode(value: string): string }, { readonly name: "discord_username"; decode(value: string): string }, { readonly name: "github_username"; decode(value: string): string }, { readonly name: "github_id"; decode(value: string): bigint }, { readonly name: "onboarding"; decode(value: string): Json }] } }
}

export const insertInvitedUserLegacy = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.users (\n  id, email, first_name, last_name, country,\n  enable_notifications, opt_for_newsletters\n)\nVALUES (\n  :id, :email, :firstName, :lastName, :country::nullable(text),\n  :enableNotifications, :optForNewsletters\n)\nRETURNING *\n",
  params: ["id","email","firstName","lastName","country","enableNotifications","optForNewsletters"],
  cardinality: "one",
  text: "INSERT INTO public.users (\n  id, email, first_name, last_name, country,\n  enable_notifications, opt_for_newsletters\n)\nVALUES (\n  $1, $2, $3, $4, $5::text,\n  $6, $7\n)\nRETURNING *",
  order: ["id","email","firstName","lastName","country","enableNotifications","optForNewsletters"],
  marks: [[129,131],[133,135],[137,139],[141,143],[145,147],[157,159],[161,163]],
  inputs: {"id":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"email":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"firstName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":true},"lastName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":true},"country":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"enableNotifications":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"optForNewsletters":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false}},
  columns: [["created_at","timestamptz"],["image_url","text"],["first_name","text"],["last_name","text"],["country","text"],["email","text"],["id","text"],["updated_at","timestamptz"],["enable_notifications","bool"],["opt_for_newsletters","bool"],["ban_time","timestamptz"],["email_preferences","json"],["created_via_invite","bool"],["format_locale","text"],["discord_username","text"],["github_username","text"],["github_id","int8"],["onboarding","json"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "created_at": v[0], "image_url": v[1], "first_name": v[2], "last_name": v[3], "country": v[4], "email": v[5], "id": v[6], "updated_at": v[7], "enable_notifications": v[8], "opt_for_newsletters": v[9], "ban_time": v[10], "email_preferences": v[11], "created_via_invite": v[12], "format_locale": v[13], "discord_username": v[14], "github_username": v[15], "github_id": v[16], "onboarding": v[17] }),
  source: "supabase/functions/_backend/private/auth_queries/invitations/insert_invited_user_legacy.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<insertInvitedUserLegacy.Params, insertInvitedUserLegacy.Row, "one", "postgres", insertInvitedUserLegacy.QueryError> & QueryColumns<insertInvitedUserLegacy.Row> & {
  readonly source: string;
  readonly "~standard": insertInvitedUserLegacy.StandardQuery;
};
export declare namespace insertInvitedUserLegacy {
  type Params = { id: string; email: string; firstName?: string | null; lastName?: string | null; country?: string | null; enableNotifications: boolean; optForNewsletters: boolean };
  type Row = {
    created_at: string | null;
    image_url: string | null;
    first_name: string | null;
    last_name: string | null;
    country: string | null;
    email: string;
    id: string;
    updated_at: string | null;
    enable_notifications: boolean;
    opt_for_newsletters: boolean;
    ban_time: string | null;
    /** Per-user email notification preferences. Keys: usage_limit, credit_usage, onboarding, builder_onboarding, weekly_stats, monthly_stats, billing_period_stats, deploy_stats_24h, bundle_created, bundle_deployed, device_error, channel_self_rejected, cli_realtime_feed, bundle_incompatible, security_updates. Values are booleans. security_updates defaults false (opt-in). */
    email_preferences: Json;
    /** True when the account was created through /private/accept_invitation (invited members), false for normal self-signups. */
    created_via_invite: boolean;
    /** Optional BCP 47 locale tag used for date and number formatting. Language stays independent from formatting. */
    format_locale: string | null;
    /** Optional Discord username supplied by the user for future experience enrichment. */
    discord_username: string | null;
    /** Optional GitHub username supplied by the user for future experience enrichment. */
    github_username: string | null;
    github_id: bigint | null;
    /** Persisted create-app onboarding wizard progress for resume and admin drop-off. Keys: status, step, flow, final_step, development_environment, intent, details_step, setup_stage, app_name, app_id, existing_app, existing_app_setup, store_url, imported_store_app_id, org_name, estimated_users_index, onboarding_attempt_id, last_run_id, abtests, updated_at, completed_at. */
    onboarding: Json;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "created_at"; decode(value: string): string }, { readonly name: "image_url"; decode(value: string): string }, { readonly name: "first_name"; decode(value: string): string }, { readonly name: "last_name"; decode(value: string): string }, { readonly name: "country"; decode(value: string): string }, { readonly name: "email"; decode(value: string): string }, { readonly name: "id"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "enable_notifications"; decode(value: string): boolean }, { readonly name: "opt_for_newsletters"; decode(value: string): boolean }, { readonly name: "ban_time"; decode(value: string): string }, { readonly name: "email_preferences"; decode(value: string): Json }, { readonly name: "created_via_invite"; decode(value: string): boolean }, { readonly name: "format_locale"; decode(value: string): string }, { readonly name: "discord_username"; decode(value: string): string }, { readonly name: "github_username"; decode(value: string): string }, { readonly name: "github_id"; decode(value: string): bigint }, { readonly name: "onboarding"; decode(value: string): Json }] } }
}

export const insertOrgUserMembership = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.org_users (user_id, org_id, rbac_role_name, is_invite)\nVALUES (:userId, :orgId, :rbacRoleName, false)\n",
  params: ["userId","orgId","rbacRoleName"],
  cardinality: "none",
  text: "INSERT INTO public.org_users (user_id, org_id, rbac_role_name, is_invite)\nVALUES ($1, $2, $3, false)",
  order: ["userId","orgId","rbacRoleName"],
  marks: [[82,84],[86,88],[90,92]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"rbacRoleName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true}},
  columns: [],
  source: "supabase/functions/_backend/private/auth_queries/sso/insert_org_user_membership.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<insertOrgUserMembership.Params, insertOrgUserMembership.Row, "none", "postgres", insertOrgUserMembership.QueryError> & QueryColumns<insertOrgUserMembership.Row> & {
  readonly source: string;
  readonly "~standard": insertOrgUserMembership.StandardQuery;
};
export declare namespace insertOrgUserMembership {
  type Params = { userId: string; orgId: string; rbacRoleName?: string | null };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const insertOrgUserMembershipOnConflictNothing = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.org_users (user_id, org_id, rbac_role_name, is_invite)\nVALUES (:userId, :orgId, :rbacRoleName, false)\nON CONFLICT DO NOTHING\nRETURNING 1 AS ok\n",
  params: ["userId","orgId","rbacRoleName"],
  cardinality: "maybeOne",
  text: "INSERT INTO public.org_users (user_id, org_id, rbac_role_name, is_invite)\nVALUES ($1, $2, $3, false)\nON CONFLICT DO NOTHING\nRETURNING 1 AS ok",
  order: ["userId","orgId","rbacRoleName"],
  marks: [[82,84],[86,88],[90,92]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"rbacRoleName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true}},
  columns: [["ok","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "ok": v[0] }),
  source: "supabase/functions/_backend/private/auth_queries/sso/insert_org_user_membership_on_conflict_nothing.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<insertOrgUserMembershipOnConflictNothing.Params, insertOrgUserMembershipOnConflictNothing.Row, "maybeOne", "postgres", insertOrgUserMembershipOnConflictNothing.QueryError> & QueryColumns<insertOrgUserMembershipOnConflictNothing.Row> & {
  readonly source: string;
  readonly "~standard": insertOrgUserMembershipOnConflictNothing.StandardQuery;
};
export declare namespace insertOrgUserMembershipOnConflictNothing {
  type Params = { userId: string; orgId: string; rbacRoleName?: string | null };
  type Row = { ok: 1 };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "ok"; decode(value: string): 1 }] } }
}

export const insertRoleBinding = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, channel_id, granted_by, reason, is_direct)\nVALUES (:principalType, :principalId, :roleId, :scopeType, :orgId, :appId::nullable(uuid), :channelId::nullable(uuid), :grantedBy, :reason::nullable(text), true)\nRETURNING id, principal_type, principal_id, role_id, scope_type, org_id, app_id, bundle_id::float8 AS bundle_id, channel_id, granted_by, granted_at, expires_at, reason, is_direct, parent_binding_id\n",
  params: ["principalType","principalId","roleId","scopeType","orgId","appId","channelId","grantedBy","reason"],
  cardinality: "maybeOne",
  text: "INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, channel_id, granted_by, reason, is_direct)\nVALUES ($1, $2, $3, $4, $5, $6::uuid, $7::uuid, $8, $9::text, true)\nRETURNING id, principal_type, principal_id, role_id, scope_type, org_id, app_id, bundle_id::float8 AS bundle_id, channel_id, granted_by, granted_at, expires_at, reason, is_direct, parent_binding_id",
  order: ["principalType","principalId","roleId","scopeType","orgId","appId","channelId","grantedBy","reason"],
  marks: [[152,154],[156,158],[160,162],[164,166],[168,170],[172,174],[182,184],[192,194],[196,198]],
  inputs: {"principalType":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"principalId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"roleId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"scopeType":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true},"appId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true},"channelId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true},"grantedBy":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"reason":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true}},
  columns: [["id","text"],["principal_type","text"],["principal_id","text"],["role_id","text"],["scope_type","text"],["org_id","text"],["app_id","text"],["bundle_id","float"],["channel_id","text"],["granted_by","text"],["granted_at","timestamptz"],["expires_at","timestamptz"],["reason","text"],["is_direct","bool"],["parent_binding_id","text"]],
  readers: { bool: reylo.readBool, float: reylo.readNumber, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "principal_type": v[1], "principal_id": v[2], "role_id": v[3], "scope_type": v[4], "org_id": v[5], "app_id": v[6], "bundle_id": v[7], "channel_id": v[8], "granted_by": v[9], "granted_at": v[10], "expires_at": v[11], "reason": v[12], "is_direct": v[13], "parent_binding_id": v[14] }),
  source: "supabase/functions/_backend/private/auth_queries/rbac/insert_role_binding.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<insertRoleBinding.Params, insertRoleBinding.Row, "maybeOne", "postgres", insertRoleBinding.QueryError> & QueryColumns<insertRoleBinding.Row> & {
  readonly source: string;
  readonly "~standard": insertRoleBinding.StandardQuery;
};
export declare namespace insertRoleBinding {
  type Params = { principalType: string; principalId: string; roleId: string; scopeType: string; orgId?: string | null; appId?: string | null; channelId?: string | null; grantedBy: string; reason?: string | null };
  type Row = { id: string; principal_type: string; principal_id: string; role_id: string; scope_type: string; org_id: string | null; app_id: string | null; bundle_id: number | null; channel_id: string | null; granted_by: string; granted_at: string; expires_at: string | null; reason: string | null; is_direct: boolean; parent_binding_id: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "principal_type"; decode(value: string): string }, { readonly name: "principal_id"; decode(value: string): string }, { readonly name: "role_id"; decode(value: string): string }, { readonly name: "scope_type"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "bundle_id"; decode(value: string): number }, { readonly name: "channel_id"; decode(value: string): string }, { readonly name: "granted_by"; decode(value: string): string }, { readonly name: "granted_at"; decode(value: string): string }, { readonly name: "expires_at"; decode(value: string): string }, { readonly name: "reason"; decode(value: string): string }, { readonly name: "is_direct"; decode(value: string): boolean }, { readonly name: "parent_binding_id"; decode(value: string): string }] } }
}

export const insertSsoMappedAppRoleBindings = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :userId::uuid AS user_id,\n         :orgId::uuid AS org_id,\n         :appRoles::jsonb AS app_roles\n)\nINSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, granted_by, reason, is_direct)\nSELECT public.rbac_principal_user(), input.user_id, r.id, public.rbac_scope_app(), input.org_id, a.id, input.user_id, 'SSO role mapping', true\nFROM input\nCROSS JOIN LATERAL jsonb_each_text(input.app_roles) mapped\nJOIN public.apps a ON a.id = mapped.key::uuid AND a.owner_org = input.org_id\nJOIN public.roles r ON r.name = mapped.value AND r.scope_type = public.rbac_scope_app()\nON CONFLICT DO NOTHING\n",
  params: ["userId","orgId","appRoles"],
  cardinality: "none",
  text: "WITH input AS (\n  SELECT $1::uuid AS user_id,\n         $2::uuid AS org_id,\n         $3::jsonb AS app_roles\n)\nINSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, granted_by, reason, is_direct)\nSELECT public.rbac_principal_user(), input.user_id, r.id, public.rbac_scope_app(), input.org_id, a.id, input.user_id, 'SSO role mapping', true\nFROM input\nCROSS JOIN LATERAL jsonb_each_text(input.app_roles) mapped\nJOIN public.apps a ON a.id = mapped.key::uuid AND a.owner_org = input.org_id\nJOIN public.roles r ON r.name = mapped.value AND r.scope_type = public.rbac_scope_app()\nON CONFLICT DO NOTHING",
  order: ["userId","orgId","appRoles"],
  marks: [[25,27],[55,57],[84,86]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"appRoles":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false}},
  columns: [],
  jsonWriter: reylo.jsonWriter,
  source: "supabase/functions/_backend/private/auth_queries/sso/insert_sso_mapped_app_role_bindings.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<insertSsoMappedAppRoleBindings.Params, insertSsoMappedAppRoleBindings.Row, "none", "postgres", insertSsoMappedAppRoleBindings.QueryError> & QueryColumns<insertSsoMappedAppRoleBindings.Row> & {
  readonly source: string;
  readonly "~standard": insertSsoMappedAppRoleBindings.StandardQuery;
};
export declare namespace insertSsoMappedAppRoleBindings {
  type Params = { userId: string; orgId: string; appRoles: JsonInput };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const insertSsoMappedGroupMemberships = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :userId::uuid AS user_id,\n         :orgId::uuid AS org_id,\n         :groupIds::uuid[] AS group_ids\n)\nINSERT INTO public.group_members (group_id, user_id, added_by)\nSELECT g.id, input.user_id, input.user_id\nFROM input\nINNER JOIN public.groups g\n  ON g.id = ANY(input.group_ids)\n  AND g.org_id = input.org_id\nON CONFLICT DO NOTHING\n",
  params: ["userId","orgId","groupIds"],
  cardinality: "none",
  text: "WITH input AS (\n  SELECT $1::uuid AS user_id,\n         $2::uuid AS org_id,\n         $3::uuid[] AS group_ids\n)\nINSERT INTO public.group_members (group_id, user_id, added_by)\nSELECT g.id, input.user_id, input.user_id\nFROM input\nINNER JOIN public.groups g\n  ON g.id = ANY(input.group_ids)\n  AND g.org_id = input.org_id\nON CONFLICT DO NOTHING",
  order: ["userId","orgId","groupIds"],
  marks: [[25,27],[55,57],[84,86]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"groupIds":{"type":{"kind":"array","element":{"type":{"kind":"uuid","label":"uuid"},"nullable":true},"label":"_uuid"},"kind":"text[]","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/private/auth_queries/sso/insert_sso_mapped_group_memberships.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<insertSsoMappedGroupMemberships.Params, insertSsoMappedGroupMemberships.Row, "none", "postgres", insertSsoMappedGroupMemberships.QueryError> & QueryColumns<insertSsoMappedGroupMemberships.Row> & {
  readonly source: string;
  readonly "~standard": insertSsoMappedGroupMemberships.StandardQuery;
};
export declare namespace insertSsoMappedGroupMemberships {
  type Params = { userId: string; orgId: string; groupIds: string[] };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const insertSsoMappedOrgRoleBinding = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :userId::uuid AS user_id,\n         :orgId::uuid AS org_id,\n         :roleName::text AS role_name\n)\nINSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by, reason, is_direct)\nSELECT public.rbac_principal_user(), input.user_id, r.id, public.rbac_scope_org(), input.org_id, input.user_id, 'SSO role mapping', true\nFROM input\nINNER JOIN public.roles r\n  ON r.name = input.role_name\n  AND r.scope_type = public.rbac_scope_org()\n",
  params: ["userId","orgId","roleName"],
  cardinality: "none",
  text: "WITH input AS (\n  SELECT $1::uuid AS user_id,\n         $2::uuid AS org_id,\n         $3::text AS role_name\n)\nINSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by, reason, is_direct)\nSELECT public.rbac_principal_user(), input.user_id, r.id, public.rbac_scope_org(), input.org_id, input.user_id, 'SSO role mapping', true\nFROM input\nINNER JOIN public.roles r\n  ON r.name = input.role_name\n  AND r.scope_type = public.rbac_scope_org()",
  order: ["userId","orgId","roleName"],
  marks: [[25,27],[55,57],[84,86]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"roleName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/private/auth_queries/sso/insert_sso_mapped_org_role_binding.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<insertSsoMappedOrgRoleBinding.Params, insertSsoMappedOrgRoleBinding.Row, "none", "postgres", insertSsoMappedOrgRoleBinding.QueryError> & QueryColumns<insertSsoMappedOrgRoleBinding.Row> & {
  readonly source: string;
  readonly "~standard": insertSsoMappedOrgRoleBinding.StandardQuery;
};
export declare namespace insertSsoMappedOrgRoleBinding {
  type Params = { userId: string; orgId: string; roleName: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const insertSsoOrgRoleBinding = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :userId::uuid AS user_id,\n         :orgId::uuid AS org_id,\n         :roleId::uuid AS role_id\n)\nINSERT INTO public.role_bindings (\n  principal_type,\n  principal_id,\n  role_id,\n  scope_type,\n  org_id,\n  granted_by,\n  reason,\n  is_direct\n)\nSELECT\n  public.rbac_principal_user(),\n  input.user_id,\n  input.role_id,\n  public.rbac_scope_org(),\n  input.org_id,\n  input.user_id,\n  'SSO org membership provisioning',\n  true\nFROM input\nON CONFLICT DO NOTHING\n",
  params: ["userId","orgId","roleId"],
  cardinality: "none",
  text: "WITH input AS (\n  SELECT $1::uuid AS user_id,\n         $2::uuid AS org_id,\n         $3::uuid AS role_id\n)\nINSERT INTO public.role_bindings (\n  principal_type,\n  principal_id,\n  role_id,\n  scope_type,\n  org_id,\n  granted_by,\n  reason,\n  is_direct\n)\nSELECT\n  public.rbac_principal_user(),\n  input.user_id,\n  input.role_id,\n  public.rbac_scope_org(),\n  input.org_id,\n  input.user_id,\n  'SSO org membership provisioning',\n  true\nFROM input\nON CONFLICT DO NOTHING",
  order: ["userId","orgId","roleId"],
  marks: [[25,27],[55,57],[84,86]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"roleId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/private/auth_queries/sso/insert_sso_org_role_binding.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<insertSsoOrgRoleBinding.Params, insertSsoOrgRoleBinding.Row, "none", "postgres", insertSsoOrgRoleBinding.QueryError> & QueryColumns<insertSsoOrgRoleBinding.Row> & {
  readonly source: string;
  readonly "~standard": insertSsoOrgRoleBinding.StandardQuery;
};
export declare namespace insertSsoOrgRoleBinding {
  type Params = { userId: string; orgId: string; roleId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const insertSsoProvider = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.sso_providers (org_id, domain, status, dns_verification_token, metadata_url, metadata_xml, attribute_mapping)\nVALUES (:orgId, :domain, 'pending_verification', :dnsVerificationToken, :metadataUrl::nullable(text), :metadataXml::nullable(text), :attributeMapping::nullable(jsonb))\nRETURNING *\n",
  params: ["orgId","domain","dnsVerificationToken","metadataUrl","metadataXml","attributeMapping"],
  cardinality: "one",
  text: "INSERT INTO public.sso_providers (org_id, domain, status, dns_verification_token, metadata_url, metadata_xml, attribute_mapping)\nVALUES ($1, $2, 'pending_verification', $3, $4::text, $5::text, $6::jsonb)\nRETURNING *",
  order: ["orgId","domain","dnsVerificationToken","metadataUrl","metadataXml","attributeMapping"],
  marks: [[137,139],[141,143],[169,171],[173,175],[183,185],[193,195]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"domain":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"dnsVerificationToken":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"metadataUrl":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"metadataXml":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"attributeMapping":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":true}},
  columns: [["id","text"],["org_id","text"],["domain","text"],["provider_id","text"],["status","text"],["enforce_sso","bool"],["dns_verification_token","text"],["dns_verified_at","timestamptz"],["metadata_url","text"],["attribute_mapping","json"],["created_at","timestamptz"],["updated_at","timestamptz"],["metadata_xml","text"],["role_mapping","json"]],
  readers: { bool: reylo.readBool, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "org_id": v[1], "domain": v[2], "provider_id": v[3], "status": v[4], "enforce_sso": v[5], "dns_verification_token": v[6], "dns_verified_at": v[7], "metadata_url": v[8], "attribute_mapping": v[9], "created_at": v[10], "updated_at": v[11], "metadata_xml": v[12], "role_mapping": v[13] }),
  jsonWriter: reylo.jsonWriter,
  source: "supabase/functions/_backend/private/auth_queries/sso/insert_sso_provider.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<insertSsoProvider.Params, insertSsoProvider.Row, "one", "postgres", insertSsoProvider.QueryError> & QueryColumns<insertSsoProvider.Row> & {
  readonly source: string;
  readonly "~standard": insertSsoProvider.StandardQuery;
};
export declare namespace insertSsoProvider {
  type Params = {
    orgId: string;
    domain: string;
    dnsVerificationToken: string;
    metadataUrl?: string | null;
    /** Raw IdP SAML metadata, used instead of metadata_url when the IdP metadata endpoint is not reachable. Sent to Supabase Auth on activation. */
    metadataXml?: string | null;
    attributeMapping?: JsonInput;
  };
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
    created_at: string;
    updated_at: string;
    /** Raw IdP SAML metadata, used instead of metadata_url when the IdP metadata endpoint is not reachable. Sent to Supabase Auth on activation. */
    metadata_xml: string | null;
    /** Optional SAML attribute to org role/group mapping applied on every SSO login. NULL = legacy behavior (org_member for new members). */
    role_mapping: Record<string, Json> | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "domain"; decode(value: string): string }, { readonly name: "provider_id"; decode(value: string): string }, { readonly name: "status"; decode(value: string): "pending_verification" | "verified" | "active" | "disabled" }, { readonly name: "enforce_sso"; decode(value: string): boolean }, { readonly name: "dns_verification_token"; decode(value: string): string }, { readonly name: "dns_verified_at"; decode(value: string): string }, { readonly name: "metadata_url"; decode(value: string): string }, { readonly name: "attribute_mapping"; decode(value: string): Json }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "metadata_xml"; decode(value: string): string }, { readonly name: "role_mapping"; decode(value: string): Record<string, Json> }] } }
}

export const insertSsoProviderOrgLink = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.sso_provider_org_links (sso_provider_id, org_id, linked_by)\nVALUES (:providerId, :orgId, :linkedBy::nullable(uuid))\nRETURNING sso_provider_id AS provider_id, org_id, role_mapping, created_at\n",
  params: ["providerId","orgId","linkedBy"],
  cardinality: "one",
  text: "INSERT INTO public.sso_provider_org_links (sso_provider_id, org_id, linked_by)\nVALUES ($1, $2, $3::uuid)\nRETURNING sso_provider_id AS provider_id, org_id, role_mapping, created_at",
  order: ["providerId","orgId","linkedBy"],
  marks: [[87,89],[91,93],[95,97]],
  inputs: {"providerId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"linkedBy":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true}},
  columns: [["provider_id","text"],["org_id","text"],["role_mapping","json"],["created_at","timestamptz"]],
  readers: { json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "provider_id": v[0], "org_id": v[1], "role_mapping": v[2], "created_at": v[3] }),
  source: "supabase/functions/_backend/private/auth_queries/sso/insert_sso_provider_org_link.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<insertSsoProviderOrgLink.Params, insertSsoProviderOrgLink.Row, "one", "postgres", insertSsoProviderOrgLink.QueryError> & QueryColumns<insertSsoProviderOrgLink.Row> & {
  readonly source: string;
  readonly "~standard": insertSsoProviderOrgLink.StandardQuery;
};
export declare namespace insertSsoProviderOrgLink {
  type Params = { providerId: string; orgId: string; linkedBy?: string | null };
  type Row = { provider_id: string; org_id: string; role_mapping: Record<string, Json> | null; created_at: string };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "created_at" | "id" | "org_id" | "sso_provider_id" | "updated_at"; table: "sso_provider_org_links" };
    "23503": { constraint: "sso_provider_org_links_linked_by_fkey" | "sso_provider_org_links_org_id_fkey" | "sso_provider_org_links_sso_provider_id_fkey"; table: "orgs" | "sso_provider_org_links" | "sso_providers" | "users" };
    "23505": { constraint: "sso_provider_org_links_pkey" | "sso_provider_org_links_provider_org_key"; table: "sso_provider_org_links" };
    "23514": { constraint: "sso_provider_org_links_role_mapping_object_check"; table: "sso_provider_org_links" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "provider_id"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "role_mapping"; decode(value: string): Record<string, Json> }, { readonly name: "created_at"; decode(value: string): string }] } }
}

export const insertSsoPublicUser = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.users (id, email, first_name, last_name, enable_notifications, opt_for_newsletters, country)\nVALUES (:id, :email, :firstName::nullable(text), :lastName::nullable(text), true, true, :country::nullable(text))\n",
  params: ["id","email","firstName","lastName","country"],
  cardinality: "none",
  text: "INSERT INTO public.users (id, email, first_name, last_name, enable_notifications, opt_for_newsletters, country)\nVALUES ($1, $2, $3::text, $4::text, true, true, $5::text)",
  order: ["id","email","firstName","lastName","country"],
  marks: [[120,122],[124,126],[128,130],[138,140],[160,162]],
  inputs: {"id":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"email":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"firstName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"lastName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"country":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true}},
  columns: [],
  source: "supabase/functions/_backend/private/auth_queries/sso/insert_sso_public_user.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<insertSsoPublicUser.Params, insertSsoPublicUser.Row, "none", "postgres", insertSsoPublicUser.QueryError> & QueryColumns<insertSsoPublicUser.Row> & {
  readonly source: string;
  readonly "~standard": insertSsoPublicUser.StandardQuery;
};
export declare namespace insertSsoPublicUser {
  type Params = { id: string; email: string; firstName?: string | null; lastName?: string | null; country?: string | null };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const insertTmpUserInvitation = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.tmp_users (email, org_id, rbac_role_name, first_name, last_name, invited_by_user_id)\nVALUES (:email, :orgId, :rbacRoleName, :firstName, :lastName, :invitedByUserId)\n",
  params: ["email","orgId","rbacRoleName","firstName","lastName","invitedByUserId"],
  cardinality: "none",
  text: "INSERT INTO public.tmp_users (email, org_id, rbac_role_name, first_name, last_name, invited_by_user_id)\nVALUES ($1, $2, $3, $4, $5, $6)",
  order: ["email","orgId","rbacRoleName","firstName","lastName","invitedByUserId"],
  marks: [[112,114],[116,118],[120,122],[124,126],[128,130],[132,134]],
  inputs: {"email":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"rbacRoleName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"firstName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"lastName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"invitedByUserId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true}},
  columns: [],
  source: "supabase/functions/_backend/private/auth_queries/invitations/insert_tmp_user_invitation.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<insertTmpUserInvitation.Params, insertTmpUserInvitation.Row, "none", "postgres", insertTmpUserInvitation.QueryError> & QueryColumns<insertTmpUserInvitation.Row> & {
  readonly source: string;
  readonly "~standard": insertTmpUserInvitation.StandardQuery;
};
export declare namespace insertTmpUserInvitation {
  type Params = {
    email: string;
    orgId: string;
    rbacRoleName: string;
    firstName: string;
    lastName: string;
    /** User who created or last legitimately updated the invitation role. Legacy pending rows without durable grantor evidence stay NULL; accept_tmp_user_invitation returns INVITER_NOT_FOUND until the invite is reissued or updated via update_tmp_invite_role_rbac. */
    invitedByUserId?: string | null;
  };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const listActiveOrgSsoRoleMappings = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :orgId::uuid AS org_id\n)\nSELECT p.provider_id, p.role_mapping\nFROM input\nINNER JOIN public.sso_providers p ON p.org_id = input.org_id\nWHERE p.status = 'active'\n  AND p.provider_id IS NOT NULL\n  AND p.role_mapping IS NOT NULL\nUNION ALL\nSELECT p.provider_id, l.role_mapping\nFROM input\nINNER JOIN public.sso_provider_org_links l ON l.org_id = input.org_id\nJOIN public.sso_providers p ON p.id = l.sso_provider_id\nWHERE p.status = 'active'\n  AND p.provider_id IS NOT NULL\n  AND l.role_mapping IS NOT NULL\n",
  params: ["orgId"],
  cardinality: "many",
  readOnly: true,
  text: "WITH input AS (\n  SELECT $1::uuid AS org_id\n)\nSELECT p.provider_id, p.role_mapping\nFROM input\nINNER JOIN public.sso_providers p ON p.org_id = input.org_id\nWHERE p.status = 'active'\n  AND p.provider_id IS NOT NULL\n  AND p.role_mapping IS NOT NULL\nUNION ALL\nSELECT p.provider_id, l.role_mapping\nFROM input\nINNER JOIN public.sso_provider_org_links l ON l.org_id = input.org_id\nJOIN public.sso_providers p ON p.id = l.sso_provider_id\nWHERE p.status = 'active'\n  AND p.provider_id IS NOT NULL\n  AND l.role_mapping IS NOT NULL",
  order: ["orgId"],
  marks: [[25,27]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["provider_id","text"],["role_mapping","json"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "provider_id": v[0], "role_mapping": v[1] }),
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/sso/list_active_org_sso_role_mappings.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listActiveOrgSsoRoleMappings.Params, listActiveOrgSsoRoleMappings.Row, "many", "postgres", listActiveOrgSsoRoleMappings.QueryError> & QueryColumns<listActiveOrgSsoRoleMappings.Row> & {
  readonly source: string;
  readonly "~standard": listActiveOrgSsoRoleMappings.StandardQuery;
};
export declare namespace listActiveOrgSsoRoleMappings {
  type Params = { orgId: string };
  type Row = { provider_id: string; role_mapping: Json };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "provider_id"; decode(value: string): string }, { readonly name: "role_mapping"; decode(value: string): Json }] } }
}

export const listAppChannelRoleBindings = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT role_bindings.id,\n       role_bindings.principal_type,\n       role_bindings.principal_id,\n       role_bindings.role_id,\n       roles.name AS \"role_name\",\n       roles.description AS \"role_description\",\n       role_bindings.scope_type,\n       role_bindings.org_id,\n       role_bindings.app_id,\n       role_bindings.channel_id,\n       role_bindings.granted_at,\n       role_bindings.granted_by,\n       role_bindings.expires_at,\n       role_bindings.reason,\n       role_bindings.is_direct,\n       CASE\n         WHEN role_bindings.principal_type = 'user' THEN users.email\n         WHEN role_bindings.principal_type = 'group' THEN groups.name\n         ELSE role_bindings.principal_id::text\n       END AS \"principal_name\"\nFROM public.role_bindings\nINNER JOIN public.roles ON role_bindings.role_id = roles.id\nLEFT JOIN public.users ON (role_bindings.principal_type = 'user' AND role_bindings.principal_id = users.id)\nLEFT JOIN public.groups ON (role_bindings.principal_type = 'group' AND role_bindings.principal_id = groups.id)\nWHERE role_bindings.scope_type = 'channel'\n  AND role_bindings.app_id = :appId\n  AND role_bindings.org_id = :orgId\nORDER BY role_bindings.granted_at\n",
  params: ["appId","orgId"],
  cardinality: "many",
  text: "SELECT role_bindings.id,\n       role_bindings.principal_type,\n       role_bindings.principal_id,\n       role_bindings.role_id,\n       roles.name AS \"role_name\",\n       roles.description AS \"role_description\",\n       role_bindings.scope_type,\n       role_bindings.org_id,\n       role_bindings.app_id,\n       role_bindings.channel_id,\n       role_bindings.granted_at,\n       role_bindings.granted_by,\n       role_bindings.expires_at,\n       role_bindings.reason,\n       role_bindings.is_direct,\n       CASE\n         WHEN role_bindings.principal_type = 'user' THEN users.email\n         WHEN role_bindings.principal_type = 'group' THEN groups.name\n         ELSE role_bindings.principal_id::text\n       END AS \"principal_name\"\nFROM public.role_bindings\nINNER JOIN public.roles ON role_bindings.role_id = roles.id\nLEFT JOIN public.users ON (role_bindings.principal_type = 'user' AND role_bindings.principal_id = users.id)\nLEFT JOIN public.groups ON (role_bindings.principal_type = 'group' AND role_bindings.principal_id = groups.id)\nWHERE role_bindings.scope_type = 'channel'\n  AND role_bindings.app_id = $1\n  AND role_bindings.org_id = $2\nORDER BY role_bindings.granted_at",
  order: ["appId","orgId"],
  marks: [[1099,1101],[1131,1133]],
  inputs: {"appId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["principal_type","text"],["principal_id","text"],["role_id","text"],["role_name","text"],["role_description","text"],["scope_type","text"],["org_id","text"],["app_id","text"],["channel_id","text"],["granted_at","timestamptz"],["granted_by","text"],["expires_at","timestamptz"],["reason","text"],["is_direct","bool"],["principal_name","text"]],
  readers: { bool: reylo.readBool, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "principal_type": v[1], "principal_id": v[2], "role_id": v[3], "role_name": v[4], "role_description": v[5], "scope_type": v[6], "org_id": v[7], "app_id": v[8], "channel_id": v[9], "granted_at": v[10], "granted_by": v[11], "expires_at": v[12], "reason": v[13], "is_direct": v[14], "principal_name": v[15] }),
  key: ["id"],
  outer: {"order":true},
  source: "supabase/functions/_backend/private/auth_queries/rbac/list_app_channel_role_bindings.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listAppChannelRoleBindings.Params, listAppChannelRoleBindings.Row, "many", "postgres", listAppChannelRoleBindings.QueryError> & QueryColumns<listAppChannelRoleBindings.Row> & {
  readonly source: string;
  readonly "~standard": listAppChannelRoleBindings.StandardQuery;
};
export declare namespace listAppChannelRoleBindings {
  type Params = { appId: string; orgId: string };
  type Row = { id: string; principal_type: string; principal_id: string; role_id: string; role_name: string; role_description: string | null; scope_type: string; org_id: string; app_id: string; channel_id: string | null; granted_at: string; granted_by: string; expires_at: string | null; reason: string | null; is_direct: boolean; principal_name: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "principal_type"; decode(value: string): string }, { readonly name: "principal_id"; decode(value: string): string }, { readonly name: "role_id"; decode(value: string): string }, { readonly name: "role_name"; decode(value: string): string }, { readonly name: "role_description"; decode(value: string): string }, { readonly name: "scope_type"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "channel_id"; decode(value: string): string }, { readonly name: "granted_at"; decode(value: string): string }, { readonly name: "granted_by"; decode(value: string): string }, { readonly name: "expires_at"; decode(value: string): string }, { readonly name: "reason"; decode(value: string): string }, { readonly name: "is_direct"; decode(value: string): boolean }, { readonly name: "principal_name"; decode(value: string): string }] } }
}

export const listAssignableRoles = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT roles.id,\n       roles.name,\n       roles.scope_type,\n       roles.description,\n       roles.priority_rank,\n       roles.is_assignable\nFROM public.roles\nWHERE roles.is_assignable = true\nORDER BY roles.priority_rank\n",
  params: [],
  cardinality: "many",
  readOnly: true,
  text: "SELECT roles.id,\n       roles.name,\n       roles.scope_type,\n       roles.description,\n       roles.priority_rank,\n       roles.is_assignable\nFROM public.roles\nWHERE roles.is_assignable = true\nORDER BY roles.priority_rank",
  order: [],
  marks: [],
  inputs: {},
  columns: [["id","text"],["name","text"],["scope_type","text"],["description","text"],["priority_rank","int"],["is_assignable","bool"]],
  readers: { bool: reylo.readBool, int: reylo.readNumber },
  row: (v) => ({ "id": v[0], "name": v[1], "scope_type": v[2], "description": v[3], "priority_rank": v[4], "is_assignable": v[5] }),
  key: ["id"],
  outer: {"order":true},
  source: "supabase/functions/_backend/private/auth_queries/rbac/list_assignable_roles.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listAssignableRoles.Params, listAssignableRoles.Row, "many", "postgres", listAssignableRoles.QueryError> & QueryColumns<listAssignableRoles.Row> & {
  readonly source: string;
  readonly "~standard": listAssignableRoles.StandardQuery;
};
export declare namespace listAssignableRoles {
  type Params = Record<string, never>;
  type Row = { id: string; name: string; scope_type: string; description: string | null; priority_rank: number; is_assignable: boolean };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "scope_type"; decode(value: string): string }, { readonly name: "description"; decode(value: string): string }, { readonly name: "priority_rank"; decode(value: string): number }, { readonly name: "is_assignable"; decode(value: string): boolean }] } }
}

export const listAssignableRolesByScope = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT roles.id,\n       roles.name,\n       roles.scope_type,\n       roles.description,\n       roles.priority_rank,\n       roles.is_assignable\nFROM public.roles\nWHERE roles.scope_type = :scopeType\n  AND roles.is_assignable = true\nORDER BY roles.priority_rank\n",
  params: ["scopeType"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT roles.id,\n       roles.name,\n       roles.scope_type,\n       roles.description,\n       roles.priority_rank,\n       roles.is_assignable\nFROM public.roles\nWHERE roles.scope_type = $1\n  AND roles.is_assignable = true\nORDER BY roles.priority_rank",
  order: ["scopeType"],
  marks: [[185,187]],
  inputs: {"scopeType":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"],["name","text"],["scope_type","text"],["description","text"],["priority_rank","int"],["is_assignable","bool"]],
  readers: { bool: reylo.readBool, int: reylo.readNumber },
  row: (v) => ({ "id": v[0], "name": v[1], "scope_type": v[2], "description": v[3], "priority_rank": v[4], "is_assignable": v[5] }),
  key: ["id"],
  outer: {"order":true},
  source: "supabase/functions/_backend/private/auth_queries/rbac/list_assignable_roles_by_scope.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listAssignableRolesByScope.Params, listAssignableRolesByScope.Row, "many", "postgres", listAssignableRolesByScope.QueryError> & QueryColumns<listAssignableRolesByScope.Row> & {
  readonly source: string;
  readonly "~standard": listAssignableRolesByScope.StandardQuery;
};
export declare namespace listAssignableRolesByScope {
  type Params = { scopeType: string };
  type Row = { id: string; name: string; scope_type: string; description: string | null; priority_rank: number; is_assignable: boolean };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "scope_type"; decode(value: string): string }, { readonly name: "description"; decode(value: string): string }, { readonly name: "priority_rank"; decode(value: string): number }, { readonly name: "is_assignable"; decode(value: string): boolean }] } }
}

export const listGroupMembersWithEmail = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT group_members.user_id,\n       users.email,\n       group_members.added_at\nFROM public.group_members\nINNER JOIN public.users ON group_members.user_id = users.id\nWHERE group_members.group_id = :groupId\nORDER BY users.email\n",
  params: ["groupId"],
  cardinality: "many",
  text: "SELECT group_members.user_id,\n       users.email,\n       group_members.added_at\nFROM public.group_members\nINNER JOIN public.users ON group_members.user_id = users.id\nWHERE group_members.group_id = $1\nORDER BY users.email",
  order: ["groupId"],
  marks: [[197,199]],
  inputs: {"groupId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["user_id","text"],["email","text"],["added_at","timestamptz"]],
  readers: { timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "user_id": v[0], "email": v[1], "added_at": v[2] }),
  key: ["user_id"],
  outer: {"order":true},
  source: "supabase/functions/_backend/private/auth_queries/rbac/list_group_members_with_email.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listGroupMembersWithEmail.Params, listGroupMembersWithEmail.Row, "many", "postgres", listGroupMembersWithEmail.QueryError> & QueryColumns<listGroupMembersWithEmail.Row> & {
  readonly source: string;
  readonly "~standard": listGroupMembersWithEmail.StandardQuery;
};
export declare namespace listGroupMembersWithEmail {
  type Params = { groupId: string };
  type Row = { user_id: string; email: string; added_at: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "user_id"; decode(value: string): string }, { readonly name: "email"; decode(value: string): string }, { readonly name: "added_at"; decode(value: string): string }] } }
}

export const listGroupsByOrg = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT groups.id,\n       groups.name,\n       groups.description,\n       groups.is_system,\n       groups.created_at\nFROM public.groups\nWHERE groups.org_id = :orgId\nORDER BY groups.name\n",
  params: ["orgId"],
  cardinality: "many",
  text: "SELECT groups.id,\n       groups.name,\n       groups.description,\n       groups.is_system,\n       groups.created_at\nFROM public.groups\nWHERE groups.org_id = $1\nORDER BY groups.name",
  order: ["orgId"],
  marks: [[156,158]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["name","text"],["description","text"],["is_system","bool"],["created_at","timestamptz"]],
  readers: { bool: reylo.readBool, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "name": v[1], "description": v[2], "is_system": v[3], "created_at": v[4] }),
  key: ["id"],
  ordered: true,
  outer: {"order":true},
  source: "supabase/functions/_backend/private/auth_queries/rbac/list_groups_by_org.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listGroupsByOrg.Params, listGroupsByOrg.Row, "many", "postgres", listGroupsByOrg.QueryError> & QueryColumns<listGroupsByOrg.Row> & {
  readonly source: string;
  readonly "~standard": listGroupsByOrg.StandardQuery;
};
export declare namespace listGroupsByOrg {
  type Params = { orgId: string };
  type Row = { id: string; name: string; description: string | null; is_system: boolean; created_at: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "description"; decode(value: string): string }, { readonly name: "is_system"; decode(value: string): boolean }, { readonly name: "created_at"; decode(value: string): string }]; readonly ordered: true } }
}

export const listLinkedOrgTargetsForShare = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT org_id, role_mapping\nFROM public.sso_provider_org_links\nWHERE sso_provider_id = :providerId\n  AND role_mapping IS NOT NULL\n  AND org_id <> :ownerOrgId\nORDER BY org_id\nFOR SHARE\n",
  params: ["providerId","ownerOrgId"],
  cardinality: "many",
  text: "SELECT org_id, role_mapping\nFROM public.sso_provider_org_links\nWHERE sso_provider_id = $1\n  AND role_mapping IS NOT NULL\n  AND org_id <> $2\nORDER BY org_id\nFOR SHARE",
  order: ["providerId","ownerOrgId"],
  marks: [[87,89],[137,139]],
  inputs: {"providerId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"ownerOrgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["org_id","text"],["role_mapping","json"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "org_id": v[0], "role_mapping": v[1] }),
  key: ["org_id"],
  ordered: true,
  outer: {"order":true,"lock":true},
  source: "supabase/functions/_backend/private/auth_queries/sso/list_linked_org_targets_for_share.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listLinkedOrgTargetsForShare.Params, listLinkedOrgTargetsForShare.Row, "many", "postgres", listLinkedOrgTargetsForShare.QueryError> & QueryColumns<listLinkedOrgTargetsForShare.Row> & {
  readonly source: string;
  readonly "~standard": listLinkedOrgTargetsForShare.StandardQuery;
};
export declare namespace listLinkedOrgTargetsForShare {
  type Params = { providerId: string; ownerOrgId: string };
  type Row = { org_id: string; role_mapping: Record<string, Json> };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "org_id"; decode(value: string): string }, { readonly name: "role_mapping"; decode(value: string): Record<string, Json> }]; readonly ordered: true } }
}

export const listLinkedSsoProvidersForOrg = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT p.id AS provider_id,\n       p.domain,\n       p.status,\n       p.org_id AS owner_org_id,\n       o.name AS owner_org_name,\n       l.role_mapping,\n       l.created_at\nFROM public.sso_provider_org_links l\nJOIN public.sso_providers p ON p.id = l.sso_provider_id\nJOIN public.orgs o ON o.id = p.org_id\nWHERE l.org_id = :orgId\nORDER BY p.domain\n",
  params: ["orgId"],
  cardinality: "many",
  text: "SELECT p.id AS provider_id,\n       p.domain,\n       p.status,\n       p.org_id AS owner_org_id,\n       o.name AS owner_org_name,\n       l.role_mapping,\n       l.created_at\nFROM public.sso_provider_org_links l\nJOIN public.sso_providers p ON p.id = l.sso_provider_id\nJOIN public.orgs o ON o.id = p.org_id\nWHERE l.org_id = $1\nORDER BY p.domain",
  order: ["orgId"],
  marks: [[319,321]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["provider_id","text"],["domain","text"],["status","text"],["owner_org_id","text"],["owner_org_name","text"],["role_mapping","json"],["created_at","timestamptz"]],
  readers: { json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "provider_id": v[0], "domain": v[1], "status": v[2], "owner_org_id": v[3], "owner_org_name": v[4], "role_mapping": v[5], "created_at": v[6] }),
  key: ["provider_id"],
  ordered: true,
  outer: {"order":true},
  source: "supabase/functions/_backend/private/auth_queries/sso/list_linked_sso_providers_for_org.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listLinkedSsoProvidersForOrg.Params, listLinkedSsoProvidersForOrg.Row, "many", "postgres", listLinkedSsoProvidersForOrg.QueryError> & QueryColumns<listLinkedSsoProvidersForOrg.Row> & {
  readonly source: string;
  readonly "~standard": listLinkedSsoProvidersForOrg.StandardQuery;
};
export declare namespace listLinkedSsoProvidersForOrg {
  type Params = { orgId: string };
  type Row = { provider_id: string; domain: string; status: "pending_verification" | "verified" | "active" | "disabled"; owner_org_id: string; owner_org_name: string; role_mapping: Record<string, Json> | null; created_at: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "provider_id"; decode(value: string): string }, { readonly name: "domain"; decode(value: string): string }, { readonly name: "status"; decode(value: string): "pending_verification" | "verified" | "active" | "disabled" }, { readonly name: "owner_org_id"; decode(value: string): string }, { readonly name: "owner_org_name"; decode(value: string): string }, { readonly name: "role_mapping"; decode(value: string): Record<string, Json> }, { readonly name: "created_at"; decode(value: string): string }]; readonly ordered: true } }
}

export const listLinkedSsoRoleMappings = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT role_mapping\nFROM public.sso_provider_org_links\nWHERE sso_provider_id = :providerId\n  AND role_mapping IS NOT NULL\n  AND org_id IS DISTINCT FROM :excludedOrgId::nullable(uuid)\n",
  params: ["providerId","excludedOrgId"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT role_mapping\nFROM public.sso_provider_org_links\nWHERE sso_provider_id = $1\n  AND role_mapping IS NOT NULL\n  AND org_id IS DISTINCT FROM $2::uuid",
  order: ["providerId","excludedOrgId"],
  marks: [[79,81],[143,145]],
  inputs: {"providerId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"excludedOrgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true}},
  columns: [["role_mapping","json"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "role_mapping": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/sso/list_linked_sso_role_mappings.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listLinkedSsoRoleMappings.Params, listLinkedSsoRoleMappings.Row, "many", "postgres", listLinkedSsoRoleMappings.QueryError> & QueryColumns<listLinkedSsoRoleMappings.Row> & {
  readonly source: string;
  readonly "~standard": listLinkedSsoRoleMappings.StandardQuery;
};
export declare namespace listLinkedSsoRoleMappings {
  type Params = { providerId: string; excludedOrgId?: string | null };
  type Row = { role_mapping: Record<string, Json> };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "role_mapping"; decode(value: string): Record<string, Json> }] } }
}

export const listOrgAppIdsInSet = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id\nFROM public.apps\nWHERE owner_org = :orgId\n  AND id = ANY(:appIds::uuid[])\n",
  params: ["orgId","appIds"],
  cardinality: "many",
  text: "SELECT id\nFROM public.apps\nWHERE owner_org = $1\n  AND id = ANY($2::uuid[])",
  order: ["orgId","appIds"],
  marks: [[45,47],[63,65]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"appIds":{"type":{"kind":"array","element":{"type":{"kind":"uuid","label":"uuid"},"nullable":true},"label":"_uuid"},"kind":"text[]","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  key: ["id"],
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/sso/list_org_app_ids_in_set.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listOrgAppIdsInSet.Params, listOrgAppIdsInSet.Row, "many", "postgres", listOrgAppIdsInSet.QueryError> & QueryColumns<listOrgAppIdsInSet.Row> & {
  readonly source: string;
  readonly "~standard": listOrgAppIdsInSet.StandardQuery;
};
export declare namespace listOrgAppIdsInSet {
  type Params = { orgId: string; appIds: string[] };
  type Row = {
    /** UUID scope id for RBAC (app-level roles reference this id). */
    id: string;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

export const listOrgAssignablePrincipals = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :orgId::uuid AS org_id\n),\nactive_users AS (\n  SELECT DISTINCT\n    'user'::text AS type,\n    users.id,\n    users.email AS label,\n    NULL::text AS detail\n  FROM input\n  CROSS JOIN public.users users\n  WHERE EXISTS (\n    SELECT 1\n    FROM public.role_bindings role_bindings\n    WHERE role_bindings.principal_type = public.rbac_principal_user()\n      AND role_bindings.principal_id = users.id\n      AND role_bindings.org_id = input.org_id\n      AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())\n  )\n),\norg_groups AS (\n  SELECT\n    'group'::text AS type,\n    groups.id,\n    groups.name AS label,\n    groups.description AS detail\n  FROM input\n  INNER JOIN public.groups groups ON groups.org_id = input.org_id\n)\nSELECT type, id, label, detail\nFROM active_users\nUNION ALL\nSELECT type, id, label, detail\nFROM org_groups\nORDER BY label\n",
  params: ["orgId"],
  cardinality: "many",
  text: "WITH input AS (\n  SELECT $1::uuid AS org_id\n),\nactive_users AS (\n  SELECT DISTINCT\n    'user'::text AS type,\n    users.id,\n    users.email AS label,\n    NULL::text AS detail\n  FROM input\n  CROSS JOIN public.users users\n  WHERE EXISTS (\n    SELECT 1\n    FROM public.role_bindings role_bindings\n    WHERE role_bindings.principal_type = public.rbac_principal_user()\n      AND role_bindings.principal_id = users.id\n      AND role_bindings.org_id = input.org_id\n      AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())\n  )\n),\norg_groups AS (\n  SELECT\n    'group'::text AS type,\n    groups.id,\n    groups.name AS label,\n    groups.description AS detail\n  FROM input\n  INNER JOIN public.groups groups ON groups.org_id = input.org_id\n)\nSELECT type, id, label, detail\nFROM active_users\nUNION ALL\nSELECT type, id, label, detail\nFROM org_groups\nORDER BY label",
  order: ["orgId"],
  marks: [[25,27]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["type","text"],["id","text"],["label","text"],["detail","text"]],
  row: (v) => ({ "type": v[0], "id": v[1], "label": v[2], "detail": v[3] }),
  outer: {"order":true},
  source: "supabase/functions/_backend/private/auth_queries/rbac/list_org_assignable_principals.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listOrgAssignablePrincipals.Params, listOrgAssignablePrincipals.Row, "many", "postgres", listOrgAssignablePrincipals.QueryError> & QueryColumns<listOrgAssignablePrincipals.Row> & {
  readonly source: string;
  readonly "~standard": listOrgAssignablePrincipals.StandardQuery;
};
export declare namespace listOrgAssignablePrincipals {
  type Params = { orgId: string };
  type Row = { type: string; id: string; label: string; detail: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "type"; decode(value: string): string }, { readonly name: "id"; decode(value: string): string }, { readonly name: "label"; decode(value: string): string }, { readonly name: "detail"; decode(value: string): string }] } }
}

export const listOrgGroupIdsInSet = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id\nFROM public.groups\nWHERE org_id = :orgId\n  AND id = ANY(:groupIds::uuid[])\n",
  params: ["orgId","groupIds"],
  cardinality: "many",
  text: "SELECT id\nFROM public.groups\nWHERE org_id = $1\n  AND id = ANY($2::uuid[])",
  order: ["orgId","groupIds"],
  marks: [[44,46],[62,64]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"groupIds":{"type":{"kind":"array","element":{"type":{"kind":"uuid","label":"uuid"},"nullable":true},"label":"_uuid"},"kind":"text[]","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  key: ["id"],
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/sso/list_org_group_ids_in_set.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listOrgGroupIdsInSet.Params, listOrgGroupIdsInSet.Row, "many", "postgres", listOrgGroupIdsInSet.QueryError> & QueryColumns<listOrgGroupIdsInSet.Row> & {
  readonly source: string;
  readonly "~standard": listOrgGroupIdsInSet.StandardQuery;
};
export declare namespace listOrgGroupIdsInSet {
  type Params = { orgId: string; groupIds: string[] };
  type Row = { id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

export const listOrgPrelinkCandidates = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT DISTINCT ON (ou.user_id)\n  ou.user_id,\n  au.email,\n  ai.id AS email_identity_id\nFROM public.org_users ou\nINNER JOIN auth_cf.users au\n  ON au.id = ou.user_id\nINNER JOIN auth_cf.identities ai\n  ON ai.user_id = au.id\n AND ai.provider = 'email'\nWHERE ou.org_id = :orgId\n  AND au.email IS NOT NULL\n  AND lower(split_part(au.email, '@', 2)) = :domain\nORDER BY ou.user_id, ai.created_at DESC NULLS LAST, ai.id\n",
  params: ["orgId","domain"],
  cardinality: "many",
  text: "SELECT DISTINCT ON (ou.user_id)\n  ou.user_id,\n  au.email,\n  ai.id AS email_identity_id\nFROM public.org_users ou\nINNER JOIN auth_cf.users au\n  ON au.id = ou.user_id\nINNER JOIN auth_cf.identities ai\n  ON ai.user_id = au.id\n AND ai.provider = 'email'\nWHERE ou.org_id = $1\n  AND au.email IS NOT NULL\n  AND lower(split_part(au.email, '@', 2)) = $2\nORDER BY ou.user_id, ai.created_at DESC NULLS LAST, ai.id",
  order: ["orgId","domain"],
  marks: [[266,268],[340,342]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"domain":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["user_id","text"],["email","text"],["email_identity_id","text"]],
  row: (v) => ({ "user_id": v[0], "email": v[1], "email_identity_id": v[2] }),
  key: ["user_id"],
  ordered: true,
  outer: {"order":true},
  source: "supabase/functions/_backend/private/auth_queries/sso/list_org_prelink_candidates.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listOrgPrelinkCandidates.Params, listOrgPrelinkCandidates.Row, "many", "postgres", listOrgPrelinkCandidates.QueryError> & QueryColumns<listOrgPrelinkCandidates.Row> & {
  readonly source: string;
  readonly "~standard": listOrgPrelinkCandidates.StandardQuery;
};
export declare namespace listOrgPrelinkCandidates {
  type Params = { orgId: string; domain: string };
  type Row = { user_id: string; email: string; email_identity_id: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "user_id"; decode(value: string): string }, { readonly name: "email"; decode(value: string): string }, { readonly name: "email_identity_id"; decode(value: string): string }]; readonly ordered: true } }
}

export const listOrgRoleBindings = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT role_bindings.id,\n       role_bindings.principal_type,\n       role_bindings.principal_id,\n       role_bindings.role_id,\n       roles.name AS \"role_name\",\n       roles.description AS \"role_description\",\n       role_bindings.scope_type,\n       role_bindings.org_id,\n       role_bindings.app_id,\n       role_bindings.channel_id,\n       role_bindings.granted_at,\n       role_bindings.granted_by,\n       role_bindings.expires_at,\n       role_bindings.reason,\n       role_bindings.is_direct\nFROM public.role_bindings\nINNER JOIN public.roles ON role_bindings.role_id = roles.id\nWHERE role_bindings.org_id = :orgId\nORDER BY role_bindings.granted_at\n",
  params: ["orgId"],
  cardinality: "many",
  text: "SELECT role_bindings.id,\n       role_bindings.principal_type,\n       role_bindings.principal_id,\n       role_bindings.role_id,\n       roles.name AS \"role_name\",\n       roles.description AS \"role_description\",\n       role_bindings.scope_type,\n       role_bindings.org_id,\n       role_bindings.app_id,\n       role_bindings.channel_id,\n       role_bindings.granted_at,\n       role_bindings.granted_by,\n       role_bindings.expires_at,\n       role_bindings.reason,\n       role_bindings.is_direct\nFROM public.role_bindings\nINNER JOIN public.roles ON role_bindings.role_id = roles.id\nWHERE role_bindings.org_id = $1\nORDER BY role_bindings.granted_at",
  order: ["orgId"],
  marks: [[607,609]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["principal_type","text"],["principal_id","text"],["role_id","text"],["role_name","text"],["role_description","text"],["scope_type","text"],["org_id","text"],["app_id","text"],["channel_id","text"],["granted_at","timestamptz"],["granted_by","text"],["expires_at","timestamptz"],["reason","text"],["is_direct","bool"]],
  readers: { bool: reylo.readBool, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "principal_type": v[1], "principal_id": v[2], "role_id": v[3], "role_name": v[4], "role_description": v[5], "scope_type": v[6], "org_id": v[7], "app_id": v[8], "channel_id": v[9], "granted_at": v[10], "granted_by": v[11], "expires_at": v[12], "reason": v[13], "is_direct": v[14] }),
  key: ["id"],
  outer: {"order":true},
  source: "supabase/functions/_backend/private/auth_queries/rbac/list_org_role_bindings.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listOrgRoleBindings.Params, listOrgRoleBindings.Row, "many", "postgres", listOrgRoleBindings.QueryError> & QueryColumns<listOrgRoleBindings.Row> & {
  readonly source: string;
  readonly "~standard": listOrgRoleBindings.StandardQuery;
};
export declare namespace listOrgRoleBindings {
  type Params = { orgId: string };
  type Row = { id: string; principal_type: string; principal_id: string; role_id: string; role_name: string; role_description: string | null; scope_type: string; org_id: string; app_id: string | null; channel_id: string | null; granted_at: string; granted_by: string; expires_at: string | null; reason: string | null; is_direct: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "principal_type"; decode(value: string): string }, { readonly name: "principal_id"; decode(value: string): string }, { readonly name: "role_id"; decode(value: string): string }, { readonly name: "role_name"; decode(value: string): string }, { readonly name: "role_description"; decode(value: string): string }, { readonly name: "scope_type"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "channel_id"; decode(value: string): string }, { readonly name: "granted_at"; decode(value: string): string }, { readonly name: "granted_by"; decode(value: string): string }, { readonly name: "expires_at"; decode(value: string): string }, { readonly name: "reason"; decode(value: string): string }, { readonly name: "is_direct"; decode(value: string): boolean }] } }
}

export const listOrgSsoProviders = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.sso_providers\nWHERE org_id = :orgId\nORDER BY created_at DESC\nLIMIT 1000\n",
  params: ["orgId"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT *\nFROM public.sso_providers\nWHERE org_id = $1\nORDER BY created_at DESC\nLIMIT 1000",
  order: ["orgId"],
  marks: [[50,52]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["org_id","text"],["domain","text"],["provider_id","text"],["status","text"],["enforce_sso","bool"],["dns_verification_token","text"],["dns_verified_at","timestamptz"],["metadata_url","text"],["attribute_mapping","json"],["created_at","timestamptz"],["updated_at","timestamptz"],["metadata_xml","text"],["role_mapping","json"]],
  readers: { bool: reylo.readBool, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "org_id": v[1], "domain": v[2], "provider_id": v[3], "status": v[4], "enforce_sso": v[5], "dns_verification_token": v[6], "dns_verified_at": v[7], "metadata_url": v[8], "attribute_mapping": v[9], "created_at": v[10], "updated_at": v[11], "metadata_xml": v[12], "role_mapping": v[13] }),
  key: ["id"],
  outer: {"order":true,"limit":true},
  source: "supabase/functions/_backend/private/auth_queries/sso/list_org_sso_providers.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listOrgSsoProviders.Params, listOrgSsoProviders.Row, "many", "postgres", listOrgSsoProviders.QueryError> & QueryColumns<listOrgSsoProviders.Row> & {
  readonly source: string;
  readonly "~standard": listOrgSsoProviders.StandardQuery;
};
export declare namespace listOrgSsoProviders {
  type Params = { orgId: string };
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
    created_at: string;
    updated_at: string;
    /** Raw IdP SAML metadata, used instead of metadata_url when the IdP metadata endpoint is not reachable. Sent to Supabase Auth on activation. */
    metadata_xml: string | null;
    /** Optional SAML attribute to org role/group mapping applied on every SSO login. NULL = legacy behavior (org_member for new members). */
    role_mapping: Record<string, Json> | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "domain"; decode(value: string): string }, { readonly name: "provider_id"; decode(value: string): string }, { readonly name: "status"; decode(value: string): "pending_verification" | "verified" | "active" | "disabled" }, { readonly name: "enforce_sso"; decode(value: string): boolean }, { readonly name: "dns_verification_token"; decode(value: string): string }, { readonly name: "dns_verified_at"; decode(value: string): string }, { readonly name: "metadata_url"; decode(value: string): string }, { readonly name: "attribute_mapping"; decode(value: string): Json }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "metadata_xml"; decode(value: string): string }, { readonly name: "role_mapping"; decode(value: string): Record<string, Json> }] } }
}

export const listOrgUsersByAuthProviders = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT DISTINCT ou.user_id, i.provider\nFROM public.org_users ou\nJOIN auth_cf.identities i ON i.user_id = ou.user_id\nWHERE ou.org_id = :orgId\n  AND i.provider = ANY(:providers::text[])\n",
  params: ["orgId","providers"],
  cardinality: "many",
  text: "SELECT DISTINCT ou.user_id, i.provider\nFROM public.org_users ou\nJOIN auth_cf.identities i ON i.user_id = ou.user_id\nWHERE ou.org_id = $1\n  AND i.provider = ANY($2::text[])",
  order: ["orgId","providers"],
  marks: [[134,136],[160,162]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"providers":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["user_id","text"],["provider","text"]],
  row: (v) => ({ "user_id": v[0], "provider": v[1] }),
  key: ["user_id","provider"],
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/sso/list_org_users_by_auth_providers.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listOrgUsersByAuthProviders.Params, listOrgUsersByAuthProviders.Row, "many", "postgres", listOrgUsersByAuthProviders.QueryError> & QueryColumns<listOrgUsersByAuthProviders.Row> & {
  readonly source: string;
  readonly "~standard": listOrgUsersByAuthProviders.StandardQuery;
};
export declare namespace listOrgUsersByAuthProviders {
  type Params = { orgId: string; providers: string[] };
  type Row = { user_id: string; provider: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "user_id"; decode(value: string): string }, { readonly name: "provider"; decode(value: string): string }] } }
}

export const listRolesByNames = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, name, scope_type, description, priority_rank::float8 AS priority_rank, is_assignable, created_at, created_by\nFROM public.roles\nWHERE roles.name = ANY(:roleNames::text[])\n",
  params: ["roleNames"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT id, name, scope_type, description, priority_rank::float8 AS priority_rank, is_assignable, created_at, created_by\nFROM public.roles\nWHERE roles.name = ANY($1::text[])",
  order: ["roleNames"],
  marks: [[161,163]],
  inputs: {"roleNames":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["id","text"],["name","text"],["scope_type","text"],["description","text"],["priority_rank","float"],["is_assignable","bool"],["created_at","timestamptz"],["created_by","text"]],
  readers: { bool: reylo.readBool, float: reylo.readNumber, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "name": v[1], "scope_type": v[2], "description": v[3], "priority_rank": v[4], "is_assignable": v[5], "created_at": v[6], "created_by": v[7] }),
  key: ["id"],
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/rbac/list_roles_by_names.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listRolesByNames.Params, listRolesByNames.Row, "many", "postgres", listRolesByNames.QueryError> & QueryColumns<listRolesByNames.Row> & {
  readonly source: string;
  readonly "~standard": listRolesByNames.StandardQuery;
};
export declare namespace listRolesByNames {
  type Params = { roleNames: string[] };
  type Row = { id: string; name: string; scope_type: string; description: string | null; priority_rank: number; is_assignable: boolean; created_at: string; created_by: string | null };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "scope_type"; decode(value: string): string }, { readonly name: "description"; decode(value: string): string }, { readonly name: "priority_rank"; decode(value: string): number }, { readonly name: "is_assignable"; decode(value: string): boolean }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "created_by"; decode(value: string): string }] } }
}

export const listSharedSsoProviderLinks = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT l.sso_provider_id AS provider_id,\n       l.org_id,\n       o.name AS org_name,\n       l.role_mapping IS NOT NULL AS has_role_mapping,\n       l.created_at\nFROM public.sso_provider_org_links l\nJOIN public.sso_providers p ON p.id = l.sso_provider_id\nJOIN public.orgs o ON o.id = l.org_id\nWHERE p.org_id = :orgId\nORDER BY o.name\n",
  params: ["orgId"],
  cardinality: "many",
  text: "SELECT l.sso_provider_id AS provider_id,\n       l.org_id,\n       o.name AS org_name,\n       l.role_mapping IS NOT NULL AS has_role_mapping,\n       l.created_at\nFROM public.sso_provider_org_links l\nJOIN public.sso_providers p ON p.id = l.sso_provider_id\nJOIN public.orgs o ON o.id = l.org_id\nWHERE p.org_id = $1\nORDER BY o.name",
  order: ["orgId"],
  marks: [[308,310]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["provider_id","text"],["org_id","text"],["org_name","text"],["has_role_mapping","bool"],["created_at","timestamptz"]],
  readers: { bool: reylo.readBool, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "provider_id": v[0], "org_id": v[1], "org_name": v[2], "has_role_mapping": v[3], "created_at": v[4] }),
  key: ["provider_id","org_id"],
  outer: {"order":true},
  source: "supabase/functions/_backend/private/auth_queries/sso/list_shared_sso_provider_links.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listSharedSsoProviderLinks.Params, listSharedSsoProviderLinks.Row, "many", "postgres", listSharedSsoProviderLinks.QueryError> & QueryColumns<listSharedSsoProviderLinks.Row> & {
  readonly source: string;
  readonly "~standard": listSharedSsoProviderLinks.StandardQuery;
};
export declare namespace listSharedSsoProviderLinks {
  type Params = { orgId: string };
  type Row = { provider_id: string; org_id: string; org_name: string; has_role_mapping: boolean; created_at: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "provider_id"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "org_name"; decode(value: string): string }, { readonly name: "has_role_mapping"; decode(value: string): boolean }, { readonly name: "created_at"; decode(value: string): string }] } }
}

export const lockOneRbacOrg = /*#__PURE__*/ reylo.definePostgresQuery({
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
  source: "supabase/functions/_backend/private/auth_queries/rbac/lock_one_rbac_org.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<lockOneRbacOrg.Params, lockOneRbacOrg.Row, "one", "postgres", lockOneRbacOrg.QueryError> & QueryColumns<lockOneRbacOrg.Row> & {
  readonly source: string;
  readonly "~standard": lockOneRbacOrg.StandardQuery;
};
export declare namespace lockOneRbacOrg {
  type Params = { orgId: string };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "lock_rbac_orgs"; decode(value: string): string }] } }
}

export const lockOrgUserMembership = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, is_invite, rbac_role_name\nFROM public.org_users\nWHERE user_id = :userId\n  AND org_id = :orgId\nFOR UPDATE\n",
  params: ["userId","orgId"],
  cardinality: "many",
  text: "SELECT id, is_invite, rbac_role_name\nFROM public.org_users\nWHERE user_id = $1\n  AND org_id = $2\nFOR UPDATE",
  order: ["userId","orgId"],
  marks: [[75,77],[93,95]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","int8"],["is_invite","bool"],["rbac_role_name","text"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "is_invite": v[1], "rbac_role_name": v[2] }),
  key: ["id"],
  outer: {"lock":true},
  source: "supabase/functions/_backend/private/auth_queries/sso/lock_org_user_membership.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<lockOrgUserMembership.Params, lockOrgUserMembership.Row, "many", "postgres", lockOrgUserMembership.QueryError> & QueryColumns<lockOrgUserMembership.Row> & {
  readonly source: string;
  readonly "~standard": lockOrgUserMembership.StandardQuery;
};
export declare namespace lockOrgUserMembership {
  type Params = { userId: string; orgId: string };
  type Row = { id: bigint; is_invite: boolean; rbac_role_name: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "is_invite"; decode(value: string): boolean }, { readonly name: "rbac_role_name"; decode(value: string): string }] } }
}

export const lockSsoProviderCheckUpdatedAt = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT updated_at = :expectedUpdatedAt::timestamptz AS unchanged,\n       updated_at::text AS updated_at\nFROM public.sso_providers\nWHERE id = :id\nFOR UPDATE\n",
  params: ["expectedUpdatedAt","id"],
  cardinality: "maybeOne",
  text: "SELECT updated_at = $1::timestamptz AS unchanged,\n       updated_at::text AS updated_at\nFROM public.sso_providers\nWHERE id = $2\nFOR UPDATE",
  order: ["expectedUpdatedAt","id"],
  marks: [[20,22],[125,127]],
  inputs: {"expectedUpdatedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"id":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["unchanged","bool"],["updated_at","text"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "unchanged": v[0], "updated_at": v[1] }),
  valueChecks: { time: reylo.timeCheck },
  outer: {"lock":true},
  source: "supabase/functions/_backend/private/auth_queries/sso/lock_sso_provider_check_updated_at.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<lockSsoProviderCheckUpdatedAt.Params, lockSsoProviderCheckUpdatedAt.Row, "maybeOne", "postgres", lockSsoProviderCheckUpdatedAt.QueryError> & QueryColumns<lockSsoProviderCheckUpdatedAt.Row> & {
  readonly source: string;
  readonly "~standard": lockSsoProviderCheckUpdatedAt.StandardQuery;
};
export declare namespace lockSsoProviderCheckUpdatedAt {
  type Params = { expectedUpdatedAt: string; id: string };
  type Row = { unchanged: boolean; updated_at: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "unchanged"; decode(value: string): boolean }, { readonly name: "updated_at"; decode(value: string): string }] } }
}

export const lockSsoProviderForLinkUpdate = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT provider_id, attribute_mapping, role_mapping\nFROM public.sso_providers\nWHERE id = :providerId\nFOR UPDATE\n",
  params: ["providerId"],
  cardinality: "maybeOne",
  text: "SELECT provider_id, attribute_mapping, role_mapping\nFROM public.sso_providers\nWHERE id = $1\nFOR UPDATE",
  order: ["providerId"],
  marks: [[89,91]],
  inputs: {"providerId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["provider_id","text"],["attribute_mapping","json"],["role_mapping","json"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "provider_id": v[0], "attribute_mapping": v[1], "role_mapping": v[2] }),
  outer: {"lock":true},
  source: "supabase/functions/_backend/private/auth_queries/sso/lock_sso_provider_for_link_update.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<lockSsoProviderForLinkUpdate.Params, lockSsoProviderForLinkUpdate.Row, "maybeOne", "postgres", lockSsoProviderForLinkUpdate.QueryError> & QueryColumns<lockSsoProviderForLinkUpdate.Row> & {
  readonly source: string;
  readonly "~standard": lockSsoProviderForLinkUpdate.StandardQuery;
};
export declare namespace lockSsoProviderForLinkUpdate {
  type Params = { providerId: string };
  type Row = {
    provider_id: string | null;
    attribute_mapping: Json;
    /** Optional SAML attribute to org role/group mapping applied on every SSO login. NULL = legacy behavior (org_member for new members). */
    role_mapping: Record<string, Json> | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "provider_id"; decode(value: string): string }, { readonly name: "attribute_mapping"; decode(value: string): Json }, { readonly name: "role_mapping"; decode(value: string): Record<string, Json> }] } }
}

export const lockSsoProviderOrgLink = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT role_mapping\nFROM public.sso_provider_org_links\nWHERE sso_provider_id = :providerId\n  AND org_id = :orgId\nFOR UPDATE\n",
  params: ["providerId","orgId"],
  cardinality: "maybeOne",
  text: "SELECT role_mapping\nFROM public.sso_provider_org_links\nWHERE sso_provider_id = $1\n  AND org_id = $2\nFOR UPDATE",
  order: ["providerId","orgId"],
  marks: [[79,81],[97,99]],
  inputs: {"providerId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["role_mapping","json"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "role_mapping": v[0] }),
  outer: {"lock":true},
  source: "supabase/functions/_backend/private/auth_queries/sso/lock_sso_provider_org_link.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<lockSsoProviderOrgLink.Params, lockSsoProviderOrgLink.Row, "maybeOne", "postgres", lockSsoProviderOrgLink.QueryError> & QueryColumns<lockSsoProviderOrgLink.Row> & {
  readonly source: string;
  readonly "~standard": lockSsoProviderOrgLink.StandardQuery;
};
export declare namespace lockSsoProviderOrgLink {
  type Params = { providerId: string; orgId: string };
  type Row = { role_mapping: Record<string, Json> | null };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "role_mapping"; decode(value: string): Record<string, Json> }] } }
}

export const lockSsoProviderUpdatedAt = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT updated_at::text AS updated_at\nFROM public.sso_providers\nWHERE id = :id\nFOR UPDATE\n",
  params: ["id"],
  cardinality: "maybeOne",
  text: "SELECT updated_at::text AS updated_at\nFROM public.sso_providers\nWHERE id = $1\nFOR UPDATE",
  order: ["id"],
  marks: [[75,77]],
  inputs: {"id":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["updated_at","text"]],
  row: (v) => ({ "updated_at": v[0] }),
  outer: {"lock":true},
  source: "supabase/functions/_backend/private/auth_queries/sso/lock_sso_provider_updated_at.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<lockSsoProviderUpdatedAt.Params, lockSsoProviderUpdatedAt.Row, "maybeOne", "postgres", lockSsoProviderUpdatedAt.QueryError> & QueryColumns<lockSsoProviderUpdatedAt.Row> & {
  readonly source: string;
  readonly "~standard": lockSsoProviderUpdatedAt.StandardQuery;
};
export declare namespace lockSsoProviderUpdatedAt {
  type Params = { id: string };
  type Row = { updated_at: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "updated_at"; decode(value: string): string }] } }
}

export const lockTwoRbacOrgs = /*#__PURE__*/ reylo.definePostgresQuery({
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
  source: "supabase/functions/_backend/private/auth_queries/rbac/lock_two_rbac_orgs.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<lockTwoRbacOrgs.Params, lockTwoRbacOrgs.Row, "one", "postgres", lockTwoRbacOrgs.QueryError> & QueryColumns<lockTwoRbacOrgs.Row> & {
  readonly source: string;
  readonly "~standard": lockTwoRbacOrgs.StandardQuery;
};
export declare namespace lockTwoRbacOrgs {
  type Params = { firstOrgId: string; secondOrgId: string };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "lock_rbac_orgs"; decode(value: string): string }] } }
}

export const markAgentIdentityCodeVerified = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.agent_identity_registrations\nSET code_verified_by = :userId\nWHERE id = :registrationId\n",
  params: ["userId","registrationId"],
  cardinality: "none",
  text: "UPDATE public.agent_identity_registrations\nSET code_verified_by = $1\nWHERE id = $2",
  order: ["userId","registrationId"],
  marks: [[66,68],[80,82]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true},"registrationId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/private/auth_queries/auth/mark_agent_identity_code_verified.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<markAgentIdentityCodeVerified.Params, markAgentIdentityCodeVerified.Row, "none", "postgres", markAgentIdentityCodeVerified.QueryError> & QueryColumns<markAgentIdentityCodeVerified.Row> & {
  readonly source: string;
  readonly "~standard": markAgentIdentityCodeVerified.StandardQuery;
};
export declare namespace markAgentIdentityCodeVerified {
  type Params = { userId?: string | null; registrationId: string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "claim_token_hash" | "created_at" | "encrypted_private_key" | "expires_at" | "id" | "login_hint" | "public_key" | "registration_type" | "status" | "user_code_attempts"; table: "agent_identity_registrations" };
    "23503": { constraint: "agent_identity_registrations_apikey_id_fkey" | "agent_identity_registrations_code_verified_by_fkey" | "agent_identity_registrations_user_id_fkey"; table: "agent_identity_registrations" | "apikeys" | "users" };
    "23505": { constraint: "agent_identity_registrations_claim_attempt_token_hash_idx" | "agent_identity_registrations_claim_token_hash_idx" | "agent_identity_registrations_pkey"; table: "agent_identity_registrations" };
    "23514": { constraint: "agent_identity_registrations_status_check" | "agent_identity_registrations_type_check"; table: "agent_identity_registrations" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const markSsoProviderDnsVerified = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.sso_providers\nSET status = 'verified',\n    dns_verified_at = now()\nWHERE id = :providerId\n  AND status = 'pending_verification'\nRETURNING id\n",
  params: ["providerId"],
  cardinality: "maybeOne",
  text: "UPDATE public.sso_providers\nSET status = 'verified',\n    dns_verified_at = now()\nWHERE id = $1\n  AND status = 'pending_verification'\nRETURNING id",
  order: ["providerId"],
  marks: [[92,94]],
  inputs: {"providerId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  source: "supabase/functions/_backend/private/auth_queries/sso/mark_sso_provider_dns_verified.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<markSsoProviderDnsVerified.Params, markSsoProviderDnsVerified.Row, "maybeOne", "postgres", markSsoProviderDnsVerified.QueryError> & QueryColumns<markSsoProviderDnsVerified.Row> & {
  readonly source: string;
  readonly "~standard": markSsoProviderDnsVerified.StandardQuery;
};
export declare namespace markSsoProviderDnsVerified {
  type Params = { providerId: string };
  type Row = { id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

export const promoteOrgUserInvite = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.org_users\nSET is_invite = false,\n    rbac_role_name = coalesce(:roleName::nullable(text), rbac_role_name, :fallbackRole::text)\nWHERE id = :membershipId\n",
  params: ["roleName","fallbackRole","membershipId"],
  cardinality: "none",
  text: "UPDATE public.org_users\nSET is_invite = false,\n    rbac_role_name = coalesce($1::text, rbac_role_name, $2::text)\nWHERE id = $3",
  order: ["roleName","fallbackRole","membershipId"],
  marks: [[77,79],[103,105],[124,126]],
  inputs: {"roleName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"fallbackRole":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"membershipId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/private/auth_queries/sso/promote_org_user_invite.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<promoteOrgUserInvite.Params, promoteOrgUserInvite.Row, "none", "postgres", promoteOrgUserInvite.QueryError> & QueryColumns<promoteOrgUserInvite.Row> & {
  readonly source: string;
  readonly "~standard": promoteOrgUserInvite.StandardQuery;
};
export declare namespace promoteOrgUserInvite {
  type Params = { roleName?: string | null; fallbackRole: string; membershipId: number | bigint | string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const queueOrgInvitationEmail = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.queue_org_invitation_email(:inviteKind, :membershipId::bigint, :inviterId::uuid) AS status\n",
  params: ["inviteKind","membershipId","inviterId"],
  cardinality: "one",
  text: "SELECT public.queue_org_invitation_email($1, $2::bigint, $3::uuid) AS status",
  order: ["inviteKind","membershipId","inviterId"],
  marks: [[41,43],[45,47],[57,59]],
  inputs: {"inviteKind":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"membershipId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"inviterId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["status","text"]],
  row: (v) => ({ "status": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/invitations/queue_org_invitation_email.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<queueOrgInvitationEmail.Params, queueOrgInvitationEmail.Row, "one", "postgres", queueOrgInvitationEmail.QueryError> & QueryColumns<queueOrgInvitationEmail.Row> & {
  readonly source: string;
  readonly "~standard": queueOrgInvitationEmail.StandardQuery;
};
export declare namespace queueOrgInvitationEmail {
  type Params = { inviteKind: string; membershipId: number | bigint | string; inviterId: string };
  type Row = { status: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "status"; decode(value: string): string }] } }
}

export const recordEmailOtpVerified = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.record_email_otp_verified(p_user_id => :userId)\n",
  params: ["userId"],
  cardinality: "one",
  value: true,
  text: "SELECT public.record_email_otp_verified(p_user_id => $1)",
  order: ["userId"],
  marks: [[53,55]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["record_email_otp_verified","timestamptz"]],
  readers: { timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "record_email_otp_verified": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/auth/record_email_otp_verified.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<recordEmailOtpVerified.Params, recordEmailOtpVerified.Row, "one", "postgres", recordEmailOtpVerified.QueryError> & QueryColumns<recordEmailOtpVerified.Row> & {
  readonly source: string;
  readonly "~standard": recordEmailOtpVerified.StandardQuery;
};
export declare namespace recordEmailOtpVerified {
  type Params = { userId: string };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "record_email_otp_verified"; decode(value: string): string }] } }
}

export const revokeUnmappedSsoAppBindings = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "DELETE FROM public.role_bindings rb\nUSING auth_cf.users u\nWHERE u.id = rb.principal_id\n  AND rb.principal_type = public.rbac_principal_user()\n  AND rb.scope_type = public.rbac_scope_app()\n  AND rb.org_id = :orgId\n  AND rb.app_id = ANY(:appIds::uuid[])\n  AND rb.reason = 'SSO role mapping'\n  AND lower(split_part(u.email, '@', 2)) = lower(:domain)\n",
  params: ["orgId","appIds","domain"],
  cardinality: "none",
  text: "DELETE FROM public.role_bindings rb\nUSING auth_cf.users u\nWHERE u.id = rb.principal_id\n  AND rb.principal_type = public.rbac_principal_user()\n  AND rb.scope_type = public.rbac_scope_app()\n  AND rb.org_id = $1\n  AND rb.app_id = ANY($2::uuid[])\n  AND rb.reason = 'SSO role mapping'\n  AND lower(split_part(u.email, '@', 2)) = lower($3)",
  order: ["orgId","appIds","domain"],
  marks: [[206,208],[231,233],[329,331]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"appIds":{"type":{"kind":"array","element":{"type":{"kind":"uuid","label":"uuid"},"nullable":true},"label":"_uuid"},"kind":"text[]","nullable":false},"domain":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/private/auth_queries/sso/revoke_unmapped_sso_app_bindings.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<revokeUnmappedSsoAppBindings.Params, revokeUnmappedSsoAppBindings.Row, "none", "postgres", revokeUnmappedSsoAppBindings.QueryError> & QueryColumns<revokeUnmappedSsoAppBindings.Row> & {
  readonly source: string;
  readonly "~standard": revokeUnmappedSsoAppBindings.StandardQuery;
};
export declare namespace revokeUnmappedSsoAppBindings {
  type Params = { orgId: string; appIds: string[]; domain: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const revokeUnmappedSsoGroupMembers = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "DELETE FROM public.group_members gm\nUSING auth_cf.users u, public.groups g\nWHERE u.id = gm.user_id\n  AND g.id = gm.group_id\n  AND g.org_id = :orgId\n  AND gm.group_id = ANY(:groupIds::uuid[])\n  AND gm.added_by = gm.user_id\n  AND lower(split_part(u.email, '@', 2)) = lower(:domain)\n",
  params: ["orgId","groupIds","domain"],
  cardinality: "none",
  text: "DELETE FROM public.group_members gm\nUSING auth_cf.users u, public.groups g\nWHERE u.id = gm.user_id\n  AND g.id = gm.group_id\n  AND g.org_id = $1\n  AND gm.group_id = ANY($2::uuid[])\n  AND gm.added_by = gm.user_id\n  AND lower(split_part(u.email, '@', 2)) = lower($3)",
  order: ["orgId","groupIds","domain"],
  marks: [[141,143],[168,170],[260,262]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"groupIds":{"type":{"kind":"array","element":{"type":{"kind":"uuid","label":"uuid"},"nullable":true},"label":"_uuid"},"kind":"text[]","nullable":false},"domain":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/private/auth_queries/sso/revoke_unmapped_sso_group_members.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<revokeUnmappedSsoGroupMembers.Params, revokeUnmappedSsoGroupMembers.Row, "none", "postgres", revokeUnmappedSsoGroupMembers.QueryError> & QueryColumns<revokeUnmappedSsoGroupMembers.Row> & {
  readonly source: string;
  readonly "~standard": revokeUnmappedSsoGroupMembers.StandardQuery;
};
export declare namespace revokeUnmappedSsoGroupMembers {
  type Params = { orgId: string; groupIds: string[]; domain: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const setAuthUserSsoOnlyMetadata = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE auth_cf.users\nSET is_sso_user = true,\n    encrypted_password = NULL,\n    raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb)\n      || jsonb_build_object(\n        'provider', :primarySsoProvider::text,\n        'providers', to_jsonb(:authorizedSsoProviders::text[])\n      ),\n    updated_at = now()\nWHERE id = :userId\n",
  params: ["primarySsoProvider","authorizedSsoProviders","userId"],
  cardinality: "none",
  text: "UPDATE auth_cf.users\nSET is_sso_user = true,\n    encrypted_password = NULL,\n    raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb)\n      || jsonb_build_object(\n        'provider', $1::text,\n        'providers', to_jsonb($2::text[])\n      ),\n    updated_at = now()\nWHERE id = $3",
  order: ["primarySsoProvider","authorizedSsoProviders","userId"],
  marks: [[190,192],[230,232],[285,287]],
  inputs: {"primarySsoProvider":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"authorizedSsoProviders":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/private/auth_queries/sso/set_auth_user_sso_only_metadata.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<setAuthUserSsoOnlyMetadata.Params, setAuthUserSsoOnlyMetadata.Row, "none", "postgres", setAuthUserSsoOnlyMetadata.QueryError> & QueryColumns<setAuthUserSsoOnlyMetadata.Row> & {
  readonly source: string;
  readonly "~standard": setAuthUserSsoOnlyMetadata.StandardQuery;
};
export declare namespace setAuthUserSsoOnlyMetadata {
  type Params = { primarySsoProvider: string; authorizedSsoProviders: string[]; userId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const setDomainUsersSsoOnly = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE auth_cf.users\nSET is_sso_user = :isSsoOnly\nWHERE email IS NOT NULL\n  AND lower(split_part(email, '@', 2)) = lower(:domain)\n",
  params: ["isSsoOnly","domain"],
  cardinality: "none",
  text: "UPDATE auth_cf.users\nSET is_sso_user = $1\nWHERE email IS NOT NULL\n  AND lower(split_part(email, '@', 2)) = lower($2)",
  order: ["isSsoOnly","domain"],
  marks: [[39,41],[113,115]],
  inputs: {"isSsoOnly":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"domain":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/private/auth_queries/sso/set_domain_users_sso_only.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<setDomainUsersSsoOnly.Params, setDomainUsersSsoOnly.Row, "none", "postgres", setDomainUsersSsoOnly.QueryError> & QueryColumns<setDomainUsersSsoOnly.Row> & {
  readonly source: string;
  readonly "~standard": setDomainUsersSsoOnly.StandardQuery;
};
export declare namespace setDomainUsersSsoOnly {
  type Params = { isSsoOnly: boolean; domain: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const setSsoProviderExternalId = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.sso_providers\nSET provider_id = :externalProviderId\nWHERE id = :id\n",
  params: ["externalProviderId","id"],
  cardinality: "none",
  text: "UPDATE public.sso_providers\nSET provider_id = $1\nWHERE id = $2",
  order: ["externalProviderId","id"],
  marks: [[46,48],[60,62]],
  inputs: {"externalProviderId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"id":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/private/auth_queries/sso/set_sso_provider_external_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<setSsoProviderExternalId.Params, setSsoProviderExternalId.Row, "none", "postgres", setSsoProviderExternalId.QueryError> & QueryColumns<setSsoProviderExternalId.Row> & {
  readonly source: string;
  readonly "~standard": setSsoProviderExternalId.StandardQuery;
};
export declare namespace setSsoProviderExternalId {
  type Params = { externalProviderId?: string | null; id: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const touchSsoProviderUpdatedAt = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.sso_providers\nSET updated_at = now()\nWHERE id = :providerId\n",
  params: ["providerId"],
  cardinality: "none",
  text: "UPDATE public.sso_providers\nSET updated_at = now()\nWHERE id = $1",
  order: ["providerId"],
  marks: [[62,64]],
  inputs: {"providerId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/private/auth_queries/sso/touch_sso_provider_updated_at.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<touchSsoProviderUpdatedAt.Params, touchSsoProviderUpdatedAt.Row, "none", "postgres", touchSsoProviderUpdatedAt.QueryError> & QueryColumns<touchSsoProviderUpdatedAt.Row> & {
  readonly source: string;
  readonly "~standard": touchSsoProviderUpdatedAt.StandardQuery;
};
export declare namespace touchSsoProviderUpdatedAt {
  type Params = { providerId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const transferSsoIdentities = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE auth_cf.identities\nSET user_id = :originalUserId,\n    updated_at = now()\nWHERE user_id = :duplicateUserId\n  AND provider = ANY(:trustedProviders::text[])\nRETURNING id\n",
  params: ["originalUserId","duplicateUserId","trustedProviders"],
  cardinality: "many",
  text: "UPDATE auth_cf.identities\nSET user_id = $1,\n    updated_at = now()\nWHERE user_id = $2\n  AND provider = ANY($3::text[])\nRETURNING id",
  order: ["originalUserId","duplicateUserId","trustedProviders"],
  marks: [[40,42],[83,85],[107,109]],
  inputs: {"originalUserId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"duplicateUserId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"trustedProviders":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  source: "supabase/functions/_backend/private/auth_queries/sso/transfer_sso_identities.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<transferSsoIdentities.Params, transferSsoIdentities.Row, "many", "postgres", transferSsoIdentities.QueryError> & QueryColumns<transferSsoIdentities.Row> & {
  readonly source: string;
  readonly "~standard": transferSsoIdentities.StandardQuery;
};
export declare namespace transferSsoIdentities {
  type Params = { originalUserId: string; duplicateUserId: string; trustedProviders: string[] };
  type Row = { id: string | null };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { table: "identities" };
    "23514": { table: "identities" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

export const updateGroup = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.groups\nSET name = :name,\n    description = :description::nullable(text)\nWHERE groups.id = :groupId\nRETURNING id, org_id, name, description, is_system, created_by, created_at\n",
  params: ["name","description","groupId"],
  cardinality: "maybeOne",
  text: "UPDATE public.groups\nSET name = $1,\n    description = $2::text\nWHERE groups.id = $3\nRETURNING id, org_id, name, description, is_system, created_by, created_at",
  order: ["name","description","groupId"],
  marks: [[32,34],[54,56],[81,83]],
  inputs: {"name":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"description":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"groupId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["org_id","text"],["name","text"],["description","text"],["is_system","bool"],["created_by","text"],["created_at","timestamptz"]],
  readers: { bool: reylo.readBool, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "org_id": v[1], "name": v[2], "description": v[3], "is_system": v[4], "created_by": v[5], "created_at": v[6] }),
  source: "supabase/functions/_backend/private/auth_queries/rbac/update_group.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<updateGroup.Params, updateGroup.Row, "maybeOne", "postgres", updateGroup.QueryError> & QueryColumns<updateGroup.Row> & {
  readonly source: string;
  readonly "~standard": updateGroup.StandardQuery;
};
export declare namespace updateGroup {
  type Params = { name: string; description?: string | null; groupId: string };
  type Row = { id: string; org_id: string; name: string; description: string | null; is_system: boolean; created_by: string | null; created_at: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "description"; decode(value: string): string }, { readonly name: "is_system"; decode(value: string): boolean }, { readonly name: "created_by"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }] } }
}

export const updateOrgUserRoleById = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.org_users\nSET is_invite = false,\n    rbac_role_name = :rbacRoleName\nWHERE id = :membershipId\n",
  params: ["rbacRoleName","membershipId"],
  cardinality: "none",
  text: "UPDATE public.org_users\nSET is_invite = false,\n    rbac_role_name = $1\nWHERE id = $2",
  order: ["rbacRoleName","membershipId"],
  marks: [[68,70],[82,84]],
  inputs: {"rbacRoleName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"membershipId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/private/auth_queries/sso/update_org_user_role_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<updateOrgUserRoleById.Params, updateOrgUserRoleById.Row, "none", "postgres", updateOrgUserRoleById.QueryError> & QueryColumns<updateOrgUserRoleById.Row> & {
  readonly source: string;
  readonly "~standard": updateOrgUserRoleById.StandardQuery;
};
export declare namespace updateOrgUserRoleById {
  type Params = { rbacRoleName?: string | null; membershipId: number | bigint | string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const updatePublicUserEmail = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.users\nSET email = :email\nWHERE id = :userId\n",
  params: ["email","userId"],
  cardinality: "none",
  text: "UPDATE public.users\nSET email = $1\nWHERE id = $2",
  order: ["email","userId"],
  marks: [[32,34],[46,48]],
  inputs: {"email":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/private/auth_queries/sso/update_public_user_email.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<updatePublicUserEmail.Params, updatePublicUserEmail.Row, "none", "postgres", updatePublicUserEmail.QueryError> & QueryColumns<updatePublicUserEmail.Row> & {
  readonly source: string;
  readonly "~standard": updatePublicUserEmail.StandardQuery;
};
export declare namespace updatePublicUserEmail {
  type Params = { email: string; userId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const updateRoleBindingRole = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.role_bindings AS rb\nSET role_id = :roleId::uuid\nFROM public.roles AS bound_role\nWHERE rb.id = :bindingId::uuid\n  AND rb.org_id IS NOT DISTINCT FROM :orgId::nullable(uuid)\n  AND rb.app_id IS NOT DISTINCT FROM :appId::nullable(uuid)\n  AND rb.bundle_id IS NOT DISTINCT FROM :bundleId::nullable(bigint)\n  AND rb.channel_id IS NOT DISTINCT FROM :channelId::nullable(uuid)\n  AND rb.scope_type = :scopeType::text\n  AND rb.principal_type = :principalType::text\n  AND rb.principal_id = :principalId::uuid\n  AND rb.role_id = bound_role.id\n  AND bound_role.priority_rank <= :callerMaxRank::integer\nRETURNING rb.id, rb.principal_type, rb.principal_id, rb.role_id, rb.scope_type, rb.org_id, rb.app_id, rb.bundle_id::float8 AS bundle_id, rb.channel_id, rb.granted_by, rb.granted_at, rb.expires_at, rb.reason, rb.is_direct, rb.parent_binding_id\n",
  params: ["roleId","bindingId","orgId","appId","bundleId","channelId","scopeType","principalType","principalId","callerMaxRank"],
  cardinality: "maybeOne",
  text: "UPDATE public.role_bindings AS rb\nSET role_id = $1::uuid\nFROM public.roles AS bound_role\nWHERE rb.id = $2::uuid\n  AND rb.org_id IS NOT DISTINCT FROM $3::uuid\n  AND rb.app_id IS NOT DISTINCT FROM $4::uuid\n  AND rb.bundle_id IS NOT DISTINCT FROM $5::bigint\n  AND rb.channel_id IS NOT DISTINCT FROM $6::uuid\n  AND rb.scope_type = $7::text\n  AND rb.principal_type = $8::text\n  AND rb.principal_id = $9::uuid\n  AND rb.role_id = bound_role.id\n  AND bound_role.priority_rank <= $10::integer\nRETURNING rb.id, rb.principal_type, rb.principal_id, rb.role_id, rb.scope_type, rb.org_id, rb.app_id, rb.bundle_id::float8 AS bundle_id, rb.channel_id, rb.granted_by, rb.granted_at, rb.expires_at, rb.reason, rb.is_direct, rb.parent_binding_id",
  order: ["roleId","bindingId","orgId","appId","bundleId","channelId","scopeType","principalType","principalId","callerMaxRank"],
  marks: [[48,50],[103,105],[149,151],[195,197],[244,246],[296,298],[327,329],[362,364],[395,397],[471,474]],
  inputs: {"roleId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"bindingId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true},"appId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true},"bundleId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":true},"channelId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true},"scopeType":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"principalType":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"principalId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"callerMaxRank":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false}},
  columns: [["id","text"],["principal_type","text"],["principal_id","text"],["role_id","text"],["scope_type","text"],["org_id","text"],["app_id","text"],["bundle_id","float"],["channel_id","text"],["granted_by","text"],["granted_at","timestamptz"],["expires_at","timestamptz"],["reason","text"],["is_direct","bool"],["parent_binding_id","text"]],
  readers: { bool: reylo.readBool, float: reylo.readNumber, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "principal_type": v[1], "principal_id": v[2], "role_id": v[3], "scope_type": v[4], "org_id": v[5], "app_id": v[6], "bundle_id": v[7], "channel_id": v[8], "granted_by": v[9], "granted_at": v[10], "expires_at": v[11], "reason": v[12], "is_direct": v[13], "parent_binding_id": v[14] }),
  source: "supabase/functions/_backend/private/auth_queries/rbac/update_role_binding_role.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<updateRoleBindingRole.Params, updateRoleBindingRole.Row, "maybeOne", "postgres", updateRoleBindingRole.QueryError> & QueryColumns<updateRoleBindingRole.Row> & {
  readonly source: string;
  readonly "~standard": updateRoleBindingRole.StandardQuery;
};
export declare namespace updateRoleBindingRole {
  type Params = { roleId: string; bindingId: string; orgId?: string | null; appId?: string | null; bundleId?: number | bigint | string | null; channelId?: string | null; scopeType: string; principalType: string; principalId: string; callerMaxRank: number };
  type Row = { id: string; principal_type: string; principal_id: string; role_id: string; scope_type: string; org_id: string | null; app_id: string | null; bundle_id: number | null; channel_id: string | null; granted_by: string; granted_at: string; expires_at: string | null; reason: string | null; is_direct: boolean; parent_binding_id: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "principal_type"; decode(value: string): string }, { readonly name: "principal_id"; decode(value: string): string }, { readonly name: "role_id"; decode(value: string): string }, { readonly name: "scope_type"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "bundle_id"; decode(value: string): number }, { readonly name: "channel_id"; decode(value: string): string }, { readonly name: "granted_by"; decode(value: string): string }, { readonly name: "granted_at"; decode(value: string): string }, { readonly name: "expires_at"; decode(value: string): string }, { readonly name: "reason"; decode(value: string): string }, { readonly name: "is_direct"; decode(value: string): boolean }, { readonly name: "parent_binding_id"; decode(value: string): string }] } }
}

export const updateSsoProviderOrgLinkRoleMapping = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.sso_provider_org_links\nSET role_mapping = :roleMapping::nullable(jsonb),\n    updated_at = now()\nWHERE sso_provider_id = :providerId\n  AND org_id = :orgId\nRETURNING sso_provider_id AS provider_id, org_id, role_mapping, created_at\n",
  params: ["roleMapping","providerId","orgId"],
  cardinality: "maybeOne",
  text: "UPDATE public.sso_provider_org_links\nSET role_mapping = $1::jsonb,\n    updated_at = now()\nWHERE sso_provider_id = $2\n  AND org_id = $3\nRETURNING sso_provider_id AS provider_id, org_id, role_mapping, created_at",
  order: ["roleMapping","providerId","orgId"],
  marks: [[56,58],[114,116],[132,134]],
  inputs: {"roleMapping":{"type":{"kind":"json","schema":{"type":"object","$schema":"https://json-schema.org/draft/2020-12/schema"},"label":"jsonb"},"kind":"json","nullable":true},"providerId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["provider_id","text"],["org_id","text"],["role_mapping","json"],["created_at","timestamptz"]],
  readers: { json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "provider_id": v[0], "org_id": v[1], "role_mapping": v[2], "created_at": v[3] }),
  jsonWriter: reylo.jsonWriter,
  source: "supabase/functions/_backend/private/auth_queries/sso/update_sso_provider_org_link_role_mapping.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<updateSsoProviderOrgLinkRoleMapping.Params, updateSsoProviderOrgLinkRoleMapping.Row, "maybeOne", "postgres", updateSsoProviderOrgLinkRoleMapping.QueryError> & QueryColumns<updateSsoProviderOrgLinkRoleMapping.Row> & {
  readonly source: string;
  readonly "~standard": updateSsoProviderOrgLinkRoleMapping.StandardQuery;
};
export declare namespace updateSsoProviderOrgLinkRoleMapping {
  type Params = { roleMapping?: Record<string, Json> | null; providerId: string; orgId: string };
  type Row = { provider_id: string; org_id: string; role_mapping: Record<string, Json> | null; created_at: string };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "created_at" | "id" | "org_id" | "sso_provider_id" | "updated_at"; table: "sso_provider_org_links" };
    "23503": { constraint: "sso_provider_org_links_linked_by_fkey" | "sso_provider_org_links_org_id_fkey" | "sso_provider_org_links_sso_provider_id_fkey"; table: "orgs" | "sso_provider_org_links" | "sso_providers" | "users" };
    "23505": { constraint: "sso_provider_org_links_pkey" | "sso_provider_org_links_provider_org_key"; table: "sso_provider_org_links" };
    "23514": { constraint: "sso_provider_org_links_role_mapping_object_check"; table: "sso_provider_org_links" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "provider_id"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "role_mapping"; decode(value: string): Record<string, Json> }, { readonly name: "created_at"; decode(value: string): string }] } }
}

export const updateTmpUserInvitation = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.tmp_users\nSET cancelled_at = NULL,\n    first_name = :firstName,\n    last_name = :lastName,\n    rbac_role_name = :rbacRoleName,\n    invited_by_user_id = :invitedByUserId,\n    invite_magic_string = :inviteMagicString\nWHERE email = :email\n  AND org_id = :orgId\nRETURNING 1 AS ok\n",
  params: ["firstName","lastName","rbacRoleName","invitedByUserId","inviteMagicString","email","orgId"],
  cardinality: "maybeOne",
  text: "UPDATE public.tmp_users\nSET cancelled_at = NULL,\n    first_name = $1,\n    last_name = $2,\n    rbac_role_name = $3,\n    invited_by_user_id = $4,\n    invite_magic_string = $5\nWHERE email = $6\n  AND org_id = $7\nRETURNING 1 AS ok",
  order: ["firstName","lastName","rbacRoleName","invitedByUserId","inviteMagicString","email","orgId"],
  marks: [[66,68],[86,88],[111,113],[140,142],[170,172],[187,189],[205,207]],
  inputs: {"firstName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"lastName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"rbacRoleName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"invitedByUserId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true},"inviteMagicString":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"email":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["ok","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "ok": v[0] }),
  source: "supabase/functions/_backend/private/auth_queries/invitations/update_tmp_user_invitation.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<updateTmpUserInvitation.Params, updateTmpUserInvitation.Row, "maybeOne", "postgres", updateTmpUserInvitation.QueryError> & QueryColumns<updateTmpUserInvitation.Row> & {
  readonly source: string;
  readonly "~standard": updateTmpUserInvitation.StandardQuery;
};
export declare namespace updateTmpUserInvitation {
  type Params = {
    firstName: string;
    lastName: string;
    rbacRoleName: string;
    /** User who created or last legitimately updated the invitation role. Legacy pending rows without durable grantor evidence stay NULL; accept_tmp_user_invitation returns INVITER_NOT_FOUND until the invite is reissued or updated via update_tmp_invite_role_rbac. */
    invitedByUserId?: string | null;
    inviteMagicString: string;
    email: string;
    orgId: string;
  };
  type Row = { ok: 1 };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "ok"; decode(value: string): 1 }] } }
}

export const upsertPlatformImpersonationSession = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.platform_impersonation_sessions\n  (session_id, target_user_id, admin_user_id, expires_at)\nVALUES (:sessionId::uuid, :targetUserId::uuid, :adminUserId::uuid, :expiresAt::timestamptz)\nON CONFLICT (session_id) DO UPDATE SET\n  target_user_id = EXCLUDED.target_user_id,\n  admin_user_id = EXCLUDED.admin_user_id,\n  expires_at = EXCLUDED.expires_at\n",
  params: ["sessionId","targetUserId","adminUserId","expiresAt"],
  cardinality: "none",
  text: "INSERT INTO public.platform_impersonation_sessions\n  (session_id, target_user_id, admin_user_id, expires_at)\nVALUES ($1::uuid, $2::uuid, $3::uuid, $4::timestamptz)\nON CONFLICT (session_id) DO UPDATE SET\n  target_user_id = EXCLUDED.target_user_id,\n  admin_user_id = EXCLUDED.admin_user_id,\n  expires_at = EXCLUDED.expires_at",
  order: ["sessionId","targetUserId","adminUserId","expiresAt"],
  marks: [[117,119],[127,129],[137,139],[147,149]],
  inputs: {"sessionId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"targetUserId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"adminUserId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"expiresAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [],
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/private/auth_queries/auth/upsert_platform_impersonation_session.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<upsertPlatformImpersonationSession.Params, upsertPlatformImpersonationSession.Row, "none", "postgres", upsertPlatformImpersonationSession.QueryError> & QueryColumns<upsertPlatformImpersonationSession.Row> & {
  readonly source: string;
  readonly "~standard": upsertPlatformImpersonationSession.StandardQuery;
};
export declare namespace upsertPlatformImpersonationSession {
  type Params = { sessionId: string; targetUserId: string; adminUserId: string; expiresAt: string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "admin_user_id" | "created_at" | "expires_at" | "session_id" | "target_user_id"; table: "platform_impersonation_sessions" };
    "23505": { constraint: "platform_impersonation_sessions_pkey"; table: "platform_impersonation_sessions" };
    "23514": { table: "platform_impersonation_sessions" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const upsertSsoPublicUser = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.users (id, email, first_name, last_name, enable_notifications, opt_for_newsletters, country)\nVALUES (:id, :email, :firstName::nullable(text), :lastName::nullable(text), true, true, :country::nullable(text))\nON CONFLICT (id) DO UPDATE\nSET email = EXCLUDED.email\nWHERE public.users.email IS DISTINCT FROM EXCLUDED.email\n",
  params: ["id","email","firstName","lastName","country"],
  cardinality: "none",
  text: "INSERT INTO public.users (id, email, first_name, last_name, enable_notifications, opt_for_newsletters, country)\nVALUES ($1, $2, $3::text, $4::text, true, true, $5::text)\nON CONFLICT (id) DO UPDATE\nSET email = EXCLUDED.email\nWHERE public.users.email IS DISTINCT FROM EXCLUDED.email",
  order: ["id","email","firstName","lastName","country"],
  marks: [[120,122],[124,126],[128,130],[138,140],[160,162]],
  inputs: {"id":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"email":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"firstName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"lastName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"country":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true}},
  columns: [],
  source: "supabase/functions/_backend/private/auth_queries/sso/upsert_sso_public_user.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<upsertSsoPublicUser.Params, upsertSsoPublicUser.Row, "none", "postgres", upsertSsoPublicUser.QueryError> & QueryColumns<upsertSsoPublicUser.Row> & {
  readonly source: string;
  readonly "~standard": upsertSsoPublicUser.StandardQuery;
};
export declare namespace upsertSsoPublicUser {
  type Params = { id: string; email: string; firstName?: string | null; lastName?: string | null; country?: string | null };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const upsertUserPasswordCompliance = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.user_password_compliance (user_id, org_id, policy_hash, validated_at, updated_at)\nVALUES (:userId, :orgId, :policyHash, :validatedAt::timestamptz, :updatedAt::timestamptz)\nON CONFLICT (user_id, org_id) DO UPDATE SET\n  policy_hash = EXCLUDED.policy_hash,\n  validated_at = EXCLUDED.validated_at,\n  updated_at = EXCLUDED.updated_at\n",
  params: ["userId","orgId","policyHash","validatedAt","updatedAt"],
  cardinality: "none",
  text: "INSERT INTO public.user_password_compliance (user_id, org_id, policy_hash, validated_at, updated_at)\nVALUES ($1, $2, $3, $4::timestamptz, $5::timestamptz)\nON CONFLICT (user_id, org_id) DO UPDATE SET\n  policy_hash = EXCLUDED.policy_hash,\n  validated_at = EXCLUDED.validated_at,\n  updated_at = EXCLUDED.updated_at",
  order: ["userId","orgId","policyHash","validatedAt","updatedAt"],
  marks: [[109,111],[113,115],[117,119],[121,123],[138,140]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"policyHash":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"validatedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"updatedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [],
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/private/auth_queries/auth/upsert_user_password_compliance.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<upsertUserPasswordCompliance.Params, upsertUserPasswordCompliance.Row, "none", "postgres", upsertUserPasswordCompliance.QueryError> & QueryColumns<upsertUserPasswordCompliance.Row> & {
  readonly source: string;
  readonly "~standard": upsertUserPasswordCompliance.StandardQuery;
};
export declare namespace upsertUserPasswordCompliance {
  type Params = {
    userId: string;
    orgId: string;
    /** MD5 hash of the password_policy_config when the user validated. If policy changes, user must re-validate. */
    policyHash: string;
    validatedAt: string;
    updatedAt: string;
  };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const verifyEmailOtpAuth = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.verify_email_otp_auth() AS verified\n",
  params: [],
  cardinality: "one",
  readOnly: true,
  text: "SELECT public.verify_email_otp_auth() AS verified",
  order: [],
  marks: [],
  inputs: {},
  columns: [["verified","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "verified": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/private/auth_queries/auth/verify_email_otp_auth.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<verifyEmailOtpAuth.Params, verifyEmailOtpAuth.Row, "one", "postgres", verifyEmailOtpAuth.QueryError> & QueryColumns<verifyEmailOtpAuth.Row> & {
  readonly source: string;
  readonly "~standard": verifyEmailOtpAuth.StandardQuery;
};
export declare namespace verifyEmailOtpAuth {
  type Params = Record<string, never>;
  type Row = { verified: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "verified"; decode(value: string): boolean }] } }
}
