import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import type { McpToolContext, McpToolResult } from './tools.ts'
import { listOnboardingBillingSummaries } from '../private/queries.generated.ts'
import { resolveCardTrialEligibility } from '../utils/direct_offer.ts'
import { isDelayedTrialCandidate, isZeroLengthTrial } from '../utils/direct_offer_metadata.ts'
import { cloudlogErr, serializeError } from '../utils/logging.ts'
import { authPrincipal, withRlsContext } from '../utils/pg_rls.ts'
import { checkPermissionsBatch } from '../utils/rbac.ts'
import { appsByAppIds } from '../utils/shared_queries/lookups.ts'
import { getEnv, isStripeConfigured } from '../utils/utils.ts'
import { buildConsolePlansUrl, buildConsoleTrialBillingUrl, consoleOriginFromEnv } from './error_guidance.ts'
import { MAX_RESULT_CHARS } from './tools.ts'

const DAY_MS = 86_400_000
const ZERO_LENGTH_TRIAL_MAX_MS = 5 * 60 * 1000
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Cap per-call billing candidate inspections to avoid fan-out on broad list results. */
export const MAX_BILLING_ORGS = 10
/** Cap appended billing notices so paying orgs do not crowd out unpaid/trial orgs. */
export const MAX_BILLING_NOTICES = 3
/** Bound supplemental billing lookups so slow DB reads never delay an otherwise successful MCP call. */
export const BILLING_NUDGE_TIMEOUT_MS = 1500

/** Public docs, skills, catalog and mobile-planning tools never touch an org's billing state. */
export const SKIP_BILLING_NUDGE_TOOLS: ReadonlySet<string> = new Set([
  'capgo_whoami',
  'capgo_search_docs',
  'capgo_submit_doc_feedback',
  'capgo_list_skills',
  'capgo_get_skill',
  'capgo_list_event_types',
  'capgo_fetch_store_metadata',
  'capgo_plan_mobile_app',
  'capgo_recommend_plugins',
  'capgo_get_mobile_checklist',
  'capgo_check_mobile_readiness',
])

/** Upload, deploy and native-build tools get stronger trial-expiration emphasis matching the CLI. */
export const DEPLOY_OR_BUILD_TOOLS: ReadonlySet<string> = new Set([
  'capgo_prepare_bundle_upload',
  'capgo_complete_bundle_upload',
  'capgo_create_bundle_from_url',
  'capgo_get_upload_command',
  'capgo_set_bundle_channel',
  'capgo_set_device_channel',
  'capgo_update_channel',
  'capgo_add_channel',
  'capgo_update_channel_rollout',
  'capgo_request_build',
  'capgo_start_build',
  'capgo_get_build_upload_url',
])

export const ORG_RESULT_TOOLS: ReadonlySet<string> = new Set([
  'capgo_list_organizations',
  'capgo_get_organization',
  'capgo_add_organization',
  'capgo_update_organization',
])

export interface McpBillingSummary {
  orgId: string
  orgName?: string | null
  orgCreatedAt: string | null
  trialEndsAt: string | null
  trialProvisionedAt?: string | null
  hasPaid: boolean
  requiresCardForTrial: boolean
  isPaying: boolean
  hasCredits: boolean
}

