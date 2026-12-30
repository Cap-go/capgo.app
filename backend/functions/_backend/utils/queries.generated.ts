// Written by `reylo generate typescript` from backend/functions/_backend/utils/queries: edit the queries and run it again, never this file.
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
  source: "backend/functions/_backend/utils/queries/pg_rls/apply_rls_context_with_role.sql",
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
  source: "backend/functions/_backend/utils/queries/pg_rls/apply_rls_context_without_role.sql",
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
  source: "backend/functions/_backend/utils/queries/jwt_mfa_assurance/check_active_platform_impersonation.sql",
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
  source: "backend/functions/_backend/utils/queries/mcp_events/check_apikey_has_app_scoped_binding.sql",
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
  source: "backend/functions/_backend/utils/queries/supabase/check_apikey_has_org_read.sql",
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

export const checkCallerMissingRolePermission = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH RECURSIVE target_roles AS (\n  SELECT roles.id AS role_id, roles.scope_type\n  FROM public.roles\n  WHERE roles.id = :roleId::uuid\n\n  UNION\n\n  SELECT role_hierarchy.child_role_id, target_roles.scope_type\n  FROM target_roles\n  INNER JOIN public.role_hierarchy\n    ON role_hierarchy.parent_role_id = target_roles.role_id\n  INNER JOIN public.roles AS child_role\n    ON child_role.id = role_hierarchy.child_role_id\n    AND child_role.scope_type = target_roles.scope_type\n)\nSELECT EXISTS (\n  SELECT 1\n  FROM target_roles\n  INNER JOIN public.role_permissions AS role_permission\n    ON role_permission.role_id = target_roles.role_id\n  INNER JOIN public.permissions AS permission\n    ON permission.id = role_permission.permission_id\n  WHERE NOT EXISTS (\n      SELECT 1\n      FROM public.role_permissions AS baseline_permission\n      INNER JOIN public.roles AS baseline_role\n        ON baseline_role.id = baseline_permission.role_id\n      WHERE baseline_role.name = public.rbac_role_org_member()\n        AND baseline_permission.permission_id = permission.id\n    )\n    AND NOT public.rbac_check_permission_direct(\n      permission.key,\n      :callerUserId::uuid,\n      :orgId::uuid,\n      :publicAppId::nullable(text),\n      :channelId::nullable(int8),\n      :callerApikey::nullable(text)\n    )\n) AS missing_permission\n",
  params: ["roleId","callerUserId","orgId","publicAppId","channelId","callerApikey"],
  cardinality: "one",
  readOnly: true,
  text: "WITH RECURSIVE target_roles AS (\n  SELECT roles.id AS role_id, roles.scope_type\n  FROM public.roles\n  WHERE roles.id = $1::uuid\n\n  UNION\n\n  SELECT role_hierarchy.child_role_id, target_roles.scope_type\n  FROM target_roles\n  INNER JOIN public.role_hierarchy\n    ON role_hierarchy.parent_role_id = target_roles.role_id\n  INNER JOIN public.roles AS child_role\n    ON child_role.id = role_hierarchy.child_role_id\n    AND child_role.scope_type = target_roles.scope_type\n)\nSELECT EXISTS (\n  SELECT 1\n  FROM target_roles\n  INNER JOIN public.role_permissions AS role_permission\n    ON role_permission.role_id = target_roles.role_id\n  INNER JOIN public.permissions AS permission\n    ON permission.id = role_permission.permission_id\n  WHERE NOT EXISTS (\n      SELECT 1\n      FROM public.role_permissions AS baseline_permission\n      INNER JOIN public.roles AS baseline_role\n        ON baseline_role.id = baseline_permission.role_id\n      WHERE baseline_role.name = public.rbac_role_org_member()\n        AND baseline_permission.permission_id = permission.id\n    )\n    AND NOT public.rbac_check_permission_direct(\n      permission.key,\n      $2::uuid,\n      $3::uuid,\n      $4::text,\n      $5::int8,\n      $6::text\n    )\n) AS missing_permission",
  order: ["roleId","callerUserId","orgId","publicAppId","channelId","callerApikey"],
  marks: [[119,121],[1129,1131],[1145,1147],[1161,1163],[1177,1179],[1193,1195]],
  inputs: {"roleId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"callerUserId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"publicAppId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"channelId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":true},"callerApikey":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true}},
  columns: [["missing_permission","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "missing_permission": v[0] }),
  outer: {},
  source: "backend/functions/_backend/utils/queries/rbac/check_caller_missing_role_permission.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<checkCallerMissingRolePermission.Params, checkCallerMissingRolePermission.Row, "one", "postgres", checkCallerMissingRolePermission.QueryError> & QueryColumns<checkCallerMissingRolePermission.Row> & {
  readonly source: string;
  readonly "~standard": checkCallerMissingRolePermission.StandardQuery;
};
export declare namespace checkCallerMissingRolePermission {
  type Params = { roleId: string; callerUserId: string; orgId: string; publicAppId?: string | null; channelId?: number | bigint | string | null; callerApikey?: string | null };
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
  source: "backend/functions/_backend/utils/queries/rbac/check_can_caller_assign_org_role.sql",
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
  source: "backend/functions/_backend/utils/queries/platform_admin_access/check_is_platform_admin.sql",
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
  source: "backend/functions/_backend/utils/queries/hono_middleware/check_limited_rbac_subkey_scope.sql",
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
  source: "backend/functions/_backend/utils/queries/hono_middleware/check_parent_can_delegate_to_subkey.sql",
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
  readOnly: true,
  text: "SELECT public.rbac_check_permission_direct(\n  $1,\n  $2::uuid,\n  $3::uuid,\n  $4::text,\n  $5::int8,\n  $6::text\n) AS allowed",
  order: ["permission","userId","orgId","appId","channelId","apikey"],
  marks: [[46,48],[52,54],[64,66],[76,78],[88,90],[100,102]],
  inputs: {"permission":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true},"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"channelId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":true},"apikey":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true}},
  columns: [["allowed","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "allowed": v[0] }),
  outer: {},
  source: "backend/functions/_backend/utils/queries/rbac/check_permission_direct.sql",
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
  readOnly: true,
  text: "SELECT EXISTS (\n  SELECT 1\n  FROM public.org_users ou\n  WHERE ou.user_id = $1::uuid\n    AND public.rbac_check_permission_direct(\n      $2,\n      $3::uuid,\n      ou.org_id,\n      NULL::character varying,\n      NULL::bigint,\n      $4::text\n    )\n) AS allowed",
  order: ["memberUserId","permission","callerUserId","apikey"],
  marks: [[75,77],[135,137],[145,147],[229,231]],
  inputs: {"memberUserId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"permission":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"callerUserId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"apikey":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true}},
  columns: [["allowed","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "allowed": v[0] }),
  outer: {},
  source: "backend/functions/_backend/utils/queries/rbac/check_permission_in_member_orgs.sql",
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
  source: "backend/functions/_backend/utils/queries/rbac/check_permissions_batch.sql",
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
  source: "backend/functions/_backend/utils/queries/supabase/check_user_deletion_scheduled.sql",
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
  source: "backend/functions/_backend/utils/queries/supabase/check_user_has_apikeys.sql",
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
  source: "backend/functions/_backend/utils/queries/jwt_mfa_assurance/check_user_has_verified_mfa.sql",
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
  source: "backend/functions/_backend/utils/queries/manifest_persist/check_version_files_present.sql",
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
  source: "backend/functions/_backend/utils/queries/http_dispatch/claim_http_dispatch_outbox.sql",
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

export const cleanupIdleDocFeedbackQuota = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "DELETE FROM public.agent_doc_feedback_quota\nWHERE identity_key IN (\n  SELECT identity_key FROM public.agent_doc_feedback_quota\n  WHERE window_started_at < now() - interval '1 day'\n  LIMIT 1000\n  FOR UPDATE SKIP LOCKED\n)",
  params: [],
  cardinality: "none",
  text: "DELETE FROM public.agent_doc_feedback_quota\nWHERE identity_key IN (\n  SELECT identity_key FROM public.agent_doc_feedback_quota\n  WHERE window_started_at < now() - interval '1 day'\n  LIMIT 1000\n  FOR UPDATE SKIP LOCKED\n)",
  order: [],
  marks: [],
  inputs: {},
  columns: [],
  source: "backend/functions/_backend/utils/queries/doc_agent_feedback/cleanup_idle_doc_feedback_quota.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<cleanupIdleDocFeedbackQuota.Params, cleanupIdleDocFeedbackQuota.Row, "none", "postgres", cleanupIdleDocFeedbackQuota.QueryError> & QueryColumns<cleanupIdleDocFeedbackQuota.Row> & {
  readonly source: string;
  readonly "~standard": cleanupIdleDocFeedbackQuota.StandardQuery;
};
export declare namespace cleanupIdleDocFeedbackQuota {
  type Params = Record<string, never>;
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "identity_key" | "request_count" | "window_started_at"; table: "agent_doc_feedback_quota" };
    "23505": { constraint: "agent_doc_feedback_quota_pkey"; table: "agent_doc_feedback_quota" };
    "23514": { constraint: "agent_doc_feedback_quota_request_count_check"; table: "agent_doc_feedback_quota" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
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
  source: "backend/functions/_backend/utils/queries/manifest_persist/clear_app_version_legacy_manifest.sql",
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

export const countChannelDevicePopulation = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT count(*)::int AS total\nFROM public.devices d\nWHERE d.app_id = :appId\n  AND d.updated_at > :windowStart::timestamptz\n  AND (\n    (\n      (d.default_channel = :channelName OR ((d.default_channel IS NULL OR d.default_channel = '') AND d.platform::text = ANY(:defaultPlatforms::text[])))\n      AND NOT (lower(d.device_id) = ANY(:elsewhere::text[]))\n    )\n    OR lower(d.device_id) = ANY(:into::text[])\n  )\n",
  params: ["appId","windowStart","channelName","defaultPlatforms","elsewhere","into"],
  cardinality: "one",
  readOnly: true,
  text: "SELECT count(*)::int AS total\nFROM public.devices d\nWHERE d.app_id = $1\n  AND d.updated_at > $2::timestamptz\n  AND (\n    (\n      (d.default_channel = $3 OR ((d.default_channel IS NULL OR d.default_channel = '') AND d.platform::text = ANY($4::text[])))\n      AND NOT (lower(d.device_id) = ANY($5::text[]))\n    )\n    OR lower(d.device_id) = ANY($6::text[])\n  )",
  order: ["appId","windowStart","channelName","defaultPlatforms","elsewhere","into"],
  marks: [[69,71],[93,95],[150,152],[238,240],[292,294],[343,345]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"windowStart":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"channelName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"defaultPlatforms":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"elsewhere":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"into":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["total","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "total": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  outer: {},
  source: "backend/functions/_backend/utils/queries/channel_impact_population/count_channel_device_population.sql",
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
  readOnly: true,
  text: "SELECT install_source, COUNT(*)::text AS total\nFROM public.devices\nWHERE app_id = $1\n  AND install_source IS NOT NULL\n  AND install_source != ''\nGROUP BY install_source",
  order: ["appId"],
  marks: [[82,84]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["install_source","text"],["total","text"]],
  row: (v) => ({ "install_source": v[0], "total": v[1] }),
  key: ["install_source"],
  outer: {},
  source: "backend/functions/_backend/utils/queries/supabase/count_install_sources.sql",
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
  source: "backend/functions/_backend/utils/queries/supabase/count_user_apikeys.sql",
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
  source: "backend/functions/_backend/utils/queries/default_apikeys/create_default_api_keys.sql",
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

export const deleteLegacyChannelDevices = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :deviceId::text AS device_id\n)\nDELETE FROM public.channel_devices cd\nUSING input\nWHERE cd.app_id = :appId\n  AND cd.device_id <> input.device_id\n  AND (cd.device_id = :rawDeviceId OR LOWER(BTRIM(cd.device_id, E' \t\r\n')) = input.device_id)\n",
  params: ["deviceId","appId","rawDeviceId"],
  cardinality: "none",
  text: "WITH input AS (\n  SELECT $1::text AS device_id\n)\nDELETE FROM public.channel_devices cd\nUSING input\nWHERE cd.app_id = $2\n  AND cd.device_id <> input.device_id\n  AND (cd.device_id = $3 OR LOWER(BTRIM(cd.device_id, E' \t\r\n')) = input.device_id)",
  order: ["deviceId","appId","rawDeviceId"],
  marks: [[25,27],[117,119],[180,182]],
  inputs: {"deviceId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"rawDeviceId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/utils/queries/supabase/delete_legacy_channel_devices.sql",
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
  source: "backend/functions/_backend/utils/queries/mcp_events/delete_mcp_event_subscription.sql",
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

export const disableWebhook = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.webhooks\nSET enabled = false\nWHERE id = :webhookId\n",
  params: ["webhookId"],
  cardinality: "none",
  text: "UPDATE public.webhooks\nSET enabled = false\nWHERE id = $1",
  order: ["webhookId"],
  marks: [[54,56]],
  inputs: {"webhookId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/utils/queries/webhook/disable_webhook.sql",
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

export const expireWebhookDeliveryClaim = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.webhook_deliveries\nSET status = 'failed', completed_at = now(), next_retry_at = NULL,\n    duration_ms = NULL, response_status = NULL, response_body = NULL, response_headers = NULL\nWHERE id = :deliveryId\n  AND webhook_id = :webhookId\n  AND status = 'pending'\n  AND attempt_count = :attemptCount\n  AND completed_at IS NULL\n  AND next_retry_at = :leaseDeadline::text::timestamptz\n  AND next_retry_at <= now()\n  -- Read five is dispatched. Exclude only the source that already\n  -- claimed this lease, not a sibling waiting to run its final handler.\n  AND NOT EXISTS (\n    SELECT 1 FROM pgmq.q_webhook_delivery AS retry\n    WHERE retry.message #>> '{payload,delivery_id}' = webhook_deliveries.id::text\n      AND retry.message #>> '{payload,webhook_id}' = webhook_deliveries.webhook_id::text\n      AND retry.message ->> 'function_name' = 'webhook_delivery'\n      AND retry.message #>> '{payload,url}' IS NOT NULL\n      AND (retry.read_ct < 5\n           OR (retry.read_ct = 5 AND (\n             retry.headers ->> 'webhook_claim_attempt' IS DISTINCT FROM webhook_deliveries.attempt_count::text\n             OR retry.headers ->> 'webhook_claim_deadline' IS DISTINCT FROM webhook_deliveries.next_retry_at::text\n           )))\n      AND webhook_deliveries.attempt_count < LEAST(COALESCE(NULLIF(webhook_deliveries.max_attempts, 0), 5), 5)\n      AND CASE\n        WHEN retry.message #>> '{payload,for_attempt}' IS NULL THEN true\n        WHEN pg_catalog.pg_input_is_valid(retry.message #>> '{payload,for_attempt}', 'integer') THEN\n          (retry.message #>> '{payload,for_attempt}')::integer <= webhook_deliveries.attempt_count + 1\n        ELSE false\n      END\n  )\nRETURNING attempt_count\n",
  params: ["deliveryId","webhookId","attemptCount","leaseDeadline"],
  cardinality: "maybeOne",
  text: "UPDATE public.webhook_deliveries\nSET status = 'failed', completed_at = now(), next_retry_at = NULL,\n    duration_ms = NULL, response_status = NULL, response_body = NULL, response_headers = NULL\nWHERE id = $1\n  AND webhook_id = $2\n  AND status = 'pending'\n  AND attempt_count = $3\n  AND completed_at IS NULL\n  AND next_retry_at = $4::text::timestamptz\n  AND next_retry_at <= now()\n  -- Read five is dispatched. Exclude only the source that already\n  -- claimed this lease, not a sibling waiting to run its final handler.\n  AND NOT EXISTS (\n    SELECT 1 FROM pgmq.q_webhook_delivery AS retry\n    WHERE retry.message #>> '{payload,delivery_id}' = webhook_deliveries.id::text\n      AND retry.message #>> '{payload,webhook_id}' = webhook_deliveries.webhook_id::text\n      AND retry.message ->> 'function_name' = 'webhook_delivery'\n      AND retry.message #>> '{payload,url}' IS NOT NULL\n      AND (retry.read_ct < 5\n           OR (retry.read_ct = 5 AND (\n             retry.headers ->> 'webhook_claim_attempt' IS DISTINCT FROM webhook_deliveries.attempt_count::text\n             OR retry.headers ->> 'webhook_claim_deadline' IS DISTINCT FROM webhook_deliveries.next_retry_at::text\n           )))\n      AND webhook_deliveries.attempt_count < LEAST(COALESCE(NULLIF(webhook_deliveries.max_attempts, 0), 5), 5)\n      AND CASE\n        WHEN retry.message #>> '{payload,for_attempt}' IS NULL THEN true\n        WHEN pg_catalog.pg_input_is_valid(retry.message #>> '{payload,for_attempt}', 'integer') THEN\n          (retry.message #>> '{payload,for_attempt}')::integer <= webhook_deliveries.attempt_count + 1\n        ELSE false\n      END\n  )\nRETURNING attempt_count",
  order: ["deliveryId","webhookId","attemptCount","leaseDeadline"],
  marks: [[205,207],[227,229],[277,279],[329,331]],
  inputs: {"deliveryId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"webhookId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"attemptCount":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false},"leaseDeadline":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["attempt_count","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "attempt_count": v[0] }),
  source: "backend/functions/_backend/utils/queries/webhook/expire_webhook_delivery_claim.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<expireWebhookDeliveryClaim.Params, expireWebhookDeliveryClaim.Row, "maybeOne", "postgres", expireWebhookDeliveryClaim.QueryError> & QueryColumns<expireWebhookDeliveryClaim.Row> & {
  readonly source: string;
  readonly "~standard": expireWebhookDeliveryClaim.StandardQuery;
};
export declare namespace expireWebhookDeliveryClaim {
  type Params = { deliveryId: string; webhookId: string; attemptCount: number; leaseDeadline: string };
  type Row = { attempt_count: number };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "attempt_count"; decode(value: string): number }] } }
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
  source: "backend/functions/_backend/utils/queries/manifest_cleanup/finalize_deleted_version_manifest.sql",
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

export const finalizeWebhookDelivery = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH updated AS (\n  UPDATE public.webhook_deliveries\n  SET status = :status,\n      response_status = :responseStatus::nullable(int4),\n      response_body = :responseBody::nullable(text),\n      completed_at = :completedAt::timestamptz,\n      duration_ms = :durationMs,\n      next_retry_at = CASE\n        WHEN :retryDelaySeconds::nullable(int4) IS NULL THEN NULL\n        ELSE now() + make_interval(secs => :retryDelaySeconds::nullable(int4))\n      END\n  WHERE id = :deliveryId\n    AND status = 'pending'\n    AND attempt_count = :attemptCount\n    AND completed_at IS NULL\n    AND next_retry_at = :leaseDeadline::text::timestamptz\n  RETURNING id, next_retry_at\n)\nSELECT\n  COALESCE(EXISTS(SELECT 1 FROM updated), false) AS applied,\n  COALESCE(\n    NOT EXISTS(SELECT 1 FROM updated)\n      AND d.status = :status\n      AND d.attempt_count = :attemptCount\n      AND d.completed_at = :completedAt::timestamptz,\n    false\n  ) AS already_committed,\n  CASE\n    WHEN EXISTS(SELECT 1 FROM updated) THEN (SELECT u.next_retry_at FROM updated AS u LIMIT 1)\n    ELSE d.next_retry_at\n  END AS next_retry_at\nFROM public.webhook_deliveries AS d\nWHERE d.id = :deliveryId\nLIMIT 1\n",
  params: ["status","responseStatus","responseBody","completedAt","durationMs","retryDelaySeconds","deliveryId","attemptCount","leaseDeadline"],
  cardinality: "maybeOne",
  text: "WITH updated AS (\n  UPDATE public.webhook_deliveries\n  SET status = $1,\n      response_status = $2::int4,\n      response_body = $3::text,\n      completed_at = $4::timestamptz,\n      duration_ms = $5,\n      next_retry_at = CASE\n        WHEN $6::int4 IS NULL THEN NULL\n        ELSE now() + make_interval(secs => $6::int4)\n      END\n  WHERE id = $7\n    AND status = 'pending'\n    AND attempt_count = $8\n    AND completed_at IS NULL\n    AND next_retry_at = $9::text::timestamptz\n  RETURNING id, next_retry_at\n)\nSELECT\n  COALESCE(EXISTS(SELECT 1 FROM updated), false) AS applied,\n  COALESCE(\n    NOT EXISTS(SELECT 1 FROM updated)\n      AND d.status = $1\n      AND d.attempt_count = $8\n      AND d.completed_at = $4::timestamptz,\n    false\n  ) AS already_committed,\n  CASE\n    WHEN EXISTS(SELECT 1 FROM updated) THEN (SELECT u.next_retry_at FROM updated AS u LIMIT 1)\n    ELSE d.next_retry_at\n  END AS next_retry_at\nFROM public.webhook_deliveries AS d\nWHERE d.id = $7\nLIMIT 1",
  order: ["status","responseStatus","responseBody","completedAt","durationMs","retryDelaySeconds","deliveryId","attemptCount","leaseDeadline"],
  marks: [[68,70],[96,98],[128,130],[159,161],[196,198],[240,242],[310,312],[343,345],[397,399],[453,455],[646,648],[677,679],[707,709],[959,961]],
  inputs: {"status":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"responseStatus":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":true},"responseBody":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"completedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"durationMs":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":true},"retryDelaySeconds":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":true},"deliveryId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"attemptCount":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false},"leaseDeadline":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["applied","bool"],["already_committed","bool"],["next_retry_at","timestamptz"]],
  readers: { bool: reylo.readBool, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "applied": v[0], "already_committed": v[1], "next_retry_at": v[2] }),
  valueChecks: { time: reylo.timeCheck },
  outer: {"limit":true,"writes":true},
  source: "backend/functions/_backend/utils/queries/webhook/finalize_webhook_delivery.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<finalizeWebhookDelivery.Params, finalizeWebhookDelivery.Row, "maybeOne", "postgres", finalizeWebhookDelivery.QueryError> & QueryColumns<finalizeWebhookDelivery.Row> & {
  readonly source: string;
  readonly "~standard": finalizeWebhookDelivery.StandardQuery;
};
export declare namespace finalizeWebhookDelivery {
  type Params = { status: string; responseStatus?: number | null; responseBody?: string | null; completedAt: string; durationMs?: number | null; retryDelaySeconds?: number | null; deliveryId: string; attemptCount: number; leaseDeadline: string };
  type Row = { applied: boolean; already_committed: boolean; next_retry_at: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "applied"; decode(value: string): boolean }, { readonly name: "already_committed"; decode(value: string): boolean }, { readonly name: "next_retry_at"; decode(value: string): string }] } }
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
  source: "backend/functions/_backend/utils/queries/hono_middleware/find_active_apikey_by_id.sql",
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
  source: "backend/functions/_backend/utils/queries/supabase/find_active_apikey_by_id_rows.sql",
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
  readOnly: true,
  text: "SELECT *\nFROM public.find_apikey_by_value(key_value => $1::text)",
  order: ["keyValue"],
  marks: [[55,57]],
  inputs: {"keyValue":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int8"],["created_at","timestamptz"],["user_id","text"],["key","text"],["updated_at","timestamptz"],["name","text"],["key_hash","text"],["expires_at","timestamptz"],["rbac_id","text"]],
  readers: { int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "created_at": v[1], "user_id": v[2], "key": v[3], "updated_at": v[4], "name": v[5], "key_hash": v[6], "expires_at": v[7], "rbac_id": v[8] }),
  outer: {},
  source: "backend/functions/_backend/utils/queries/supabase/find_apikey_by_value_rows.sql",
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
  readOnly: true,
  text: "SELECT *\nFROM public.find_apikey_by_value($1)\nLIMIT 1",
  order: ["keyString"],
  marks: [[42,44]],
  inputs: {"keyString":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int8"],["created_at","timestamptz"],["user_id","text"],["key","text"],["updated_at","timestamptz"],["name","text"],["key_hash","text"],["expires_at","timestamptz"],["rbac_id","text"]],
  readers: { int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "created_at": v[1], "user_id": v[2], "key": v[3], "updated_at": v[4], "name": v[5], "key_hash": v[6], "expires_at": v[7], "rbac_id": v[8] }),
  outer: {"limit":true},
  source: "backend/functions/_backend/utils/queries/hono_middleware/find_apikey_by_value_single.sql",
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
  readOnly: true,
  text: "SELECT *\nFROM public.channel_devices\nWHERE device_id = $1\n  AND channel_id = $2\n  AND app_id = $3",
  order: ["deviceId","channelId","appId"],
  marks: [[55,57],[77,79],[95,97]],
  inputs: {"deviceId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"channelId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["created_at","timestamptz"],["channel_id","int8"],["app_id","text"],["updated_at","timestamptz"],["device_id","text"],["id","int8"],["owner_org","text"],["is_self_set","bool"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "created_at": v[0], "channel_id": v[1], "app_id": v[2], "updated_at": v[3], "device_id": v[4], "id": v[5], "owner_org": v[6], "is_self_set": v[7] }),
  outer: {},
  source: "backend/functions/_backend/utils/queries/supabase/find_channel_device_by_triple.sql",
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

export const findRecentDocFeedback = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, repeat_count\nFROM public.agent_doc_feedback\nWHERE page_path = :pagePath\n  AND message_hash = :messageHash\n  AND org_id IS NOT DISTINCT FROM :orgId::nullable(uuid)\n  AND last_seen_at > clock_timestamp() - make_interval(secs => :dedupeWindowSeconds::integer)\nORDER BY last_seen_at DESC\nLIMIT 1",
  params: ["pagePath","messageHash","orgId","dedupeWindowSeconds"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT id, repeat_count\nFROM public.agent_doc_feedback\nWHERE page_path = $1\n  AND message_hash = $2\n  AND org_id IS NOT DISTINCT FROM $3::uuid\n  AND last_seen_at > clock_timestamp() - make_interval(secs => $4::integer)\nORDER BY last_seen_at DESC\nLIMIT 1",
  order: ["pagePath","messageHash","orgId","dedupeWindowSeconds"],
  marks: [[73,75],[97,99],[134,136],[206,208]],
  inputs: {"pagePath":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"messageHash":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true},"dedupeWindowSeconds":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false}},
  columns: [["id","text"],["repeat_count","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "id": v[0], "repeat_count": v[1] }),
  outer: {"order":true,"limit":true},
  source: "backend/functions/_backend/utils/queries/doc_agent_feedback/find_recent_doc_feedback.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findRecentDocFeedback.Params, findRecentDocFeedback.Row, "maybeOne", "postgres", findRecentDocFeedback.QueryError> & QueryColumns<findRecentDocFeedback.Row> & {
  readonly source: string;
  readonly "~standard": findRecentDocFeedback.StandardQuery;
};
export declare namespace findRecentDocFeedback {
  type Params = { pagePath: string; messageHash: string; orgId?: string | null; dedupeWindowSeconds: number };
  type Row = { id: string; repeat_count: number };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "repeat_count"; decode(value: string): number }] } }
}

