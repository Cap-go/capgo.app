// Written by `reylo generate typescript` from supabase/functions/_backend/utils/queries: edit the queries and run it again, never this file.
import * as reylo from "reylo/module";
import type { Json, JsonInput, Query, QueryColumns } from "reylo";

export const applyRlsContextWithRole = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT\n  pg_catalog.set_config('request.jwt.claims', :claims, true) AS claims,\n  pg_catalog.set_config('request.jwt.claim.sub', :sub, true) AS sub,\n  pg_catalog.set_config('request.jwt.claim.role', :claimRole, true) AS claim_role,\n  pg_catalog.set_config('request.headers', :headers, true) AS headers,\n  pg_catalog.set_config('role', :role, true) AS role\n",
  params: ["claims","sub","claimRole","headers","role"],
  cardinality: "one",
  text: "SELECT\n  pg_catalog.set_config('request.jwt.claims', $1, true) AS claims,\n  pg_catalog.set_config('request.jwt.claim.sub', $2, true) AS sub,\n  pg_catalog.set_config('request.jwt.claim.role', $3, true) AS claim_role,\n  pg_catalog.set_config('request.headers', $4, true) AS headers,\n  pg_catalog.set_config('role', $5, true) AS role",
  order: ["claims","sub","claimRole","headers","role"],
  marks: [[53,55],[123,125],[191,193],[259,261],[313,315]],
  inputs: {"claims":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"sub":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"claimRole":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"headers":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"role":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["claims","text"],["sub","text"],["claim_role","text"],["headers","text"],["role","text"]],
  row: (v) => ({ "claims": v[0], "sub": v[1], "claim_role": v[2], "headers": v[3], "role": v[4] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/pg_rls/apply_rls_context_with_role.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<applyRlsContextWithRole.Params, applyRlsContextWithRole.Row, "one", "postgres", applyRlsContextWithRole.QueryError> & QueryColumns<applyRlsContextWithRole.Row> & {
  readonly source: string;
  readonly "~standard": applyRlsContextWithRole.StandardQuery;
};
export declare namespace applyRlsContextWithRole {
  type Params = { claims: string; sub: string; claimRole: string; headers: string; role: string };
  type Row = { claims: string | null; sub: string | null; claim_role: string | null; headers: string | null; role: string | null };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "claims"; decode(value: string): string }, { readonly name: "sub"; decode(value: string): string }, { readonly name: "claim_role"; decode(value: string): string }, { readonly name: "headers"; decode(value: string): string }, { readonly name: "role"; decode(value: string): string }] } }
}

export const applyRlsContextWithoutRole = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT\n  pg_catalog.set_config('request.jwt.claims', :claims, true) AS claims,\n  pg_catalog.set_config('request.jwt.claim.sub', :sub, true) AS sub,\n  pg_catalog.set_config('request.jwt.claim.role', :claimRole, true) AS claim_role,\n  pg_catalog.set_config('request.headers', :headers, true) AS headers\n",
  params: ["claims","sub","claimRole","headers"],
  cardinality: "one",
  text: "SELECT\n  pg_catalog.set_config('request.jwt.claims', $1, true) AS claims,\n  pg_catalog.set_config('request.jwt.claim.sub', $2, true) AS sub,\n  pg_catalog.set_config('request.jwt.claim.role', $3, true) AS claim_role,\n  pg_catalog.set_config('request.headers', $4, true) AS headers",
  order: ["claims","sub","claimRole","headers"],
  marks: [[53,55],[123,125],[191,193],[259,261]],
  inputs: {"claims":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"sub":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"claimRole":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"headers":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["claims","text"],["sub","text"],["claim_role","text"],["headers","text"]],
  row: (v) => ({ "claims": v[0], "sub": v[1], "claim_role": v[2], "headers": v[3] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/pg_rls/apply_rls_context_without_role.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<applyRlsContextWithoutRole.Params, applyRlsContextWithoutRole.Row, "one", "postgres", applyRlsContextWithoutRole.QueryError> & QueryColumns<applyRlsContextWithoutRole.Row> & {
  readonly source: string;
  readonly "~standard": applyRlsContextWithoutRole.StandardQuery;
};
export declare namespace applyRlsContextWithoutRole {
  type Params = { claims: string; sub: string; claimRole: string; headers: string };
  type Row = { claims: string | null; sub: string | null; claim_role: string | null; headers: string | null };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "claims"; decode(value: string): string }, { readonly name: "sub"; decode(value: string): string }, { readonly name: "claim_role"; decode(value: string): string }, { readonly name: "headers"; decode(value: string): string }] } }
}

export const checkActivePlatformImpersonation = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT EXISTS (\n  SELECT 1\n  FROM public.platform_impersonation_sessions AS s\n  WHERE s.target_user_id = :userId::uuid\n    AND s.expires_at > now()\n    AND s.session_id = :sessionId::uuid\n) AS is_active\n",
  params: ["userId","sessionId"],
  cardinality: "one",
  readOnly: true,
  text: "SELECT EXISTS (\n  SELECT 1\n  FROM public.platform_impersonation_sessions AS s\n  WHERE s.target_user_id = $1::uuid\n    AND s.expires_at > now()\n    AND s.session_id = $2::uuid\n) AS is_active",
  order: ["userId","sessionId"],
  marks: [[105,107],[166,168]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"sessionId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["is_active","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "is_active": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/jwt_mfa_assurance/check_active_platform_impersonation.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<checkActivePlatformImpersonation.Params, checkActivePlatformImpersonation.Row, "one", "postgres", checkActivePlatformImpersonation.QueryError> & QueryColumns<checkActivePlatformImpersonation.Row> & {
  readonly source: string;
  readonly "~standard": checkActivePlatformImpersonation.StandardQuery;
};
export declare namespace checkActivePlatformImpersonation {
  type Params = { userId: string; sessionId: string };
  type Row = { is_active: boolean };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "is_active"; decode(value: string): boolean }] } }
}

export const checkApikeyHasAppScopedBinding = /*#__PURE__*/ reylo.definePostgresQuery({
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
  outer: {},
  source: "supabase/functions/_backend/utils/queries/mcp_events/check_apikey_has_app_scoped_binding.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<checkApikeyHasAppScopedBinding.Params, checkApikeyHasAppScopedBinding.Row, "one", "postgres", checkApikeyHasAppScopedBinding.QueryError> & QueryColumns<checkApikeyHasAppScopedBinding.Row> & {
  readonly source: string;
  readonly "~standard": checkApikeyHasAppScopedBinding.StandardQuery;
};
export declare namespace checkApikeyHasAppScopedBinding {
  type Params = { rbacId: string };
  type Row = { has_app_scope: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "has_app_scope"; decode(value: string): boolean }] } }
}

export const checkApikeyHasOrgRead = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.rbac_has_permission(\n  public.rbac_principal_apikey(),\n  :apikeyRbacId::uuid,\n  public.rbac_perm_org_read(),\n  :orgId::uuid,\n  NULL::varchar,\n  NULL::bigint\n) AS allowed\n",
  params: ["apikeyRbacId","orgId"],
  cardinality: "one",
  text: "SELECT public.rbac_has_permission(\n  public.rbac_principal_apikey(),\n  $1::uuid,\n  public.rbac_perm_org_read(),\n  $2::uuid,\n  NULL::varchar,\n  NULL::bigint\n) AS allowed",
  order: ["apikeyRbacId","orgId"],
  marks: [[71,73],[114,116]],
  inputs: {"apikeyRbacId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["allowed","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "allowed": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/check_apikey_has_org_read.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<checkApikeyHasOrgRead.Params, checkApikeyHasOrgRead.Row, "one", "postgres", checkApikeyHasOrgRead.QueryError> & QueryColumns<checkApikeyHasOrgRead.Row> & {
  readonly source: string;
  readonly "~standard": checkApikeyHasOrgRead.StandardQuery;
};
export declare namespace checkApikeyHasOrgRead {
  type Params = { apikeyRbacId: string; orgId: string };
  type Row = { allowed: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "allowed"; decode(value: string): boolean }] } }
}

export const checkAppOwner = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT EXISTS (\n  SELECT 1 FROM public.apps WHERE user_id = :userId AND app_id = :appId\n) AS owned\n",
  params: ["userId","appId"],
  cardinality: "one",
  text: "SELECT EXISTS (\n  SELECT 1 FROM public.apps WHERE user_id = $1 AND app_id = $2\n) AS owned",
  order: ["userId","appId"],
  marks: [[60,62],[76,78]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["owned","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "owned": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/check_app_owner.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<checkAppOwner.Params, checkAppOwner.Row, "one", "postgres", checkAppOwner.QueryError> & QueryColumns<checkAppOwner.Row> & {
  readonly source: string;
  readonly "~standard": checkAppOwner.StandardQuery;
};
export declare namespace checkAppOwner {
  type Params = { userId: string; appId: string };
  type Row = { owned: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "owned"; decode(value: string): boolean }] } }
}

export const checkCallerMissingRolePermission = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT EXISTS (\n  SELECT 1\n  FROM public.role_permissions AS role_permission\n  INNER JOIN public.permissions AS permission\n    ON permission.id = role_permission.permission_id\n  WHERE role_permission.role_id = :roleId::uuid\n    AND (\n      permission.key LIKE 'app.%'\n      OR permission.key LIKE 'channel.%'\n      OR permission.key LIKE 'bundle.%'\n    )\n    AND NOT public.rbac_check_permission_direct(\n      permission.key,\n      :callerUserId::uuid,\n      :orgId::uuid,\n      :publicAppId::nullable(text),\n      :channelId::nullable(int8),\n      NULL\n    )\n) AS missing_permission\n",
  params: ["roleId","callerUserId","orgId","publicAppId","channelId"],
  cardinality: "one",
  text: "SELECT EXISTS (\n  SELECT 1\n  FROM public.role_permissions AS role_permission\n  INNER JOIN public.permissions AS permission\n    ON permission.id = role_permission.permission_id\n  WHERE role_permission.role_id = $1::uuid\n    AND (\n      permission.key LIKE 'app.%'\n      OR permission.key LIKE 'channel.%'\n      OR permission.key LIKE 'bundle.%'\n    )\n    AND NOT public.rbac_check_permission_direct(\n      permission.key,\n      $2::uuid,\n      $3::uuid,\n      $4::text,\n      $5::int8,\n      NULL\n    )\n) AS missing_permission",
  order: ["roleId","callerUserId","orgId","publicAppId","channelId"],
  marks: [[210,212],[427,429],[443,445],[459,461],[475,477]],
  inputs: {"roleId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"callerUserId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"publicAppId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"channelId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":true}},
  columns: [["missing_permission","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "missing_permission": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/rbac/check_caller_missing_role_permission.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<checkCallerMissingRolePermission.Params, checkCallerMissingRolePermission.Row, "one", "postgres", checkCallerMissingRolePermission.QueryError> & QueryColumns<checkCallerMissingRolePermission.Row> & {
  readonly source: string;
  readonly "~standard": checkCallerMissingRolePermission.StandardQuery;
};
export declare namespace checkCallerMissingRolePermission {
  type Params = { roleId: string; callerUserId: string; orgId: string; publicAppId?: string | null; channelId?: number | bigint | string | null };
  type Row = { missing_permission: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "missing_permission"; decode(value: string): boolean }] } }
}

export const checkCanCallerAssignOrgRole = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT\n    :principalType::text AS principal_type,\n    :principalId::uuid AS principal_id,\n    :orgId::uuid AS org_id,\n    :targetRoleName::text AS target_role_name\n),\ntarget_role AS (\n  SELECT r.priority_rank\n  FROM public.roles r\n  CROSS JOIN input\n  WHERE r.name = input.target_role_name\n    AND r.scope_type = public.rbac_scope_org()\n    AND r.is_assignable = true\n  LIMIT 1\n),\nactive_caller_bindings AS (\n  SELECT rb.role_id\n  FROM public.role_bindings rb\n  CROSS JOIN input\n  WHERE rb.principal_type = input.principal_type\n    AND rb.principal_id = input.principal_id\n    AND rb.org_id = input.org_id\n    AND rb.scope_type = public.rbac_scope_org()\n    AND (rb.expires_at IS NULL OR rb.expires_at > now())\n\n  UNION ALL\n\n  SELECT rb.role_id\n  FROM public.group_members gm\n  CROSS JOIN input\n  INNER JOIN public.groups g\n    ON g.id = gm.group_id\n    AND g.org_id = input.org_id\n  INNER JOIN public.role_bindings rb\n    ON rb.principal_type = public.rbac_principal_group()\n    AND rb.principal_id = gm.group_id\n    AND rb.org_id = g.org_id\n    AND rb.scope_type = public.rbac_scope_org()\n  WHERE input.principal_type = public.rbac_principal_user()\n    AND gm.user_id = input.principal_id\n    AND (rb.expires_at IS NULL OR rb.expires_at > now())\n),\ncaller_priority AS (\n  SELECT COALESCE(MAX(r.priority_rank), 0) AS max_priority\n  FROM active_caller_bindings acb\n  INNER JOIN public.roles r\n    ON r.id = acb.role_id\n    AND r.scope_type = public.rbac_scope_org()\n)\nSELECT\n  (SELECT max_priority FROM caller_priority) >= COALESCE(\n    (SELECT priority_rank FROM target_role),\n    2147483647\n  ) AS allowed\n",
  params: ["principalType","principalId","orgId","targetRoleName"],
  cardinality: "one",
  text: "WITH input AS (\n  SELECT\n    $1::text AS principal_type,\n    $2::uuid AS principal_id,\n    $3::uuid AS org_id,\n    $4::text AS target_role_name\n),\ntarget_role AS (\n  SELECT r.priority_rank\n  FROM public.roles r\n  CROSS JOIN input\n  WHERE r.name = input.target_role_name\n    AND r.scope_type = public.rbac_scope_org()\n    AND r.is_assignable = true\n  LIMIT 1\n),\nactive_caller_bindings AS (\n  SELECT rb.role_id\n  FROM public.role_bindings rb\n  CROSS JOIN input\n  WHERE rb.principal_type = input.principal_type\n    AND rb.principal_id = input.principal_id\n    AND rb.org_id = input.org_id\n    AND rb.scope_type = public.rbac_scope_org()\n    AND (rb.expires_at IS NULL OR rb.expires_at > now())\n\n  UNION ALL\n\n  SELECT rb.role_id\n  FROM public.group_members gm\n  CROSS JOIN input\n  INNER JOIN public.groups g\n    ON g.id = gm.group_id\n    AND g.org_id = input.org_id\n  INNER JOIN public.role_bindings rb\n    ON rb.principal_type = public.rbac_principal_group()\n    AND rb.principal_id = gm.group_id\n    AND rb.org_id = g.org_id\n    AND rb.scope_type = public.rbac_scope_org()\n  WHERE input.principal_type = public.rbac_principal_user()\n    AND gm.user_id = input.principal_id\n    AND (rb.expires_at IS NULL OR rb.expires_at > now())\n),\ncaller_priority AS (\n  SELECT COALESCE(MAX(r.priority_rank), 0) AS max_priority\n  FROM active_caller_bindings acb\n  INNER JOIN public.roles r\n    ON r.id = acb.role_id\n    AND r.scope_type = public.rbac_scope_org()\n)\nSELECT\n  (SELECT max_priority FROM caller_priority) >= COALESCE(\n    (SELECT priority_rank FROM target_role),\n    2147483647\n  ) AS allowed",
  order: ["principalType","principalId","orgId","targetRoleName"],
  marks: [[29,31],[61,63],[91,93],[115,117]],
  inputs: {"principalType":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"principalId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"targetRoleName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["allowed","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "allowed": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/rbac/check_can_caller_assign_org_role.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<checkCanCallerAssignOrgRole.Params, checkCanCallerAssignOrgRole.Row, "one", "postgres", checkCanCallerAssignOrgRole.QueryError> & QueryColumns<checkCanCallerAssignOrgRole.Row> & {
  readonly source: string;
  readonly "~standard": checkCanCallerAssignOrgRole.StandardQuery;
};
export declare namespace checkCanCallerAssignOrgRole {
  type Params = { principalType: string; principalId: string; orgId: string; targetRoleName: string };
  type Row = { allowed: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "allowed"; decode(value: string): boolean }] } }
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
  source: "supabase/functions/_backend/utils/queries/platform_admin_access/check_is_platform_admin.sql",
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

export const checkLimitedRbacSubkeyScope = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :userId::uuid AS user_id, :apikeyRbacId::uuid AS apikey_rbac_id\n),\nuser_orgs AS (\n  SELECT rb.org_id\n  FROM public.role_bindings rb\n  CROSS JOIN input\n  WHERE rb.principal_type = public.rbac_principal_user()\n    AND rb.principal_id = input.user_id\n    AND rb.org_id IS NOT NULL\n    AND (rb.expires_at IS NULL OR rb.expires_at > now())\n\n  UNION\n\n  SELECT g.org_id\n  FROM public.group_members gm\n  CROSS JOIN input\n  INNER JOIN public.groups g ON g.id = gm.group_id\n  INNER JOIN public.role_bindings rb\n    ON rb.principal_type = public.rbac_principal_group()\n    AND rb.principal_id = gm.group_id\n    AND rb.org_id = g.org_id\n  WHERE gm.user_id = input.user_id\n    AND rb.org_id IS NOT NULL\n    AND (rb.expires_at IS NULL OR rb.expires_at > now())\n),\nactive_bindings AS (\n  SELECT rb.scope_type, rb.org_id, r.name AS role_name\n  FROM public.role_bindings rb\n  CROSS JOIN input\n  INNER JOIN public.roles r ON r.id = rb.role_id\n  WHERE rb.principal_type = public.rbac_principal_apikey()\n    AND rb.principal_id = input.apikey_rbac_id\n    AND (rb.expires_at IS NULL OR rb.expires_at > now())\n)\nSELECT (\n  EXISTS (SELECT 1 FROM active_bindings)\n  AND (\n    EXISTS (\n      SELECT 1\n      FROM active_bindings\n      WHERE scope_type <> public.rbac_scope_org()\n    )\n    OR EXISTS (\n      SELECT 1\n      FROM user_orgs u\n      WHERE NOT EXISTS (\n        SELECT 1\n        FROM active_bindings b\n        WHERE b.scope_type = public.rbac_scope_org()\n          AND b.org_id = u.org_id\n          AND b.role_name IN (public.rbac_role_org_super_admin(), public.rbac_role_org_admin())\n      )\n    )\n    OR NOT EXISTS (\n      SELECT 1\n      FROM active_bindings b\n      WHERE b.scope_type = public.rbac_scope_org()\n        AND b.role_name IN (public.rbac_role_org_super_admin(), public.rbac_role_org_admin())\n    )\n  )\n) AS is_limited\n",
  params: ["userId","apikeyRbacId"],
  cardinality: "one",
  text: "WITH input AS (\n  SELECT $1::uuid AS user_id, $2::uuid AS apikey_rbac_id\n),\nuser_orgs AS (\n  SELECT rb.org_id\n  FROM public.role_bindings rb\n  CROSS JOIN input\n  WHERE rb.principal_type = public.rbac_principal_user()\n    AND rb.principal_id = input.user_id\n    AND rb.org_id IS NOT NULL\n    AND (rb.expires_at IS NULL OR rb.expires_at > now())\n\n  UNION\n\n  SELECT g.org_id\n  FROM public.group_members gm\n  CROSS JOIN input\n  INNER JOIN public.groups g ON g.id = gm.group_id\n  INNER JOIN public.role_bindings rb\n    ON rb.principal_type = public.rbac_principal_group()\n    AND rb.principal_id = gm.group_id\n    AND rb.org_id = g.org_id\n  WHERE gm.user_id = input.user_id\n    AND rb.org_id IS NOT NULL\n    AND (rb.expires_at IS NULL OR rb.expires_at > now())\n),\nactive_bindings AS (\n  SELECT rb.scope_type, rb.org_id, r.name AS role_name\n  FROM public.role_bindings rb\n  CROSS JOIN input\n  INNER JOIN public.roles r ON r.id = rb.role_id\n  WHERE rb.principal_type = public.rbac_principal_apikey()\n    AND rb.principal_id = input.apikey_rbac_id\n    AND (rb.expires_at IS NULL OR rb.expires_at > now())\n)\nSELECT (\n  EXISTS (SELECT 1 FROM active_bindings)\n  AND (\n    EXISTS (\n      SELECT 1\n      FROM active_bindings\n      WHERE scope_type <> public.rbac_scope_org()\n    )\n    OR EXISTS (\n      SELECT 1\n      FROM user_orgs u\n      WHERE NOT EXISTS (\n        SELECT 1\n        FROM active_bindings b\n        WHERE b.scope_type = public.rbac_scope_org()\n          AND b.org_id = u.org_id\n          AND b.role_name IN (public.rbac_role_org_super_admin(), public.rbac_role_org_admin())\n      )\n    )\n    OR NOT EXISTS (\n      SELECT 1\n      FROM active_bindings b\n      WHERE b.scope_type = public.rbac_scope_org()\n        AND b.role_name IN (public.rbac_role_org_super_admin(), public.rbac_role_org_admin())\n    )\n  )\n) AS is_limited",
  order: ["userId","apikeyRbacId"],
  marks: [[25,27],[46,48]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"apikeyRbacId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["is_limited","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "is_limited": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/hono_middleware/check_limited_rbac_subkey_scope.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<checkLimitedRbacSubkeyScope.Params, checkLimitedRbacSubkeyScope.Row, "one", "postgres", checkLimitedRbacSubkeyScope.QueryError> & QueryColumns<checkLimitedRbacSubkeyScope.Row> & {
  readonly source: string;
  readonly "~standard": checkLimitedRbacSubkeyScope.StandardQuery;
};
export declare namespace checkLimitedRbacSubkeyScope {
  type Params = { userId: string; apikeyRbacId: string };
  type Row = { is_limited: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "is_limited"; decode(value: string): boolean }] } }
}

export const checkParentCanDelegateToSubkey = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH RECURSIVE input AS (\n  SELECT :parentRbacId::uuid AS parent_rbac_id, :subkeyRbacId::uuid AS subkey_rbac_id\n),\nchild_direct_bindings AS (\n  SELECT\n    rb.role_id,\n    rb.scope_type,\n    rb.org_id,\n    rb.app_id,\n    rb.bundle_id,\n    rb.channel_id\n  FROM public.role_bindings AS rb\n  CROSS JOIN input\n  INNER JOIN public.roles AS child_role\n    ON child_role.id = rb.role_id\n    AND child_role.scope_type = rb.scope_type\n  WHERE rb.principal_type = public.rbac_principal_apikey()\n    AND rb.principal_id = input.subkey_rbac_id\n    AND (rb.expires_at IS NULL OR rb.expires_at > now())\n    AND (\n      child_role.name <> 'channel_preview'\n      OR (\n        rb.is_direct IS FALSE\n        AND rb.parent_binding_id IS NOT NULL\n        AND EXISTS (\n          SELECT 1\n          FROM public.role_bindings AS parent_binding\n          INNER JOIN public.roles AS parent_role\n            ON parent_role.id = parent_binding.role_id\n            AND parent_role.scope_type = parent_binding.scope_type\n          WHERE parent_binding.id = rb.parent_binding_id\n            AND parent_binding.principal_type = rb.principal_type\n            AND parent_binding.principal_id = rb.principal_id\n            AND parent_binding.scope_type = public.rbac_scope_app()\n            AND parent_binding.org_id = rb.org_id\n            AND parent_binding.app_id = rb.app_id\n            AND parent_role.name = 'app_preview'\n            AND (parent_binding.expires_at IS NULL OR parent_binding.expires_at > now())\n        )\n      )\n    )\n),\nchild_role_closure AS (\n  SELECT\n    child_direct_bindings.role_id,\n    child_direct_bindings.role_id AS effective_role_id,\n    child_direct_bindings.scope_type,\n    child_direct_bindings.org_id,\n    child_direct_bindings.app_id,\n    child_direct_bindings.bundle_id,\n    child_direct_bindings.channel_id\n  FROM child_direct_bindings\n\n  UNION\n\n  SELECT\n    child_role_closure.role_id,\n    role_hierarchy.child_role_id,\n    child_role_closure.scope_type,\n    child_role_closure.org_id,\n    child_role_closure.app_id,\n    child_role_closure.bundle_id,\n    child_role_closure.channel_id\n  FROM child_role_closure\n  INNER JOIN public.role_hierarchy\n    ON role_hierarchy.parent_role_id = child_role_closure.effective_role_id\n  INNER JOIN public.roles AS child_role\n    ON child_role.id = role_hierarchy.child_role_id\n    AND child_role.scope_type = child_role_closure.scope_type\n),\nchild_permissions AS (\n  SELECT DISTINCT\n    permissions.key AS permission_key,\n    child_role_closure.scope_type,\n    child_role_closure.org_id,\n    child_role_closure.app_id,\n    child_role_closure.bundle_id,\n    child_role_closure.channel_id\n  FROM child_role_closure\n  INNER JOIN public.role_permissions\n    ON role_permissions.role_id = child_role_closure.effective_role_id\n  INNER JOIN public.permissions\n    ON permissions.id = role_permissions.permission_id\n),\nuncovered_permission AS (\n  SELECT child_permissions.permission_key\n  FROM child_permissions\n  CROSS JOIN input\n  WHERE NOT EXISTS (\n    SELECT 1\n    FROM public.role_bindings AS parent_binding\n    WHERE parent_binding.principal_type = public.rbac_principal_apikey()\n      AND parent_binding.principal_id = input.parent_rbac_id\n      AND (parent_binding.expires_at IS NULL OR parent_binding.expires_at > now())\n      AND (\n        (\n          parent_binding.scope_type = public.rbac_scope_org()\n          AND parent_binding.org_id = child_permissions.org_id\n        )\n        OR (\n          child_permissions.scope_type IN (\n            public.rbac_scope_app(),\n            public.rbac_scope_bundle(),\n            public.rbac_scope_channel()\n          )\n          AND parent_binding.scope_type = public.rbac_scope_app()\n          AND parent_binding.org_id = child_permissions.org_id\n          AND parent_binding.app_id = child_permissions.app_id\n        )\n        OR (\n          child_permissions.scope_type IN (\n            public.rbac_scope_bundle(),\n            public.rbac_scope_channel()\n          )\n          AND parent_binding.scope_type = public.rbac_scope_bundle()\n          AND parent_binding.org_id = child_permissions.org_id\n          AND parent_binding.app_id = child_permissions.app_id\n          AND parent_binding.bundle_id = child_permissions.bundle_id\n        )\n        OR (\n          child_permissions.scope_type = public.rbac_scope_channel()\n          AND parent_binding.scope_type = public.rbac_scope_channel()\n          AND parent_binding.org_id = child_permissions.org_id\n          AND parent_binding.app_id = child_permissions.app_id\n          AND parent_binding.channel_id = child_permissions.channel_id\n        )\n      )\n      AND EXISTS (\n        WITH RECURSIVE parent_role_closure AS (\n          SELECT parent_binding.role_id AS effective_role_id\n\n          UNION\n\n          SELECT role_hierarchy.child_role_id\n          FROM parent_role_closure\n          INNER JOIN public.role_hierarchy\n            ON role_hierarchy.parent_role_id = parent_role_closure.effective_role_id\n          INNER JOIN public.roles AS inherited_role\n            ON inherited_role.id = role_hierarchy.child_role_id\n            AND inherited_role.scope_type = parent_binding.scope_type\n        )\n        SELECT 1\n        FROM parent_role_closure\n        INNER JOIN public.role_permissions\n          ON role_permissions.role_id = parent_role_closure.effective_role_id\n        INNER JOIN public.permissions\n          ON permissions.id = role_permissions.permission_id\n        WHERE permissions.key = child_permissions.permission_key\n      )\n  )\n  LIMIT 1\n),\nuncovered_global AS (\n  SELECT child_global.permission_key\n  FROM public.apikey_global_permissions AS child_global\n  CROSS JOIN input\n  WHERE child_global.apikey_rbac_id = input.subkey_rbac_id\n    AND NOT EXISTS (\n      SELECT 1\n      FROM public.apikey_global_permissions AS parent_global\n      WHERE parent_global.apikey_rbac_id = input.parent_rbac_id\n        AND parent_global.permission_key = child_global.permission_key\n    )\n  LIMIT 1\n)\nSELECT (\n  NOT EXISTS (SELECT 1 FROM uncovered_permission)\n  AND NOT EXISTS (SELECT 1 FROM uncovered_global)\n) AS can_delegate\n",
  params: ["parentRbacId","subkeyRbacId"],
  cardinality: "one",
  text: "WITH RECURSIVE input AS (\n  SELECT $1::uuid AS parent_rbac_id, $2::uuid AS subkey_rbac_id\n),\nchild_direct_bindings AS (\n  SELECT\n    rb.role_id,\n    rb.scope_type,\n    rb.org_id,\n    rb.app_id,\n    rb.bundle_id,\n    rb.channel_id\n  FROM public.role_bindings AS rb\n  CROSS JOIN input\n  INNER JOIN public.roles AS child_role\n    ON child_role.id = rb.role_id\n    AND child_role.scope_type = rb.scope_type\n  WHERE rb.principal_type = public.rbac_principal_apikey()\n    AND rb.principal_id = input.subkey_rbac_id\n    AND (rb.expires_at IS NULL OR rb.expires_at > now())\n    AND (\n      child_role.name <> 'channel_preview'\n      OR (\n        rb.is_direct IS FALSE\n        AND rb.parent_binding_id IS NOT NULL\n        AND EXISTS (\n          SELECT 1\n          FROM public.role_bindings AS parent_binding\n          INNER JOIN public.roles AS parent_role\n            ON parent_role.id = parent_binding.role_id\n            AND parent_role.scope_type = parent_binding.scope_type\n          WHERE parent_binding.id = rb.parent_binding_id\n            AND parent_binding.principal_type = rb.principal_type\n            AND parent_binding.principal_id = rb.principal_id\n            AND parent_binding.scope_type = public.rbac_scope_app()\n            AND parent_binding.org_id = rb.org_id\n            AND parent_binding.app_id = rb.app_id\n            AND parent_role.name = 'app_preview'\n            AND (parent_binding.expires_at IS NULL OR parent_binding.expires_at > now())\n        )\n      )\n    )\n),\nchild_role_closure AS (\n  SELECT\n    child_direct_bindings.role_id,\n    child_direct_bindings.role_id AS effective_role_id,\n    child_direct_bindings.scope_type,\n    child_direct_bindings.org_id,\n    child_direct_bindings.app_id,\n    child_direct_bindings.bundle_id,\n    child_direct_bindings.channel_id\n  FROM child_direct_bindings\n\n  UNION\n\n  SELECT\n    child_role_closure.role_id,\n    role_hierarchy.child_role_id,\n    child_role_closure.scope_type,\n    child_role_closure.org_id,\n    child_role_closure.app_id,\n    child_role_closure.bundle_id,\n    child_role_closure.channel_id\n  FROM child_role_closure\n  INNER JOIN public.role_hierarchy\n    ON role_hierarchy.parent_role_id = child_role_closure.effective_role_id\n  INNER JOIN public.roles AS child_role\n    ON child_role.id = role_hierarchy.child_role_id\n    AND child_role.scope_type = child_role_closure.scope_type\n),\nchild_permissions AS (\n  SELECT DISTINCT\n    permissions.key AS permission_key,\n    child_role_closure.scope_type,\n    child_role_closure.org_id,\n    child_role_closure.app_id,\n    child_role_closure.bundle_id,\n    child_role_closure.channel_id\n  FROM child_role_closure\n  INNER JOIN public.role_permissions\n    ON role_permissions.role_id = child_role_closure.effective_role_id\n  INNER JOIN public.permissions\n    ON permissions.id = role_permissions.permission_id\n),\nuncovered_permission AS (\n  SELECT child_permissions.permission_key\n  FROM child_permissions\n  CROSS JOIN input\n  WHERE NOT EXISTS (\n    SELECT 1\n    FROM public.role_bindings AS parent_binding\n    WHERE parent_binding.principal_type = public.rbac_principal_apikey()\n      AND parent_binding.principal_id = input.parent_rbac_id\n      AND (parent_binding.expires_at IS NULL OR parent_binding.expires_at > now())\n      AND (\n        (\n          parent_binding.scope_type = public.rbac_scope_org()\n          AND parent_binding.org_id = child_permissions.org_id\n        )\n        OR (\n          child_permissions.scope_type IN (\n            public.rbac_scope_app(),\n            public.rbac_scope_bundle(),\n            public.rbac_scope_channel()\n          )\n          AND parent_binding.scope_type = public.rbac_scope_app()\n          AND parent_binding.org_id = child_permissions.org_id\n          AND parent_binding.app_id = child_permissions.app_id\n        )\n        OR (\n          child_permissions.scope_type IN (\n            public.rbac_scope_bundle(),\n            public.rbac_scope_channel()\n          )\n          AND parent_binding.scope_type = public.rbac_scope_bundle()\n          AND parent_binding.org_id = child_permissions.org_id\n          AND parent_binding.app_id = child_permissions.app_id\n          AND parent_binding.bundle_id = child_permissions.bundle_id\n        )\n        OR (\n          child_permissions.scope_type = public.rbac_scope_channel()\n          AND parent_binding.scope_type = public.rbac_scope_channel()\n          AND parent_binding.org_id = child_permissions.org_id\n          AND parent_binding.app_id = child_permissions.app_id\n          AND parent_binding.channel_id = child_permissions.channel_id\n        )\n      )\n      AND EXISTS (\n        WITH RECURSIVE parent_role_closure AS (\n          SELECT parent_binding.role_id AS effective_role_id\n\n          UNION\n\n          SELECT role_hierarchy.child_role_id\n          FROM parent_role_closure\n          INNER JOIN public.role_hierarchy\n            ON role_hierarchy.parent_role_id = parent_role_closure.effective_role_id\n          INNER JOIN public.roles AS inherited_role\n            ON inherited_role.id = role_hierarchy.child_role_id\n            AND inherited_role.scope_type = parent_binding.scope_type\n        )\n        SELECT 1\n        FROM parent_role_closure\n        INNER JOIN public.role_permissions\n          ON role_permissions.role_id = parent_role_closure.effective_role_id\n        INNER JOIN public.permissions\n          ON permissions.id = role_permissions.permission_id\n        WHERE permissions.key = child_permissions.permission_key\n      )\n  )\n  LIMIT 1\n),\nuncovered_global AS (\n  SELECT child_global.permission_key\n  FROM public.apikey_global_permissions AS child_global\n  CROSS JOIN input\n  WHERE child_global.apikey_rbac_id = input.subkey_rbac_id\n    AND NOT EXISTS (\n      SELECT 1\n      FROM public.apikey_global_permissions AS parent_global\n      WHERE parent_global.apikey_rbac_id = input.parent_rbac_id\n        AND parent_global.permission_key = child_global.permission_key\n    )\n  LIMIT 1\n)\nSELECT (\n  NOT EXISTS (SELECT 1 FROM uncovered_permission)\n  AND NOT EXISTS (SELECT 1 FROM uncovered_global)\n) AS can_delegate",
  order: ["parentRbacId","subkeyRbacId"],
  marks: [[35,37],[63,65]],
  inputs: {"parentRbacId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"subkeyRbacId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["can_delegate","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "can_delegate": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/hono_middleware/check_parent_can_delegate_to_subkey.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<checkParentCanDelegateToSubkey.Params, checkParentCanDelegateToSubkey.Row, "one", "postgres", checkParentCanDelegateToSubkey.QueryError> & QueryColumns<checkParentCanDelegateToSubkey.Row> & {
  readonly source: string;
  readonly "~standard": checkParentCanDelegateToSubkey.StandardQuery;
};
export declare namespace checkParentCanDelegateToSubkey {
  type Params = { parentRbacId: string; subkeyRbacId: string };
  type Row = { can_delegate: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "can_delegate"; decode(value: string): boolean }] } }
}

export const checkPermissionDirect = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.rbac_check_permission_direct(\n  :permission,\n  :userId::uuid,\n  :orgId::nullable(uuid),\n  :appId::nullable(text),\n  :channelId::nullable(int8),\n  :apikey::nullable(text)\n) AS allowed\n",
  params: ["permission","userId","orgId","appId","channelId","apikey"],
  cardinality: "one",
  text: "SELECT public.rbac_check_permission_direct(\n  $1,\n  $2::uuid,\n  $3::uuid,\n  $4::text,\n  $5::int8,\n  $6::text\n) AS allowed",
  order: ["permission","userId","orgId","appId","channelId","apikey"],
  marks: [[46,48],[52,54],[64,66],[76,78],[88,90],[100,102]],
  inputs: {"permission":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true},"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"channelId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":true},"apikey":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true}},
  columns: [["allowed","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "allowed": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/rbac/check_permission_direct.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<checkPermissionDirect.Params, checkPermissionDirect.Row, "one", "postgres", checkPermissionDirect.QueryError> & QueryColumns<checkPermissionDirect.Row> & {
  readonly source: string;
  readonly "~standard": checkPermissionDirect.StandardQuery;
};
export declare namespace checkPermissionDirect {
  type Params = { permission: string; userId: string; orgId?: string | null; appId?: string | null; channelId?: number | bigint | string | null; apikey?: string | null };
  type Row = { allowed: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "allowed"; decode(value: string): boolean }] } }
}

export const checkPermissionInMemberOrgs = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT EXISTS (\n  SELECT 1\n  FROM public.org_users ou\n  WHERE ou.user_id = :memberUserId::uuid\n    AND public.rbac_check_permission_direct(\n      :permission,\n      :callerUserId::uuid,\n      ou.org_id,\n      NULL::character varying,\n      NULL::bigint,\n      :apikey::nullable(text)\n    )\n) AS allowed\n",
  params: ["memberUserId","permission","callerUserId","apikey"],
  cardinality: "one",
  text: "SELECT EXISTS (\n  SELECT 1\n  FROM public.org_users ou\n  WHERE ou.user_id = $1::uuid\n    AND public.rbac_check_permission_direct(\n      $2,\n      $3::uuid,\n      ou.org_id,\n      NULL::character varying,\n      NULL::bigint,\n      $4::text\n    )\n) AS allowed",
  order: ["memberUserId","permission","callerUserId","apikey"],
  marks: [[75,77],[135,137],[145,147],[229,231]],
  inputs: {"memberUserId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"permission":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"callerUserId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"apikey":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true}},
  columns: [["allowed","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "allowed": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/rbac/check_permission_in_member_orgs.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<checkPermissionInMemberOrgs.Params, checkPermissionInMemberOrgs.Row, "one", "postgres", checkPermissionInMemberOrgs.QueryError> & QueryColumns<checkPermissionInMemberOrgs.Row> & {
  readonly source: string;
  readonly "~standard": checkPermissionInMemberOrgs.StandardQuery;
};
export declare namespace checkPermissionInMemberOrgs {
  type Params = { memberUserId: string; permission: string; callerUserId: string; apikey?: string | null };
  type Row = { allowed: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "allowed"; decode(value: string): boolean }] } }
}

export const checkPermissionsBatch = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT idx, allowed\nFROM public.rbac_check_permissions(:payload::jsonb)\n",
  params: ["payload"],
  cardinality: "many",
  text: "SELECT idx, allowed\nFROM public.rbac_check_permissions($1::jsonb)",
  order: ["payload"],
  marks: [[55,57]],
  inputs: {"payload":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false}},
  columns: [["idx","int"],["allowed","bool"]],
  readers: { bool: reylo.readBool, int: reylo.readNumber },
  row: (v) => ({ "idx": v[0], "allowed": v[1] }),
  jsonWriter: reylo.jsonWriter,
  outer: {},
  source: "supabase/functions/_backend/utils/queries/rbac/check_permissions_batch.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<checkPermissionsBatch.Params, checkPermissionsBatch.Row, "many", "postgres", checkPermissionsBatch.QueryError> & QueryColumns<checkPermissionsBatch.Row> & {
  readonly source: string;
  readonly "~standard": checkPermissionsBatch.StandardQuery;
};
export declare namespace checkPermissionsBatch {
  type Params = { payload: JsonInput };
  type Row = { idx: number | null; allowed: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "idx"; decode(value: string): number }, { readonly name: "allowed"; decode(value: string): boolean }] } }
}

export const checkUserDeletionScheduled = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT EXISTS (\n  SELECT 1\n  FROM public.to_delete_accounts\n  WHERE account_id = :userId::uuid\n) AS deletion_scheduled\n",
  params: ["userId"],
  cardinality: "one",
  readOnly: true,
  text: "SELECT EXISTS (\n  SELECT 1\n  FROM public.to_delete_accounts\n  WHERE account_id = $1::uuid\n) AS deletion_scheduled",
  order: ["userId"],
  marks: [[81,83]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["deletion_scheduled","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "deletion_scheduled": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/check_user_deletion_scheduled.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<checkUserDeletionScheduled.Params, checkUserDeletionScheduled.Row, "one", "postgres", checkUserDeletionScheduled.QueryError> & QueryColumns<checkUserDeletionScheduled.Row> & {
  readonly source: string;
  readonly "~standard": checkUserDeletionScheduled.StandardQuery;
};
export declare namespace checkUserDeletionScheduled {
  type Params = { userId: string };
  type Row = { deletion_scheduled: boolean };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "deletion_scheduled"; decode(value: string): boolean }] } }
}

export const checkUserHasApikeys = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT EXISTS (\n  SELECT 1 FROM public.apikeys WHERE user_id = :userId::uuid\n) AS has_keys\n",
  params: ["userId"],
  cardinality: "one",
  readOnly: true,
  text: "SELECT EXISTS (\n  SELECT 1 FROM public.apikeys WHERE user_id = $1::uuid\n) AS has_keys",
  order: ["userId"],
  marks: [[63,65]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["has_keys","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "has_keys": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/check_user_has_apikeys.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<checkUserHasApikeys.Params, checkUserHasApikeys.Row, "one", "postgres", checkUserHasApikeys.QueryError> & QueryColumns<checkUserHasApikeys.Row> & {
  readonly source: string;
  readonly "~standard": checkUserHasApikeys.StandardQuery;
};
export declare namespace checkUserHasApikeys {
  type Params = { userId: string };
  type Row = { has_keys: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "has_keys"; decode(value: string): boolean }] } }
}

export const checkUserHasVerifiedMfa = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT EXISTS (\n  SELECT 1\n  FROM auth_cf.mfa_factors\n  WHERE user_id = :userId::uuid\n    AND status = 'verified'\n) AS has_verified_mfa\n",
  params: ["userId"],
  cardinality: "one",
  readOnly: true,
  text: "SELECT EXISTS (\n  SELECT 1\n  FROM auth_cf.mfa_factors\n  WHERE user_id = $1::uuid\n    AND status = 'verified'\n) AS has_verified_mfa",
  order: ["userId"],
  marks: [[72,74]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["has_verified_mfa","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "has_verified_mfa": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/jwt_mfa_assurance/check_user_has_verified_mfa.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<checkUserHasVerifiedMfa.Params, checkUserHasVerifiedMfa.Row, "one", "postgres", checkUserHasVerifiedMfa.QueryError> & QueryColumns<checkUserHasVerifiedMfa.Row> & {
  readonly source: string;
  readonly "~standard": checkUserHasVerifiedMfa.StandardQuery;
};
export declare namespace checkUserHasVerifiedMfa {
  type Params = { userId: string };
  type Row = { has_verified_mfa: boolean };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "has_verified_mfa"; decode(value: string): boolean }] } }
}

export const checkVersionFilesPresent = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT EXISTS (\n  SELECT 1 FROM public.version_files WHERE app_version_id = :versionId\n) AS present\n",
  params: ["versionId"],
  cardinality: "one",
  readOnly: true,
  text: "SELECT EXISTS (\n  SELECT 1 FROM public.version_files WHERE app_version_id = $1\n) AS present",
  order: ["versionId"],
  marks: [[76,78]],
  inputs: {"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["present","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "present": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/manifest_persist/check_version_files_present.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<checkVersionFilesPresent.Params, checkVersionFilesPresent.Row, "one", "postgres", checkVersionFilesPresent.QueryError> & QueryColumns<checkVersionFilesPresent.Row> & {
  readonly source: string;
  readonly "~standard": checkVersionFilesPresent.StandardQuery;
};
export declare namespace checkVersionFilesPresent {
  type Params = { versionId: number | bigint | string };
  type Row = { present: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "present"; decode(value: string): boolean }] } }
}

export const claimHttpDispatchOutbox = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "DELETE FROM public.http_dispatch_outbox AS o\nWHERE o.id IN (\n  SELECT id FROM public.http_dispatch_outbox\n  ORDER BY id\n  LIMIT :claimLimit\n  FOR UPDATE SKIP LOCKED\n)\nRETURNING o.id::text, o.target, o.url, o.body, o.timeout_ms, o.calls\n",
  params: ["claimLimit"],
  cardinality: "many",
  text: "DELETE FROM public.http_dispatch_outbox AS o\nWHERE o.id IN (\n  SELECT id FROM public.http_dispatch_outbox\n  ORDER BY id\n  LIMIT $1\n  FOR UPDATE SKIP LOCKED\n)\nRETURNING o.id::text, o.target, o.url, o.body, o.timeout_ms, o.calls",
  order: ["claimLimit"],
  marks: [[128,130]],
  inputs: {"claimLimit":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","text"],["target","text"],["url","text"],["body","json"],["timeout_ms","int"],["calls","int"]],
  readers: { int: reylo.readNumber, json: reylo.readJson },
  row: (v) => ({ "id": v[0], "target": v[1], "url": v[2], "body": v[3], "timeout_ms": v[4], "calls": v[5] }),
  source: "supabase/functions/_backend/utils/queries/http_dispatch/claim_http_dispatch_outbox.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<claimHttpDispatchOutbox.Params, claimHttpDispatchOutbox.Row, "many", "postgres", claimHttpDispatchOutbox.QueryError> & QueryColumns<claimHttpDispatchOutbox.Row> & {
  readonly source: string;
  readonly "~standard": claimHttpDispatchOutbox.StandardQuery;
};
export declare namespace claimHttpDispatchOutbox {
  type Params = { claimLimit: number | bigint | string };
  type Row = { id: string; target: string; url: string; body: Json; timeout_ms: number; calls: number };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "body" | "calls" | "created_at" | "id" | "target" | "timeout_ms" | "url"; table: "http_dispatch_outbox" };
    "23505": { constraint: "http_dispatch_outbox_pkey"; table: "http_dispatch_outbox" };
    "23514": { constraint: "http_dispatch_outbox_calls_check" | "http_dispatch_outbox_timeout_ms_check"; table: "http_dispatch_outbox" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "target"; decode(value: string): string }, { readonly name: "url"; decode(value: string): string }, { readonly name: "body"; decode(value: string): Json }, { readonly name: "timeout_ms"; decode(value: string): number }, { readonly name: "calls"; decode(value: string): number }] } }
}

export const clearAppVersionLegacyManifest = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.app_versions\nSET manifest = NULL\nWHERE id = :versionId\n",
  params: ["versionId"],
  cardinality: "none",
  text: "UPDATE public.app_versions\nSET manifest = NULL\nWHERE id = $1",
  order: ["versionId"],
  marks: [[58,60]],
  inputs: {"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/utils/queries/manifest_persist/clear_app_version_legacy_manifest.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<clearAppVersionLegacyManifest.Params, clearAppVersionLegacyManifest.Row, "none", "postgres", clearAppVersionLegacyManifest.QueryError> & QueryColumns<clearAppVersionLegacyManifest.Row> & {
  readonly source: string;
  readonly "~standard": clearAppVersionLegacyManifest.StandardQuery;
};
export declare namespace clearAppVersionLegacyManifest {
  type Params = { versionId: number | bigint | string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const countActiveMcpSubscriptions = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :excludeId::nullable(uuid) AS exclude_id\n)\nSELECT count(*)::int AS count\nFROM public.webhooks w\nCROSS JOIN input\nWHERE w.org_id = :orgId\n  AND w.source = 'mcp'\n  AND w.enabled = true\n  AND (w.expires_at IS NULL OR w.expires_at > now())\n  AND (input.exclude_id IS NULL OR w.id <> input.exclude_id)\n",
  params: ["excludeId","orgId"],
  cardinality: "one",
  text: "WITH input AS (\n  SELECT $1::uuid AS exclude_id\n)\nSELECT count(*)::int AS count\nFROM public.webhooks w\nCROSS JOIN input\nWHERE w.org_id = $2\n  AND w.source = 'mcp'\n  AND w.enabled = true\n  AND (w.expires_at IS NULL OR w.expires_at > now())\n  AND (input.exclude_id IS NULL OR w.id <> input.exclude_id)",
  order: ["excludeId","orgId"],
  marks: [[25,27],[137,139]],
  inputs: {"excludeId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["count","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "count": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/mcp_events/count_active_mcp_subscriptions.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<countActiveMcpSubscriptions.Params, countActiveMcpSubscriptions.Row, "one", "postgres", countActiveMcpSubscriptions.QueryError> & QueryColumns<countActiveMcpSubscriptions.Row> & {
  readonly source: string;
  readonly "~standard": countActiveMcpSubscriptions.StandardQuery;
};
export declare namespace countActiveMcpSubscriptions {
  type Params = { excludeId?: string | null; orgId: string };
  type Row = { count: number };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "count"; decode(value: string): number }] } }
}

export const countChannelDevicePopulation = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT count(*)::int AS total\nFROM public.devices d\nWHERE d.app_id = :appId\n  AND d.updated_at > :windowStart::timestamptz\n  AND (\n    (\n      (d.default_channel = :channelName OR ((d.default_channel IS NULL OR d.default_channel = '') AND d.platform::text = ANY(:defaultPlatforms::text[])))\n      AND NOT (lower(d.device_id) = ANY(:elsewhere::text[]))\n    )\n    OR lower(d.device_id) = ANY(:into::text[])\n  )\n",
  params: ["appId","windowStart","channelName","defaultPlatforms","elsewhere","into"],
  cardinality: "one",
  text: "SELECT count(*)::int AS total\nFROM public.devices d\nWHERE d.app_id = $1\n  AND d.updated_at > $2::timestamptz\n  AND (\n    (\n      (d.default_channel = $3 OR ((d.default_channel IS NULL OR d.default_channel = '') AND d.platform::text = ANY($4::text[])))\n      AND NOT (lower(d.device_id) = ANY($5::text[]))\n    )\n    OR lower(d.device_id) = ANY($6::text[])\n  )",
  order: ["appId","windowStart","channelName","defaultPlatforms","elsewhere","into"],
  marks: [[69,71],[93,95],[150,152],[238,240],[292,294],[343,345]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"windowStart":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"channelName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"defaultPlatforms":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"elsewhere":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"into":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["total","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "total": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  outer: {},
  source: "supabase/functions/_backend/utils/queries/channel_impact_population/count_channel_device_population.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<countChannelDevicePopulation.Params, countChannelDevicePopulation.Row, "one", "postgres", countChannelDevicePopulation.QueryError> & QueryColumns<countChannelDevicePopulation.Row> & {
  readonly source: string;
  readonly "~standard": countChannelDevicePopulation.StandardQuery;
};
export declare namespace countChannelDevicePopulation {
  type Params = { appId: string; windowStart: string; channelName: string; defaultPlatforms: string[]; elsewhere: string[]; into: string[] };
  type Row = { total: number };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "total"; decode(value: string): number }] } }
}

export const countInstallSources = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT install_source, COUNT(*)::text AS total\nFROM public.devices\nWHERE app_id = :appId\n  AND install_source IS NOT NULL\n  AND install_source != ''\nGROUP BY install_source\n",
  params: ["appId"],
  cardinality: "many",
  text: "SELECT install_source, COUNT(*)::text AS total\nFROM public.devices\nWHERE app_id = $1\n  AND install_source IS NOT NULL\n  AND install_source != ''\nGROUP BY install_source",
  order: ["appId"],
  marks: [[82,84]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["install_source","text"],["total","text"]],
  row: (v) => ({ "install_source": v[0], "total": v[1] }),
  key: ["install_source"],
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/count_install_sources.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<countInstallSources.Params, countInstallSources.Row, "many", "postgres", countInstallSources.QueryError> & QueryColumns<countInstallSources.Row> & {
  readonly source: string;
  readonly "~standard": countInstallSources.StandardQuery;
};
export declare namespace countInstallSources {
  type Params = { appId: string };
  type Row = {
    /** Optional native install source reported by the updater plugin, for example app_store, testflight, or google_play. Android store sources only identify the installer, not the production/alpha/beta/internal track. */
    install_source: string;
    total: string;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "install_source"; decode(value: string): string }, { readonly name: "total"; decode(value: string): string }] } }
}

export const countUserApikeys = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT count(*)::int AS count\nFROM public.apikeys\nWHERE user_id = :userId::uuid\n",
  params: ["userId"],
  cardinality: "one",
  readOnly: true,
  text: "SELECT count(*)::int AS count\nFROM public.apikeys\nWHERE user_id = $1::uuid",
  order: ["userId"],
  marks: [[66,68]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["count","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "count": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/count_user_apikeys.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<countUserApikeys.Params, countUserApikeys.Row, "one", "postgres", countUserApikeys.QueryError> & QueryColumns<countUserApikeys.Row> & {
  readonly source: string;
  readonly "~standard": countUserApikeys.StandardQuery;
};
export declare namespace countUserApikeys {
  type Params = { userId: string };
  type Row = { count: number };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "count"; decode(value: string): number }] } }
}

export const createDefaultApiKeys = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH RECURSIVE input AS (\n  SELECT :userId::uuid AS user_id\n),\ndefault_keys(name) AS (\n  VALUES\n    ('default org admin'),\n    ('default app uploader'),\n    ('default app reader')\n),\ninserted AS (\n  INSERT INTO public.apikeys (\n    user_id,\n    key,\n    key_hash,\n    name\n  )\n  SELECT\n    input.user_id,\n    'capgo_' || gen_random_uuid()::text,\n    NULL,\n    default_key.name\n  FROM input\n  CROSS JOIN default_keys AS default_key\n  RETURNING user_id, rbac_id, name\n),\ncurrent_orgs AS (\n  SELECT DISTINCT rb.org_id\n  FROM public.role_bindings rb\n  CROSS JOIN input\n  WHERE rb.principal_type = public.rbac_principal_user()\n    AND rb.principal_id = input.user_id\n    AND rb.org_id IS NOT NULL\n    AND (rb.expires_at IS NULL OR rb.expires_at > now())\n\n  UNION\n\n  SELECT DISTINCT g.org_id\n  FROM public.group_members gm\n  CROSS JOIN input\n  INNER JOIN public.groups g ON g.id = gm.group_id\n  INNER JOIN public.role_bindings rb\n    ON rb.principal_type = public.rbac_principal_group()\n    AND rb.principal_id = gm.group_id\n    AND rb.org_id = g.org_id\n  WHERE gm.user_id = input.user_id\n    AND rb.org_id IS NOT NULL\n    AND (rb.expires_at IS NULL OR rb.expires_at > now())\n),\nowner_org_roles AS (\n  SELECT rb.org_id, rb.role_id\n  FROM public.role_bindings rb\n  CROSS JOIN input\n  WHERE rb.principal_type = public.rbac_principal_user()\n    AND rb.principal_id = input.user_id\n    AND rb.scope_type = public.rbac_scope_org()\n    AND rb.org_id IS NOT NULL\n    AND (rb.expires_at IS NULL OR rb.expires_at > now())\n\n  UNION\n\n  SELECT rb.org_id, rb.role_id\n  FROM public.group_members gm\n  CROSS JOIN input\n  INNER JOIN public.groups g ON g.id = gm.group_id\n  INNER JOIN public.role_bindings rb\n    ON rb.principal_type = public.rbac_principal_group()\n    AND rb.principal_id = gm.group_id\n    AND rb.org_id = g.org_id\n  WHERE gm.user_id = input.user_id\n    AND rb.scope_type = public.rbac_scope_org()\n    AND rb.org_id IS NOT NULL\n    AND (rb.expires_at IS NULL OR rb.expires_at > now())\n),\nowner_bindings AS (\n  SELECT rb.org_id, rb.scope_type, rb.app_id, rb.role_id, rb.expires_at\n  FROM public.role_bindings rb\n  CROSS JOIN input\n  WHERE rb.principal_type = public.rbac_principal_user()\n    AND rb.principal_id = input.user_id\n    AND rb.org_id IS NOT NULL\n    AND (rb.expires_at IS NULL OR rb.expires_at > now())\n\n  UNION ALL\n\n  SELECT rb.org_id, rb.scope_type, rb.app_id, rb.role_id, rb.expires_at\n  FROM public.group_members gm\n  CROSS JOIN input\n  INNER JOIN public.groups g ON g.id = gm.group_id\n  INNER JOIN public.role_bindings rb\n    ON rb.principal_type = public.rbac_principal_group()\n    AND rb.principal_id = gm.group_id\n    AND rb.org_id = g.org_id\n  WHERE gm.user_id = input.user_id\n    AND rb.org_id IS NOT NULL\n    AND (rb.expires_at IS NULL OR rb.expires_at > now())\n),\ncandidate_apps AS (\n  SELECT apps.id, apps.app_id, apps.owner_org\n  FROM public.apps apps\n  WHERE apps.owner_org IN (SELECT current_orgs.org_id FROM current_orgs)\n  FOR KEY SHARE OF apps\n),\nbase_candidates AS (\n  SELECT\n    candidate.name,\n    roles.id AS role_id,\n    roles.scope_type,\n    current_orgs.org_id,\n    NULL::uuid AS app_uuid,\n    NULL::varchar AS app_identifier\n  FROM (\n    VALUES\n      ('default org admin', public.rbac_role_org_admin()),\n      ('default app uploader', public.rbac_role_org_member()),\n      ('default app reader', public.rbac_role_org_member())\n  ) AS candidate(name, role_name)\n  CROSS JOIN current_orgs\n  JOIN public.roles roles\n    ON roles.name = candidate.role_name\n    AND roles.scope_type = public.rbac_scope_org()\n\n  UNION ALL\n\n  SELECT\n    candidate.name,\n    roles.id,\n    roles.scope_type,\n    apps.owner_org,\n    apps.id,\n    apps.app_id\n  FROM (\n    VALUES\n      ('default app uploader', public.rbac_role_app_uploader()),\n      ('default app reader', public.rbac_role_app_reader())\n  ) AS candidate(name, role_name)\n  CROSS JOIN candidate_apps apps\n  JOIN public.roles roles\n    ON roles.name = candidate.role_name\n    AND roles.scope_type = public.rbac_scope_app()\n),\ncandidate_roles AS (\n  SELECT DISTINCT role_id, scope_type\n  FROM base_candidates\n\n  UNION\n\n  SELECT DISTINCT owner_org_roles.role_id, public.rbac_scope_org()\n  FROM owner_org_roles\n\n  UNION\n\n  SELECT DISTINCT owner_bindings.role_id, owner_bindings.scope_type\n  FROM owner_bindings\n  WHERE owner_bindings.scope_type IN (public.rbac_scope_org(), public.rbac_scope_app())\n),\nrole_closure(root_role_id, scope_type, role_id) AS (\n  SELECT candidate_roles.role_id, candidate_roles.scope_type, candidate_roles.role_id\n  FROM candidate_roles\n\n  UNION\n\n  SELECT role_closure.root_role_id, role_closure.scope_type, hierarchy.child_role_id\n  FROM role_closure\n  JOIN public.role_hierarchy hierarchy\n    ON hierarchy.parent_role_id = role_closure.role_id\n  JOIN public.roles child_role\n    ON child_role.id = hierarchy.child_role_id\n    AND child_role.scope_type = role_closure.scope_type\n),\nrole_permission_keys AS (\n  SELECT DISTINCT role_closure.root_role_id, permissions.key\n  FROM role_closure\n  JOIN public.role_permissions role_permissions\n    ON role_permissions.role_id = role_closure.role_id\n  JOIN public.permissions permissions\n    ON permissions.id = role_permissions.permission_id\n),\nowner_covered_candidates AS (\n  SELECT base_candidates.*\n  FROM base_candidates\n  CROSS JOIN input\n  WHERE NOT EXISTS (\n    SELECT 1\n    FROM role_permission_keys\n    WHERE role_permission_keys.root_role_id = base_candidates.role_id\n      AND NOT public.rbac_has_permission(\n        public.rbac_principal_user(),\n        input.user_id,\n        role_permission_keys.key,\n        base_candidates.org_id,\n        base_candidates.app_identifier,\n        NULL::bigint\n      )\n  )\n),\nmirrored_admin_candidates AS (\n  SELECT DISTINCT ON (owner_org_roles.org_id)\n    'default org admin'::text AS name,\n    owner_org_roles.role_id,\n    public.rbac_scope_org() AS scope_type,\n    owner_org_roles.org_id,\n    NULL::uuid AS app_uuid,\n    NULL::varchar AS app_identifier\n  FROM owner_org_roles\n  CROSS JOIN input\n  JOIN public.roles roles ON roles.id = owner_org_roles.role_id\n  WHERE roles.scope_type = public.rbac_scope_org()\n    AND roles.name <> public.rbac_role_org_super_admin()\n    AND NOT EXISTS (\n      SELECT 1\n      FROM owner_covered_candidates\n      WHERE owner_covered_candidates.name = 'default org admin'\n        AND owner_covered_candidates.org_id = owner_org_roles.org_id\n    )\n    AND NOT EXISTS (\n      SELECT 1\n      FROM role_permission_keys\n      WHERE role_permission_keys.root_role_id = owner_org_roles.role_id\n        AND NOT public.rbac_has_permission(\n          public.rbac_principal_user(),\n          input.user_id,\n          role_permission_keys.key,\n          owner_org_roles.org_id,\n          NULL::varchar,\n          NULL::bigint\n        )\n    )\n  ORDER BY owner_org_roles.org_id, roles.priority_rank DESC, roles.name\n),\nallowed_bindings AS (\n  SELECT name, role_id, scope_type, org_id, app_uuid FROM owner_covered_candidates\n  UNION\n  SELECT name, role_id, scope_type, org_id, app_uuid FROM mirrored_admin_candidates\n)\nINSERT INTO public.role_bindings (\n  principal_type,\n  principal_id,\n  role_id,\n  scope_type,\n  org_id,\n  app_id,\n  expires_at,\n  granted_by,\n  reason,\n  is_direct\n)\nSELECT\n  public.rbac_principal_apikey(),\n  inserted.rbac_id,\n  allowed_bindings.role_id,\n  allowed_bindings.scope_type,\n  allowed_bindings.org_id,\n  allowed_bindings.app_uuid,\n  owner_expiry.expires_at,\n  inserted.user_id,\n  CASE\n    WHEN allowed_bindings.scope_type = public.rbac_scope_app() THEN 'Default API key RBAC app binding'\n    ELSE 'Default API key RBAC org binding'\n  END,\n  true\nFROM inserted\nJOIN allowed_bindings ON allowed_bindings.name = inserted.name\nCROSS JOIN LATERAL (\n  SELECT min(permission_expiry.expires_at) AS expires_at\n  FROM (\n    SELECT\n      CASE\n        WHEN bool_or(owner_bindings.expires_at IS NULL) THEN NULL::timestamptz\n        ELSE max(owner_bindings.expires_at)\n      END AS expires_at\n    FROM role_permission_keys AS key_permission\n    JOIN owner_bindings\n      ON owner_bindings.org_id = allowed_bindings.org_id\n      AND (\n        owner_bindings.scope_type = public.rbac_scope_org()\n        OR (\n          allowed_bindings.app_uuid IS NOT NULL\n          AND owner_bindings.scope_type = public.rbac_scope_app()\n          AND owner_bindings.app_id = allowed_bindings.app_uuid\n        )\n      )\n    JOIN role_permission_keys AS owner_permission\n      ON owner_permission.root_role_id = owner_bindings.role_id\n      AND owner_permission.key = key_permission.key\n    WHERE key_permission.root_role_id = allowed_bindings.role_id\n    GROUP BY key_permission.key\n  ) AS permission_expiry\n) AS owner_expiry\nON CONFLICT DO NOTHING\n",
  params: ["userId"],
  cardinality: "none",
  text: "WITH RECURSIVE input AS (\n  SELECT $1::uuid AS user_id\n),\ndefault_keys(name) AS (\n  VALUES\n    ('default org admin'),\n    ('default app uploader'),\n    ('default app reader')\n),\ninserted AS (\n  INSERT INTO public.apikeys (\n    user_id,\n    key,\n    key_hash,\n    name\n  )\n  SELECT\n    input.user_id,\n    'capgo_' || gen_random_uuid()::text,\n    NULL,\n    default_key.name\n  FROM input\n  CROSS JOIN default_keys AS default_key\n  RETURNING user_id, rbac_id, name\n),\ncurrent_orgs AS (\n  SELECT DISTINCT rb.org_id\n  FROM public.role_bindings rb\n  CROSS JOIN input\n  WHERE rb.principal_type = public.rbac_principal_user()\n    AND rb.principal_id = input.user_id\n    AND rb.org_id IS NOT NULL\n    AND (rb.expires_at IS NULL OR rb.expires_at > now())\n\n  UNION\n\n  SELECT DISTINCT g.org_id\n  FROM public.group_members gm\n  CROSS JOIN input\n  INNER JOIN public.groups g ON g.id = gm.group_id\n  INNER JOIN public.role_bindings rb\n    ON rb.principal_type = public.rbac_principal_group()\n    AND rb.principal_id = gm.group_id\n    AND rb.org_id = g.org_id\n  WHERE gm.user_id = input.user_id\n    AND rb.org_id IS NOT NULL\n    AND (rb.expires_at IS NULL OR rb.expires_at > now())\n),\nowner_org_roles AS (\n  SELECT rb.org_id, rb.role_id\n  FROM public.role_bindings rb\n  CROSS JOIN input\n  WHERE rb.principal_type = public.rbac_principal_user()\n    AND rb.principal_id = input.user_id\n    AND rb.scope_type = public.rbac_scope_org()\n    AND rb.org_id IS NOT NULL\n    AND (rb.expires_at IS NULL OR rb.expires_at > now())\n\n  UNION\n\n  SELECT rb.org_id, rb.role_id\n  FROM public.group_members gm\n  CROSS JOIN input\n  INNER JOIN public.groups g ON g.id = gm.group_id\n  INNER JOIN public.role_bindings rb\n    ON rb.principal_type = public.rbac_principal_group()\n    AND rb.principal_id = gm.group_id\n    AND rb.org_id = g.org_id\n  WHERE gm.user_id = input.user_id\n    AND rb.scope_type = public.rbac_scope_org()\n    AND rb.org_id IS NOT NULL\n    AND (rb.expires_at IS NULL OR rb.expires_at > now())\n),\nowner_bindings AS (\n  SELECT rb.org_id, rb.scope_type, rb.app_id, rb.role_id, rb.expires_at\n  FROM public.role_bindings rb\n  CROSS JOIN input\n  WHERE rb.principal_type = public.rbac_principal_user()\n    AND rb.principal_id = input.user_id\n    AND rb.org_id IS NOT NULL\n    AND (rb.expires_at IS NULL OR rb.expires_at > now())\n\n  UNION ALL\n\n  SELECT rb.org_id, rb.scope_type, rb.app_id, rb.role_id, rb.expires_at\n  FROM public.group_members gm\n  CROSS JOIN input\n  INNER JOIN public.groups g ON g.id = gm.group_id\n  INNER JOIN public.role_bindings rb\n    ON rb.principal_type = public.rbac_principal_group()\n    AND rb.principal_id = gm.group_id\n    AND rb.org_id = g.org_id\n  WHERE gm.user_id = input.user_id\n    AND rb.org_id IS NOT NULL\n    AND (rb.expires_at IS NULL OR rb.expires_at > now())\n),\ncandidate_apps AS (\n  SELECT apps.id, apps.app_id, apps.owner_org\n  FROM public.apps apps\n  WHERE apps.owner_org IN (SELECT current_orgs.org_id FROM current_orgs)\n  FOR KEY SHARE OF apps\n),\nbase_candidates AS (\n  SELECT\n    candidate.name,\n    roles.id AS role_id,\n    roles.scope_type,\n    current_orgs.org_id,\n    NULL::uuid AS app_uuid,\n    NULL::varchar AS app_identifier\n  FROM (\n    VALUES\n      ('default org admin', public.rbac_role_org_admin()),\n      ('default app uploader', public.rbac_role_org_member()),\n      ('default app reader', public.rbac_role_org_member())\n  ) AS candidate(name, role_name)\n  CROSS JOIN current_orgs\n  JOIN public.roles roles\n    ON roles.name = candidate.role_name\n    AND roles.scope_type = public.rbac_scope_org()\n\n  UNION ALL\n\n  SELECT\n    candidate.name,\n    roles.id,\n    roles.scope_type,\n    apps.owner_org,\n    apps.id,\n    apps.app_id\n  FROM (\n    VALUES\n      ('default app uploader', public.rbac_role_app_uploader()),\n      ('default app reader', public.rbac_role_app_reader())\n  ) AS candidate(name, role_name)\n  CROSS JOIN candidate_apps apps\n  JOIN public.roles roles\n    ON roles.name = candidate.role_name\n    AND roles.scope_type = public.rbac_scope_app()\n),\ncandidate_roles AS (\n  SELECT DISTINCT role_id, scope_type\n  FROM base_candidates\n\n  UNION\n\n  SELECT DISTINCT owner_org_roles.role_id, public.rbac_scope_org()\n  FROM owner_org_roles\n\n  UNION\n\n  SELECT DISTINCT owner_bindings.role_id, owner_bindings.scope_type\n  FROM owner_bindings\n  WHERE owner_bindings.scope_type IN (public.rbac_scope_org(), public.rbac_scope_app())\n),\nrole_closure(root_role_id, scope_type, role_id) AS (\n  SELECT candidate_roles.role_id, candidate_roles.scope_type, candidate_roles.role_id\n  FROM candidate_roles\n\n  UNION\n\n  SELECT role_closure.root_role_id, role_closure.scope_type, hierarchy.child_role_id\n  FROM role_closure\n  JOIN public.role_hierarchy hierarchy\n    ON hierarchy.parent_role_id = role_closure.role_id\n  JOIN public.roles child_role\n    ON child_role.id = hierarchy.child_role_id\n    AND child_role.scope_type = role_closure.scope_type\n),\nrole_permission_keys AS (\n  SELECT DISTINCT role_closure.root_role_id, permissions.key\n  FROM role_closure\n  JOIN public.role_permissions role_permissions\n    ON role_permissions.role_id = role_closure.role_id\n  JOIN public.permissions permissions\n    ON permissions.id = role_permissions.permission_id\n),\nowner_covered_candidates AS (\n  SELECT base_candidates.*\n  FROM base_candidates\n  CROSS JOIN input\n  WHERE NOT EXISTS (\n    SELECT 1\n    FROM role_permission_keys\n    WHERE role_permission_keys.root_role_id = base_candidates.role_id\n      AND NOT public.rbac_has_permission(\n        public.rbac_principal_user(),\n        input.user_id,\n        role_permission_keys.key,\n        base_candidates.org_id,\n        base_candidates.app_identifier,\n        NULL::bigint\n      )\n  )\n),\nmirrored_admin_candidates AS (\n  SELECT DISTINCT ON (owner_org_roles.org_id)\n    'default org admin'::text AS name,\n    owner_org_roles.role_id,\n    public.rbac_scope_org() AS scope_type,\n    owner_org_roles.org_id,\n    NULL::uuid AS app_uuid,\n    NULL::varchar AS app_identifier\n  FROM owner_org_roles\n  CROSS JOIN input\n  JOIN public.roles roles ON roles.id = owner_org_roles.role_id\n  WHERE roles.scope_type = public.rbac_scope_org()\n    AND roles.name <> public.rbac_role_org_super_admin()\n    AND NOT EXISTS (\n      SELECT 1\n      FROM owner_covered_candidates\n      WHERE owner_covered_candidates.name = 'default org admin'\n        AND owner_covered_candidates.org_id = owner_org_roles.org_id\n    )\n    AND NOT EXISTS (\n      SELECT 1\n      FROM role_permission_keys\n      WHERE role_permission_keys.root_role_id = owner_org_roles.role_id\n        AND NOT public.rbac_has_permission(\n          public.rbac_principal_user(),\n          input.user_id,\n          role_permission_keys.key,\n          owner_org_roles.org_id,\n          NULL::varchar,\n          NULL::bigint\n        )\n    )\n  ORDER BY owner_org_roles.org_id, roles.priority_rank DESC, roles.name\n),\nallowed_bindings AS (\n  SELECT name, role_id, scope_type, org_id, app_uuid FROM owner_covered_candidates\n  UNION\n  SELECT name, role_id, scope_type, org_id, app_uuid FROM mirrored_admin_candidates\n)\nINSERT INTO public.role_bindings (\n  principal_type,\n  principal_id,\n  role_id,\n  scope_type,\n  org_id,\n  app_id,\n  expires_at,\n  granted_by,\n  reason,\n  is_direct\n)\nSELECT\n  public.rbac_principal_apikey(),\n  inserted.rbac_id,\n  allowed_bindings.role_id,\n  allowed_bindings.scope_type,\n  allowed_bindings.org_id,\n  allowed_bindings.app_uuid,\n  owner_expiry.expires_at,\n  inserted.user_id,\n  CASE\n    WHEN allowed_bindings.scope_type = public.rbac_scope_app() THEN 'Default API key RBAC app binding'\n    ELSE 'Default API key RBAC org binding'\n  END,\n  true\nFROM inserted\nJOIN allowed_bindings ON allowed_bindings.name = inserted.name\nCROSS JOIN LATERAL (\n  SELECT min(permission_expiry.expires_at) AS expires_at\n  FROM (\n    SELECT\n      CASE\n        WHEN bool_or(owner_bindings.expires_at IS NULL) THEN NULL::timestamptz\n        ELSE max(owner_bindings.expires_at)\n      END AS expires_at\n    FROM role_permission_keys AS key_permission\n    JOIN owner_bindings\n      ON owner_bindings.org_id = allowed_bindings.org_id\n      AND (\n        owner_bindings.scope_type = public.rbac_scope_org()\n        OR (\n          allowed_bindings.app_uuid IS NOT NULL\n          AND owner_bindings.scope_type = public.rbac_scope_app()\n          AND owner_bindings.app_id = allowed_bindings.app_uuid\n        )\n      )\n    JOIN role_permission_keys AS owner_permission\n      ON owner_permission.root_role_id = owner_bindings.role_id\n      AND owner_permission.key = key_permission.key\n    WHERE key_permission.root_role_id = allowed_bindings.role_id\n    GROUP BY key_permission.key\n  ) AS permission_expiry\n) AS owner_expiry\nON CONFLICT DO NOTHING",
  order: ["userId"],
  marks: [[35,37]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/utils/queries/default_apikeys/create_default_api_keys.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<createDefaultApiKeys.Params, createDefaultApiKeys.Row, "none", "postgres", createDefaultApiKeys.QueryError> & QueryColumns<createDefaultApiKeys.Row> & {
  readonly source: string;
  readonly "~standard": createDefaultApiKeys.StandardQuery;
};
export declare namespace createDefaultApiKeys {
  type Params = { userId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const deleteChannelDevice = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "DELETE FROM public.channel_devices\nWHERE app_id = :appId\n  AND device_id = :deviceId\n",
  params: ["appId","deviceId"],
  cardinality: "none",
  text: "DELETE FROM public.channel_devices\nWHERE app_id = $1\n  AND device_id = $2",
  order: ["appId","deviceId"],
  marks: [[50,52],[71,73]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"deviceId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/utils/queries/pg/delete_channel_device.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deleteChannelDevice.Params, deleteChannelDevice.Row, "none", "postgres", deleteChannelDevice.QueryError> & QueryColumns<deleteChannelDevice.Row> & {
  readonly source: string;
  readonly "~standard": deleteChannelDevice.StandardQuery;
};
export declare namespace deleteChannelDevice {
  type Params = { appId: string; deviceId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const deleteLegacyChannelDevices = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :deviceId::text AS device_id\n)\nDELETE FROM public.channel_devices cd\nUSING input\nWHERE cd.app_id = :appId\n  AND cd.device_id <> input.device_id\n  AND (cd.device_id = :rawDeviceId OR LOWER(BTRIM(cd.device_id, E' \t\r\n')) = input.device_id)\n",
  params: ["deviceId","appId","rawDeviceId"],
  cardinality: "none",
  text: "WITH input AS (\n  SELECT $1::text AS device_id\n)\nDELETE FROM public.channel_devices cd\nUSING input\nWHERE cd.app_id = $2\n  AND cd.device_id <> input.device_id\n  AND (cd.device_id = $3 OR LOWER(BTRIM(cd.device_id, E' \t\r\n')) = input.device_id)",
  order: ["deviceId","appId","rawDeviceId"],
  marks: [[25,27],[117,119],[180,182]],
  inputs: {"deviceId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"rawDeviceId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/utils/queries/supabase/delete_legacy_channel_devices.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deleteLegacyChannelDevices.Params, deleteLegacyChannelDevices.Row, "none", "postgres", deleteLegacyChannelDevices.QueryError> & QueryColumns<deleteLegacyChannelDevices.Row> & {
  readonly source: string;
  readonly "~standard": deleteLegacyChannelDevices.StandardQuery;
};
export declare namespace deleteLegacyChannelDevices {
  type Params = { deviceId: string; appId: string; rawDeviceId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const deleteMcpEventSubscription = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "DELETE FROM public.webhooks\nWHERE id = :id AND org_id = :orgId AND source = 'mcp'\nRETURNING id\n",
  params: ["id","orgId"],
  cardinality: "maybeOne",
  text: "DELETE FROM public.webhooks\nWHERE id = $1 AND org_id = $2 AND source = 'mcp'\nRETURNING id",
  order: ["id","orgId"],
  marks: [[39,41],[55,57]],
  inputs: {"id":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  source: "supabase/functions/_backend/utils/queries/mcp_events/delete_mcp_event_subscription.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deleteMcpEventSubscription.Params, deleteMcpEventSubscription.Row, "maybeOne", "postgres", deleteMcpEventSubscription.QueryError> & QueryColumns<deleteMcpEventSubscription.Row> & {
  readonly source: string;
  readonly "~standard": deleteMcpEventSubscription.StandardQuery;
};
export declare namespace deleteMcpEventSubscription {
  type Params = { id: string; orgId: string };
  type Row = { id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

export const deleteNotificationClaim = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "DELETE FROM public.notifications\nWHERE event = :eventName\n  AND uniq_id = :uniqId\n  AND owner_org = :orgId\n",
  params: ["eventName","uniqId","orgId"],
  cardinality: "none",
  text: "DELETE FROM public.notifications\nWHERE event = $1\n  AND uniq_id = $2\n  AND owner_org = $3",
  order: ["eventName","uniqId","orgId"],
  marks: [[47,49],[66,68],[87,89]],
  inputs: {"eventName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"uniqId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/utils/queries/notifications/delete_notification_claim.sql",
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

export const disableWebhook = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.webhooks\nSET enabled = false\nWHERE id = :webhookId\n",
  params: ["webhookId"],
  cardinality: "none",
  text: "UPDATE public.webhooks\nSET enabled = false\nWHERE id = $1",
  order: ["webhookId"],
  marks: [[54,56]],
  inputs: {"webhookId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/utils/queries/webhook/disable_webhook.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<disableWebhook.Params, disableWebhook.Row, "none", "postgres", disableWebhook.QueryError> & QueryColumns<disableWebhook.Row> & {
  readonly source: string;
  readonly "~standard": disableWebhook.StandardQuery;
};
export declare namespace disableWebhook {
  type Params = { webhookId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const finalizeDeletedVersionManifest = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH prev AS (\n  SELECT av.id, av.app_id, av.manifest_count,\n    (av.manifest IS NOT NULL AND EXISTS (SELECT 1 FROM public.version_files AS vf WHERE vf.app_version_id = av.id)) AS clear_json\n  FROM public.app_versions AS av WHERE av.id = :versionId\n), upd AS (\n  UPDATE public.app_versions AS av\n  SET manifest_count = 0, manifest = CASE WHEN prev.clear_json THEN NULL ELSE av.manifest END\n  FROM prev WHERE av.id = prev.id AND (prev.manifest_count > 0 OR prev.clear_json)\n  RETURNING prev.app_id, prev.manifest_count AS prev_count\n)\nUPDATE public.apps AS a\nSET manifest_bundle_count = GREATEST(a.manifest_bundle_count - 1, 0), updated_at = now()\nFROM upd WHERE a.app_id = upd.app_id AND upd.prev_count > 0\n",
  params: ["versionId"],
  cardinality: "none",
  text: "WITH prev AS (\n  SELECT av.id, av.app_id, av.manifest_count,\n    (av.manifest IS NOT NULL AND EXISTS (SELECT 1 FROM public.version_files AS vf WHERE vf.app_version_id = av.id)) AS clear_json\n  FROM public.app_versions AS av WHERE av.id = $1\n), upd AS (\n  UPDATE public.app_versions AS av\n  SET manifest_count = 0, manifest = CASE WHEN prev.clear_json THEN NULL ELSE av.manifest END\n  FROM prev WHERE av.id = prev.id AND (prev.manifest_count > 0 OR prev.clear_json)\n  RETURNING prev.app_id, prev.manifest_count AS prev_count\n)\nUPDATE public.apps AS a\nSET manifest_bundle_count = GREATEST(a.manifest_bundle_count - 1, 0), updated_at = now()\nFROM upd WHERE a.app_id = upd.app_id AND upd.prev_count > 0",
  order: ["versionId"],
  marks: [[238,240]],
  inputs: {"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/utils/queries/manifest_cleanup/finalize_deleted_version_manifest.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<finalizeDeletedVersionManifest.Params, finalizeDeletedVersionManifest.Row, "none", "postgres", finalizeDeletedVersionManifest.QueryError> & QueryColumns<finalizeDeletedVersionManifest.Row> & {
  readonly source: string;
  readonly "~standard": finalizeDeletedVersionManifest.StandardQuery;
};
export declare namespace finalizeDeletedVersionManifest {
  type Params = { versionId: number | bigint | string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const findActiveApikeyById = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :expectedUserId::nullable(uuid) AS expected_user_id\n)\nSELECT a.id, a.created_at, a.user_id, a.key, a.key_hash, a.updated_at, a.name, a.expires_at, a.rbac_id\nFROM public.apikeys a\nCROSS JOIN input\nWHERE a.id = :id\n  AND (a.expires_at IS NULL OR a.expires_at > now())\n  AND (input.expected_user_id IS NULL OR a.user_id = input.expected_user_id)\nLIMIT 1\n",
  params: ["expectedUserId","id"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "WITH input AS (\n  SELECT $1::uuid AS expected_user_id\n)\nSELECT a.id, a.created_at, a.user_id, a.key, a.key_hash, a.updated_at, a.name, a.expires_at, a.rbac_id\nFROM public.apikeys a\nCROSS JOIN input\nWHERE a.id = $2\n  AND (a.expires_at IS NULL OR a.expires_at > now())\n  AND (input.expected_user_id IS NULL OR a.user_id = input.expected_user_id)\nLIMIT 1",
  order: ["expectedUserId","id"],
  marks: [[25,27],[211,213]],
  inputs: {"expectedUserId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true},"id":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","int8"],["created_at","timestamptz"],["user_id","text"],["key","text"],["key_hash","text"],["updated_at","timestamptz"],["name","text"],["expires_at","timestamptz"],["rbac_id","text"]],
  readers: { int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "created_at": v[1], "user_id": v[2], "key": v[3], "key_hash": v[4], "updated_at": v[5], "name": v[6], "expires_at": v[7], "rbac_id": v[8] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/utils/queries/hono_middleware/find_active_apikey_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findActiveApikeyById.Params, findActiveApikeyById.Row, "maybeOne", "postgres", findActiveApikeyById.QueryError> & QueryColumns<findActiveApikeyById.Row> & {
  readonly source: string;
  readonly "~standard": findActiveApikeyById.StandardQuery;
};
export declare namespace findActiveApikeyById {
  type Params = { expectedUserId?: string | null; id: number | bigint | string };
  type Row = {
    id: bigint;
    created_at: string | null;
    user_id: string;
    key: string | null;
    /** SHA-256 hash of the API key. When set, the key column is cleared to null for security. */
    key_hash: string | null;
    updated_at: string | null;
    name: string;
    /** When this API key expires. NULL means never expires. */
    expires_at: string | null;
    /** Stable UUID to bind RBAC roles to api keys. */
    rbac_id: string;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "user_id"; decode(value: string): string }, { readonly name: "key"; decode(value: string): string }, { readonly name: "key_hash"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "expires_at"; decode(value: string): string }, { readonly name: "rbac_id"; decode(value: string): string }] } }
}

export const findActiveApikeyByIdRows = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :expectedUserId::nullable(uuid) AS expected_user_id\n)\nSELECT a.*\nFROM public.apikeys a\nCROSS JOIN input\nWHERE a.id = :id\n  AND (a.expires_at IS NULL OR a.expires_at > now())\n  AND (input.expected_user_id IS NULL OR a.user_id = input.expected_user_id)\n",
  params: ["expectedUserId","id"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "WITH input AS (\n  SELECT $1::uuid AS expected_user_id\n)\nSELECT a.*\nFROM public.apikeys a\nCROSS JOIN input\nWHERE a.id = $2\n  AND (a.expires_at IS NULL OR a.expires_at > now())\n  AND (input.expected_user_id IS NULL OR a.user_id = input.expected_user_id)",
  order: ["expectedUserId","id"],
  marks: [[25,27],[119,121]],
  inputs: {"expectedUserId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true},"id":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","int8"],["created_at","timestamptz"],["user_id","text"],["key","text"],["updated_at","timestamptz"],["name","text"],["key_hash","text"],["expires_at","timestamptz"],["rbac_id","text"]],
  readers: { int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "created_at": v[1], "user_id": v[2], "key": v[3], "updated_at": v[4], "name": v[5], "key_hash": v[6], "expires_at": v[7], "rbac_id": v[8] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/find_active_apikey_by_id_rows.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findActiveApikeyByIdRows.Params, findActiveApikeyByIdRows.Row, "maybeOne", "postgres", findActiveApikeyByIdRows.QueryError> & QueryColumns<findActiveApikeyByIdRows.Row> & {
  readonly source: string;
  readonly "~standard": findActiveApikeyByIdRows.StandardQuery;
};
export declare namespace findActiveApikeyByIdRows {
  type Params = { expectedUserId?: string | null; id: number | bigint | string };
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

export const findApikeyByValueRows = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.find_apikey_by_value(key_value => :keyValue::text)\n",
  params: ["keyValue"],
  cardinality: "many",
  text: "SELECT *\nFROM public.find_apikey_by_value(key_value => $1::text)",
  order: ["keyValue"],
  marks: [[55,57]],
  inputs: {"keyValue":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int8"],["created_at","timestamptz"],["user_id","text"],["key","text"],["updated_at","timestamptz"],["name","text"],["key_hash","text"],["expires_at","timestamptz"],["rbac_id","text"]],
  readers: { int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "created_at": v[1], "user_id": v[2], "key": v[3], "updated_at": v[4], "name": v[5], "key_hash": v[6], "expires_at": v[7], "rbac_id": v[8] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/find_apikey_by_value_rows.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findApikeyByValueRows.Params, findApikeyByValueRows.Row, "many", "postgres", findApikeyByValueRows.QueryError> & QueryColumns<findApikeyByValueRows.Row> & {
  readonly source: string;
  readonly "~standard": findApikeyByValueRows.StandardQuery;
};
export declare namespace findApikeyByValueRows {
  type Params = { keyValue: string };
  type Row = { id: bigint | null; created_at: string | null; user_id: string | null; key: string | null; updated_at: string | null; name: string | null; key_hash: string | null; expires_at: string | null; rbac_id: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "user_id"; decode(value: string): string }, { readonly name: "key"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "key_hash"; decode(value: string): string }, { readonly name: "expires_at"; decode(value: string): string }, { readonly name: "rbac_id"; decode(value: string): string }] } }
}

export const findApikeyByValueSingle = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.find_apikey_by_value(:keyString)\nLIMIT 1\n",
  params: ["keyString"],
  cardinality: "maybeOne",
  text: "SELECT *\nFROM public.find_apikey_by_value($1)\nLIMIT 1",
  order: ["keyString"],
  marks: [[42,44]],
  inputs: {"keyString":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int8"],["created_at","timestamptz"],["user_id","text"],["key","text"],["updated_at","timestamptz"],["name","text"],["key_hash","text"],["expires_at","timestamptz"],["rbac_id","text"]],
  readers: { int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "created_at": v[1], "user_id": v[2], "key": v[3], "updated_at": v[4], "name": v[5], "key_hash": v[6], "expires_at": v[7], "rbac_id": v[8] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/utils/queries/hono_middleware/find_apikey_by_value_single.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findApikeyByValueSingle.Params, findApikeyByValueSingle.Row, "maybeOne", "postgres", findApikeyByValueSingle.QueryError> & QueryColumns<findApikeyByValueSingle.Row> & {
  readonly source: string;
  readonly "~standard": findApikeyByValueSingle.StandardQuery;
};
export declare namespace findApikeyByValueSingle {
  type Params = { keyString: string };
  type Row = { id: bigint | null; created_at: string | null; user_id: string | null; key: string | null; updated_at: string | null; name: string | null; key_hash: string | null; expires_at: string | null; rbac_id: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "user_id"; decode(value: string): string }, { readonly name: "key"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "key_hash"; decode(value: string): string }, { readonly name: "expires_at"; decode(value: string): string }, { readonly name: "rbac_id"; decode(value: string): string }] } }
}

export const findChannelDeviceByTriple = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.channel_devices\nWHERE device_id = :deviceId\n  AND channel_id = :channelId\n  AND app_id = :appId\n",
  params: ["deviceId","channelId","appId"],
  cardinality: "maybeOne",
  text: "SELECT *\nFROM public.channel_devices\nWHERE device_id = $1\n  AND channel_id = $2\n  AND app_id = $3",
  order: ["deviceId","channelId","appId"],
  marks: [[55,57],[77,79],[95,97]],
  inputs: {"deviceId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"channelId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["created_at","timestamptz"],["channel_id","int8"],["app_id","text"],["updated_at","timestamptz"],["device_id","text"],["id","int8"],["owner_org","text"],["is_self_set","bool"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "created_at": v[0], "channel_id": v[1], "app_id": v[2], "updated_at": v[3], "device_id": v[4], "id": v[5], "owner_org": v[6], "is_self_set": v[7] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/find_channel_device_by_triple.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findChannelDeviceByTriple.Params, findChannelDeviceByTriple.Row, "maybeOne", "postgres", findChannelDeviceByTriple.QueryError> & QueryColumns<findChannelDeviceByTriple.Row> & {
  readonly source: string;
  readonly "~standard": findChannelDeviceByTriple.StandardQuery;
};
export declare namespace findChannelDeviceByTriple {
  type Params = { deviceId: string; channelId: number | bigint | string; appId: string };
  type Row = {
    created_at: string | null;
    channel_id: bigint;
    app_id: string;
    updated_at: string;
    device_id: string;
    id: bigint;
    owner_org: string;
    /** Written by the device through /channel_self. Only these rows expire (cleanup_old_channel_devices); console/API overrides never expire. */
    is_self_set: boolean;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "created_at"; decode(value: string): string }, { readonly name: "channel_id"; decode(value: string): bigint }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "device_id"; decode(value: string): string }, { readonly name: "id"; decode(value: string): bigint }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "is_self_set"; decode(value: string): boolean }] } }
}

export const findConsoleWebhooksForEvent = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.webhooks\nWHERE org_id = :orgId\n  AND enabled = true\n  AND COALESCE(source, 'console') = 'console'\n  AND events @> ARRAY[:tableName]::text[]\n",
  params: ["orgId","tableName"],
  cardinality: "many",
  text: "SELECT *\nFROM public.webhooks\nWHERE org_id = $1\n  AND enabled = true\n  AND COALESCE(source, 'console') = 'console'\n  AND events @> ARRAY[$2]::text[]",
  order: ["orgId","tableName"],
  marks: [[45,47],[137,139]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"tableName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"],["org_id","text"],["name","text"],["url","text"],["secret","text"],["enabled","bool"],["events","text[]"],["created_at","timestamptz"],["updated_at","timestamptz"],["created_by","text"],["delivery_version","text"],["source","text"],["expires_at","timestamptz"],["mcp_event","text"],["mcp_arguments","json"],["mcp_verified_at","timestamptz"]],
  readers: { bool: reylo.readBool, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "org_id": v[1], "name": v[2], "url": v[3], "secret": v[4], "enabled": v[5], "events": v[6], "created_at": v[7], "updated_at": v[8], "created_by": v[9], "delivery_version": v[10], "source": v[11], "expires_at": v[12], "mcp_event": v[13], "mcp_arguments": v[14], "mcp_verified_at": v[15] }),
  dimensions: reylo.arrayDimensions,
  key: ["id"],
  outer: {},
  source: "supabase/functions/_backend/utils/queries/webhook/find_console_webhooks_for_event.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findConsoleWebhooksForEvent.Params, findConsoleWebhooksForEvent.Row, "many", "postgres", findConsoleWebhooksForEvent.QueryError> & QueryColumns<findConsoleWebhooksForEvent.Row> & {
  readonly source: string;
  readonly "~standard": findConsoleWebhooksForEvent.StandardQuery;
};
export declare namespace findConsoleWebhooksForEvent {
  type Params = { orgId: string; tableName: string };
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

export const findExistingMcpSubscription = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.webhooks\nWHERE source = 'mcp'\n  AND created_by = :userId::uuid\n  AND url = :url\n  AND mcp_event = :eventName\n  AND mcp_arguments = :mcpArguments::jsonb\nLIMIT 1\n",
  params: ["userId","url","eventName","mcpArguments"],
  cardinality: "maybeOne",
  text: "SELECT *\nFROM public.webhooks\nWHERE source = 'mcp'\n  AND created_by = $1::uuid\n  AND url = $2\n  AND mcp_event = $3\n  AND mcp_arguments = $4::jsonb\nLIMIT 1",
  order: ["userId","url","eventName","mcpArguments"],
  marks: [[70,72],[91,93],[112,114],[137,139]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"url":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"eventName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"mcpArguments":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false}},
  columns: [["id","text"],["org_id","text"],["name","text"],["url","text"],["secret","text"],["enabled","bool"],["events","text[]"],["created_at","timestamptz"],["updated_at","timestamptz"],["created_by","text"],["delivery_version","text"],["source","text"],["expires_at","timestamptz"],["mcp_event","text"],["mcp_arguments","json"],["mcp_verified_at","timestamptz"]],
  readers: { bool: reylo.readBool, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "org_id": v[1], "name": v[2], "url": v[3], "secret": v[4], "enabled": v[5], "events": v[6], "created_at": v[7], "updated_at": v[8], "created_by": v[9], "delivery_version": v[10], "source": v[11], "expires_at": v[12], "mcp_event": v[13], "mcp_arguments": v[14], "mcp_verified_at": v[15] }),
  jsonWriter: reylo.jsonWriter,
  dimensions: reylo.arrayDimensions,
  outer: {"limit":true},
  source: "supabase/functions/_backend/utils/queries/mcp_events/find_existing_mcp_subscription.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findExistingMcpSubscription.Params, findExistingMcpSubscription.Row, "maybeOne", "postgres", findExistingMcpSubscription.QueryError> & QueryColumns<findExistingMcpSubscription.Row> & {
  readonly source: string;
  readonly "~standard": findExistingMcpSubscription.StandardQuery;
};
export declare namespace findExistingMcpSubscription {
  type Params = { userId: string; url: string; eventName: string; mcpArguments: JsonInput };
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
    mcp_event: string;
    mcp_arguments: Json;
    mcp_verified_at: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "url"; decode(value: string): string }, { readonly name: "secret"; decode(value: string): string }, { readonly name: "enabled"; decode(value: string): boolean }, { readonly name: "events"; decode(value: string): (string | null)[] }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "created_by"; decode(value: string): string }, { readonly name: "delivery_version"; decode(value: string): string }, { readonly name: "source"; decode(value: string): "console" | "mcp" }, { readonly name: "expires_at"; decode(value: string): string }, { readonly name: "mcp_event"; decode(value: string): string }, { readonly name: "mcp_arguments"; decode(value: string): Json }, { readonly name: "mcp_verified_at"; decode(value: string): string }] } }
}

export const findMcpWebhooksForEvent = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.webhooks\nWHERE org_id = :orgId\n  AND source = 'mcp'\n  AND enabled = true\n  AND mcp_event = :eventName\n  AND (expires_at IS NULL OR expires_at > now())\n",
  params: ["orgId","eventName"],
  cardinality: "many",
  text: "SELECT *\nFROM public.webhooks\nWHERE org_id = $1\n  AND source = 'mcp'\n  AND enabled = true\n  AND mcp_event = $2\n  AND (expires_at IS NULL OR expires_at > now())",
  order: ["orgId","eventName"],
  marks: [[45,47],[108,110]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"eventName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"],["org_id","text"],["name","text"],["url","text"],["secret","text"],["enabled","bool"],["events","text[]"],["created_at","timestamptz"],["updated_at","timestamptz"],["created_by","text"],["delivery_version","text"],["source","text"],["expires_at","timestamptz"],["mcp_event","text"],["mcp_arguments","json"],["mcp_verified_at","timestamptz"]],
  readers: { bool: reylo.readBool, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "org_id": v[1], "name": v[2], "url": v[3], "secret": v[4], "enabled": v[5], "events": v[6], "created_at": v[7], "updated_at": v[8], "created_by": v[9], "delivery_version": v[10], "source": v[11], "expires_at": v[12], "mcp_event": v[13], "mcp_arguments": v[14], "mcp_verified_at": v[15] }),
  dimensions: reylo.arrayDimensions,
  key: ["id"],
  outer: {},
  source: "supabase/functions/_backend/utils/queries/mcp_events/find_mcp_webhooks_for_event.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findMcpWebhooksForEvent.Params, findMcpWebhooksForEvent.Row, "many", "postgres", findMcpWebhooksForEvent.QueryError> & QueryColumns<findMcpWebhooksForEvent.Row> & {
  readonly source: string;
  readonly "~standard": findMcpWebhooksForEvent.StandardQuery;
};
export declare namespace findMcpWebhooksForEvent {
  type Params = { orgId: string; eventName: string };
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
    mcp_event: string;
    mcp_arguments: Json;
    mcp_verified_at: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "url"; decode(value: string): string }, { readonly name: "secret"; decode(value: string): string }, { readonly name: "enabled"; decode(value: string): boolean }, { readonly name: "events"; decode(value: string): (string | null)[] }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "created_by"; decode(value: string): string }, { readonly name: "delivery_version"; decode(value: string): string }, { readonly name: "source"; decode(value: string): "console" | "mcp" }, { readonly name: "expires_at"; decode(value: string): string }, { readonly name: "mcp_event"; decode(value: string): string }, { readonly name: "mcp_arguments"; decode(value: string): Json }, { readonly name: "mcp_verified_at"; decode(value: string): string }] } }
}

export const getAppBlockProviderInfraRequests = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT block_provider_infra_requests\nFROM public.apps\nWHERE app_id = :appId\nLIMIT 1\n",
  params: ["appId"],
  cardinality: "maybeOne",
  text: "SELECT block_provider_infra_requests\nFROM public.apps\nWHERE app_id = $1\nLIMIT 1",
  order: ["appId"],
  marks: [[69,71]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["block_provider_infra_requests","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "block_provider_infra_requests": v[0] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/utils/queries/pg/get_app_block_provider_infra_requests.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getAppBlockProviderInfraRequests.Params, getAppBlockProviderInfraRequests.Row, "maybeOne", "postgres", getAppBlockProviderInfraRequests.QueryError> & QueryColumns<getAppBlockProviderInfraRequests.Row> & {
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

export const getAppImageWriteInfo = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT owner_org, need_onboarding\nFROM public.apps\nWHERE app_id = :appId\nLIMIT 1\n",
  params: ["appId"],
  cardinality: "maybeOne",
  text: "SELECT owner_org, need_onboarding\nFROM public.apps\nWHERE app_id = $1\nLIMIT 1",
  order: ["appId"],
  marks: [[66,68]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["owner_org","text"],["need_onboarding","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "owner_org": v[0], "need_onboarding": v[1] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/utils/queries/image_access/get_app_image_write_info.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getAppImageWriteInfo.Params, getAppImageWriteInfo.Row, "maybeOne", "postgres", getAppImageWriteInfo.QueryError> & QueryColumns<getAppImageWriteInfo.Row> & {
  readonly source: string;
  readonly "~standard": getAppImageWriteInfo.StandardQuery;
};
export declare namespace getAppImageWriteInfo {
  type Params = { appId: string };
  type Row = {
    owner_org: string;
    /** True while the app is in the guided onboarding flow and may contain temporary onboarding/demo data. */
    need_onboarding: boolean;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "owner_org"; decode(value: string): string }, { readonly name: "need_onboarding"; decode(value: string): boolean }] } }
}

export const getAppOwner = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT\n  apps.owner_org,\n  apps.channel_device_count::float8,\n  apps.manifest_bundle_count::float8,\n  apps.rollout_channel_count::float8,\n  apps.rollout_paused_version_names,\n  apps.expose_metadata,\n  apps.allow_device_custom_id,\n  apps.block_provider_infra_requests,\n  apps.device_data_collection,\n  CASE\n    WHEN orgs.id IS NULL THEN NULL\n    ELSE json_build_object(\n      'created_by', orgs.created_by,\n      'id', orgs.id,\n      'management_email', orgs.management_email\n    )\n  END AS orgs,\n  (\n    EXISTS (\n      SELECT 1\n      FROM public.orgs o\n      WHERE o.id = apps.owner_org\n        AND COALESCE((to_jsonb(o) ->> 'has_usage_credits')::boolean, false) = true\n    )\n    OR EXISTS (\n      SELECT 1\n      FROM public.stripe_info\n      WHERE stripe_info.customer_id = (\n        SELECT o.customer_id\n        FROM public.orgs o\n        WHERE o.id = apps.owner_org\n      )\n      AND (\n        (stripe_info.trial_at::date > CURRENT_DATE)\n        OR stripe_info.status = 'succeeded'\n      )\n      AND (NOT :checkMau::boolean OR stripe_info.mau_exceeded = false)\n      AND (NOT :checkStorage::boolean OR stripe_info.storage_exceeded = false)\n    )\n    OR (\n      (SELECT o.customer_id FROM public.orgs o WHERE o.id = apps.owner_org) IS NULL\n    )\n  ) AS plan_valid\nFROM public.apps\nLEFT JOIN public.orgs ON apps.owner_org = orgs.id\nWHERE apps.app_id = :appId\nLIMIT 1\n",
  params: ["checkMau","checkStorage","appId"],
  cardinality: "maybeOne",
  text: "SELECT\n  apps.owner_org,\n  apps.channel_device_count::float8,\n  apps.manifest_bundle_count::float8,\n  apps.rollout_channel_count::float8,\n  apps.rollout_paused_version_names,\n  apps.expose_metadata,\n  apps.allow_device_custom_id,\n  apps.block_provider_infra_requests,\n  apps.device_data_collection,\n  CASE\n    WHEN orgs.id IS NULL THEN NULL\n    ELSE json_build_object(\n      'created_by', orgs.created_by,\n      'id', orgs.id,\n      'management_email', orgs.management_email\n    )\n  END AS orgs,\n  (\n    EXISTS (\n      SELECT 1\n      FROM public.orgs o\n      WHERE o.id = apps.owner_org\n        AND COALESCE((to_jsonb(o) ->> 'has_usage_credits')::boolean, false) = true\n    )\n    OR EXISTS (\n      SELECT 1\n      FROM public.stripe_info\n      WHERE stripe_info.customer_id = (\n        SELECT o.customer_id\n        FROM public.orgs o\n        WHERE o.id = apps.owner_org\n      )\n      AND (\n        (stripe_info.trial_at::date > CURRENT_DATE)\n        OR stripe_info.status = 'succeeded'\n      )\n      AND (NOT $1::boolean OR stripe_info.mau_exceeded = false)\n      AND (NOT $2::boolean OR stripe_info.storage_exceeded = false)\n    )\n    OR (\n      (SELECT o.customer_id FROM public.orgs o WHERE o.id = apps.owner_org) IS NULL\n    )\n  ) AS plan_valid\nFROM public.apps\nLEFT JOIN public.orgs ON apps.owner_org = orgs.id\nWHERE apps.app_id = $3\nLIMIT 1",
  order: ["checkMau","checkStorage","appId"],
  marks: [[1008,1010],[1072,1074],[1335,1337]],
  inputs: {"checkMau":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"checkStorage":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["owner_org","text"],["channel_device_count","float"],["manifest_bundle_count","float"],["rollout_channel_count","float"],["rollout_paused_version_names","text[]"],["expose_metadata","bool"],["allow_device_custom_id","bool"],["block_provider_infra_requests","bool"],["device_data_collection","json"],["orgs","json"],["plan_valid","bool"]],
  readers: { bool: reylo.readBool, float: reylo.readNumber, json: reylo.readJson },
  row: (v) => ({ "owner_org": v[0], "channel_device_count": v[1], "manifest_bundle_count": v[2], "rollout_channel_count": v[3], "rollout_paused_version_names": v[4], "expose_metadata": v[5], "allow_device_custom_id": v[6], "block_provider_infra_requests": v[7], "device_data_collection": v[8], "orgs": v[9], "plan_valid": v[10] }),
  dimensions: reylo.arrayDimensions,
  outer: {"limit":true},
  source: "supabase/functions/_backend/utils/queries/pg/get_app_owner.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getAppOwner.Params, getAppOwner.Row, "maybeOne", "postgres", getAppOwner.QueryError> & QueryColumns<getAppOwner.Row> & {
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
    plan_valid: boolean;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "owner_org"; decode(value: string): string }, { readonly name: "channel_device_count"; decode(value: string): number }, { readonly name: "manifest_bundle_count"; decode(value: string): number }, { readonly name: "rollout_channel_count"; decode(value: string): number }, { readonly name: "rollout_paused_version_names"; decode(value: string): (string | null)[] }, { readonly name: "expose_metadata"; decode(value: string): boolean }, { readonly name: "allow_device_custom_id"; decode(value: string): boolean }, { readonly name: "block_provider_infra_requests"; decode(value: string): boolean }, { readonly name: "device_data_collection"; decode(value: string): Json }, { readonly name: "orgs"; decode(value: string): { created_by: string | null; id: string | null; management_email: string | null } }, { readonly name: "plan_valid"; decode(value: string): boolean }] } }
}

export const getAppPlanState = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT\n  owner_org,\n  (\n    EXISTS (\n      SELECT 1\n      FROM public.orgs\n      WHERE orgs.id = apps.owner_org\n        AND COALESCE((to_jsonb(orgs) ->> 'has_usage_credits')::boolean, false) = true\n    )\n    OR EXISTS (\n      SELECT 1\n      FROM public.stripe_info\n      WHERE stripe_info.customer_id = (\n        SELECT orgs.customer_id\n        FROM public.orgs\n        WHERE orgs.id = apps.owner_org\n      )\n      AND (\n        (stripe_info.trial_at::date > CURRENT_DATE)\n        OR stripe_info.status = 'succeeded'\n      )\n      AND (NOT :checkMau::boolean OR stripe_info.mau_exceeded = false)\n      AND (NOT :checkStorage::boolean OR stripe_info.storage_exceeded = false)\n    )\n    OR (\n      (SELECT orgs.customer_id FROM public.orgs WHERE orgs.id = apps.owner_org) IS NULL\n    )\n  ) AS plan_valid\nFROM public.apps\nWHERE app_id = :appId\nLIMIT 1\n",
  params: ["checkMau","checkStorage","appId"],
  cardinality: "maybeOne",
  text: "SELECT\n  owner_org,\n  (\n    EXISTS (\n      SELECT 1\n      FROM public.orgs\n      WHERE orgs.id = apps.owner_org\n        AND COALESCE((to_jsonb(orgs) ->> 'has_usage_credits')::boolean, false) = true\n    )\n    OR EXISTS (\n      SELECT 1\n      FROM public.stripe_info\n      WHERE stripe_info.customer_id = (\n        SELECT orgs.customer_id\n        FROM public.orgs\n        WHERE orgs.id = apps.owner_org\n      )\n      AND (\n        (stripe_info.trial_at::date > CURRENT_DATE)\n        OR stripe_info.status = 'succeeded'\n      )\n      AND (NOT $1::boolean OR stripe_info.mau_exceeded = false)\n      AND (NOT $2::boolean OR stripe_info.storage_exceeded = false)\n    )\n    OR (\n      (SELECT orgs.customer_id FROM public.orgs WHERE orgs.id = apps.owner_org) IS NULL\n    )\n  ) AS plan_valid\nFROM public.apps\nWHERE app_id = $3\nLIMIT 1",
  order: ["checkMau","checkStorage","appId"],
  marks: [[540,542],[604,606],[816,818]],
  inputs: {"checkMau":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"checkStorage":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["owner_org","text"],["plan_valid","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "owner_org": v[0], "plan_valid": v[1] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/utils/queries/pg_files/get_app_plan_state.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getAppPlanState.Params, getAppPlanState.Row, "maybeOne", "postgres", getAppPlanState.QueryError> & QueryColumns<getAppPlanState.Row> & {
  readonly source: string;
  readonly "~standard": getAppPlanState.StandardQuery;
};
export declare namespace getAppPlanState {
  type Params = { checkMau: boolean; checkStorage: boolean; appId: string };
  type Row = { owner_org: string; plan_valid: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "owner_org"; decode(value: string): string }, { readonly name: "plan_valid"; decode(value: string): boolean }] } }
}

export const getAppVersion = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id::float8 AS id, owner_org\nFROM public.app_versions\nWHERE app_id = :appId\n  AND name = :versionName\nLIMIT 1\n",
  params: ["appId","versionName"],
  cardinality: "maybeOne",
  text: "SELECT id::float8 AS id, owner_org\nFROM public.app_versions\nWHERE app_id = $1\n  AND name = $2\nLIMIT 1",
  order: ["appId","versionName"],
  marks: [[75,77],[91,93]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"versionName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","float"],["owner_org","text"]],
  readers: { float: reylo.readNumber },
  row: (v) => ({ "id": v[0], "owner_org": v[1] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/utils/queries/pg/get_app_version.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getAppVersion.Params, getAppVersion.Row, "maybeOne", "postgres", getAppVersion.QueryError> & QueryColumns<getAppVersion.Row> & {
  readonly source: string;
  readonly "~standard": getAppVersion.StandardQuery;
};
export declare namespace getAppVersion {
  type Params = { appId: string; versionName: string };
  type Row = { id: number; owner_org: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): number }, { readonly name: "owner_org"; decode(value: string): string }] } }
}

export const getAppVersionByDeleted = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id::float8 AS id, owner_org\nFROM public.app_versions\nWHERE app_id = :appId\n  AND name = :versionName\n  AND deleted = :allowedDeleted\nLIMIT 1\n",
  params: ["appId","versionName","allowedDeleted"],
  cardinality: "maybeOne",
  text: "SELECT id::float8 AS id, owner_org\nFROM public.app_versions\nWHERE app_id = $1\n  AND name = $2\n  AND deleted = $3\nLIMIT 1",
  order: ["appId","versionName","allowedDeleted"],
  marks: [[75,77],[91,93],[110,112]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"versionName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"allowedDeleted":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false}},
  columns: [["id","float"],["owner_org","text"]],
  readers: { float: reylo.readNumber },
  row: (v) => ({ "id": v[0], "owner_org": v[1] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/utils/queries/pg/get_app_version_by_deleted.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getAppVersionByDeleted.Params, getAppVersionByDeleted.Row, "maybeOne", "postgres", getAppVersionByDeleted.QueryError> & QueryColumns<getAppVersionByDeleted.Row> & {
  readonly source: string;
  readonly "~standard": getAppVersionByDeleted.StandardQuery;
};
export declare namespace getAppVersionByDeleted {
  type Params = { appId: string; versionName: string; allowedDeleted: boolean };
  type Row = { id: number; owner_org: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): number }, { readonly name: "owner_org"; decode(value: string): string }] } }
}

export const getAppVersionsWithPlan = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT\n  id::float8 AS id,\n  owner_org,\n  name,\n  (\n    EXISTS (\n      SELECT 1\n      FROM public.orgs\n      WHERE orgs.id = app_versions.owner_org\n        AND COALESCE((to_jsonb(orgs) ->> 'has_usage_credits')::boolean, false) = true\n    )\n    OR EXISTS (\n      SELECT 1\n      FROM public.stripe_info\n      WHERE stripe_info.customer_id = (\n        SELECT orgs.customer_id\n        FROM public.orgs\n        WHERE orgs.id = app_versions.owner_org\n      )\n      AND (\n        (stripe_info.trial_at::date > CURRENT_DATE)\n        OR stripe_info.status = 'succeeded'\n      )\n      AND (NOT :checkMau::boolean OR stripe_info.mau_exceeded = false)\n      AND (NOT :checkStorage::boolean OR stripe_info.storage_exceeded = false)\n    )\n    OR (\n      (SELECT orgs.customer_id FROM public.orgs WHERE orgs.id = app_versions.owner_org) IS NULL\n    )\n  ) AS plan_valid\nFROM public.app_versions\nWHERE app_id = :appId\n  AND name IN (:versionName, 'builtin')\nLIMIT 2\n",
  params: ["checkMau","checkStorage","appId","versionName"],
  cardinality: "many",
  text: "SELECT\n  id::float8 AS id,\n  owner_org,\n  name,\n  (\n    EXISTS (\n      SELECT 1\n      FROM public.orgs\n      WHERE orgs.id = app_versions.owner_org\n        AND COALESCE((to_jsonb(orgs) ->> 'has_usage_credits')::boolean, false) = true\n    )\n    OR EXISTS (\n      SELECT 1\n      FROM public.stripe_info\n      WHERE stripe_info.customer_id = (\n        SELECT orgs.customer_id\n        FROM public.orgs\n        WHERE orgs.id = app_versions.owner_org\n      )\n      AND (\n        (stripe_info.trial_at::date > CURRENT_DATE)\n        OR stripe_info.status = 'succeeded'\n      )\n      AND (NOT $1::boolean OR stripe_info.mau_exceeded = false)\n      AND (NOT $2::boolean OR stripe_info.storage_exceeded = false)\n    )\n    OR (\n      (SELECT orgs.customer_id FROM public.orgs WHERE orgs.id = app_versions.owner_org) IS NULL\n    )\n  ) AS plan_valid\nFROM public.app_versions\nWHERE app_id = $3\n  AND name IN ($4, 'builtin')\nLIMIT 2",
  order: ["checkMau","checkStorage","appId","versionName"],
  marks: [[584,586],[648,650],[876,878],[894,896]],
  inputs: {"checkMau":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"checkStorage":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"versionName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false}},
  columns: [["id","float"],["owner_org","text"],["name","text"],["plan_valid","bool"]],
  readers: { bool: reylo.readBool, float: reylo.readNumber },
  row: (v) => ({ "id": v[0], "owner_org": v[1], "name": v[2], "plan_valid": v[3] }),
  key: ["name"],
  outer: {"limit":true},
  source: "supabase/functions/_backend/utils/queries/pg/get_app_versions_with_plan.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getAppVersionsWithPlan.Params, getAppVersionsWithPlan.Row, "many", "postgres", getAppVersionsWithPlan.QueryError> & QueryColumns<getAppVersionsWithPlan.Row> & {
  readonly source: string;
  readonly "~standard": getAppVersionsWithPlan.StandardQuery;
};
export declare namespace getAppVersionsWithPlan {
  type Params = { checkMau: boolean; checkStorage: boolean; appId: string; versionName: string };
  type Row = { id: number; owner_org: string; name: string; plan_valid: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): number }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "plan_valid"; decode(value: string): boolean }] } }
}

export const getChannelById = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id::float8 AS id, name, allow_device_self_set, public, owner_org\nFROM public.channels\nWHERE app_id = :appId\n  AND id = :channelId\nLIMIT 1\n",
  params: ["appId","channelId"],
  cardinality: "maybeOne",
  text: "SELECT id::float8 AS id, name, allow_device_self_set, public, owner_org\nFROM public.channels\nWHERE app_id = $1\n  AND id = $2\nLIMIT 1",
  order: ["appId","channelId"],
  marks: [[108,110],[122,124]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"channelId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","float"],["name","text"],["allow_device_self_set","bool"],["public","bool"],["owner_org","text"]],
  readers: { bool: reylo.readBool, float: reylo.readNumber },
  row: (v) => ({ "id": v[0], "name": v[1], "allow_device_self_set": v[2], "public": v[3], "owner_org": v[4] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/utils/queries/pg/get_channel_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getChannelById.Params, getChannelById.Row, "maybeOne", "postgres", getChannelById.QueryError> & QueryColumns<getChannelById.Row> & {
  readonly source: string;
  readonly "~standard": getChannelById.StandardQuery;
};
export declare namespace getChannelById {
  type Params = { appId: string; channelId: number | bigint | string };
  type Row = { id: number; name: string; allow_device_self_set: boolean; public: boolean; owner_org: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): number }, { readonly name: "name"; decode(value: string): string }, { readonly name: "allow_device_self_set"; decode(value: string): boolean }, { readonly name: "public"; decode(value: string): boolean }, { readonly name: "owner_org"; decode(value: string): string }] } }
}

export const getChannelByName = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id::float8 AS id, name, allow_device_self_set, public, owner_org\nFROM public.channels\nWHERE app_id = :appId\n  AND name = :channelName\nLIMIT 1\n",
  params: ["appId","channelName"],
  cardinality: "maybeOne",
  text: "SELECT id::float8 AS id, name, allow_device_self_set, public, owner_org\nFROM public.channels\nWHERE app_id = $1\n  AND name = $2\nLIMIT 1",
  order: ["appId","channelName"],
  marks: [[108,110],[124,126]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"channelName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","float"],["name","text"],["allow_device_self_set","bool"],["public","bool"],["owner_org","text"]],
  readers: { bool: reylo.readBool, float: reylo.readNumber },
  row: (v) => ({ "id": v[0], "name": v[1], "allow_device_self_set": v[2], "public": v[3], "owner_org": v[4] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/utils/queries/pg/get_channel_by_name.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getChannelByName.Params, getChannelByName.Row, "maybeOne", "postgres", getChannelByName.QueryError> & QueryColumns<getChannelByName.Row> & {
  readonly source: string;
  readonly "~standard": getChannelByName.StandardQuery;
};
export declare namespace getChannelByName {
  type Params = { appId: string; channelName: string };
  type Row = { id: number; name: string; allow_device_self_set: boolean; public: boolean; owner_org: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): number }, { readonly name: "name"; decode(value: string): string }, { readonly name: "allow_device_self_set"; decode(value: string): boolean }, { readonly name: "public"; decode(value: string): boolean }, { readonly name: "owner_org"; decode(value: string): string }] } }
}

export const getChannelDeviceOverride = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT\n  d.app_id,\n  d.device_id,\n  c.id::float8 AS channel_id,\n  c.allow_device_self_set,\n  c.name\nFROM public.channel_devices d\nLEFT JOIN public.channels c ON d.channel_id = c.id\nWHERE d.app_id = :appId\n  AND d.device_id = :deviceId\nLIMIT 1\n",
  params: ["appId","deviceId"],
  cardinality: "maybeOne",
  text: "SELECT\n  d.app_id,\n  d.device_id,\n  c.id::float8 AS channel_id,\n  c.allow_device_self_set,\n  c.name\nFROM public.channel_devices d\nLEFT JOIN public.channels c ON d.channel_id = c.id\nWHERE d.app_id = $1\n  AND d.device_id = $2\nLIMIT 1",
  order: ["appId","deviceId"],
  marks: [[198,200],[221,223]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"deviceId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["app_id","text"],["device_id","text"],["channel_id","float"],["allow_device_self_set","bool"],["name","text"]],
  readers: { bool: reylo.readBool, float: reylo.readNumber },
  row: (v) => ({ "app_id": v[0], "device_id": v[1], "channel_id": v[2], "allow_device_self_set": v[3], "name": v[4] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/utils/queries/pg/get_channel_device_override.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getChannelDeviceOverride.Params, getChannelDeviceOverride.Row, "maybeOne", "postgres", getChannelDeviceOverride.QueryError> & QueryColumns<getChannelDeviceOverride.Row> & {
  readonly source: string;
  readonly "~standard": getChannelDeviceOverride.StandardQuery;
};
export declare namespace getChannelDeviceOverride {
  type Params = { appId: string; deviceId: string };
  type Row = { app_id: string; device_id: string; channel_id: number | null; allow_device_self_set: boolean | null; name: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "device_id"; decode(value: string): string }, { readonly name: "channel_id"; decode(value: string): number }, { readonly name: "allow_device_self_set"; decode(value: string): boolean }, { readonly name: "name"; decode(value: string): string }] } }
}

export const getCurrentPlanNameOrg = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.get_current_plan_name_org(orgid => :orgId::uuid) AS result\n",
  params: ["orgId"],
  cardinality: "one",
  text: "SELECT public.get_current_plan_name_org(orgid => $1::uuid) AS result",
  order: ["orgId"],
  marks: [[49,51]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["result","text"]],
  row: (v) => ({ "result": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/get_current_plan_name_org.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getCurrentPlanNameOrg.Params, getCurrentPlanNameOrg.Row, "one", "postgres", getCurrentPlanNameOrg.QueryError> & QueryColumns<getCurrentPlanNameOrg.Row> & {
  readonly source: string;
  readonly "~standard": getCurrentPlanNameOrg.StandardQuery;
};
export declare namespace getCurrentPlanNameOrg {
  type Params = { orgId: string };
  type Row = { result: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "result"; decode(value: string): string }] } }
}

export const getDevicePluginVersion = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT plugin_version\nFROM public.devices\nWHERE app_id = :appId AND device_id = :deviceId\nLIMIT 2\n",
  params: ["appId","deviceId"],
  cardinality: "maybeOne",
  text: "SELECT plugin_version\nFROM public.devices\nWHERE app_id = $1 AND device_id = $2\nLIMIT 2",
  order: ["appId","deviceId"],
  marks: [[57,59],[76,78]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"deviceId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["plugin_version","text"]],
  row: (v) => ({ "plugin_version": v[0] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/utils/queries/channel_self_store/get_device_plugin_version.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getDevicePluginVersion.Params, getDevicePluginVersion.Row, "maybeOne", "postgres", getDevicePluginVersion.QueryError> & QueryColumns<getDevicePluginVersion.Row> & {
  readonly source: string;
  readonly "~standard": getDevicePluginVersion.StandardQuery;
};
export declare namespace getDevicePluginVersion {
  type Params = { appId: string; deviceId: string };
  type Row = { plugin_version: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "plugin_version"; decode(value: string): string }] } }
}

export const getEffectiveChannelById = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT c.id::float8 AS id, c.name\nFROM public.channels c\nWHERE c.app_id = :appId\n  AND c.id = :channelId\n  AND CASE :platform::text\n    WHEN 'android' THEN c.android\n    WHEN 'electron' THEN c.electron\n    ELSE c.ios\n  END\n  AND (c.public OR c.allow_device_self_set)\nLIMIT 1\n",
  params: ["appId","channelId","platform"],
  cardinality: "maybeOne",
  text: "SELECT c.id::float8 AS id, c.name\nFROM public.channels c\nWHERE c.app_id = $1\n  AND c.id = $2\n  AND CASE $3::text\n    WHEN 'android' THEN c.android\n    WHEN 'electron' THEN c.electron\n    ELSE c.ios\n  END\n  AND (c.public OR c.allow_device_self_set)\nLIMIT 1",
  order: ["appId","channelId","platform"],
  marks: [[74,76],[90,92],[104,106]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"channelId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"platform":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","float"],["name","text"]],
  readers: { float: reylo.readNumber },
  row: (v) => ({ "id": v[0], "name": v[1] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/utils/queries/pg/get_effective_channel_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getEffectiveChannelById.Params, getEffectiveChannelById.Row, "maybeOne", "postgres", getEffectiveChannelById.QueryError> & QueryColumns<getEffectiveChannelById.Row> & {
  readonly source: string;
  readonly "~standard": getEffectiveChannelById.StandardQuery;
};
export declare namespace getEffectiveChannelById {
  type Params = { appId: string; channelId: number | bigint | string; platform: string };
  type Row = { id: number; name: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): number }, { readonly name: "name"; decode(value: string): string }] } }
}

export const getEffectiveChannelByName = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT c.id::float8 AS id, c.name\nFROM public.channels c\nWHERE c.app_id = :appId\n  AND c.name = :channelName\n  AND (c.public OR c.allow_device_self_set)\n  AND CASE :platform::text\n    WHEN 'android' THEN c.android\n    WHEN 'electron' THEN c.electron\n    ELSE c.ios\n  END\nORDER BY c.name, c.id\nLIMIT 1\n",
  params: ["appId","channelName","platform"],
  cardinality: "maybeOne",
  text: "SELECT c.id::float8 AS id, c.name\nFROM public.channels c\nWHERE c.app_id = $1\n  AND c.name = $2\n  AND (c.public OR c.allow_device_self_set)\n  AND CASE $3::text\n    WHEN 'android' THEN c.android\n    WHEN 'electron' THEN c.electron\n    ELSE c.ios\n  END\nORDER BY c.name, c.id\nLIMIT 1",
  order: ["appId","channelName","platform"],
  marks: [[74,76],[92,94],[150,152]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"channelName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"platform":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","float"],["name","text"]],
  readers: { float: reylo.readNumber },
  row: (v) => ({ "id": v[0], "name": v[1] }),
  outer: {"order":true,"limit":true},
  source: "supabase/functions/_backend/utils/queries/pg/get_effective_channel_by_name.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getEffectiveChannelByName.Params, getEffectiveChannelByName.Row, "maybeOne", "postgres", getEffectiveChannelByName.QueryError> & QueryColumns<getEffectiveChannelByName.Row> & {
  readonly source: string;
  readonly "~standard": getEffectiveChannelByName.StandardQuery;
};
export declare namespace getEffectiveChannelByName {
  type Params = { appId: string; channelName: string; platform: string };
  type Row = { id: number; name: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): number }, { readonly name: "name"; decode(value: string): string }] } }
}

export const getEffectiveOverrideChannel = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT c.id::float8 AS id, c.name\nFROM public.channel_devices d\nJOIN public.channels c ON d.channel_id = c.id AND c.app_id = d.app_id\nWHERE d.device_id = :deviceId\n  AND d.app_id = :appId\nLIMIT 1\n",
  params: ["deviceId","appId"],
  cardinality: "maybeOne",
  text: "SELECT c.id::float8 AS id, c.name\nFROM public.channel_devices d\nJOIN public.channels c ON d.channel_id = c.id AND c.app_id = d.app_id\nWHERE d.device_id = $1\n  AND d.app_id = $2\nLIMIT 1",
  order: ["deviceId","appId"],
  marks: [[154,156],[174,176]],
  inputs: {"deviceId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","float"],["name","text"]],
  readers: { float: reylo.readNumber },
  row: (v) => ({ "id": v[0], "name": v[1] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/utils/queries/pg/get_effective_override_channel.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getEffectiveOverrideChannel.Params, getEffectiveOverrideChannel.Row, "maybeOne", "postgres", getEffectiveOverrideChannel.QueryError> & QueryColumns<getEffectiveOverrideChannel.Row> & {
  readonly source: string;
  readonly "~standard": getEffectiveOverrideChannel.StandardQuery;
};
export declare namespace getEffectiveOverrideChannel {
  type Params = { deviceId: string; appId: string };
  type Row = { id: number; name: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): number }, { readonly name: "name"; decode(value: string): string }] } }
}

export const getEffectivePublicChannel = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT c.id::float8 AS id, c.name\nFROM public.channels c\nWHERE c.app_id = :appId\n  AND c.public\n  AND CASE :platform::text\n    WHEN 'android' THEN c.android\n    WHEN 'electron' THEN c.electron\n    ELSE c.ios\n  END\nORDER BY c.name, c.id\nLIMIT 1\n",
  params: ["appId","platform"],
  cardinality: "maybeOne",
  text: "SELECT c.id::float8 AS id, c.name\nFROM public.channels c\nWHERE c.app_id = $1\n  AND c.public\n  AND CASE $2::text\n    WHEN 'android' THEN c.android\n    WHEN 'electron' THEN c.electron\n    ELSE c.ios\n  END\nORDER BY c.name, c.id\nLIMIT 1",
  order: ["appId","platform"],
  marks: [[74,76],[103,105]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"platform":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","float"],["name","text"]],
  readers: { float: reylo.readNumber },
  row: (v) => ({ "id": v[0], "name": v[1] }),
  outer: {"order":true,"limit":true},
  source: "supabase/functions/_backend/utils/queries/pg/get_effective_public_channel.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getEffectivePublicChannel.Params, getEffectivePublicChannel.Row, "maybeOne", "postgres", getEffectivePublicChannel.QueryError> & QueryColumns<getEffectivePublicChannel.Row> & {
  readonly source: string;
  readonly "~standard": getEffectivePublicChannel.StandardQuery;
};
export declare namespace getEffectivePublicChannel {
  type Params = { appId: string; platform: string };
  type Row = { id: number; name: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): number }, { readonly name: "name"; decode(value: string): string }] } }
}

export const getExistingDeviceForTrack = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT version_name, platform, plugin_version, os_version, version_build, custom_id, is_prod, is_emulator, install_source, default_channel, key_id, country_code\nFROM public.devices\nWHERE app_id = :appId AND device_id = :deviceId\n",
  params: ["appId","deviceId"],
  cardinality: "maybeOne",
  text: "SELECT version_name, platform, plugin_version, os_version, version_build, custom_id, is_prod, is_emulator, install_source, default_channel, key_id, country_code\nFROM public.devices\nWHERE app_id = $1 AND device_id = $2",
  order: ["appId","deviceId"],
  marks: [[196,198],[215,217]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"deviceId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["version_name","text"],["platform","text"],["plugin_version","text"],["os_version","text"],["version_build","text"],["custom_id","text"],["is_prod","bool"],["is_emulator","bool"],["install_source","text"],["default_channel","text"],["key_id","text"],["country_code","text"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "version_name": v[0], "platform": v[1], "plugin_version": v[2], "os_version": v[3], "version_build": v[4], "custom_id": v[5], "is_prod": v[6], "is_emulator": v[7], "install_source": v[8], "default_channel": v[9], "key_id": v[10], "country_code": v[11] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/get_existing_device_for_track.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getExistingDeviceForTrack.Params, getExistingDeviceForTrack.Row, "maybeOne", "postgres", getExistingDeviceForTrack.QueryError> & QueryColumns<getExistingDeviceForTrack.Row> & {
  readonly source: string;
  readonly "~standard": getExistingDeviceForTrack.StandardQuery;
};
export declare namespace getExistingDeviceForTrack {
  type Params = { appId: string; deviceId: string };
  type Row = {
    version_name: string;
    /** Device OS platform. Null when the app disables platform collection. */
    platform: "ios" | "android" | "electron" | null;
    plugin_version: string;
    os_version: string | null;
    version_build: string | null;
    custom_id: string;
    is_prod: boolean | null;
    is_emulator: boolean | null;
    /** Optional native install source reported by the updater plugin, for example app_store, testflight, or google_play. Android store sources only identify the installer, not the production/alpha/beta/internal track. */
    install_source: string | null;
    /** The default channel name that the device is configured to request updates from */
    default_channel: string | null;
    /** First 4 characters of the base64-encoded public key (identifies which key is in use) */
    key_id: string | null;
    /** Latest ISO 3166-1 alpha-2 country code reported by Cloudflare for device update requests. */
    country_code: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "version_name"; decode(value: string): string }, { readonly name: "platform"; decode(value: string): "ios" | "android" | "electron" }, { readonly name: "plugin_version"; decode(value: string): string }, { readonly name: "os_version"; decode(value: string): string }, { readonly name: "version_build"; decode(value: string): string }, { readonly name: "custom_id"; decode(value: string): string }, { readonly name: "is_prod"; decode(value: string): boolean }, { readonly name: "is_emulator"; decode(value: string): boolean }, { readonly name: "install_source"; decode(value: string): string }, { readonly name: "default_channel"; decode(value: string): string }, { readonly name: "key_id"; decode(value: string): string }, { readonly name: "country_code"; decode(value: string): string }] } }
}

export const getLegacyCliNoticeTarget = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT users.email,\n       org_users.org_id AS \"orgId\"\nFROM public.users\nINNER JOIN public.org_users ON org_users.user_id = users.id\nWHERE users.id = :userId AND org_users.is_invite = false\nORDER BY org_users.rbac_role_name IN ('org_super_admin', 'org_admin') DESC, org_users.id ASC\nLIMIT 1\n",
  params: ["userId"],
  cardinality: "maybeOne",
  text: "SELECT users.email,\n       org_users.org_id AS \"orgId\"\nFROM public.users\nINNER JOIN public.org_users ON org_users.user_id = users.id\nWHERE users.id = $1 AND org_users.is_invite = false\nORDER BY org_users.rbac_role_name IN ('org_super_admin', 'org_admin') DESC, org_users.id ASC\nLIMIT 1",
  order: ["userId"],
  marks: [[150,152]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["email","text"],["orgId","text"]],
  row: (v) => ({ "email": v[0], "orgId": v[1] }),
  outer: {"order":true,"limit":true},
  source: "supabase/functions/_backend/utils/queries/legacy_cli_notice/get_legacy_cli_notice_target.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getLegacyCliNoticeTarget.Params, getLegacyCliNoticeTarget.Row, "maybeOne", "postgres", getLegacyCliNoticeTarget.QueryError> & QueryColumns<getLegacyCliNoticeTarget.Row> & {
  readonly source: string;
  readonly "~standard": getLegacyCliNoticeTarget.StandardQuery;
};
export declare namespace getLegacyCliNoticeTarget {
  type Params = { userId: string };
  type Row = { email: string; orgId: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "email"; decode(value: string): string }, { readonly name: "orgId"; decode(value: string): string }] } }
}

export const getMonthlyReportBatchStats = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :appIds::text[] AS app_ids, :startAt::timestamptz AS start_at, :endAt::timestamptz AS end_at\n)\nSELECT\n  a.app_id,\n  a.owner_org,\n  (SELECT count(*)::int FROM public.app_versions av\n    WHERE av.app_id = a.app_id AND av.created_at >= input.start_at AND av.created_at < input.end_at) AS bundle_count,\n  (SELECT count(*)::int FROM public.deploy_history dh\n    WHERE dh.app_id = a.app_id AND dh.deployed_at >= input.start_at AND dh.deployed_at < input.end_at) AS publish_count\nFROM input\nJOIN public.apps a ON a.app_id = ANY(input.app_ids) AND a.owner_org IS NOT NULL\n",
  params: ["appIds","startAt","endAt"],
  cardinality: "many",
  text: "WITH input AS (\n  SELECT $1::text[] AS app_ids, $2::timestamptz AS start_at, $3::timestamptz AS end_at\n)\nSELECT\n  a.app_id,\n  a.owner_org,\n  (SELECT count(*)::int FROM public.app_versions av\n    WHERE av.app_id = a.app_id AND av.created_at >= input.start_at AND av.created_at < input.end_at) AS bundle_count,\n  (SELECT count(*)::int FROM public.deploy_history dh\n    WHERE dh.app_id = a.app_id AND dh.deployed_at >= input.start_at AND dh.deployed_at < input.end_at) AS publish_count\nFROM input\nJOIN public.apps a ON a.app_id = ANY(input.app_ids) AND a.owner_org IS NOT NULL",
  order: ["appIds","startAt","endAt"],
  marks: [[25,27],[48,50],[77,79]],
  inputs: {"appIds":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"startAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"endAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [["app_id","text"],["owner_org","text"],["bundle_count","int"],["publish_count","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "app_id": v[0], "owner_org": v[1], "bundle_count": v[2], "publish_count": v[3] }),
  valueChecks: { time: reylo.timeCheck },
  key: ["app_id"],
  outer: {},
  source: "supabase/functions/_backend/utils/queries/cron_email_stats/get_monthly_report_batch_stats.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getMonthlyReportBatchStats.Params, getMonthlyReportBatchStats.Row, "many", "postgres", getMonthlyReportBatchStats.QueryError> & QueryColumns<getMonthlyReportBatchStats.Row> & {
  readonly source: string;
  readonly "~standard": getMonthlyReportBatchStats.StandardQuery;
};
export declare namespace getMonthlyReportBatchStats {
  type Params = { appIds: string[]; startAt: string; endAt: string };
  type Row = { app_id: string; owner_org: string; bundle_count: number; publish_count: number };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "bundle_count"; decode(value: string): number }, { readonly name: "publish_count"; decode(value: string): number }] } }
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
  source: "supabase/functions/_backend/utils/queries/notifications/get_notification.sql",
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

export const getOrgBuildTimeUnit = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.get_org_build_time_unit(\n  p_org_id => :orgId::uuid,\n  p_start_date => :startDate::date,\n  p_end_date => :endDate::date\n)\n",
  params: ["orgId","startDate","endDate"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT *\nFROM public.get_org_build_time_unit(\n  p_org_id => $1::uuid,\n  p_start_date => $2::date,\n  p_end_date => $3::date\n)",
  order: ["orgId","startDate","endDate"],
  marks: [[60,62],[88,90],[114,116]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"startDate":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false},"endDate":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false}},
  columns: [["total_build_time_unit","int8"],["total_builds","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "total_build_time_unit": v[0], "total_builds": v[1] }),
  valueChecks: { time: reylo.timeCheck },
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/get_org_build_time_unit.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getOrgBuildTimeUnit.Params, getOrgBuildTimeUnit.Row, "many", "postgres", getOrgBuildTimeUnit.QueryError> & QueryColumns<getOrgBuildTimeUnit.Row> & {
  readonly source: string;
  readonly "~standard": getOrgBuildTimeUnit.StandardQuery;
};
export declare namespace getOrgBuildTimeUnit {
  type Params = { orgId: string; startDate: string; endDate: string };
  type Row = { total_build_time_unit: bigint | null; total_builds: bigint | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "total_build_time_unit"; decode(value: string): bigint }, { readonly name: "total_builds"; decode(value: string): bigint }] } }
}

export const getOrgEmailPreferences = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT\n  orgs.management_email,\n  orgs.email_preferences\nFROM public.orgs\nWHERE orgs.id = :orgId\nLIMIT 1\n",
  params: ["orgId"],
  cardinality: "maybeOne",
  text: "SELECT\n  orgs.management_email,\n  orgs.email_preferences\nFROM public.orgs\nWHERE orgs.id = $1\nLIMIT 1",
  order: ["orgId"],
  marks: [[90,92]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["management_email","text"],["email_preferences","json"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "management_email": v[0], "email_preferences": v[1] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/utils/queries/org_email_notifications/get_org_email_preferences.sql",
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

export const getOrgEnforceHashedApiKeys = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT enforce_hashed_api_keys\nFROM public.orgs\nWHERE id = :orgId\n",
  params: ["orgId"],
  cardinality: "maybeOne",
  text: "SELECT enforce_hashed_api_keys\nFROM public.orgs\nWHERE id = $1",
  order: ["orgId"],
  marks: [[59,61]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["enforce_hashed_api_keys","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "enforce_hashed_api_keys": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/get_org_enforce_hashed_api_keys.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getOrgEnforceHashedApiKeys.Params, getOrgEnforceHashedApiKeys.Row, "maybeOne", "postgres", getOrgEnforceHashedApiKeys.QueryError> & QueryColumns<getOrgEnforceHashedApiKeys.Row> & {
  readonly source: string;
  readonly "~standard": getOrgEnforceHashedApiKeys.StandardQuery;
};
export declare namespace getOrgEnforceHashedApiKeys {
  type Params = { orgId: string };
  type Row = {
    /** When true, only hashed API keys can access this organization. Plain-text keys will be rejected. */
    enforce_hashed_api_keys: boolean;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "enforce_hashed_api_keys"; decode(value: string): boolean }] } }
}

export const getOrgExtraMau = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT si.extra_mau\nFROM public.orgs o\nLEFT JOIN public.stripe_info si ON si.customer_id = o.customer_id\nWHERE o.id = :orgId\n",
  params: ["orgId"],
  cardinality: "maybeOne",
  text: "SELECT si.extra_mau\nFROM public.orgs o\nLEFT JOIN public.stripe_info si ON si.customer_id = o.customer_id\nWHERE o.id = $1",
  order: ["orgId"],
  marks: [[118,120]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["extra_mau","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "extra_mau": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/get_org_extra_mau.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getOrgExtraMau.Params, getOrgExtraMau.Row, "maybeOne", "postgres", getOrgExtraMau.QueryError> & QueryColumns<getOrgExtraMau.Row> & {
  readonly source: string;
  readonly "~standard": getOrgExtraMau.StandardQuery;
};
export declare namespace getOrgExtraMau {
  type Params = { orgId: string };
  type Row = {
    /** MAU bought on top of the plan allowance (Enterprise extra MAU subscription item). 0 when none. */
    extra_mau: bigint | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "extra_mau"; decode(value: string): bigint }] } }
}

export const getOrgRequireApikeyExpiration = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT require_apikey_expiration\nFROM public.orgs\nWHERE id = :orgId\n",
  params: ["orgId"],
  cardinality: "maybeOne",
  text: "SELECT require_apikey_expiration\nFROM public.orgs\nWHERE id = $1",
  order: ["orgId"],
  marks: [[61,63]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["require_apikey_expiration","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "require_apikey_expiration": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/get_org_require_apikey_expiration.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getOrgRequireApikeyExpiration.Params, getOrgRequireApikeyExpiration.Row, "maybeOne", "postgres", getOrgRequireApikeyExpiration.QueryError> & QueryColumns<getOrgRequireApikeyExpiration.Row> & {
  readonly source: string;
  readonly "~standard": getOrgRequireApikeyExpiration.StandardQuery;
};
export declare namespace getOrgRequireApikeyExpiration {
  type Params = { orgId: string };
  type Row = {
    /** When true, API keys used with this organization must have an expiration date set. */
    require_apikey_expiration: boolean;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "require_apikey_expiration"; decode(value: string): boolean }] } }
}

export const getPlanByName = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.plans\nWHERE name = :planName\n",
  params: ["planName"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT *\nFROM public.plans\nWHERE name = $1",
  order: ["planName"],
  marks: [[40,42]],
  inputs: {"planName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["created_at","timestamptz"],["updated_at","timestamptz"],["name","text"],["description","text"],["price_m","int8"],["price_y","int8"],["stripe_id","text"],["id","text"],["price_m_id","text"],["price_y_id","text"],["storage","int8"],["bandwidth","int8"],["mau","int8"],["market_desc","text"],["build_time_unit","int8"],["credit_id","text"],["native_build_concurrency","int"],["stripe_id_us","text"],["price_m_id_us","text"],["price_y_id_us","text"],["credit_id_us","text"],["alt_price_m_ids","text[]"],["alt_price_y_ids","text[]"],["regional_price_ids","json"],["native_build_queue_priority","int"],["observe_events","int8"],["price_amounts","json"],["terminal_time_unit","int8"],["terminal_concurrency","int"],["terminal_max_session_minutes","int"]],
  readers: { int: reylo.readNumber, int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "created_at": v[0], "updated_at": v[1], "name": v[2], "description": v[3], "price_m": v[4], "price_y": v[5], "stripe_id": v[6], "id": v[7], "price_m_id": v[8], "price_y_id": v[9], "storage": v[10], "bandwidth": v[11], "mau": v[12], "market_desc": v[13], "build_time_unit": v[14], "credit_id": v[15], "native_build_concurrency": v[16], "stripe_id_us": v[17], "price_m_id_us": v[18], "price_y_id_us": v[19], "credit_id_us": v[20], "alt_price_m_ids": v[21], "alt_price_y_ids": v[22], "regional_price_ids": v[23], "native_build_queue_priority": v[24], "observe_events": v[25], "price_amounts": v[26], "terminal_time_unit": v[27], "terminal_concurrency": v[28], "terminal_max_session_minutes": v[29] }),
  dimensions: reylo.arrayDimensions,
  key: ["stripe_id"],
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/get_plan_by_name.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getPlanByName.Params, getPlanByName.Row, "many", "postgres", getPlanByName.QueryError> & QueryColumns<getPlanByName.Row> & {
  readonly source: string;
  readonly "~standard": getPlanByName.StandardQuery;
};
export declare namespace getPlanByName {
  type Params = { planName: string };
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

export const getPlanUsageAndFit = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.get_plan_usage_and_fit(orgid => :orgId::uuid)\n",
  params: ["orgId"],
  cardinality: "many",
  text: "SELECT *\nFROM public.get_plan_usage_and_fit(orgid => $1::uuid)",
  order: ["orgId"],
  marks: [[53,55]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["is_good_plan","bool"],["total_percent","float"],["mau_percent","float"],["bandwidth_percent","float"],["storage_percent","float"],["build_time_percent","float"]],
  readers: { bool: reylo.readBool, float: reylo.readNumber },
  row: (v) => ({ "is_good_plan": v[0], "total_percent": v[1], "mau_percent": v[2], "bandwidth_percent": v[3], "storage_percent": v[4], "build_time_percent": v[5] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/get_plan_usage_and_fit.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getPlanUsageAndFit.Params, getPlanUsageAndFit.Row, "many", "postgres", getPlanUsageAndFit.QueryError> & QueryColumns<getPlanUsageAndFit.Row> & {
  readonly source: string;
  readonly "~standard": getPlanUsageAndFit.StandardQuery;
};
export declare namespace getPlanUsageAndFit {
  type Params = { orgId: string };
  type Row = { is_good_plan: boolean | null; total_percent: number | null; mau_percent: number | null; bandwidth_percent: number | null; storage_percent: number | null; build_time_percent: number | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "is_good_plan"; decode(value: string): boolean }, { readonly name: "total_percent"; decode(value: string): number }, { readonly name: "mau_percent"; decode(value: string): number }, { readonly name: "bandwidth_percent"; decode(value: string): number }, { readonly name: "storage_percent"; decode(value: string): number }, { readonly name: "build_time_percent"; decode(value: string): number }] } }
}

export const getPlanUsageAndFitUncached = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.get_plan_usage_and_fit_uncached(orgid => :orgId::uuid)\n",
  params: ["orgId"],
  cardinality: "many",
  text: "SELECT *\nFROM public.get_plan_usage_and_fit_uncached(orgid => $1::uuid)",
  order: ["orgId"],
  marks: [[62,64]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["is_good_plan","bool"],["total_percent","float"],["mau_percent","float"],["bandwidth_percent","float"],["storage_percent","float"],["build_time_percent","float"]],
  readers: { bool: reylo.readBool, float: reylo.readNumber },
  row: (v) => ({ "is_good_plan": v[0], "total_percent": v[1], "mau_percent": v[2], "bandwidth_percent": v[3], "storage_percent": v[4], "build_time_percent": v[5] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/get_plan_usage_and_fit_uncached.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getPlanUsageAndFitUncached.Params, getPlanUsageAndFitUncached.Row, "many", "postgres", getPlanUsageAndFitUncached.QueryError> & QueryColumns<getPlanUsageAndFitUncached.Row> & {
  readonly source: string;
  readonly "~standard": getPlanUsageAndFitUncached.StandardQuery;
};
export declare namespace getPlanUsageAndFitUncached {
  type Params = { orgId: string };
  type Row = { is_good_plan: boolean | null; total_percent: number | null; mau_percent: number | null; bandwidth_percent: number | null; storage_percent: number | null; build_time_percent: number | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "is_good_plan"; decode(value: string): boolean }, { readonly name: "total_percent"; decode(value: string): number }, { readonly name: "mau_percent"; decode(value: string): number }, { readonly name: "bandwidth_percent"; decode(value: string): number }, { readonly name: "storage_percent"; decode(value: string): number }, { readonly name: "build_time_percent"; decode(value: string): number }] } }
}

export const getPlanUsagePercentDetailed = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.get_plan_usage_percent_detailed(orgid => :orgId::uuid)\n",
  params: ["orgId"],
  cardinality: "many",
  text: "SELECT *\nFROM public.get_plan_usage_percent_detailed(orgid => $1::uuid)",
  order: ["orgId"],
  marks: [[62,64]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["total_percent","float"],["mau_percent","float"],["bandwidth_percent","float"],["storage_percent","float"],["build_time_percent","float"]],
  readers: { float: reylo.readNumber },
  row: (v) => ({ "total_percent": v[0], "mau_percent": v[1], "bandwidth_percent": v[2], "storage_percent": v[3], "build_time_percent": v[4] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/get_plan_usage_percent_detailed.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getPlanUsagePercentDetailed.Params, getPlanUsagePercentDetailed.Row, "many", "postgres", getPlanUsagePercentDetailed.QueryError> & QueryColumns<getPlanUsagePercentDetailed.Row> & {
  readonly source: string;
  readonly "~standard": getPlanUsagePercentDetailed.StandardQuery;
};
export declare namespace getPlanUsagePercentDetailed {
  type Params = { orgId: string };
  type Row = { total_percent: number | null; mau_percent: number | null; bandwidth_percent: number | null; storage_percent: number | null; build_time_percent: number | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "total_percent"; decode(value: string): number }, { readonly name: "mau_percent"; decode(value: string): number }, { readonly name: "bandwidth_percent"; decode(value: string): number }, { readonly name: "storage_percent"; decode(value: string): number }, { readonly name: "build_time_percent"; decode(value: string): number }] } }
}

export const getReplicaLag = /*#__PURE__*/ reylo.definePostgresQuery({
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
  outer: {},
  source: "supabase/functions/_backend/utils/queries/pg/get_replica_lag.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getReplicaLag.Params, getReplicaLag.Row, "one", "postgres", getReplicaLag.QueryError> & QueryColumns<getReplicaLag.Row> & {
  readonly source: string;
  readonly "~standard": getReplicaLag.StandardQuery;
};
export declare namespace getReplicaLag {
  type Params = Record<string, never>;
  type Row = { upstream_lag_seconds: number | null; primary_commit_lag_seconds: string | null };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "upstream_lag_seconds"; decode(value: string): number }, { readonly name: "primary_commit_lag_seconds"; decode(value: string): string }] } }
}

export const getSecurityUpdatesOptInSummary = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH opted_users AS (\n  SELECT u.id\n  FROM public.users u\n  WHERE u.email_preferences @> '{\"security_updates\": true}'::jsonb\n),\nopted_orgs AS (\n  SELECT DISTINCT ou.org_id\n  FROM public.org_users ou\n  INNER JOIN opted_users oui ON oui.id = ou.user_id\n)\nSELECT\n  (SELECT COUNT(*)::int FROM opted_users) AS users_opted_in,\n  (SELECT COUNT(*)::int FROM opted_orgs) AS orgs_opted_in,\n  (\n    SELECT COUNT(*)::int\n    FROM public.apps a\n    WHERE a.owner_org IN (SELECT org_id FROM opted_orgs)\n  ) AS apps_in_opted_in_orgs\n",
  params: [],
  cardinality: "one",
  text: "WITH opted_users AS (\n  SELECT u.id\n  FROM public.users u\n  WHERE u.email_preferences @> '{\"security_updates\": true}'::jsonb\n),\nopted_orgs AS (\n  SELECT DISTINCT ou.org_id\n  FROM public.org_users ou\n  INNER JOIN opted_users oui ON oui.id = ou.user_id\n)\nSELECT\n  (SELECT COUNT(*)::int FROM opted_users) AS users_opted_in,\n  (SELECT COUNT(*)::int FROM opted_orgs) AS orgs_opted_in,\n  (\n    SELECT COUNT(*)::int\n    FROM public.apps a\n    WHERE a.owner_org IN (SELECT org_id FROM opted_orgs)\n  ) AS apps_in_opted_in_orgs",
  order: [],
  marks: [],
  inputs: {},
  columns: [["users_opted_in","int"],["orgs_opted_in","int"],["apps_in_opted_in_orgs","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "users_opted_in": v[0], "orgs_opted_in": v[1], "apps_in_opted_in_orgs": v[2] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/security_advisory_admin_tracking/get_security_updates_opt_in_summary.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getSecurityUpdatesOptInSummary.Params, getSecurityUpdatesOptInSummary.Row, "one", "postgres", getSecurityUpdatesOptInSummary.QueryError> & QueryColumns<getSecurityUpdatesOptInSummary.Row> & {
  readonly source: string;
  readonly "~standard": getSecurityUpdatesOptInSummary.StandardQuery;
};
export declare namespace getSecurityUpdatesOptInSummary {
  type Params = Record<string, never>;
  type Row = { users_opted_in: number; orgs_opted_in: number; apps_in_opted_in_orgs: number };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "users_opted_in"; decode(value: string): number }, { readonly name: "orgs_opted_in"; decode(value: string): number }, { readonly name: "apps_in_opted_in_orgs"; decode(value: string): number }] } }
}

export const getStripeInfoByCustomerId = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.stripe_info\nWHERE customer_id = :customerId\n",
  params: ["customerId"],
  cardinality: "maybeOne",
  text: "SELECT *\nFROM public.stripe_info\nWHERE customer_id = $1",
  order: ["customerId"],
  marks: [[53,55]],
  inputs: {"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["created_at","timestamptz"],["updated_at","timestamptz"],["subscription_id","text"],["customer_id","text"],["status","text"],["product_id","text"],["trial_at","timestamptz"],["price_id","text"],["is_good_plan","bool"],["plan_usage","int8"],["subscription_anchor_start","timestamptz"],["subscription_anchor_end","timestamptz"],["canceled_at","timestamptz"],["mau_exceeded","bool"],["storage_exceeded","bool"],["bandwidth_exceeded","bool"],["id","int"],["plan_calculated_at","timestamptz"],["build_time_exceeded","bool"],["upgraded_at","timestamptz"],["paid_at","timestamptz"],["customer_country","text"],["last_stripe_event_at","timestamptz"],["past_due_at","timestamptz"],["churn_reason","text"],["is_above_plan","bool"],["extra_mau","int8"],["billing_account","text"],["billing_address","json"],["billing_currency","text"],["terminal_time_exceeded","bool"],["dunning_emails","text[]"]],
  readers: { bool: reylo.readBool, int: reylo.readNumber, int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "created_at": v[0], "updated_at": v[1], "subscription_id": v[2], "customer_id": v[3], "status": v[4], "product_id": v[5], "trial_at": v[6], "price_id": v[7], "is_good_plan": v[8], "plan_usage": v[9], "subscription_anchor_start": v[10], "subscription_anchor_end": v[11], "canceled_at": v[12], "mau_exceeded": v[13], "storage_exceeded": v[14], "bandwidth_exceeded": v[15], "id": v[16], "plan_calculated_at": v[17], "build_time_exceeded": v[18], "upgraded_at": v[19], "paid_at": v[20], "customer_country": v[21], "last_stripe_event_at": v[22], "past_due_at": v[23], "churn_reason": v[24], "is_above_plan": v[25], "extra_mau": v[26], "billing_account": v[27], "billing_address": v[28], "billing_currency": v[29], "terminal_time_exceeded": v[30], "dunning_emails": v[31] }),
  dimensions: reylo.arrayDimensions,
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/get_stripe_info_by_customer_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getStripeInfoByCustomerId.Params, getStripeInfoByCustomerId.Row, "maybeOne", "postgres", getStripeInfoByCustomerId.QueryError> & QueryColumns<getStripeInfoByCustomerId.Row> & {
  readonly source: string;
  readonly "~standard": getStripeInfoByCustomerId.StandardQuery;
};
export declare namespace getStripeInfoByCustomerId {
  type Params = { customerId: string };
  type Row = {
    created_at: string;
    updated_at: string;
    subscription_id: string | null;
    customer_id: string;
    status: "created" | "succeeded" | "updated" | "failed" | "deleted" | "canceled" | null;
    product_id: string;
    trial_at: string;
    price_id: string | null;
    is_good_plan: boolean | null;
    plan_usage: bigint | null;
    subscription_anchor_start: string;
    subscription_anchor_end: string;
    canceled_at: string | null;
    mau_exceeded: boolean | null;
    storage_exceeded: boolean | null;
    bandwidth_exceeded: boolean | null;
    id: number;
    /** Deprecated compatibility column. Current plan calculation state is stored on org_stats_refresh_state. */
    plan_calculated_at: string | null;
    /** Organization exceeded build time limit */
    build_time_exceeded: boolean | null;
    /** Timestamp of last paid plan upgrade for the org */
    upgraded_at: string | null;
    /** Timestamp when the org first became a paying customer */
    paid_at: string | null;
    /** Latest ISO 3166-1 alpha-2 billing country code synced from the Stripe customer profile. */
    customer_country: string | null;
    /** Timestamp of the most recent Stripe event applied to this row, used for webhook ordering checks. */
    last_stripe_event_at: string | null;
    /** Timestamp when the subscription entered the current Stripe past_due state. */
    past_due_at: string | null;
    /** Internal churn reason captured when a subscription cancels because an unresolved past_due state was not fixed. */
    churn_reason: string | null;
    /** Raw plan-fit result before usage credits are applied; null until the next plan-status refresh. */
    is_above_plan: boolean | null;
    /** MAU bought on top of the plan allowance (Enterprise extra MAU subscription item). 0 when none. */
    extra_mau: bigint;
    /** Stripe account: ee (Capgo OÜ legacy) or us (CodepushGo LLC). */
    billing_account: "ee" | "us";
    /** Current Stripe customer billing address, synchronized on billing edits and customer webhooks. */
    billing_address: Json;
    /** Selected billing currency, or Stripe default when unset. Active subscriptions keep their existing currency until they end. */
    billing_currency: string | null;
    /** Cloud terminal minutes are past the plan and usage credits did not cover them. Blocks new terminal sessions only; it does not affect is_good_plan. */
    terminal_time_exceeded: boolean | null;
    /** Normalized lowercase email addresses sent org:failed_payment for this customer; cleared after org:charge_succeeded is accepted for them. */
    dunning_emails: (string | null)[];
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "subscription_id"; decode(value: string): string }, { readonly name: "customer_id"; decode(value: string): string }, { readonly name: "status"; decode(value: string): "created" | "succeeded" | "updated" | "failed" | "deleted" | "canceled" }, { readonly name: "product_id"; decode(value: string): string }, { readonly name: "trial_at"; decode(value: string): string }, { readonly name: "price_id"; decode(value: string): string }, { readonly name: "is_good_plan"; decode(value: string): boolean }, { readonly name: "plan_usage"; decode(value: string): bigint }, { readonly name: "subscription_anchor_start"; decode(value: string): string }, { readonly name: "subscription_anchor_end"; decode(value: string): string }, { readonly name: "canceled_at"; decode(value: string): string }, { readonly name: "mau_exceeded"; decode(value: string): boolean }, { readonly name: "storage_exceeded"; decode(value: string): boolean }, { readonly name: "bandwidth_exceeded"; decode(value: string): boolean }, { readonly name: "id"; decode(value: string): number }, { readonly name: "plan_calculated_at"; decode(value: string): string }, { readonly name: "build_time_exceeded"; decode(value: string): boolean }, { readonly name: "upgraded_at"; decode(value: string): string }, { readonly name: "paid_at"; decode(value: string): string }, { readonly name: "customer_country"; decode(value: string): string }, { readonly name: "last_stripe_event_at"; decode(value: string): string }, { readonly name: "past_due_at"; decode(value: string): string }, { readonly name: "churn_reason"; decode(value: string): string }, { readonly name: "is_above_plan"; decode(value: string): boolean }, { readonly name: "extra_mau"; decode(value: string): bigint }, { readonly name: "billing_account"; decode(value: string): "ee" | "us" }, { readonly name: "billing_address"; decode(value: string): Json }, { readonly name: "billing_currency"; decode(value: string): string }, { readonly name: "terminal_time_exceeded"; decode(value: string): boolean }, { readonly name: "dunning_emails"; decode(value: string): (string | null)[] }] } }
}

export const getTotalMetrics = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.get_total_metrics(org_id => :orgId::uuid)\n",
  params: ["orgId"],
  cardinality: "many",
  text: "SELECT *\nFROM public.get_total_metrics(org_id => $1::uuid)",
  order: ["orgId"],
  marks: [[49,51]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["mau","int8"],["storage","int8"],["bandwidth","int8"],["build_time_unit","int8"],["get","int8"],["fail","int8"],["install","int8"],["uninstall","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "mau": v[0], "storage": v[1], "bandwidth": v[2], "build_time_unit": v[3], "get": v[4], "fail": v[5], "install": v[6], "uninstall": v[7] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/get_total_metrics.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getTotalMetrics.Params, getTotalMetrics.Row, "many", "postgres", getTotalMetrics.QueryError> & QueryColumns<getTotalMetrics.Row> & {
  readonly source: string;
  readonly "~standard": getTotalMetrics.StandardQuery;
};
export declare namespace getTotalMetrics {
  type Params = { orgId: string };
  type Row = { mau: bigint | null; storage: bigint | null; bandwidth: bigint | null; build_time_unit: bigint | null; get: bigint | null; fail: bigint | null; install: bigint | null; uninstall: bigint | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "mau"; decode(value: string): bigint }, { readonly name: "storage"; decode(value: string): bigint }, { readonly name: "bandwidth"; decode(value: string): bigint }, { readonly name: "build_time_unit"; decode(value: string): bigint }, { readonly name: "get"; decode(value: string): bigint }, { readonly name: "fail"; decode(value: string): bigint }, { readonly name: "install"; decode(value: string): bigint }, { readonly name: "uninstall"; decode(value: string): bigint }] } }
}

export const getUserEmailById = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT email\nFROM public.users\nWHERE id = :userId\nLIMIT 1\n",
  params: ["userId"],
  cardinality: "maybeOne",
  text: "SELECT email\nFROM public.users\nWHERE id = $1\nLIMIT 1",
  order: ["userId"],
  marks: [[42,44]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["email","text"]],
  row: (v) => ({ "email": v[0] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/utils/queries/build_tracking/get_user_email_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getUserEmailById.Params, getUserEmailById.Row, "maybeOne", "postgres", getUserEmailById.QueryError> & QueryColumns<getUserEmailById.Row> & {
  readonly source: string;
  readonly "~standard": getUserEmailById.StandardQuery;
};
export declare namespace getUserEmailById {
  type Params = { userId: string };
  type Row = { email: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "email"; decode(value: string): string }] } }
}

export const getUserIdFromApikey = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.get_user_id(:apikey) AS get_user_id\n",
  params: ["apikey"],
  cardinality: "one",
  text: "SELECT public.get_user_id($1) AS get_user_id",
  order: ["apikey"],
  marks: [[26,28]],
  inputs: {"apikey":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["get_user_id","text"]],
  row: (v) => ({ "get_user_id": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/pg_files/get_user_id_from_apikey.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getUserIdFromApikey.Params, getUserIdFromApikey.Row, "one", "postgres", getUserIdFromApikey.QueryError> & QueryColumns<getUserIdFromApikey.Row> & {
  readonly source: string;
  readonly "~standard": getUserIdFromApikey.StandardQuery;
};
export declare namespace getUserIdFromApikey {
  type Params = { apikey: string };
  type Row = { get_user_id: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "get_user_id"; decode(value: string): string }] } }
}

export const getVersionManifestRows = /*#__PURE__*/ reylo.definePostgresQuery({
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
  outer: {"order":true},
  source: "supabase/functions/_backend/utils/queries/pg/get_version_manifest_rows.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getVersionManifestRows.Params, getVersionManifestRows.Row, "many", "postgres", getVersionManifestRows.QueryError> & QueryColumns<getVersionManifestRows.Row> & {
  readonly source: string;
  readonly "~standard": getVersionManifestRows.StandardQuery;
};
export declare namespace getVersionManifestRows {
  type Params = { versionId: number | bigint | string };
  type Row = { file_name: string; file_hash: string; s3_path: string | null; expected: number };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "file_name"; decode(value: string): string }, { readonly name: "file_hash"; decode(value: string): string }, { readonly name: "s3_path"; decode(value: string): string }, { readonly name: "expected"; decode(value: string): number }] } }
}

export const getWebhookDeliveryAttemptCount = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT attempt_count\nFROM public.webhook_deliveries\nWHERE id = :deliveryId\nLIMIT 1\n",
  params: ["deliveryId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT attempt_count\nFROM public.webhook_deliveries\nWHERE id = $1\nLIMIT 1",
  order: ["deliveryId"],
  marks: [[63,65]],
  inputs: {"deliveryId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["attempt_count","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "attempt_count": v[0] }),
  outer: {"limit":true},
  source: "supabase/functions/_backend/utils/queries/webhook/get_webhook_delivery_attempt_count.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getWebhookDeliveryAttemptCount.Params, getWebhookDeliveryAttemptCount.Row, "maybeOne", "postgres", getWebhookDeliveryAttemptCount.QueryError> & QueryColumns<getWebhookDeliveryAttemptCount.Row> & {
  readonly source: string;
  readonly "~standard": getWebhookDeliveryAttemptCount.StandardQuery;
};
export declare namespace getWebhookDeliveryAttemptCount {
  type Params = { deliveryId: string };
  type Row = { attempt_count: number };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "attempt_count"; decode(value: string): number }] } }
}

export const getWebhookDeliveryById = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.webhook_deliveries\nWHERE id = :deliveryId\n",
  params: ["deliveryId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT *\nFROM public.webhook_deliveries\nWHERE id = $1",
  order: ["deliveryId"],
  marks: [[51,53]],
  inputs: {"deliveryId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["webhook_id","text"],["org_id","text"],["audit_log_id","int8"],["event_type","text"],["status","text"],["request_payload","json"],["response_status","int"],["response_body","text"],["response_headers","json"],["attempt_count","int"],["max_attempts","int"],["next_retry_at","timestamptz"],["created_at","timestamptz"],["completed_at","timestamptz"],["duration_ms","int"],["delivery_version","text"]],
  readers: { int: reylo.readNumber, int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "webhook_id": v[1], "org_id": v[2], "audit_log_id": v[3], "event_type": v[4], "status": v[5], "request_payload": v[6], "response_status": v[7], "response_body": v[8], "response_headers": v[9], "attempt_count": v[10], "max_attempts": v[11], "next_retry_at": v[12], "created_at": v[13], "completed_at": v[14], "duration_ms": v[15], "delivery_version": v[16] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/webhook/get_webhook_delivery_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getWebhookDeliveryById.Params, getWebhookDeliveryById.Row, "maybeOne", "postgres", getWebhookDeliveryById.QueryError> & QueryColumns<getWebhookDeliveryById.Row> & {
  readonly source: string;
  readonly "~standard": getWebhookDeliveryById.StandardQuery;
};
export declare namespace getWebhookDeliveryById {
  type Params = { deliveryId: string };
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

export const getWebhookWithOrgEmail = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT w.*, pg_catalog.json_build_object('management_email', o.management_email) AS orgs\nFROM public.webhooks AS w\nINNER JOIN public.orgs AS o ON o.id = w.org_id\nWHERE w.id = :webhookId\n",
  params: ["webhookId"],
  cardinality: "maybeOne",
  text: "SELECT w.*, pg_catalog.json_build_object('management_email', o.management_email) AS orgs\nFROM public.webhooks AS w\nINNER JOIN public.orgs AS o ON o.id = w.org_id\nWHERE w.id = $1",
  order: ["webhookId"],
  marks: [[175,177]],
  inputs: {"webhookId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["org_id","text"],["name","text"],["url","text"],["secret","text"],["enabled","bool"],["events","text[]"],["created_at","timestamptz"],["updated_at","timestamptz"],["created_by","text"],["delivery_version","text"],["source","text"],["expires_at","timestamptz"],["mcp_event","text"],["mcp_arguments","json"],["mcp_verified_at","timestamptz"],["orgs","json"]],
  readers: { bool: reylo.readBool, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "org_id": v[1], "name": v[2], "url": v[3], "secret": v[4], "enabled": v[5], "events": v[6], "created_at": v[7], "updated_at": v[8], "created_by": v[9], "delivery_version": v[10], "source": v[11], "expires_at": v[12], "mcp_event": v[13], "mcp_arguments": v[14], "mcp_verified_at": v[15], "orgs": v[16] }),
  dimensions: reylo.arrayDimensions,
  outer: {},
  source: "supabase/functions/_backend/utils/queries/webhook/get_webhook_with_org_email.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getWebhookWithOrgEmail.Params, getWebhookWithOrgEmail.Row, "maybeOne", "postgres", getWebhookWithOrgEmail.QueryError> & QueryColumns<getWebhookWithOrgEmail.Row> & {
  readonly source: string;
  readonly "~standard": getWebhookWithOrgEmail.StandardQuery;
};
export declare namespace getWebhookWithOrgEmail {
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
    orgs: { management_email: string };
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "url"; decode(value: string): string }, { readonly name: "secret"; decode(value: string): string }, { readonly name: "enabled"; decode(value: string): boolean }, { readonly name: "events"; decode(value: string): (string | null)[] }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "created_by"; decode(value: string): string }, { readonly name: "delivery_version"; decode(value: string): string }, { readonly name: "source"; decode(value: string): "console" | "mcp" }, { readonly name: "expires_at"; decode(value: string): string }, { readonly name: "mcp_event"; decode(value: string): string }, { readonly name: "mcp_arguments"; decode(value: string): Json }, { readonly name: "mcp_verified_at"; decode(value: string): string }, { readonly name: "orgs"; decode(value: string): { management_email: string } }] } }
}

export const getWeeklyReportBatchStats = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT\n  a.app_id,\n  a.owner_org,\n  COALESCE(SUM(dv.install), 0) AS all_updates,\n  COALESCE(SUM(dv.fail), 0) AS failed_updates,\n  COALESCE(SUM(dv.get), 0) AS update_checks\nFROM public.apps a\nLEFT JOIN public.daily_version dv\n  ON dv.app_id = a.app_id AND dv.date >= :startDate::date AND dv.date < :endDate::date\nWHERE a.app_id = ANY(:appIds::text[]) AND a.owner_org IS NOT NULL\nGROUP BY a.app_id, a.owner_org\n",
  params: ["startDate","endDate","appIds"],
  cardinality: "many",
  text: "SELECT\n  a.app_id,\n  a.owner_org,\n  COALESCE(SUM(dv.install), 0) AS all_updates,\n  COALESCE(SUM(dv.fail), 0) AS failed_updates,\n  COALESCE(SUM(dv.get), 0) AS update_checks\nFROM public.apps a\nLEFT JOIN public.daily_version dv\n  ON dv.app_id = a.app_id AND dv.date >= $1::date AND dv.date < $2::date\nWHERE a.app_id = ANY($3::text[]) AND a.owner_org IS NOT NULL\nGROUP BY a.app_id, a.owner_org",
  order: ["startDate","endDate","appIds"],
  marks: [[266,268],[289,291],[319,321]],
  inputs: {"startDate":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false},"endDate":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false},"appIds":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["app_id","text"],["owner_org","text"],["all_updates","decimal"],["failed_updates","decimal"],["update_checks","decimal"]],
  row: (v) => ({ "app_id": v[0], "owner_org": v[1], "all_updates": v[2], "failed_updates": v[3], "update_checks": v[4] }),
  valueChecks: { time: reylo.timeCheck },
  key: ["app_id","owner_org"],
  outer: {},
  source: "supabase/functions/_backend/utils/queries/cron_email_stats/get_weekly_report_batch_stats.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getWeeklyReportBatchStats.Params, getWeeklyReportBatchStats.Row, "many", "postgres", getWeeklyReportBatchStats.QueryError> & QueryColumns<getWeeklyReportBatchStats.Row> & {
  readonly source: string;
  readonly "~standard": getWeeklyReportBatchStats.StandardQuery;
};
export declare namespace getWeeklyReportBatchStats {
  type Params = { startDate: string; endDate: string; appIds: string[] };
  type Row = { app_id: string; owner_org: string; all_updates: string; failed_updates: string; update_checks: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "all_updates"; decode(value: string): string }, { readonly name: "failed_updates"; decode(value: string): string }, { readonly name: "update_checks"; decode(value: string): string }] } }
}

export const getWeeklyReportStats = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT\n  COALESCE(SUM(install), 0) AS all_updates,\n  COALESCE(SUM(fail), 0) AS failed_updates,\n  COALESCE(SUM(get), 0) AS update_checks\nFROM public.daily_version\nWHERE app_id = :appId AND date >= :startDate::date AND date < :endDate::date\n",
  params: ["appId","startDate","endDate"],
  cardinality: "one",
  readOnly: true,
  text: "SELECT\n  COALESCE(SUM(install), 0) AS all_updates,\n  COALESCE(SUM(fail), 0) AS failed_updates,\n  COALESCE(SUM(get), 0) AS update_checks\nFROM public.daily_version\nWHERE app_id = $1 AND date >= $2::date AND date < $3::date",
  order: ["appId","startDate","endDate"],
  marks: [[177,179],[192,194],[212,214]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"startDate":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false},"endDate":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false}},
  columns: [["all_updates","decimal"],["failed_updates","decimal"],["update_checks","decimal"]],
  row: (v) => ({ "all_updates": v[0], "failed_updates": v[1], "update_checks": v[2] }),
  valueChecks: { time: reylo.timeCheck },
  outer: {},
  source: "supabase/functions/_backend/utils/queries/cron_email_stats/get_weekly_report_stats.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getWeeklyReportStats.Params, getWeeklyReportStats.Row, "one", "postgres", getWeeklyReportStats.QueryError> & QueryColumns<getWeeklyReportStats.Row> & {
  readonly source: string;
  readonly "~standard": getWeeklyReportStats.StandardQuery;
};
export declare namespace getWeeklyReportStats {
  type Params = { appId: string; startDate: string; endDate: string };
  type Row = { all_updates: string; failed_updates: string; update_checks: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "all_updates"; decode(value: string): string }, { readonly name: "failed_updates"; decode(value: string): string }, { readonly name: "update_checks"; decode(value: string): string }] } }
}

export const incrementAppManifestBundleCount = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.apps\nSET manifest_bundle_count = manifest_bundle_count + 1, updated_at = now()\nWHERE app_id = :appId\n",
  params: ["appId"],
  cardinality: "none",
  text: "UPDATE public.apps\nSET manifest_bundle_count = manifest_bundle_count + 1, updated_at = now()\nWHERE app_id = $1",
  order: ["appId"],
  marks: [[108,110]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/utils/queries/manifest_persist/increment_app_manifest_bundle_count.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<incrementAppManifestBundleCount.Params, incrementAppManifestBundleCount.Row, "none", "postgres", incrementAppManifestBundleCount.QueryError> & QueryColumns<incrementAppManifestBundleCount.Row> & {
  readonly source: string;
  readonly "~standard": incrementAppManifestBundleCount.StandardQuery;
};
export declare namespace incrementAppManifestBundleCount {
  type Params = { appId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const insertBandwidthUsage = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.bandwidth_usage (device_id, app_id, file_size)\nVALUES (:deviceId, :appId, :fileSize)\n",
  params: ["deviceId","appId","fileSize"],
  cardinality: "none",
  text: "INSERT INTO public.bandwidth_usage (device_id, app_id, file_size)\nVALUES ($1, $2, $3)",
  order: ["deviceId","appId","fileSize"],
  marks: [[74,76],[78,80],[82,84]],
  inputs: {"deviceId":{"type":{"kind":"string","code_points":[[1,1114111]],"size":{"max":255},"label":"varchar"},"kind":"text","nullable":false},"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"size":{"max":255},"label":"varchar"},"kind":"text","nullable":false},"fileSize":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/utils/queries/supabase/insert_bandwidth_usage.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<insertBandwidthUsage.Params, insertBandwidthUsage.Row, "none", "postgres", insertBandwidthUsage.QueryError> & QueryColumns<insertBandwidthUsage.Row> & {
  readonly source: string;
  readonly "~standard": insertBandwidthUsage.StandardQuery;
};
export declare namespace insertBandwidthUsage {
  type Params = { deviceId: string; appId: string; fileSize: number | bigint | string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "app_id" | "device_id" | "file_size" | "id" | "timestamp"; table: "bandwidth_usage" };
    "23505": { constraint: "bandwidth_usage_pkey"; table: "bandwidth_usage" };
    "23514": { table: "bandwidth_usage" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const insertDeviceUsage = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.device_usage (device_id, app_id, org_id, platform, version_build)\nVALUES (:deviceId, :appId, :orgId, :platform, :versionBuild)\n",
  params: ["deviceId","appId","orgId","platform","versionBuild"],
  cardinality: "none",
  text: "INSERT INTO public.device_usage (device_id, app_id, org_id, platform, version_build)\nVALUES ($1, $2, $3, $4, $5)",
  order: ["deviceId","appId","orgId","platform","versionBuild"],
  marks: [[93,95],[97,99],[101,103],[105,107],[109,111]],
  inputs: {"deviceId":{"type":{"kind":"string","code_points":[[1,1114111]],"size":{"max":255},"label":"varchar"},"kind":"text","nullable":false},"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"size":{"max":255},"label":"varchar"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"string","code_points":[[1,1114111]],"size":{"max":255},"label":"varchar"},"kind":"text","nullable":false},"platform":{"type":{"kind":"string","code_points":[[1,1114111]],"size":{"max":32},"label":"varchar"},"kind":"text","nullable":true},"versionBuild":{"type":{"kind":"string","code_points":[[1,1114111]],"size":{"max":70},"label":"varchar"},"kind":"text","nullable":true}},
  columns: [],
  source: "supabase/functions/_backend/utils/queries/supabase/insert_device_usage.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<insertDeviceUsage.Params, insertDeviceUsage.Row, "none", "postgres", insertDeviceUsage.QueryError> & QueryColumns<insertDeviceUsage.Row> & {
  readonly source: string;
  readonly "~standard": insertDeviceUsage.StandardQuery;
};
export declare namespace insertDeviceUsage {
  type Params = { deviceId: string; appId: string; orgId: string; platform?: string | null; versionBuild?: string | null };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "app_id" | "device_id" | "id" | "org_id" | "timestamp"; table: "device_usage" };
    "23505": { constraint: "devices_usage_pkey"; table: "device_usage" };
    "23514": { table: "device_usage" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const insertMcpSubscription = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :eventName::text AS event_name\n)\nINSERT INTO public.webhooks (\n  org_id, name, url, secret, enabled, events, delivery_version, created_by,\n  source, expires_at, mcp_event, mcp_arguments, mcp_verified_at\n)\nSELECT\n  :orgId,\n  :name,\n  :url,\n  :secret,\n  true,\n  ARRAY[input.event_name]::text[],\n  'standard',\n  :createdBy,\n  'mcp',\n  :expiresAt::timestamptz,\n  input.event_name,\n  :mcpArguments::jsonb,\n  NULL\nFROM input\nRETURNING id, xmin::text AS revision\n",
  params: ["eventName","orgId","name","url","secret","createdBy","expiresAt","mcpArguments"],
  cardinality: "one",
  text: "WITH input AS (\n  SELECT $1::text AS event_name\n)\nINSERT INTO public.webhooks (\n  org_id, name, url, secret, enabled, events, delivery_version, created_by,\n  source, expires_at, mcp_event, mcp_arguments, mcp_verified_at\n)\nSELECT\n  $2,\n  $3,\n  $4,\n  $5,\n  true,\n  ARRAY[input.event_name]::text[],\n  'standard',\n  $6,\n  'mcp',\n  $7::timestamptz,\n  input.event_name,\n  $8::jsonb,\n  NULL\nFROM input\nRETURNING id, xmin::text AS revision",
  order: ["eventName","orgId","name","url","secret","createdBy","expiresAt","mcpArguments"],
  marks: [[25,27],[231,233],[237,239],[243,245],[249,251],[312,314],[327,329],[366,368]],
  inputs: {"eventName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"name":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"url":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"secret":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"createdBy":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"expiresAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"mcpArguments":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false}},
  columns: [["id","text"],["revision","text"]],
  row: (v) => ({ "id": v[0], "revision": v[1] }),
  jsonWriter: reylo.jsonWriter,
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/utils/queries/mcp_events/insert_mcp_subscription.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<insertMcpSubscription.Params, insertMcpSubscription.Row, "one", "postgres", insertMcpSubscription.QueryError> & QueryColumns<insertMcpSubscription.Row> & {
  readonly source: string;
  readonly "~standard": insertMcpSubscription.StandardQuery;
};
export declare namespace insertMcpSubscription {
  type Params = { eventName: string; orgId: string; name: string; url: string; secret: string; createdBy: string; expiresAt: string; mcpArguments: JsonInput };
  type Row = { id: string; revision: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "revision"; decode(value: string): string }] } }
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
  source: "supabase/functions/_backend/utils/queries/notifications/insert_notification_claim.sql",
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

export const insertStatsLog = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.stats (app_id, created_at, device_id, action, version_name, metadata)\nVALUES (:appId, :createdAt::timestamptz, :deviceId, :action::public.stats_action, :versionName, :metadata::nullable(jsonb))\n",
  params: ["appId","createdAt","deviceId","action","versionName","metadata"],
  cardinality: "none",
  text: "INSERT INTO public.stats (app_id, created_at, device_id, action, version_name, metadata)\nVALUES ($1, $2::timestamptz, $3, $4::public.stats_action, $5, $6::jsonb)",
  order: ["appId","createdAt","deviceId","action","versionName","metadata"],
  marks: [[97,99],[101,103],[118,120],[122,124],[147,149],[151,153]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"size":{"max":50},"label":"varchar"},"kind":"text","nullable":false},"createdAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"deviceId":{"type":{"kind":"string","code_points":[[1,1114111]],"size":{"max":36},"label":"varchar"},"kind":"text","nullable":false},"action":{"type":{"kind":"enum","type":{"kind":"string"},"values":[{"value":"delete"},{"value":"reset"},{"value":"set"},{"value":"get"},{"value":"set_fail"},{"value":"update_fail"},{"value":"download_fail"},{"value":"windows_path_fail"},{"value":"canonical_path_fail"},{"value":"directory_path_fail"},{"value":"unzip_fail"},{"value":"low_mem_fail"},{"value":"download_10"},{"value":"download_20"},{"value":"download_30"},{"value":"download_40"},{"value":"download_50"},{"value":"download_60"},{"value":"download_70"},{"value":"download_80"},{"value":"download_90"},{"value":"download_complete"},{"value":"decrypt_fail"},{"value":"app_moved_to_foreground"},{"value":"app_moved_to_background"},{"value":"uninstall"},{"value":"needPlanUpgrade"},{"value":"missingBundle"},{"value":"noNew"},{"value":"disablePlatformIos"},{"value":"disablePlatformAndroid"},{"value":"disableAutoUpdateToMajor"},{"value":"cannotUpdateViaPrivateChannel"},{"value":"disableAutoUpdateToMinor"},{"value":"disableAutoUpdateToPatch"},{"value":"channelMisconfigured"},{"value":"disableAutoUpdateMetadata"},{"value":"disableAutoUpdateUnderNative"},{"value":"disableDevBuild"},{"value":"disableEmulator"},{"value":"cannotGetBundle"},{"value":"checksum_fail"},{"value":"NoChannelOrOverride"},{"value":"setChannel"},{"value":"getChannel"},{"value":"rateLimited"},{"value":"disableAutoUpdate"},{"value":"keyMismatch"},{"value":"ping"},{"value":"InvalidIp"},{"value":"blocked_by_server_url"},{"value":"download_manifest_start"},{"value":"download_manifest_complete"},{"value":"download_zip_start"},{"value":"download_zip_complete"},{"value":"download_manifest_file_fail"},{"value":"download_manifest_checksum_fail"},{"value":"download_manifest_brotli_fail"},{"value":"backend_refusal"},{"value":"download_0"},{"value":"disableProdBuild"},{"value":"disableDevice"},{"value":"disablePlatformElectron"},{"value":"customIdBlocked"},{"value":"app_crash"},{"value":"app_crash_native"},{"value":"app_anr"},{"value":"app_killed_low_memory"},{"value":"app_killed_excessive_resource_usage"},{"value":"app_initialization_failure"},{"value":"app_memory_warning"},{"value":"webview_javascript_error"},{"value":"webview_unhandled_rejection"},{"value":"webview_resource_error"},{"value":"webview_security_policy_violation"},{"value":"webview_unclean_restart"},{"value":"webview_render_process_gone"},{"value":"webview_content_process_terminated"},{"value":"os_version_changed"},{"value":"native_app_version_changed"},{"value":"finish_download_fail"},{"value":"checksum_required"},{"value":"manifest_path_fail"},{"value":"rate_limit_reached"},{"value":"set_next"},{"value":"insufficient_disk_space"},{"value":"app_launch_start"},{"value":"app_launch_ready"},{"value":"app_launch_timeout"},{"value":"webview_dom_content_loaded"},{"value":"webview_page_loaded"},{"value":"app_nav"},{"value":"channelPaused"},{"value":"update_check_error"}],"label":"public.stats_action"},"kind":"text","nullable":false},"versionName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"metadata":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":true}},
  columns: [],
  jsonWriter: reylo.jsonWriter,
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/utils/queries/supabase/insert_stats_log.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<insertStatsLog.Params, insertStatsLog.Row, "none", "postgres", insertStatsLog.QueryError> & QueryColumns<insertStatsLog.Row> & {
  readonly source: string;
  readonly "~standard": insertStatsLog.StandardQuery;
};
export declare namespace insertStatsLog {
  type Params = { appId: string; createdAt: string; deviceId: string; action: "delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error"; versionName: string; metadata?: JsonInput };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const insertVersionFiles = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.version_files (app_version_id, file_ids)\nSELECT :versionId::bigint, pg_catalog.array_agg(df.id ORDER BY entry.ord)\nFROM pg_catalog.jsonb_array_elements(:rows::jsonb) WITH ORDINALITY AS entry(value, ord)\nINNER JOIN public.delta_files AS df\n  ON df.entry_key = public.delta_entry_key(entry.value->>'s3_path', entry.value->>'file_name', entry.value->>'file_hash')\n",
  params: ["versionId","rows"],
  cardinality: "none",
  text: "INSERT INTO public.version_files (app_version_id, file_ids)\nSELECT $1::bigint, pg_catalog.array_agg(df.id ORDER BY entry.ord)\nFROM pg_catalog.jsonb_array_elements($2::jsonb) WITH ORDINALITY AS entry(value, ord)\nINNER JOIN public.delta_files AS df\n  ON df.entry_key = public.delta_entry_key(entry.value->>'s3_path', entry.value->>'file_name', entry.value->>'file_hash')",
  order: ["versionId","rows"],
  marks: [[67,69],[163,165]],
  inputs: {"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"rows":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false}},
  columns: [],
  jsonWriter: reylo.jsonWriter,
  source: "supabase/functions/_backend/utils/queries/manifest_persist/insert_version_files.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<insertVersionFiles.Params, insertVersionFiles.Row, "none", "postgres", insertVersionFiles.QueryError> & QueryColumns<insertVersionFiles.Row> & {
  readonly source: string;
  readonly "~standard": insertVersionFiles.StandardQuery;
};
export declare namespace insertVersionFiles {
  type Params = { versionId: number | bigint | string; rows: JsonInput };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const insertVersionUsage = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.version_usage (version_name, app_id, action, channel_name, channel_id)\nVALUES (:versionName, :appId, :action::public.version_action, :channelName::nullable(text), :channelId::nullable(int8))\n",
  params: ["versionName","appId","action","channelName","channelId"],
  cardinality: "none",
  text: "INSERT INTO public.version_usage (version_name, app_id, action, channel_name, channel_id)\nVALUES ($1, $2, $3::public.version_action, $4::text, $5::int8)",
  order: ["versionName","appId","action","channelName","channelId"],
  marks: [[98,100],[102,104],[106,108],[133,135],[143,145]],
  inputs: {"versionName":{"type":{"kind":"string","code_points":[[1,1114111]],"size":{"max":255},"label":"varchar"},"kind":"text","nullable":true},"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"size":{"max":50},"label":"varchar"},"kind":"text","nullable":false},"action":{"type":{"kind":"enum","type":{"kind":"string"},"values":[{"value":"get"},{"value":"fail"},{"value":"install"},{"value":"uninstall"}],"label":"public.version_action"},"kind":"text","nullable":false},"channelName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"channelId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":true}},
  columns: [],
  source: "supabase/functions/_backend/utils/queries/supabase/insert_version_usage.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<insertVersionUsage.Params, insertVersionUsage.Row, "none", "postgres", insertVersionUsage.QueryError> & QueryColumns<insertVersionUsage.Row> & {
  readonly source: string;
  readonly "~standard": insertVersionUsage.StandardQuery;
};
export declare namespace insertVersionUsage {
  type Params = { versionName?: string | null; appId: string; action: "get" | "fail" | "install" | "uninstall"; channelName?: string | null; channelId?: number | bigint | string | null };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "action" | "app_id" | "id" | "timestamp"; table: "version_usage" };
    "23505": { constraint: "version_usage_pkey"; table: "version_usage" };
    "23514": { table: "version_usage" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const insertWebhookDeliveriesBatch = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.webhook_deliveries (webhook_id, org_id, audit_log_id, event_type, request_payload, delivery_version, status)\nSELECT target.webhook_id, target.org_id, NULL, :eventType, :requestPayload::jsonb, :deliveryVersion, 'pending'\nFROM unnest(:webhookIds::uuid[], :orgIds::uuid[]) AS target(webhook_id, org_id)\nJOIN public.webhooks AS webhook ON webhook.id = target.webhook_id\nRETURNING id, webhook_id\n",
  params: ["eventType","requestPayload","deliveryVersion","webhookIds","orgIds"],
  cardinality: "many",
  text: "INSERT INTO public.webhook_deliveries (webhook_id, org_id, audit_log_id, event_type, request_payload, delivery_version, status)\nSELECT target.webhook_id, target.org_id, NULL, $1, $2::jsonb, $3, 'pending'\nFROM unnest($4::uuid[], $5::uuid[]) AS target(webhook_id, org_id)\nJOIN public.webhooks AS webhook ON webhook.id = target.webhook_id\nRETURNING id, webhook_id",
  order: ["eventType","requestPayload","deliveryVersion","webhookIds","orgIds"],
  marks: [[175,177],[179,181],[190,192],[216,218],[228,230]],
  inputs: {"eventType":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"requestPayload":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false},"deliveryVersion":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"webhookIds":{"type":{"kind":"array","element":{"type":{"kind":"uuid","label":"uuid"},"nullable":true},"label":"_uuid"},"kind":"text[]","nullable":false},"orgIds":{"type":{"kind":"array","element":{"type":{"kind":"uuid","label":"uuid"},"nullable":true},"label":"_uuid"},"kind":"text[]","nullable":false}},
  columns: [["id","text"],["webhook_id","text"]],
  row: (v) => ({ "id": v[0], "webhook_id": v[1] }),
  jsonWriter: reylo.jsonWriter,
  source: "supabase/functions/_backend/utils/queries/webhook/insert_webhook_deliveries_batch.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<insertWebhookDeliveriesBatch.Params, insertWebhookDeliveriesBatch.Row, "many", "postgres", insertWebhookDeliveriesBatch.QueryError> & QueryColumns<insertWebhookDeliveriesBatch.Row> & {
  readonly source: string;
  readonly "~standard": insertWebhookDeliveriesBatch.StandardQuery;
};
export declare namespace insertWebhookDeliveriesBatch {
  type Params = { eventType: string; requestPayload: JsonInput; deliveryVersion: string; webhookIds: string[]; orgIds: string[] };
  type Row = { id: string; webhook_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "webhook_id"; decode(value: string): string }] } }
}

export const insertWebhookDelivery = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.webhook_deliveries (webhook_id, org_id, audit_log_id, event_type, request_payload, delivery_version, status)\nVALUES (:webhookId, :orgId, :auditLogId::nullable(int8), :eventType, :requestPayload::jsonb, :deliveryVersion, 'pending')\nRETURNING *\n",
  params: ["webhookId","orgId","auditLogId","eventType","requestPayload","deliveryVersion"],
  cardinality: "one",
  text: "INSERT INTO public.webhook_deliveries (webhook_id, org_id, audit_log_id, event_type, request_payload, delivery_version, status)\nVALUES ($1, $2, $3::int8, $4, $5::jsonb, $6, 'pending')\nRETURNING *",
  order: ["webhookId","orgId","auditLogId","eventType","requestPayload","deliveryVersion"],
  marks: [[136,138],[140,142],[144,146],[154,156],[158,160],[169,171]],
  inputs: {"webhookId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"auditLogId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":true},"eventType":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"requestPayload":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false},"deliveryVersion":{"type":{"kind":"string","code_points":[[1,1114111]],"pattern":"^(legacy|standard)$","label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"],["webhook_id","text"],["org_id","text"],["audit_log_id","int8"],["event_type","text"],["status","text"],["request_payload","json"],["response_status","int"],["response_body","text"],["response_headers","json"],["attempt_count","int"],["max_attempts","int"],["next_retry_at","timestamptz"],["created_at","timestamptz"],["completed_at","timestamptz"],["duration_ms","int"],["delivery_version","text"]],
  readers: { int: reylo.readNumber, int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "webhook_id": v[1], "org_id": v[2], "audit_log_id": v[3], "event_type": v[4], "status": v[5], "request_payload": v[6], "response_status": v[7], "response_body": v[8], "response_headers": v[9], "attempt_count": v[10], "max_attempts": v[11], "next_retry_at": v[12], "created_at": v[13], "completed_at": v[14], "duration_ms": v[15], "delivery_version": v[16] }),
  jsonWriter: reylo.jsonWriter,
  source: "supabase/functions/_backend/utils/queries/webhook/insert_webhook_delivery.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<insertWebhookDelivery.Params, insertWebhookDelivery.Row, "one", "postgres", insertWebhookDelivery.QueryError> & QueryColumns<insertWebhookDelivery.Row> & {
  readonly source: string;
  readonly "~standard": insertWebhookDelivery.StandardQuery;
};
export declare namespace insertWebhookDelivery {
  type Params = {
    webhookId: string;
    orgId: string;
    auditLogId?: number | bigint | string | null;
    eventType: string;
    requestPayload: JsonInput;
    /** Delivery format version used for this webhook attempt. */
    deliveryVersion: string;
  };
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

export const isAllowedActionOrg = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.is_allowed_action_org(orgid => :orgId::uuid) AS result\n",
  params: ["orgId"],
  cardinality: "one",
  text: "SELECT public.is_allowed_action_org(orgid => $1::uuid) AS result",
  order: ["orgId"],
  marks: [[45,47]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["result","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "result": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/is_allowed_action_org.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<isAllowedActionOrg.Params, isAllowedActionOrg.Row, "one", "postgres", isAllowedActionOrg.QueryError> & QueryColumns<isAllowedActionOrg.Row> & {
  readonly source: string;
  readonly "~standard": isAllowedActionOrg.StandardQuery;
};
export declare namespace isAllowedActionOrg {
  type Params = { orgId: string };
  type Row = { result: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "result"; decode(value: string): boolean }] } }
}

export const isCanceledOrg = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.is_canceled_org(orgid => :orgId::uuid) AS result\n",
  params: ["orgId"],
  cardinality: "one",
  text: "SELECT public.is_canceled_org(orgid => $1::uuid) AS result",
  order: ["orgId"],
  marks: [[39,41]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["result","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "result": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/is_canceled_org.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<isCanceledOrg.Params, isCanceledOrg.Row, "one", "postgres", isCanceledOrg.QueryError> & QueryColumns<isCanceledOrg.Row> & {
  readonly source: string;
  readonly "~standard": isCanceledOrg.StandardQuery;
};
export declare namespace isCanceledOrg {
  type Params = { orgId: string };
  type Row = { result: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "result"; decode(value: string): boolean }] } }
}

export const isGoodPlanV5Org = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.is_good_plan_v5_org(orgid => :orgId::uuid) AS result\n",
  params: ["orgId"],
  cardinality: "one",
  text: "SELECT public.is_good_plan_v5_org(orgid => $1::uuid) AS result",
  order: ["orgId"],
  marks: [[43,45]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["result","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "result": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/is_good_plan_v5_org.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<isGoodPlanV5Org.Params, isGoodPlanV5Org.Row, "one", "postgres", isGoodPlanV5Org.QueryError> & QueryColumns<isGoodPlanV5Org.Row> & {
  readonly source: string;
  readonly "~standard": isGoodPlanV5Org.StandardQuery;
};
export declare namespace isGoodPlanV5Org {
  type Params = { orgId: string };
  type Row = { result: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "result"; decode(value: string): boolean }] } }
}

export const isOnboardedOrg = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.is_onboarded_org(orgid => :orgId::uuid) AS result\n",
  params: ["orgId"],
  cardinality: "one",
  text: "SELECT public.is_onboarded_org(orgid => $1::uuid) AS result",
  order: ["orgId"],
  marks: [[40,42]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["result","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "result": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/is_onboarded_org.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<isOnboardedOrg.Params, isOnboardedOrg.Row, "one", "postgres", isOnboardedOrg.QueryError> & QueryColumns<isOnboardedOrg.Row> & {
  readonly source: string;
  readonly "~standard": isOnboardedOrg.StandardQuery;
};
export declare namespace isOnboardedOrg {
  type Params = { orgId: string };
  type Row = { result: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "result"; decode(value: string): boolean }] } }
}

export const isOnboardingNeededOrg = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.is_onboarding_needed_org(orgid => :orgId::uuid) AS result\n",
  params: ["orgId"],
  cardinality: "one",
  text: "SELECT public.is_onboarding_needed_org(orgid => $1::uuid) AS result",
  order: ["orgId"],
  marks: [[48,50]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["result","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "result": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/is_onboarding_needed_org.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<isOnboardingNeededOrg.Params, isOnboardingNeededOrg.Row, "one", "postgres", isOnboardingNeededOrg.QueryError> & QueryColumns<isOnboardingNeededOrg.Row> & {
  readonly source: string;
  readonly "~standard": isOnboardingNeededOrg.StandardQuery;
};
export declare namespace isOnboardingNeededOrg {
  type Params = { orgId: string };
  type Row = { result: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "result"; decode(value: string): boolean }] } }
}

export const isPayingOrg = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.is_paying_org(orgid => :orgId::uuid) AS result\n",
  params: ["orgId"],
  cardinality: "one",
  text: "SELECT public.is_paying_org(orgid => $1::uuid) AS result",
  order: ["orgId"],
  marks: [[37,39]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["result","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "result": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/is_paying_org.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<isPayingOrg.Params, isPayingOrg.Row, "one", "postgres", isPayingOrg.QueryError> & QueryColumns<isPayingOrg.Row> & {
  readonly source: string;
  readonly "~standard": isPayingOrg.StandardQuery;
};
export declare namespace isPayingOrg {
  type Params = { orgId: string };
  type Row = { result: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "result"; decode(value: string): boolean }] } }
}

export const isTrialOrg = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.is_trial_org(orgid => :orgId::uuid) AS result\n",
  params: ["orgId"],
  cardinality: "one",
  text: "SELECT public.is_trial_org(orgid => $1::uuid) AS result",
  order: ["orgId"],
  marks: [[36,38]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["result","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "result": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/is_trial_org.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<isTrialOrg.Params, isTrialOrg.Row, "one", "postgres", isTrialOrg.QueryError> & QueryColumns<isTrialOrg.Row> & {
  readonly source: string;
  readonly "~standard": isTrialOrg.StandardQuery;
};
export declare namespace isTrialOrg {
  type Params = { orgId: string };
  type Row = { result: number | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "result"; decode(value: string): number }] } }
}

export const listAllApps = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT app_id\nFROM public.apps\n",
  params: [],
  cardinality: "many",
  text: "SELECT app_id\nFROM public.apps",
  order: [],
  marks: [],
  inputs: {},
  columns: [["app_id","text"]],
  row: (v) => ({ "app_id": v[0] }),
  key: ["app_id"],
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/list_all_apps.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listAllApps.Params, listAllApps.Row, "many", "postgres", listAllApps.QueryError> & QueryColumns<listAllApps.Row> & {
  readonly source: string;
  readonly "~standard": listAllApps.StandardQuery;
};
export declare namespace listAllApps {
  type Params = Record<string, never>;
  type Row = { app_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }] } }
}

export const listAppOwnerOrgsByIds = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT app_id, owner_org\nFROM public.apps\nWHERE app_id = ANY(:appIds::text[])\n",
  params: ["appIds"],
  cardinality: "many",
  text: "SELECT app_id, owner_org\nFROM public.apps\nWHERE app_id = ANY($1::text[])",
  order: ["appIds"],
  marks: [[61,63]],
  inputs: {"appIds":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["app_id","text"],["owner_org","text"]],
  row: (v) => ({ "app_id": v[0], "owner_org": v[1] }),
  key: ["app_id"],
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/list_app_owner_orgs_by_ids.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listAppOwnerOrgsByIds.Params, listAppOwnerOrgsByIds.Row, "many", "postgres", listAppOwnerOrgsByIds.QueryError> & QueryColumns<listAppOwnerOrgsByIds.Row> & {
  readonly source: string;
  readonly "~standard": listAppOwnerOrgsByIds.StandardQuery;
};
export declare namespace listAppOwnerOrgsByIds {
  type Params = { appIds: string[] };
  type Row = { app_id: string; owner_org: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }] } }
}

export const listAppsCreatedBefore = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT app_id\nFROM public.apps\nWHERE created_at < :createdBefore::timestamptz\n",
  params: ["createdBefore"],
  cardinality: "many",
  text: "SELECT app_id\nFROM public.apps\nWHERE created_at < $1::timestamptz",
  order: ["createdBefore"],
  marks: [[50,52]],
  inputs: {"createdBefore":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [["app_id","text"]],
  row: (v) => ({ "app_id": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  key: ["app_id"],
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/list_apps_created_before.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listAppsCreatedBefore.Params, listAppsCreatedBefore.Row, "many", "postgres", listAppsCreatedBefore.QueryError> & QueryColumns<listAppsCreatedBefore.Row> & {
  readonly source: string;
  readonly "~standard": listAppsCreatedBefore.StandardQuery;
};
export declare namespace listAppsCreatedBefore {
  type Params = { createdBefore: string };
  type Row = { app_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }] } }
}

export const listChannelDeviceOverridesForCounts = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT cd.device_id, cd.channel_id,\n  (SELECT json_build_object('name', ch.name) FROM public.channels ch WHERE ch.id = cd.channel_id) AS channels\nFROM public.channel_devices cd\nWHERE cd.app_id = :appId\nORDER BY cd.updated_at DESC\nLIMIT :scanLimit\n",
  params: ["appId","scanLimit"],
  cardinality: "many",
  text: "SELECT cd.device_id, cd.channel_id,\n  (SELECT json_build_object('name', ch.name) FROM public.channels ch WHERE ch.id = cd.channel_id) AS channels\nFROM public.channel_devices cd\nWHERE cd.app_id = $1\nORDER BY cd.updated_at DESC\nLIMIT $2",
  order: ["appId","scanLimit"],
  marks: [[195,197],[232,234]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"scanLimit":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["device_id","text"],["channel_id","int8"],["channels","json"]],
  readers: { int8: reylo.readInt8, json: reylo.readJson },
  row: (v) => ({ "device_id": v[0], "channel_id": v[1], "channels": v[2] }),
  key: ["device_id"],
  outer: {"order":true,"limit":true},
  source: "supabase/functions/_backend/utils/queries/supabase/list_channel_device_overrides_for_counts.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listChannelDeviceOverridesForCounts.Params, listChannelDeviceOverridesForCounts.Row, "many", "postgres", listChannelDeviceOverridesForCounts.QueryError> & QueryColumns<listChannelDeviceOverridesForCounts.Row> & {
  readonly source: string;
  readonly "~standard": listChannelDeviceOverridesForCounts.StandardQuery;
};
export declare namespace listChannelDeviceOverridesForCounts {
  type Params = { appId: string; scanLimit: number | bigint | string };
  type Row = { device_id: string; channel_id: bigint; channels: { name: string } | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "device_id"; decode(value: string): string }, { readonly name: "channel_id"; decode(value: string): bigint }, { readonly name: "channels"; decode(value: string): { name: string } }] } }
}

export const listChannelsByApp = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id::float8 AS id, name, ios, android, electron, public\nFROM public.channels\nWHERE app_id = :appId\n",
  params: ["appId"],
  cardinality: "many",
  text: "SELECT id::float8 AS id, name, ios, android, electron, public\nFROM public.channels\nWHERE app_id = $1",
  order: ["appId"],
  marks: [[98,100]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","float"],["name","text"],["ios","bool"],["android","bool"],["electron","bool"],["public","bool"]],
  readers: { bool: reylo.readBool, float: reylo.readNumber },
  row: (v) => ({ "id": v[0], "name": v[1], "ios": v[2], "android": v[3], "electron": v[4], "public": v[5] }),
  key: ["name"],
  outer: {},
  source: "supabase/functions/_backend/utils/queries/pg/list_channels_by_app.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listChannelsByApp.Params, listChannelsByApp.Row, "many", "postgres", listChannelsByApp.QueryError> & QueryColumns<listChannelsByApp.Row> & {
  readonly source: string;
  readonly "~standard": listChannelsByApp.StandardQuery;
};
export declare namespace listChannelsByApp {
  type Params = { appId: string };
  type Row = { id: number; name: string; ios: boolean; android: boolean; electron: boolean; public: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): number }, { readonly name: "name"; decode(value: string): string }, { readonly name: "ios"; decode(value: string): boolean }, { readonly name: "android"; decode(value: string): boolean }, { readonly name: "electron"; decode(value: string): boolean }, { readonly name: "public"; decode(value: string): boolean }] } }
}

export const listChannelsByName = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id::float8 AS id, name, ios, android, electron, public\nFROM public.channels\nWHERE app_id = :appId\n  AND name = :channelName\n",
  params: ["appId","channelName"],
  cardinality: "maybeOne",
  text: "SELECT id::float8 AS id, name, ios, android, electron, public\nFROM public.channels\nWHERE app_id = $1\n  AND name = $2",
  order: ["appId","channelName"],
  marks: [[98,100],[114,116]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"channelName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","float"],["name","text"],["ios","bool"],["android","bool"],["electron","bool"],["public","bool"]],
  readers: { bool: reylo.readBool, float: reylo.readNumber },
  row: (v) => ({ "id": v[0], "name": v[1], "ios": v[2], "android": v[3], "electron": v[4], "public": v[5] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/pg/list_channels_by_name.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listChannelsByName.Params, listChannelsByName.Row, "maybeOne", "postgres", listChannelsByName.QueryError> & QueryColumns<listChannelsByName.Row> & {
  readonly source: string;
  readonly "~standard": listChannelsByName.StandardQuery;
};
export declare namespace listChannelsByName {
  type Params = { appId: string; channelName: string };
  type Row = { id: number; name: string; ios: boolean; android: boolean; electron: boolean; public: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): number }, { readonly name: "name"; decode(value: string): string }, { readonly name: "ios"; decode(value: string): boolean }, { readonly name: "android"; decode(value: string): boolean }, { readonly name: "electron"; decode(value: string): boolean }, { readonly name: "public"; decode(value: string): boolean }] } }
}

export const listChannelsByPublic = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id::float8 AS id, name, ios, android, electron, public\nFROM public.channels\nWHERE app_id = :appId\n  AND public = :isPublic\n",
  params: ["appId","isPublic"],
  cardinality: "many",
  text: "SELECT id::float8 AS id, name, ios, android, electron, public\nFROM public.channels\nWHERE app_id = $1\n  AND public = $2",
  order: ["appId","isPublic"],
  marks: [[98,100],[116,118]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"isPublic":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false}},
  columns: [["id","float"],["name","text"],["ios","bool"],["android","bool"],["electron","bool"],["public","bool"]],
  readers: { bool: reylo.readBool, float: reylo.readNumber },
  row: (v) => ({ "id": v[0], "name": v[1], "ios": v[2], "android": v[3], "electron": v[4], "public": v[5] }),
  key: ["name"],
  outer: {},
  source: "supabase/functions/_backend/utils/queries/pg/list_channels_by_public.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listChannelsByPublic.Params, listChannelsByPublic.Row, "many", "postgres", listChannelsByPublic.QueryError> & QueryColumns<listChannelsByPublic.Row> & {
  readonly source: string;
  readonly "~standard": listChannelsByPublic.StandardQuery;
};
export declare namespace listChannelsByPublic {
  type Params = { appId: string; isPublic: boolean };
  type Row = { id: number; name: string; ios: boolean; android: boolean; electron: boolean; public: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): number }, { readonly name: "name"; decode(value: string): string }, { readonly name: "ios"; decode(value: string): boolean }, { readonly name: "android"; decode(value: string): boolean }, { readonly name: "electron"; decode(value: string): boolean }, { readonly name: "public"; decode(value: string): boolean }] } }
}

export const listCompatibleChannels = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT\n  id::float8 AS id,\n  name,\n  allow_device_self_set,\n  allow_emulator,\n  allow_device,\n  allow_dev,\n  allow_prod,\n  ios,\n  android,\n  electron,\n  public\nFROM public.channels c\nWHERE app_id = :appId\n  AND (allow_device_self_set OR public)\n  AND CASE WHEN :isEmulator::boolean THEN allow_emulator ELSE allow_device END\n  AND CASE WHEN :isProd::boolean THEN allow_prod ELSE allow_dev END\n  AND CASE :platform::text\n    WHEN 'android' THEN c.android\n    WHEN 'electron' THEN c.electron\n    ELSE c.ios\n  END\n",
  params: ["appId","isEmulator","isProd","platform"],
  cardinality: "many",
  text: "SELECT\n  id::float8 AS id,\n  name,\n  allow_device_self_set,\n  allow_emulator,\n  allow_device,\n  allow_dev,\n  allow_prod,\n  ios,\n  android,\n  electron,\n  public\nFROM public.channels c\nWHERE app_id = $1\n  AND (allow_device_self_set OR public)\n  AND CASE WHEN $2::boolean THEN allow_emulator ELSE allow_device END\n  AND CASE WHEN $3::boolean THEN allow_prod ELSE allow_dev END\n  AND CASE $4::text\n    WHEN 'android' THEN c.android\n    WHEN 'electron' THEN c.electron\n    ELSE c.ios\n  END",
  order: ["appId","isEmulator","isProd","platform"],
  marks: [[198,200],[257,259],[327,329],[385,387]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"isEmulator":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"isProd":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"platform":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","float"],["name","text"],["allow_device_self_set","bool"],["allow_emulator","bool"],["allow_device","bool"],["allow_dev","bool"],["allow_prod","bool"],["ios","bool"],["android","bool"],["electron","bool"],["public","bool"]],
  readers: { bool: reylo.readBool, float: reylo.readNumber },
  row: (v) => ({ "id": v[0], "name": v[1], "allow_device_self_set": v[2], "allow_emulator": v[3], "allow_device": v[4], "allow_dev": v[5], "allow_prod": v[6], "ios": v[7], "android": v[8], "electron": v[9], "public": v[10] }),
  key: ["name"],
  outer: {},
  source: "supabase/functions/_backend/utils/queries/pg/list_compatible_channels.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listCompatibleChannels.Params, listCompatibleChannels.Row, "many", "postgres", listCompatibleChannels.QueryError> & QueryColumns<listCompatibleChannels.Row> & {
  readonly source: string;
  readonly "~standard": listCompatibleChannels.StandardQuery;
};
export declare namespace listCompatibleChannels {
  type Params = { appId: string; isEmulator: boolean; isProd: boolean; platform: string };
  type Row = { id: number; name: string; allow_device_self_set: boolean; allow_emulator: boolean; allow_device: boolean; allow_dev: boolean; allow_prod: boolean; ios: boolean; android: boolean; electron: boolean; public: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): number }, { readonly name: "name"; decode(value: string): string }, { readonly name: "allow_device_self_set"; decode(value: string): boolean }, { readonly name: "allow_emulator"; decode(value: string): boolean }, { readonly name: "allow_device"; decode(value: string): boolean }, { readonly name: "allow_dev"; decode(value: string): boolean }, { readonly name: "allow_prod"; decode(value: string): boolean }, { readonly name: "ios"; decode(value: string): boolean }, { readonly name: "android"; decode(value: string): boolean }, { readonly name: "electron"; decode(value: string): boolean }, { readonly name: "public"; decode(value: string): boolean }] } }
}

export const listDeletedAppsAtDate = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :createdBefore::timestamptz AS created_before\n)\nSELECT d.app_id\nFROM public.deleted_apps d\nCROSS JOIN input\nWHERE (\n  d.created_at < input.created_before\n  OR d.created_at = d.deleted_at\n)\n  AND d.deleted_at >= input.created_before\nORDER BY d.app_id\nLIMIT :rowLimit OFFSET :rowOffset\n",
  params: ["createdBefore","rowLimit","rowOffset"],
  cardinality: "many",
  readOnly: true,
  text: "WITH input AS (\n  SELECT $1::timestamptz AS created_before\n)\nSELECT d.app_id\nFROM public.deleted_apps d\nCROSS JOIN input\nWHERE (\n  d.created_at < input.created_before\n  OR d.created_at = d.deleted_at\n)\n  AND d.deleted_at >= input.created_before\nORDER BY d.app_id\nLIMIT $2 OFFSET $3",
  order: ["createdBefore","rowLimit","rowOffset"],
  marks: [[25,27],[269,271],[279,281]],
  inputs: {"createdBefore":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"rowLimit":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"rowOffset":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["app_id","text"]],
  row: (v) => ({ "app_id": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  outer: {"order":true,"limit":true},
  source: "supabase/functions/_backend/utils/queries/supabase/list_deleted_apps_at_date.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listDeletedAppsAtDate.Params, listDeletedAppsAtDate.Row, "many", "postgres", listDeletedAppsAtDate.QueryError> & QueryColumns<listDeletedAppsAtDate.Row> & {
  readonly source: string;
  readonly "~standard": listDeletedAppsAtDate.StandardQuery;
};
export declare namespace listDeletedAppsAtDate {
  type Params = { createdBefore: string; rowLimit: number | bigint | string; rowOffset: number | bigint | string };
  type Row = { app_id: string };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }] } }
}

export const listDemoLogDevices = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT d.device_id,\n  CASE WHEN av.id IS NULL THEN NULL ELSE pg_catalog.json_build_object('name', av.name) END AS version\nFROM public.devices AS d\nLEFT JOIN public.app_versions AS av ON av.id = d.version\nWHERE d.app_id = :appId\nLIMIT 10\n",
  params: ["appId"],
  cardinality: "many",
  text: "SELECT d.device_id,\n  CASE WHEN av.id IS NULL THEN NULL ELSE pg_catalog.json_build_object('name', av.name) END AS version\nFROM public.devices AS d\nLEFT JOIN public.app_versions AS av ON av.id = d.version\nWHERE d.app_id = $1\nLIMIT 10",
  order: ["appId"],
  marks: [[221,223]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["device_id","text"],["version","json"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "device_id": v[0], "version": v[1] }),
  key: ["device_id"],
  outer: {"limit":true},
  source: "supabase/functions/_backend/utils/queries/stats/list_demo_log_devices.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listDemoLogDevices.Params, listDemoLogDevices.Row, "many", "postgres", listDemoLogDevices.QueryError> & QueryColumns<listDemoLogDevices.Row> & {
  readonly source: string;
  readonly "~standard": listDemoLogDevices.StandardQuery;
};
export declare namespace listDemoLogDevices {
  type Params = { appId: string };
  type Row = { device_id: string; version: { name: string | null } | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "device_id"; decode(value: string): string }, { readonly name: "version"; decode(value: string): { name: string | null } }] } }
}

export const listDeniedChannelIdsForPermission = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT\n    :permission::text AS permission_key,\n    :userId::uuid AS user_id,\n    :appId::text AS app_id,\n    :apikey::nullable(text) AS apikey\n)\nSELECT ch.id\nFROM (\n  SELECT\n    a.app_id,\n    public.rbac_check_permission_direct(\n      input.permission_key,\n      input.user_id,\n      a.owner_org,\n      a.app_id,\n      NULL::bigint,\n      input.apikey\n    ) AS allowed\n  FROM public.apps a\n  CROSS JOIN input\n  WHERE a.app_id = input.app_id\n  OFFSET 0\n) AS app_level\nCROSS JOIN input\nINNER JOIN public.channels ch ON ch.app_id = app_level.app_id\nWHERE CASE\n  WHEN EXISTS (\n    SELECT 1\n    FROM public.channel_permission_overrides o\n    WHERE o.channel_id = ch.id\n      AND o.permission_key = input.permission_key\n  ) OR EXISTS (\n    SELECT 1\n    FROM public.role_bindings rb\n    WHERE rb.scope_type = public.rbac_scope_channel()\n      AND rb.channel_id = ch.rbac_id\n  ) THEN NOT public.rbac_check_permission_direct(\n    input.permission_key,\n    input.user_id,\n    ch.owner_org,\n    ch.app_id,\n    ch.id,\n    input.apikey\n  )\n  ELSE NOT app_level.allowed\nEND\n",
  params: ["permission","userId","appId","apikey"],
  cardinality: "many",
  text: "WITH input AS (\n  SELECT\n    $1::text AS permission_key,\n    $2::uuid AS user_id,\n    $3::text AS app_id,\n    $4::text AS apikey\n)\nSELECT ch.id\nFROM (\n  SELECT\n    a.app_id,\n    public.rbac_check_permission_direct(\n      input.permission_key,\n      input.user_id,\n      a.owner_org,\n      a.app_id,\n      NULL::bigint,\n      input.apikey\n    ) AS allowed\n  FROM public.apps a\n  CROSS JOIN input\n  WHERE a.app_id = input.app_id\n  OFFSET 0\n) AS app_level\nCROSS JOIN input\nINNER JOIN public.channels ch ON ch.app_id = app_level.app_id\nWHERE CASE\n  WHEN EXISTS (\n    SELECT 1\n    FROM public.channel_permission_overrides o\n    WHERE o.channel_id = ch.id\n      AND o.permission_key = input.permission_key\n  ) OR EXISTS (\n    SELECT 1\n    FROM public.role_bindings rb\n    WHERE rb.scope_type = public.rbac_scope_channel()\n      AND rb.channel_id = ch.rbac_id\n  ) THEN NOT public.rbac_check_permission_direct(\n    input.permission_key,\n    input.user_id,\n    ch.owner_org,\n    ch.app_id,\n    ch.id,\n    input.apikey\n  )\n  ELSE NOT app_level.allowed\nEND",
  order: ["permission","userId","appId","apikey"],
  marks: [[29,31],[61,63],[86,88],[110,112]],
  inputs: {"permission":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"apikey":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true}},
  columns: [["id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0] }),
  key: ["id"],
  outer: {},
  source: "supabase/functions/_backend/utils/queries/rbac/list_denied_channel_ids_for_permission.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listDeniedChannelIdsForPermission.Params, listDeniedChannelIdsForPermission.Row, "many", "postgres", listDeniedChannelIdsForPermission.QueryError> & QueryColumns<listDeniedChannelIdsForPermission.Row> & {
  readonly source: string;
  readonly "~standard": listDeniedChannelIdsForPermission.StandardQuery;
};
export declare namespace listDeniedChannelIdsForPermission {
  type Params = { permission: string; userId: string; appId: string; apikey?: string | null };
  type Row = { id: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }] } }
}

export const listDeviceVersionsByApp = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT device_id, version_name\nFROM public.devices\nWHERE app_id = :appId\n",
  params: ["appId"],
  cardinality: "many",
  text: "SELECT device_id, version_name\nFROM public.devices\nWHERE app_id = $1",
  order: ["appId"],
  marks: [[66,68]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["device_id","text"],["version_name","text"]],
  row: (v) => ({ "device_id": v[0], "version_name": v[1] }),
  key: ["device_id"],
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/list_device_versions_by_app.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listDeviceVersionsByApp.Params, listDeviceVersionsByApp.Row, "many", "postgres", listDeviceVersionsByApp.QueryError> & QueryColumns<listDeviceVersionsByApp.Row> & {
  readonly source: string;
  readonly "~standard": listDeviceVersionsByApp.StandardQuery;
};
export declare namespace listDeviceVersionsByApp {
  type Params = { appId: string };
  type Row = { device_id: string; version_name: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "device_id"; decode(value: string): string }, { readonly name: "version_name"; decode(value: string): string }] } }
}

export const listDeviceVersionsByChannel = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT device_id, version_name\nFROM public.devices\nWHERE app_id = :appId AND default_channel = :channelName\n",
  params: ["appId","channelName"],
  cardinality: "many",
  text: "SELECT device_id, version_name\nFROM public.devices\nWHERE app_id = $1 AND default_channel = $2",
  order: ["appId","channelName"],
  marks: [[66,68],[91,93]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"channelName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["device_id","text"],["version_name","text"]],
  row: (v) => ({ "device_id": v[0], "version_name": v[1] }),
  key: ["device_id"],
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/list_device_versions_by_channel.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listDeviceVersionsByChannel.Params, listDeviceVersionsByChannel.Row, "many", "postgres", listDeviceVersionsByChannel.QueryError> & QueryColumns<listDeviceVersionsByChannel.Row> & {
  readonly source: string;
  readonly "~standard": listDeviceVersionsByChannel.StandardQuery;
};
export declare namespace listDeviceVersionsByChannel {
  type Params = { appId: string; channelName: string };
  type Row = { device_id: string; version_name: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "device_id"; decode(value: string): string }, { readonly name: "version_name"; decode(value: string): string }] } }
}

export const listDeviceVersionsByDeviceIds = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT device_id, version_name\nFROM public.devices\nWHERE app_id = :appId AND device_id = ANY(:deviceIds::text[])\n",
  params: ["appId","deviceIds"],
  cardinality: "many",
  text: "SELECT device_id, version_name\nFROM public.devices\nWHERE app_id = $1 AND device_id = ANY($2::text[])",
  order: ["appId","deviceIds"],
  marks: [[66,68],[89,91]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"deviceIds":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["device_id","text"],["version_name","text"]],
  row: (v) => ({ "device_id": v[0], "version_name": v[1] }),
  key: ["device_id"],
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/list_device_versions_by_device_ids.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listDeviceVersionsByDeviceIds.Params, listDeviceVersionsByDeviceIds.Row, "many", "postgres", listDeviceVersionsByDeviceIds.QueryError> & QueryColumns<listDeviceVersionsByDeviceIds.Row> & {
  readonly source: string;
  readonly "~standard": listDeviceVersionsByDeviceIds.StandardQuery;
};
export declare namespace listDeviceVersionsByDeviceIds {
  type Params = { appId: string; deviceIds: string[] };
  type Row = { device_id: string; version_name: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "device_id"; decode(value: string): string }, { readonly name: "version_name"; decode(value: string): string }] } }
}

export const listDeviceVersionsForDefaultPlatforms = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT device_id, version_name\nFROM public.devices\nWHERE app_id = :appId\n  AND (default_channel IS NULL OR default_channel = '')\n  AND platform::text = ANY(:platforms::text[])\n",
  params: ["appId","platforms"],
  cardinality: "many",
  text: "SELECT device_id, version_name\nFROM public.devices\nWHERE app_id = $1\n  AND (default_channel IS NULL OR default_channel = '')\n  AND platform::text = ANY($2::text[])",
  order: ["appId","platforms"],
  marks: [[66,68],[152,154]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"platforms":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["device_id","text"],["version_name","text"]],
  row: (v) => ({ "device_id": v[0], "version_name": v[1] }),
  key: ["device_id"],
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/list_device_versions_for_default_platforms.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listDeviceVersionsForDefaultPlatforms.Params, listDeviceVersionsForDefaultPlatforms.Row, "many", "postgres", listDeviceVersionsForDefaultPlatforms.QueryError> & QueryColumns<listDeviceVersionsForDefaultPlatforms.Row> & {
  readonly source: string;
  readonly "~standard": listDeviceVersionsForDefaultPlatforms.StandardQuery;
};
export declare namespace listDeviceVersionsForDefaultPlatforms {
  type Params = { appId: string; platforms: string[] };
  type Row = { device_id: string; version_name: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "device_id"; decode(value: string): string }, { readonly name: "version_name"; decode(value: string): string }] } }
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
  source: "supabase/functions/_backend/utils/queries/org_email_notifications/list_group_member_user_ids.sql",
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

export const listMainChannels = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT name, ios, android, electron\nFROM public.channels\nWHERE app_id = :appId\n  AND public\n",
  params: ["appId"],
  cardinality: "many",
  text: "SELECT name, ios, android, electron\nFROM public.channels\nWHERE app_id = $1\n  AND public",
  order: ["appId"],
  marks: [[72,74]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["name","text"],["ios","bool"],["android","bool"],["electron","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "name": v[0], "ios": v[1], "android": v[2], "electron": v[3] }),
  key: ["name"],
  outer: {},
  source: "supabase/functions/_backend/utils/queries/pg/list_main_channels.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listMainChannels.Params, listMainChannels.Row, "many", "postgres", listMainChannels.QueryError> & QueryColumns<listMainChannels.Row> & {
  readonly source: string;
  readonly "~standard": listMainChannels.StandardQuery;
};
export declare namespace listMainChannels {
  type Params = { appId: string };
  type Row = { name: string; ios: boolean; android: boolean; electron: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "name"; decode(value: string): string }, { readonly name: "ios"; decode(value: string): boolean }, { readonly name: "android"; decode(value: string): boolean }, { readonly name: "electron"; decode(value: string): boolean }] } }
}

export const listMcpEventSubscriptions = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, org_id, name, url, enabled, events, mcp_event, mcp_arguments, expires_at, mcp_verified_at, created_at, updated_at, created_by\nFROM public.webhooks\nWHERE org_id = :orgId AND source = 'mcp'\nORDER BY created_at DESC\n",
  params: ["orgId"],
  cardinality: "many",
  text: "SELECT id, org_id, name, url, enabled, events, mcp_event, mcp_arguments, expires_at, mcp_verified_at, created_at, updated_at, created_by\nFROM public.webhooks\nWHERE org_id = $1 AND source = 'mcp'\nORDER BY created_at DESC",
  order: ["orgId"],
  marks: [[173,175]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["org_id","text"],["name","text"],["url","text"],["enabled","bool"],["events","text[]"],["mcp_event","text"],["mcp_arguments","json"],["expires_at","timestamptz"],["mcp_verified_at","timestamptz"],["created_at","timestamptz"],["updated_at","timestamptz"],["created_by","text"]],
  readers: { bool: reylo.readBool, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "org_id": v[1], "name": v[2], "url": v[3], "enabled": v[4], "events": v[5], "mcp_event": v[6], "mcp_arguments": v[7], "expires_at": v[8], "mcp_verified_at": v[9], "created_at": v[10], "updated_at": v[11], "created_by": v[12] }),
  dimensions: reylo.arrayDimensions,
  key: ["id"],
  outer: {"order":true},
  source: "supabase/functions/_backend/utils/queries/mcp_events/list_mcp_event_subscriptions.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listMcpEventSubscriptions.Params, listMcpEventSubscriptions.Row, "many", "postgres", listMcpEventSubscriptions.QueryError> & QueryColumns<listMcpEventSubscriptions.Row> & {
  readonly source: string;
  readonly "~standard": listMcpEventSubscriptions.StandardQuery;
};
export declare namespace listMcpEventSubscriptions {
  type Params = { orgId: string };
  type Row = { id: string; org_id: string; name: string; url: string; enabled: boolean; events: (string | null)[]; mcp_event: string | null; mcp_arguments: Json; expires_at: string | null; mcp_verified_at: string | null; created_at: string; updated_at: string; created_by: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "url"; decode(value: string): string }, { readonly name: "enabled"; decode(value: string): boolean }, { readonly name: "events"; decode(value: string): (string | null)[] }, { readonly name: "mcp_event"; decode(value: string): string }, { readonly name: "mcp_arguments"; decode(value: string): Json }, { readonly name: "expires_at"; decode(value: string): string }, { readonly name: "mcp_verified_at"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "created_by"; decode(value: string): string }] } }
}

export const listOrgApikeyExpirationPolicies = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, require_apikey_expiration, max_apikey_expiration_days\nFROM public.orgs\nWHERE id = ANY(:orgIds::uuid[])\n",
  params: ["orgIds"],
  cardinality: "many",
  text: "SELECT id, require_apikey_expiration, max_apikey_expiration_days\nFROM public.orgs\nWHERE id = ANY($1::uuid[])",
  order: ["orgIds"],
  marks: [[97,99]],
  inputs: {"orgIds":{"type":{"kind":"array","element":{"type":{"kind":"uuid","label":"uuid"},"nullable":true},"label":"_uuid"},"kind":"text[]","nullable":false}},
  columns: [["id","text"],["require_apikey_expiration","bool"],["max_apikey_expiration_days","int"]],
  readers: { bool: reylo.readBool, int: reylo.readNumber },
  row: (v) => ({ "id": v[0], "require_apikey_expiration": v[1], "max_apikey_expiration_days": v[2] }),
  key: ["id"],
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/list_org_apikey_expiration_policies.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listOrgApikeyExpirationPolicies.Params, listOrgApikeyExpirationPolicies.Row, "many", "postgres", listOrgApikeyExpirationPolicies.QueryError> & QueryColumns<listOrgApikeyExpirationPolicies.Row> & {
  readonly source: string;
  readonly "~standard": listOrgApikeyExpirationPolicies.StandardQuery;
};
export declare namespace listOrgApikeyExpirationPolicies {
  type Params = { orgIds: string[] };
  type Row = {
    id: string;
    /** When true, API keys used with this organization must have an expiration date set. */
    require_apikey_expiration: boolean;
    /** Maximum number of days an API key can be valid when creating/updating keys limited to this org. NULL means no maximum. */
    max_apikey_expiration_days: number | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "require_apikey_expiration"; decode(value: string): boolean }, { readonly name: "max_apikey_expiration_days"; decode(value: string): number }] } }
}

export const listOrgAppIdsForCachePurge = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT app_id\nFROM public.apps\nWHERE owner_org = :orgId::uuid\nORDER BY app_id\n",
  params: ["orgId"],
  cardinality: "many",
  text: "SELECT app_id\nFROM public.apps\nWHERE owner_org = $1::uuid\nORDER BY app_id",
  order: ["orgId"],
  marks: [[49,51]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["app_id","text"]],
  row: (v) => ({ "app_id": v[0] }),
  key: ["app_id"],
  ordered: true,
  outer: {"order":true},
  source: "supabase/functions/_backend/utils/queries/cloudflare_cache_purge/list_org_app_ids_for_cache_purge.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listOrgAppIdsForCachePurge.Params, listOrgAppIdsForCachePurge.Row, "many", "postgres", listOrgAppIdsForCachePurge.QueryError> & QueryColumns<listOrgAppIdsForCachePurge.Row> & {
  readonly source: string;
  readonly "~standard": listOrgAppIdsForCachePurge.StandardQuery;
};
export declare namespace listOrgAppIdsForCachePurge {
  type Params = { orgId: string };
  type Row = { app_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }]; readonly ordered: true } }
}

export const listOrgScopeRoleBindings = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT\n  role_bindings.principal_id,\n  role_bindings.expires_at\nFROM public.role_bindings\nINNER JOIN public.roles ON role_bindings.role_id = roles.id\nWHERE role_bindings.org_id = :orgId\n  AND role_bindings.principal_type = :principalType\n  AND role_bindings.scope_type = 'org'\n  AND (:includeAllRoles::boolean OR roles.name = ANY(:adminRoleNames::text[]))\n",
  params: ["orgId","principalType","includeAllRoles","adminRoleNames"],
  cardinality: "many",
  text: "SELECT\n  role_bindings.principal_id,\n  role_bindings.expires_at\nFROM public.role_bindings\nINNER JOIN public.roles ON role_bindings.role_id = roles.id\nWHERE role_bindings.org_id = $1\n  AND role_bindings.principal_type = $2\n  AND role_bindings.scope_type = 'org'\n  AND ($3::boolean OR roles.name = ANY($4::text[]))",
  order: ["orgId","principalType","includeAllRoles","adminRoleNames"],
  marks: [[179,181],[219,221],[268,270],[300,302]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"principalType":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"includeAllRoles":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"adminRoleNames":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["principal_id","text"],["expires_at","timestamptz"]],
  readers: { timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "principal_id": v[0], "expires_at": v[1] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/org_email_notifications/list_org_scope_role_bindings.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listOrgScopeRoleBindings.Params, listOrgScopeRoleBindings.Row, "many", "postgres", listOrgScopeRoleBindings.QueryError> & QueryColumns<listOrgScopeRoleBindings.Row> & {
  readonly source: string;
  readonly "~standard": listOrgScopeRoleBindings.StandardQuery;
};
export declare namespace listOrgScopeRoleBindings {
  type Params = { orgId: string; principalType: string; includeAllRoles: boolean; adminRoleNames: string[] };
  type Row = { principal_id: string; expires_at: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "principal_id"; decode(value: string): string }, { readonly name: "expires_at"; decode(value: string): string }] } }
}

export const listPublicChannelsForCounts = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, name, ios, android, electron\nFROM public.channels\nWHERE app_id = :appId AND public = true\nORDER BY name ASC, id ASC\n",
  params: ["appId"],
  cardinality: "many",
  text: "SELECT id, name, ios, android, electron\nFROM public.channels\nWHERE app_id = $1 AND public = true\nORDER BY name ASC, id ASC",
  order: ["appId"],
  marks: [[76,78]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int8"],["name","text"],["ios","bool"],["android","bool"],["electron","bool"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "name": v[1], "ios": v[2], "android": v[3], "electron": v[4] }),
  key: ["id"],
  ordered: true,
  outer: {"order":true},
  source: "supabase/functions/_backend/utils/queries/supabase/list_public_channels_for_counts.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listPublicChannelsForCounts.Params, listPublicChannelsForCounts.Row, "many", "postgres", listPublicChannelsForCounts.QueryError> & QueryColumns<listPublicChannelsForCounts.Row> & {
  readonly source: string;
  readonly "~standard": listPublicChannelsForCounts.StandardQuery;
};
export declare namespace listPublicChannelsForCounts {
  type Params = { appId: string };
  type Row = { id: bigint; name: string; ios: boolean; android: boolean; electron: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "name"; decode(value: string): string }, { readonly name: "ios"; decode(value: string): boolean }, { readonly name: "android"; decode(value: string): boolean }, { readonly name: "electron"; decode(value: string): boolean }]; readonly ordered: true } }
}

export const listUserActiveOrgsForApikeys = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :userId::uuid AS user_id\n)\nSELECT DISTINCT rb.org_id\nFROM public.role_bindings rb\nCROSS JOIN input\nWHERE rb.principal_type = public.rbac_principal_user()\n  AND rb.principal_id = input.user_id\n  AND rb.org_id IS NOT NULL\n  AND (rb.expires_at IS NULL OR rb.expires_at > now())\n\nUNION\n\nSELECT DISTINCT g.org_id\nFROM public.group_members gm\nCROSS JOIN input\nINNER JOIN public.groups g ON g.id = gm.group_id\nINNER JOIN public.role_bindings rb\n  ON rb.principal_type = public.rbac_principal_group()\n  AND rb.principal_id = gm.group_id\n  AND rb.org_id = g.org_id\nWHERE gm.user_id = input.user_id\n  AND rb.org_id IS NOT NULL\n  AND (rb.expires_at IS NULL OR rb.expires_at > now())\n",
  params: ["userId"],
  cardinality: "many",
  text: "WITH input AS (\n  SELECT $1::uuid AS user_id\n)\nSELECT DISTINCT rb.org_id\nFROM public.role_bindings rb\nCROSS JOIN input\nWHERE rb.principal_type = public.rbac_principal_user()\n  AND rb.principal_id = input.user_id\n  AND rb.org_id IS NOT NULL\n  AND (rb.expires_at IS NULL OR rb.expires_at > now())\n\nUNION\n\nSELECT DISTINCT g.org_id\nFROM public.group_members gm\nCROSS JOIN input\nINNER JOIN public.groups g ON g.id = gm.group_id\nINNER JOIN public.role_bindings rb\n  ON rb.principal_type = public.rbac_principal_group()\n  AND rb.principal_id = gm.group_id\n  AND rb.org_id = g.org_id\nWHERE gm.user_id = input.user_id\n  AND rb.org_id IS NOT NULL\n  AND (rb.expires_at IS NULL OR rb.expires_at > now())",
  order: ["userId"],
  marks: [[25,27]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["org_id","text"]],
  row: (v) => ({ "org_id": v[0] }),
  key: ["org_id"],
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/list_user_active_orgs_for_apikeys.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listUserActiveOrgsForApikeys.Params, listUserActiveOrgsForApikeys.Row, "many", "postgres", listUserActiveOrgsForApikeys.QueryError> & QueryColumns<listUserActiveOrgsForApikeys.Row> & {
  readonly source: string;
  readonly "~standard": listUserActiveOrgsForApikeys.StandardQuery;
};
export declare namespace listUserActiveOrgsForApikeys {
  type Params = { userId: string };
  type Row = { org_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "org_id"; decode(value: string): string }] } }
}

export const listUserEmailsByIds = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT users.email\nFROM public.users\nWHERE users.id = ANY(:userIds::uuid[])\n",
  params: ["userIds"],
  cardinality: "many",
  text: "SELECT users.email\nFROM public.users\nWHERE users.id = ANY($1::uuid[])",
  order: ["userIds"],
  marks: [[58,60]],
  inputs: {"userIds":{"type":{"kind":"array","element":{"type":{"kind":"uuid","label":"uuid"},"nullable":true},"label":"_uuid"},"kind":"text[]","nullable":false}},
  columns: [["email","text"]],
  row: (v) => ({ "email": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/org_email_notifications/list_user_emails_by_ids.sql",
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
  text: "SELECT\n  users.id,\n  users.email,\n  users.email_preferences\nFROM public.users\nWHERE users.id = ANY($1::uuid[])",
  order: ["userIds"],
  marks: [[99,101]],
  inputs: {"userIds":{"type":{"kind":"array","element":{"type":{"kind":"uuid","label":"uuid"},"nullable":true},"label":"_uuid"},"kind":"text[]","nullable":false}},
  columns: [["id","text"],["email","text"],["email_preferences","json"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "id": v[0], "email": v[1], "email_preferences": v[2] }),
  key: ["id"],
  outer: {},
  source: "supabase/functions/_backend/utils/queries/org_email_notifications/list_users_email_and_preferences.sql",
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

export const lockBundleLifecycles = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.lock_channel_bundle_lifecycle(id, NULL)\nFROM pg_catalog.unnest(:ids::bigint[]) AS t(id)\nORDER BY id\n",
  params: ["ids"],
  cardinality: "many",
  value: true,
  text: "SELECT public.lock_channel_bundle_lifecycle(id, NULL)\nFROM pg_catalog.unnest($1::bigint[]) AS t(id)\nORDER BY id",
  order: ["ids"],
  marks: [[77,79]],
  inputs: {"ids":{"type":{"kind":"array","element":{"type":{"kind":"integer","bits":64,"label":"int8"},"nullable":true},"label":"_int8"},"kind":"int8[]","nullable":false}},
  columns: [["lock_channel_bundle_lifecycle","text"]],
  row: (v) => ({ "lock_channel_bundle_lifecycle": v[0] }),
  outer: {"order":true},
  source: "supabase/functions/_backend/utils/queries/bundle_soft_delete/lock_bundle_lifecycles.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<lockBundleLifecycles.Params, lockBundleLifecycles.Row, "many", "postgres", lockBundleLifecycles.QueryError> & QueryColumns<lockBundleLifecycles.Row> & {
  readonly source: string;
  readonly "~standard": lockBundleLifecycles.StandardQuery;
};
export declare namespace lockBundleLifecycles {
  type Params = { ids: (number | bigint | string)[] };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "lock_channel_bundle_lifecycle"; decode(value: string): string }] } }
}

export const lockDeltaGcShared = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT pg_catalog.pg_advisory_xact_lock_shared(pg_catalog.hashtext('delta_gc'), public.delta_gc_lock_key(:appId))\n",
  params: ["appId"],
  cardinality: "one",
  value: true,
  text: "SELECT pg_catalog.pg_advisory_xact_lock_shared(pg_catalog.hashtext('delta_gc'), public.delta_gc_lock_key($1))",
  order: ["appId"],
  marks: [[105,107]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["pg_advisory_xact_lock_shared","text"]],
  row: (v) => ({ "pg_advisory_xact_lock_shared": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/manifest_persist/lock_delta_gc_shared.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<lockDeltaGcShared.Params, lockDeltaGcShared.Row, "one", "postgres", lockDeltaGcShared.QueryError> & QueryColumns<lockDeltaGcShared.Row> & {
  readonly source: string;
  readonly "~standard": lockDeltaGcShared.StandardQuery;
};
export declare namespace lockDeltaGcShared {
  type Params = { appId: string };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "pg_advisory_xact_lock_shared"; decode(value: string): string }] } }
}

export const lockMcpSubscriptionOrg = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT pg_catalog.pg_advisory_xact_lock(hashtextextended(:lockKey, 0))\n",
  params: ["lockKey"],
  cardinality: "one",
  value: true,
  text: "SELECT pg_catalog.pg_advisory_xact_lock(hashtextextended($1, 0))",
  order: ["lockKey"],
  marks: [[57,59]],
  inputs: {"lockKey":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["pg_advisory_xact_lock","text"]],
  row: (v) => ({ "pg_advisory_xact_lock": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/mcp_events/lock_mcp_subscription_org.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<lockMcpSubscriptionOrg.Params, lockMcpSubscriptionOrg.Row, "one", "postgres", lockMcpSubscriptionOrg.QueryError> & QueryColumns<lockMcpSubscriptionOrg.Row> & {
  readonly source: string;
  readonly "~standard": lockMcpSubscriptionOrg.StandardQuery;
};
export declare namespace lockMcpSubscriptionOrg {
  type Params = { lockKey: string };
  type Row = string | null;
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "pg_advisory_xact_lock"; decode(value: string): string }] } }
}

export const lockNextActiveBundles = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT t.id, public.lock_channel_bundle_lifecycle(t.id, NULL)\nFROM (\n  SELECT id FROM public.app_versions\n  WHERE app_id = :appId AND deleted = false AND id > :afterId\n  ORDER BY id\n  LIMIT :batchLimit\n) AS t\nORDER BY t.id\n",
  params: ["appId","afterId","batchLimit"],
  cardinality: "many",
  text: "SELECT t.id, public.lock_channel_bundle_lifecycle(t.id, NULL)\nFROM (\n  SELECT id FROM public.app_versions\n  WHERE app_id = $1 AND deleted = false AND id > $2\n  ORDER BY id\n  LIMIT $3\n) AS t\nORDER BY t.id",
  order: ["appId","afterId","batchLimit"],
  marks: [[123,125],[155,157],[180,182]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"afterId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"batchLimit":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","int8"],["lock_channel_bundle_lifecycle","text"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "lock_channel_bundle_lifecycle": v[1] }),
  key: ["id"],
  ordered: true,
  outer: {"order":true},
  source: "supabase/functions/_backend/utils/queries/bundle_soft_delete/lock_next_active_bundles.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<lockNextActiveBundles.Params, lockNextActiveBundles.Row, "many", "postgres", lockNextActiveBundles.QueryError> & QueryColumns<lockNextActiveBundles.Row> & {
  readonly source: string;
  readonly "~standard": lockNextActiveBundles.StandardQuery;
};
export declare namespace lockNextActiveBundles {
  type Params = { appId: string; afterId: number | bigint | string; batchLimit: number | bigint | string };
  type Row = { id: bigint; lock_channel_bundle_lifecycle: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "lock_channel_bundle_lifecycle"; decode(value: string): string }]; readonly ordered: true } }
}

export const lockUserForApikeyCreation = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id\nFROM public.users\nWHERE id = :userId::uuid\nFOR UPDATE\n",
  params: ["userId"],
  cardinality: "maybeOne",
  text: "SELECT id\nFROM public.users\nWHERE id = $1::uuid\nFOR UPDATE",
  order: ["userId"],
  marks: [[39,41]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  outer: {"lock":true},
  source: "supabase/functions/_backend/utils/queries/supabase/lock_user_for_apikey_creation.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<lockUserForApikeyCreation.Params, lockUserForApikeyCreation.Row, "maybeOne", "postgres", lockUserForApikeyCreation.QueryError> & QueryColumns<lockUserForApikeyCreation.Row> & {
  readonly source: string;
  readonly "~standard": lockUserForApikeyCreation.StandardQuery;
};
export declare namespace lockUserForApikeyCreation {
  type Params = { userId: string };
  type Row = { id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

export const lockVersionForManifestCleanup = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT deleted, deleted_at\nFROM public.app_versions\nWHERE id = :versionId\nFOR UPDATE\n",
  params: ["versionId"],
  cardinality: "maybeOne",
  text: "SELECT deleted, deleted_at\nFROM public.app_versions\nWHERE id = $1\nFOR UPDATE",
  order: ["versionId"],
  marks: [[63,65]],
  inputs: {"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["deleted","bool"],["deleted_at","timestamptz"]],
  readers: { bool: reylo.readBool, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "deleted": v[0], "deleted_at": v[1] }),
  outer: {"lock":true},
  source: "supabase/functions/_backend/utils/queries/manifest_cleanup/lock_version_for_manifest_cleanup.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<lockVersionForManifestCleanup.Params, lockVersionForManifestCleanup.Row, "maybeOne", "postgres", lockVersionForManifestCleanup.QueryError> & QueryColumns<lockVersionForManifestCleanup.Row> & {
  readonly source: string;
  readonly "~standard": lockVersionForManifestCleanup.StandardQuery;
};
export declare namespace lockVersionForManifestCleanup {
  type Params = { versionId: number | bigint | string };
  type Row = { deleted: boolean; deleted_at: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "deleted"; decode(value: string): boolean }, { readonly name: "deleted_at"; decode(value: string): string }] } }
}

export const lockVersionForManifestPersist = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT deleted, deleted_at, storage_provider,\n  GREATEST(created_at, updated_at) > now() - interval '1 day' AS upload_in_progress\nFROM public.app_versions\nWHERE id = :versionId\nFOR UPDATE\n",
  params: ["versionId"],
  cardinality: "maybeOne",
  text: "SELECT deleted, deleted_at, storage_provider,\n  GREATEST(created_at, updated_at) > now() - interval '1 day' AS upload_in_progress\nFROM public.app_versions\nWHERE id = $1\nFOR UPDATE",
  order: ["versionId"],
  marks: [[166,168]],
  inputs: {"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["deleted","bool"],["deleted_at","timestamptz"],["storage_provider","text"],["upload_in_progress","bool"]],
  readers: { bool: reylo.readBool, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "deleted": v[0], "deleted_at": v[1], "storage_provider": v[2], "upload_in_progress": v[3] }),
  outer: {"lock":true},
  source: "supabase/functions/_backend/utils/queries/manifest_persist/lock_version_for_manifest_persist.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<lockVersionForManifestPersist.Params, lockVersionForManifestPersist.Row, "maybeOne", "postgres", lockVersionForManifestPersist.QueryError> & QueryColumns<lockVersionForManifestPersist.Row> & {
  readonly source: string;
  readonly "~standard": lockVersionForManifestPersist.StandardQuery;
};
export declare namespace lockVersionForManifestPersist {
  type Params = { versionId: number | bigint | string };
  type Row = { deleted: boolean; deleted_at: string | null; storage_provider: string; upload_in_progress: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "deleted"; decode(value: string): boolean }, { readonly name: "deleted_at"; decode(value: string): string }, { readonly name: "storage_provider"; decode(value: string): string }, { readonly name: "upload_in_progress"; decode(value: string): boolean }] } }
}

export const lockVersionManifestAdvisory = /*#__PURE__*/ reylo.definePostgresQuery({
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
  outer: {},
  source: "supabase/functions/_backend/utils/queries/manifest_cleanup/lock_version_manifest_advisory.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<lockVersionManifestAdvisory.Params, lockVersionManifestAdvisory.Row, "one", "postgres", lockVersionManifestAdvisory.QueryError> & QueryColumns<lockVersionManifestAdvisory.Row> & {
  readonly source: string;
  readonly "~standard": lockVersionManifestAdvisory.StandardQuery;
};
export declare namespace lockVersionManifestAdvisory {
  type Params = { versionId: number | bigint | string };
  type Row = string;
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "pg_advisory_xact_lock"; decode(value: string): string }] } }
}

export const markWebhookDeliveryFailed = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.webhook_deliveries\nSET status = 'failed',\n    next_retry_at = NULL\nWHERE id = :deliveryId\n",
  params: ["deliveryId"],
  cardinality: "none",
  text: "UPDATE public.webhook_deliveries\nSET status = 'failed',\n    next_retry_at = NULL\nWHERE id = $1",
  order: ["deliveryId"],
  marks: [[92,94]],
  inputs: {"deliveryId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/utils/queries/webhook/mark_webhook_delivery_failed.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<markWebhookDeliveryFailed.Params, markWebhookDeliveryFailed.Row, "none", "postgres", markWebhookDeliveryFailed.QueryError> & QueryColumns<markWebhookDeliveryFailed.Row> & {
  readonly source: string;
  readonly "~standard": markWebhookDeliveryFailed.StandardQuery;
};
export declare namespace markWebhookDeliveryFailed {
  type Params = { deliveryId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const queueUnsizedDeltaFiles = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH queued AS MATERIALIZED (\n  SELECT pgmq.send('on_manifest_create', pg_catalog.jsonb_build_object(\n    'function_name', 'on_manifest_create',\n    'function_type', 'cloudflare',\n    'payload', pg_catalog.jsonb_build_object(\n      'old_record', NULL,\n      'record', pg_catalog.to_jsonb(df),\n      'type', 'INSERT',\n      'table', 'delta_files',\n      'schema', 'public'\n    )\n  )) AS msg_id\n  FROM public.delta_files AS df\n  WHERE df.file_size = 0\n    AND df.id IN (SELECT pg_catalog.unnest(file_ids) FROM public.version_files WHERE app_version_id = :versionId)\n)\nSELECT count(*)::int AS queued_count FROM queued\n",
  params: ["versionId"],
  cardinality: "one",
  text: "WITH queued AS MATERIALIZED (\n  SELECT pgmq.send('on_manifest_create', pg_catalog.jsonb_build_object(\n    'function_name', 'on_manifest_create',\n    'function_type', 'cloudflare',\n    'payload', pg_catalog.jsonb_build_object(\n      'old_record', NULL,\n      'record', pg_catalog.to_jsonb(df),\n      'type', 'INSERT',\n      'table', 'delta_files',\n      'schema', 'public'\n    )\n  )) AS msg_id\n  FROM public.delta_files AS df\n  WHERE df.file_size = 0\n    AND df.id IN (SELECT pg_catalog.unnest(file_ids) FROM public.version_files WHERE app_version_id = $1)\n)\nSELECT count(*)::int AS queued_count FROM queued",
  order: ["versionId"],
  marks: [[552,554]],
  inputs: {"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["queued_count","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "queued_count": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/manifest_persist/queue_unsized_delta_files.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<queueUnsizedDeltaFiles.Params, queueUnsizedDeltaFiles.Row, "one", "postgres", queueUnsizedDeltaFiles.QueryError> & QueryColumns<queueUnsizedDeltaFiles.Row> & {
  readonly source: string;
  readonly "~standard": queueUnsizedDeltaFiles.StandardQuery;
};
export declare namespace queueUnsizedDeltaFiles {
  type Params = { versionId: number | bigint | string };
  type Row = { queued_count: number };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "queued_count"; decode(value: string): number }] } }
}

export const queueWebhookDeliveriesBatch = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT pgmq.send_batch(:queueName::text, ARRAY(SELECT jsonb_array_elements(:messages::jsonb))) AS msg_id\n",
  params: ["queueName","messages"],
  cardinality: "many",
  text: "SELECT pgmq.send_batch($1::text, ARRAY(SELECT jsonb_array_elements($2::jsonb))) AS msg_id",
  order: ["queueName","messages"],
  marks: [[23,25],[67,69]],
  inputs: {"queueName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"messages":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false}},
  columns: [["msg_id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "msg_id": v[0] }),
  jsonWriter: reylo.jsonWriter,
  outer: {},
  source: "supabase/functions/_backend/utils/queries/webhook/queue_webhook_deliveries_batch.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<queueWebhookDeliveriesBatch.Params, queueWebhookDeliveriesBatch.Row, "many", "postgres", queueWebhookDeliveriesBatch.QueryError> & QueryColumns<queueWebhookDeliveriesBatch.Row> & {
  readonly source: string;
  readonly "~standard": queueWebhookDeliveriesBatch.StandardQuery;
};
export declare namespace queueWebhookDeliveriesBatch {
  type Params = { queueName: string; messages: JsonInput };
  type Row = { msg_id: bigint | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "msg_id"; decode(value: string): bigint }] } }
}

export const queueWebhookDelivery = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT pgmq.send(:queueName, :message::jsonb) AS msg_id\nLIMIT 1\n",
  params: ["queueName","message"],
  cardinality: "maybeOne",
  text: "SELECT pgmq.send($1, $2::jsonb) AS msg_id\nLIMIT 1",
  order: ["queueName","message"],
  marks: [[17,19],[21,23]],
  inputs: {"queueName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"message":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false}},
  columns: [["msg_id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "msg_id": v[0] }),
  jsonWriter: reylo.jsonWriter,
  outer: {"limit":true},
  source: "supabase/functions/_backend/utils/queries/webhook/queue_webhook_delivery.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<queueWebhookDelivery.Params, queueWebhookDelivery.Row, "maybeOne", "postgres", queueWebhookDelivery.QueryError> & QueryColumns<queueWebhookDelivery.Row> & {
  readonly source: string;
  readonly "~standard": queueWebhookDelivery.StandardQuery;
};
export declare namespace queueWebhookDelivery {
  type Params = { queueName: string; message: JsonInput };
  type Row = { msg_id: bigint | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "msg_id"; decode(value: string): bigint }] } }
}

export const queueWebhookDeliveryWithDelay = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT pgmq.send(:queueName::text, :message::jsonb, :delaySeconds::integer) AS msg_id\nLIMIT 1\n",
  params: ["queueName","message","delaySeconds"],
  cardinality: "maybeOne",
  text: "SELECT pgmq.send($1::text, $2::jsonb, $3::integer) AS msg_id\nLIMIT 1",
  order: ["queueName","message","delaySeconds"],
  marks: [[17,19],[27,29],[38,40]],
  inputs: {"queueName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"message":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false},"delaySeconds":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false}},
  columns: [["msg_id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "msg_id": v[0] }),
  jsonWriter: reylo.jsonWriter,
  outer: {"limit":true},
  source: "supabase/functions/_backend/utils/queries/webhook/queue_webhook_delivery_with_delay.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<queueWebhookDeliveryWithDelay.Params, queueWebhookDeliveryWithDelay.Row, "maybeOne", "postgres", queueWebhookDeliveryWithDelay.QueryError> & QueryColumns<queueWebhookDeliveryWithDelay.Row> & {
  readonly source: string;
  readonly "~standard": queueWebhookDeliveryWithDelay.StandardQuery;
};
export declare namespace queueWebhookDeliveryWithDelay {
  type Params = { queueName: string; message: JsonInput; delaySeconds: number };
  type Row = { msg_id: bigint | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "msg_id"; decode(value: string): bigint }] } }
}

export const raiseDailyBandwidth = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.daily_bandwidth (\"app_id\", \"date\", \"bandwidth\")\nSELECT r.\"app_id\", r.\"date\", r.\"bandwidth\"\nFROM pg_catalog.jsonb_to_recordset(:rows::jsonb) AS r(\"app_id\" varchar, \"date\" date, \"bandwidth\" bigint)\nON CONFLICT (\"app_id\", \"date\") DO UPDATE SET \"bandwidth\" = GREATEST(public.daily_bandwidth.\"bandwidth\", EXCLUDED.\"bandwidth\")\n",
  params: ["rows"],
  cardinality: "none",
  text: "INSERT INTO public.daily_bandwidth (\"app_id\", \"date\", \"bandwidth\")\nSELECT r.\"app_id\", r.\"date\", r.\"bandwidth\"\nFROM pg_catalog.jsonb_to_recordset($1::jsonb) AS r(\"app_id\" varchar, \"date\" date, \"bandwidth\" bigint)\nON CONFLICT (\"app_id\", \"date\") DO UPDATE SET \"bandwidth\" = GREATEST(public.daily_bandwidth.\"bandwidth\", EXCLUDED.\"bandwidth\")",
  order: ["rows"],
  marks: [[145,147]],
  inputs: {"rows":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false}},
  columns: [],
  jsonWriter: reylo.jsonWriter,
  source: "supabase/functions/_backend/utils/queries/daily_bandwidth/raise_daily_bandwidth.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<raiseDailyBandwidth.Params, raiseDailyBandwidth.Row, "none", "postgres", raiseDailyBandwidth.QueryError> & QueryColumns<raiseDailyBandwidth.Row> & {
  readonly source: string;
  readonly "~standard": raiseDailyBandwidth.StandardQuery;
};
export declare namespace raiseDailyBandwidth {
  type Params = { rows: JsonInput };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const readBandwidthUsageRpc = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.read_bandwidth_usage(\n  p_app_id => :appId::varchar,\n  p_period_start => :periodStart::timestamp,\n  p_period_end => :periodEnd::timestamp\n)\n",
  params: ["appId","periodStart","periodEnd"],
  cardinality: "many",
  text: "SELECT *\nFROM public.read_bandwidth_usage(\n  p_app_id => $1::varchar,\n  p_period_start => $2::timestamp,\n  p_period_end => $3::timestamp\n)",
  order: ["appId","periodStart","periodEnd"],
  marks: [[57,59],[90,92],[123,125]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"periodStart":{"type":{"kind":"datetime","tick":"1/1000000","min":"-4713-11-24T00:00:00","max":"+294276-12-31T23:59:59.999999","infinity":true,"label":"timestamp"},"kind":"timestamp","nullable":false},"periodEnd":{"type":{"kind":"datetime","tick":"1/1000000","min":"-4713-11-24T00:00:00","max":"+294276-12-31T23:59:59.999999","infinity":true,"label":"timestamp"},"kind":"timestamp","nullable":false}},
  columns: [["date","timestamp"],["bandwidth","decimal"],["app_id","text"]],
  readers: { timestamp: reylo.readTimestamp },
  row: (v) => ({ "date": v[0], "bandwidth": v[1], "app_id": v[2] }),
  valueChecks: { time: reylo.timeCheck },
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/read_bandwidth_usage_rpc.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<readBandwidthUsageRpc.Params, readBandwidthUsageRpc.Row, "many", "postgres", readBandwidthUsageRpc.QueryError> & QueryColumns<readBandwidthUsageRpc.Row> & {
  readonly source: string;
  readonly "~standard": readBandwidthUsageRpc.StandardQuery;
};
export declare namespace readBandwidthUsageRpc {
  type Params = { appId: string; periodStart: string; periodEnd: string };
  type Row = { date: string | null; bandwidth: string | null; app_id: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "date"; decode(value: string): string }, { readonly name: "bandwidth"; decode(value: string): string }, { readonly name: "app_id"; decode(value: string): string }] } }
}

export const readChannelDevicePopulationGroups = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :into::text[] AS into_ids\n)\nSELECT\n  d.platform::text AS platform,\n  COALESCE(d.version_build, '') AS version_build,\n  d.version_name,\n  d.plugin_version,\n  d.is_prod,\n  d.is_emulator,\n  lower(d.device_id) = ANY(input.into_ids) AS forced,\n  COALESCE(d.key_id, '') AS key_id,\n  count(*)::int AS device_count,\n  (array_agg(d.device_id ORDER BY d.updated_at DESC))[1] AS sample_device_id,\n  max(d.updated_at) AS last_seen\nFROM public.devices d\nCROSS JOIN input\nWHERE d.app_id = :appId\n  AND d.updated_at > :windowStart::timestamptz\n  AND (\n    (\n      (d.default_channel = :channelName OR ((d.default_channel IS NULL OR d.default_channel = '') AND d.platform::text = ANY(:defaultPlatforms::text[])))\n      AND NOT (lower(d.device_id) = ANY(:elsewhere::text[]))\n    )\n    OR lower(d.device_id) = ANY(input.into_ids)\n  )\nGROUP BY 1, 2, 3, 4, 5, 6, 7, 8\nORDER BY device_count DESC\nLIMIT :maxGroups\n",
  params: ["into","appId","windowStart","channelName","defaultPlatforms","elsewhere","maxGroups"],
  cardinality: "many",
  text: "WITH input AS (\n  SELECT $1::text[] AS into_ids\n)\nSELECT\n  d.platform::text AS platform,\n  COALESCE(d.version_build, '') AS version_build,\n  d.version_name,\n  d.plugin_version,\n  d.is_prod,\n  d.is_emulator,\n  lower(d.device_id) = ANY(input.into_ids) AS forced,\n  COALESCE(d.key_id, '') AS key_id,\n  count(*)::int AS device_count,\n  (array_agg(d.device_id ORDER BY d.updated_at DESC))[1] AS sample_device_id,\n  max(d.updated_at) AS last_seen\nFROM public.devices d\nCROSS JOIN input\nWHERE d.app_id = $2\n  AND d.updated_at > $3::timestamptz\n  AND (\n    (\n      (d.default_channel = $4 OR ((d.default_channel IS NULL OR d.default_channel = '') AND d.platform::text = ANY($5::text[])))\n      AND NOT (lower(d.device_id) = ANY($6::text[]))\n    )\n    OR lower(d.device_id) = ANY(input.into_ids)\n  )\nGROUP BY 1, 2, 3, 4, 5, 6, 7, 8\nORDER BY device_count DESC\nLIMIT $7",
  order: ["into","appId","windowStart","channelName","defaultPlatforms","elsewhere","maxGroups"],
  marks: [[25,27],[497,499],[521,523],[578,580],[666,668],[720,722],[856,858]],
  inputs: {"into":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"windowStart":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"channelName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"defaultPlatforms":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"elsewhere":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"maxGroups":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["platform","text"],["version_build","text"],["version_name","text"],["plugin_version","text"],["is_prod","bool"],["is_emulator","bool"],["forced","bool"],["key_id","text"],["device_count","int"],["sample_device_id","text"],["last_seen","timestamptz"]],
  readers: { bool: reylo.readBool, int: reylo.readNumber, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "platform": v[0], "version_build": v[1], "version_name": v[2], "plugin_version": v[3], "is_prod": v[4], "is_emulator": v[5], "forced": v[6], "key_id": v[7], "device_count": v[8], "sample_device_id": v[9], "last_seen": v[10] }),
  valueChecks: { time: reylo.timeCheck },
  key: ["platform","version_build","version_name","plugin_version","is_prod","is_emulator","forced","key_id"],
  outer: {"order":true,"limit":true},
  source: "supabase/functions/_backend/utils/queries/channel_impact_population/read_channel_device_population_groups.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<readChannelDevicePopulationGroups.Params, readChannelDevicePopulationGroups.Row, "many", "postgres", readChannelDevicePopulationGroups.QueryError> & QueryColumns<readChannelDevicePopulationGroups.Row> & {
  readonly source: string;
  readonly "~standard": readChannelDevicePopulationGroups.StandardQuery;
};
export declare namespace readChannelDevicePopulationGroups {
  type Params = { into: string[]; appId: string; windowStart: string; channelName: string; defaultPlatforms: string[]; elsewhere: string[]; maxGroups: number | bigint | string };
  type Row = { platform: string | null; version_build: string; version_name: string; plugin_version: string; is_prod: boolean | null; is_emulator: boolean | null; forced: boolean | null; key_id: string; device_count: number; sample_device_id: string | null; last_seen: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "platform"; decode(value: string): string }, { readonly name: "version_build"; decode(value: string): string }, { readonly name: "version_name"; decode(value: string): string }, { readonly name: "plugin_version"; decode(value: string): string }, { readonly name: "is_prod"; decode(value: string): boolean }, { readonly name: "is_emulator"; decode(value: string): boolean }, { readonly name: "forced"; decode(value: string): boolean }, { readonly name: "key_id"; decode(value: string): string }, { readonly name: "device_count"; decode(value: string): number }, { readonly name: "sample_device_id"; decode(value: string): string }, { readonly name: "last_seen"; decode(value: string): string }] } }
}

export const readDeviceUsageRpc = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.read_device_usage(\n  p_app_id => :appId::varchar,\n  p_period_start => :periodStart::timestamp,\n  p_period_end => :periodEnd::timestamp\n)\n",
  params: ["appId","periodStart","periodEnd"],
  cardinality: "many",
  text: "SELECT *\nFROM public.read_device_usage(\n  p_app_id => $1::varchar,\n  p_period_start => $2::timestamp,\n  p_period_end => $3::timestamp\n)",
  order: ["appId","periodStart","periodEnd"],
  marks: [[54,56],[87,89],[120,122]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"periodStart":{"type":{"kind":"datetime","tick":"1/1000000","min":"-4713-11-24T00:00:00","max":"+294276-12-31T23:59:59.999999","infinity":true,"label":"timestamp"},"kind":"timestamp","nullable":false},"periodEnd":{"type":{"kind":"datetime","tick":"1/1000000","min":"-4713-11-24T00:00:00","max":"+294276-12-31T23:59:59.999999","infinity":true,"label":"timestamp"},"kind":"timestamp","nullable":false}},
  columns: [["date","date"],["mau","int8"],["app_id","text"]],
  readers: { date: reylo.readDate, int8: reylo.readInt8 },
  row: (v) => ({ "date": v[0], "mau": v[1], "app_id": v[2] }),
  valueChecks: { time: reylo.timeCheck },
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/read_device_usage_rpc.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<readDeviceUsageRpc.Params, readDeviceUsageRpc.Row, "many", "postgres", readDeviceUsageRpc.QueryError> & QueryColumns<readDeviceUsageRpc.Row> & {
  readonly source: string;
  readonly "~standard": readDeviceUsageRpc.StandardQuery;
};
export declare namespace readDeviceUsageRpc {
  type Params = { appId: string; periodStart: string; periodEnd: string };
  type Row = { date: string | null; mau: bigint | null; app_id: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "date"; decode(value: string): string }, { readonly name: "mau"; decode(value: string): bigint }, { readonly name: "app_id"; decode(value: string): string }] } }
}

export const readNativeActiveDevicesSummaryRpc = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.read_native_active_devices_summary(\n  p_app_id => :appId::varchar,\n  p_period_start => :periodStart::timestamp,\n  p_period_end => :periodEnd::timestamp\n)\n",
  params: ["appId","periodStart","periodEnd"],
  cardinality: "many",
  text: "SELECT *\nFROM public.read_native_active_devices_summary(\n  p_app_id => $1::varchar,\n  p_period_start => $2::timestamp,\n  p_period_end => $3::timestamp\n)",
  order: ["appId","periodStart","periodEnd"],
  marks: [[71,73],[104,106],[137,139]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"periodStart":{"type":{"kind":"datetime","tick":"1/1000000","min":"-4713-11-24T00:00:00","max":"+294276-12-31T23:59:59.999999","infinity":true,"label":"timestamp"},"kind":"timestamp","nullable":false},"periodEnd":{"type":{"kind":"datetime","tick":"1/1000000","min":"-4713-11-24T00:00:00","max":"+294276-12-31T23:59:59.999999","infinity":true,"label":"timestamp"},"kind":"timestamp","nullable":false}},
  columns: [["platform","text"],["devices","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "platform": v[0], "devices": v[1] }),
  valueChecks: { time: reylo.timeCheck },
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/read_native_active_devices_summary_rpc.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<readNativeActiveDevicesSummaryRpc.Params, readNativeActiveDevicesSummaryRpc.Row, "many", "postgres", readNativeActiveDevicesSummaryRpc.QueryError> & QueryColumns<readNativeActiveDevicesSummaryRpc.Row> & {
  readonly source: string;
  readonly "~standard": readNativeActiveDevicesSummaryRpc.StandardQuery;
};
export declare namespace readNativeActiveDevicesSummaryRpc {
  type Params = { appId: string; periodStart: string; periodEnd: string };
  type Row = { platform: string | null; devices: bigint | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "platform"; decode(value: string): string }, { readonly name: "devices"; decode(value: string): bigint }] } }
}

export const readNativeDailyPlatformActiveRpc = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.read_native_daily_platform_active(\n  p_app_id => :appId::varchar,\n  p_period_start => :periodStart::timestamp,\n  p_period_end => :periodEnd::timestamp\n)\n",
  params: ["appId","periodStart","periodEnd"],
  cardinality: "many",
  text: "SELECT *\nFROM public.read_native_daily_platform_active(\n  p_app_id => $1::varchar,\n  p_period_start => $2::timestamp,\n  p_period_end => $3::timestamp\n)",
  order: ["appId","periodStart","periodEnd"],
  marks: [[70,72],[103,105],[136,138]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"periodStart":{"type":{"kind":"datetime","tick":"1/1000000","min":"-4713-11-24T00:00:00","max":"+294276-12-31T23:59:59.999999","infinity":true,"label":"timestamp"},"kind":"timestamp","nullable":false},"periodEnd":{"type":{"kind":"datetime","tick":"1/1000000","min":"-4713-11-24T00:00:00","max":"+294276-12-31T23:59:59.999999","infinity":true,"label":"timestamp"},"kind":"timestamp","nullable":false}},
  columns: [["date","date"],["platform","text"],["devices","int8"]],
  readers: { date: reylo.readDate, int8: reylo.readInt8 },
  row: (v) => ({ "date": v[0], "platform": v[1], "devices": v[2] }),
  valueChecks: { time: reylo.timeCheck },
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/read_native_daily_platform_active_rpc.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<readNativeDailyPlatformActiveRpc.Params, readNativeDailyPlatformActiveRpc.Row, "many", "postgres", readNativeDailyPlatformActiveRpc.QueryError> & QueryColumns<readNativeDailyPlatformActiveRpc.Row> & {
  readonly source: string;
  readonly "~standard": readNativeDailyPlatformActiveRpc.StandardQuery;
};
export declare namespace readNativeDailyPlatformActiveRpc {
  type Params = { appId: string; periodStart: string; periodEnd: string };
  type Row = { date: string | null; platform: string | null; devices: bigint | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "date"; decode(value: string): string }, { readonly name: "platform"; decode(value: string): string }, { readonly name: "devices"; decode(value: string): bigint }] } }
}

export const readNativeVersionUsageRpc = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.read_native_version_usage(\n  p_app_id => :appId::varchar,\n  p_period_start => :periodStart::timestamp,\n  p_period_end => :periodEnd::timestamp\n)\n",
  params: ["appId","periodStart","periodEnd"],
  cardinality: "many",
  text: "SELECT *\nFROM public.read_native_version_usage(\n  p_app_id => $1::varchar,\n  p_period_start => $2::timestamp,\n  p_period_end => $3::timestamp\n)",
  order: ["appId","periodStart","periodEnd"],
  marks: [[62,64],[95,97],[128,130]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"periodStart":{"type":{"kind":"datetime","tick":"1/1000000","min":"-4713-11-24T00:00:00","max":"+294276-12-31T23:59:59.999999","infinity":true,"label":"timestamp"},"kind":"timestamp","nullable":false},"periodEnd":{"type":{"kind":"datetime","tick":"1/1000000","min":"-4713-11-24T00:00:00","max":"+294276-12-31T23:59:59.999999","infinity":true,"label":"timestamp"},"kind":"timestamp","nullable":false}},
  columns: [["date","date"],["platform","text"],["version_build","text"],["devices","int8"]],
  readers: { date: reylo.readDate, int8: reylo.readInt8 },
  row: (v) => ({ "date": v[0], "platform": v[1], "version_build": v[2], "devices": v[3] }),
  valueChecks: { time: reylo.timeCheck },
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/read_native_version_usage_rpc.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<readNativeVersionUsageRpc.Params, readNativeVersionUsageRpc.Row, "many", "postgres", readNativeVersionUsageRpc.QueryError> & QueryColumns<readNativeVersionUsageRpc.Row> & {
  readonly source: string;
  readonly "~standard": readNativeVersionUsageRpc.StandardQuery;
};
export declare namespace readNativeVersionUsageRpc {
  type Params = { appId: string; periodStart: string; periodEnd: string };
  type Row = { date: string | null; platform: string | null; version_build: string | null; devices: bigint | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "date"; decode(value: string): string }, { readonly name: "platform"; decode(value: string): string }, { readonly name: "version_build"; decode(value: string): string }, { readonly name: "devices"; decode(value: string): bigint }] } }
}

export const readStatsInsightsActions = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT\n    :hasActions::boolean AS has_actions,\n    :actions::public.stats_action[] AS actions,\n    :versionName::nullable(text) AS version_name\n)\nSELECT\n  s.action::text AS action,\n  COUNT(*)::text AS total,\n  COUNT(DISTINCT s.device_id)::text AS device_count,\n  COUNT(DISTINCT s.version_name)::text AS version_count,\n  MIN(s.created_at)::text AS first_seen,\n  MAX(s.created_at)::text AS last_seen,\n  COALESCE((ARRAY_AGG(s.version_name ORDER BY s.created_at DESC))[1], 'unknown') AS latest_version_name,\n  COALESCE((ARRAY_AGG(s.device_id ORDER BY s.created_at DESC))[1], '') AS latest_device_id\nFROM public.stats s\nCROSS JOIN input\nWHERE s.app_id = :appId\n  AND s.created_at >= :startDate::timestamptz\n  AND s.created_at < :endDate::timestamptz\n  AND (NOT input.has_actions OR s.action = ANY(input.actions))\n  AND (input.version_name IS NULL OR s.version_name = input.version_name)\nGROUP BY s.action\nORDER BY COUNT(*) DESC\nLIMIT 20\n",
  params: ["hasActions","actions","versionName","appId","startDate","endDate"],
  cardinality: "many",
  readOnly: true,
  text: "WITH input AS (\n  SELECT\n    $1::boolean AS has_actions,\n    $2::public.stats_action[] AS actions,\n    $3::text AS version_name\n)\nSELECT\n  s.action::text AS action,\n  COUNT(*)::text AS total,\n  COUNT(DISTINCT s.device_id)::text AS device_count,\n  COUNT(DISTINCT s.version_name)::text AS version_count,\n  MIN(s.created_at)::text AS first_seen,\n  MAX(s.created_at)::text AS last_seen,\n  COALESCE((ARRAY_AGG(s.version_name ORDER BY s.created_at DESC))[1], 'unknown') AS latest_version_name,\n  COALESCE((ARRAY_AGG(s.device_id ORDER BY s.created_at DESC))[1], '') AS latest_device_id\nFROM public.stats s\nCROSS JOIN input\nWHERE s.app_id = $4\n  AND s.created_at >= $5::timestamptz\n  AND s.created_at < $6::timestamptz\n  AND (NOT input.has_actions OR s.action = ANY(input.actions))\n  AND (input.version_name IS NULL OR s.version_name = input.version_name)\nGROUP BY s.action\nORDER BY COUNT(*) DESC\nLIMIT 20",
  order: ["hasActions","actions","versionName","appId","startDate","endDate"],
  marks: [[29,31],[61,63],[103,105],[633,635],[658,660],[695,697]],
  inputs: {"hasActions":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"actions":{"type":{"kind":"array","element":{"type":{"kind":"enum","type":{"kind":"string"},"values":[{"value":"delete"},{"value":"reset"},{"value":"set"},{"value":"get"},{"value":"set_fail"},{"value":"update_fail"},{"value":"download_fail"},{"value":"windows_path_fail"},{"value":"canonical_path_fail"},{"value":"directory_path_fail"},{"value":"unzip_fail"},{"value":"low_mem_fail"},{"value":"download_10"},{"value":"download_20"},{"value":"download_30"},{"value":"download_40"},{"value":"download_50"},{"value":"download_60"},{"value":"download_70"},{"value":"download_80"},{"value":"download_90"},{"value":"download_complete"},{"value":"decrypt_fail"},{"value":"app_moved_to_foreground"},{"value":"app_moved_to_background"},{"value":"uninstall"},{"value":"needPlanUpgrade"},{"value":"missingBundle"},{"value":"noNew"},{"value":"disablePlatformIos"},{"value":"disablePlatformAndroid"},{"value":"disableAutoUpdateToMajor"},{"value":"cannotUpdateViaPrivateChannel"},{"value":"disableAutoUpdateToMinor"},{"value":"disableAutoUpdateToPatch"},{"value":"channelMisconfigured"},{"value":"disableAutoUpdateMetadata"},{"value":"disableAutoUpdateUnderNative"},{"value":"disableDevBuild"},{"value":"disableEmulator"},{"value":"cannotGetBundle"},{"value":"checksum_fail"},{"value":"NoChannelOrOverride"},{"value":"setChannel"},{"value":"getChannel"},{"value":"rateLimited"},{"value":"disableAutoUpdate"},{"value":"keyMismatch"},{"value":"ping"},{"value":"InvalidIp"},{"value":"blocked_by_server_url"},{"value":"download_manifest_start"},{"value":"download_manifest_complete"},{"value":"download_zip_start"},{"value":"download_zip_complete"},{"value":"download_manifest_file_fail"},{"value":"download_manifest_checksum_fail"},{"value":"download_manifest_brotli_fail"},{"value":"backend_refusal"},{"value":"download_0"},{"value":"disableProdBuild"},{"value":"disableDevice"},{"value":"disablePlatformElectron"},{"value":"customIdBlocked"},{"value":"app_crash"},{"value":"app_crash_native"},{"value":"app_anr"},{"value":"app_killed_low_memory"},{"value":"app_killed_excessive_resource_usage"},{"value":"app_initialization_failure"},{"value":"app_memory_warning"},{"value":"webview_javascript_error"},{"value":"webview_unhandled_rejection"},{"value":"webview_resource_error"},{"value":"webview_security_policy_violation"},{"value":"webview_unclean_restart"},{"value":"webview_render_process_gone"},{"value":"webview_content_process_terminated"},{"value":"os_version_changed"},{"value":"native_app_version_changed"},{"value":"finish_download_fail"},{"value":"checksum_required"},{"value":"manifest_path_fail"},{"value":"rate_limit_reached"},{"value":"set_next"},{"value":"insufficient_disk_space"},{"value":"app_launch_start"},{"value":"app_launch_ready"},{"value":"app_launch_timeout"},{"value":"webview_dom_content_loaded"},{"value":"webview_page_loaded"},{"value":"app_nav"},{"value":"channelPaused"},{"value":"update_check_error"}],"label":"public.stats_action"},"nullable":true},"label":"public._stats_action"},"kind":"text[]","nullable":false},"versionName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"startDate":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"endDate":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [["action","text"],["total","text"],["device_count","text"],["version_count","text"],["first_seen","text"],["last_seen","text"],["latest_version_name","text"],["latest_device_id","text"]],
  row: (v) => ({ "action": v[0], "total": v[1], "device_count": v[2], "version_count": v[3], "first_seen": v[4], "last_seen": v[5], "latest_version_name": v[6], "latest_device_id": v[7] }),
  valueChecks: { time: reylo.timeCheck },
  outer: {"order":true,"limit":true},
  source: "supabase/functions/_backend/utils/queries/supabase/read_stats_insights_actions.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<readStatsInsightsActions.Params, readStatsInsightsActions.Row, "many", "postgres", readStatsInsightsActions.QueryError> & QueryColumns<readStatsInsightsActions.Row> & {
  readonly source: string;
  readonly "~standard": readStatsInsightsActions.StandardQuery;
};
export declare namespace readStatsInsightsActions {
  type Params = { hasActions: boolean; actions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[]; versionName?: string | null; appId: string; startDate: string; endDate: string };
  type Row = { action: string; total: string; device_count: string; version_count: string; first_seen: string; last_seen: string; latest_version_name: string; latest_device_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "action"; decode(value: string): string }, { readonly name: "total"; decode(value: string): string }, { readonly name: "device_count"; decode(value: string): string }, { readonly name: "version_count"; decode(value: string): string }, { readonly name: "first_seen"; decode(value: string): string }, { readonly name: "last_seen"; decode(value: string): string }, { readonly name: "latest_version_name"; decode(value: string): string }, { readonly name: "latest_device_id"; decode(value: string): string }] } }
}

export const readStatsInsightsDaily = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT\n    :hasActions::boolean AS has_actions,\n    :actions::public.stats_action[] AS actions,\n    :versionName::nullable(text) AS version_name\n)\nSELECT\n  TO_CHAR(s.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS date,\n  s.action::text AS action,\n  COUNT(*)::text AS total\nFROM public.stats s\nCROSS JOIN input\nWHERE s.app_id = :appId\n  AND s.created_at >= :startDate::timestamptz\n  AND s.created_at < :endDate::timestamptz\n  AND (NOT input.has_actions OR s.action = ANY(input.actions))\n  AND (input.version_name IS NULL OR s.version_name = input.version_name)\nGROUP BY 1, 2\nORDER BY 1 ASC, COUNT(*) DESC\n",
  params: ["hasActions","actions","versionName","appId","startDate","endDate"],
  cardinality: "many",
  readOnly: true,
  text: "WITH input AS (\n  SELECT\n    $1::boolean AS has_actions,\n    $2::public.stats_action[] AS actions,\n    $3::text AS version_name\n)\nSELECT\n  TO_CHAR(s.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS date,\n  s.action::text AS action,\n  COUNT(*)::text AS total\nFROM public.stats s\nCROSS JOIN input\nWHERE s.app_id = $4\n  AND s.created_at >= $5::timestamptz\n  AND s.created_at < $6::timestamptz\n  AND (NOT input.has_actions OR s.action = ANY(input.actions))\n  AND (input.version_name IS NULL OR s.version_name = input.version_name)\nGROUP BY 1, 2\nORDER BY 1 ASC, COUNT(*) DESC",
  order: ["hasActions","actions","versionName","appId","startDate","endDate"],
  marks: [[29,31],[61,63],[103,105],[311,313],[336,338],[373,375]],
  inputs: {"hasActions":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"actions":{"type":{"kind":"array","element":{"type":{"kind":"enum","type":{"kind":"string"},"values":[{"value":"delete"},{"value":"reset"},{"value":"set"},{"value":"get"},{"value":"set_fail"},{"value":"update_fail"},{"value":"download_fail"},{"value":"windows_path_fail"},{"value":"canonical_path_fail"},{"value":"directory_path_fail"},{"value":"unzip_fail"},{"value":"low_mem_fail"},{"value":"download_10"},{"value":"download_20"},{"value":"download_30"},{"value":"download_40"},{"value":"download_50"},{"value":"download_60"},{"value":"download_70"},{"value":"download_80"},{"value":"download_90"},{"value":"download_complete"},{"value":"decrypt_fail"},{"value":"app_moved_to_foreground"},{"value":"app_moved_to_background"},{"value":"uninstall"},{"value":"needPlanUpgrade"},{"value":"missingBundle"},{"value":"noNew"},{"value":"disablePlatformIos"},{"value":"disablePlatformAndroid"},{"value":"disableAutoUpdateToMajor"},{"value":"cannotUpdateViaPrivateChannel"},{"value":"disableAutoUpdateToMinor"},{"value":"disableAutoUpdateToPatch"},{"value":"channelMisconfigured"},{"value":"disableAutoUpdateMetadata"},{"value":"disableAutoUpdateUnderNative"},{"value":"disableDevBuild"},{"value":"disableEmulator"},{"value":"cannotGetBundle"},{"value":"checksum_fail"},{"value":"NoChannelOrOverride"},{"value":"setChannel"},{"value":"getChannel"},{"value":"rateLimited"},{"value":"disableAutoUpdate"},{"value":"keyMismatch"},{"value":"ping"},{"value":"InvalidIp"},{"value":"blocked_by_server_url"},{"value":"download_manifest_start"},{"value":"download_manifest_complete"},{"value":"download_zip_start"},{"value":"download_zip_complete"},{"value":"download_manifest_file_fail"},{"value":"download_manifest_checksum_fail"},{"value":"download_manifest_brotli_fail"},{"value":"backend_refusal"},{"value":"download_0"},{"value":"disableProdBuild"},{"value":"disableDevice"},{"value":"disablePlatformElectron"},{"value":"customIdBlocked"},{"value":"app_crash"},{"value":"app_crash_native"},{"value":"app_anr"},{"value":"app_killed_low_memory"},{"value":"app_killed_excessive_resource_usage"},{"value":"app_initialization_failure"},{"value":"app_memory_warning"},{"value":"webview_javascript_error"},{"value":"webview_unhandled_rejection"},{"value":"webview_resource_error"},{"value":"webview_security_policy_violation"},{"value":"webview_unclean_restart"},{"value":"webview_render_process_gone"},{"value":"webview_content_process_terminated"},{"value":"os_version_changed"},{"value":"native_app_version_changed"},{"value":"finish_download_fail"},{"value":"checksum_required"},{"value":"manifest_path_fail"},{"value":"rate_limit_reached"},{"value":"set_next"},{"value":"insufficient_disk_space"},{"value":"app_launch_start"},{"value":"app_launch_ready"},{"value":"app_launch_timeout"},{"value":"webview_dom_content_loaded"},{"value":"webview_page_loaded"},{"value":"app_nav"},{"value":"channelPaused"},{"value":"update_check_error"}],"label":"public.stats_action"},"nullable":true},"label":"public._stats_action"},"kind":"text[]","nullable":false},"versionName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"startDate":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"endDate":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [["date","text"],["action","text"],["total","text"]],
  row: (v) => ({ "date": v[0], "action": v[1], "total": v[2] }),
  valueChecks: { time: reylo.timeCheck },
  key: ["date","action"],
  outer: {"order":true},
  source: "supabase/functions/_backend/utils/queries/supabase/read_stats_insights_daily.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<readStatsInsightsDaily.Params, readStatsInsightsDaily.Row, "many", "postgres", readStatsInsightsDaily.QueryError> & QueryColumns<readStatsInsightsDaily.Row> & {
  readonly source: string;
  readonly "~standard": readStatsInsightsDaily.StandardQuery;
};
export declare namespace readStatsInsightsDaily {
  type Params = { hasActions: boolean; actions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[]; versionName?: string | null; appId: string; startDate: string; endDate: string };
  type Row = { date: string | null; action: string; total: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "date"; decode(value: string): string }, { readonly name: "action"; decode(value: string): string }, { readonly name: "total"; decode(value: string): string }] } }
}

export const readStatsInsightsDevices = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT\n    :hasActions::boolean AS has_actions,\n    :actions::public.stats_action[] AS actions,\n    :versionName::nullable(text) AS version_name\n)\nSELECT\n  s.action::text AS action,\n  s.device_id,\n  COUNT(*)::text AS total,\n  COALESCE((ARRAY_AGG(s.version_name ORDER BY s.created_at DESC))[1], 'unknown') AS version_name,\n  MAX(s.created_at)::text AS last_seen\nFROM public.stats s\nCROSS JOIN input\nWHERE s.app_id = :appId\n  AND s.created_at >= :startDate::timestamptz\n  AND s.created_at < :endDate::timestamptz\n  AND (NOT input.has_actions OR s.action = ANY(input.actions))\n  AND (input.version_name IS NULL OR s.version_name = input.version_name)\nGROUP BY s.action, s.device_id\nORDER BY COUNT(*) DESC\nLIMIT 30\n",
  params: ["hasActions","actions","versionName","appId","startDate","endDate"],
  cardinality: "many",
  readOnly: true,
  text: "WITH input AS (\n  SELECT\n    $1::boolean AS has_actions,\n    $2::public.stats_action[] AS actions,\n    $3::text AS version_name\n)\nSELECT\n  s.action::text AS action,\n  s.device_id,\n  COUNT(*)::text AS total,\n  COALESCE((ARRAY_AGG(s.version_name ORDER BY s.created_at DESC))[1], 'unknown') AS version_name,\n  MAX(s.created_at)::text AS last_seen\nFROM public.stats s\nCROSS JOIN input\nWHERE s.app_id = $4\n  AND s.created_at >= $5::timestamptz\n  AND s.created_at < $6::timestamptz\n  AND (NOT input.has_actions OR s.action = ANY(input.actions))\n  AND (input.version_name IS NULL OR s.version_name = input.version_name)\nGROUP BY s.action, s.device_id\nORDER BY COUNT(*) DESC\nLIMIT 30",
  order: ["hasActions","actions","versionName","appId","startDate","endDate"],
  marks: [[29,31],[61,63],[103,105],[398,400],[423,425],[460,462]],
  inputs: {"hasActions":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"actions":{"type":{"kind":"array","element":{"type":{"kind":"enum","type":{"kind":"string"},"values":[{"value":"delete"},{"value":"reset"},{"value":"set"},{"value":"get"},{"value":"set_fail"},{"value":"update_fail"},{"value":"download_fail"},{"value":"windows_path_fail"},{"value":"canonical_path_fail"},{"value":"directory_path_fail"},{"value":"unzip_fail"},{"value":"low_mem_fail"},{"value":"download_10"},{"value":"download_20"},{"value":"download_30"},{"value":"download_40"},{"value":"download_50"},{"value":"download_60"},{"value":"download_70"},{"value":"download_80"},{"value":"download_90"},{"value":"download_complete"},{"value":"decrypt_fail"},{"value":"app_moved_to_foreground"},{"value":"app_moved_to_background"},{"value":"uninstall"},{"value":"needPlanUpgrade"},{"value":"missingBundle"},{"value":"noNew"},{"value":"disablePlatformIos"},{"value":"disablePlatformAndroid"},{"value":"disableAutoUpdateToMajor"},{"value":"cannotUpdateViaPrivateChannel"},{"value":"disableAutoUpdateToMinor"},{"value":"disableAutoUpdateToPatch"},{"value":"channelMisconfigured"},{"value":"disableAutoUpdateMetadata"},{"value":"disableAutoUpdateUnderNative"},{"value":"disableDevBuild"},{"value":"disableEmulator"},{"value":"cannotGetBundle"},{"value":"checksum_fail"},{"value":"NoChannelOrOverride"},{"value":"setChannel"},{"value":"getChannel"},{"value":"rateLimited"},{"value":"disableAutoUpdate"},{"value":"keyMismatch"},{"value":"ping"},{"value":"InvalidIp"},{"value":"blocked_by_server_url"},{"value":"download_manifest_start"},{"value":"download_manifest_complete"},{"value":"download_zip_start"},{"value":"download_zip_complete"},{"value":"download_manifest_file_fail"},{"value":"download_manifest_checksum_fail"},{"value":"download_manifest_brotli_fail"},{"value":"backend_refusal"},{"value":"download_0"},{"value":"disableProdBuild"},{"value":"disableDevice"},{"value":"disablePlatformElectron"},{"value":"customIdBlocked"},{"value":"app_crash"},{"value":"app_crash_native"},{"value":"app_anr"},{"value":"app_killed_low_memory"},{"value":"app_killed_excessive_resource_usage"},{"value":"app_initialization_failure"},{"value":"app_memory_warning"},{"value":"webview_javascript_error"},{"value":"webview_unhandled_rejection"},{"value":"webview_resource_error"},{"value":"webview_security_policy_violation"},{"value":"webview_unclean_restart"},{"value":"webview_render_process_gone"},{"value":"webview_content_process_terminated"},{"value":"os_version_changed"},{"value":"native_app_version_changed"},{"value":"finish_download_fail"},{"value":"checksum_required"},{"value":"manifest_path_fail"},{"value":"rate_limit_reached"},{"value":"set_next"},{"value":"insufficient_disk_space"},{"value":"app_launch_start"},{"value":"app_launch_ready"},{"value":"app_launch_timeout"},{"value":"webview_dom_content_loaded"},{"value":"webview_page_loaded"},{"value":"app_nav"},{"value":"channelPaused"},{"value":"update_check_error"}],"label":"public.stats_action"},"nullable":true},"label":"public._stats_action"},"kind":"text[]","nullable":false},"versionName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"startDate":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"endDate":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [["action","text"],["device_id","text"],["total","text"],["version_name","text"],["last_seen","text"]],
  row: (v) => ({ "action": v[0], "device_id": v[1], "total": v[2], "version_name": v[3], "last_seen": v[4] }),
  valueChecks: { time: reylo.timeCheck },
  outer: {"order":true,"limit":true},
  source: "supabase/functions/_backend/utils/queries/supabase/read_stats_insights_devices.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<readStatsInsightsDevices.Params, readStatsInsightsDevices.Row, "many", "postgres", readStatsInsightsDevices.QueryError> & QueryColumns<readStatsInsightsDevices.Row> & {
  readonly source: string;
  readonly "~standard": readStatsInsightsDevices.StandardQuery;
};
export declare namespace readStatsInsightsDevices {
  type Params = { hasActions: boolean; actions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[]; versionName?: string | null; appId: string; startDate: string; endDate: string };
  type Row = { action: string; device_id: string; total: string; version_name: string; last_seen: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "action"; decode(value: string): string }, { readonly name: "device_id"; decode(value: string): string }, { readonly name: "total"; decode(value: string): string }, { readonly name: "version_name"; decode(value: string): string }, { readonly name: "last_seen"; decode(value: string): string }] } }
}

export const readStatsInsightsSummary = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT\n    :hasActions::boolean AS has_actions,\n    :actions::public.stats_action[] AS actions,\n    :versionName::nullable(text) AS version_name\n)\nSELECT\n  COUNT(*)::text AS total,\n  COUNT(DISTINCT s.device_id)::text AS device_count,\n  COUNT(DISTINCT s.action)::text AS action_count\nFROM public.stats s\nCROSS JOIN input\nWHERE s.app_id = :appId\n  AND s.created_at >= :startDate::timestamptz\n  AND s.created_at < :endDate::timestamptz\n  AND (NOT input.has_actions OR s.action = ANY(input.actions))\n  AND (input.version_name IS NULL OR s.version_name = input.version_name)\n",
  params: ["hasActions","actions","versionName","appId","startDate","endDate"],
  cardinality: "one",
  readOnly: true,
  text: "WITH input AS (\n  SELECT\n    $1::boolean AS has_actions,\n    $2::public.stats_action[] AS actions,\n    $3::text AS version_name\n)\nSELECT\n  COUNT(*)::text AS total,\n  COUNT(DISTINCT s.device_id)::text AS device_count,\n  COUNT(DISTINCT s.action)::text AS action_count\nFROM public.stats s\nCROSS JOIN input\nWHERE s.app_id = $4\n  AND s.created_at >= $5::timestamptz\n  AND s.created_at < $6::timestamptz\n  AND (NOT input.has_actions OR s.action = ANY(input.actions))\n  AND (input.version_name IS NULL OR s.version_name = input.version_name)",
  order: ["hasActions","actions","versionName","appId","startDate","endDate"],
  marks: [[29,31],[61,63],[103,105],[320,322],[345,347],[382,384]],
  inputs: {"hasActions":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"actions":{"type":{"kind":"array","element":{"type":{"kind":"enum","type":{"kind":"string"},"values":[{"value":"delete"},{"value":"reset"},{"value":"set"},{"value":"get"},{"value":"set_fail"},{"value":"update_fail"},{"value":"download_fail"},{"value":"windows_path_fail"},{"value":"canonical_path_fail"},{"value":"directory_path_fail"},{"value":"unzip_fail"},{"value":"low_mem_fail"},{"value":"download_10"},{"value":"download_20"},{"value":"download_30"},{"value":"download_40"},{"value":"download_50"},{"value":"download_60"},{"value":"download_70"},{"value":"download_80"},{"value":"download_90"},{"value":"download_complete"},{"value":"decrypt_fail"},{"value":"app_moved_to_foreground"},{"value":"app_moved_to_background"},{"value":"uninstall"},{"value":"needPlanUpgrade"},{"value":"missingBundle"},{"value":"noNew"},{"value":"disablePlatformIos"},{"value":"disablePlatformAndroid"},{"value":"disableAutoUpdateToMajor"},{"value":"cannotUpdateViaPrivateChannel"},{"value":"disableAutoUpdateToMinor"},{"value":"disableAutoUpdateToPatch"},{"value":"channelMisconfigured"},{"value":"disableAutoUpdateMetadata"},{"value":"disableAutoUpdateUnderNative"},{"value":"disableDevBuild"},{"value":"disableEmulator"},{"value":"cannotGetBundle"},{"value":"checksum_fail"},{"value":"NoChannelOrOverride"},{"value":"setChannel"},{"value":"getChannel"},{"value":"rateLimited"},{"value":"disableAutoUpdate"},{"value":"keyMismatch"},{"value":"ping"},{"value":"InvalidIp"},{"value":"blocked_by_server_url"},{"value":"download_manifest_start"},{"value":"download_manifest_complete"},{"value":"download_zip_start"},{"value":"download_zip_complete"},{"value":"download_manifest_file_fail"},{"value":"download_manifest_checksum_fail"},{"value":"download_manifest_brotli_fail"},{"value":"backend_refusal"},{"value":"download_0"},{"value":"disableProdBuild"},{"value":"disableDevice"},{"value":"disablePlatformElectron"},{"value":"customIdBlocked"},{"value":"app_crash"},{"value":"app_crash_native"},{"value":"app_anr"},{"value":"app_killed_low_memory"},{"value":"app_killed_excessive_resource_usage"},{"value":"app_initialization_failure"},{"value":"app_memory_warning"},{"value":"webview_javascript_error"},{"value":"webview_unhandled_rejection"},{"value":"webview_resource_error"},{"value":"webview_security_policy_violation"},{"value":"webview_unclean_restart"},{"value":"webview_render_process_gone"},{"value":"webview_content_process_terminated"},{"value":"os_version_changed"},{"value":"native_app_version_changed"},{"value":"finish_download_fail"},{"value":"checksum_required"},{"value":"manifest_path_fail"},{"value":"rate_limit_reached"},{"value":"set_next"},{"value":"insufficient_disk_space"},{"value":"app_launch_start"},{"value":"app_launch_ready"},{"value":"app_launch_timeout"},{"value":"webview_dom_content_loaded"},{"value":"webview_page_loaded"},{"value":"app_nav"},{"value":"channelPaused"},{"value":"update_check_error"}],"label":"public.stats_action"},"nullable":true},"label":"public._stats_action"},"kind":"text[]","nullable":false},"versionName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"startDate":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"endDate":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [["total","text"],["device_count","text"],["action_count","text"]],
  row: (v) => ({ "total": v[0], "device_count": v[1], "action_count": v[2] }),
  valueChecks: { time: reylo.timeCheck },
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/read_stats_insights_summary.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<readStatsInsightsSummary.Params, readStatsInsightsSummary.Row, "one", "postgres", readStatsInsightsSummary.QueryError> & QueryColumns<readStatsInsightsSummary.Row> & {
  readonly source: string;
  readonly "~standard": readStatsInsightsSummary.StandardQuery;
};
export declare namespace readStatsInsightsSummary {
  type Params = { hasActions: boolean; actions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[]; versionName?: string | null; appId: string; startDate: string; endDate: string };
  type Row = { total: string; device_count: string; action_count: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "total"; decode(value: string): string }, { readonly name: "device_count"; decode(value: string): string }, { readonly name: "action_count"; decode(value: string): string }] } }
}

export const readStatsInsightsVersions = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT\n    :hasActions::boolean AS has_actions,\n    :actions::public.stats_action[] AS actions,\n    :versionName::nullable(text) AS version_name\n)\nSELECT\n  s.action::text AS action,\n  COALESCE(NULLIF(s.version_name, ''), 'unknown') AS version_name,\n  COUNT(*)::text AS total,\n  COUNT(DISTINCT s.device_id)::text AS device_count,\n  MAX(s.created_at)::text AS last_seen\nFROM public.stats s\nCROSS JOIN input\nWHERE s.app_id = :appId\n  AND s.created_at >= :startDate::timestamptz\n  AND s.created_at < :endDate::timestamptz\n  AND (NOT input.has_actions OR s.action = ANY(input.actions))\n  AND (input.version_name IS NULL OR s.version_name = input.version_name)\nGROUP BY s.action, COALESCE(NULLIF(s.version_name, ''), 'unknown')\nORDER BY COUNT(*) DESC\nLIMIT 30\n",
  params: ["hasActions","actions","versionName","appId","startDate","endDate"],
  cardinality: "many",
  readOnly: true,
  text: "WITH input AS (\n  SELECT\n    $1::boolean AS has_actions,\n    $2::public.stats_action[] AS actions,\n    $3::text AS version_name\n)\nSELECT\n  s.action::text AS action,\n  COALESCE(NULLIF(s.version_name, ''), 'unknown') AS version_name,\n  COUNT(*)::text AS total,\n  COUNT(DISTINCT s.device_id)::text AS device_count,\n  MAX(s.created_at)::text AS last_seen\nFROM public.stats s\nCROSS JOIN input\nWHERE s.app_id = $4\n  AND s.created_at >= $5::timestamptz\n  AND s.created_at < $6::timestamptz\n  AND (NOT input.has_actions OR s.action = ANY(input.actions))\n  AND (input.version_name IS NULL OR s.version_name = input.version_name)\nGROUP BY s.action, COALESCE(NULLIF(s.version_name, ''), 'unknown')\nORDER BY COUNT(*) DESC\nLIMIT 30",
  order: ["hasActions","actions","versionName","appId","startDate","endDate"],
  marks: [[29,31],[61,63],[103,105],[405,407],[430,432],[467,469]],
  inputs: {"hasActions":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"actions":{"type":{"kind":"array","element":{"type":{"kind":"enum","type":{"kind":"string"},"values":[{"value":"delete"},{"value":"reset"},{"value":"set"},{"value":"get"},{"value":"set_fail"},{"value":"update_fail"},{"value":"download_fail"},{"value":"windows_path_fail"},{"value":"canonical_path_fail"},{"value":"directory_path_fail"},{"value":"unzip_fail"},{"value":"low_mem_fail"},{"value":"download_10"},{"value":"download_20"},{"value":"download_30"},{"value":"download_40"},{"value":"download_50"},{"value":"download_60"},{"value":"download_70"},{"value":"download_80"},{"value":"download_90"},{"value":"download_complete"},{"value":"decrypt_fail"},{"value":"app_moved_to_foreground"},{"value":"app_moved_to_background"},{"value":"uninstall"},{"value":"needPlanUpgrade"},{"value":"missingBundle"},{"value":"noNew"},{"value":"disablePlatformIos"},{"value":"disablePlatformAndroid"},{"value":"disableAutoUpdateToMajor"},{"value":"cannotUpdateViaPrivateChannel"},{"value":"disableAutoUpdateToMinor"},{"value":"disableAutoUpdateToPatch"},{"value":"channelMisconfigured"},{"value":"disableAutoUpdateMetadata"},{"value":"disableAutoUpdateUnderNative"},{"value":"disableDevBuild"},{"value":"disableEmulator"},{"value":"cannotGetBundle"},{"value":"checksum_fail"},{"value":"NoChannelOrOverride"},{"value":"setChannel"},{"value":"getChannel"},{"value":"rateLimited"},{"value":"disableAutoUpdate"},{"value":"keyMismatch"},{"value":"ping"},{"value":"InvalidIp"},{"value":"blocked_by_server_url"},{"value":"download_manifest_start"},{"value":"download_manifest_complete"},{"value":"download_zip_start"},{"value":"download_zip_complete"},{"value":"download_manifest_file_fail"},{"value":"download_manifest_checksum_fail"},{"value":"download_manifest_brotli_fail"},{"value":"backend_refusal"},{"value":"download_0"},{"value":"disableProdBuild"},{"value":"disableDevice"},{"value":"disablePlatformElectron"},{"value":"customIdBlocked"},{"value":"app_crash"},{"value":"app_crash_native"},{"value":"app_anr"},{"value":"app_killed_low_memory"},{"value":"app_killed_excessive_resource_usage"},{"value":"app_initialization_failure"},{"value":"app_memory_warning"},{"value":"webview_javascript_error"},{"value":"webview_unhandled_rejection"},{"value":"webview_resource_error"},{"value":"webview_security_policy_violation"},{"value":"webview_unclean_restart"},{"value":"webview_render_process_gone"},{"value":"webview_content_process_terminated"},{"value":"os_version_changed"},{"value":"native_app_version_changed"},{"value":"finish_download_fail"},{"value":"checksum_required"},{"value":"manifest_path_fail"},{"value":"rate_limit_reached"},{"value":"set_next"},{"value":"insufficient_disk_space"},{"value":"app_launch_start"},{"value":"app_launch_ready"},{"value":"app_launch_timeout"},{"value":"webview_dom_content_loaded"},{"value":"webview_page_loaded"},{"value":"app_nav"},{"value":"channelPaused"},{"value":"update_check_error"}],"label":"public.stats_action"},"nullable":true},"label":"public._stats_action"},"kind":"text[]","nullable":false},"versionName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"startDate":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"endDate":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [["action","text"],["version_name","text"],["total","text"],["device_count","text"],["last_seen","text"]],
  row: (v) => ({ "action": v[0], "version_name": v[1], "total": v[2], "device_count": v[3], "last_seen": v[4] }),
  valueChecks: { time: reylo.timeCheck },
  outer: {"order":true,"limit":true},
  source: "supabase/functions/_backend/utils/queries/supabase/read_stats_insights_versions.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<readStatsInsightsVersions.Params, readStatsInsightsVersions.Row, "many", "postgres", readStatsInsightsVersions.QueryError> & QueryColumns<readStatsInsightsVersions.Row> & {
  readonly source: string;
  readonly "~standard": readStatsInsightsVersions.StandardQuery;
};
export declare namespace readStatsInsightsVersions {
  type Params = { hasActions: boolean; actions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[]; versionName?: string | null; appId: string; startDate: string; endDate: string };
  type Row = { action: string; version_name: string; total: string; device_count: string; last_seen: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "action"; decode(value: string): string }, { readonly name: "version_name"; decode(value: string): string }, { readonly name: "total"; decode(value: string): string }, { readonly name: "device_count"; decode(value: string): string }, { readonly name: "last_seen"; decode(value: string): string }] } }
}

export const readVersionUsageRpc = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.read_version_usage(\n  p_app_id => :appId::varchar,\n  p_period_start => :periodStart::timestamp,\n  p_period_end => :periodEnd::timestamp,\n  p_channel_name => :channelName::nullable(text),\n  p_channel_id => :channelId::nullable(int8)\n)\n",
  params: ["appId","periodStart","periodEnd","channelName","channelId"],
  cardinality: "many",
  text: "SELECT *\nFROM public.read_version_usage(\n  p_app_id => $1::varchar,\n  p_period_start => $2::timestamp,\n  p_period_end => $3::timestamp,\n  p_channel_name => $4::text,\n  p_channel_id => $5::int8\n)",
  order: ["appId","periodStart","periodEnd","channelName","channelId"],
  marks: [[55,57],[88,90],[121,123],[156,158],[184,186]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"periodStart":{"type":{"kind":"datetime","tick":"1/1000000","min":"-4713-11-24T00:00:00","max":"+294276-12-31T23:59:59.999999","infinity":true,"label":"timestamp"},"kind":"timestamp","nullable":false},"periodEnd":{"type":{"kind":"datetime","tick":"1/1000000","min":"-4713-11-24T00:00:00","max":"+294276-12-31T23:59:59.999999","infinity":true,"label":"timestamp"},"kind":"timestamp","nullable":false},"channelName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"channelId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":true}},
  columns: [["app_id","text"],["version_name","text"],["date","timestamp"],["get","int8"],["fail","int8"],["install","int8"],["uninstall","int8"]],
  readers: { int8: reylo.readInt8, timestamp: reylo.readTimestamp },
  row: (v) => ({ "app_id": v[0], "version_name": v[1], "date": v[2], "get": v[3], "fail": v[4], "install": v[5], "uninstall": v[6] }),
  valueChecks: { time: reylo.timeCheck },
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/read_version_usage_rpc.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<readVersionUsageRpc.Params, readVersionUsageRpc.Row, "many", "postgres", readVersionUsageRpc.QueryError> & QueryColumns<readVersionUsageRpc.Row> & {
  readonly source: string;
  readonly "~standard": readVersionUsageRpc.StandardQuery;
};
export declare namespace readVersionUsageRpc {
  type Params = { appId: string; periodStart: string; periodEnd: string; channelName?: string | null; channelId?: number | bigint | string | null };
  type Row = { app_id: string | null; version_name: string | null; date: string | null; get: bigint | null; fail: bigint | null; install: bigint | null; uninstall: bigint | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "version_name"; decode(value: string): string }, { readonly name: "date"; decode(value: string): string }, { readonly name: "get"; decode(value: string): bigint }, { readonly name: "fail"; decode(value: string): bigint }, { readonly name: "install"; decode(value: string): bigint }, { readonly name: "uninstall"; decode(value: string): bigint }] } }
}

export const reconcileAndUpsertChannelDevice = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT\n    :appId::varchar AS app_id,\n    :channelId::bigint AS channel_id,\n    :deviceId::text AS device_id,\n    :ownerOrg::nullable(uuid) AS owner_org,\n    :isSelfSet::boolean AS is_self_set,\n    :rawDeviceId::text AS raw_device_id\n),\nremaining_legacy AS (\n  SELECT 1\n  FROM public.channel_devices cd\n  CROSS JOIN input\n  WHERE cd.app_id = input.app_id\n    AND cd.device_id <> input.device_id\n    AND (cd.device_id = input.raw_device_id OR LOWER(BTRIM(cd.device_id, E' \t\r\n')) = input.device_id)\n  LIMIT 1\n),\nupserted AS (\n  INSERT INTO public.channel_devices (app_id, channel_id, device_id, owner_org, is_self_set)\n  SELECT input.app_id, input.channel_id, input.device_id, input.owner_org, input.is_self_set\n  FROM input\n  WHERE NOT EXISTS (SELECT 1 FROM remaining_legacy)\n  ON CONFLICT (app_id, device_id) DO UPDATE SET\n    channel_id = EXCLUDED.channel_id,\n    owner_org = EXCLUDED.owner_org,\n    is_self_set = EXCLUDED.is_self_set\n  WHERE channel_devices.channel_id IS DISTINCT FROM EXCLUDED.channel_id\n    OR channel_devices.owner_org IS DISTINCT FROM EXCLUDED.owner_org\n    OR channel_devices.is_self_set IS DISTINCT FROM EXCLUDED.is_self_set\n  RETURNING device_id\n)\nSELECT EXISTS (SELECT 1 FROM remaining_legacy) AS has_legacy_conflict\n",
  params: ["appId","channelId","deviceId","ownerOrg","isSelfSet","rawDeviceId"],
  cardinality: "one",
  text: "WITH input AS (\n  SELECT\n    $1::varchar AS app_id,\n    $2::bigint AS channel_id,\n    $3::text AS device_id,\n    $4::uuid AS owner_org,\n    $5::boolean AS is_self_set,\n    $6::text AS raw_device_id\n),\nremaining_legacy AS (\n  SELECT 1\n  FROM public.channel_devices cd\n  CROSS JOIN input\n  WHERE cd.app_id = input.app_id\n    AND cd.device_id <> input.device_id\n    AND (cd.device_id = input.raw_device_id OR LOWER(BTRIM(cd.device_id, E' \t\r\n')) = input.device_id)\n  LIMIT 1\n),\nupserted AS (\n  INSERT INTO public.channel_devices (app_id, channel_id, device_id, owner_org, is_self_set)\n  SELECT input.app_id, input.channel_id, input.device_id, input.owner_org, input.is_self_set\n  FROM input\n  WHERE NOT EXISTS (SELECT 1 FROM remaining_legacy)\n  ON CONFLICT (app_id, device_id) DO UPDATE SET\n    channel_id = EXCLUDED.channel_id,\n    owner_org = EXCLUDED.owner_org,\n    is_self_set = EXCLUDED.is_self_set\n  WHERE channel_devices.channel_id IS DISTINCT FROM EXCLUDED.channel_id\n    OR channel_devices.owner_org IS DISTINCT FROM EXCLUDED.owner_org\n    OR channel_devices.is_self_set IS DISTINCT FROM EXCLUDED.is_self_set\n  RETURNING device_id\n)\nSELECT EXISTS (SELECT 1 FROM remaining_legacy) AS has_legacy_conflict",
  order: ["appId","channelId","deviceId","ownerOrg","isSelfSet","rawDeviceId"],
  marks: [[29,31],[56,58],[86,88],[113,115],[140,142],[172,174]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"channelId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"deviceId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true},"isSelfSet":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"rawDeviceId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["has_legacy_conflict","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "has_legacy_conflict": v[0] }),
  outer: {"writes":true},
  source: "supabase/functions/_backend/utils/queries/supabase/reconcile_and_upsert_channel_device.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<reconcileAndUpsertChannelDevice.Params, reconcileAndUpsertChannelDevice.Row, "one", "postgres", reconcileAndUpsertChannelDevice.QueryError> & QueryColumns<reconcileAndUpsertChannelDevice.Row> & {
  readonly source: string;
  readonly "~standard": reconcileAndUpsertChannelDevice.StandardQuery;
};
export declare namespace reconcileAndUpsertChannelDevice {
  type Params = { appId: string; channelId: number | bigint | string; deviceId: string; ownerOrg?: string | null; isSelfSet: boolean; rawDeviceId: string };
  type Row = { has_legacy_conflict: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "has_legacy_conflict"; decode(value: string): boolean }] } }
}

export const recordAppCicdDeploy = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.record_app_cicd_deploy(\n  :appId,\n  :product,\n  :apikeyRbacId::nullable(uuid),\n  :provider::nullable(text)\n) AS recorded\n",
  params: ["appId","product","apikeyRbacId","provider"],
  cardinality: "one",
  text: "SELECT public.record_app_cicd_deploy(\n  $1,\n  $2,\n  $3::uuid,\n  $4::text\n) AS recorded",
  order: ["appId","product","apikeyRbacId","provider"],
  marks: [[40,42],[46,48],[52,54],[64,66]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"product":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"apikeyRbacId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true},"provider":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true}},
  columns: [["recorded","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "recorded": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/cicd_detection/record_app_cicd_deploy.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<recordAppCicdDeploy.Params, recordAppCicdDeploy.Row, "one", "postgres", recordAppCicdDeploy.QueryError> & QueryColumns<recordAppCicdDeploy.Row> & {
  readonly source: string;
  readonly "~standard": recordAppCicdDeploy.StandardQuery;
};
export declare namespace recordAppCicdDeploy {
  type Params = { appId: string; product: string; apikeyRbacId?: string | null; provider?: string | null };
  type Row = { recorded: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "recorded"; decode(value: string): boolean }] } }
}

export const recordBuildTime = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.record_build_time(\n  p_org_id => :orgId::uuid,\n  p_user_id => :userId::uuid,\n  p_build_id => :buildId::varchar,\n  p_platform => :platform::varchar,\n  p_build_time_unit => :buildTimeSeconds::bigint,\n  p_app_id => :appId::varchar\n) AS result\n",
  params: ["orgId","userId","buildId","platform","buildTimeSeconds","appId"],
  cardinality: "one",
  text: "SELECT public.record_build_time(\n  p_org_id => $1::uuid,\n  p_user_id => $2::uuid,\n  p_build_id => $3::varchar,\n  p_platform => $4::varchar,\n  p_build_time_unit => $5::bigint,\n  p_app_id => $6::varchar\n) AS result",
  order: ["orgId","userId","buildId","platform","buildTimeSeconds","appId"],
  marks: [[47,49],[72,74],[98,100],[127,129],[163,165],[189,191]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"buildId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"platform":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"buildTimeSeconds":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false}},
  columns: [["result","text"]],
  row: (v) => ({ "result": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/record_build_time.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<recordBuildTime.Params, recordBuildTime.Row, "one", "postgres", recordBuildTime.QueryError> & QueryColumns<recordBuildTime.Row> & {
  readonly source: string;
  readonly "~standard": recordBuildTime.StandardQuery;
};
export declare namespace recordBuildTime {
  type Params = { orgId: string; userId: string; buildId: string; platform: string; buildTimeSeconds: number | bigint | string; appId: string };
  type Row = { result: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "result"; decode(value: string): string }] } }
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
  source: "supabase/functions/_backend/utils/queries/notifications/rollback_inserted_notification_claim.sql",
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
  source: "supabase/functions/_backend/utils/queries/notifications/rollback_updated_notification_claim.sql",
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

export const scheduleWebhookDeliveryRetry = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.webhook_deliveries\nSET next_retry_at = :nextRetryAt::timestamptz,\n    status = 'pending'\nWHERE id = :deliveryId\n",
  params: ["nextRetryAt","deliveryId"],
  cardinality: "none",
  text: "UPDATE public.webhook_deliveries\nSET next_retry_at = $1::timestamptz,\n    status = 'pending'\nWHERE id = $2",
  order: ["nextRetryAt","deliveryId"],
  marks: [[53,55],[104,106]],
  inputs: {"nextRetryAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"deliveryId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/utils/queries/webhook/schedule_webhook_delivery_retry.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<scheduleWebhookDeliveryRetry.Params, scheduleWebhookDeliveryRetry.Row, "none", "postgres", scheduleWebhookDeliveryRetry.QueryError> & QueryColumns<scheduleWebhookDeliveryRetry.Row> & {
  readonly source: string;
  readonly "~standard": scheduleWebhookDeliveryRetry.StandardQuery;
};
export declare namespace scheduleWebhookDeliveryRetry {
  type Params = { nextRetryAt: string; deliveryId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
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
  source: "supabase/functions/_backend/utils/queries/pg/select_one.sql",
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

export const setBuildTimeExceededByOrg = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.set_build_time_exceeded_by_org(org_id => :orgId::uuid, disabled => :disabled::boolean)\n",
  params: ["orgId","disabled"],
  cardinality: "one",
  value: true,
  text: "SELECT public.set_build_time_exceeded_by_org(org_id => $1::uuid, disabled => $2::boolean)",
  order: ["orgId","disabled"],
  marks: [[55,57],[77,79]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"disabled":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false}},
  columns: [["set_build_time_exceeded_by_org","text"]],
  row: (v) => ({ "set_build_time_exceeded_by_org": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/set_build_time_exceeded_by_org.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<setBuildTimeExceededByOrg.Params, setBuildTimeExceededByOrg.Row, "one", "postgres", setBuildTimeExceededByOrg.QueryError> & QueryColumns<setBuildTimeExceededByOrg.Row> & {
  readonly source: string;
  readonly "~standard": setBuildTimeExceededByOrg.StandardQuery;
};
export declare namespace setBuildTimeExceededByOrg {
  type Params = { orgId: string; disabled: boolean };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "set_build_time_exceeded_by_org"; decode(value: string): string }] } }
}

export const setCreateApikeyLockTimeout = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT pg_catalog.set_config('lock_timeout', '5s', true) AS timeout\n",
  params: [],
  cardinality: "one",
  text: "SELECT pg_catalog.set_config('lock_timeout', '5s', true) AS timeout",
  order: [],
  marks: [],
  inputs: {},
  columns: [["timeout","text"]],
  row: (v) => ({ "timeout": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/set_create_apikey_lock_timeout.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<setCreateApikeyLockTimeout.Params, setCreateApikeyLockTimeout.Row, "one", "postgres", setCreateApikeyLockTimeout.QueryError> & QueryColumns<setCreateApikeyLockTimeout.Row> & {
  readonly source: string;
  readonly "~standard": setCreateApikeyLockTimeout.StandardQuery;
};
export declare namespace setCreateApikeyLockTimeout {
  type Params = Record<string, never>;
  type Row = { timeout: string | null };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "timeout"; decode(value: string): string }] } }
}

export const setManifestCleanupLockTimeout = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT pg_catalog.set_config('lock_timeout', '2s', true) AS timeout\n",
  params: [],
  cardinality: "one",
  text: "SELECT pg_catalog.set_config('lock_timeout', '2s', true) AS timeout",
  order: [],
  marks: [],
  inputs: {},
  columns: [["timeout","text"]],
  row: (v) => ({ "timeout": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/manifest_cleanup/set_manifest_cleanup_lock_timeout.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<setManifestCleanupLockTimeout.Params, setManifestCleanupLockTimeout.Row, "one", "postgres", setManifestCleanupLockTimeout.QueryError> & QueryColumns<setManifestCleanupLockTimeout.Row> & {
  readonly source: string;
  readonly "~standard": setManifestCleanupLockTimeout.StandardQuery;
};
export declare namespace setManifestCleanupLockTimeout {
  type Params = Record<string, never>;
  type Row = { timeout: string | null };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "timeout"; decode(value: string): string }] } }
}

export const setManifestCleanupStatementTimeout = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT pg_catalog.set_config('statement_timeout', '15s', true) AS timeout\n",
  params: [],
  cardinality: "one",
  text: "SELECT pg_catalog.set_config('statement_timeout', '15s', true) AS timeout",
  order: [],
  marks: [],
  inputs: {},
  columns: [["timeout","text"]],
  row: (v) => ({ "timeout": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/manifest_cleanup/set_manifest_cleanup_statement_timeout.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<setManifestCleanupStatementTimeout.Params, setManifestCleanupStatementTimeout.Row, "one", "postgres", setManifestCleanupStatementTimeout.QueryError> & QueryColumns<setManifestCleanupStatementTimeout.Row> & {
  readonly source: string;
  readonly "~standard": setManifestCleanupStatementTimeout.StandardQuery;
};
export declare namespace setManifestCleanupStatementTimeout {
  type Params = Record<string, never>;
  type Row = { timeout: string | null };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "timeout"; decode(value: string): string }] } }
}

export const setRequestApikeyHeader = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT pg_catalog.set_config('request.headers', :headers, true) AS headers\n",
  params: ["headers"],
  cardinality: "one",
  text: "SELECT pg_catalog.set_config('request.headers', $1, true) AS headers",
  order: ["headers"],
  marks: [[48,50]],
  inputs: {"headers":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["headers","text"]],
  row: (v) => ({ "headers": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/pg_rls/set_request_apikey_header.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<setRequestApikeyHeader.Params, setRequestApikeyHeader.Row, "one", "postgres", setRequestApikeyHeader.QueryError> & QueryColumns<setRequestApikeyHeader.Row> & {
  readonly source: string;
  readonly "~standard": setRequestApikeyHeader.StandardQuery;
};
export declare namespace setRequestApikeyHeader {
  type Params = { headers: string };
  type Row = { headers: string | null };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "headers"; decode(value: string): string }] } }
}

export const setStripeInfoMauExceeded = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.stripe_info\nSET mau_exceeded = :disabled\nWHERE customer_id = :customerId\nRETURNING customer_id\n",
  params: ["disabled","customerId"],
  cardinality: "maybeOne",
  text: "UPDATE public.stripe_info\nSET mau_exceeded = $1\nWHERE customer_id = $2\nRETURNING customer_id",
  order: ["disabled","customerId"],
  marks: [[45,47],[68,70]],
  inputs: {"disabled":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":true},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["customer_id","text"]],
  row: (v) => ({ "customer_id": v[0] }),
  source: "supabase/functions/_backend/utils/queries/supabase/set_stripe_info_mau_exceeded.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<setStripeInfoMauExceeded.Params, setStripeInfoMauExceeded.Row, "maybeOne", "postgres", setStripeInfoMauExceeded.QueryError> & QueryColumns<setStripeInfoMauExceeded.Row> & {
  readonly source: string;
  readonly "~standard": setStripeInfoMauExceeded.StandardQuery;
};
export declare namespace setStripeInfoMauExceeded {
  type Params = { disabled?: boolean | null; customerId: string };
  type Row = { customer_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "customer_id"; decode(value: string): string }] } }
}

export const setStripeInfoStorageExceeded = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.stripe_info\nSET storage_exceeded = :disabled\nWHERE customer_id = :customerId\nRETURNING customer_id\n",
  params: ["disabled","customerId"],
  cardinality: "maybeOne",
  text: "UPDATE public.stripe_info\nSET storage_exceeded = $1\nWHERE customer_id = $2\nRETURNING customer_id",
  order: ["disabled","customerId"],
  marks: [[49,51],[72,74]],
  inputs: {"disabled":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":true},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["customer_id","text"]],
  row: (v) => ({ "customer_id": v[0] }),
  source: "supabase/functions/_backend/utils/queries/supabase/set_stripe_info_storage_exceeded.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<setStripeInfoStorageExceeded.Params, setStripeInfoStorageExceeded.Row, "maybeOne", "postgres", setStripeInfoStorageExceeded.QueryError> & QueryColumns<setStripeInfoStorageExceeded.Row> & {
  readonly source: string;
  readonly "~standard": setStripeInfoStorageExceeded.StandardQuery;
};
export declare namespace setStripeInfoStorageExceeded {
  type Params = { disabled?: boolean | null; customerId: string };
  type Row = { customer_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "customer_id"; decode(value: string): string }] } }
}

export const shouldSkipVersionNotifications = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH capgo_fresh_read AS (SELECT now()),\ninput AS (\n  SELECT :deploymentId::nullable(int8) AS deployment_id\n)\nSELECT (\n  COALESCE(v.deleted, false) OR v.deleted_at IS NOT NULL\n  OR EXISTS (\n    SELECT 1 FROM public.onboarding_demo_data demo\n    WHERE demo.app_id = v.app_id\n      AND demo.relation_name = 'app_versions'\n      AND demo.row_key = v.id::text\n  )\n  OR EXISTS (\n    SELECT 1 FROM public.onboarding_demo_data demo\n    WHERE demo.app_id = v.app_id\n      AND demo.relation_name = 'deploy_history'\n      AND demo.row_key = input.deployment_id::text\n  )\n  OR CASE\n    WHEN v.storage_provider = 'r2'\n      AND v.r2_path IS NULL AND v.external_url IS NULL\n      AND v.checksum IS NULL AND v.session_key IS NULL\n    THEN COALESCE((\n      SELECT bool_and(COALESCE(starts_with(paths.s3_path, 'demo/' || v.app_id || '/'), false))\n      FROM (\n        SELECT m.s3_path FROM public.manifest m WHERE m.app_version_id = v.id\n        UNION ALL\n        SELECT df.s3_path\n        FROM public.version_files vf\n        CROSS JOIN LATERAL pg_catalog.unnest(vf.file_ids) AS entry(file_id)\n        INNER JOIN public.delta_files df ON df.id = entry.file_id\n        WHERE vf.app_version_id = v.id\n        UNION ALL\n        SELECT entry.s3_path FROM pg_catalog.unnest(v.manifest) entry\n      ) paths\n    ), false)\n    ELSE false\n  END\n) AS skip_notifications\nFROM public.app_versions v\nCROSS JOIN input\nWHERE v.id = :versionId AND v.app_id = :appId\n  AND (input.deployment_id IS NULL OR EXISTS (\n    SELECT 1 FROM public.deploy_history deployment\n    WHERE deployment.id = input.deployment_id AND deployment.app_id = v.app_id\n      AND deployment.version_id = v.id\n  ))\n",
  params: ["deploymentId","versionId","appId"],
  cardinality: "maybeOne",
  text: "WITH capgo_fresh_read AS (SELECT now()),\ninput AS (\n  SELECT $1::int8 AS deployment_id\n)\nSELECT (\n  COALESCE(v.deleted, false) OR v.deleted_at IS NOT NULL\n  OR EXISTS (\n    SELECT 1 FROM public.onboarding_demo_data demo\n    WHERE demo.app_id = v.app_id\n      AND demo.relation_name = 'app_versions'\n      AND demo.row_key = v.id::text\n  )\n  OR EXISTS (\n    SELECT 1 FROM public.onboarding_demo_data demo\n    WHERE demo.app_id = v.app_id\n      AND demo.relation_name = 'deploy_history'\n      AND demo.row_key = input.deployment_id::text\n  )\n  OR CASE\n    WHEN v.storage_provider = 'r2'\n      AND v.r2_path IS NULL AND v.external_url IS NULL\n      AND v.checksum IS NULL AND v.session_key IS NULL\n    THEN COALESCE((\n      SELECT bool_and(COALESCE(starts_with(paths.s3_path, 'demo/' || v.app_id || '/'), false))\n      FROM (\n        SELECT m.s3_path FROM public.manifest m WHERE m.app_version_id = v.id\n        UNION ALL\n        SELECT df.s3_path\n        FROM public.version_files vf\n        CROSS JOIN LATERAL pg_catalog.unnest(vf.file_ids) AS entry(file_id)\n        INNER JOIN public.delta_files df ON df.id = entry.file_id\n        WHERE vf.app_version_id = v.id\n        UNION ALL\n        SELECT entry.s3_path FROM pg_catalog.unnest(v.manifest) entry\n      ) paths\n    ), false)\n    ELSE false\n  END\n) AS skip_notifications\nFROM public.app_versions v\nCROSS JOIN input\nWHERE v.id = $2 AND v.app_id = $3\n  AND (input.deployment_id IS NULL OR EXISTS (\n    SELECT 1 FROM public.deploy_history deployment\n    WHERE deployment.id = input.deployment_id AND deployment.app_id = v.app_id\n      AND deployment.version_id = v.id\n  ))",
  order: ["deploymentId","versionId","appId"],
  marks: [[61,63],[1381,1383],[1399,1401]],
  inputs: {"deploymentId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":true},"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["skip_notifications","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "skip_notifications": v[0] }),
  outer: {},
  source: "supabase/functions/_backend/utils/queries/version_notifications/should_skip_version_notifications.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<shouldSkipVersionNotifications.Params, shouldSkipVersionNotifications.Row, "maybeOne", "postgres", shouldSkipVersionNotifications.QueryError> & QueryColumns<shouldSkipVersionNotifications.Row> & {
  readonly source: string;
  readonly "~standard": shouldSkipVersionNotifications.StandardQuery;
};
export declare namespace shouldSkipVersionNotifications {
  type Params = { deploymentId?: number | bigint | string | null; versionId: number | bigint | string; appId: string };
  type Row = { skip_notifications: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "skip_notifications"; decode(value: string): boolean }] } }
}

export const softDeleteLockedBundles = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.app_versions AS v\nSET deleted = true\nWHERE v.app_id = :appId\n  AND v.id = ANY(:ids::bigint[])\n  AND v.deleted = false\n  AND (:ignoreChannel::boolean OR NOT EXISTS (\n    SELECT 1\n    FROM public.channels AS ch\n    WHERE ch.app_id = v.app_id\n      AND (ch.version = v.id OR ch.rollout_version = v.id)\n  ))\nRETURNING v.id\n",
  params: ["appId","ids","ignoreChannel"],
  cardinality: "many",
  text: "UPDATE public.app_versions AS v\nSET deleted = true\nWHERE v.app_id = $1\n  AND v.id = ANY($2::bigint[])\n  AND v.deleted = false\n  AND ($3::boolean OR NOT EXISTS (\n    SELECT 1\n    FROM public.channels AS ch\n    WHERE ch.app_id = v.app_id\n      AND (ch.version = v.id OR ch.rollout_version = v.id)\n  ))\nRETURNING v.id",
  order: ["appId","ids","ignoreChannel"],
  marks: [[68,70],[88,90],[133,135]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"ids":{"type":{"kind":"array","element":{"type":{"kind":"integer","bits":64,"label":"int8"},"nullable":true},"label":"_int8"},"kind":"int8[]","nullable":false},"ignoreChannel":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false}},
  columns: [["id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0] }),
  source: "supabase/functions/_backend/utils/queries/bundle_soft_delete/soft_delete_locked_bundles.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<softDeleteLockedBundles.Params, softDeleteLockedBundles.Row, "many", "postgres", softDeleteLockedBundles.QueryError> & QueryColumns<softDeleteLockedBundles.Row> & {
  readonly source: string;
  readonly "~standard": softDeleteLockedBundles.StandardQuery;
};
export declare namespace softDeleteLockedBundles {
  type Params = { appId: string; ids: (number | bigint | string)[]; ignoreChannel: boolean };
  type Row = { id: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }] } }
}

export const updateAppVersionManifestCount = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.app_versions\nSET manifest_count = :manifestCount, updated_at = now()\nWHERE id = :versionId\n",
  params: ["manifestCount","versionId"],
  cardinality: "none",
  text: "UPDATE public.app_versions\nSET manifest_count = $1, updated_at = now()\nWHERE id = $2",
  order: ["manifestCount","versionId"],
  marks: [[48,50],[82,84]],
  inputs: {"manifestCount":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false},"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/utils/queries/manifest_persist/update_app_version_manifest_count.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<updateAppVersionManifestCount.Params, updateAppVersionManifestCount.Row, "none", "postgres", updateAppVersionManifestCount.QueryError> & QueryColumns<updateAppVersionManifestCount.Row> & {
  readonly source: string;
  readonly "~standard": updateAppVersionManifestCount.StandardQuery;
};
export declare namespace updateAppVersionManifestCount {
  type Params = { manifestCount: number; versionId: number | bigint | string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const updateAppVersionManifestCountAndClearManifest = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.app_versions\nSET manifest_count = :manifestCount, updated_at = now(), manifest = NULL\nWHERE id = :versionId\n",
  params: ["manifestCount","versionId"],
  cardinality: "none",
  text: "UPDATE public.app_versions\nSET manifest_count = $1, updated_at = now(), manifest = NULL\nWHERE id = $2",
  order: ["manifestCount","versionId"],
  marks: [[48,50],[99,101]],
  inputs: {"manifestCount":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false},"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/utils/queries/manifest_persist/update_app_version_manifest_count_and_clear_manifest.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<updateAppVersionManifestCountAndClearManifest.Params, updateAppVersionManifestCountAndClearManifest.Row, "none", "postgres", updateAppVersionManifestCountAndClearManifest.QueryError> & QueryColumns<updateAppVersionManifestCountAndClearManifest.Row> & {
  readonly source: string;
  readonly "~standard": updateAppVersionManifestCountAndClearManifest.StandardQuery;
};
export declare namespace updateAppVersionManifestCountAndClearManifest {
  type Params = { manifestCount: number; versionId: number | bigint | string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const updateBuildLogCreatedAt = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.build_logs\nSET created_at = :completedAt::timestamptz\nWHERE org_id = :orgId AND build_id = :buildId\n",
  params: ["completedAt","orgId","buildId"],
  cardinality: "none",
  text: "UPDATE public.build_logs\nSET created_at = $1::timestamptz\nWHERE org_id = $2 AND build_id = $3",
  order: ["completedAt","orgId","buildId"],
  marks: [[42,44],[73,75],[91,93]],
  inputs: {"completedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"buildId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/utils/queries/supabase/update_build_log_created_at.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<updateBuildLogCreatedAt.Params, updateBuildLogCreatedAt.Row, "none", "postgres", updateBuildLogCreatedAt.QueryError> & QueryColumns<updateBuildLogCreatedAt.Row> & {
  readonly source: string;
  readonly "~standard": updateBuildLogCreatedAt.StandardQuery;
};
export declare namespace updateBuildLogCreatedAt {
  type Params = { completedAt: string; orgId: string; buildId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const updateMcpSubscription = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.webhooks\nSET secret = COALESCE(:secret::nullable(text), secret),\n    expires_at = :expiresAt::timestamptz,\n    enabled = true,\n    name = :name,\n    events = ARRAY[:eventName]::text[],\n    delivery_version = 'standard',\n    updated_at = now()\nWHERE id = :id\nRETURNING id, secret, xmin::text AS revision\n",
  params: ["secret","expiresAt","name","eventName","id"],
  cardinality: "maybeOne",
  text: "UPDATE public.webhooks\nSET secret = COALESCE($1::text, secret),\n    expires_at = $2::timestamptz,\n    enabled = true,\n    name = $3,\n    events = ARRAY[$4]::text[],\n    delivery_version = 'standard',\n    updated_at = now()\nWHERE id = $5\nRETURNING id, secret, xmin::text AS revision",
  order: ["secret","expiresAt","name","eventName","id"],
  marks: [[45,47],[81,83],[129,131],[152,154],[234,236]],
  inputs: {"secret":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"expiresAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"name":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"eventName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"id":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["secret","text"],["revision","text"]],
  row: (v) => ({ "id": v[0], "secret": v[1], "revision": v[2] }),
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/utils/queries/mcp_events/update_mcp_subscription.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<updateMcpSubscription.Params, updateMcpSubscription.Row, "maybeOne", "postgres", updateMcpSubscription.QueryError> & QueryColumns<updateMcpSubscription.Row> & {
  readonly source: string;
  readonly "~standard": updateMcpSubscription.StandardQuery;
};
export declare namespace updateMcpSubscription {
  type Params = { secret?: string | null; expiresAt: string; name: string; eventName: string; id: string };
  type Row = {
    id: string;
    /** Standard Webhooks HMAC-SHA256 secret in whsec_ base64 format. */
    secret: string;
    revision: string;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "secret"; decode(value: string): string }, { readonly name: "revision"; decode(value: string): string }] } }
}

export const updateMcpWebhookVerification = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.webhooks\nSET mcp_verified_at = :verifiedAt::nullable(timestamptz)\nWHERE id = :id\n  AND secret = :secret\n  AND xmin::text = :revision\nRETURNING id\n",
  params: ["verifiedAt","id","secret","revision"],
  cardinality: "maybeOne",
  text: "UPDATE public.webhooks\nSET mcp_verified_at = $1::timestamptz\nWHERE id = $2\n  AND secret = $3\n  AND xmin::text = $4\nRETURNING id",
  order: ["verifiedAt","id","secret","revision"],
  marks: [[45,47],[72,74],[90,92],[112,114]],
  inputs: {"verifiedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":true},"id":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"secret":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"revision":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/utils/queries/mcp_events/update_mcp_webhook_verification.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<updateMcpWebhookVerification.Params, updateMcpWebhookVerification.Row, "maybeOne", "postgres", updateMcpWebhookVerification.QueryError> & QueryColumns<updateMcpWebhookVerification.Row> & {
  readonly source: string;
  readonly "~standard": updateMcpWebhookVerification.StandardQuery;
};
export declare namespace updateMcpWebhookVerification {
  type Params = { verifiedAt?: string | null; id: string; secret: string; revision: string };
  type Row = { id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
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
  source: "supabase/functions/_backend/utils/queries/notifications/update_notification_claim.sql",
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

export const updateWebhookDeliveryAttemptCount = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.webhook_deliveries\nSET attempt_count = :attemptCount\nWHERE id = :deliveryId\n",
  params: ["attemptCount","deliveryId"],
  cardinality: "none",
  text: "UPDATE public.webhook_deliveries\nSET attempt_count = $1\nWHERE id = $2",
  order: ["attemptCount","deliveryId"],
  marks: [[53,55],[67,69]],
  inputs: {"attemptCount":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false},"deliveryId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/utils/queries/webhook/update_webhook_delivery_attempt_count.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<updateWebhookDeliveryAttemptCount.Params, updateWebhookDeliveryAttemptCount.Row, "none", "postgres", updateWebhookDeliveryAttemptCount.QueryError> & QueryColumns<updateWebhookDeliveryAttemptCount.Row> & {
  readonly source: string;
  readonly "~standard": updateWebhookDeliveryAttemptCount.StandardQuery;
};
export declare namespace updateWebhookDeliveryAttemptCount {
  type Params = { attemptCount: number; deliveryId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const updateWebhookDeliveryResult = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.webhook_deliveries\nSET status = :status,\n    response_status = :responseStatus::nullable(int4),\n    response_body = :responseBody::nullable(text),\n    completed_at = :completedAt::timestamptz,\n    duration_ms = :durationMs\nWHERE id = :deliveryId\n",
  params: ["status","responseStatus","responseBody","completedAt","durationMs","deliveryId"],
  cardinality: "none",
  text: "UPDATE public.webhook_deliveries\nSET status = $1,\n    response_status = $2::int4,\n    response_body = $3::text,\n    completed_at = $4::timestamptz,\n    duration_ms = $5\nWHERE id = $6",
  order: ["status","responseStatus","responseBody","completedAt","durationMs","deliveryId"],
  marks: [[46,48],[72,74],[102,104],[131,133],[166,168],[180,182]],
  inputs: {"status":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"responseStatus":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":true},"responseBody":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"completedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"durationMs":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":true},"deliveryId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/utils/queries/webhook/update_webhook_delivery_result.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<updateWebhookDeliveryResult.Params, updateWebhookDeliveryResult.Row, "none", "postgres", updateWebhookDeliveryResult.QueryError> & QueryColumns<updateWebhookDeliveryResult.Row> & {
  readonly source: string;
  readonly "~standard": updateWebhookDeliveryResult.StandardQuery;
};
export declare namespace updateWebhookDeliveryResult {
  type Params = { status: string; responseStatus?: number | null; responseBody?: string | null; completedAt: string; durationMs?: number | null; deliveryId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const upsertChannelDevice = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.channel_devices (device_id, channel_id, app_id, owner_org, is_self_set)\nVALUES (:deviceId, :channelId, :appId, :ownerOrg, true)\nON CONFLICT (device_id, app_id) DO UPDATE\nSET channel_id = excluded.channel_id,\n    is_self_set = true,\n    updated_at = :updatedAt\n",
  params: ["deviceId","channelId","appId","ownerOrg","updatedAt"],
  cardinality: "none",
  text: "INSERT INTO public.channel_devices (device_id, channel_id, app_id, owner_org, is_self_set)\nVALUES ($1, $2, $3, $4, true)\nON CONFLICT (device_id, app_id) DO UPDATE\nSET channel_id = excluded.channel_id,\n    is_self_set = true,\n    updated_at = $5",
  order: ["deviceId","channelId","appId","ownerOrg","updatedAt"],
  marks: [[99,101],[103,105],[107,109],[111,113],[242,244]],
  inputs: {"deviceId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"channelId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"updatedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [],
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/utils/queries/pg/upsert_channel_device.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<upsertChannelDevice.Params, upsertChannelDevice.Row, "none", "postgres", upsertChannelDevice.QueryError> & QueryColumns<upsertChannelDevice.Row> & {
  readonly source: string;
  readonly "~standard": upsertChannelDevice.StandardQuery;
};
export declare namespace upsertChannelDevice {
  type Params = { deviceId: string; channelId: number | bigint | string; appId: string; ownerOrg: string; updatedAt: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const upsertDailyBandwidth = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.daily_bandwidth (\"app_id\", \"date\", \"bandwidth\")\nSELECT r.\"app_id\", r.\"date\", r.\"bandwidth\"\nFROM pg_catalog.jsonb_to_recordset(:rows::jsonb) AS r(\"app_id\" varchar, \"date\" date, \"bandwidth\" bigint)\nON CONFLICT (\"app_id\", \"date\") DO UPDATE SET \"bandwidth\" = EXCLUDED.\"bandwidth\"\n",
  params: ["rows"],
  cardinality: "none",
  text: "INSERT INTO public.daily_bandwidth (\"app_id\", \"date\", \"bandwidth\")\nSELECT r.\"app_id\", r.\"date\", r.\"bandwidth\"\nFROM pg_catalog.jsonb_to_recordset($1::jsonb) AS r(\"app_id\" varchar, \"date\" date, \"bandwidth\" bigint)\nON CONFLICT (\"app_id\", \"date\") DO UPDATE SET \"bandwidth\" = EXCLUDED.\"bandwidth\"",
  order: ["rows"],
  marks: [[145,147]],
  inputs: {"rows":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false}},
  columns: [],
  jsonWriter: reylo.jsonWriter,
  source: "supabase/functions/_backend/utils/queries/daily_bandwidth/upsert_daily_bandwidth.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<upsertDailyBandwidth.Params, upsertDailyBandwidth.Row, "none", "postgres", upsertDailyBandwidth.QueryError> & QueryColumns<upsertDailyBandwidth.Row> & {
  readonly source: string;
  readonly "~standard": upsertDailyBandwidth.StandardQuery;
};
export declare namespace upsertDailyBandwidth {
  type Params = { rows: JsonInput };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const upsertDeltaFiles = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.delta_files AS df (app_id, s3_path, file_name, file_hash, file_size, path_key, entry_key)\nSELECT DISTINCT ON (keyed.entry_key)\n  :appId, keyed.s3_path, keyed.file_name, keyed.file_hash, keyed.file_size, public.delta_path_key(keyed.s3_path), keyed.entry_key\nFROM (\n  SELECT entry.s3_path, entry.file_name, entry.file_hash, COALESCE(entry.file_size, 0) AS file_size,\n    public.delta_entry_key(entry.s3_path, entry.file_name, entry.file_hash) AS entry_key\n  FROM jsonb_to_recordset(:rows::jsonb) AS entry(file_name text, s3_path text, file_hash text, file_size bigint)\n) AS keyed\nWHERE NOT EXISTS (\n  SELECT 1 FROM public.delta_files AS existing\n  WHERE existing.entry_key = keyed.entry_key\n    AND (existing.file_size > 0 OR keyed.file_size = 0)\n)\nORDER BY keyed.entry_key, keyed.file_size DESC\nON CONFLICT (entry_key) DO UPDATE SET file_size = EXCLUDED.file_size\nWHERE df.file_size = 0 AND EXCLUDED.file_size > 0\n",
  params: ["appId","rows"],
  cardinality: "none",
  text: "INSERT INTO public.delta_files AS df (app_id, s3_path, file_name, file_hash, file_size, path_key, entry_key)\nSELECT DISTINCT ON (keyed.entry_key)\n  $1, keyed.s3_path, keyed.file_name, keyed.file_hash, keyed.file_size, public.delta_path_key(keyed.s3_path), keyed.entry_key\nFROM (\n  SELECT entry.s3_path, entry.file_name, entry.file_hash, COALESCE(entry.file_size, 0) AS file_size,\n    public.delta_entry_key(entry.s3_path, entry.file_name, entry.file_hash) AS entry_key\n  FROM jsonb_to_recordset($2::jsonb) AS entry(file_name text, s3_path text, file_hash text, file_size bigint)\n) AS keyed\nWHERE NOT EXISTS (\n  SELECT 1 FROM public.delta_files AS existing\n  WHERE existing.entry_key = keyed.entry_key\n    AND (existing.file_size > 0 OR keyed.file_size = 0)\n)\nORDER BY keyed.entry_key, keyed.file_size DESC\nON CONFLICT (entry_key) DO UPDATE SET file_size = EXCLUDED.file_size\nWHERE df.file_size = 0 AND EXCLUDED.file_size > 0",
  order: ["appId","rows"],
  marks: [[148,150],[495,497]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"rows":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false}},
  columns: [],
  jsonWriter: reylo.jsonWriter,
  source: "supabase/functions/_backend/utils/queries/manifest_persist/upsert_delta_files.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<upsertDeltaFiles.Params, upsertDeltaFiles.Row, "none", "postgres", upsertDeltaFiles.QueryError> & QueryColumns<upsertDeltaFiles.Row> & {
  readonly source: string;
  readonly "~standard": upsertDeltaFiles.StandardQuery;
};
export declare namespace upsertDeltaFiles {
  type Params = { appId: string; rows: JsonInput };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const upsertVersionMeta = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.upsert_version_meta(\n  p_app_id => :appId::varchar,\n  p_version_id => :versionId::bigint,\n  p_size => :size::bigint,\n  p_timestamp => :timestamp::nullable(timestamptz)\n) AS result\n",
  params: ["appId","versionId","size","timestamp"],
  cardinality: "one",
  text: "SELECT public.upsert_version_meta(\n  p_app_id => $1::varchar,\n  p_version_id => $2::bigint,\n  p_size => $3::bigint,\n  p_timestamp => $4::timestamptz\n) AS result",
  order: ["appId","versionId","size","timestamp"],
  marks: [[49,51],[80,82],[104,106],[133,135]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"size":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"timestamp":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":true}},
  columns: [["result","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "result": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  outer: {},
  source: "supabase/functions/_backend/utils/queries/supabase/upsert_version_meta.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<upsertVersionMeta.Params, upsertVersionMeta.Row, "one", "postgres", upsertVersionMeta.QueryError> & QueryColumns<upsertVersionMeta.Row> & {
  readonly source: string;
  readonly "~standard": upsertVersionMeta.StandardQuery;
};
export declare namespace upsertVersionMeta {
  type Params = { appId: string; versionId: number | bigint | string; size: number | bigint | string; timestamp?: string | null };
  type Row = { result: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "result"; decode(value: string): boolean }] } }
}