export interface FormatMcpBillingNoticeOptions {
  toolName: string
  now?: number | Date
  consoleUrl?: string
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function addUuid(list: string[], value: unknown) {
  if (typeof value !== 'string')
    return
  const trimmed = value.trim()
  if (UUID_RE.test(trimmed) && !list.includes(trimmed))
    list.push(trimmed)
}

function addAppId(list: string[], value: unknown) {
  if (typeof value !== 'string')
    return
  const trimmed = value.trim()
  if (trimmed && !list.includes(trimmed))
    list.push(trimmed)
}

function sanitizeOrgName(name: string | null | undefined): string | null {
  if (!name)
    return null
  let out = ''
  for (const ch of name) {
    const code = ch.codePointAt(0) ?? 0
    const isControl = code <= 0x1F || (code >= 0x7F && code <= 0x9F)
    const isZeroWidthOrBidi = code === 0x061C
      || (code >= 0x200B && code <= 0x200F)
      || (code >= 0x202A && code <= 0x202E)
      || (code >= 0x2060 && code <= 0x206F)
      || code === 0xFEFF
    out += (isControl || isZeroWidthOrBidi) ? ' ' : (ch === '"' ? '\'' : ch)
  }
  const cleaned = Array.from(out.replaceAll(/\s+/g, ' ').trim()).slice(0, 80).join('')
  return cleaned || null
}

function recordOrgName(orgNames: Map<string, string>, orgId: unknown, name: unknown) {
  if (typeof orgId !== 'string' || typeof name !== 'string')
    return
  const id = orgId.trim()
  const label = name.trim()
  if (UUID_RE.test(id) && label && !orgNames.has(id))
    orgNames.set(id, label)
}

function collectFromRecords(
  records: unknown[],
  orgIds: string[],
  appIds: string[],
  orgNames: Map<string, string>,
  includeBareIdAsOrg: boolean,
) {
  for (const item of records) {
    const rec = asRecord(item)
    if (!rec)
      continue
    addUuid(orgIds, rec.owner_org)
    addUuid(orgIds, rec.org_id)
    addUuid(orgIds, rec.orgId)
    recordOrgName(orgNames, rec.org_id, rec.org_name)
    recordOrgName(orgNames, rec.orgId, rec.orgName)
    if (includeBareIdAsOrg) {
      addUuid(orgIds, rec.id)
      recordOrgName(orgNames, rec.id, rec.name)
    }
    addAppId(appIds, rec.app_id)
    addAppId(appIds, rec.appId)
    if (orgIds.length >= MAX_BILLING_ORGS && appIds.length >= MAX_BILLING_ORGS)
      break
  }
}

/**
 * Extract up to `MAX_BILLING_ORGS` unique org IDs and app IDs from tool arguments and structured output.
 */
export function extractBillingTargets(
  toolName: string,
  args: Record<string, unknown>,
  structuredContent?: Record<string, unknown>,
): { orgIds: string[], appIds: string[], orgNames: Record<string, string> } {
  const orgIds: string[] = []
  const appIds: string[] = []
  const orgNames = new Map<string, string>()

  addUuid(orgIds, args.orgId)
  addUuid(orgIds, args.org_id)
  addAppId(appIds, args.appId)
  addAppId(appIds, args.app_id)

  if (structuredContent) {
    const includeBareIdAsOrg = ORG_RESULT_TOOLS.has(toolName)
    collectFromRecords([structuredContent], orgIds, appIds, orgNames, includeBareIdAsOrg)

    const data = structuredContent.data
    if (Array.isArray(data)) {
      collectFromRecords(data, orgIds, appIds, orgNames, includeBareIdAsOrg)
    }
    else {
      const dataRecord = asRecord(data)
      if (dataRecord) {
        collectFromRecords([dataRecord], orgIds, appIds, orgNames, includeBareIdAsOrg)
        if (Array.isArray(dataRecord.data))
          collectFromRecords(dataRecord.data, orgIds, appIds, orgNames, includeBareIdAsOrg)
        const nested = asRecord(dataRecord.data)
        if (nested)
          collectFromRecords([nested], orgIds, appIds, orgNames, includeBareIdAsOrg)
      }
    }
  }

  return {
    orgIds: orgIds.slice(0, MAX_BILLING_ORGS),
    appIds: appIds.slice(0, MAX_BILLING_ORGS),
    orgNames: Object.fromEntries(orgNames),
  }
}

function isUnstartedDirectOfferTrial(summary: McpBillingSummary): boolean {
  if (isZeroLengthTrial(summary.orgCreatedAt, summary.trialEndsAt))
    return true
  if (!summary.orgCreatedAt || !summary.trialEndsAt || !summary.trialProvisionedAt)
    return false
  const created = Date.parse(summary.orgCreatedAt)
  const trialEnd = Date.parse(summary.trialEndsAt)
  const provisioned = Date.parse(summary.trialProvisionedAt)
  if (Number.isNaN(created) || Number.isNaN(trialEnd) || Number.isNaN(provisioned))
    return false
  const delay = provisioned - trialEnd
  return trialEnd > created && delay >= 0 && delay <= ZERO_LENGTH_TRIAL_MAX_MS
}

/**
 * Pure formatter producing a concise, CLI-aligned billing or trial notice for an MCP tool result.
 * Returns null for paying organizations and organizations with active usage credits.
 */
export function formatMcpBillingNotice(
  summary: McpBillingSummary,
  options: FormatMcpBillingNoticeOptions,
): string | null {
  if (summary.isPaying || summary.hasCredits)
    return null

  const nowMs = options.now instanceof Date ? options.now.getTime() : (options.now ?? Date.now())
  const nowDate = new Date(nowMs)
  const nowUtcMidnight = Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth(), nowDate.getUTCDate())
  const trialEndMs = summary.trialEndsAt ? Date.parse(summary.trialEndsAt) : Number.NaN
  const hasValidTrialEnd = Number.isFinite(trialEndMs)
  // Match SQL gate parity (stripe_info.trial_at::date > CURRENT_DATE): a trial expires at the start of its UTC end date.
  const trialEndDate = hasValidTrialEnd ? new Date(trialEndMs) : null
  const trialEndUtcMidnight = trialEndDate
    ? Date.UTC(trialEndDate.getUTCFullYear(), trialEndDate.getUTCMonth(), trialEndDate.getUTCDate())
    : Number.NaN
  const trialDaysLeft = Number.isFinite(trialEndUtcMidnight)
    ? Math.round((trialEndUtcMidnight - nowUtcMidnight) / DAY_MS)
    : 0
  const baseUrl = consoleOriginFromEnv(options.consoleUrl)
  const plansUrl = buildConsolePlansUrl(summary.orgId, baseUrl)
  const billingUrl = buildConsoleTrialBillingUrl(summary.orgId, baseUrl)
  const cleanedName = sanitizeOrgName(summary.orgName)
  const orgLabel = cleanedName ? `Organization "${cleanedName}" (${summary.orgId})` : `Organization ${summary.orgId}`