export const getAppOrgBillingGate = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT\n  o.id AS org_id,\n  o.created_at AS org_created_at,\n  o.created_by,\n  o.has_usage_credits,\n  si.status AS stripe_status,\n  si.is_good_plan,\n  si.trial_at,\n  si.paid_at,\n  si.created_at AS provisioned_at,\n  si.canceled_at,\n  si.subscription_id\nFROM public.apps AS a\nINNER JOIN public.orgs AS o ON o.id = a.owner_org\nLEFT JOIN public.stripe_info AS si ON si.customer_id = o.customer_id\nWHERE a.app_id = :appId\nLIMIT 1\n",
  params: ["appId"],
  cardinality: "maybeOne",
  text: "SELECT\n  o.id AS org_id,\n  o.created_at AS org_created_at,\n  o.created_by,\n  o.has_usage_credits,\n  si.status AS stripe_status,\n  si.is_good_plan,\n  si.trial_at,\n  si.paid_at,\n  si.created_at AS provisioned_at,\n  si.canceled_at,\n  si.subscription_id\nFROM public.apps AS a\nINNER JOIN public.orgs AS o ON o.id = a.owner_org\nLEFT JOIN public.stripe_info AS si ON si.customer_id = o.customer_id\nWHERE a.app_id = $1\nLIMIT 1",
  order: ["appId"],
  marks: [[408,410]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["org_id","text"],["org_created_at","timestamptz"],["created_by","text"],["has_usage_credits","bool"],["stripe_status","text"],["is_good_plan","bool"],["trial_at","timestamptz"],["paid_at","timestamptz"],["provisioned_at","timestamptz"],["canceled_at","timestamptz"],["subscription_id","text"]],
  readers: { bool: reylo.readBool, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "org_id": v[0], "org_created_at": v[1], "created_by": v[2], "has_usage_credits": v[3], "stripe_status": v[4], "is_good_plan": v[5], "trial_at": v[6], "paid_at": v[7], "provisioned_at": v[8], "canceled_at": v[9], "subscription_id": v[10] }),
  outer: {"limit":true},
  source: "backend/functions/_backend/utils/queries/billing_gate/get_app_org_billing_gate.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getAppOrgBillingGate.Params, getAppOrgBillingGate.Row, "maybeOne", "postgres", getAppOrgBillingGate.QueryError> & QueryColumns<getAppOrgBillingGate.Row> & {
  readonly source: string;
  readonly "~standard": getAppOrgBillingGate.StandardQuery;
};
export declare namespace getAppOrgBillingGate {
  type Params = { appId: string };
  type Row = {
    org_id: string;
    org_created_at: string | null;
    created_by: string;
    /** True only with positive, unexpired usage credits. */
    has_usage_credits: boolean;
    stripe_status: "created" | "succeeded" | "updated" | "failed" | "deleted" | "canceled" | null;
    is_good_plan: boolean | null;
    trial_at: string | null;
    /** Timestamp when the org first became a paying customer */
    paid_at: string | null;
    provisioned_at: string | null;
    canceled_at: string | null;
    subscription_id: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "org_id"; decode(value: string): string }, { readonly name: "org_created_at"; decode(value: string): string }, { readonly name: "created_by"; decode(value: string): string }, { readonly name: "has_usage_credits"; decode(value: string): boolean }, { readonly name: "stripe_status"; decode(value: string): "created" | "succeeded" | "updated" | "failed" | "deleted" | "canceled" }, { readonly name: "is_good_plan"; decode(value: string): boolean }, { readonly name: "trial_at"; decode(value: string): string }, { readonly name: "paid_at"; decode(value: string): string }, { readonly name: "provisioned_at"; decode(value: string): string }, { readonly name: "canceled_at"; decode(value: string): string }, { readonly name: "subscription_id"; decode(value: string): string }] } }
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
  source: "backend/functions/_backend/utils/queries/pg/get_app_owner.sql",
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

