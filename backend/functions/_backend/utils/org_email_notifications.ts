import type { Context } from 'hono'
import { parseCronExpression } from './cron.ts'
import {
  getOrgEmailPreferences,
  listGroupMemberUserIds,
  listUserEmailsByIds,
  listUsersEmailAndPreferences,
} from '../plugin_runtime/notification_queries.generated.ts'
import type { BentoBatchOutcome, BentoMultiEmailBatchEvent, TrackBentoEventBatchOptions } from './bento.ts'
import { isBentoConfigured, trackBentoEventBatch } from './bento.ts'
import { CacheHelper } from './cache.ts'
import { mapWithConcurrency } from './concurrency.ts'
import { quickError } from './hono.ts'
import { cloudlog } from './logging.ts'
import { buildNotifDeliveryUniqId, claimNotifOrgOnceWithResult, hasNotifOrgClaim, sendNotifOrg, sendNotifOrgOnce } from './notifications.ts'
import { closeClient, getPgExecutor, getPgClient, logPgError } from './pg.ts'
import { listOrgScopeRoleBindings } from './queries.generated.ts'
import { logSkippedSupabaseWrite, shouldQueuePluginNotifications, shouldSkipSupabaseNotificationWrites } from './supabase_write_guard.ts'
import { backgroundTask } from './utils.ts'

// Cache path for org member notifications (separate from single-email notifications)
const NOTIF_ORG_MEMBERS_CACHE_PATH = '/.notif-org-members-sendable'
// All recipients share one writeClient (standalone auto-commit queries queued safely by pg.Client);
// bounding to 6 keeps concurrent Bento HTTP sends aligned with Cloudflare Workers' 6-connection limit.
const ORG_EMAIL_RECIPIENT_CONCURRENCY = 6

interface NotifCachePayload {
  sendable: boolean
}

function buildOrgMembersNotifCacheRequest(c: Context, orgId: string, eventName: string, uniqId: string) {
  const helper = new CacheHelper(c)
  // Do not check helper.available synchronously — CacheHelper resolves async.
  return {
    helper,
    request: helper.buildRequest(NOTIF_ORG_MEMBERS_CACHE_PATH, { org_id: orgId, event: eventName, uniq_id: uniqId }),
  }
}

async function getOrgMembersNotifCacheStatus(c: Context, orgId: string, eventName: string, uniqId: string): Promise<boolean | null> {
  const cacheEntry = buildOrgMembersNotifCacheRequest(c, orgId, eventName, uniqId)
  const payload = await cacheEntry.helper.matchJson<NotifCachePayload>(cacheEntry.request)
  if (!payload)
    return null
  return payload.sendable
}

function setOrgMembersNotifCacheStatus(c: Context, orgId: string, eventName: string, uniqId: string, sendable: boolean, ttlSeconds: number) {
  return backgroundTask(c, (async () => {
    const cacheEntry = buildOrgMembersNotifCacheRequest(c, orgId, eventName, uniqId)
    await cacheEntry.helper.putJson(cacheEntry.request, { sendable }, ttlSeconds)
  })())
}

/**
 * Calculate seconds until the next cron window opens based on last send time.
 */
function getSecondsUntilNextCronWindow(lastSendAt: string, cron: string): number {
  const interval = parseCronExpression(cron)
  const lastSendDate = new Date(lastSendAt)
  const now = new Date()
  const nextDate = interval.getNextDate(lastSendDate)
  const diffMs = nextDate.getTime() - now.getTime()
  // Return at least 1 second, and cap at reasonable max (1 week)
  return Math.max(1, Math.min(Math.ceil(diffMs / 1000), 604800))
}

/**
 * Email preference keys that map to the JSONB email_preferences column in both users and orgs tables.
 * These control which types of emails a user/org wants to receive.
 */
export type EmailPreferenceKey
  = | 'usage_limit'
    | 'credit_usage'
    | 'onboarding'
    | 'builder_onboarding'
    | 'weekly_stats'
    | 'monthly_stats'
    | 'billing_period_stats'
    | 'deploy_stats_24h'
    | 'bundle_created'
    | 'bundle_deployed'
    | 'device_error'
    | 'channel_self_rejected'
    | 'daily_fail_ratio'
    | 'cli_realtime_feed'
    | 'bundle_incompatible'
    | 'bundle_incompatible_expected'
    | 'app_too_large'
    | 'security_updates'

export interface EmailPreferences {
  usage_limit?: boolean
  credit_usage?: boolean
  onboarding?: boolean
  builder_onboarding?: boolean
  weekly_stats?: boolean
  monthly_stats?: boolean
  billing_period_stats?: boolean
  deploy_stats_24h?: boolean
  bundle_created?: boolean
  bundle_deployed?: boolean
  device_error?: boolean
  channel_self_rejected?: boolean
  daily_fail_ratio?: boolean
  cli_realtime_feed?: boolean
  bundle_incompatible?: boolean
  bundle_incompatible_expected?: boolean
  app_too_large?: boolean
  security_updates?: boolean
}