  const requiresCardActivation = summary.requiresCardForTrial
    && !summary.hasPaid
    && (!hasValidTrialEnd || trialDaysLeft <= 0 || isUnstartedDirectOfferTrial(summary))

  if (requiresCardActivation)
    return `Billing notice (14-day free trial not started): ${orgLabel} requires a payment card to unlock its 14-day free trial (not charged today). Tell the user to activate it at ${billingUrl}.`

  if (hasValidTrialEnd && trialDaysLeft > 0) {
    const dayLabel = trialDaysLeft === 1 ? 'day' : 'days'
    const date = trialEndDate!.toISOString().slice(0, 10)
    if (DEPLOY_OR_BUILD_TOOLS.has(options.toolName))
      return `Billing notice (Free trial — ${trialDaysLeft} ${dayLabel} left, ends ${date}): ${orgLabel} is on a free trial and live updates/builds will pause when it ends unless the user picks a plan at ${plansUrl}.`
    return `Billing notice (Free trial — ${trialDaysLeft} ${dayLabel} left, ends ${date}): Remind the user that ${orgLabel} is on a free trial ending on ${date} and to choose a plan before it expires at ${plansUrl}.`
  }

  return `Billing notice (Payment required): ${orgLabel} has no active subscription or trial, so protected actions (such as uploads, native builds, and statistics, as well as paywalled management endpoints) are blocked. Tell the user to choose a plan or update billing at ${plansUrl}. Cleanup actions (app/org deletion, API key revocation) remain available.`
}