export const getAppVersionAppId = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT av.app_id\nFROM public.app_versions AS av\nWHERE av.id = :versionId::bigint\n",
  params: ["versionId"],
  cardinality: "maybeOne",
  text: "SELECT av.app_id\nFROM public.app_versions AS av\nWHERE av.id = $1::bigint",
  order: ["versionId"],
  marks: [[62,64]],
  inputs: {"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["app_id","text"]],
  row: (v) => ({ "app_id": v[0] }),
  outer: {},
  source: "backend/functions/_backend/utils/queries/billing_gate/get_app_version_app_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getAppVersionAppId.Params, getAppVersionAppId.Row, "maybeOne", "postgres", getAppVersionAppId.QueryError> & QueryColumns<getAppVersionAppId.Row> & {
  readonly source: string;
  readonly "~standard": getAppVersionAppId.StandardQuery;
};
export declare namespace getAppVersionAppId {
  type Params = { versionId: number | bigint | string };
  type Row = { app_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }] } }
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
  source: "backend/functions/_backend/utils/queries/supabase/get_current_plan_name_org.sql",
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
  readOnly: true,
  text: "SELECT plugin_version\nFROM public.devices\nWHERE app_id = $1 AND device_id = $2\nLIMIT 2",
  order: ["appId","deviceId"],
  marks: [[57,59],[76,78]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"deviceId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["plugin_version","text"]],
  row: (v) => ({ "plugin_version": v[0] }),
  outer: {"limit":true},
  source: "backend/functions/_backend/utils/queries/channel_self_store/get_device_plugin_version.sql",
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

export const getExistingDeviceForTrack = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT version_name, platform, plugin_version, os_version, version_build, custom_id, is_prod, is_emulator, install_source, default_channel, key_id, country_code\nFROM public.devices\nWHERE app_id = :appId AND device_id = :deviceId\n",
  params: ["appId","deviceId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT version_name, platform, plugin_version, os_version, version_build, custom_id, is_prod, is_emulator, install_source, default_channel, key_id, country_code\nFROM public.devices\nWHERE app_id = $1 AND device_id = $2",
  order: ["appId","deviceId"],
  marks: [[196,198],[215,217]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"deviceId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["version_name","text"],["platform","text"],["plugin_version","text"],["os_version","text"],["version_build","text"],["custom_id","text"],["is_prod","bool"],["is_emulator","bool"],["install_source","text"],["default_channel","text"],["key_id","text"],["country_code","text"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "version_name": v[0], "platform": v[1], "plugin_version": v[2], "os_version": v[3], "version_build": v[4], "custom_id": v[5], "is_prod": v[6], "is_emulator": v[7], "install_source": v[8], "default_channel": v[9], "key_id": v[10], "country_code": v[11] }),
  outer: {},
  source: "backend/functions/_backend/utils/queries/supabase/get_existing_device_for_track.sql",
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
  source: "backend/functions/_backend/utils/queries/legacy_cli_notice/get_legacy_cli_notice_target.sql",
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
  source: "backend/functions/_backend/utils/queries/cron_email_stats/get_monthly_report_batch_stats.sql",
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

export const getOrgBillingGate = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT\n  o.id AS org_id,\n  o.created_at AS org_created_at,\n  o.created_by,\n  o.has_usage_credits,\n  si.status AS stripe_status,\n  si.is_good_plan,\n  si.trial_at,\n  si.paid_at,\n  si.created_at AS provisioned_at,\n  si.canceled_at,\n  si.subscription_id\nFROM public.orgs AS o\nLEFT JOIN public.stripe_info AS si ON si.customer_id = o.customer_id\nWHERE o.id = :orgId::uuid\n",
  params: ["orgId"],
  cardinality: "maybeOne",
  text: "SELECT\n  o.id AS org_id,\n  o.created_at AS org_created_at,\n  o.created_by,\n  o.has_usage_credits,\n  si.status AS stripe_status,\n  si.is_good_plan,\n  si.trial_at,\n  si.paid_at,\n  si.created_at AS provisioned_at,\n  si.canceled_at,\n  si.subscription_id\nFROM public.orgs AS o\nLEFT JOIN public.stripe_info AS si ON si.customer_id = o.customer_id\nWHERE o.id = $1::uuid",
  order: ["orgId"],
  marks: [[354,356]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["org_id","text"],["org_created_at","timestamptz"],["created_by","text"],["has_usage_credits","bool"],["stripe_status","text"],["is_good_plan","bool"],["trial_at","timestamptz"],["paid_at","timestamptz"],["provisioned_at","timestamptz"],["canceled_at","timestamptz"],["subscription_id","text"]],
  readers: { bool: reylo.readBool, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "org_id": v[0], "org_created_at": v[1], "created_by": v[2], "has_usage_credits": v[3], "stripe_status": v[4], "is_good_plan": v[5], "trial_at": v[6], "paid_at": v[7], "provisioned_at": v[8], "canceled_at": v[9], "subscription_id": v[10] }),
  outer: {},
  source: "backend/functions/_backend/utils/queries/billing_gate/get_org_billing_gate.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getOrgBillingGate.Params, getOrgBillingGate.Row, "maybeOne", "postgres", getOrgBillingGate.QueryError> & QueryColumns<getOrgBillingGate.Row> & {
  readonly source: string;
  readonly "~standard": getOrgBillingGate.StandardQuery;
};
export declare namespace getOrgBillingGate {
  type Params = { orgId: string };
  type Row = {
    org_id: string;
    org_created_at: string | null;
    created_by: string;
    /** True only with positive, unexpired usage credits. */
    has_usage_credits: boolean;
    stripe_status: "created" | "succeeded" | "updated" | "failed" | "deleted" | "canceled" | null;
    is_good_plan: boolean | null;
    trial_at: string | null;
    /** Timestamp when the org first became a paying customer */
    paid_at: string | null;
    provisioned_at: string | null;
    canceled_at: string | null;
    subscription_id: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "org_id"; decode(value: string): string }, { readonly name: "org_created_at"; decode(value: string): string }, { readonly name: "created_by"; decode(value: string): string }, { readonly name: "has_usage_credits"; decode(value: string): boolean }, { readonly name: "stripe_status"; decode(value: string): "created" | "succeeded" | "updated" | "failed" | "deleted" | "canceled" }, { readonly name: "is_good_plan"; decode(value: string): boolean }, { readonly name: "trial_at"; decode(value: string): string }, { readonly name: "paid_at"; decode(value: string): string }, { readonly name: "provisioned_at"; decode(value: string): string }, { readonly name: "canceled_at"; decode(value: string): string }, { readonly name: "subscription_id"; decode(value: string): string }] } }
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
  source: "backend/functions/_backend/utils/queries/supabase/get_org_build_time_unit.sql",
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
  source: "backend/functions/_backend/utils/queries/supabase/get_org_extra_mau.sql",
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
  source: "backend/functions/_backend/utils/queries/supabase/get_plan_usage_and_fit.sql",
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
  source: "backend/functions/_backend/utils/queries/supabase/get_plan_usage_and_fit_uncached.sql",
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
  source: "backend/functions/_backend/utils/queries/supabase/get_plan_usage_percent_detailed.sql",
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
  source: "backend/functions/_backend/utils/queries/security_advisory_admin_tracking/get_security_updates_opt_in_summary.sql",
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
  source: "backend/functions/_backend/utils/queries/supabase/get_total_metrics.sql",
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
  source: "backend/functions/_backend/utils/queries/pg_files/get_user_id_from_apikey.sql",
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
  source: "backend/functions/_backend/utils/queries/webhook/get_webhook_delivery_by_id.sql",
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

export const getWebhookDeliveryContext = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT\n  d.status,\n  d.attempt_count,\n  d.max_attempts,\n  d.delivery_version AS delivery_delivery_version,\n  w.id AS webhook_id,\n  w.org_id AS webhook_org_id,\n  w.name AS webhook_name,\n  w.url AS webhook_url,\n  w.secret AS webhook_secret,\n  w.delivery_version AS webhook_delivery_version,\n  w.source AS webhook_source,\n  o.management_email AS org_management_email\nFROM public.webhook_deliveries AS d\nLEFT JOIN (\n  public.webhooks AS w\n  INNER JOIN public.orgs AS o ON o.id = w.org_id\n) ON w.id = :webhookId\nWHERE d.id = :deliveryId\nLIMIT 1\n",
  params: ["webhookId","deliveryId"],
  cardinality: "maybeOne",
  text: "SELECT\n  d.status,\n  d.attempt_count,\n  d.max_attempts,\n  d.delivery_version AS delivery_delivery_version,\n  w.id AS webhook_id,\n  w.org_id AS webhook_org_id,\n  w.name AS webhook_name,\n  w.url AS webhook_url,\n  w.secret AS webhook_secret,\n  w.delivery_version AS webhook_delivery_version,\n  w.source AS webhook_source,\n  o.management_email AS org_management_email\nFROM public.webhook_deliveries AS d\nLEFT JOIN (\n  public.webhooks AS w\n  INNER JOIN public.orgs AS o ON o.id = w.org_id\n) ON w.id = $1\nWHERE d.id = $2\nLIMIT 1",
  order: ["webhookId","deliveryId"],
  marks: [[496,498],[512,514]],
  inputs: {"webhookId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"deliveryId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["status","text"],["attempt_count","int"],["max_attempts","int"],["delivery_delivery_version","text"],["webhook_id","text"],["webhook_org_id","text"],["webhook_name","text"],["webhook_url","text"],["webhook_secret","text"],["webhook_delivery_version","text"],["webhook_source","text"],["org_management_email","text"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "status": v[0], "attempt_count": v[1], "max_attempts": v[2], "delivery_delivery_version": v[3], "webhook_id": v[4], "webhook_org_id": v[5], "webhook_name": v[6], "webhook_url": v[7], "webhook_secret": v[8], "webhook_delivery_version": v[9], "webhook_source": v[10], "org_management_email": v[11] }),
  outer: {"limit":true},
  source: "backend/functions/_backend/utils/queries/webhook/get_webhook_delivery_context.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getWebhookDeliveryContext.Params, getWebhookDeliveryContext.Row, "maybeOne", "postgres", getWebhookDeliveryContext.QueryError> & QueryColumns<getWebhookDeliveryContext.Row> & {
  readonly source: string;
  readonly "~standard": getWebhookDeliveryContext.StandardQuery;
};
export declare namespace getWebhookDeliveryContext {
  type Params = { webhookId: string; deliveryId: string };
  type Row = {
    status: string;
    attempt_count: number;
    max_attempts: number;
    /** Delivery format version used for this webhook attempt. */
    delivery_delivery_version: string;
    webhook_id: string | null;
    webhook_org_id: string | null;
    webhook_name: string | null;
    webhook_url: string | null;
    /** Standard Webhooks HMAC-SHA256 secret in whsec_ base64 format. */
    webhook_secret: string | null;
    /** Webhook delivery format version. legacy preserves existing Capgo payloads; standard uses Standard Webhooks payload and headers. */
    webhook_delivery_version: string | null;
    /** console = dashboard webhooks; mcp = MCP Events subscriptions. */
    webhook_source: "console" | "mcp" | null;
    org_management_email: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "status"; decode(value: string): string }, { readonly name: "attempt_count"; decode(value: string): number }, { readonly name: "max_attempts"; decode(value: string): number }, { readonly name: "delivery_delivery_version"; decode(value: string): string }, { readonly name: "webhook_id"; decode(value: string): string }, { readonly name: "webhook_org_id"; decode(value: string): string }, { readonly name: "webhook_name"; decode(value: string): string }, { readonly name: "webhook_url"; decode(value: string): string }, { readonly name: "webhook_secret"; decode(value: string): string }, { readonly name: "webhook_delivery_version"; decode(value: string): string }, { readonly name: "webhook_source"; decode(value: string): "console" | "mcp" }, { readonly name: "org_management_email"; decode(value: string): string }] } }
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
  source: "backend/functions/_backend/utils/queries/webhook/get_webhook_with_org_email.sql",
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
  readOnly: true,
  text: "SELECT\n  a.app_id,\n  a.owner_org,\n  COALESCE(SUM(dv.install), 0) AS all_updates,\n  COALESCE(SUM(dv.fail), 0) AS failed_updates,\n  COALESCE(SUM(dv.get), 0) AS update_checks\nFROM public.apps a\nLEFT JOIN public.daily_version dv\n  ON dv.app_id = a.app_id AND dv.date >= $1::date AND dv.date < $2::date\nWHERE a.app_id = ANY($3::text[]) AND a.owner_org IS NOT NULL\nGROUP BY a.app_id, a.owner_org",
  order: ["startDate","endDate","appIds"],
  marks: [[266,268],[289,291],[319,321]],
  inputs: {"startDate":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false},"endDate":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false},"appIds":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["app_id","text"],["owner_org","text"],["all_updates","decimal"],["failed_updates","decimal"],["update_checks","decimal"]],
  row: (v) => ({ "app_id": v[0], "owner_org": v[1], "all_updates": v[2], "failed_updates": v[3], "update_checks": v[4] }),
  valueChecks: { time: reylo.timeCheck },
  key: ["app_id","owner_org"],
  outer: {},
  source: "backend/functions/_backend/utils/queries/cron_email_stats/get_weekly_report_batch_stats.sql",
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
  source: "backend/functions/_backend/utils/queries/cron_email_stats/get_weekly_report_stats.sql",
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
  source: "backend/functions/_backend/utils/queries/manifest_persist/increment_app_manifest_bundle_count.sql",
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