/** User preferences that default to disabled when absent (opt-in only). */
export const OPT_IN_EMAIL_PREFERENCE_KEYS = new Set<EmailPreferenceKey>(['security_updates'])

export function isUserEmailPreferenceEnabled(
  prefs: EmailPreferences,
  preferenceKey: EmailPreferenceKey,
): boolean {
  const prefValue = prefs[preferenceKey]
  if (OPT_IN_EMAIL_PREFERENCE_KEYS.has(preferenceKey))
    return prefValue === true
  return prefValue === undefined ? true : prefValue
}

/**
 * Which org members receive a notification.
 * - 'admins': org_admin + org_super_admin (org management + usage-credit data; the default).
 * - 'billing': org_super_admin + org_billing_admin (billing/payment actions; the org.update_billing holders).
 * - 'admins_and_billing': org administrators plus billing administrators (usage alerts).
 * - 'all': every active org-scoped user/group binding, any role.
 */
export type NotificationAudience = 'admins' | 'billing' | 'admins_and_billing' | 'all'

const AUDIENCE_ROLE_NAMES: Record<NotificationAudience, string[]> = {
  admins: ['org_admin', 'org_super_admin'],
  billing: ['org_super_admin', 'org_billing_admin'],
  admins_and_billing: ['org_admin', 'org_super_admin', 'org_billing_admin'],
  // Empty means no role-name filter; collect every org-scoped binding.
  all: [],
}

interface OrgWithPreferences {
  management_email: string
  email_preferences?: EmailPreferences | null
}

interface EligibleEmailTargets {
  allEmails: string[]
  primaryEmail: string | null
  additionalEmails: string[]
}

interface PreparedEligibleEmailTargets extends EligibleEmailTargets {
  adminEmails: string[]
  managementEmail: string | null
  org: OrgWithPreferences
}

interface EligibleOrgMemberEmailsResult {
  emails: string[]
  resolutionFailed: boolean
}

interface OrgRoleBindingRow {
  principal_id: string | null
  expires_at: string | null
}

function isActiveOrgRoleBinding(binding: OrgRoleBindingRow, now: Date): boolean {
  const expiresAt = binding.expires_at ? new Date(binding.expires_at) : null
  return !expiresAt || expiresAt > now
}

async function fetchOrgScopeRoleBindings(
  c: Context,
  orgId: string,
  pgSession: ReturnType<typeof getPgExecutor>,
  adminRoleNames: string[],
  principalType: 'user' | 'group',
  errorMessage: string,
): Promise<{ bindings: OrgRoleBindingRow[], failed: boolean }> {
  try {
    const bindings = await listOrgScopeRoleBindings.run(pgSession, {
      orgId,
      principalType,
      includeAllRoles: adminRoleNames.length === 0,
      adminRoleNames,
    })

    return { bindings, failed: false }
  }
  catch (error) {
    cloudlog({ requestId: c.get('requestId'), message: errorMessage, orgId, error })
    return { bindings: [], failed: true }
  }
}

async function collectOrgAudienceUserIds(
  c: Context,
  orgId: string,
  pgSession: ReturnType<typeof getPgExecutor>,
  adminRoleNames: string[],
  logPrefix: string,
): Promise<{ userIds: Set<string>, resolutionFailed: boolean }> {
  const now = new Date()
  let resolutionFailed = false
  const userIds = new Set<string>()

  const userBindingsResult = await fetchOrgScopeRoleBindings(
    c,
    orgId,
    pgSession,
    adminRoleNames,
    'user',
    `${logPrefix} rbac user error`,
  )
  resolutionFailed ||= userBindingsResult.failed
  for (const binding of userBindingsResult.bindings) {
    if (!isActiveOrgRoleBinding(binding, now))
      continue
    if (binding.principal_id)
      userIds.add(binding.principal_id)
  }

  const groupBindingsResult = await fetchOrgScopeRoleBindings(
    c,
    orgId,
    pgSession,
    adminRoleNames,
    'group',
    `${logPrefix} rbac group error`,
  )
  resolutionFailed ||= groupBindingsResult.failed

  const groupIds = groupBindingsResult.bindings
    .filter(binding => isActiveOrgRoleBinding(binding, now))
    .map(binding => binding.principal_id)
    .filter((groupId): groupId is string => Boolean(groupId))

  if (groupIds.length > 0) {
    try {
      const groupMembers = await listGroupMemberUserIds.run(pgSession, { groupIds })

      for (const member of groupMembers) {
        if (member.user_id)
          userIds.add(member.user_id)
      }
    }
    catch (error) {
      resolutionFailed = true
      cloudlog({ requestId: c.get('requestId'), message: `${logPrefix} group members error`, orgId, error })
    }
  }

  return { userIds, resolutionFailed }
}

function normalizeUniqueEmails(users: { email: string | null }[]): string[] {
  const emails: string[] = []
  const emailSet = new Set<string>()

  for (const user of users) {
    const email = user.email?.trim().toLowerCase()
    if (!email || emailSet.has(email))
      continue
    emailSet.add(email)
    emails.push(email)
  }

  return emails
}