async function withTimeout<T>(
  work: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  hooks: { onTimeout?: () => void, onLateError?: (error: unknown) => void } = {},
): Promise<T | null> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  let timedOut = false
  const promise = Promise.resolve().then(() => work(controller.signal))
  // Always handle rejections from the background promise so a timeout never causes an unhandled rejection.
  promise.catch((error: unknown) => {
    if (timedOut)
      hooks.onLateError?.(error)
  })
  try {
    return await Promise.race([
      promise,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => {
          timedOut = true
          controller.abort()
          hooks.onTimeout?.()
          resolve(null)
        }, timeoutMs)
      }),
    ])
  }
  finally {
    if (timer !== undefined)
      clearTimeout(timer)
  }
}

async function lookupBillingNotice(
  toolName: string,
  args: Record<string, unknown>,
  result: McpToolResult,
  ctx: McpToolContext,
  signal: AbortSignal,
): Promise<string | null> {
  if (signal.aborted || !ctx.hono || !isStripeConfigured(ctx.hono))
    return null

  const { orgIds: directOrgIds, appIds, orgNames } = extractBillingTargets(toolName, args, result.structuredContent)
  if (directOrgIds.length === 0 && appIds.length === 0)
    return null

  const c = ctx.hono as Context<MiddlewareKeyVariables>
  if (!c.get?.('auth'))
    return null
  const principal = authPrincipal(c)

  const orgIds = [...directOrgIds]
  if (orgIds.length === 0 && appIds.length > 0) {
    if (signal.aborted)
      return null
    const targetAppIds = appIds.slice(0, MAX_BILLING_ORGS)
    const resolved = await withRlsContext(c, principal, async (client) => {
      if (signal.aborted)
        return []
      const apps = await appsByAppIds(targetAppIds).run(client)
      const ownerOrgByAppId = new Map<string, string>()
      for (const app of apps) {
        if (app.app_id && app.owner_org)
          ownerOrgByAppId.set(app.app_id, app.owner_org)
      }
      const found: string[] = []
      for (const appId of targetAppIds) {
        const ownerOrg = ownerOrgByAppId.get(appId)
        if (ownerOrg && !found.includes(ownerOrg)) {
          found.push(ownerOrg)
          if (found.length >= MAX_BILLING_ORGS)
            break
        }
      }
      return found
    })
    if (signal.aborted)
      return null
    orgIds.push(...resolved)
  }

  if (signal.aborted || orgIds.length === 0)
    return null

  // Match private/onboarding_progress.ts: never expose billing state without org.read_billing.
  const candidates = orgIds.slice(0, MAX_BILLING_ORGS)
  const permissions = await checkPermissionsBatch(
    c,
    candidates.map(orgId => ({ permission: 'org.read_billing', scope: { orgId } })),
  )
  if (signal.aborted)
    return null
  const allowedOrgIds = candidates.filter((_orgId, index) => permissions[index] === true)
  if (allowedOrgIds.length === 0)
    return null

  // Read billing rows on the primary database under the caller's RLS context (zero live Stripe calls).
  const rows = await withRlsContext(c, principal, async (client) => {
    if (signal.aborted)
      return []
    const summaries = await listOnboardingBillingSummaries.run(client, { orgIds: allowedOrgIds })
    const summaryByOrgId = new Map<string, listOnboardingBillingSummaries.Row>()
    for (const summary of summaries) {
      if (summary.stripe_info)
        summaryByOrgId.set(summary.org_id.toLowerCase(), summary)
    }
    const found: Array<{ orgId: string, data: listOnboardingBillingSummaries.Row }> = []
    for (const orgId of allowedOrgIds) {
      const data = summaryByOrgId.get(orgId.toLowerCase())
      if (data?.stripe_info)
        found.push({ orgId, data })
    }
    return found
  })
  if (signal.aborted)
    return null

  const eligibleRows = rows
    .filter(({ data }) => {
      const stripeInfo = data.stripe_info!
      const isPaying = stripeInfo.status === 'succeeded'
      const hasCredits = data.has_usage_credits ?? false
      return !isPaying && !hasCredits
    })
    .slice(0, MAX_BILLING_NOTICES)

  const resolvedNotices = await Promise.all(
    eligibleRows.map(async ({ orgId, data }) => {
      if (signal.aborted)
        return null
      const stripeInfo = data.stripe_info!
      const row = { ...stripeInfo, created_at: data.created_at, created_by: data.created_by }
      let requiresCardForTrial: boolean
      try {
        requiresCardForTrial = await resolveCardTrialEligibility(c, row)
      }
      catch (error) {
        cloudlogErr({
          requestId: c.get?.('requestId'),
          message: 'mcp billing nudge card trial eligibility lookup failed',
          tool: toolName,
          orgId,
          error: serializeError(error),
        })
        return null
      }
      if (signal.aborted)
        return null
      return formatMcpBillingNotice({
        orgId,
        orgName: orgNames[orgId] ?? null,
        orgCreatedAt: data.created_at,
        trialEndsAt: stripeInfo.trial_at,
        ...(requiresCardForTrial && isDelayedTrialCandidate(row) ? { trialProvisionedAt: stripeInfo.provisioned_at } : {}),
        hasPaid: !!stripeInfo.paid_at,
        requiresCardForTrial,
        isPaying: false,
        hasCredits: false,
      }, { toolName, consoleUrl: getEnv(c, 'WEBAPP_URL') })
    }),
  )
  if (signal.aborted)
    return null

  const notices: string[] = []
  for (const notice of resolvedNotices) {
    if (notice && !notices.includes(notice)) {
      notices.push(notice)
      if (notices.length >= MAX_BILLING_NOTICES)
        break
    }
  }

  return notices.length > 0 ? notices.join('\n') : null
}

