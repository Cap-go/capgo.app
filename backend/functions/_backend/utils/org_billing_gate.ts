import type { Context, MiddlewareHandler } from 'hono'
import type { MiddlewareKeyVariables } from './hono.ts'
import { HTTPException } from 'hono/http-exception'
import { resolveCardTrialEligibility } from './direct_offer.ts'
import { isCardTrialEligible } from './direct_offer_metadata.ts'
import { quickError } from './hono.ts'
import { cloudlog, cloudlogErr, serializeError } from './logging.ts'
import { closeClient, getPgClient, releasePgClient } from './pg.ts'
import { isFreshPgClientRetryError } from './pg_errors.ts'
import type { Permission } from './rbac.ts'
import { getAppOrgBillingGate, getAppVersionAppId, getOrgBillingGate, listCallerAppChannelIds, listOrgsBillingGate, listUserOrgBillingGate } from './queries.generated.ts'
import { checkPermissionsBatch } from './rbac.ts'
import { getEnv, isStripeConfigured } from './utils.ts'

/**
 * Server-side paywall shared by the Public API, Private API, CLI routes, the console query
 * endpoint and MCP. It mirrors the console paywall (`currentOrganizationFailed`) so a caller
 * cannot skip it by calling the API directly.
 *
 * Rules every caller relies on:
 * - No-op when Stripe is not configured (self-hosted installs, local dev, CI).
 * - Reads raw billing columns through a cacheable query (no `now()` in SQL); time is compared here.
 * - Never answers 402 to a caller who cannot read the org or app: those callers fall through to
 *   the route's own RBAC, so the gate is not an oracle for another org's billing state.
 */

export type OrgBillingMode = 'active' | 'good_plan'

export type OrgBillingState = 'canceled' | 'payment_failed' | 'trial_card_required' | 'trial_expired' | 'unpaid' | 'plan_over_limit'

export type OrgBillingTarget = { orgId: string } | { appId: string }

export interface OrgBillingAppTarget {
  appId: string
  orgId: string
}

export interface OrgBillingRow {
  org_id: string
  org_created_at: string | null
  created_by: string | null
  has_usage_credits: boolean | null
  stripe_status: string | null
  is_good_plan: boolean | null
  trial_at: string | null
  paid_at: string | null
  provisioned_at: string | null
  canceled_at: string | null
  subscription_id: string | null
}

export interface OrgBillingAccess {
  allowed: boolean
  trialActive: boolean
  billingState: OrgBillingState | null
}

export interface OrgBillingGateOptions {
  /**
   * `active` (default) matches the console paywall: paid, trialing or holding credits. Paying orgs
   * over their plan still pass so they can delete bundles and read usage.
   * `good_plan` also requires the metered plan to fit (`is_good_plan`), for new storage writes.
   */
  mode?: OrgBillingMode
  /** Error code of the 402 response. Defaults to `payment_required`. */
  code?: string
  message?: string
  /**
   * The caller already passed an RBAC check on this exact org/app. Skips the read-access check the
   * gate runs before answering 402.
   */
  callerAuthorized?: boolean
  /**
   * When `true` with `userFallback` / `requireUserHasActiveBillingOrg`, callers who belong to
   * no organizations are denied with `402` instead of passing.
   */
  requireAtLeastOneOrg?: boolean
}

export interface RequireOrgsBillingActiveOptions extends OrgBillingGateOptions {
  /**
   * App-scoped targets whose owning orgs are already resolved (e.g. from `listAppsByUuids`).
   * Checked before `orgIds` using the same batched billing lookup while preserving app- and
   * channel-scoped read checks so app-only admins still hit 402 without leaking billing state.
   */
  appTargets?: readonly OrgBillingAppTarget[]
}

const DEFAULT_CONSOLE_URL = 'https://console.capgo.app'

function trialIsActive(row: Pick<OrgBillingRow, 'trial_at'>, now: Date): boolean {
  if (!row.trial_at)
    return false
  const trialEndMs = new Date(row.trial_at).getTime()
  if (Number.isNaN(trialEndMs))
    return false
  // Match SQL gate parity (stripe_info.trial_at::date > CURRENT_DATE): expires at start of UTC end date.
  const trialEnd = new Date(trialEndMs)
  const trialUtcMidnight = Date.UTC(trialEnd.getUTCFullYear(), trialEnd.getUTCMonth(), trialEnd.getUTCDate())
  const nowUtcMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  return trialUtcMidnight > nowUtcMidnight
}