interface PreparedEligibleEmailTargetsResult {
  recipients: PreparedEligibleEmailTargets | null
  resolutionFailed: boolean
}

/**
 * Get org info including management_email and email_preferences using pgSession client
 */
async function getOrgInfoWithClient(
  c: Context,
  orgId: string,
  pgDb: ReturnType<typeof getPgExecutor>,
): Promise<{ org: OrgWithPreferences | null, lookupFailed: boolean }> {
  try {
    const org = await getOrgEmailPreferences.run(pgDb, { orgId })

    if (!org) {
      cloudlog({ requestId: c.get('requestId'), message: 'getOrgInfo not found', orgId })
      return { org: null, lookupFailed: false }
    }

    return {
      org: {
        management_email: org.management_email,
        email_preferences: (org.email_preferences as EmailPreferences | null) ?? {},
      },
      lookupFailed: false,
    }
  }
  catch (e: unknown) {
    logPgError(c, 'getOrgInfo', e)
    // A failed query is not a missing org: callers must keep it retryable.
    return { org: null, lookupFailed: true }
  }
}

/**
 * Check if org has the specified email preference enabled
 */
function isOrgPreferenceEnabled(org: OrgWithPreferences, preferenceKey: EmailPreferenceKey): boolean {
  const prefs = org.email_preferences ?? {}
  const prefValue = prefs[preferenceKey]
  return prefValue === undefined ? true : prefValue
}

/**
 * Get all RBAC admin/super_admin members of an organization who have the specified email preference enabled.
 * Returns array of emails that should receive the notification.
 */
async function getEligibleOrgMemberEmails(
  c: Context,
  orgId: string,
  preferenceKey: EmailPreferenceKey,
  pgSession: ReturnType<typeof getPgExecutor>,
  audience: NotificationAudience = 'admins',
): Promise<EligibleOrgMemberEmailsResult> {
  const adminRoleNames = AUDIENCE_ROLE_NAMES[audience]

  try {
    const { userIds, resolutionFailed: audienceResolutionFailed } = await collectOrgAudienceUserIds(
      c,
      orgId,
      pgSession,
      adminRoleNames,
      'getEligibleOrgMemberEmails',
    )
    let resolutionFailed = audienceResolutionFailed

    const userIdList = Array.from(userIds)
    if (userIdList.length === 0)
      return { emails: [], resolutionFailed }

    let users: { id: string, email: string, email_preferences: unknown }[] = []
    try {
      users = await listUsersEmailAndPreferences.run(pgSession, { userIds: userIdList })
    }
    catch (error) {
      resolutionFailed = true
      logPgError(c, 'getEligibleOrgMemberEmails users', error)
      return { emails: [], resolutionFailed }
    }

    const eligibleEmails: string[] = []
    const emailSet = new Set<string>()

    for (const user of users) {
      const email = user.email as string | null | undefined
      if (!email || emailSet.has(email))
        continue

      const prefs = (user.email_preferences as EmailPreferences | null) ?? {}
      const isEnabled = isUserEmailPreferenceEnabled(prefs, preferenceKey)

      if (isEnabled) {
        emailSet.add(email)
        eligibleEmails.push(email)
      }
    }

    return { emails: eligibleEmails, resolutionFailed }
  }
  catch (error) {
    logPgError(c, 'getEligibleOrgMemberEmails', error)
    return { emails: [], resolutionFailed: true }
  }
}

/**
 * Get all eligible emails for org notifications, including management_email if:
 * 1. It's different from any admin user's email
 * 2. The org's email preference for this notification type is enabled
 */
async function getAllEligibleEmails(
  c: Context,
  orgId: string,
  preferenceKey: EmailPreferenceKey,
  pgDb: ReturnType<typeof getPgExecutor>,
  audience: NotificationAudience = 'admins',
): Promise<{ adminEmails: string[], managementEmail: string | null, org: OrgWithPreferences | null, resolutionFailed: boolean }> {
  // Get org info
  const { org, lookupFailed } = await getOrgInfoWithClient(c, orgId, pgDb)
  if (!org) {
    return { adminEmails: [], managementEmail: null, org: null, resolutionFailed: lookupFailed }
  }

  // Get eligible admin emails
  const { emails: adminEmails, resolutionFailed } = await getEligibleOrgMemberEmails(c, orgId, preferenceKey, pgDb, audience)

  // Check if management_email should receive the notification:
  // 1. Must be different from all admin emails
  // 2. Org must have the preference enabled
  let managementEmail: string | null = null

  if (org.management_email) {
    const isDifferentFromAdmins = !adminEmails.includes(org.management_email)
    const isOrgPrefEnabled = isOrgPreferenceEnabled(org, preferenceKey)

    if (isDifferentFromAdmins && isOrgPrefEnabled) {
      managementEmail = org.management_email
    }
  }

  return { adminEmails, managementEmail, org, resolutionFailed }
}

function getEligibleEmailTargets(adminEmails: string[], managementEmail: string | null): EligibleEmailTargets {
  const allEmails = Array.from(new Set([
    ...adminEmails,
    ...(managementEmail ? [managementEmail] : []),
  ]))
  const primaryEmail = managementEmail ?? adminEmails[0] ?? null
  const additionalEmails = primaryEmail
    ? allEmails.filter(email => email !== primaryEmail)
    : allEmails

  return {
    allEmails,
    primaryEmail,
    additionalEmails,
  }
}

