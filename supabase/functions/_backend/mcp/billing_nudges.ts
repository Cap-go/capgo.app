import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import type { McpToolContext, McpToolResult } from './tools.ts'
import { getOnboardingBillingSummary } from '../private/queries.generated.ts'
import { resolveCardTrialEligibility } from '../utils/direct_offer.ts'
import { isDelayedTrialCandidate, isZeroLengthTrial } from '../utils/direct_offer_metadata.ts'
import { cloudlogErr, serializeError } from '../utils/logging.ts'
import { authPrincipal, withRlsContext } from '../utils/pg_rls.ts'
import { checkPermission } from '../utils/rbac.ts'
import { appByAppId } from '../utils/shared_queries/lookups.ts'
import { isStripeConfigured } from '../utils/utils.ts'
import { buildConsolePlansUrl, buildConsoleTrialBillingUrl } from './error_guidance.ts'
import { MAX_RESULT_CHARS } from './tools.ts'

const DAY_MS = 86_400_000
const ZERO_LENGTH_TRIAL_MAX_MS = 5 * 60 * 1000
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Cap per-call billing lookups to avoid fan-out on broad list results. */
export const MAX_BILLING_ORGS = 3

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
  'capgo_create_bundle',
  'capgo_set_bundle_channel',
  'capgo_set_channel',
  'capgo_update_channel',
  'capgo_add_channel',
  'capgo_update_channel_rollout',
  'capgo_request_build',
  'capgo_start_build',
  'capgo_get_build_upload_url',
])

const ORG_RESULT_TOOLS: ReadonlySet<string> = new Set([
  'capgo_list_organizations',
  'capgo_get_organization',
  'capgo_add_organization',
  'capgo_update_organization',
])