export const incrementWebhookDeliveryAttemptCount = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH claimed AS (\n  UPDATE public.webhook_deliveries\n  SET attempt_count = attempt_count + 1,\n      status = 'pending',\n      completed_at = NULL,\n      response_status = NULL,\n      response_body = NULL,\n      response_headers = NULL,\n      duration_ms = NULL,\n      next_retry_at = clock_timestamp() + make_interval(secs => :claimLeaseSeconds::integer)\n  WHERE id = :deliveryId\n    AND (\n      status = 'pending'\n      OR (\n        :allowLegacyFailedRetry::boolean\n        AND status = 'failed'\n        AND duration_ms IS NOT NULL\n        AND attempt_count > 0\n        AND event_type <> 'test.ping'\n        AND response_status IS DISTINCT FROM 410\n        AND EXISTS (\n          SELECT 1\n          FROM public.webhooks AS w\n          WHERE w.id = public.webhook_deliveries.webhook_id\n            AND w.enabled = true\n        )\n      )\n    )\n    AND attempt_count < LEAST(COALESCE(NULLIF(max_attempts, 0), 5), 5)\n    AND (next_retry_at IS NULL OR next_retry_at <= now())\n    AND (\n      :forAttempt::nullable(int4) IS NULL\n      OR :forAttempt::nullable(int4) = attempt_count + 1\n      OR (completed_at IS NULL AND attempt_count > 0 AND :forAttempt::nullable(int4) <= attempt_count)\n    )\n    -- UPDATE can evaluate its target list before waiting on a row lock.\n    -- Lock the source and delivery before starting the outbound lease.\n    AND id = (\n      SELECT d.id FROM public.webhook_deliveries AS d\n      WHERE d.id = :deliveryId\n        AND (:messageId::nullable(text) IS NULL OR EXISTS (\n          SELECT 1 FROM pgmq.q_webhook_delivery AS source\n          WHERE source.msg_id = :messageId::nullable(text)::bigint\n          FOR UPDATE\n        ))\n      FOR UPDATE OF d\n    )\n  RETURNING attempt_count, next_retry_at::text AS lease_deadline\n), owner AS (\n  -- A later read of this message can exhaust its queue budget while the\n  -- holder is still working. A different message must not expire this lease.\n  UPDATE pgmq.q_webhook_delivery AS q\n  SET headers = COALESCE(q.headers, '{}'::jsonb) || jsonb_build_object(\n    'webhook_claim_deadline', claimed.lease_deadline,\n    'webhook_claim_attempt', claimed.attempt_count\n  )\n  FROM claimed\n  WHERE q.msg_id = :messageId::nullable(text)::bigint\n), restored AS (\n  UPDATE public.webhook_deliveries\n  SET status = 'pending', completed_at = COALESCE(completed_at, now())\n  WHERE id = :deliveryId\n    AND :allowLegacyFailedRetry::boolean\n    AND status = 'failed'\n    AND duration_ms IS NOT NULL\n    AND next_retry_at > now()\n    AND attempt_count > 0\n    AND attempt_count < LEAST(COALESCE(NULLIF(max_attempts, 0), 5), 5)\n    AND event_type <> 'test.ping'\n    AND response_status IS DISTINCT FROM 410\n    AND EXISTS (\n      SELECT 1 FROM public.webhooks AS w\n      WHERE w.id = public.webhook_deliveries.webhook_id AND w.enabled\n    )\n)\nSELECT attempt_count, lease_deadline FROM claimed LIMIT 1\n",
  params: ["claimLeaseSeconds","deliveryId","allowLegacyFailedRetry","forAttempt","messageId"],
  cardinality: "maybeOne",
  text: "WITH claimed AS (\n  UPDATE public.webhook_deliveries\n  SET attempt_count = attempt_count + 1,\n      status = 'pending',\n      completed_at = NULL,\n      response_status = NULL,\n      response_body = NULL,\n      response_headers = NULL,\n      duration_ms = NULL,\n      next_retry_at = clock_timestamp() + make_interval(secs => $1::integer)\n  WHERE id = $2\n    AND (\n      status = 'pending'\n      OR (\n        $3::boolean\n        AND status = 'failed'\n        AND duration_ms IS NOT NULL\n        AND attempt_count > 0\n        AND event_type <> 'test.ping'\n        AND response_status IS DISTINCT FROM 410\n        AND EXISTS (\n          SELECT 1\n          FROM public.webhooks AS w\n          WHERE w.id = public.webhook_deliveries.webhook_id\n            AND w.enabled = true\n        )\n      )\n    )\n    AND attempt_count < LEAST(COALESCE(NULLIF(max_attempts, 0), 5), 5)\n    AND (next_retry_at IS NULL OR next_retry_at <= now())\n    AND (\n      $4::int4 IS NULL\n      OR $4::int4 = attempt_count + 1\n      OR (completed_at IS NULL AND attempt_count > 0 AND $4::int4 <= attempt_count)\n    )\n    -- UPDATE can evaluate its target list before waiting on a row lock.\n    -- Lock the source and delivery before starting the outbound lease.\n    AND id = (\n      SELECT d.id FROM public.webhook_deliveries AS d\n      WHERE d.id = $2\n        AND ($5::text IS NULL OR EXISTS (\n          SELECT 1 FROM pgmq.q_webhook_delivery AS source\n          WHERE source.msg_id = $5::text::bigint\n          FOR UPDATE\n        ))\n      FOR UPDATE OF d\n    )\n  RETURNING attempt_count, next_retry_at::text AS lease_deadline\n), owner AS (\n  -- A later read of this message can exhaust its queue budget while the\n  -- holder is still working. A different message must not expire this lease.\n  UPDATE pgmq.q_webhook_delivery AS q\n  SET headers = COALESCE(q.headers, '{}'::jsonb) || jsonb_build_object(\n    'webhook_claim_deadline', claimed.lease_deadline,\n    'webhook_claim_attempt', claimed.attempt_count\n  )\n  FROM claimed\n  WHERE q.msg_id = $5::text::bigint\n), restored AS (\n  UPDATE public.webhook_deliveries\n  SET status = 'pending', completed_at = COALESCE(completed_at, now())\n  WHERE id = $2\n    AND $3::boolean\n    AND status = 'failed'\n    AND duration_ms IS NOT NULL\n    AND next_retry_at > now()\n    AND attempt_count > 0\n    AND attempt_count < LEAST(COALESCE(NULLIF(max_attempts, 0), 5), 5)\n    AND event_type <> 'test.ping'\n    AND response_status IS DISTINCT FROM 410\n    AND EXISTS (\n      SELECT 1 FROM public.webhooks AS w\n      WHERE w.id = public.webhook_deliveries.webhook_id AND w.enabled\n    )\n)\nSELECT attempt_count, lease_deadline FROM claimed LIMIT 1",
  order: ["claimLeaseSeconds","deliveryId","allowLegacyFailedRetry","forAttempt","messageId"],
  marks: [[326,328],[352,354],[409,411],[942,944],[968,970],[1054,1056],[1320,1322],[1336,1338],[1455,1457],[2015,2017],[2168,2170],[2179,2181]],
  inputs: {"claimLeaseSeconds":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false},"deliveryId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"allowLegacyFailedRetry":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"forAttempt":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":true},"messageId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true}},
  columns: [["attempt_count","int"],["lease_deadline","text"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "attempt_count": v[0], "lease_deadline": v[1] }),
  outer: {"limit":true,"lock":true,"writes":true},
  source: "backend/functions/_backend/utils/queries/webhook/increment_webhook_delivery_attempt_count.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<incrementWebhookDeliveryAttemptCount.Params, incrementWebhookDeliveryAttemptCount.Row, "maybeOne", "postgres", incrementWebhookDeliveryAttemptCount.QueryError> & QueryColumns<incrementWebhookDeliveryAttemptCount.Row> & {
  readonly source: string;
  readonly "~standard": incrementWebhookDeliveryAttemptCount.StandardQuery;
};
export declare namespace incrementWebhookDeliveryAttemptCount {
  type Params = { claimLeaseSeconds: number; deliveryId: string; allowLegacyFailedRetry: boolean; forAttempt?: number | null; messageId?: string | null };
  type Row = { attempt_count: number; lease_deadline: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "attempt_count"; decode(value: string): number }, { readonly name: "lease_deadline"; decode(value: string): string }] } }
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
  source: "backend/functions/_backend/utils/queries/supabase/insert_bandwidth_usage.sql",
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
  source: "backend/functions/_backend/utils/queries/supabase/insert_device_usage.sql",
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