async function getPreparedEligibleEmailTargets(
  c: Context,
  orgId: string,
  preferenceKey: EmailPreferenceKey,
  pgDb: ReturnType<typeof getPgExecutor>,
  audience: NotificationAudience = 'admins',
): Promise<PreparedEligibleEmailTargetsResult> {
  const { adminEmails, managementEmail, org, resolutionFailed } = await getAllEligibleEmails(c, orgId, preferenceKey, pgDb, audience)
  if (!org)
    return { recipients: null, resolutionFailed }

  return {
    recipients: {
      adminEmails,
      managementEmail,
      org,
      ...getEligibleEmailTargets(adminEmails, managementEmail),
    },
    resolutionFailed,
  }
}

async function buildOneTimeRecipientNotifUniqId(uniqId: string, email: string): Promise<string> {
  const normalizedEmail = email.trim().toLowerCase()
  const data = new TextEncoder().encode(normalizedEmail)
  const hashBuffer = await crypto.subtle.digest('SHA-256', data)
  const hash = Array.from(new Uint8Array(hashBuffer))
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('')

  return `${uniqId}:${hash}`
}

function queueBentoEventBatchInBackground(
  c: Context,
  events: readonly BentoMultiEmailBatchEvent[],
  logContext: Record<string, unknown>,
) {
  backgroundTask(c, (async () => {
    const accepted = await trackBentoEventBatch(c, events)
    if (accepted === false) {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'orgEmailNotifications: background Bento batch delivery failed',
        ...logContext,
        totalEvents: events.length,
      })
    }
  })())
}

/**
 * Send an email notification to all eligible org members (admin/super_admin with preference enabled).
 * Also sends to management_email if it's different from admin emails and org preference is enabled.
 *
 * @param c - Hono context
 * @param eventName - The Bento event name (e.g., 'user:weekly_stats')
 * @param preferenceKey - The key in email_preferences JSONB column
 * @param eventData - Metadata to include in the email event
 * @param orgId - The organization ID
 * @returns Number of emails successfully sent
 */
export async function sendEmailToOrgMembers(
  c: Context,
  eventName: string,
  preferenceKey: EmailPreferenceKey,
  eventData: Record<string, unknown>,
  orgId: string,
  pgDb?: ReturnType<typeof getPgExecutor>,
): Promise<number> {
  const prepared = await prepareEmailToOrgMembers(c, eventName, preferenceKey, orgId, pgDb)
  return prepared?.send(eventData) ?? 0
}

// Resolve recipients before callers consume an irreversible delivery claim.
// Preparation performs no sends; the returned send function performs no lookups.
export async function prepareEmailToOrgMembers(
  c: Context,
  eventName: string,
  preferenceKey: EmailPreferenceKey,
  orgId: string,
  pgDb?: ReturnType<typeof getPgExecutor>,
  options: { requireCompleteRecipients?: boolean } = {},
): Promise<{ send: (eventData: Record<string, unknown>) => number } | null> {
  // If Bento isn't configured, sending is impossible; skip DB work entirely.
  // This also keeps CI/test runs fast/stable.
  if (!isBentoConfigured(c))
    return null

  const ownedPgClient = pgDb ? undefined : await getPgClient(c, true)
  let targets: Awaited<ReturnType<typeof getPreparedEligibleEmailTargets>>
  try {
    const client = pgDb ?? getPgExecutor(ownedPgClient!)
    targets = await getPreparedEligibleEmailTargets(c, orgId, preferenceKey, client)
  }
  finally {
    if (ownedPgClient)
      await closeClient(c, ownedPgClient)
  }
  if (options.requireCompleteRecipients && targets.resolutionFailed)
    throw new Error('Email recipient resolution failed before delivery')

  const { recipients } = targets
  if (!recipients) {
    cloudlog({ requestId: c.get('requestId'), message: 'sendEmailToOrgMembers: org not found', orgId })
    return null
  }

  const { adminEmails, managementEmail, allEmails } = recipients

  if (allEmails.length === 0) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'sendEmailToOrgMembers: no eligible recipients',
      eventName,
      preferenceKey,
      orgId,
    })
    return null
  }

  return {
    send(eventData) {
      // Send emails in background as a batched Bento request - don't await
      queueBentoEventBatchInBackground(
        c,
        allEmails.map(email => ({ email, event: eventName, data: eventData })),
        {
          caller: 'sendEmailToOrgMembers',
          eventName,
          preferenceKey,
          orgId,
        },
      )

      cloudlog({
        requestId: c.get('requestId'),
        message: 'sendEmailToOrgMembers: queued',
        eventName,
        preferenceKey,
        orgId,
        totalRecipients: allEmails.length,
        adminRecipients: adminEmails.length,
        managementEmailIncluded: !!managementEmail,
      })

      return allEmails.length
    },
  }
}

