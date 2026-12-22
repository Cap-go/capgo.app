import type { Context } from 'hono'
import type { JWTClaims } from '../utils/hono.ts'
import type { OrgBillingRow, OrgBillingTarget } from '../utils/org_billing_gate.ts'
import type { ConsoleQueryRequest, ConsoleQueryResult } from './console_query_sql.ts'
import { parseFilterValue, splitTop } from './console_query_sql.ts'
import {
  evaluateOrgBillingAccess,
  isOrgBillingRequiredError,
  listUserOrgBillingRows,
  normalizePgPositiveBigInt,
  normalizePgUuid,
  orgBillingErrorDetails,
  throwOrgBillingRequired,
  withServicePg,
} from '../utils/org_billing_gate.ts'
import { listCompatibilityEventOrgs } from '../utils/queries.generated.ts'
import { where } from '../utils/reylo_clauses.ts'
import { groupsRef, roleBindingsRef } from '../utils/shared_queries/identity.generated.ts'
import { buildRequestsRef } from '../utils/shared_queries/ops.generated.ts'
import { appsRef, appVersionsRef, channelDevicesRef, channelsRef } from '../utils/shared_queries/tenancy.generated.ts'
import { isStripeConfigured } from '../utils/utils.ts'

/**
 * Server-side paywall for `/private/console/query`. The console shows its paywall from the same
 * billing columns; this keeps a direct call from reading or changing operational data of an
 * unpaid org. Billing, plans, credits, account, org and app listing, app and API key deletion
 * stay open so an unpaid org can still pay, clean up or leave.
 */

/** Error code the console sees on a blocked query (PostgREST-shaped body, `status: 402`). */
export const CONSOLE_BILLING_ERROR_CODE = 'CAPGO402'

/** Relations that remain open when embedded from an open/write-gated table. */
const OPEN_EMBED_RELATIONS = new Set([
  'apikeys',
  'apps',
  'org_users',
  'orgs',
  'owner_org',
  'stripe_info',
  'usage_credit_ledger',
  'user_security',
  'users',
])

/** Tables whose every operation needs an org in good standing, with the columns naming the scope. */
const GATED_TABLES: Record<string, { app?: string, org?: string, versionId?: string, idColumns?: string[] }> = {
  app_versions: { app: 'app_id', org: 'owner_org', idColumns: ['id'] },
  app_versions_meta: { app: 'app_id', org: 'owner_org', idColumns: ['id'] },
  audit_logs: { org: 'org_id' },
  build_logs: { app: 'app_id', org: 'org_id' },
  build_requests: { app: 'app_id', org: 'owner_org', idColumns: ['id'] },
  channel_devices: { app: 'app_id', org: 'owner_org', idColumns: ['id', 'channel_id'] },
  channel_permission_overrides: { idColumns: ['channel_id'] },
  channels: { app: 'app_id', org: 'owner_org', idColumns: ['id'] },
  compatibility_events: { app: 'app_id', org: 'org_id', idColumns: ['id'] },
  deploy_history: { app: 'app_id', org: 'owner_org' },
  group_members: { idColumns: ['group_id'] },
  groups: { org: 'org_id', idColumns: ['id'] },
  // role_bindings.app_id is the app uuid, so only the org column scopes it.
  role_bindings: { org: 'org_id', idColumns: ['id'] },
  roles: {},
  version_manifest: { versionId: 'app_version_id' },
}

/** Tables open for reads and deletes (listing and cleanup) whose writes (or gated embeds) need good standing. */
const WRITE_GATED_TABLES: Record<string, { app?: string, org?: string, idColumns?: string[] }> = {
  apikeys: {},
  apps: { app: 'app_id', org: 'owner_org', idColumns: ['id'] },
}

/** Scope columns for otherwise-open tables when a query embeds a gated relation (e.g. `orgs.select('*, audit_logs(*)')`). */
const OPEN_TABLE_SCOPES: Record<string, { app?: string, org?: string, idColumns?: string[] }> = {
  orgs: { org: 'id' },
  org_users: { org: 'org_id' },
}

const WRITE_METHODS = new Set(['insert', 'update', 'upsert'])
const MUTATION_METHODS = new Set(['insert', 'update', 'upsert', 'delete'])

/** Operational RPCs and the named arguments carrying their scope. */
const GATED_RPCS: Record<string, { app?: string[], org?: string[], compatibilityEventIds?: string[] }> = {
  acknowledge_compatibility_event: { compatibilityEventIds: ['event_id'] },
  acknowledge_compatibility_events: { compatibilityEventIds: ['event_ids'] },
  check_org_members_2fa_enabled: { org: ['org_id'] },
  check_org_members_password_policy: { org: ['org_id'] },
  count_non_compliant_bundles: { org: ['org_id'] },
  delete_non_compliant_bundles: { org: ['org_id'] },
  get_app_cicd_encryption_policy: { app: ['p_app_id'] },
  get_app_stats_refresh_state: { app: ['p_app_id'] },
  get_bundle_channel_removals: { app: ['p_app_ids', 'p_app_id'] },
  get_bundle_upload_daily_counts: { app: ['p_app_ids'] },
  get_channels_previous_deploys: { app: ['p_app_id'] },
  get_deploy_daily_counts: { app: ['p_app_ids'] },
  get_org_stats_refresh_state: { org: ['p_org_id'] },
  get_org_terminal_time_unit: { org: ['p_org_id'] },
  get_update_daily_counts: { app: ['p_app_ids'] },
  invite_user_to_org_rbac: { org: ['org_id'] },
  mark_onboarding_feature_started: { app: ['p_app_id'] },
  record_app_cicd_setup: { app: ['p_app_id'] },
  request_app_chart_refresh: { app: ['app_id'] },
  request_org_chart_refresh: { org: ['org_id'] },
  rescind_invitation: { org: ['org_id'] },
  transfer_app: { app: ['p_app_id'], org: ['p_new_org_id'] },
  update_org_invite_role_rbac: { org: ['p_org_id'] },
  update_org_member_role: { org: ['p_org_id'] },
  update_tmp_invite_role_rbac: { org: ['p_org_id'] },
}