export const insertDocFeedback = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.agent_doc_feedback (\n  page_path, page_url, kind, message, message_hash, context,\n  user_id, org_id, apikey_id, ip_hash, source, first_seen_at, last_seen_at\n) VALUES (\n  :pagePath, :pageUrl, :kind, :message, :messageHash, :context::nullable(jsonb),\n  :userId::nullable(uuid), :orgId::nullable(uuid), :apikeyId::nullable(int8), :ipHash::nullable(text), :source,\n  clock_timestamp(), clock_timestamp()\n)\nRETURNING id",
  params: ["pagePath","pageUrl","kind","message","messageHash","context","userId","orgId","apikeyId","ipHash","source"],
  cardinality: "one",
  text: "INSERT INTO public.agent_doc_feedback (\n  page_path, page_url, kind, message, message_hash, context,\n  user_id, org_id, apikey_id, ip_hash, source, first_seen_at, last_seen_at\n) VALUES (\n  $1, $2, $3, $4, $5, $6::jsonb,\n  $7::uuid, $8::uuid, $9::int8, $10::text, $11,\n  clock_timestamp(), clock_timestamp()\n)\nRETURNING id",
  order: ["pagePath","pageUrl","kind","message","messageHash","context","userId","orgId","apikeyId","ipHash","source"],
  marks: [[189,191],[193,195],[197,199],[201,203],[205,207],[209,211],[222,224],[232,234],[242,244],[252,255],[263,266]],
  inputs: {"pagePath":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"pageUrl":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"kind":{"type":{"kind":"enum","type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"values":[{"value":"question"},{"value":"frustration"},{"value":"bug"},{"value":"suggestion"}]},"kind":"text","nullable":false},"message":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"messageHash":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"context":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":true},"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true},"apikeyId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":true},"ipHash":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"source":{"type":{"kind":"enum","type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"values":[{"value":"mcp"},{"value":"cli"}]},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  jsonWriter: reylo.jsonWriter,
  source: "backend/functions/_backend/utils/queries/doc_agent_feedback/insert_doc_feedback.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<insertDocFeedback.Params, insertDocFeedback.Row, "one", "postgres", insertDocFeedback.QueryError> & QueryColumns<insertDocFeedback.Row> & {
  readonly source: string;
  readonly "~standard": insertDocFeedback.StandardQuery;
};
export declare namespace insertDocFeedback {
  type Params = { pagePath: string; pageUrl: string; kind: "question" | "frustration" | "bug" | "suggestion"; message: string; messageHash: string; context?: JsonInput; userId?: string | null; orgId?: string | null; apikeyId?: number | bigint | string | null; ipHash?: string | null; source: "mcp" | "cli" };
  type Row = { id: string };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "created_at" | "first_seen_at" | "id" | "kind" | "last_seen_at" | "message" | "message_hash" | "page_path" | "page_url" | "repeat_count" | "source"; table: "agent_doc_feedback" };
    "23503": { constraint: "agent_doc_feedback_apikey_id_fkey" | "agent_doc_feedback_org_id_fkey"; table: "agent_doc_feedback" | "apikeys" | "orgs" };
    "23505": { constraint: "agent_doc_feedback_pkey"; table: "agent_doc_feedback" };
    "23514": { constraint: "agent_doc_feedback_kind_check" | "agent_doc_feedback_source_check"; table: "agent_doc_feedback" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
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
  source: "backend/functions/_backend/utils/queries/mcp_events/insert_mcp_subscription.sql",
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
  source: "backend/functions/_backend/utils/queries/supabase/insert_stats_log.sql",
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
  sql: "INSERT INTO public.version_files (app_version_id, file_ids)\nSELECT :versionId::bigint, pg_catalog.array_agg(df.id ORDER BY entry.ord)\nFROM pg_catalog.jsonb_array_elements(:rows::jsonb) WITH ORDINALITY AS entry(value, ord)\nINNER JOIN public.delta_files AS df\n  ON df.entry_key = pg_catalog.sha256(\n    pg_catalog.convert_to(\n      pg_catalog.json_build_array(\n        entry.value->>'s3_path',\n        entry.value->>'file_name',\n        entry.value->>'file_hash'\n      )::text,\n      'UTF8'\n    )\n  )\n",
  params: ["versionId","rows"],
  cardinality: "none",
  text: "INSERT INTO public.version_files (app_version_id, file_ids)\nSELECT $1::bigint, pg_catalog.array_agg(df.id ORDER BY entry.ord)\nFROM pg_catalog.jsonb_array_elements($2::jsonb) WITH ORDINALITY AS entry(value, ord)\nINNER JOIN public.delta_files AS df\n  ON df.entry_key = pg_catalog.sha256(\n    pg_catalog.convert_to(\n      pg_catalog.json_build_array(\n        entry.value->>'s3_path',\n        entry.value->>'file_name',\n        entry.value->>'file_hash'\n      )::text,\n      'UTF8'\n    )\n  )",
  order: ["versionId","rows"],
  marks: [[67,69],[163,165]],
  inputs: {"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"rows":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false}},
  columns: [],
  jsonWriter: reylo.jsonWriter,
  source: "backend/functions/_backend/utils/queries/manifest_persist/insert_version_files.sql",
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
  source: "backend/functions/_backend/utils/queries/supabase/insert_version_usage.sql",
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
  source: "backend/functions/_backend/utils/queries/webhook/insert_webhook_deliveries_batch.sql",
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
  source: "backend/functions/_backend/utils/queries/webhook/insert_webhook_delivery.sql",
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
  source: "backend/functions/_backend/utils/queries/supabase/is_allowed_action_org.sql",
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
  source: "backend/functions/_backend/utils/queries/supabase/is_canceled_org.sql",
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
  source: "backend/functions/_backend/utils/queries/supabase/is_good_plan_v5_org.sql",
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
  source: "backend/functions/_backend/utils/queries/supabase/is_onboarded_org.sql",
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
  source: "backend/functions/_backend/utils/queries/supabase/is_onboarding_needed_org.sql",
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
  source: "backend/functions/_backend/utils/queries/supabase/is_paying_org.sql",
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
  source: "backend/functions/_backend/utils/queries/supabase/is_trial_org.sql",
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
  readOnly: true,
  text: "SELECT app_id\nFROM public.apps",
  order: [],
  marks: [],
  inputs: {},
  columns: [["app_id","text"]],
  row: (v) => ({ "app_id": v[0] }),
  key: ["app_id"],
  outer: {},
  source: "backend/functions/_backend/utils/queries/supabase/list_all_apps.sql",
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

export const listAppsCreatedBefore = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT app_id\nFROM public.apps\nWHERE created_at < :createdBefore::timestamptz\n",
  params: ["createdBefore"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT app_id\nFROM public.apps\nWHERE created_at < $1::timestamptz",
  order: ["createdBefore"],
  marks: [[50,52]],
  inputs: {"createdBefore":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [["app_id","text"]],
  row: (v) => ({ "app_id": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  key: ["app_id"],
  outer: {},
  source: "backend/functions/_backend/utils/queries/supabase/list_apps_created_before.sql",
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

export const listCallerAppChannelIds = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT c.id AS channel_id, rb.expires_at\nFROM public.apps AS a\nINNER JOIN public.channels AS c ON c.app_id = a.app_id AND c.owner_org = a.owner_org\nINNER JOIN public.role_bindings AS rb\n  ON rb.scope_type = public.rbac_scope_channel()\n  AND rb.org_id = a.owner_org\n  AND rb.app_id = a.id\n  AND rb.channel_id = c.rbac_id\nWHERE a.app_id = :appId\n  AND (\n    (:principalType = 'apikey' AND rb.principal_type = public.rbac_principal_apikey() AND rb.principal_id = :principalId::uuid)\n    OR (:principalType = 'user' AND rb.principal_type = public.rbac_principal_user() AND rb.principal_id = :principalId::uuid)\n    OR (:principalType = 'user' AND rb.principal_type = public.rbac_principal_group() AND EXISTS (\n      SELECT 1\n      FROM public.group_members AS gm\n      INNER JOIN public.groups AS g ON g.id = gm.group_id\n      WHERE gm.user_id = :principalId::uuid\n        AND gm.group_id = rb.principal_id\n        AND g.org_id = a.owner_org\n    ))\n  )\nORDER BY c.id ASC\n",
  params: ["appId","principalType","principalId"],
  cardinality: "many",
  text: "SELECT c.id AS channel_id, rb.expires_at\nFROM public.apps AS a\nINNER JOIN public.channels AS c ON c.app_id = a.app_id AND c.owner_org = a.owner_org\nINNER JOIN public.role_bindings AS rb\n  ON rb.scope_type = public.rbac_scope_channel()\n  AND rb.org_id = a.owner_org\n  AND rb.app_id = a.id\n  AND rb.channel_id = c.rbac_id\nWHERE a.app_id = $1\n  AND (\n    ($2 = 'apikey' AND rb.principal_type = public.rbac_principal_apikey() AND rb.principal_id = $3::uuid)\n    OR ($2 = 'user' AND rb.principal_type = public.rbac_principal_user() AND rb.principal_id = $3::uuid)\n    OR ($2 = 'user' AND rb.principal_type = public.rbac_principal_group() AND EXISTS (\n      SELECT 1\n      FROM public.group_members AS gm\n      INNER JOIN public.groups AS g ON g.id = gm.group_id\n      WHERE gm.user_id = $3::uuid\n        AND gm.group_id = rb.principal_id\n        AND g.org_id = a.owner_org\n    ))\n  )\nORDER BY c.id ASC",
  order: ["appId","principalType","principalId"],
  marks: [[337,339],[353,355],[444,446],[462,464],[549,551],[567,569],[782,784]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"principalType":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"principalId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["channel_id","int8"],["expires_at","timestamptz"]],
  readers: { int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "channel_id": v[0], "expires_at": v[1] }),
  outer: {"order":true},
  source: "backend/functions/_backend/utils/queries/billing_gate/list_caller_app_channel_ids.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listCallerAppChannelIds.Params, listCallerAppChannelIds.Row, "many", "postgres", listCallerAppChannelIds.QueryError> & QueryColumns<listCallerAppChannelIds.Row> & {
  readonly source: string;
  readonly "~standard": listCallerAppChannelIds.StandardQuery;
};
export declare namespace listCallerAppChannelIds {
  type Params = { appId: string; principalType: string; principalId: string };
  type Row = { channel_id: bigint; expires_at: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "channel_id"; decode(value: string): bigint }, { readonly name: "expires_at"; decode(value: string): string }] } }
}

export const listChannelDeviceOverridesForCounts = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT cd.device_id, cd.channel_id,\n  (SELECT json_build_object('name', ch.name) FROM public.channels ch WHERE ch.id = cd.channel_id) AS channels\nFROM public.channel_devices cd\nWHERE cd.app_id = :appId\nORDER BY cd.updated_at DESC\nLIMIT :scanLimit\n",
  params: ["appId","scanLimit"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT cd.device_id, cd.channel_id,\n  (SELECT json_build_object('name', ch.name) FROM public.channels ch WHERE ch.id = cd.channel_id) AS channels\nFROM public.channel_devices cd\nWHERE cd.app_id = $1\nORDER BY cd.updated_at DESC\nLIMIT $2",
  order: ["appId","scanLimit"],
  marks: [[195,197],[232,234]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"scanLimit":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["device_id","text"],["channel_id","int8"],["channels","json"]],
  readers: { int8: reylo.readInt8, json: reylo.readJson },
  row: (v) => ({ "device_id": v[0], "channel_id": v[1], "channels": v[2] }),
  key: ["device_id"],
  outer: {"order":true,"limit":true},
  source: "backend/functions/_backend/utils/queries/supabase/list_channel_device_overrides_for_counts.sql",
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

export const listCompatibilityEventOrgs = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, org_id\nFROM public.compatibility_events\nWHERE id = ANY(:eventIds::bigint[])\n",
  params: ["eventIds"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT id, org_id\nFROM public.compatibility_events\nWHERE id = ANY($1::bigint[])",
  order: ["eventIds"],
  marks: [[66,68]],
  inputs: {"eventIds":{"type":{"kind":"array","element":{"type":{"kind":"integer","bits":64,"label":"int8"},"nullable":true},"label":"_int8"},"kind":"int8[]","nullable":false}},
  columns: [["id","int8"],["org_id","text"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "org_id": v[1] }),
  key: ["id"],
  outer: {},
  source: "backend/functions/_backend/utils/queries/billing_gate/list_compatibility_event_orgs.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listCompatibilityEventOrgs.Params, listCompatibilityEventOrgs.Row, "many", "postgres", listCompatibilityEventOrgs.QueryError> & QueryColumns<listCompatibilityEventOrgs.Row> & {
  readonly source: string;
  readonly "~standard": listCompatibilityEventOrgs.StandardQuery;
};
export declare namespace listCompatibilityEventOrgs {
  type Params = { eventIds: (number | bigint | string)[] };
  type Row = { id: bigint; org_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "org_id"; decode(value: string): string }] } }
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
  source: "backend/functions/_backend/utils/queries/supabase/list_deleted_apps_at_date.sql",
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
  source: "backend/functions/_backend/utils/queries/stats/list_demo_log_devices.sql",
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
  source: "backend/functions/_backend/utils/queries/rbac/list_denied_channel_ids_for_permission.sql",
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
  readOnly: true,
  text: "SELECT device_id, version_name\nFROM public.devices\nWHERE app_id = $1",
  order: ["appId"],
  marks: [[66,68]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["device_id","text"],["version_name","text"]],
  row: (v) => ({ "device_id": v[0], "version_name": v[1] }),
  key: ["device_id"],
  outer: {},
  source: "backend/functions/_backend/utils/queries/supabase/list_device_versions_by_app.sql",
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
  readOnly: true,
  text: "SELECT device_id, version_name\nFROM public.devices\nWHERE app_id = $1 AND default_channel = $2",
  order: ["appId","channelName"],
  marks: [[66,68],[91,93]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"channelName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["device_id","text"],["version_name","text"]],
  row: (v) => ({ "device_id": v[0], "version_name": v[1] }),
  key: ["device_id"],
  outer: {},
  source: "backend/functions/_backend/utils/queries/supabase/list_device_versions_by_channel.sql",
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
  readOnly: true,
  text: "SELECT device_id, version_name\nFROM public.devices\nWHERE app_id = $1 AND device_id = ANY($2::text[])",
  order: ["appId","deviceIds"],
  marks: [[66,68],[89,91]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"deviceIds":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["device_id","text"],["version_name","text"]],
  row: (v) => ({ "device_id": v[0], "version_name": v[1] }),
  key: ["device_id"],
  outer: {},
  source: "backend/functions/_backend/utils/queries/supabase/list_device_versions_by_device_ids.sql",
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
  readOnly: true,
  text: "SELECT device_id, version_name\nFROM public.devices\nWHERE app_id = $1\n  AND (default_channel IS NULL OR default_channel = '')\n  AND platform::text = ANY($2::text[])",
  order: ["appId","platforms"],
  marks: [[66,68],[152,154]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"platforms":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["device_id","text"],["version_name","text"]],
  row: (v) => ({ "device_id": v[0], "version_name": v[1] }),
  key: ["device_id"],
  outer: {},
  source: "backend/functions/_backend/utils/queries/supabase/list_device_versions_for_default_platforms.sql",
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
  source: "backend/functions/_backend/utils/queries/mcp_events/list_mcp_event_subscriptions.sql",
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

export const listOrgAppIdsForCachePurge = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT app_id\nFROM public.apps\nWHERE owner_org = :orgId::uuid\nORDER BY app_id\n",
  params: ["orgId"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT app_id\nFROM public.apps\nWHERE owner_org = $1::uuid\nORDER BY app_id",
  order: ["orgId"],
  marks: [[49,51]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["app_id","text"]],
  row: (v) => ({ "app_id": v[0] }),
  key: ["app_id"],
  ordered: true,
  outer: {"order":true},
  source: "backend/functions/_backend/utils/queries/cloudflare_cache_purge/list_org_app_ids_for_cache_purge.sql",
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
  source: "backend/functions/_backend/utils/queries/org_email_notifications/list_org_scope_role_bindings.sql",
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

export const listOrgsBillingGate = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT\n  o.id AS org_id,\n  o.created_at AS org_created_at,\n  o.created_by,\n  o.has_usage_credits,\n  si.status AS stripe_status,\n  si.is_good_plan,\n  si.trial_at,\n  si.paid_at,\n  si.created_at AS provisioned_at,\n  si.canceled_at,\n  si.subscription_id\nFROM public.orgs AS o\nLEFT JOIN public.stripe_info AS si ON si.customer_id = o.customer_id\nWHERE o.id = ANY(:orgIds::uuid[])\nORDER BY o.id ASC\n",
  params: ["orgIds"],
  cardinality: "many",
  text: "SELECT\n  o.id AS org_id,\n  o.created_at AS org_created_at,\n  o.created_by,\n  o.has_usage_credits,\n  si.status AS stripe_status,\n  si.is_good_plan,\n  si.trial_at,\n  si.paid_at,\n  si.created_at AS provisioned_at,\n  si.canceled_at,\n  si.subscription_id\nFROM public.orgs AS o\nLEFT JOIN public.stripe_info AS si ON si.customer_id = o.customer_id\nWHERE o.id = ANY($1::uuid[])\nORDER BY o.id ASC",
  order: ["orgIds"],
  marks: [[358,360]],
  inputs: {"orgIds":{"type":{"kind":"array","element":{"type":{"kind":"uuid","label":"uuid"},"nullable":true},"label":"_uuid"},"kind":"text[]","nullable":false}},
  columns: [["org_id","text"],["org_created_at","timestamptz"],["created_by","text"],["has_usage_credits","bool"],["stripe_status","text"],["is_good_plan","bool"],["trial_at","timestamptz"],["paid_at","timestamptz"],["provisioned_at","timestamptz"],["canceled_at","timestamptz"],["subscription_id","text"]],
  readers: { bool: reylo.readBool, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "org_id": v[0], "org_created_at": v[1], "created_by": v[2], "has_usage_credits": v[3], "stripe_status": v[4], "is_good_plan": v[5], "trial_at": v[6], "paid_at": v[7], "provisioned_at": v[8], "canceled_at": v[9], "subscription_id": v[10] }),
  key: ["org_id"],
  ordered: true,
  outer: {"order":true},
  source: "backend/functions/_backend/utils/queries/billing_gate/list_orgs_billing_gate.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listOrgsBillingGate.Params, listOrgsBillingGate.Row, "many", "postgres", listOrgsBillingGate.QueryError> & QueryColumns<listOrgsBillingGate.Row> & {
  readonly source: string;
  readonly "~standard": listOrgsBillingGate.StandardQuery;
};
export declare namespace listOrgsBillingGate {
  type Params = { orgIds: string[] };
  type Row = {
    org_id: string;
    org_created_at: string | null;
    created_by: string;
    /** True only with positive, unexpired usage credits. */
    has_usage_credits: boolean;
    stripe_status: "created" | "succeeded" | "updated" | "failed" | "deleted" | "canceled" | null;
    is_good_plan: boolean | null;
    trial_at: string | null;
    /** Timestamp when the org first became a paying customer */
    paid_at: string | null;
    provisioned_at: string | null;
    canceled_at: string | null;
    subscription_id: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "org_id"; decode(value: string): string }, { readonly name: "org_created_at"; decode(value: string): string }, { readonly name: "created_by"; decode(value: string): string }, { readonly name: "has_usage_credits"; decode(value: string): boolean }, { readonly name: "stripe_status"; decode(value: string): "created" | "succeeded" | "updated" | "failed" | "deleted" | "canceled" }, { readonly name: "is_good_plan"; decode(value: string): boolean }, { readonly name: "trial_at"; decode(value: string): string }, { readonly name: "paid_at"; decode(value: string): string }, { readonly name: "provisioned_at"; decode(value: string): string }, { readonly name: "canceled_at"; decode(value: string): string }, { readonly name: "subscription_id"; decode(value: string): string }]; readonly ordered: true } }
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
  source: "backend/functions/_backend/utils/queries/supabase/list_user_active_orgs_for_apikeys.sql",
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