export interface OrgEmailReport {
  orgId: string
  eventData: Record<string, unknown>
}

/**
 * Resolve recipients for every distinct org in `reports` sequentially on a
 * single shared read-only PG client before dispatching any sends, then deliver
 * all resulting Bento events through batched `/api/v1/batch/events` requests
 * (<= 1,000/POST).
 */
export async function sendEmailBatchToOrgMembers(
  c: Context,
  eventName: string,
  preferenceKey: EmailPreferenceKey,
  reports: readonly OrgEmailReport[],
  pgDb?: ReturnType<typeof getPgExecutor>,
  options: {
    requireCompleteRecipients?: boolean
    retryOnExplicitRejection?: boolean
    totalTimeoutMs?: number
  } = {},
): Promise<number> {
  if (reports.length === 0 || !isBentoConfigured(c))
    return 0

  const distinctOrgIds = Array.from(new Set(reports.map(report => report.orgId)))
  const ownedPgClient = pgDb ? undefined : await getPgClient(c, true)
  const resolvedTargets: PreparedEligibleEmailTargetsResult[] = []
  try {
    const client = pgDb ?? getPgExecutor(ownedPgClient!)
    for (const orgId of distinctOrgIds)
      resolvedTargets.push(await getPreparedEligibleEmailTargets(c, orgId, preferenceKey, client))
  }
  finally {
    if (ownedPgClient)
      await closeClient(c, ownedPgClient)
  }

  const recipientsByOrg = new Map<string, PreparedEligibleEmailTargets>()
  for (let i = 0; i < distinctOrgIds.length; i++) {
    const orgId = distinctOrgIds[i]!
    const target = resolvedTargets[i]!
    if (options.requireCompleteRecipients && target.resolutionFailed)
      throw new Error('Email recipient resolution failed before delivery')
    if (!target.recipients) {
      cloudlog({ requestId: c.get('requestId'), message: 'sendEmailBatchToOrgMembers: org not found', orgId })
      continue
    }
    if (target.recipients.allEmails.length === 0) {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'sendEmailBatchToOrgMembers: no eligible recipients',
        eventName,
        preferenceKey,
        orgId,
      })
      continue
    }
    recipientsByOrg.set(orgId, target.recipients)
  }

  const events: BentoMultiEmailBatchEvent[] = []
  for (const { orgId, eventData } of reports) {
    const recipients = recipientsByOrg.get(orgId)
    if (!recipients)
      continue
    for (const email of recipients.allEmails)
      events.push({ email, event: eventName, data: eventData })
  }

  if (events.length === 0)
    return 0

  let outcome: BentoBatchOutcome | undefined
  const batchOptions: TrackBentoEventBatchOptions | undefined = (options.retryOnExplicitRejection || options.totalTimeoutMs !== undefined)
    ? {
        ...(options.totalTimeoutMs !== undefined ? { totalTimeoutMs: options.totalTimeoutMs } : {}),
        onOutcome: (result) => {
          outcome = result
        },
      }
    : undefined
  const accepted = batchOptions
    ? await trackBentoEventBatch(c, events, undefined, batchOptions)
    : await trackBentoEventBatch(c, events)

  if (accepted === false) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'sendEmailBatchToOrgMembers: delivery failed',
      eventName,
      preferenceKey,
      orgCount: recipientsByOrg.size,
      reportCount: reports.length,
      totalEvents: events.length,
      ...(outcome
        ? {
            acceptedEvents: outcome.acceptedEvents,
            failedEvents: outcome.failedEvents,
            retryable: outcome.retryable,
          }
        : {}),
    })
    if (options.retryOnExplicitRejection && outcome?.retryable)
      quickError(500, 'bento_batch_rejected', `Bento batch delivery rejected before acceptance for ${eventName} (${outcome.rejection ?? 'unspecified'})`)
    return outcome?.acceptedEvents ?? 0
  }

  cloudlog({
    requestId: c.get('requestId'),
    message: 'sendEmailBatchToOrgMembers: sent',
    eventName,
    preferenceKey,
    orgCount: recipientsByOrg.size,
    reportCount: reports.length,
    totalEvents: events.length,
  })

  return events.length
}

/**
 * Send an email notification to org members with rate limiting via notifications table.
 * Uses the same cron-based throttling as sendNotifOrg but sends to all eligible members.
 * Also sends to management_email if it's different from admin emails and org preference is enabled.
 *
 * @param c - Hono context
 * @param eventName - The Bento event name
 * @param preferenceKey - The key in email_preferences JSONB column
 * @param eventData - Metadata to include in the email event
 * @param orgId - The organization ID
 * @param uniqId - Unique identifier for this notification instance (for deduplication)
 * @param cron - Cron expression for rate limiting (e.g., '0 0 * * 1' for weekly)
 * @returns true if emails were sent, { sent: false, lastSendAt } if throttled, false if error
 */