/**
 * Pure billing decision for one org row. `requiresCardForTrial` only refines the denied state;
 * it never allows access.
 */
export function evaluateOrgBillingAccess(
  row: OrgBillingRow,
  options: { mode?: OrgBillingMode, now?: Date, requiresCardForTrial?: boolean } = {},
): OrgBillingAccess {
  const mode = options.mode ?? 'active'
  const now = options.now ?? new Date()
  const trialActive = trialIsActive(row, now)
  const credits = row.has_usage_credits === true
  const paying = row.stripe_status === 'succeeded'
  const active = credits || paying || trialActive
  const allowed = mode === 'good_plan'
    ? credits || ((paying || trialActive) && row.is_good_plan === true)
    : active
  if (allowed)
    return { allowed, trialActive, billingState: null }
  return { allowed, trialActive, billingState: classifyBillingState(row, active, options.requiresCardForTrial === true) }
}

function classifyBillingState(row: OrgBillingRow, active: boolean, requiresCardForTrial: boolean): OrgBillingState {
  // Only reached in good_plan mode: the org pays or trials but its usage outgrew the plan.
  if (active)
    return 'plan_over_limit'
  if (requiresCardForTrial)
    return 'trial_card_required'
  if (row.stripe_status === 'canceled' || row.stripe_status === 'deleted')
    return 'canceled'
  if (row.stripe_status === 'failed')
    return 'payment_failed'
  if (row.trial_at && !row.paid_at)
    return 'trial_expired'
  return 'unpaid'
}

function consoleBaseUrl(c: Context): string {
  let base = getEnv(c, 'WEBAPP_URL') || DEFAULT_CONSOLE_URL
  while (base.endsWith('/'))
    base = base.slice(0, -1)
  return base
}

function defaultMessage(state: OrgBillingState): string {
  switch (state) {
    case 'canceled':
      return 'This organization\'s subscription is canceled. Choose a plan to keep using Capgo.'
    case 'payment_failed':
      return 'This organization\'s last payment failed. Update the payment method to keep using Capgo.'
    case 'trial_card_required':
      return 'Add a payment card to start this organization\'s free trial.'
    case 'trial_expired':
      return 'This organization\'s free trial has ended. Choose a plan to keep using Capgo.'
    case 'plan_over_limit':
      return 'This organization has outgrown its plan. Upgrade the plan or buy credits to continue.'
    default:
      return 'This organization needs an active plan to use this feature.'
  }
}

/** Whether the card-required trial applies. GoTrue errors fall back to the local rule, never a 500. */
async function safeRequiresCardForTrial(c: Context, row: OrgBillingRow): Promise<boolean> {
  const eligibilityRow = {
    created_by: row.created_by,
    provisioned_at: row.provisioned_at,
    created_at: row.org_created_at,
    trial_at: row.trial_at,
    paid_at: row.paid_at,
    canceled_at: row.canceled_at,
    subscription_id: row.subscription_id,
    status: row.stripe_status,
  }
  // No Stripe row yet: nothing to evaluate.
  if (!row.trial_at)
    return false
  try {
    return await resolveCardTrialEligibility(c, eligibilityRow)
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'org billing gate: card trial lookup failed', orgId: row.org_id, error: serializeError(error) })
    return isCardTrialEligible(eligibilityRow)
  }
}

/** Builds the 402 for a denied row. Exported for callers that already hold the row. */
export async function throwOrgBillingRequired(c: Context, row: OrgBillingRow, options: OrgBillingGateOptions = {}): Promise<never> {
  const requiresCardForTrial = await safeRequiresCardForTrial(c, row)
  const { billingState } = evaluateOrgBillingAccess(row, { mode: options.mode, requiresCardForTrial })
  const state = billingState ?? 'unpaid'
  const base = consoleBaseUrl(c)
  const orgParam = encodeURIComponent(row.org_id)
  cloudlog({ requestId: c.get('requestId'), message: 'org billing gate: payment required', orgId: row.org_id, billingState: state, mode: options.mode ?? 'active' })
  return quickError(402, options.code ?? 'payment_required', options.message ?? defaultMessage(state), {
    org_id: row.org_id,
    plans_url: `${base}/settings/organization/plans?oid=${orgParam}`,
    billing_state: state,
    requires_card_for_trial: requiresCardForTrial,
    ...(requiresCardForTrial ? { billing_url: `${base}/settings/organization/billing?oid=${orgParam}&trial_card=1` } : {}),
  }, undefined, { alert: false })
}

