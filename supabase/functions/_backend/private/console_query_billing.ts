import type { Context } from 'hono'
import type { JWTClaims, MiddlewareKeyVariables } from '../utils/hono.ts'
import type { OrgBillingTarget } from '../utils/org_billing_gate.ts'
import type { ConsoleQueryRequest, ConsoleQueryResult } from './console_query_sql.ts'
import { billingTargetFromVersionId, isOrgBillingRequiredError, orgBillingErrorDetails, requireOrgBillingActive, requireUserHasActiveBillingOrg } from '../utils/org_billing_gate.ts'
import { isStripeConfigured } from '../utils/utils.ts'

/**
 * Server-side paywall for `/private/console/query`. The console shows its paywall from the same
 * billing columns; this keeps a direct call from reading or changing operational data of an
 * unpaid org. Billing, plans, credits, account, org and app listing, app and API key deletion
 * stay open so an unpaid org can still pay, clean up or leave.
 */

/** Error code the console sees on a blocked query (PostgREST-shaped body, `status: 402`). */
export const CONSOLE_BILLING_ERROR_CODE = 'CAPGO402'

/** Tables whose every operation needs an org in good standing, with the columns naming the scope. */
const GATED_TABLES: Record<string, { app?: string, org?: string, versionId?: string }> = {
  app_versions: { app: 'app_id', org: 'owner_org' },
  app_versions_meta: { app: 'app_id', org: 'owner_org' },
  audit_logs: { org: 'org_id' },
  build_logs: { app: 'app_id', org: 'org_id' },
  build_requests: { app: 'app_id', org: 'owner_org' },
  channel_devices: { app: 'app_id', org: 'owner_org' },
  channel_permission_overrides: {},
  channels: { app: 'app_id', org: 'owner_org' },
  compatibility_events: { app: 'app_id', org: 'org_id' },
  deploy_history: { app: 'app_id', org: 'owner_org' },
  group_members: {},
  groups: { org: 'org_id' },
  // role_bindings.app_id is the app uuid, so only the org column scopes it.
  role_bindings: { org: 'org_id' },
  roles: {},
  version_manifest: { versionId: 'app_version_id' },
}

/** Tables open for reads and deletes (listing and cleanup) whose writes need good standing. */
const WRITE_GATED_TABLES: Record<string, { app?: string, org?: string }> = {
  apikeys: {},
  apps: { app: 'app_id', org: 'owner_org' },
}

const WRITE_METHODS = new Set(['insert', 'update', 'upsert'])

/** Operational RPCs and the named arguments carrying their scope. */
const GATED_RPCS: Record<string, { app?: string[], org?: string[] }> = {
  acknowledge_compatibility_event: {},
  acknowledge_compatibility_events: {},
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

/** At most this many distinct orgs/apps are checked for one query. */
const MAX_TARGETS = 10

export interface ConsoleQueryBillingPlan {
  gated: boolean
  targets: OrgBillingTarget[]
  versionIds: string[]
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

/** Values the query pins `column` to: `eq`, `in`, `match`, `filter(col, 'eq'|'in', …)` and written rows. */
function columnValues(request: ConsoleQueryRequest, column: string): string[] {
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
        if (first === column && (second === 'eq' || second === 'in')) {
          const raw = typeof third === 'string' ? third.replace(/^\(|\)$/g, '').split(',') : third
          found.push(...scalarValues(raw))
        }
        break
      case 'insert':
      case 'upsert':
      case 'update': {
        const rows = Array.isArray(first) ? first : [first]
        for (const row of rows) {
          if (isRecord(row) && column in row)
            found.push(...scalarValues(row[column]))
        }
        break
      }
      default:
        break
    }
  }
  return found
}

function rpcArgValues(request: ConsoleQueryRequest, names: string[] | undefined): string[] {
  const args = request.args[0]
  if (!names || !isRecord(args))
    return []
  return names.flatMap(name => scalarValues(args[name]))
}

function dedupeTargets(targets: OrgBillingTarget[]): OrgBillingTarget[] {
  const seen = new Set<string>()
  const unique: OrgBillingTarget[] = []
  for (const target of targets) {
    const key = 'orgId' in target ? `org:${target.orgId.toLowerCase()}` : `app:${target.appId}`
    if (seen.has(key))
      continue
    seen.add(key)
    unique.push(target)
  }
  return unique.slice(0, MAX_TARGETS)
}

/** Pure decision: whether a console query needs good standing, and which orgs/apps it touches. */
export function classifyConsoleQueryBilling(request: ConsoleQueryRequest): ConsoleQueryBillingPlan {
  const none: ConsoleQueryBillingPlan = { gated: false, targets: [], versionIds: [] }
  if (request.kind === 'rpc') {
    const scope = GATED_RPCS[request.name]
    if (!scope)
      return none
    const targets = [
      ...rpcArgValues(request, scope.app).map(appId => ({ appId })),
      ...rpcArgValues(request, scope.org).map(orgId => ({ orgId })),
    ]
    return { gated: true, targets: dedupeTargets(targets), versionIds: [] }
  }

  let scope: { app?: string, org?: string, versionId?: string } | undefined = GATED_TABLES[request.name]
  if (!scope) {
    const writeScope = WRITE_GATED_TABLES[request.name]
    if (!writeScope || !request.operations.some(operation => WRITE_METHODS.has(operation.method)))
      return none
    scope = writeScope
  }
  const targets = [
    ...(scope.app ? columnValues(request, scope.app).map(appId => ({ appId })) : []),
    ...(scope.org ? columnValues(request, scope.org).map(orgId => ({ orgId })) : []),
  ]
  const versionIds = scope.versionId ? [...new Set(columnValues(request, scope.versionId))].slice(0, MAX_TARGETS) : []
  return { gated: true, targets: dedupeTargets(targets), versionIds }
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
 * Without an org or app in the query, the caller needs at least one org in good standing.
 */
export async function consoleQueryBillingDenial(c: Context, request: ConsoleQueryRequest, caller: ConsoleQueryCaller): Promise<ConsoleQueryResult | null> {
  if (!isStripeConfigured(c))
    return null
  const plan = classifyConsoleQueryBilling(request)
  if (!plan.gated)
    return null

  // The gate checks read access with the caller's identity before revealing billing state.
  const ctx = c as Context<MiddlewareKeyVariables>
  if (!ctx.get('auth'))
    ctx.set('auth', { userId: caller.userId, authType: 'jwt', jwt: caller.jwt, apikey: null, claims: caller.claims })

  try {
    const targets = [...plan.targets]
    for (const versionId of plan.versionIds) {
      const target = await billingTargetFromVersionId(c, versionId)
      if (target)
        targets.push(target)
    }
    if (targets.length === 0) {
      await requireUserHasActiveBillingOrg(c, caller.userId)
      return null
    }
    for (const target of dedupeTargets(targets))
      await requireOrgBillingActive(c, target)
    return null
  }
  catch (error) {
    if (!isOrgBillingRequiredError(error))
      throw error
    const { message, moreInfo } = orgBillingErrorDetails(error)
    return consoleBillingRequiredResult(message, moreInfo)
  }
}