export async function sendNotifToOrgMembers(
  c: Context,
  eventName: string,
  preferenceKey: EmailPreferenceKey,
  eventData: Record<string, unknown>,
  orgId: string,
  uniqId: string,
  cron: string,
  pgDb: ReturnType<typeof getPgExecutor>,
  audience: NotificationAudience = 'admins',
): Promise<boolean | { sent: false, lastSendAt: string }> {
  if (shouldSkipSupabaseNotificationWrites(c)) {
    logSkippedSupabaseWrite(c, 'sendNotifToOrgMembers')
    return false
  }

  // If Bento isn't configured, sending is impossible; skip DB work entirely.
  if (!isBentoConfigured(c))
    return false

  // Get all eligible emails (includes org info)
  const { recipients } = await getPreparedEligibleEmailTargets(c, orgId, preferenceKey, pgDb, audience)
  if (!recipients) {
    cloudlog({ requestId: c.get('requestId'), message: 'sendNotifToOrgMembers: org not found', orgId })
    return false
  }

  const { managementEmail, allEmails, primaryEmail, additionalEmails } = recipients
  if (allEmails.length === 0 || !primaryEmail) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'sendNotifToOrgMembers: no eligible recipients',
      eventName,
      preferenceKey,
      orgId,
    })
    return false
  }

  // Use sendNotifOrg to handle the notification table logic (throttling/deduplication)
  // and send to a single eligible recipient first. Other eligible recipients are
  // fanned out afterwards without duplicating the primary address.
  const orgEmailSent = await sendNotifOrg(c, eventName, eventData, orgId, uniqId, cron, primaryEmail, pgDb)

  // Handle the "not sendable" case - propagate lastSendAt for caching
  if (typeof orgEmailSent === 'object' && orgEmailSent.sent === false && orgEmailSent.lastSendAt) {
    return { sent: false, lastSendAt: orgEmailSent.lastSendAt }
  }

  if (orgEmailSent !== true) {
    // Notification was throttled, race lost, or error
    return false
  }

  if (additionalEmails.length > 0) {
    queueBentoEventBatchInBackground(
      c,
      additionalEmails.map(email => ({ email, event: eventName, data: eventData })),
      {
        caller: 'sendNotifToOrgMembers',
        eventName,
        preferenceKey,
        orgId,
      },
    )
  }

  cloudlog({
    requestId: c.get('requestId'),
    message: 'sendNotifToOrgMembers: queued',
    eventName,
    preferenceKey,
    orgId,
    primaryEmail,
    additionalRecipients: additionalEmails.length,
    managementEmailIncluded: !!managementEmail,
  })

  return true
}

/**
 * Outcome of a one-time org-members notification.
 * - `sent`: this call delivered and claimed the notification.
 * - `already_claimed` / `no_recipients` / `org_not_found`: terminal, retrying
 *   can never deliver it, so queue consumers must drop the item.
 * - `failed`: transient, safe to retry.
 */
export type OrgMembersOnceResult = 'sent' | 'already_claimed' | 'no_recipients' | 'org_not_found' | 'failed'

export interface OrgMembersOnceOptions {
  /**
   * Make the org-level `uniqId` claim require recorded delivery markers for
   * every previously claimed recipient before it is written or backfilled.
   * Each successful send writes a delivery marker, and the no-recipient path
   * claims `${uniqId}:no_recipients` instead of `uniqId`. Used by gates that
   * delete data after a warning and by concurrent multi-app org stage alerts.
   */
  recordDelivery?: boolean
}

export async function sendNotifToOrgMembersOnce(
  c: Context,
  eventName: string,
  preferenceKey: EmailPreferenceKey,
  eventData: Record<string, unknown>,
  orgId: string,
  uniqId: string,
  pgDb: ReturnType<typeof getPgExecutor>,
  audience: NotificationAudience = 'admins',
): Promise<boolean> {
  return await sendNotifToOrgMembersOnceWithResult(c, eventName, preferenceKey, eventData, orgId, uniqId, pgDb, audience) === 'sent'
}