export interface McpBillingSummary {
  orgId: string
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

function collectFromRecords(
  records: unknown[],
  orgIds: string[],
  appIds: string[],
  includeBareIdAsOrg: boolean,
) {
  for (const item of records) {
    const rec = asRecord(item)
    if (!rec)
      continue
    addUuid(orgIds, rec.owner_org)
    addUuid(orgIds, rec.org_id)
    addUuid(orgIds, rec.orgId)
    if (includeBareIdAsOrg)
      addUuid(orgIds, rec.id)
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
): { orgIds: string[], appIds: string[] } {
  const orgIds: string[] = []
  const appIds: string[] = []

  addUuid(orgIds, args.orgId)
  addUuid(orgIds, args.org_id)
  addAppId(appIds, args.appId)
  addAppId(appIds, args.app_id)

  if (structuredContent) {
    const includeBareIdAsOrg = ORG_RESULT_TOOLS.has(toolName)
    collectFromRecords([structuredContent], orgIds, appIds, includeBareIdAsOrg)

    const data = structuredContent.data
    if (Array.isArray(data)) {
      collectFromRecords(data, orgIds, appIds, includeBareIdAsOrg)
    }
    else {
      const dataRecord = asRecord(data)
      if (dataRecord) {
        collectFromRecords([dataRecord], orgIds, appIds, includeBareIdAsOrg)
        if (Array.isArray(dataRecord.data))
          collectFromRecords(dataRecord.data, orgIds, appIds, includeBareIdAsOrg)
        const nested = asRecord(dataRecord.data)
        if (nested)
          collectFromRecords([nested], orgIds, appIds, includeBareIdAsOrg)
      }
    }
  }

  return {
    orgIds: orgIds.slice(0, MAX_BILLING_ORGS),
    appIds: appIds.slice(0, MAX_BILLING_ORGS),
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
  const trialEndMs = summary.trialEndsAt ? Date.parse(summary.trialEndsAt) : Number.NaN
  const hasValidTrialEnd = Number.isFinite(trialEndMs)
  const plansUrl = buildConsolePlansUrl(summary.orgId)
  const billingUrl = buildConsoleTrialBillingUrl(summary.orgId)

  const requiresCardActivation = summary.requiresCardForTrial
    && !summary.hasPaid
    && (!hasValidTrialEnd || trialEndMs <= nowMs || isUnstartedDirectOfferTrial(summary))

  if (requiresCardActivation)
    return `Billing notice (14-day free trial not started): This organization requires a payment card to unlock its 14-day free trial (not charged today). Tell the user to activate it at ${billingUrl}.`

  if (hasValidTrialEnd && trialEndMs > nowMs) {
    const daysLeft = Math.max(1, Math.ceil((trialEndMs - nowMs) / DAY_MS))
    const dayLabel = daysLeft === 1 ? 'day' : 'days'
    const date = new Date(trialEndMs).toISOString().slice(0, 10)
    if (DEPLOY_OR_BUILD_TOOLS.has(options.toolName))
      return `Billing notice (Free trial — ${daysLeft} ${dayLabel} left, ends ${date}): Tell the user their organization is on a free trial and live updates/builds will pause when it ends unless they pick a plan at ${plansUrl}.`
    return `Billing notice (Free trial — ${daysLeft} ${dayLabel} left, ends ${date}): Remind the user their organization is on a free trial that ends on ${date} and to choose a plan before it expires at ${plansUrl}.`
  }

  return `Billing notice (Payment required): This organization has no active subscription or trial, so operational actions are blocked. Tell the user to choose a plan or update billing at ${plansUrl}. Cleanup actions (app/org deletion, API key revocation) remain available.`
}

async function lookupBillingNotice(
  toolName: string,
  args: Record<string, unknown>,
  result: McpToolResult,
  ctx: McpToolContext,
): Promise<string | null> {
  if (!ctx.hono || !isStripeConfigured(ctx.hono))
    return null

  const { orgIds: directOrgIds, appIds } = extractBillingTargets(toolName, args, result.structuredContent)
  if (directOrgIds.length === 0 && appIds.length === 0)
    return null

  const c = ctx.hono as Context<MiddlewareKeyVariables>
  if (!c.get?.('auth'))
    return null
  const principal = authPrincipal(c)

  const orgIds = [...directOrgIds]
  if (orgIds.length === 0 && appIds.length > 0) {
    const resolved = await withRlsContext(c, principal, async (client) => {
      const found: string[] = []
      for (const appId of appIds.slice(0, MAX_BILLING_ORGS)) {
        const [app] = await appByAppId(appId).run(client)
        if (app?.owner_org && !found.includes(app.owner_org)) {
          found.push(app.owner_org)
          if (found.length >= MAX_BILLING_ORGS)
            break
        }
      }
      return found
    })
    orgIds.push(...resolved)
  }

  if (orgIds.length === 0)
    return null

  // Match private/onboarding_progress.ts: never expose billing state without org.read_billing.
  const allowedOrgIds: string[] = []
  for (const orgId of orgIds.slice(0, MAX_BILLING_ORGS)) {
    if (await checkPermission(c, 'org.read_billing', { orgId }))
      allowedOrgIds.push(orgId)
  }
  if (allowedOrgIds.length === 0)
    return null

  // Read cached Postgres billing state with the caller's RLS context (zero live Stripe calls).
  const rows = await withRlsContext(c, principal, async (client) => {
    const found: Array<{ orgId: string, data: NonNullable<getOnboardingBillingSummary.Row> }> = []
    for (const orgId of allowedOrgIds) {
      const data = await getOnboardingBillingSummary.run(client, { orgId })
      if (data?.stripe_info)
        found.push({ orgId, data })
    }
    return found
  })

  const notices: string[] = []
  for (const { orgId, data } of rows) {
    const stripeInfo = data.stripe_info!
    const isPaying = stripeInfo.status === 'succeeded'
    const hasCredits = data.has_usage_credits ?? false
    if (isPaying || hasCredits)
      continue
    const row = { ...stripeInfo, created_at: data.created_at, created_by: data.created_by }
    const requiresCardForTrial = await resolveCardTrialEligibility(c, row)
    const notice = formatMcpBillingNotice({
      orgId,
      orgCreatedAt: data.created_at,
      trialEndsAt: stripeInfo.trial_at,
      ...(requiresCardForTrial && isDelayedTrialCandidate(row) ? { trialProvisionedAt: stripeInfo.provisioned_at } : {}),
      hasPaid: !!stripeInfo.paid_at,
      requiresCardForTrial,
      isPaying,
      hasCredits,
    }, { toolName })
    if (notice && !notices.includes(notice))
      notices.push(notice)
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
): Promise<McpToolResult> {
  if (result.isError || SKIP_BILLING_NUDGE_TOOLS.has(toolName))
    return result
  if (!ctx.getBillingNotice && (!ctx.hono || !isStripeConfigured(ctx.hono)))
    return result

  let notice: string | null = null
  try {
    notice = ctx.getBillingNotice
      ? await ctx.getBillingNotice({ toolName, args, result })
      : await lookupBillingNotice(toolName, args, result, ctx)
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