/** At most this many distinct orgs/apps are checked for one query before overflowing to fail-closed check. */
const MAX_TARGETS = 50

export interface RecordIdFilter {
  column: string
  values: string[]
}

/** Relations allowed when reading API key scope labels (`ApiKeys.vue`, `cliLogin.ts`) for listing/revocation. */
const APIKEY_BINDING_LABEL_EMBEDS = new Set(['roles', 'apps', 'orgs', 'owner_org'])

/** Same-org / same-app FK edges (`parentTable -> edgeKey -> childTable`) allowed for nested embeds. */
const SAME_TENANT_EMBED_TARGETS: Record<string, Record<string, string>> = {
  orgs: {
    'apps': 'apps',
    'channels': 'channels',
    'app_versions': 'app_versions',
    'app_versions_meta': 'app_versions_meta',
    'channel_devices': 'channel_devices',
    'build_requests': 'build_requests',
    '!build_requests_owner_org_fkey': 'build_requests',
    'build_logs': 'build_logs',
    '!build_logs_org_id_fkey': 'build_logs',
    'compatibility_events': 'compatibility_events',
    '!compatibility_events_org_id_fkey': 'compatibility_events',
    'groups': 'groups',
    '!groups_org_id_fkey': 'groups',
    'role_bindings': 'role_bindings',
    '!role_bindings_org_id_fkey': 'role_bindings',
    'org_users': 'org_users',
    '!org_users_org_id_fkey': 'org_users',
  },
  apps: {
    'owner_org': 'orgs',
    'orgs': 'orgs',
    '!owner_org_id_fkey': 'orgs',
    'channels': 'channels',
    '!channels_app_id_fkey': 'channels',
    'app_versions': 'app_versions',
    '!app_versions_app_id_fkey': 'app_versions',
    'app_versions_meta': 'app_versions_meta',
    '!app_versions_meta_app_id_fkey': 'app_versions_meta',
    'channel_devices': 'channel_devices',
    '!channel_devices_app_id_fkey': 'channel_devices',
    'build_requests': 'build_requests',
    '!build_requests_app_id_fkey': 'build_requests',
    'build_logs': 'build_logs',
    '!build_logs_app_id_fkey': 'build_logs',
    'compatibility_events': 'compatibility_events',
    '!compatibility_events_app_id_fkey': 'compatibility_events',
    'deploy_history': 'deploy_history',
    '!deploy_history_app_id_fkey': 'deploy_history',
    'role_bindings': 'role_bindings',
    '!role_bindings_app_id_fkey': 'role_bindings',
    'org_users': 'org_users',
    '!org_users_app_id_fkey': 'org_users',
  },
  channels: {
    'app_id': 'apps',
    'apps': 'apps',
    '!channels_app_id_fkey': 'apps',
    'owner_org': 'orgs',
    'orgs': 'orgs',
    '!owner_org_id_fkey': 'orgs',
    'version': 'app_versions',
    'rollout_version': 'app_versions',
    '!channels_version_fkey': 'app_versions',
    '!channels_rollout_version_fkey': 'app_versions',
    'channel_devices': 'channel_devices',
    '!channel_devices_channel_id_fkey': 'channel_devices',
    'channel_permission_overrides': 'channel_permission_overrides',
    '!channel_permission_overrides_channel_id_fkey': 'channel_permission_overrides',
    'deploy_history': 'deploy_history',
    '!deploy_history_channel_id_fkey': 'deploy_history',
    'role_bindings': 'role_bindings',
    '!role_bindings_channel_id_fkey': 'role_bindings',
    'org_users': 'org_users',
    '!org_users_channel_id_fkey': 'org_users',
  },
  channel_devices: {
    'channel_id': 'channels',
    'channels': 'channels',
    '!channel_devices_channel_id_fkey': 'channels',
    'app_id': 'apps',
    'apps': 'apps',
    '!channel_devices_app_id_fkey': 'apps',
    'owner_org': 'orgs',
    'orgs': 'orgs',
    '!owner_org_id_fkey': 'orgs',
  },
  channel_permission_overrides: {
    'channel_id': 'channels',
    'channels': 'channels',
    '!channel_permission_overrides_channel_id_fkey': 'channels',
  },
  app_versions: {
    'app_id': 'apps',
    'apps': 'apps',
    '!app_versions_app_id_fkey': 'apps',
    'owner_org': 'orgs',
    'orgs': 'orgs',
    '!owner_org_id_fkey': 'orgs',
    'app_versions_meta': 'app_versions_meta',
    '!app_versions_meta_id_fkey': 'app_versions_meta',
    '!channels_version_fkey': 'channels',
    '!channels_rollout_version_fkey': 'channels',
    'deploy_history': 'deploy_history',
    '!deploy_history_version_id_fkey': 'deploy_history',
    'role_bindings': 'role_bindings',
    '!role_bindings_bundle_id_fkey': 'role_bindings',
  },
  app_versions_meta: {
    'id': 'app_versions',
    'app_versions': 'app_versions',
    '!app_versions_meta_id_fkey': 'app_versions',
    'app_id': 'apps',
    'apps': 'apps',
    '!app_versions_meta_app_id_fkey': 'apps',
    'owner_org': 'orgs',
    'orgs': 'orgs',
    '!owner_org_id_fkey': 'orgs',
  },
  deploy_history: {
    'app_id': 'apps',
    'apps': 'apps',
    '!deploy_history_app_id_fkey': 'apps',
    'channel_id': 'channels',
    'channels': 'channels',
    '!deploy_history_channel_id_fkey': 'channels',
    'version_id': 'app_versions',
    'app_versions': 'app_versions',
    '!deploy_history_version_id_fkey': 'app_versions',
  },
  build_requests: {
    'app_id': 'apps',
    'apps': 'apps',
    '!build_requests_app_id_fkey': 'apps',
    'owner_org': 'orgs',
    'orgs': 'orgs',
    '!build_requests_owner_org_fkey': 'orgs',
  },
  build_logs: {
    'app_id': 'apps',
    'apps': 'apps',
    '!build_logs_app_id_fkey': 'apps',
    'org_id': 'orgs',
    'orgs': 'orgs',
    '!build_logs_org_id_fkey': 'orgs',
  },
  compatibility_events: {
    'app_id': 'apps',
    'apps': 'apps',
    '!compatibility_events_app_id_fkey': 'apps',
    'org_id': 'orgs',
    'orgs': 'orgs',
    '!compatibility_events_org_id_fkey': 'orgs',
  },
  groups: {
    'org_id': 'orgs',
    'orgs': 'orgs',
    '!groups_org_id_fkey': 'orgs',
    'group_members': 'group_members',
    '!group_members_group_id_fkey': 'group_members',
  },
  group_members: {
    'group_id': 'groups',
    'groups': 'groups',
    '!group_members_group_id_fkey': 'groups',
  },
  role_bindings: {
    'org_id': 'orgs',
    'orgs': 'orgs',
    '!role_bindings_org_id_fkey': 'orgs',
    'app_id': 'apps',
    'apps': 'apps',
    '!role_bindings_app_id_fkey': 'apps',
    'channel_id': 'channels',
    'channels': 'channels',
    '!role_bindings_channel_id_fkey': 'channels',
    'bundle_id': 'app_versions',
    'app_versions': 'app_versions',
    '!role_bindings_bundle_id_fkey': 'app_versions',
    'parent_binding_id': 'role_bindings',
    'role_bindings': 'role_bindings',
    '!role_bindings_parent_binding_id_fkey': 'role_bindings',
  },
  org_users: {
    'org_id': 'orgs',
    'orgs': 'orgs',
    '!org_users_org_id_fkey': 'orgs',
    'app_id': 'apps',
    'apps': 'apps',
    '!org_users_app_id_fkey': 'apps',
    'channel_id': 'channels',
    'channels': 'channels',
    '!org_users_channel_id_fkey': 'channels',
  },
}