export async function sendNotifToOrgMembersOnceWithResult(
  c: Context,
  eventName: string,
  preferenceKey: EmailPreferenceKey,
  eventData: Record<string, unknown>,
  orgId: string,
  uniqId: string,
  pgDb: ReturnType<typeof getPgExecutor>,
  audience: NotificationAudience = 'admins',
  options: OrgMembersOnceOptions = {},
): Promise<OrgMembersOnceResult> {
  const recordDelivery = options.recordDelivery === true
  if (shouldSkipSupabaseNotificationWrites(c)) {
    logSkippedSupabaseWrite(c, 'sendNotifToOrgMembersOnce')
    return 'failed'
  }

  if (!isBentoConfigured(c))
    return 'failed'

  const pgClient = await getPgClient(c)
  const writeClient = getPgExecutor(pgClient)

  try {
    const alreadySentForOrg = await hasNotifOrgClaim(c, writeClient, eventName, orgId, uniqId)
    if (alreadySentForOrg === null) {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'sendNotifToOrgMembersOnce: org claim lookup failed',
        eventName,
        preferenceKey,
        orgId,
        uniqId,
      })
      return 'failed'
    }
    if (alreadySentForOrg) {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'sendNotifToOrgMembersOnce: org already claimed',
        eventName,
        preferenceKey,
        orgId,
        uniqId,
      })
      // Not newly sent this call. Callers that mirror to PostHog/etc must
      // not treat idempotent "already claimed" as a fresh delivery.
      return 'already_claimed'
    }

    const { recipients, resolutionFailed } = await getPreparedEligibleEmailTargets(c, orgId, preferenceKey, writeClient, audience)
    if (!recipients && !resolutionFailed) {
      cloudlog({ requestId: c.get('requestId'), message: 'sendNotifToOrgMembersOnce: org not found', orgId })
      return 'org_not_found'
    }
    if (!recipients || resolutionFailed) {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'sendNotifToOrgMembersOnce: recipient resolution failed',
        eventName,
        preferenceKey,
        orgId,
      })
      return 'failed'
    }

    const { managementEmail, allEmails, primaryEmail, additionalEmails } = recipients
    if (allEmails.length === 0 || !primaryEmail) {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'sendNotifToOrgMembersOnce: no eligible recipients',
        eventName,
        preferenceKey,
        orgId,
      })
      // Claim anyway so once-dedup (SQL + retries) does not re-queue forever.
      // Delivery-gated callers get a distinct claim so it never reads as sent.
      const claimUniqId = recordDelivery ? `${uniqId}:no_recipients` : uniqId
      const claim = await claimNotifOrgOnceWithResult(c, eventName, orgId, claimUniqId, writeClient)
      return claim === 'failed' ? 'failed' : 'no_recipients'
    }

    const recipientEmails = [primaryEmail, ...additionalEmails]
    const recipientLookups = await mapWithConcurrency(
      recipientEmails,
      ORG_EMAIL_RECIPIENT_CONCURRENCY,
      async (email) => {
        const recipientUniqId = await buildOneTimeRecipientNotifUniqId(uniqId, email)
        const wasAlreadyClaimedBeforeRun = await hasNotifOrgClaim(c, writeClient, eventName, orgId, recipientUniqId)
        if (wasAlreadyClaimedBeforeRun === null) {
          cloudlog({
            requestId: c.get('requestId'),
            message: 'sendNotifToOrgMembersOnce: recipient claim lookup failed',
            eventName,
            preferenceKey,
            orgId,
            recipientUniqId,
          })
        }
        return { email, recipientUniqId, wasAlreadyClaimedBeforeRun }
      },
    )

    if (recipientLookups.some(entry => entry.wasAlreadyClaimedBeforeRun === null))
      return 'failed'

    const recipientEntries = recipientLookups as { email: string, recipientUniqId: string, wasAlreadyClaimedBeforeRun: boolean }[]

    const sendResults = await mapWithConcurrency(
      recipientEntries,
      ORG_EMAIL_RECIPIENT_CONCURRENCY,
      async (recipient) => {
        if (recipient.wasAlreadyClaimedBeforeRun)
          return { ...recipient, sent: false, cleanupFailed: false }

        const sendResult = await sendNotifOrgOnce(c, eventName, eventData, orgId, recipient.recipientUniqId, recipient.email, pgDb, writeClient, { recordDelivery })
        return { ...recipient, ...sendResult }
      },
    )

    const sentEmails = sendResults
      .filter(result => result.sent)
      .map(result => result.email)
    const cleanupFailedEmails = sendResults
      .filter(result => result.cleanupFailed)
      .map(result => result.email)
    const alreadyClaimedBeforeRunEmails = sendResults
      .filter(result => result.wasAlreadyClaimedBeforeRun)
      .map(result => result.email)

    if (cleanupFailedEmails.length > 0) {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'sendNotifToOrgMembersOnce: recipient cleanup failed',
        eventName,
        preferenceKey,
        orgId,
        cleanupFailedRecipients: cleanupFailedEmails,
      })
      return 'failed'
    }

    const unresolvedResults = sendResults.filter(result => !result.sent && !result.wasAlreadyClaimedBeforeRun)
    if (unresolvedResults.length > 0)
      return 'failed'

    if (recordDelivery && alreadyClaimedBeforeRunEmails.length > 0) {
      // At least one recipient was already claimed by another run. A claim left
      // behind by an in-flight or failed send is not proof of delivery, so only
      // write the org claim once every previously claimed recipient has a
      // recorded delivery marker.
      const claimedBeforeRunEntries = recipientEntries.filter(recipient => recipient.wasAlreadyClaimedBeforeRun)
      let allClaimedDelivered = true
      for (const recipient of claimedBeforeRunEntries) {
        const delivered = await hasNotifOrgClaim(c, writeClient, eventName, orgId, buildNotifDeliveryUniqId(recipient.recipientUniqId))
        if (delivered === null)
          return 'failed'
        if (!delivered) {
          allClaimedDelivered = false
          break
        }
      }
      if (!allClaimedDelivered) {
        cloudlog({
          requestId: c.get('requestId'),
          message: 'sendNotifToOrgMembersOnce: recipient claims without delivery marker',
          eventName,
          preferenceKey,
          orgId,
        })
        return sentEmails.length > 0 ? 'sent' : 'already_claimed'
      }
    }

    const orgClaim = await claimNotifOrgOnceWithResult(c, eventName, orgId, uniqId, writeClient)
    if (orgClaim === 'failed')
      return 'failed'
    const firstOrgSend = orgClaim === 'claimed'

    cloudlog({
      requestId: c.get('requestId'),
      message: 'sendNotifToOrgMembersOnce: delivered',
      eventName,
      preferenceKey,
      orgId,
      primaryEmail,
      additionalRecipients: additionalEmails.length,
      deliveredRecipients: sentEmails.length,
      alreadyClaimedRecipients: alreadyClaimedBeforeRunEmails.length,
      firstOrgSend,
      managementEmailIncluded: !!managementEmail,
    })

    // Every recipient is delivered or already claimed; a lost org claim race
    // means another run finished it, so there is nothing left to retry.
    return firstOrgSend ? 'sent' : 'already_claimed'
  }
  finally {
    await closeClient(c, pgClient)
  }
}