/**
 * Service-role read outside a transaction, so Hyperdrive can cache it (a transaction would not be).
 * Billing state may be up to the cache age old; the console paywall reads the same columns.
 */
export async function withServicePg<T>(c: Context, run: (pg: Awaited<ReturnType<typeof getPgClient>>) => Promise<T>): Promise<T> {
  const pg = await getPgClient(c)
  try {
    return await run(pg)
  }
  catch (error) {
    if (isFreshPgClientRetryError(error))
      releasePgClient(pg, pg, error instanceof Error ? error : true)
    throw error
  }
  finally {
    closeClient(c, pg)
  }
}

async function readTargetRow(c: Context, target: OrgBillingTarget): Promise<OrgBillingRow | null> {
  return withServicePg(c, async (pg) => {
    if ('orgId' in target)
      return await getOrgBillingGate.run(pg, { orgId: target.orgId }) ?? null
    return await getAppOrgBillingGate.run(pg, { appId: target.appId }) ?? null
  })
}

async function readOrgBillingRows(c: Context, validOrgIds: readonly string[]): Promise<Map<string, OrgBillingRow>> {
  if (validOrgIds.length === 0)
    return new Map()
  // Sort canonical UUIDs so equivalent org sets share Hyperdrive cache entries and chunk boundaries.
  const sortedIds = [...new Set(validOrgIds)].sort((a, b) => a.localeCompare(b))
  const rows = await withServicePg(c, async (pg) => {
    const found: OrgBillingRow[] = []
    for (let i = 0; i < sortedIds.length; i += ORG_BILLING_BATCH_SIZE)
      found.push(...await listOrgsBillingGate.run(pg, { orgIds: sortedIds.slice(i, i + ORG_BILLING_BATCH_SIZE) }))
    return found
  })
  return new Map(rows.map(row => [row.org_id.toLowerCase(), row]))
}

const PG_UUID_BODY = /^[\da-f]{4}(?:-?[\da-f]{4}){7}$/i
const PG_POS_INT_FORMATS = [
  { re: /^\+?\d+(?:_\d+)*$/, prefixLen: 0, maxDigits: 19, radixPrefix: '' },
  { re: /^\+?0[xX]_?[\da-fA-F]+(?:_[\da-fA-F]+)*$/, prefixLen: 2, maxDigits: 16, radixPrefix: '0x' },
  { re: /^\+?0[oO]_?[0-7]+(?:_[0-7]+)*$/, prefixLen: 2, maxDigits: 21, radixPrefix: '0o' },
  { re: /^\+?0[bB]_?[01]+(?:_[01]+)*$/, prefixLen: 2, maxDigits: 63, radixPrefix: '0b' },
] as const
const MAX_PG_BIGINT = 9223372036854775807n
const ORG_BILLING_BATCH_SIZE = 500

function rawPositiveIntInput(value: unknown): string {
  if (typeof value === 'bigint')
    return value.toString()
  if (typeof value === 'number')
    return Number.isSafeInteger(value) ? String(value) : ''
  if (typeof value === 'string')
    return value.trim()
  return ''
}

/**
 * Parses PostgreSQL `uuid_in`-accepted UUID spellings (canonical, hyphenless, `{braced}`, or
 * hyphens at 4-hex-char boundaries, case-insensitive) into canonical lowercase
 * `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`. Defensively trims outer whitespace for routes that
 * trim inputs even though `uuid_in` itself rejects leading/trailing spaces.
 */