/** Relations permitted only as leaves at depth >= 1 (any embed nested beneath them fails closed). */
const LEAF_ONLY_NESTED_EMBEDS = new Set([...OPEN_EMBED_RELATIONS, 'roles'])

export interface ConsoleQueryBillingPlan {
  gated: boolean
  targets: OrgBillingTarget[]
  versionIds: string[]
  compatibilityEventIds?: string[]
  idFilters?: RecordIdFilter[]
  writeIdFilters?: RecordIdFilter[]
  hasPositiveScopeConstraint?: boolean
  insertParentIdScoped?: boolean
  hasCrossTenantNestedEmbed?: boolean
  targetsOverflow?: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function scalarValues(value: unknown): string[] {
  const values = Array.isArray(value) ? value : [value]
  return values
    .filter((item): item is string | number => (typeof item === 'string' && item.trim().length > 0) || typeof item === 'number')
    .map(item => String(item).trim())
}

function parseEmbedRelationOrConstraint(head: string): string {
  const withoutAlias = head.includes(':') ? head.slice(head.indexOf(':') + 1) : head
  const [relation, ...hints] = withoutAlias.split('!')
  const constraints = hints.map(hint => hint.trim()).filter(hint => hint && hint !== 'inner')
  if (constraints.length > 1)
    return '!__invalid__'
  // Any explicit FK constraint hint bypasses relation-name matching in resolveEmbed, so treat it as gated.
  if (constraints.length === 1)
    return `!${constraints[0].toLowerCase()}`
  return relation.trim().toLowerCase()
}

function parsePostgrestFilterValues(operator: string, raw: unknown): string[] {
  if (operator === 'in' && typeof raw === 'string') {
    const parsed = parseFilterValue('in', raw)
    return Array.isArray(parsed) ? scalarValues(parsed) : []
  }
  return scalarValues(raw)
}

function collectEmbedRelations(
  selectExpr: string,
  currentTable: string | null,
  out: string[],
  depth: number,
  state: { hasCrossTenantNestedEmbed: boolean },
) {
  for (const part of splitTop(selectExpr, ',')) {
    const trimmed = part.trim()
    const open = trimmed.indexOf('(')
    if (open === -1)
      continue
    const close = trimmed.lastIndexOf(')')
    if (close !== trimmed.length - 1)
      state.hasCrossTenantNestedEmbed = true
    const head = parseEmbedRelationOrConstraint(trimmed.slice(0, open))
    let nextTable: string | null = null
    if (head) {
      out.push(head)
      nextTable = currentTable ? (SAME_TENANT_EMBED_TARGETS[currentTable]?.[head] ?? null) : null
      const isSafeAtDepth = depth === 0 || (currentTable !== null && (nextTable !== null || LEAF_ONLY_NESTED_EMBEDS.has(head)))
      if (!isSafeAtDepth)
        state.hasCrossTenantNestedEmbed = true
    }
    else if (depth >= 1) {
      state.hasCrossTenantNestedEmbed = true
    }
    if (close > open)
      collectEmbedRelations(trimmed.slice(open + 1, close), nextTable, out, depth + 1, state)
  }
}

function inspectSelectEmbeds(request: ConsoleQueryRequest): { relations: string[], hasCrossTenantNestedEmbed: boolean } {
  const relations: string[] = []
  const state = { hasCrossTenantNestedEmbed: false }
  for (const operation of request.operations) {
    if (operation.method === 'select' && typeof operation.args[0] === 'string')
      collectEmbedRelations(operation.args[0], request.name, relations, 0, state)
  }
  return { relations, hasCrossTenantNestedEmbed: state.hasCrossTenantNestedEmbed }
}

/** Extracts all embedded PostgREST relation names (or `!constraint` markers, including nested embeds) from every `select` operation. */
export function extractSelectEmbedRelations(request: ConsoleQueryRequest): string[] {
  return inspectSelectEmbeds(request).relations
}

/** Values the query pins `column` to in WHERE predicates (`eq`, `in`, `match`, `filter(col, 'eq'|'in', …)`). */
function whereColumnValues(request: ConsoleQueryRequest, column: string): string[] {
  const found: string[] = []
  for (const operation of request.operations) {
    const [first, second, third] = operation.args
    switch (operation.method) {
      case 'eq':
      case 'in':
        if (first === column)
          found.push(...scalarValues(second))
        break
      case 'match':
        if (isRecord(first) && column in first)
          found.push(...scalarValues(first[column]))
        break
      case 'filter':
        if (first === column && typeof second === 'string') {
          const op = second.trim()
          if (op === 'eq' || op === 'in')
            found.push(...parsePostgrestFilterValues(op, third))
        }
        break
      default:
        break
    }
  }
  return found
}

/** Values written to `column` in `insert`, `upsert`, or `update` payloads. */
function writeColumnValues(request: ConsoleQueryRequest, column: string): string[] {
  const found: string[] = []
  for (const operation of request.operations) {
    if (operation.method !== 'insert' && operation.method !== 'upsert' && operation.method !== 'update')
      continue
    const [first] = operation.args
    const rows = Array.isArray(first) ? first : [first]
    for (const row of rows) {
      if (isRecord(row) && column in row)
        found.push(...scalarValues(row[column]))
    }
  }
  return found
}

function upsertConflictColumns(operation: ConsoleQueryRequest['operations'][number]): string[] | null {
  const options = operation.args[1]
  if (!isRecord(options) || typeof options.onConflict !== 'string' || !options.onConflict.trim())
    return null
  const names = options.onConflict.split(',').map(name => name.trim())
  if (names.length === 0 || names.some(name => !name))
    return null
  return names
}

function isFullyScopedInsertOrUpsert(
  request: ConsoleQueryRequest,
  scope: { app?: string, org?: string, versionId?: string },
): boolean {
  if (!scope.app && !scope.org && !scope.versionId)
    return false
  let rowCount = 0
  for (const operation of request.operations) {
    if (operation.method === 'update' || operation.method === 'delete')
      return false
    if (operation.method !== 'insert' && operation.method !== 'upsert')
      continue
    let allowedApp = scope.app
    let allowedOrg = scope.org
    let allowedVersion = scope.versionId
    if (operation.method === 'upsert') {
      const conflictCols = upsertConflictColumns(operation)
      if (!conflictCols)
        return false
      allowedApp = scope.app && conflictCols.includes(scope.app) ? scope.app : undefined
      allowedOrg = scope.org && conflictCols.includes(scope.org) ? scope.org : undefined
      allowedVersion = scope.versionId && conflictCols.includes(scope.versionId) ? scope.versionId : undefined
      if (!allowedApp && !allowedOrg && !allowedVersion)
        return false
    }
    const rows = Array.isArray(operation.args[0]) ? operation.args[0] : [operation.args[0]]
    for (const row of rows) {
      if (!isRecord(row))
        return false
      const hasApp = allowedApp ? scalarValues(row[allowedApp]).length > 0 : false
      const hasOrg = allowedOrg ? scalarValues(row[allowedOrg]).some(v => normalizePgUuid(v) !== null) : false
      const hasVersion = allowedVersion ? scalarValues(row[allowedVersion]).some(v => normalizePgPositiveBigInt(v) !== null) : false
      if (!hasApp && !hasOrg && !hasVersion)
        return false
      rowCount++
    }
  }
  return rowCount > 0
}

function isFullyScopedInsertOrUpsertByParentId(
  request: ConsoleQueryRequest,
  scope: { idColumns?: string[] },
): boolean {
  const idColumns = scope.idColumns ?? []
  if (idColumns.length === 0)
    return false
  let rowCount = 0
  for (const operation of request.operations) {
    if (operation.method === 'update' || operation.method === 'delete')
      return false
    if (operation.method !== 'insert' && operation.method !== 'upsert')
      continue
    let allowedColumns = idColumns
    if (operation.method === 'upsert') {
      const conflictCols = upsertConflictColumns(operation)
      if (!conflictCols)
        return false
      allowedColumns = idColumns.filter(col => conflictCols.includes(col))
      if (allowedColumns.length === 0)
        return false
    }
    const rows = Array.isArray(operation.args[0]) ? operation.args[0] : [operation.args[0]]
    for (const row of rows) {
      if (!isRecord(row))
        return false
      const hasValidParent = allowedColumns.some(col => scalarValues(row[col]).some(v => normalizePgUuid(v) !== null || normalizePgPositiveBigInt(v) !== null))
      if (!hasValidParent)
        return false
      rowCount++
    }
  }
  return rowCount > 0
}

function rpcArgValues(request: ConsoleQueryRequest, names: string[] | undefined): string[] {
  const args = request.args[0]
  if (!names || !isRecord(args))
    return []
  return names.flatMap(name => scalarValues(args[name]))
}

function dedupeTargetsWithOverflow(targets: OrgBillingTarget[]): { targets: OrgBillingTarget[], overflow: boolean } {
  const seen = new Set<string>()
  const unique: OrgBillingTarget[] = []
  for (const target of targets) {
    const normalizedOrg = 'orgId' in target ? normalizePgUuid(target.orgId) : null
    const key = 'orgId' in target ? `org:${normalizedOrg ?? target.orgId.toLowerCase()}` : `app:${target.appId}`
    if (seen.has(key))
      continue
    seen.add(key)
    unique.push('orgId' in target && normalizedOrg ? { orgId: normalizedOrg } : target)
  }
  return {
    targets: unique.slice(0, MAX_TARGETS),
    overflow: unique.length > MAX_TARGETS,
  }
}

/** Pure decision: whether a console query needs good standing, and which orgs/apps it touches. */
export function classifyConsoleQueryBilling(request: ConsoleQueryRequest): ConsoleQueryBillingPlan {
  const none: ConsoleQueryBillingPlan = { gated: false, targets: [], versionIds: [] }
  if (request.kind === 'rpc') {
    const scope = GATED_RPCS[request.name]
    if (!scope)
      return none
    const rawOrgValues = rpcArgValues(request, scope.org)
    const rawTargets = [
      ...rpcArgValues(request, scope.app).map(appId => ({ appId })),
      ...rawOrgValues.map(orgId => ({ orgId })),
    ]
    const deduped = dedupeTargetsWithOverflow(rawTargets)
    const rawEventIds = [...new Set(rpcArgValues(request, scope.compatibilityEventIds))]
    const compatibilityEventIds = rawEventIds.slice(0, MAX_TARGETS)
    const plan: ConsoleQueryBillingPlan = { gated: true, targets: deduped.targets, versionIds: [] }
    if (compatibilityEventIds.length > 0)
      plan.compatibilityEventIds = compatibilityEventIds
    if (
      (deduped.targets.length > 0 && rawOrgValues.every(v => normalizePgUuid(v) !== null))
      || (compatibilityEventIds.length > 0 && rawEventIds.every(v => normalizePgPositiveBigInt(v) !== null))
    ) {
      plan.hasPositiveScopeConstraint = true
    }
    if (deduped.overflow || rawEventIds.length > MAX_TARGETS)
      plan.targetsOverflow = true
    return plan
  }

  const { relations, hasCrossTenantNestedEmbed } = inspectSelectEmbeds(request)
  const hasMutation = request.operations.some(operation => MUTATION_METHODS.has(operation.method))
  const embedsGatedRelation = relations.some(rel => !OPEN_EMBED_RELATIONS.has(rel))
  if (
    request.name === 'role_bindings'
    && !hasMutation
    && !hasCrossTenantNestedEmbed
    && relations.every(rel => APIKEY_BINDING_LABEL_EMBEDS.has(rel))
  ) {
    const principalTypes = whereColumnValues(request, 'principal_type')
    if (principalTypes.length > 0 && principalTypes.every(v => v === 'apikey'))
      return none
  }
  if (request.name === 'roles' && !hasMutation && !embedsGatedRelation && !hasCrossTenantNestedEmbed)
    return none
  let scope: { app?: string, org?: string, versionId?: string, idColumns?: string[] } | undefined = GATED_TABLES[request.name]
  if (!scope) {
    const writeScope = WRITE_GATED_TABLES[request.name]
    if (writeScope && (embedsGatedRelation || request.operations.some(operation => WRITE_METHODS.has(operation.method)))) {
      scope = writeScope
    }
    else if (embedsGatedRelation) {
      scope = OPEN_TABLE_SCOPES[request.name] ?? {}
    }
    else {
      return none
    }
  }
  const hasInsertOrUpsert = request.operations.some(operation => operation.method === 'insert' || operation.method === 'upsert')
  const whereOrgValues = !hasInsertOrUpsert && scope.org ? whereColumnValues(request, scope.org) : []
  const whereTargets = hasInsertOrUpsert
    ? []
    : [
        ...(scope.app ? whereColumnValues(request, scope.app).map(appId => ({ appId })) : []),
        ...whereOrgValues.map(orgId => ({ orgId })),
      ]
  const writeTargets = [
    ...(scope.app ? writeColumnValues(request, scope.app).map(appId => ({ appId })) : []),
    ...(scope.org ? writeColumnValues(request, scope.org).map(orgId => ({ orgId })) : []),
  ]
  const deduped = dedupeTargetsWithOverflow([...whereTargets, ...writeTargets])
  const whereVersionIds = !hasInsertOrUpsert && scope.versionId ? [...new Set(whereColumnValues(request, scope.versionId))] : []
  const writeVersionIds = scope.versionId ? [...new Set(writeColumnValues(request, scope.versionId))] : []
  const uniqueVersionIds = [...new Set([...whereVersionIds, ...writeVersionIds])]
  const versionIds = uniqueVersionIds.slice(0, MAX_TARGETS)
  let targetsOverflow = deduped.overflow || uniqueVersionIds.length > MAX_TARGETS

  const idFilters: RecordIdFilter[] = []
  const writeIdFilters: RecordIdFilter[] = []
  for (const column of scope.idColumns ?? []) {
    if (!hasInsertOrUpsert) {
      const uniqueWhereValues = [...new Set(whereColumnValues(request, column))]
      if (uniqueWhereValues.length > MAX_TARGETS)
        targetsOverflow = true
      const whereValues = uniqueWhereValues.slice(0, MAX_TARGETS)
      if (whereValues.length > 0)
        idFilters.push({ column, values: whereValues })
    }

    const uniqueWriteValues = [...new Set(writeColumnValues(request, column))]
    if (uniqueWriteValues.length > MAX_TARGETS)
      targetsOverflow = true
    const writeValues = uniqueWriteValues.slice(0, MAX_TARGETS)
    if (writeValues.length > 0)
      writeIdFilters.push({ column, values: writeValues })
  }
  if (request.name === 'audit_logs' && !hasMutation) {
    const tableNames = whereColumnValues(request, 'table_name')
    if (tableNames.length > 0 && tableNames.every(v => v === 'channels')) {
      const uniqueRecordIds = [...new Set(whereColumnValues(request, 'record_id'))]
      if (uniqueRecordIds.length > MAX_TARGETS)
        targetsOverflow = true
      const recordIds = uniqueRecordIds.slice(0, MAX_TARGETS)
      if (recordIds.length > 0)
        idFilters.push({ column: 'record_id', values: recordIds })
    }
  }
  const allWhereOrgTargetsValid = whereOrgValues.every(v => normalizePgUuid(v) !== null)
  const allWhereVersionIdsValid = whereVersionIds.every(v => normalizePgPositiveBigInt(v) !== null)
  const hasPositiveScopeConstraint = (hasInsertOrUpsert
    ? isFullyScopedInsertOrUpsert(request, scope)
    : (whereTargets.length > 0 || whereVersionIds.length > 0) && allWhereOrgTargetsValid && allWhereVersionIdsValid)
    && !hasCrossTenantNestedEmbed
  const insertParentIdScoped = hasInsertOrUpsert
    && !hasPositiveScopeConstraint
    && !hasCrossTenantNestedEmbed
    && isFullyScopedInsertOrUpsertByParentId(request, scope)

  const plan: ConsoleQueryBillingPlan = { gated: true, targets: deduped.targets, versionIds }
  if (idFilters.length > 0)
    plan.idFilters = idFilters
  if (writeIdFilters.length > 0)
    plan.writeIdFilters = writeIdFilters
  if (hasPositiveScopeConstraint)
    plan.hasPositiveScopeConstraint = true
  if (insertParentIdScoped)
    plan.insertParentIdScoped = true
  if (hasCrossTenantNestedEmbed)
    plan.hasCrossTenantNestedEmbed = true
  if (targetsOverflow)
    plan.targetsOverflow = true
  return plan
}

type ServicePgClient = Parameters<Parameters<typeof withServicePg>[1]>[0]

async function resolveRecordIdOrgsWithPg(pg: ServicePgClient, tableName: string, idFilters: RecordIdFilter[]): Promise<{ orgIds: string[], allMatched: boolean, allParseable: boolean }> {
  const resolved = new Set<string>()
  let allMatched = idFilters.length > 0
  let allParseable = true
  for (const { column, values } of idFilters) {
    const bigints = values.map(normalizePgPositiveBigInt).filter((v): v is bigint => v !== null)
    const uuids = values.map(normalizePgUuid).filter((v): v is string => v !== null)

    if ((tableName === 'channels' && column === 'id') || (tableName === 'audit_logs' && column === 'record_id')) {
      if (values.length === 0 || bigints.length !== values.length) {
        allMatched = false
        allParseable = false
      }
      if (bigints.length > 0) {
        const rows = await channelsRef.extend(where`${channelsRef.$id} = ANY(${bigints})`).run(pg)
        const matched = new Set(rows.map(row => String(row.id)))
        if (bigints.some(id => !matched.has(id.toString())))
          allMatched = false
        for (const row of rows)
          resolved.add(row.owner_org.toLowerCase())
      }
    }
    else if ((tableName === 'app_versions' || tableName === 'app_versions_meta') && column === 'id') {
      if (values.length === 0 || bigints.length !== values.length) {
        allMatched = false
        allParseable = false
      }
      if (bigints.length > 0) {
        const rows = await appVersionsRef.extend(where`${appVersionsRef.$id} = ANY(${bigints})`).run(pg)
        const matched = new Set(rows.map(row => String(row.id)))
        if (bigints.some(id => !matched.has(id.toString())))
          allMatched = false
        for (const row of rows)
          resolved.add(row.owner_org.toLowerCase())
      }
    }
    else if (tableName === 'compatibility_events' && column === 'id') {
      if (values.length === 0 || bigints.length !== values.length) {
        allMatched = false
        allParseable = false
      }
      if (bigints.length > 0) {
        const rows = await listCompatibilityEventOrgs.run(pg, { eventIds: bigints })
        const matched = new Set(rows.map(row => String(row.id)))
        if (bigints.some(id => !matched.has(id.toString())))
          allMatched = false
        for (const row of rows)
          resolved.add(row.org_id.toLowerCase())
      }
    }
    else if (tableName === 'apps' && column === 'id') {
      if (values.length === 0 || uuids.length !== values.length) {
        allMatched = false
        allParseable = false
      }
      if (uuids.length > 0) {
        const rows = await appsRef.extend(where`${appsRef.$id} = ANY(${uuids})`).run(pg)
        const matched = new Set(rows.flatMap(row => row.id ? [row.id.toLowerCase()] : []))
        if (uuids.some(id => !matched.has(id.toLowerCase())))
          allMatched = false
        for (const row of rows)
          resolved.add(row.owner_org.toLowerCase())
      }
    }
    else if (tableName === 'channel_devices' && column === 'id') {
      if (values.length === 0 || bigints.length !== values.length) {
        allMatched = false
        allParseable = false
      }
      if (bigints.length > 0) {
        const rows = await channelDevicesRef.extend(where`${channelDevicesRef.$id} = ANY(${bigints})`).run(pg)
        const matched = new Set(rows.map(row => String(row.id)))
        if (bigints.some(id => !matched.has(id.toString())))
          allMatched = false
        for (const row of rows)
          resolved.add(row.owner_org.toLowerCase())
      }
    }
    else if ((tableName === 'channel_devices' || tableName === 'channel_permission_overrides') && column === 'channel_id') {
      if (values.length === 0 || bigints.length !== values.length) {
        allMatched = false
        allParseable = false
      }
      if (bigints.length > 0) {
        const rows = await channelsRef.extend(where`${channelsRef.$id} = ANY(${bigints})`).run(pg)
        const matched = new Set(rows.map(row => String(row.id)))
        if (bigints.some(id => !matched.has(id.toString())))
          allMatched = false
        for (const row of rows)
          resolved.add(row.owner_org.toLowerCase())
      }
    }
    else if (tableName === 'build_requests' && column === 'id') {
      if (values.length === 0 || uuids.length !== values.length) {
        allMatched = false
        allParseable = false
      }
      if (uuids.length > 0) {
        const rows = await buildRequestsRef.extend(where`${buildRequestsRef.$id} = ANY(${uuids})`).run(pg)
        const matched = new Set(rows.flatMap(row => row.id ? [row.id.toLowerCase()] : []))
        if (uuids.some(id => !matched.has(id.toLowerCase())))
          allMatched = false
        for (const row of rows)
          resolved.add(row.owner_org.toLowerCase())
      }
    }
    else if (tableName === 'groups' && column === 'id') {
      if (values.length === 0 || uuids.length !== values.length) {
        allMatched = false
        allParseable = false
      }
      if (uuids.length > 0) {
        const rows = await groupsRef.extend(where`${groupsRef.$id} = ANY(${uuids})`).run(pg)
        const matched = new Set(rows.flatMap(row => row.id ? [row.id.toLowerCase()] : []))
        if (uuids.some(id => !matched.has(id.toLowerCase())))
          allMatched = false
        for (const row of rows)
          resolved.add(row.org_id.toLowerCase())
      }
    }
    else if (tableName === 'group_members' && column === 'group_id') {
      if (values.length === 0 || uuids.length !== values.length) {
        allMatched = false
        allParseable = false
      }
      if (uuids.length > 0) {
        const rows = await groupsRef.extend(where`${groupsRef.$id} = ANY(${uuids})`).run(pg)
        const matched = new Set(rows.flatMap(row => row.id ? [row.id.toLowerCase()] : []))
        if (uuids.some(id => !matched.has(id.toLowerCase())))
          allMatched = false
        for (const row of rows)
          resolved.add(row.org_id.toLowerCase())
      }
    }
    else if (tableName === 'role_bindings' && column === 'id') {
      if (values.length === 0 || uuids.length !== values.length) {
        allMatched = false
        allParseable = false
      }
      if (uuids.length > 0) {
        const rows = await roleBindingsRef.extend(where`${roleBindingsRef.$id} = ANY(${uuids})`).run(pg)
        const matched = new Set(rows.filter(row => Boolean(row.org_id) && Boolean(row.id)).map(row => row.id!.toLowerCase()))
        if (uuids.some(id => !matched.has(id.toLowerCase())))
          allMatched = false
        for (const row of rows) {
          if (row.org_id)
            resolved.add(row.org_id.toLowerCase())
        }
      }
    }
    else {
      allMatched = false
      allParseable = false
    }
  }
  return { orgIds: [...resolved], allMatched, allParseable }
}

export interface ConsoleQueryCaller {
  userId: string
  jwt: string
  claims: JWTClaims
}

/** PostgREST-shaped body the console client turns into `{ data: null, error }`. */
export function consoleBillingRequiredResult(message: string, moreInfo: Record<string, unknown>): ConsoleQueryResult {
  return {
    data: null,
    error: { message, code: CONSOLE_BILLING_ERROR_CODE, details: JSON.stringify(moreInfo) },
    count: null,
    status: 402,
  }
}

/**
 * The 402 result for a gated console query of an org without good standing, else `null`.
 * Evaluates resolved target orgs strictly against the caller's own membership/binding org set
 * so strangers' paid/unpaid orgs and apps never leak via a billing existence oracle.
 * Top-level filters in `console_query_sql.ts` are combined with AND, so `.neq()`, `.not()`, and `.or()`
 * alongside a verified positive scope constraint only narrow results.
 */
export async function consoleQueryBillingDenial(c: Context, request: ConsoleQueryRequest, caller: ConsoleQueryCaller): Promise<ConsoleQueryResult | null> {
  if (!isStripeConfigured(c))
    return null
  const plan = classifyConsoleQueryBilling(request)
  if (!plan.gated)
    return null

  try {
    const userRows = await listUserOrgBillingRows(c, caller.userId)
    if (userRows.length === 0)
      return null

    const now = new Date()
    const allowedOrgIds = new Set<string>()
    const denied: OrgBillingRow[] = []
    for (const row of userRows) {
      if (evaluateOrgBillingAccess(row, { now }).allowed)
        allowedOrgIds.add(row.org_id.toLowerCase())
      else
        denied.push(row)
    }
    if (denied.length === 0)
      return null

    denied.sort((a, b) => a.org_id.localeCompare(b.org_id))
    if (allowedOrgIds.size === 0)
      await throwOrgBillingRequired(c, denied[0])

    const deniedById = new Map(denied.map(row => [row.org_id.toLowerCase(), row]))
    const evaluateResolvedOrgs = async (orgIds: readonly string[]): Promise<number> => {
      let verifiedCount = 0
      for (const orgId of orgIds) {
        const normalized = orgId.toLowerCase()
        const deniedRow = deniedById.get(normalized)
        if (deniedRow)
          await throwOrgBillingRequired(c, deniedRow)
        if (allowedOrgIds.has(normalized))
          verifiedCount++
      }
      return verifiedCount
    }

    const directOrgIds: string[] = []
    const appIdsToResolve: string[] = []
    let hasUnparseableScopeValue = false
    for (const target of plan.targets) {
      if ('orgId' in target) {
        const normalized = normalizePgUuid(target.orgId)
        if (normalized)
          directOrgIds.push(normalized)
        else
          hasUnparseableScopeValue = true
      }
      else {
        appIdsToResolve.push(target.appId)
      }
    }
    const versionBigInts = plan.versionIds.map(normalizePgPositiveBigInt).filter((v): v is bigint => v !== null)
    const eventBigInts = (plan.compatibilityEventIds ?? []).map(normalizePgPositiveBigInt).filter((v): v is bigint => v !== null)
    if (versionBigInts.length !== plan.versionIds.length || eventBigInts.length !== (plan.compatibilityEventIds ?? []).length)
      hasUnparseableScopeValue = true
    const hasWriteIdFilters = Boolean(plan.writeIdFilters && plan.writeIdFilters.length > 0 && request.kind === 'table')

    const resolvedFromDb: string[] = []
    let writeAllMatched = false
    let writeOrgIds: string[] = []
    if (appIdsToResolve.length > 0 || versionBigInts.length > 0 || eventBigInts.length > 0 || hasWriteIdFilters) {
      await withServicePg(c, async (pg) => {
        if (appIdsToResolve.length > 0) {
          const rows = await appsRef.extend(where`${appsRef.$app_id} = ANY(${appIdsToResolve})`).run(pg)
          for (const row of rows)
            resolvedFromDb.push(row.owner_org.toLowerCase())
        }
        if (versionBigInts.length > 0) {
          const rows = await appVersionsRef.extend(where`${appVersionsRef.$id} = ANY(${versionBigInts})`).run(pg)
          for (const row of rows)
            resolvedFromDb.push(row.owner_org.toLowerCase())
        }
        if (eventBigInts.length > 0) {
          const rows = await listCompatibilityEventOrgs.run(pg, { eventIds: eventBigInts })
          for (const row of rows)
            resolvedFromDb.push(row.org_id.toLowerCase())
        }
        if (hasWriteIdFilters) {
          const resolvedWrites = await resolveRecordIdOrgsWithPg(pg, request.name, plan.writeIdFilters!)
          writeAllMatched = resolvedWrites.allMatched
          if (!resolvedWrites.allParseable)
            hasUnparseableScopeValue = true
          writeOrgIds = resolvedWrites.orgIds
          resolvedFromDb.push(...resolvedWrites.orgIds)
        }
      })
    }

    const uniqueOrgIds = [...new Set([...directOrgIds, ...resolvedFromDb])]
    const verifiedActiveCount = await evaluateResolvedOrgs(uniqueOrgIds)
    const writeAllInAllowedOrgs = writeOrgIds.length > 0 && writeOrgIds.every(orgId => allowedOrgIds.has(orgId))
    if (!hasUnparseableScopeValue && !plan.targetsOverflow && !plan.hasCrossTenantNestedEmbed && verifiedActiveCount > 0 && (plan.hasPositiveScopeConstraint || (plan.insertParentIdScoped && writeAllMatched && writeAllInAllowedOrgs)))
      return null

    if (!hasUnparseableScopeValue && !plan.targetsOverflow && !plan.hasCrossTenantNestedEmbed && plan.idFilters && plan.idFilters.length > 0 && request.kind === 'table') {
      const resolved = await withServicePg(c, pg => resolveRecordIdOrgsWithPg(pg, request.name, plan.idFilters!))
      const requiresAllMatched = request.name === 'audit_logs' || request.name === 'role_bindings'
      if (resolved.orgIds.length > 0 && resolved.allParseable) {
        const idVerifiedActiveCount = await evaluateResolvedOrgs(resolved.orgIds)
        const allInAllowedOrgs = resolved.orgIds.every(orgId => allowedOrgIds.has(orgId))
        if (idVerifiedActiveCount > 0 && (!requiresAllMatched || (resolved.allMatched && allInAllowedOrgs)))
          return null
      }
    }

    await throwOrgBillingRequired(c, denied[0])
    return null
  }
  catch (error) {
    if (!isOrgBillingRequiredError(error))
      throw error
    const { message, moreInfo } = orgBillingErrorDetails(error)
    return consoleBillingRequiredResult(message, moreInfo)
  }
}