/**
 * Cached version of sendNotifToOrgMembers that checks cache before querying the database.
 * If a notification was recently checked and found to be "not sendable", the cached
 * result is returned immediately without hitting the database.
 *
 * The cache TTL is calculated based on the cron schedule and last send time,
 * so the cache expires exactly when the notification becomes sendable again.
 */
export async function sendNotifToOrgMembersCached(
  c: Context,
  eventName: string,
  preferenceKey: EmailPreferenceKey,
  eventData: Record<string, unknown>,
  orgId: string,
  uniqId: string,
  cron: string,
  pgDb: ReturnType<typeof getPgExecutor>,
  audience: NotificationAudience = 'admins',
): Promise<boolean> {
  if (shouldQueuePluginNotifications(c)) {
    const { queuePluginOrgMembersNotification } = await import('./plugin_notification_queue.ts')
    await queuePluginOrgMembersNotification(c, {
      eventName,
      preferenceKey,
      eventData,
      orgId,
      uniqId,
      cron,
      audience,
    })
    return false
  }

  // Check cache first - if we recently checked and found it wasn't sendable, skip DB query
  const cachedSendable = await getOrgMembersNotifCacheStatus(c, orgId, eventName, uniqId)
  if (cachedSendable === false) {
    cloudlog({ requestId: c.get('requestId'), message: 'sendNotifToOrgMembers cache hit - not sendable', event: eventName, orgId, uniqId })
    return false
  }

  // Cache miss, call the actual function
  const result = await sendNotifToOrgMembers(c, eventName, preferenceKey, eventData, orgId, uniqId, cron, pgDb, audience)

  // Handle the "not sendable" case with lastSendAt for proper TTL calculation.
  // Cap negative cache TTL at 1 hour so rollback races cannot suppress reminders for a full cron window.
  if (typeof result === 'object' && result.sent === false && result.lastSendAt) {
    const ttlSeconds = Math.min(getSecondsUntilNextCronWindow(result.lastSendAt, cron), 3600)
    cloudlog({ requestId: c.get('requestId'), message: 'sendNotifToOrgMembers caching not sendable', event: eventName, orgId, ttlSeconds })
    await setOrgMembersNotifCacheStatus(c, orgId, eventName, uniqId, false, ttlSeconds)
    return false
  }

  // For other cases (true/false), just return the boolean result
  // No need to cache "sent=true" as next check should query DB anyway
  return result === true
}

/**
 * Resolve org member emails for Bento profile tagging / billing events.
 * Unlike notification delivery, tagging ignores email preference opt-outs.
 * Pass `audience` to limit by role; `'all'` returns every org-scoped member.
 */
export async function getOrgAdminMemberEmailsForTags(
  c: Context,
  orgId: string,
  pgSession: ReturnType<typeof getPgExecutor>,
  audience: NotificationAudience = 'admins',
): Promise<EligibleOrgMemberEmailsResult> {
  const adminRoleNames = AUDIENCE_ROLE_NAMES[audience]

  try {
    const { userIds, resolutionFailed: audienceResolutionFailed } = await collectOrgAudienceUserIds(
      c,
      orgId,
      pgSession,
      adminRoleNames,
      'getOrgAdminMemberEmailsForTags',
    )
    let resolutionFailed = audienceResolutionFailed

    const userIdList = Array.from(userIds)
    if (userIdList.length === 0)
      return { emails: [], resolutionFailed }

    try {
      const users = await listUserEmailsByIds.run(pgSession, { userIds: userIdList })

      return { emails: normalizeUniqueEmails(users), resolutionFailed }
    }
    catch (error) {
      resolutionFailed = true
      cloudlog({ requestId: c.get('requestId'), message: 'getOrgAdminMemberEmailsForTags users error', orgId, error })
      return { emails: [], resolutionFailed }
    }
  }
  catch (error) {
    cloudlog({ requestId: c.get('requestId'), message: 'getOrgAdminMemberEmailsForTags error', orgId, error })
    return { emails: [], resolutionFailed: true }
  }
}

export const orgEmailNotificationTestUtils = {
  AUDIENCE_ROLE_NAMES,
  getEligibleEmailTargets,
  getEligibleOrgMemberEmails,
}