export function normalizePgUuid(value: unknown): string | null {
  if (typeof value !== 'string')
    return null
  const trimmed = value.trim()
  const unwrapped = trimmed.startsWith('{') && trimmed.endsWith('}')
    ? trimmed.slice(1, -1)
    : trimmed
  if (!PG_UUID_BODY.test(unwrapped))
    return null
  const hex = unwrapped.replaceAll('-', '').toLowerCase()
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/** Parses any PostgreSQL 16+ accepted positive int8 spelling (decimal, `0x`/`0o`/`0b`, `_` separators, optional `+`, trimmed, up to int64 max). */
export function normalizePgPositiveBigInt(value: unknown): bigint | null {
  const raw = rawPositiveIntInput(value)
  if (!raw)
    return null
  for (const format of PG_POS_INT_FORMATS) {
    if (!format.re.test(raw))
      continue
    const digits = raw.replace(/^\+/, '').replaceAll('_', '').slice(format.prefixLen).replace(/^0+/, '')
    if (!digits || digits.length > format.maxDigits)
      return null
    const parsed = BigInt(`${format.radixPrefix}${digits}`)
    return parsed > 0n && parsed <= MAX_PG_BIGINT ? parsed : null
  }
  return null
}

const CHANNEL_ACCESS_PERMISSIONS: readonly Permission[] = [
  'channel.read',
  'channel.update_settings',
  'channel.delete',
  'channel.read_history',
  'channel.promote_bundle',
  'channel.rollback_bundle',
  'channel.manage_forced_devices',
  'channel.read_forced_devices',
  'channel.read_audit',
]

const APP_ACCESS_PERMISSIONS: readonly Permission[] = [
  'app.read',
  'app.update_settings',
  'app.read_bundles',
  'app.upload_bundle',
  'app.create_channel',
  'app.read_channels',
  'app.read_logs',
  'app.manage_notifications',
  'app.manage_devices',
  'app.read_devices',
  'app.build_native',
  'app.read_audit',
  'app.update_user_roles',
  'app.manage_apikeys',
  'bundle.delete',
  ...CHANNEL_ACCESS_PERMISSIONS,
]

const ORG_ACCESS_PERMISSIONS: readonly Permission[] = [
  'org.read',
  'org.create_app',
  'org.update_settings',
  'org.read_members',
  'org.invite_user',
  'org.manage_apikeys',
  'org.update_user_roles',
  'org.read_audit',
]

const CHANNEL_CHECK_BATCH_SIZE = 20

function normalizeTarget(target: OrgBillingTarget): OrgBillingTarget | null {
  if ('orgId' in target) {
    const orgId = normalizePgUuid(target.orgId)
    return orgId ? { orgId } : null
  }
  const appId = typeof target.appId === 'string' ? target.appId.trim() : ''
  return appId ? { appId } : null
}

/**
 * True when the caller holds any operational permission on the org (or app, including
 * channel-scoped bindings). The gate only reveals billing state to them; everyone else gets
 * the route's own 401/403/404.
 */
async function callerCanReadTarget(c: Context, target: OrgBillingTarget, row: OrgBillingRow): Promise<boolean> {
  const ctx = c as Context<MiddlewareKeyVariables>
  const auth = ctx.get('auth')
  if (!auth?.userId)
    return false
  const perms = 'appId' in target ? APP_ACCESS_PERMISSIONS : ORG_ACCESS_PERMISSIONS
  const scope = 'appId' in target ? { appId: target.appId, orgId: row.org_id } : { orgId: row.org_id }
  const results = await checkPermissionsBatch(ctx, perms.map(permission => ({ permission, scope })))
  if (results.some(Boolean))
    return true

  if (!('appId' in target))
    return false

  let principalType: 'apikey' | 'user' | null = null
  let rawPrincipalId: unknown = null
  if (auth.authType === 'apikey') {
    principalType = 'apikey'
    rawPrincipalId = auth.apikey?.rbac_id
  }
  else if (auth.authType === 'jwt') {
    principalType = 'user'
    rawPrincipalId = auth.userId
  }
  const normalizedPrincipalId = normalizePgUuid(rawPrincipalId)
  if (!principalType || !normalizedPrincipalId)
    return false

  const nowMs = Date.now()
  const rows = await withServicePg(c, pg => listCallerAppChannelIds.run(pg, {
    appId: target.appId,
    principalType,
    principalId: normalizedPrincipalId,
  }))
  const channelIds = [...new Set(
    rows
      .filter(binding => !binding.expires_at || new Date(binding.expires_at).getTime() > nowMs)
      .map(binding => Number(binding.channel_id))
      .filter(id => Number.isSafeInteger(id) && id > 0),
  )]
  for (let i = 0; i < channelIds.length; i += CHANNEL_CHECK_BATCH_SIZE) {
    const chunk = channelIds.slice(i, i + CHANNEL_CHECK_BATCH_SIZE)
    const checks = chunk.flatMap(channelId => CHANNEL_ACCESS_PERMISSIONS.map(permission => ({
      permission,
      scope: { appId: target.appId, orgId: row.org_id, channelId },
    })))
    const channelResults = await checkPermissionsBatch(ctx, checks)
    if (channelResults.some(Boolean))
      return true
  }
  return false
}

/**
 * Throws 402 when the org (or the app's org) has no active billing. Returns when Stripe is not
 * configured, the target does not exist (the route answers 404) or the caller cannot read it.
 */
export async function requireOrgBillingActive(c: Context, target: OrgBillingTarget, options: OrgBillingGateOptions = {}): Promise<void> {
  const normalized = normalizeTarget(target)
  if (!isStripeConfigured(c) || !normalized)
    return
  const row = await readTargetRow(c, normalized)
  if (!row)
    return
  if (evaluateOrgBillingAccess(row, { mode: options.mode }).allowed)
    return
  if (!options.callerAuthorized && !(await callerCanReadTarget(c, normalized, row)))
    return
  await throwOrgBillingRequired(c, row, options)
}

function normalizeAppBillingTargets(appTargets?: readonly OrgBillingAppTarget[]): OrgBillingAppTarget[] {
  const normalized: OrgBillingAppTarget[] = []
  const seen = new Set<string>()
  for (const target of appTargets ?? []) {
    const appId = typeof target.appId === 'string' ? target.appId.trim() : ''
    const orgId = normalizePgUuid(target.orgId)
    if (!appId || !orgId)
      continue
    const key = `${appId}\0${orgId}`
    if (seen.has(key))
      continue
    seen.add(key)
    normalized.push({ appId, orgId })
  }
  return normalized
}

async function assertOrgBillingRowAllowed(
  c: Context,
  target: OrgBillingTarget,
  row: OrgBillingRow | undefined,
  options: OrgBillingGateOptions,
  now: Date,
): Promise<void> {
  if (!row || evaluateOrgBillingAccess(row, { mode: options.mode, now }).allowed)
    return
  if (!options.callerAuthorized && !(await callerCanReadTarget(c, target, row)))
    return
  await throwOrgBillingRequired(c, row, options)
}

/**
 * Batched `requireOrgBillingActive` for distinct orgs (and optional pre-resolved app targets, such
 * as an API key bound to several orgs/apps). Reads all billing rows via `listOrgsBillingGate`
 * (chunked at 500) while preserving input-order, non-oracle error semantics. Without any org it
 * falls back to `requireUserHasActiveBillingOrg` for `userId`.
 */
export async function requireOrgsBillingActive(
  c: Context,
  orgIds: readonly string[],
  userId: string | null | undefined,
  options: RequireOrgsBillingActiveOptions = {},
): Promise<void> {
  if (!isStripeConfigured(c))
    return
  const uniqueOrgIds = [...new Set(orgIds.map(id => (typeof id === 'string' ? (normalizePgUuid(id) ?? id.trim()) : '')).filter(Boolean))]
  const validOrgIds = uniqueOrgIds.filter(id => normalizePgUuid(id) !== null)
  const normalizedAppTargets = normalizeAppBillingTargets(options.appTargets)

  if (uniqueOrgIds.length === 0 && normalizedAppTargets.length === 0) {
    if (userId)
      await requireUserHasActiveBillingOrg(c, userId, options)
    return
  }

  const lookupOrgIds = [...new Set([
    ...normalizedAppTargets.map(target => target.orgId),
    ...validOrgIds,
  ])]
  const byOrg = await readOrgBillingRows(c, lookupOrgIds)
  const now = new Date()

  for (const target of normalizedAppTargets)
    await assertOrgBillingRowAllowed(c, { appId: target.appId }, byOrg.get(target.orgId), options, now)

  if (uniqueOrgIds.length === 0) {
    if (userId)
      await requireUserHasActiveBillingOrg(c, userId, options)
    return
  }

  for (const orgId of validOrgIds)
    await assertOrgBillingRowAllowed(c, { orgId }, byOrg.get(orgId), options, now)
}

/** Billing rows of every org the user belongs to (live direct or group role bindings). */
export async function listUserOrgBillingRows(c: Context, userId: string, now = new Date()): Promise<OrgBillingRow[]> {
  const rows = await withServicePg(c, pg => listUserOrgBillingGate.run(pg, { userId }))
  const byOrg = new Map<string, OrgBillingRow>()
  for (const { membership_expires_at, ...row } of rows) {
    if (membership_expires_at && new Date(membership_expires_at).getTime() <= now.getTime())
      continue
    byOrg.set(row.org_id, row)
  }
  return [...byOrg.values()]
}

/**
 * For user-scoped operations with no org or app (an all-org API key, an unscoped console query):
 * passes when the user has no org yet or at least one org with active billing.
 */
export async function requireUserHasActiveBillingOrg(c: Context, userId: string, options: OrgBillingGateOptions = {}): Promise<void> {
  if (!isStripeConfigured(c) || !userId)
    return
  const now = new Date()
  const rows = await listUserOrgBillingRows(c, userId, now)
  if (rows.length === 0) {
    if (!options.requireAtLeastOneOrg)
      return
    const base = consoleBaseUrl(c)
    cloudlog({ requestId: c.get('requestId'), message: 'org billing gate: payment required (no organization)', userId, billingState: 'unpaid', mode: options.mode ?? 'active' })
    return quickError(402, options.code ?? 'payment_required', options.message ?? 'Create an organization with an active plan to use this feature.', {
      org_id: null,
      plans_url: `${base}/settings/organization/plans`,
      billing_state: 'unpaid',
      requires_card_for_trial: false,
    }, undefined, { alert: false })
  }
  if (rows.some(row => evaluateOrgBillingAccess(row, { mode: options.mode, now }).allowed))
    return
  const denied = [...rows].sort((a, b) => a.org_id.localeCompare(b.org_id))[0]
  await throwOrgBillingRequired(c, denied, options)
}

/**
 * Splits `orgIds` by billing standing. Every org is active when Stripe is not configured, and an
 * unknown org id is dropped. Callers must only pass orgs the caller is already authorized to read.
 */
export async function partitionOrgIdsByBilling(c: Context, orgIds: readonly string[], options: { mode?: OrgBillingMode } = {}): Promise<{ active: string[], denied: OrgBillingRow[] }> {
  if (!isStripeConfigured(c) || orgIds.length === 0)
    return { active: [...orgIds], denied: [] }
  const valid = [...new Set(orgIds.map(normalizePgUuid).filter((id): id is string => id !== null))]
  const byOrg = await readOrgBillingRows(c, valid)
  const now = new Date()
  const active: string[] = []
  const denied: OrgBillingRow[] = []
  for (const orgId of orgIds) {
    const normalized = normalizePgUuid(orgId)
    const row = normalized ? byOrg.get(normalized) : undefined
    if (!row)
      continue
    if (evaluateOrgBillingAccess(row, { mode: options.mode, now }).allowed)
      active.push(orgId)
    else
      denied.push(row)
  }
  return { active, denied }
}

/** The app of a bundle id, for routes that only carry `app_version_id`. */
export async function billingTargetFromVersionId(c: Context, versionId: unknown): Promise<OrgBillingTarget | null> {
  let parsed = normalizePgPositiveBigInt(versionId)
  if (!parsed && typeof versionId === 'string' && versionId.trim()) {
    const asNumber = Number(versionId.trim())
    if (Number.isSafeInteger(asNumber) && asNumber > 0)
      parsed = BigInt(asNumber)
  }
  if (!parsed)
    return null
  const row = await withServicePg(c, pg => getAppVersionAppId.run(pg, { versionId: parsed.toString() }))
  return row?.app_id ? { appId: row.app_id } : null
}

/** True when `error` is the 402 this module throws. */
export function isOrgBillingRequiredError(error: unknown): error is HTTPException {
  return error instanceof HTTPException && error.status === 402
}

/** The `moreInfo` payload of a 402 thrown by this module. */
export function orgBillingErrorDetails(error: HTTPException): { error: string, message: string, moreInfo: Record<string, unknown> } {
  const cause = (error.cause ?? {}) as { error?: string, moreInfo?: Record<string, unknown> }
  return { error: cause.error ?? 'payment_required', message: error.message, moreInfo: cause.moreInfo ?? {} }
}

// ---------------------------------------------------------------------------------------------
// Route helpers
// ---------------------------------------------------------------------------------------------

type GateRequestContext = Context<MiddlewareKeyVariables>

/** Reads the JSON object body without consuming it or trusting `Content-Type`. */
export async function peekJsonBody(c: Context): Promise<Record<string, unknown> | null> {
  const method = c.req.method.toUpperCase()
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS')
    return null
  try {
    const raw = c.req.raw
    const body = raw.bodyUsed ? await c.req.json() : await raw.clone().json()
    return body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : null
  }
  catch {
    return null
  }
}

function firstString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === 'string' && value.trim())
      return value.trim()
  }
  return null
}