export const listUserOrgBillingGate = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH member_orgs AS (\n  SELECT rb.org_id, rb.expires_at AS membership_expires_at\n  FROM public.role_bindings AS rb\n  WHERE rb.principal_type = public.rbac_principal_user()\n    AND rb.principal_id = :userId::uuid\n    AND rb.org_id IS NOT NULL\n  UNION ALL\n  SELECT grb.org_id, grb.expires_at AS membership_expires_at\n  FROM public.group_members AS gm\n  INNER JOIN public.groups AS g ON g.id = gm.group_id\n  INNER JOIN public.role_bindings AS grb\n    ON grb.principal_type = public.rbac_principal_group()\n    AND grb.principal_id = gm.group_id\n    AND grb.org_id = g.org_id\n  WHERE gm.user_id = :userId::uuid\n    AND grb.org_id IS NOT NULL\n)\nSELECT\n  o.id AS org_id,\n  o.created_at AS org_created_at,\n  o.created_by,\n  o.has_usage_credits,\n  si.status AS stripe_status,\n  si.is_good_plan,\n  si.trial_at,\n  si.paid_at,\n  si.created_at AS provisioned_at,\n  si.canceled_at,\n  si.subscription_id,\n  CASE\n    WHEN bool_or(m.membership_expires_at IS NULL) THEN NULL\n    ELSE MAX(m.membership_expires_at)\n  END AS membership_expires_at\nFROM member_orgs AS m\nINNER JOIN public.orgs AS o ON o.id = m.org_id\nLEFT JOIN public.stripe_info AS si ON si.customer_id = o.customer_id\nGROUP BY\n  o.id,\n  o.created_at,\n  o.created_by,\n  o.has_usage_credits,\n  si.status,\n  si.is_good_plan,\n  si.trial_at,\n  si.paid_at,\n  si.created_at,\n  si.canceled_at,\n  si.subscription_id\nORDER BY o.id ASC\n",
  params: ["userId"],
  cardinality: "many",
  text: "WITH member_orgs AS (\n  SELECT rb.org_id, rb.expires_at AS membership_expires_at\n  FROM public.role_bindings AS rb\n  WHERE rb.principal_type = public.rbac_principal_user()\n    AND rb.principal_id = $1::uuid\n    AND rb.org_id IS NOT NULL\n  UNION ALL\n  SELECT grb.org_id, grb.expires_at AS membership_expires_at\n  FROM public.group_members AS gm\n  INNER JOIN public.groups AS g ON g.id = gm.group_id\n  INNER JOIN public.role_bindings AS grb\n    ON grb.principal_type = public.rbac_principal_group()\n    AND grb.principal_id = gm.group_id\n    AND grb.org_id = g.org_id\n  WHERE gm.user_id = $1::uuid\n    AND grb.org_id IS NOT NULL\n)\nSELECT\n  o.id AS org_id,\n  o.created_at AS org_created_at,\n  o.created_by,\n  o.has_usage_credits,\n  si.status AS stripe_status,\n  si.is_good_plan,\n  si.trial_at,\n  si.paid_at,\n  si.created_at AS provisioned_at,\n  si.canceled_at,\n  si.subscription_id,\n  CASE\n    WHEN bool_or(m.membership_expires_at IS NULL) THEN NULL\n    ELSE MAX(m.membership_expires_at)\n  END AS membership_expires_at\nFROM member_orgs AS m\nINNER JOIN public.orgs AS o ON o.id = m.org_id\nLEFT JOIN public.stripe_info AS si ON si.customer_id = o.customer_id\nGROUP BY\n  o.id,\n  o.created_at,\n  o.created_by,\n  o.has_usage_credits,\n  si.status,\n  si.is_good_plan,\n  si.trial_at,\n  si.paid_at,\n  si.created_at,\n  si.canceled_at,\n  si.subscription_id\nORDER BY o.id ASC",
  order: ["userId"],
  marks: [[198,200],[587,589]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["org_id","text"],["org_created_at","timestamptz"],["created_by","text"],["has_usage_credits","bool"],["stripe_status","text"],["is_good_plan","bool"],["trial_at","timestamptz"],["paid_at","timestamptz"],["provisioned_at","timestamptz"],["canceled_at","timestamptz"],["subscription_id","text"],["membership_expires_at","timestamptz"]],
  readers: { bool: reylo.readBool, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "org_id": v[0], "org_created_at": v[1], "created_by": v[2], "has_usage_credits": v[3], "stripe_status": v[4], "is_good_plan": v[5], "trial_at": v[6], "paid_at": v[7], "provisioned_at": v[8], "canceled_at": v[9], "subscription_id": v[10], "membership_expires_at": v[11] }),
  key: ["org_id","org_created_at","created_by","has_usage_credits","stripe_status","is_good_plan","trial_at","paid_at","provisioned_at","canceled_at","subscription_id"],
  outer: {"order":true},
  source: "backend/functions/_backend/utils/queries/billing_gate/list_user_org_billing_gate.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listUserOrgBillingGate.Params, listUserOrgBillingGate.Row, "many", "postgres", listUserOrgBillingGate.QueryError> & QueryColumns<listUserOrgBillingGate.Row> & {
  readonly source: string;
  readonly "~standard": listUserOrgBillingGate.StandardQuery;
};
export declare namespace listUserOrgBillingGate {
  type Params = { userId: string };
  type Row = {
    org_id: string;
    org_created_at: string | null;
    created_by: string;
    /** True only with positive, unexpired usage credits. */
    has_usage_credits: boolean;
    stripe_status: "created" | "succeeded" | "updated" | "failed" | "deleted" | "canceled" | null;
    is_good_plan: boolean | null;
    trial_at: string | null;
    /** Timestamp when the org first became a paying customer */
    paid_at: string | null;
    provisioned_at: string | null;
    canceled_at: string | null;
    subscription_id: string | null;
    membership_expires_at: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "org_id"; decode(value: string): string }, { readonly name: "org_created_at"; decode(value: string): string }, { readonly name: "created_by"; decode(value: string): string }, { readonly name: "has_usage_credits"; decode(value: string): boolean }, { readonly name: "stripe_status"; decode(value: string): "created" | "succeeded" | "updated" | "failed" | "deleted" | "canceled" }, { readonly name: "is_good_plan"; decode(value: string): boolean }, { readonly name: "trial_at"; decode(value: string): string }, { readonly name: "paid_at"; decode(value: string): string }, { readonly name: "provisioned_at"; decode(value: string): string }, { readonly name: "canceled_at"; decode(value: string): string }, { readonly name: "subscription_id"; decode(value: string): string }, { readonly name: "membership_expires_at"; decode(value: string): string }] } }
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
  source: "backend/functions/_backend/utils/queries/bundle_soft_delete/lock_bundle_lifecycles.sql",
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
  source: "backend/functions/_backend/utils/queries/manifest_persist/lock_delta_gc_shared.sql",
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