/**
 * Append a non-intrusive billing/trial text block to a successful MCP tool result while keeping
 * `content[0]` and `structuredContent` untouched for machine parsers and output-schema checks.
 */
export async function withBillingNudge(
  result: McpToolResult,
  toolName: string,
  args: Record<string, unknown>,
  ctx: McpToolContext,
  timeoutMs = BILLING_NUDGE_TIMEOUT_MS,
): Promise<McpToolResult> {
  if (result.isError || SKIP_BILLING_NUDGE_TOOLS.has(toolName))
    return result
  if (!ctx.getBillingNotice && (!ctx.hono || !isStripeConfigured(ctx.hono)))
    return result

  let notice: string | null = null
  try {
    notice = await withTimeout(
      signal => ctx.getBillingNotice
        ? Promise.resolve(ctx.getBillingNotice({ toolName, args, result, signal }))
        : lookupBillingNotice(toolName, args, result, ctx, signal),
      timeoutMs,
      {
        onTimeout: () => {
          cloudlogErr({
            requestId: ctx.hono?.get?.('requestId'),
            message: 'mcp billing nudge lookup timed out',
            tool: toolName,
            timeoutMs,
          })
        },
        onLateError: (error) => {
          cloudlogErr({
            requestId: ctx.hono?.get?.('requestId'),
            message: 'mcp billing nudge lookup failed after timeout',
            tool: toolName,
            error: serializeError(error),
          })
        },
      },
    )
  }
  catch (error) {
    cloudlogErr({
      requestId: ctx.hono?.get?.('requestId'),
      message: 'mcp billing nudge lookup failed',
      tool: toolName,
      error: serializeError(error),
    })
    return result
  }

  const trimmed = notice?.trim()
  if (!trimmed)
    return result

  const existingChars = result.content.reduce(
    (total, part) => total + (part.type === 'text' ? part.text.length : 0),
    0,
  )
  if (existingChars + trimmed.length > MAX_RESULT_CHARS)
    return result

  return {
    ...result,
    content: [...result.content, { type: 'text', text: trimmed }],
  }
}