function allStrings(values: unknown[]): string[] {
  const out: string[] = []
  for (const value of values) {
    if (typeof value === 'string' && value.trim())
      out.push(value.trim())
  }
  return out
}

function dedupeBillingTargets(targets: OrgBillingTarget[]): OrgBillingTarget[] {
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
  return unique
}

export interface RequestTargetFields {
  /** Route param holding an app id (e.g. `id` in `/app/:id`). */
  appParam?: string
  /** Route param holding an org id. */
  orgParam?: string
  /** Query/body keys holding an app id. Default `['app_id']` unless only org fields are specified. */
  appKeys?: string[]
  /** Query/body keys holding an org id. Default `['org_id', 'orgId']` unless only app fields are specified. */
  orgKeys?: string[]
}

/**
 * Resolves all distinct billing targets across route params, JSON body, and query string.
 * Checking every distinct candidate prevents shadowing a real body identifier with a bogus query parameter.
 */
export async function billingTargetsFromRequest(c: Context, fields: RequestTargetFields = {}): Promise<OrgBillingTarget[]> {
  const hasAppConfig = fields.appKeys !== undefined || fields.appParam !== undefined
  const hasOrgConfig = fields.orgKeys !== undefined || fields.orgParam !== undefined
  const appKeys = fields.appKeys ?? (hasOrgConfig && !hasAppConfig ? [] : ['app_id'])
  const orgKeys = fields.orgKeys ?? (hasAppConfig && !hasOrgConfig ? [] : ['org_id', 'orgId'])

  const targets: OrgBillingTarget[] = []
  const paramApp = fields.appParam ? firstString(c.req.param(fields.appParam)) : null
  if (paramApp)
    targets.push({ appId: paramApp })
  const paramOrg = fields.orgParam ? firstString(c.req.param(fields.orgParam)) : null
  if (paramOrg)
    targets.push({ orgId: paramOrg })

  const query = c.req.query()
  const body = await peekJsonBody(c)
  for (const appId of allStrings([...appKeys.map(key => body?.[key]), ...appKeys.map(key => query[key])]))
    targets.push({ appId })
  for (const orgId of allStrings([...orgKeys.map(key => body?.[key]), ...orgKeys.map(key => query[key])]))
    targets.push({ orgId })
  return dedupeBillingTargets(targets)
}