export const lockDocFeedbackDedupe = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT pg_advisory_xact_lock(hashtextextended(:lockKey, 0))",
  params: ["lockKey"],
  cardinality: "one",
  value: true,
  text: "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
  order: ["lockKey"],
  marks: [[46,48]],
  inputs: {"lockKey":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["pg_advisory_xact_lock","text"]],
  row: (v) => ({ "pg_advisory_xact_lock": v[0] }),
  outer: {},
  source: "backend/functions/_backend/utils/queries/doc_agent_feedback/lock_doc_feedback_dedupe.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<lockDocFeedbackDedupe.Params, lockDocFeedbackDedupe.Row, "one", "postgres", lockDocFeedbackDedupe.QueryError> & QueryColumns<lockDocFeedbackDedupe.Row> & {
  readonly source: string;
  readonly "~standard": lockDocFeedbackDedupe.StandardQuery;
};
export declare namespace lockDocFeedbackDedupe {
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
  source: "backend/functions/_backend/utils/queries/bundle_soft_delete/lock_next_active_bundles.sql",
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
  source: "backend/functions/_backend/utils/queries/supabase/lock_user_for_apikey_creation.sql",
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
  source: "backend/functions/_backend/utils/queries/manifest_cleanup/lock_version_for_manifest_cleanup.sql",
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
  source: "backend/functions/_backend/utils/queries/manifest_persist/lock_version_for_manifest_persist.sql",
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

export const markWebhookDeliveryFailed = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.webhook_deliveries\nSET status = 'failed',\n    next_retry_at = NULL\nWHERE id = :deliveryId\n",
  params: ["deliveryId"],
  cardinality: "none",
  text: "UPDATE public.webhook_deliveries\nSET status = 'failed',\n    next_retry_at = NULL\nWHERE id = $1",
  order: ["deliveryId"],
  marks: [[92,94]],
  inputs: {"deliveryId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/utils/queries/webhook/mark_webhook_delivery_failed.sql",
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
  source: "backend/functions/_backend/utils/queries/manifest_persist/queue_unsized_delta_files.sql",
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
  source: "backend/functions/_backend/utils/queries/webhook/queue_webhook_deliveries_batch.sql",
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
  source: "backend/functions/_backend/utils/queries/webhook/queue_webhook_delivery.sql",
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
  source: "backend/functions/_backend/utils/queries/webhook/queue_webhook_delivery_with_delay.sql",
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

export const queueWebhookExpiry = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT pgmq.send(:queueName::text, :message::jsonb, '{\"webhook_expiry\":true}'::jsonb, :delaySeconds::integer) AS msg_id\nLIMIT 1\n",
  params: ["queueName","message","delaySeconds"],
  cardinality: "maybeOne",
  text: "SELECT pgmq.send($1::text, $2::jsonb, '{\"webhook_expiry\":true}'::jsonb, $3::integer) AS msg_id\nLIMIT 1",
  order: ["queueName","message","delaySeconds"],
  marks: [[17,19],[27,29],[72,74]],
  inputs: {"queueName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"message":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false},"delaySeconds":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false}},
  columns: [["msg_id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "msg_id": v[0] }),
  jsonWriter: reylo.jsonWriter,
  outer: {"limit":true},
  source: "backend/functions/_backend/utils/queries/webhook/queue_webhook_expiry.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<queueWebhookExpiry.Params, queueWebhookExpiry.Row, "maybeOne", "postgres", queueWebhookExpiry.QueryError> & QueryColumns<queueWebhookExpiry.Row> & {
  readonly source: string;
  readonly "~standard": queueWebhookExpiry.StandardQuery;
};
export declare namespace queueWebhookExpiry {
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
  source: "backend/functions/_backend/utils/queries/daily_bandwidth/raise_daily_bandwidth.sql",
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
  source: "backend/functions/_backend/utils/queries/supabase/read_bandwidth_usage_rpc.sql",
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
  readOnly: true,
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
  source: "backend/functions/_backend/utils/queries/channel_impact_population/read_channel_device_population_groups.sql",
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
  source: "backend/functions/_backend/utils/queries/supabase/read_device_usage_rpc.sql",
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
  source: "backend/functions/_backend/utils/queries/supabase/read_native_active_devices_summary_rpc.sql",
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
  source: "backend/functions/_backend/utils/queries/supabase/read_native_daily_platform_active_rpc.sql",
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
  source: "backend/functions/_backend/utils/queries/supabase/read_native_version_usage_rpc.sql",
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
  source: "backend/functions/_backend/utils/queries/supabase/read_stats_insights_actions.sql",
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
  source: "backend/functions/_backend/utils/queries/supabase/read_stats_insights_daily.sql",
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
  source: "backend/functions/_backend/utils/queries/supabase/read_stats_insights_devices.sql",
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
  source: "backend/functions/_backend/utils/queries/supabase/read_stats_insights_summary.sql",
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
  source: "backend/functions/_backend/utils/queries/supabase/read_stats_insights_versions.sql",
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
  source: "backend/functions/_backend/utils/queries/supabase/read_version_usage_rpc.sql",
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
  source: "backend/functions/_backend/utils/queries/supabase/reconcile_and_upsert_channel_device.sql",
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

export const reconcileStrandedWebhookDelivery = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH reconciled AS (\n  UPDATE public.webhook_deliveries\n  SET status = 'failed',\n      -- Older claims may retain the prior response. Preserve only a completed result.\n      response_status = CASE WHEN completed_at IS NOT NULL THEN response_status END,\n      response_body = CASE WHEN completed_at IS NOT NULL THEN response_body END,\n      response_headers = CASE WHEN completed_at IS NOT NULL THEN response_headers END,\n      duration_ms = CASE WHEN completed_at IS NOT NULL THEN duration_ms END,\n      completed_at = COALESCE(completed_at, now()),\n      next_retry_at = NULL\n  WHERE id = :deliveryId\n    AND status = 'pending'\n    AND attempt_count >= :effectiveMaxAttempts\n    AND (completed_at IS NOT NULL OR next_retry_at IS NULL OR next_retry_at <= now())\n  RETURNING id\n)\nSELECT\n  EXISTS(SELECT 1 FROM reconciled) AS reconciled,\n  COALESCE(\n    d.status = 'pending'\n      AND d.attempt_count < :effectiveMaxAttempts\n      AND (d.next_retry_at IS NULL OR d.next_retry_at <= now())\n      AND (\n        :forAttempt::nullable(int4) IS NULL\n        OR :forAttempt::nullable(int4) = d.attempt_count + 1\n        OR (d.completed_at IS NULL AND d.attempt_count > 0 AND :forAttempt::nullable(int4) <= d.attempt_count)\n      ),\n    false\n  ) AS is_claimable_now,\n  COALESCE(\n    d.status = 'pending'\n      AND d.completed_at IS NULL\n      AND d.next_retry_at IS NOT NULL\n      AND d.next_retry_at > now(),\n    false\n  ) AS in_flight,\n  COALESCE(\n    d.status = 'pending'\n      AND d.attempt_count < :effectiveMaxAttempts\n      AND d.completed_at IS NOT NULL\n      AND d.next_retry_at IS NOT NULL\n      AND d.next_retry_at > now(),\n    false\n  ) AS retry_scheduled,\n  d.attempt_count,\n  d.next_retry_at::text AS lease_deadline,\n  CASE\n    WHEN d.next_retry_at IS NOT NULL AND d.next_retry_at > now()\n      THEN LEAST(\n        (:maxRetryDelaySeconds::integer)::numeric,\n        GREATEST(1::numeric, CEIL(EXTRACT(EPOCH FROM (d.next_retry_at - now()))))\n      )::integer\n    ELSE NULL\n  END AS retry_delay_seconds,\n  EXISTS (\n    SELECT 1 FROM pgmq.q_webhook_delivery AS q\n    WHERE q.msg_id = :messageId::nullable(text)::bigint\n      AND q.headers ->> 'webhook_claim_deadline' = d.next_retry_at::text\n      AND q.headers ->> 'webhook_claim_attempt' = d.attempt_count::text\n  ) AS owns_claim\nFROM public.webhook_deliveries AS d\nWHERE d.id = :deliveryId\nLIMIT 1\n",
  params: ["deliveryId","effectiveMaxAttempts","forAttempt","maxRetryDelaySeconds","messageId"],
  cardinality: "maybeOne",
  text: "WITH reconciled AS (\n  UPDATE public.webhook_deliveries\n  SET status = 'failed',\n      -- Older claims may retain the prior response. Preserve only a completed result.\n      response_status = CASE WHEN completed_at IS NOT NULL THEN response_status END,\n      response_body = CASE WHEN completed_at IS NOT NULL THEN response_body END,\n      response_headers = CASE WHEN completed_at IS NOT NULL THEN response_headers END,\n      duration_ms = CASE WHEN completed_at IS NOT NULL THEN duration_ms END,\n      completed_at = COALESCE(completed_at, now()),\n      next_retry_at = NULL\n  WHERE id = $1\n    AND status = 'pending'\n    AND attempt_count >= $2\n    AND (completed_at IS NOT NULL OR next_retry_at IS NULL OR next_retry_at <= now())\n  RETURNING id\n)\nSELECT\n  EXISTS(SELECT 1 FROM reconciled) AS reconciled,\n  COALESCE(\n    d.status = 'pending'\n      AND d.attempt_count < $2\n      AND (d.next_retry_at IS NULL OR d.next_retry_at <= now())\n      AND (\n        $3::int4 IS NULL\n        OR $3::int4 = d.attempt_count + 1\n        OR (d.completed_at IS NULL AND d.attempt_count > 0 AND $3::int4 <= d.attempt_count)\n      ),\n    false\n  ) AS is_claimable_now,\n  COALESCE(\n    d.status = 'pending'\n      AND d.completed_at IS NULL\n      AND d.next_retry_at IS NOT NULL\n      AND d.next_retry_at > now(),\n    false\n  ) AS in_flight,\n  COALESCE(\n    d.status = 'pending'\n      AND d.attempt_count < $2\n      AND d.completed_at IS NOT NULL\n      AND d.next_retry_at IS NOT NULL\n      AND d.next_retry_at > now(),\n    false\n  ) AS retry_scheduled,\n  d.attempt_count,\n  d.next_retry_at::text AS lease_deadline,\n  CASE\n    WHEN d.next_retry_at IS NOT NULL AND d.next_retry_at > now()\n      THEN LEAST(\n        ($4::integer)::numeric,\n        GREATEST(1::numeric, CEIL(EXTRACT(EPOCH FROM (d.next_retry_at - now()))))\n      )::integer\n    ELSE NULL\n  END AS retry_delay_seconds,\n  EXISTS (\n    SELECT 1 FROM pgmq.q_webhook_delivery AS q\n    WHERE q.msg_id = $5::text::bigint\n      AND q.headers ->> 'webhook_claim_deadline' = d.next_retry_at::text\n      AND q.headers ->> 'webhook_claim_attempt' = d.attempt_count::text\n  ) AS owns_claim\nFROM public.webhook_deliveries AS d\nWHERE d.id = $1\nLIMIT 1",
  order: ["deliveryId","effectiveMaxAttempts","forAttempt","maxRetryDelaySeconds","messageId"],
  marks: [[590,592],[645,647],[873,875],[960,962],[988,990],[1082,1084],[1391,1393],[1699,1701],[1944,1946],[2173,2175]],
  inputs: {"deliveryId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"effectiveMaxAttempts":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false},"forAttempt":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":true},"maxRetryDelaySeconds":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false},"messageId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true}},
  columns: [["reconciled","bool"],["is_claimable_now","bool"],["in_flight","bool"],["retry_scheduled","bool"],["attempt_count","int"],["lease_deadline","text"],["retry_delay_seconds","int"],["owns_claim","bool"]],
  readers: { bool: reylo.readBool, int: reylo.readNumber },
  row: (v) => ({ "reconciled": v[0], "is_claimable_now": v[1], "in_flight": v[2], "retry_scheduled": v[3], "attempt_count": v[4], "lease_deadline": v[5], "retry_delay_seconds": v[6], "owns_claim": v[7] }),
  outer: {"limit":true,"writes":true},
  source: "backend/functions/_backend/utils/queries/webhook/reconcile_stranded_webhook_delivery.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<reconcileStrandedWebhookDelivery.Params, reconcileStrandedWebhookDelivery.Row, "maybeOne", "postgres", reconcileStrandedWebhookDelivery.QueryError> & QueryColumns<reconcileStrandedWebhookDelivery.Row> & {
  readonly source: string;
  readonly "~standard": reconcileStrandedWebhookDelivery.StandardQuery;
};
export declare namespace reconcileStrandedWebhookDelivery {
  type Params = { deliveryId: string; effectiveMaxAttempts: number; forAttempt?: number | null; maxRetryDelaySeconds: number; messageId?: string | null };
  type Row = { reconciled: boolean; is_claimable_now: boolean; in_flight: boolean; retry_scheduled: boolean; attempt_count: number; lease_deadline: string | null; retry_delay_seconds: number | null; owns_claim: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "reconciled"; decode(value: string): boolean }, { readonly name: "is_claimable_now"; decode(value: string): boolean }, { readonly name: "in_flight"; decode(value: string): boolean }, { readonly name: "retry_scheduled"; decode(value: string): boolean }, { readonly name: "attempt_count"; decode(value: string): number }, { readonly name: "lease_deadline"; decode(value: string): string }, { readonly name: "retry_delay_seconds"; decode(value: string): number }, { readonly name: "owns_claim"; decode(value: string): boolean }] } }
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
  source: "backend/functions/_backend/utils/queries/cicd_detection/record_app_cicd_deploy.sql",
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
  source: "backend/functions/_backend/utils/queries/supabase/record_build_time.sql",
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
  source: "backend/functions/_backend/utils/queries/webhook/schedule_webhook_delivery_retry.sql",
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
  source: "backend/functions/_backend/utils/queries/supabase/set_build_time_exceeded_by_org.sql",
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
  source: "backend/functions/_backend/utils/queries/supabase/set_create_apikey_lock_timeout.sql",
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
  source: "backend/functions/_backend/utils/queries/pg_rls/set_request_apikey_header.sql",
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
  source: "backend/functions/_backend/utils/queries/supabase/set_stripe_info_mau_exceeded.sql",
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
  source: "backend/functions/_backend/utils/queries/supabase/set_stripe_info_storage_exceeded.sql",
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
  source: "backend/functions/_backend/utils/queries/version_notifications/should_skip_version_notifications.sql",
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
  source: "backend/functions/_backend/utils/queries/bundle_soft_delete/soft_delete_locked_bundles.sql",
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
  source: "backend/functions/_backend/utils/queries/manifest_persist/update_app_version_manifest_count.sql",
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
  source: "backend/functions/_backend/utils/queries/manifest_persist/update_app_version_manifest_count_and_clear_manifest.sql",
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
  source: "backend/functions/_backend/utils/queries/supabase/update_build_log_created_at.sql",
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

export const updateDocFeedbackRepeat = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.agent_doc_feedback\nSET repeat_count = :repeatCount::integer, last_seen_at = GREATEST(last_seen_at, clock_timestamp())\nWHERE id = :id\nRETURNING id",
  params: ["repeatCount","id"],
  cardinality: "maybeOne",
  text: "UPDATE public.agent_doc_feedback\nSET repeat_count = $1::integer, last_seen_at = GREATEST(last_seen_at, clock_timestamp())\nWHERE id = $2\nRETURNING id",
  order: ["repeatCount","id"],
  marks: [[52,54],[133,135]],
  inputs: {"repeatCount":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false},"id":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  source: "backend/functions/_backend/utils/queries/doc_agent_feedback/update_doc_feedback_repeat.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<updateDocFeedbackRepeat.Params, updateDocFeedbackRepeat.Row, "maybeOne", "postgres", updateDocFeedbackRepeat.QueryError> & QueryColumns<updateDocFeedbackRepeat.Row> & {
  readonly source: string;
  readonly "~standard": updateDocFeedbackRepeat.StandardQuery;
};
export declare namespace updateDocFeedbackRepeat {
  type Params = { repeatCount: number; id: string };
  type Row = { id: string };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "created_at" | "first_seen_at" | "id" | "kind" | "last_seen_at" | "message" | "message_hash" | "page_path" | "page_url" | "repeat_count" | "source"; table: "agent_doc_feedback" };
    "23503": { constraint: "agent_doc_feedback_apikey_id_fkey" | "agent_doc_feedback_org_id_fkey"; table: "agent_doc_feedback" | "apikeys" | "orgs" };
    "23505": { constraint: "agent_doc_feedback_pkey"; table: "agent_doc_feedback" };
    "23514": { constraint: "agent_doc_feedback_kind_check" | "agent_doc_feedback_source_check"; table: "agent_doc_feedback" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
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
  source: "backend/functions/_backend/utils/queries/mcp_events/update_mcp_subscription.sql",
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
  source: "backend/functions/_backend/utils/queries/mcp_events/update_mcp_webhook_verification.sql",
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
  source: "backend/functions/_backend/utils/queries/webhook/update_webhook_delivery_result.sql",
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

export const updatesCachePurgeEnabled = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.updates_cache_purge_enabled() AS enabled\n",
  params: [],
  cardinality: "one",
  readOnly: true,
  text: "SELECT public.updates_cache_purge_enabled() AS enabled",
  order: [],
  marks: [],
  inputs: {},
  columns: [["enabled","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "enabled": v[0] }),
  outer: {},
  source: "backend/functions/_backend/utils/queries/cloudflare_cache_purge/updates_cache_purge_enabled.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<updatesCachePurgeEnabled.Params, updatesCachePurgeEnabled.Row, "one", "postgres", updatesCachePurgeEnabled.QueryError> & QueryColumns<updatesCachePurgeEnabled.Row> & {
  readonly source: string;
  readonly "~standard": updatesCachePurgeEnabled.StandardQuery;
};
export declare namespace updatesCachePurgeEnabled {
  type Params = Record<string, never>;
  type Row = { enabled: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "enabled"; decode(value: string): boolean }] } }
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
  source: "backend/functions/_backend/utils/queries/daily_bandwidth/upsert_daily_bandwidth.sql",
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
  sql: "WITH cfg AS MATERIALIZED (\n  SELECT public.delta_files_compact_on_insert_enabled() AS compact_enabled\n),\ninput_rows AS MATERIALIZED (\n  SELECT\n    entry.s3_path,\n    entry.file_name,\n    entry.file_hash,\n    COALESCE(entry.file_size, 0) AS file_size,\n    pg_catalog.sha256(\n      pg_catalog.convert_to(\n        pg_catalog.json_build_array(entry.s3_path, entry.file_name, entry.file_hash)::text,\n        'UTF8'\n      )\n    ) AS entry_key\n  FROM pg_catalog.jsonb_to_recordset(:rows::jsonb) AS entry(\n    file_name text,\n    s3_path text,\n    file_hash text,\n    file_size bigint\n  )\n),\nkeyed AS MATERIALIZED (\n  SELECT DISTINCT ON (k.entry_key)\n    :appId::varchar AS app_id,\n    k.s3_path,\n    k.file_name,\n    k.file_hash,\n    k.file_size,\n    CASE\n      WHEN pg_catalog.strpos(k.s3_path, '%') = 0\n        THEN pg_catalog.sha256(pg_catalog.convert_to(k.s3_path, 'UTF8'))\n      ELSE public.delta_path_key(k.s3_path)\n    END AS path_key,\n    k.entry_key\n  FROM input_rows AS k\n  WHERE NOT EXISTS (\n    SELECT 1\n    FROM public.delta_files AS existing\n    WHERE existing.entry_key = k.entry_key\n      AND (existing.file_size > 0 OR k.file_size = 0)\n  )\n  ORDER BY k.entry_key, k.file_size DESC\n),\nparsed_head AS MATERIALIZED (\n  SELECT\n    k.app_id,\n    k.s3_path,\n    k.file_name,\n    k.file_hash,\n    k.file_size,\n    k.path_key,\n    k.entry_key,\n    CASE\n      WHEN cfg.compact_enabled\n        AND pg_catalog.starts_with(k.s3_path, 'orgs/')\n        AND pg_catalog.length(k.s3_path) > 54 + pg_catalog.length(k.app_id) + pg_catalog.length(k.file_name) + 1\n        AND pg_catalog.substr(k.s3_path, 42, 6) = '/apps/'\n        AND pg_catalog.substr(k.s3_path, 48, pg_catalog.length(k.app_id) + 7) = k.app_id || '/delta/'\n        AND pg_catalog.right(k.s3_path, pg_catalog.length(k.file_name) + 1) = '_' || k.file_name\n        AND pg_catalog.translate(pg_catalog.substr(k.s3_path, 6, 36), '0123456789abcdef', '0000000000000000')\n          = '00000000-0000-0000-0000-000000000000'\n      THEN pg_catalog.substr(\n        k.s3_path,\n        55 + pg_catalog.length(k.app_id),\n        pg_catalog.length(k.s3_path) - 54 - pg_catalog.length(k.app_id) - pg_catalog.length(k.file_name) - 1\n      )\n    END AS head_str,\n    CASE\n      WHEN cfg.compact_enabled\n        AND pg_catalog.length(k.file_hash) > 0\n        AND (pg_catalog.length(k.file_hash) & 1) = 0\n        AND k.file_hash ~ '^[0-9a-f]+$'\n      THEN pg_catalog.decode(k.file_hash, 'hex')\n    END AS file_hash_bin\n  FROM keyed AS k\n  CROSS JOIN cfg\n),\nparsed_split AS MATERIALIZED (\n  SELECT\n    ph.app_id,\n    ph.s3_path,\n    ph.file_name,\n    ph.file_hash,\n    ph.file_size,\n    ph.path_key,\n    ph.entry_key,\n    ph.file_hash_bin,\n    CASE\n      WHEN ph.head_str IS NULL OR pg_catalog.strpos(ph.head_str, '/') = 0 THEN NULL\n      ELSE pg_catalog.left(ph.head_str, pg_catalog.strpos(ph.head_str, '/') - 1)\n    END AS session_hex,\n    CASE\n      WHEN ph.head_str IS NULL THEN NULL\n      WHEN pg_catalog.strpos(ph.head_str, '/') = 0 THEN ph.head_str\n      ELSE pg_catalog.substr(ph.head_str, pg_catalog.strpos(ph.head_str, '/') + 1)\n    END AS sha_hex\n  FROM parsed_head AS ph\n),\nparsed_valid AS MATERIALIZED (\n  SELECT\n    ps.app_id,\n    ps.s3_path,\n    ps.file_name,\n    ps.file_hash,\n    ps.file_size,\n    ps.path_key,\n    ps.entry_key,\n    ps.file_hash_bin,\n    ps.session_hex,\n    ps.sha_hex,\n    (\n      ps.sha_hex IS NOT NULL\n      AND pg_catalog.length(ps.sha_hex) = 64\n      AND ps.sha_hex ~ '^[0-9a-f]+$'\n      AND (\n        ps.session_hex IS NULL\n        OR (\n          pg_catalog.length(ps.session_hex) > 0\n          AND (pg_catalog.length(ps.session_hex) & 1) = 0\n          AND ps.session_hex ~ '^[0-9a-f]+$'\n        )\n      )\n    ) AS ok\n  FROM parsed_split AS ps\n),\nparsed AS MATERIALIZED (\n  SELECT\n    pv.app_id,\n    pv.s3_path,\n    pv.file_name,\n    pv.file_hash,\n    pv.file_size,\n    pv.path_key,\n    pv.entry_key,\n    CASE WHEN pv.ok THEN pg_catalog.substr(pv.s3_path, 6, 36)::uuid END AS path_org,\n    CASE WHEN pv.ok AND pv.session_hex IS NOT NULL THEN pg_catalog.decode(pv.session_hex, 'hex') END AS path_session,\n    CASE WHEN pv.ok THEN pg_catalog.decode(pv.sha_hex, 'hex') END AS path_sha,\n    pv.file_hash_bin\n  FROM parsed_valid AS pv\n),\nsessions_needed AS MATERIALIZED (\n  SELECT DISTINCT p.app_id, p.path_session\n  FROM parsed AS p\n  WHERE p.path_session IS NOT NULL\n),\nsessions_inserted AS (\n  INSERT INTO public.delta_sessions (app_id, session)\n  SELECT sn.app_id, sn.path_session\n  FROM sessions_needed AS sn\n  WHERE NOT EXISTS (\n    SELECT 1\n    FROM public.delta_sessions AS ds\n    WHERE ds.app_id = sn.app_id\n      AND ds.session = sn.path_session\n  )\n  ORDER BY sn.app_id, sn.path_session\n  ON CONFLICT (app_id, session) DO UPDATE SET session = EXCLUDED.session\n  RETURNING id, app_id, session\n),\nsessions_all AS (\n  SELECT id, app_id, session FROM sessions_inserted\n  UNION ALL\n  SELECT ds.id, ds.app_id, ds.session\n  FROM public.delta_sessions AS ds\n  INNER JOIN sessions_needed AS sn\n    ON ds.app_id = sn.app_id AND ds.session = sn.path_session\n)\nINSERT INTO public.delta_files AS df (\n  app_id,\n  s3_path,\n  file_name,\n  file_hash,\n  file_size,\n  path_key,\n  entry_key,\n  path_org,\n  path_session_id,\n  path_sha,\n  file_hash_bin\n)\nSELECT\n  p.app_id,\n  CASE WHEN p.path_sha IS NOT NULL AND (p.path_session IS NULL OR sa.id IS NOT NULL) THEN '' ELSE p.s3_path END,\n  p.file_name,\n  CASE WHEN p.file_hash_bin IS NOT NULL THEN '' ELSE p.file_hash END,\n  p.file_size,\n  p.path_key,\n  p.entry_key,\n  CASE WHEN p.path_sha IS NOT NULL AND (p.path_session IS NULL OR sa.id IS NOT NULL) THEN p.path_org END,\n  CASE WHEN p.path_sha IS NOT NULL THEN sa.id END,\n  CASE WHEN p.path_sha IS NOT NULL AND (p.path_session IS NULL OR sa.id IS NOT NULL) THEN p.path_sha END,\n  p.file_hash_bin\nFROM parsed AS p\nLEFT JOIN (\n  SELECT DISTINCT ON (app_id, session) id, app_id, session\n  FROM sessions_all\n  ORDER BY app_id, session, id\n) AS sa\n  ON sa.app_id = p.app_id AND sa.session = p.path_session\nORDER BY p.entry_key, p.file_size DESC\nON CONFLICT (entry_key) DO UPDATE SET file_size = EXCLUDED.file_size\nWHERE df.file_size = 0 AND EXCLUDED.file_size > 0\n",
  params: ["rows","appId"],
  cardinality: "none",
  text: "WITH cfg AS MATERIALIZED (\n  SELECT public.delta_files_compact_on_insert_enabled() AS compact_enabled\n),\ninput_rows AS MATERIALIZED (\n  SELECT\n    entry.s3_path,\n    entry.file_name,\n    entry.file_hash,\n    COALESCE(entry.file_size, 0) AS file_size,\n    pg_catalog.sha256(\n      pg_catalog.convert_to(\n        pg_catalog.json_build_array(entry.s3_path, entry.file_name, entry.file_hash)::text,\n        'UTF8'\n      )\n    ) AS entry_key\n  FROM pg_catalog.jsonb_to_recordset($1::jsonb) AS entry(\n    file_name text,\n    s3_path text,\n    file_hash text,\n    file_size bigint\n  )\n),\nkeyed AS MATERIALIZED (\n  SELECT DISTINCT ON (k.entry_key)\n    $2::varchar AS app_id,\n    k.s3_path,\n    k.file_name,\n    k.file_hash,\n    k.file_size,\n    CASE\n      WHEN pg_catalog.strpos(k.s3_path, '%') = 0\n        THEN pg_catalog.sha256(pg_catalog.convert_to(k.s3_path, 'UTF8'))\n      ELSE public.delta_path_key(k.s3_path)\n    END AS path_key,\n    k.entry_key\n  FROM input_rows AS k\n  WHERE NOT EXISTS (\n    SELECT 1\n    FROM public.delta_files AS existing\n    WHERE existing.entry_key = k.entry_key\n      AND (existing.file_size > 0 OR k.file_size = 0)\n  )\n  ORDER BY k.entry_key, k.file_size DESC\n),\nparsed_head AS MATERIALIZED (\n  SELECT\n    k.app_id,\n    k.s3_path,\n    k.file_name,\n    k.file_hash,\n    k.file_size,\n    k.path_key,\n    k.entry_key,\n    CASE\n      WHEN cfg.compact_enabled\n        AND pg_catalog.starts_with(k.s3_path, 'orgs/')\n        AND pg_catalog.length(k.s3_path) > 54 + pg_catalog.length(k.app_id) + pg_catalog.length(k.file_name) + 1\n        AND pg_catalog.substr(k.s3_path, 42, 6) = '/apps/'\n        AND pg_catalog.substr(k.s3_path, 48, pg_catalog.length(k.app_id) + 7) = k.app_id || '/delta/'\n        AND pg_catalog.right(k.s3_path, pg_catalog.length(k.file_name) + 1) = '_' || k.file_name\n        AND pg_catalog.translate(pg_catalog.substr(k.s3_path, 6, 36), '0123456789abcdef', '0000000000000000')\n          = '00000000-0000-0000-0000-000000000000'\n      THEN pg_catalog.substr(\n        k.s3_path,\n        55 + pg_catalog.length(k.app_id),\n        pg_catalog.length(k.s3_path) - 54 - pg_catalog.length(k.app_id) - pg_catalog.length(k.file_name) - 1\n      )\n    END AS head_str,\n    CASE\n      WHEN cfg.compact_enabled\n        AND pg_catalog.length(k.file_hash) > 0\n        AND (pg_catalog.length(k.file_hash) & 1) = 0\n        AND k.file_hash ~ '^[0-9a-f]+$'\n      THEN pg_catalog.decode(k.file_hash, 'hex')\n    END AS file_hash_bin\n  FROM keyed AS k\n  CROSS JOIN cfg\n),\nparsed_split AS MATERIALIZED (\n  SELECT\n    ph.app_id,\n    ph.s3_path,\n    ph.file_name,\n    ph.file_hash,\n    ph.file_size,\n    ph.path_key,\n    ph.entry_key,\n    ph.file_hash_bin,\n    CASE\n      WHEN ph.head_str IS NULL OR pg_catalog.strpos(ph.head_str, '/') = 0 THEN NULL\n      ELSE pg_catalog.left(ph.head_str, pg_catalog.strpos(ph.head_str, '/') - 1)\n    END AS session_hex,\n    CASE\n      WHEN ph.head_str IS NULL THEN NULL\n      WHEN pg_catalog.strpos(ph.head_str, '/') = 0 THEN ph.head_str\n      ELSE pg_catalog.substr(ph.head_str, pg_catalog.strpos(ph.head_str, '/') + 1)\n    END AS sha_hex\n  FROM parsed_head AS ph\n),\nparsed_valid AS MATERIALIZED (\n  SELECT\n    ps.app_id,\n    ps.s3_path,\n    ps.file_name,\n    ps.file_hash,\n    ps.file_size,\n    ps.path_key,\n    ps.entry_key,\n    ps.file_hash_bin,\n    ps.session_hex,\n    ps.sha_hex,\n    (\n      ps.sha_hex IS NOT NULL\n      AND pg_catalog.length(ps.sha_hex) = 64\n      AND ps.sha_hex ~ '^[0-9a-f]+$'\n      AND (\n        ps.session_hex IS NULL\n        OR (\n          pg_catalog.length(ps.session_hex) > 0\n          AND (pg_catalog.length(ps.session_hex) & 1) = 0\n          AND ps.session_hex ~ '^[0-9a-f]+$'\n        )\n      )\n    ) AS ok\n  FROM parsed_split AS ps\n),\nparsed AS MATERIALIZED (\n  SELECT\n    pv.app_id,\n    pv.s3_path,\n    pv.file_name,\n    pv.file_hash,\n    pv.file_size,\n    pv.path_key,\n    pv.entry_key,\n    CASE WHEN pv.ok THEN pg_catalog.substr(pv.s3_path, 6, 36)::uuid END AS path_org,\n    CASE WHEN pv.ok AND pv.session_hex IS NOT NULL THEN pg_catalog.decode(pv.session_hex, 'hex') END AS path_session,\n    CASE WHEN pv.ok THEN pg_catalog.decode(pv.sha_hex, 'hex') END AS path_sha,\n    pv.file_hash_bin\n  FROM parsed_valid AS pv\n),\nsessions_needed AS MATERIALIZED (\n  SELECT DISTINCT p.app_id, p.path_session\n  FROM parsed AS p\n  WHERE p.path_session IS NOT NULL\n),\nsessions_inserted AS (\n  INSERT INTO public.delta_sessions (app_id, session)\n  SELECT sn.app_id, sn.path_session\n  FROM sessions_needed AS sn\n  WHERE NOT EXISTS (\n    SELECT 1\n    FROM public.delta_sessions AS ds\n    WHERE ds.app_id = sn.app_id\n      AND ds.session = sn.path_session\n  )\n  ORDER BY sn.app_id, sn.path_session\n  ON CONFLICT (app_id, session) DO UPDATE SET session = EXCLUDED.session\n  RETURNING id, app_id, session\n),\nsessions_all AS (\n  SELECT id, app_id, session FROM sessions_inserted\n  UNION ALL\n  SELECT ds.id, ds.app_id, ds.session\n  FROM public.delta_sessions AS ds\n  INNER JOIN sessions_needed AS sn\n    ON ds.app_id = sn.app_id AND ds.session = sn.path_session\n)\nINSERT INTO public.delta_files AS df (\n  app_id,\n  s3_path,\n  file_name,\n  file_hash,\n  file_size,\n  path_key,\n  entry_key,\n  path_org,\n  path_session_id,\n  path_sha,\n  file_hash_bin\n)\nSELECT\n  p.app_id,\n  CASE WHEN p.path_sha IS NOT NULL AND (p.path_session IS NULL OR sa.id IS NOT NULL) THEN '' ELSE p.s3_path END,\n  p.file_name,\n  CASE WHEN p.file_hash_bin IS NOT NULL THEN '' ELSE p.file_hash END,\n  p.file_size,\n  p.path_key,\n  p.entry_key,\n  CASE WHEN p.path_sha IS NOT NULL AND (p.path_session IS NULL OR sa.id IS NOT NULL) THEN p.path_org END,\n  CASE WHEN p.path_sha IS NOT NULL THEN sa.id END,\n  CASE WHEN p.path_sha IS NOT NULL AND (p.path_session IS NULL OR sa.id IS NOT NULL) THEN p.path_sha END,\n  p.file_hash_bin\nFROM parsed AS p\nLEFT JOIN (\n  SELECT DISTINCT ON (app_id, session) id, app_id, session\n  FROM sessions_all\n  ORDER BY app_id, session, id\n) AS sa\n  ON sa.app_id = p.app_id AND sa.session = p.path_session\nORDER BY p.entry_key, p.file_size DESC\nON CONFLICT (entry_key) DO UPDATE SET file_size = EXCLUDED.file_size\nWHERE df.file_size = 0 AND EXCLUDED.file_size > 0",
  order: ["rows","appId"],
  marks: [[474,476],[644,646]],
  inputs: {"rows":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false},"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false}},
  columns: [],
  jsonWriter: reylo.jsonWriter,
  source: "backend/functions/_backend/utils/queries/manifest_persist/upsert_delta_files.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<upsertDeltaFiles.Params, upsertDeltaFiles.Row, "none", "postgres", upsertDeltaFiles.QueryError> & QueryColumns<upsertDeltaFiles.Row> & {
  readonly source: string;
  readonly "~standard": upsertDeltaFiles.StandardQuery;
};
export declare namespace upsertDeltaFiles {
  type Params = { rows: JsonInput; appId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const upsertDocFeedbackQuota = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.agent_doc_feedback_quota AS q (identity_key, window_started_at, request_count)\nVALUES (:identityKey, now(), 1)\nON CONFLICT (identity_key) DO UPDATE SET\n  window_started_at = CASE WHEN q.window_started_at <= now() - make_interval(secs => :ttlSeconds::integer) THEN now() ELSE q.window_started_at END,\n  request_count = CASE WHEN q.window_started_at <= now() - make_interval(secs => :ttlSeconds::integer) THEN 1 ELSE q.request_count + 1 END\nRETURNING request_count",
  params: ["identityKey","ttlSeconds"],
  cardinality: "one",
  text: "INSERT INTO public.agent_doc_feedback_quota AS q (identity_key, window_started_at, request_count)\nVALUES ($1, now(), 1)\nON CONFLICT (identity_key) DO UPDATE SET\n  window_started_at = CASE WHEN q.window_started_at <= now() - make_interval(secs => $2::integer) THEN now() ELSE q.window_started_at END,\n  request_count = CASE WHEN q.window_started_at <= now() - make_interval(secs => $2::integer) THEN 1 ELSE q.request_count + 1 END\nRETURNING request_count",
  order: ["identityKey","ttlSeconds"],
  marks: [[106,108],[246,248],[381,383]],
  inputs: {"identityKey":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"ttlSeconds":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false}},
  columns: [["request_count","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "request_count": v[0] }),
  source: "backend/functions/_backend/utils/queries/doc_agent_feedback/upsert_doc_feedback_quota.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<upsertDocFeedbackQuota.Params, upsertDocFeedbackQuota.Row, "one", "postgres", upsertDocFeedbackQuota.QueryError> & QueryColumns<upsertDocFeedbackQuota.Row> & {
  readonly source: string;
  readonly "~standard": upsertDocFeedbackQuota.StandardQuery;
};
export declare namespace upsertDocFeedbackQuota {
  type Params = { identityKey: string; ttlSeconds: number };
  type Row = { request_count: number };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "identity_key" | "request_count" | "window_started_at"; table: "agent_doc_feedback_quota" };
    "23505": { constraint: "agent_doc_feedback_quota_pkey"; table: "agent_doc_feedback_quota" };
    "23514": { constraint: "agent_doc_feedback_quota_request_count_check"; table: "agent_doc_feedback_quota" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "request_count"; decode(value: string): number }] } }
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
  source: "backend/functions/_backend/utils/queries/supabase/upsert_version_meta.sql",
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