/** Resolves the first billing target from route params, JSON body or query string. */
export async function billingTargetFromRequest(c: Context, fields: RequestTargetFields = {}): Promise<OrgBillingTarget | null> {
  const targets = await billingTargetsFromRequest(c, fields)
  return targets[0] ?? null
}

export interface OrgBillingMiddlewareOptions extends OrgBillingGateOptions {
  /** Custom resolver. Defaults to `billingTargetsFromRequest(c, fields)`. */
  resolve?: (c: GateRequestContext) => Promise<OrgBillingTarget | OrgBillingTarget[] | null> | OrgBillingTarget | OrgBillingTarget[] | null
  fields?: RequestTargetFields
  /** Without an org or app in the request, require at least one active org for the caller. */
  userFallback?: boolean
  /** Skip the gate for this request (e.g. self-leave). Runs before any lookup. */
  skip?: (c: GateRequestContext) => Promise<boolean> | boolean
}

/**
 * Route middleware. Place it after the auth middleware: it needs `auth` to keep the 402 for
 * callers who can read the target.
 */
export function orgBillingGate(options: OrgBillingMiddlewareOptions = {}): MiddlewareHandler<MiddlewareKeyVariables> {
  return async (c, next) => {
    if (!isStripeConfigured(c) || (options.skip && await options.skip(c))) {
      await next()
      return
    }
    const resolved = options.resolve ? await options.resolve(c) : await billingTargetsFromRequest(c, options.fields)
    let targets: OrgBillingTarget[] = []
    if (Array.isArray(resolved))
      targets = resolved
    else if (resolved)
      targets = [resolved]
    if (targets.length > 0) {
      for (const target of targets)
        await requireOrgBillingActive(c, target, options)
    }
    else if (options.userFallback) {
      const userId = c.get('auth')?.userId
      if (userId)
        await requireUserHasActiveBillingOrg(c, userId, options)
    }
    await next()
  }
}
