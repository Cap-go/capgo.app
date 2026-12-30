import type { Context } from 'hono'
import type { JsonInput } from 'reylo'
import type { PgClient, PgQueryClient } from './pg.ts'
import type { Database } from './supabase.types.ts'
import { Buffer } from 'node:buffer'
import { createHmac } from 'node:crypto'
import { deletePgmqQueueMessages } from '../triggers/queries.generated.ts'
import { getOrSetBoundedCache } from './bounded_cache.ts'
import { cloudlog, cloudlogErr, serializeError } from './logging.ts'
import { closeClient, closeClientNow, getPgClient, withPgTransaction } from './pg.ts'
import { isFreshPgClientRetryError, readPgErrorCode } from './pg_errors.ts'
import { getPublicHostnameValidationError, getPublicUrlSyntaxValidationError } from './publicUrl.ts'
import {
  disableWebhook as disableWebhookQuery,
  expireWebhookDeliveryClaim,
  finalizeWebhookDelivery,
  getWebhookDeliveryById,
  getWebhookDeliveryContext,
  getWebhookWithOrgEmail,
  incrementWebhookDeliveryAttemptCount,
  insertWebhookDeliveriesBatch,
  insertWebhookDelivery,
  markWebhookDeliveryFailed,
  queueWebhookDeliveriesBatch,
  queueWebhookDelivery as queueWebhookDeliveryQuery,
  queueWebhookDeliveryWithDelay as queueWebhookDeliveryWithDelayQuery,
  queueWebhookExpiry,
  reconcileStrandedWebhookDelivery,
  scheduleWebhookDeliveryRetry,
  updateWebhookDeliveryResult,
} from './queries.generated.ts'
import { getEnv } from './utils.ts'
import { consoleWebhooksForEvent } from './webhook_lookups.ts'

type WebhookRow = Database['public']['Tables']['webhooks']['Row']
type WebhookDeliveryRow = Database['public']['Tables']['webhook_deliveries']['Row']

function mapWebhookDeliveryRow(row: insertWebhookDelivery.Row | getWebhookDeliveryById.Row): WebhookDeliveryRow {
  return {
    ...row,
    audit_log_id: row.audit_log_id !== null ? Number(row.audit_log_id) : null,
  } as WebhookDeliveryRow
}

async function withAdminPg<T>(c: Context, run: (pg: PgClient) => Promise<T>): Promise<T> {
  const pg = await getPgClient(c)
  try {
    return await run(pg)
  }
  finally {
    closeClient(c, pg)
  }
}

async function withDirectEndedAdminPg<T>(c: Context, run: (pg: PgClient) => Promise<T>): Promise<T> {
  const pg = await getPgClient(c)
  try {
    return await run(pg)
  }
  finally {
    await closeClientNow(c, pg)
  }
}

/** Strip NUL bytes that PostgreSQL `text` columns reject (UTF8 0x00). */
export function sanitizePostgresText(value: string): string {
  return value.replaceAll('\0', '')
}

// Runs an UPDATE whose failure the callers only log.
async function updateOrLog(c: Context, message: string, run: (pg: PgClient) => Promise<unknown>): Promise<boolean> {
  try {
    await withAdminPg(c, run)
    return true
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message, error: serializeError(error) })
    return false
  }
}

// Webhook payload structure sent to user endpoints
export interface WebhookPayload {
  type: string // Standard Webhooks event type
  event: string // e.g., 'app_versions.INSERT'
  event_id: string // Unique event identifier
  timestamp: string // ISO timestamp
  org_id: string // Organization ID
  data: {
    table: string
    operation: string
    record_id: string
    old_record: Record<string, unknown> | null
    new_record: Record<string, unknown> | null
    changed_fields: string[] | null
    actor_type?: 'user' | 'apikey' | 'system' | 'unknown'
    actor_user_id?: string | null
    actor_user_email?: string | null
    actor_apikey_id?: number | null
    actor_apikey_name?: string | null
  }
}

export type LegacyWebhookPayload = Omit<WebhookPayload, 'type'>
export type WebhookDeliveryPayload = WebhookPayload | LegacyWebhookPayload

export const WEBHOOK_DELIVERY_VERSIONS = ['legacy', 'standard'] as const
export type WebhookDeliveryVersion = typeof WEBHOOK_DELIVERY_VERSIONS[number]

export function parseWebhookDeliveryVersion(value: unknown): WebhookDeliveryVersion | null {
  return value === 'legacy' || value === 'standard' ? value : null
}

export function normalizeWebhookDeliveryVersion(value: unknown): WebhookDeliveryVersion {
  return parseWebhookDeliveryVersion(value) ?? 'legacy'
}

export function buildWebhookDeliveryPayload(
  payload: WebhookDeliveryPayload,
  deliveryVersion: WebhookDeliveryVersion,
): WebhookDeliveryPayload {
  if (deliveryVersion === 'standard') {
    return {
      ...payload,
      type: 'type' in payload ? payload.type : payload.event,
    }
  }

  const { type: _type, ...legacyPayload } = payload as WebhookPayload
  return legacyPayload
}

export function getWebhookPayloadEvent(payload: WebhookDeliveryPayload): string {
  return payload.event
}

export function getWebhookPayloadEventId(payload: WebhookDeliveryPayload): string {
  return payload.event_id
}

// Audit log data from the database trigger
export interface AuditLogData {
  audit_log_id: number
  table_name: string
  operation: string
  org_id: string
  record_id: string
  old_record: Record<string, unknown> | null
  new_record: Record<string, unknown> | null
  changed_fields: string[] | null
  user_id: string | null
  actor_type?: 'user' | 'apikey' | 'system' | 'unknown'
  actor_user_id?: string | null
  actor_user_email?: string | null
  actor_apikey_id?: number | null
  actor_apikey_name?: string | null
  created_at: string
}

// Supported event types that users can subscribe to
export const WEBHOOK_EVENT_TYPES = [
  'apps', // App changes (INSERT, UPDATE, DELETE)
  'app_versions', // Bundle changes (INSERT, UPDATE, DELETE)
  'channels', // Channel updates
  'org_users', // Member changes
  'orgs', // Organization changes
] as const

export type WebhookEventType = typeof WEBHOOK_EVENT_TYPES[number]

export function isWebhookEventType(value: string): value is WebhookEventType {
  return (WEBHOOK_EVENT_TYPES as readonly string[]).includes(value)
}

const WEBHOOK_DELIVERY_TIMEOUT_MS = 20000
// Claim lease stored on `next_retry_at` while an attempt is in flight: covers
// the 20s outbound HTTP timeout plus DNS and DB persistence headroom, while
// remaining well below the webhook_delivery pgmq visibility timeout (120s).
export const WEBHOOK_CLAIM_LEASE_SECONDS = 30
const WEBHOOK_RESPONSE_BODY_LIMIT_BYTES = 10000
const WEBHOOK_MAX_RETRY_AFTER_SECONDS = 2 * 60 * 60
// HARD RULE: same ceiling as MAX_QUEUE_READS — never more than 5 delivery attempts.
export const WEBHOOK_MAX_ATTEMPTS = 5

export function getEffectiveWebhookMaxAttempts(maxAttempts: number | null | undefined): number {
  return Math.min(maxAttempts || WEBHOOK_MAX_ATTEMPTS, WEBHOOK_MAX_ATTEMPTS)
}
const WEBHOOK_RETRY_THROTTLE_STATUSES = new Set([429, 502, 504])
// Delays for retries after attempts 1..4 (5th attempt is terminal). Every value
// must stay <= WEBHOOK_MAX_RETRY_AFTER_SECONDS.
const WEBHOOK_RETRY_DELAYS_SECONDS = [
  5,
  5 * 60,
  30 * 60,
  2 * 60 * 60,
]

interface WebhookLogUrlMetadata {
  valid: boolean
  protocol?: string
  hostnameLength?: number
  pathSegmentCount?: number
  hasQuery?: boolean
  hasCredentials?: boolean
}

export function getWebhookLogUrlMetadata(urlString: string): WebhookLogUrlMetadata {
  try {
    const parsedUrl = new URL(urlString)
    return {
      valid: true,
      protocol: parsedUrl.protocol.replace(/:$/, ''),
      hostnameLength: parsedUrl.hostname.length,
      pathSegmentCount: parsedUrl.pathname.split('/').filter(Boolean).length,
      hasQuery: parsedUrl.search.length > 0,
      hasCredentials: Boolean(parsedUrl.username || parsedUrl.password),
    }
  }
  catch {
    return { valid: false }
  }
}

function allowLocalWebhookUrls(c: Context): boolean {
  return getEnv(c, 'CAPGO_ALLOW_LOCAL_WEBHOOK_URLS') === 'true'
}

const WEBHOOK_URL_VALIDATION_MESSAGES = {
  invalidUrl: 'Webhook URL is invalid',
  publicHost: 'Webhook URL must point to a public host',
  ipLiteral: 'Webhook URL must use a hostname, not an IP address',
  https: 'Webhook URL must use HTTPS',
  dnsResolution: 'Webhook URL host could not be resolved',
}

export function getWebhookUrlValidationError(c: Context, urlString: string): string | null {
  return getPublicUrlSyntaxValidationError(urlString, {
    allowLocalUrls: allowLocalWebhookUrls(c),
    messages: WEBHOOK_URL_VALIDATION_MESSAGES,
  })
}

export async function getWebhookPublicUrlValidationError(c: Context, urlString: string): Promise<string | null> {
  return await getPublicHostnameValidationError(urlString, {
    allowLocalUrls: allowLocalWebhookUrls(c),
    // Do not fail customer webhooks when DNS preflight is unavailable; block only explicit private answers.
    requireDnsResolution: false,
    messages: WEBHOOK_URL_VALIDATION_MESSAGES,
  })
}

/**
 * Build a webhook payload from audit log data
 */
export function buildWebhookPayload(auditLogData: AuditLogData): WebhookPayload {
  const eventType = `${auditLogData.table_name}.${auditLogData.operation}`
  return {
    type: eventType,
    event: eventType,
    event_id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    org_id: auditLogData.org_id,
    data: {
      table: auditLogData.table_name,
      operation: auditLogData.operation,
      record_id: auditLogData.record_id,
      old_record: auditLogData.old_record,
      new_record: auditLogData.new_record,
      changed_fields: auditLogData.changed_fields,
      actor_type: auditLogData.actor_type ?? (auditLogData.user_id ? 'user' : 'unknown'),
      actor_user_id: auditLogData.actor_user_id ?? auditLogData.user_id,
      actor_user_email: auditLogData.actor_user_email ?? null,
      actor_apikey_id: auditLogData.actor_apikey_id ?? null,
      actor_apikey_name: auditLogData.actor_apikey_name ?? null,
    },
  }
}

/**
 * Find all enabled webhooks for an organization that subscribe to a specific event
 */
export async function findWebhooksForEvent(
  c: Context,
  orgId: string,
  tableName: string,
) {
  try {
    return (await withAdminPg(c, pg => consoleWebhooksForEvent(orgId, tableName).run(pg))) as WebhookRow[]
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Error finding webhooks', error: serializeError(error) })
    return []
  }
}

/**
 * Create a webhook delivery record
 */
export async function createDeliveryRecord(
  c: Context,
  webhookId: string,
  orgId: string,
  auditLogId: number | null,
  eventType: string,
  payload: WebhookDeliveryPayload,
  deliveryVersion: WebhookDeliveryVersion = 'legacy',
) {
  const requestPayload = buildWebhookDeliveryPayload(payload, deliveryVersion)

  try {
    const delivery = await withAdminPg(c, pg => insertWebhookDelivery.run(pg, {
      webhookId,
      orgId,
      auditLogId,
      eventType,
      requestPayload: requestPayload as unknown as JsonInput,
      deliveryVersion,
    }))
    return delivery ? mapWebhookDeliveryRow(delivery) : null
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Error creating delivery record', error: serializeError(error) })
    return null
  }
}

const WEBHOOK_SECRET_CACHE_MAX = 16
const legacyWebhookSecretCache = new Map<string, Buffer>()
const standardWebhookSecretCache = new Map<string, Buffer>()

function getLegacyWebhookSecretKey(secret: string): Buffer {
  return getOrSetBoundedCache(legacyWebhookSecretCache, secret, WEBHOOK_SECRET_CACHE_MAX, () => Buffer.from(secret, 'utf8'))
}

/**
 * Generate the legacy Capgo HMAC-SHA256 signature for webhook payload
 * The signature format is: v1={timestamp}.{hmac}
 * This allows receivers to verify the request came from Capgo
 */
export async function generateWebhookSignature(
  secret: string,
  timestamp: string,
  payload: string,
): Promise<string> {
  const hexSignature = createHmac('sha256', getLegacyWebhookSecretKey(secret))
    .update(`${timestamp}.${payload}`, 'utf8')
    .digest('hex')

  return `v1=${timestamp}.${hexSignature}`
}

function decodeSerializedWebhookSecret(secret: string): Buffer {
  return getOrSetBoundedCache(standardWebhookSecretCache, secret, WEBHOOK_SECRET_CACHE_MAX, () => {
    if (secret.startsWith('whsec_')) {
      const raw = secret.slice('whsec_'.length).replace(/[\t\n\f\r ]+/g, '')
      if (raw.length % 4 !== 1 && /^[A-Za-z0-9+/]*={0,2}$/.test(raw) && (!raw.includes('=') || raw.length % 4 === 0)) {
        const decoded = Buffer.from(raw, 'base64')
        // Standard Webhooks symmetric keys are 24-64 random bytes. Existing Capgo
        // whsec hex strings decode to 24 bytes, so they can verify through standard
        // libraries without rotating customer secrets.
        if (decoded.byteLength >= 24 && decoded.byteLength <= 64)
          return decoded
      }
    }

    return Buffer.from(secret, 'utf8')
  })
}

/**
 * Generate a Standard Webhooks HMAC-SHA256 signature.
 * The signed content is webhook-id.webhook-timestamp.payload.
 */
export async function generateStandardWebhookSignature(
  secret: string,
  messageId: string,
  timestamp: string,
  payload: string,
): Promise<string> {
  const signature = createHmac('sha256', decodeSerializedWebhookSecret(secret))
    .update(`${messageId}.${timestamp}.${payload}`, 'utf8')
    .digest('base64')

  return `v1,${signature}`
}

export function parseRetryAfterSeconds(retryAfter: string | null | undefined, now = new Date()): number | null {
  if (!retryAfter)
    return null

  const trimmed = retryAfter.trim()
  if (!trimmed)
    return null

  if (/^\d+$/.test(trimmed))
    return Math.min(Number.parseInt(trimmed, 10), WEBHOOK_MAX_RETRY_AFTER_SECONDS)

  const retryDate = new Date(trimmed)
  const retryAt = retryDate.getTime()
  if (Number.isNaN(retryAt))
    return null

  const seconds = Math.ceil((retryAt - now.getTime()) / 1000)
  if (seconds <= 0)
    return null

  return Math.min(seconds, WEBHOOK_MAX_RETRY_AFTER_SECONDS)
}

function getWebhookRetryRandomValue(): number {
  const randomBytes = new Uint32Array(1)
  crypto.getRandomValues(randomBytes)
  return randomBytes[0] / 0x100000000
}

export function getWebhookRetryDelaySeconds(
  attemptCount: number,
  retryAfter: string | null | undefined,
  status: number | null | undefined,
  randomValue = getWebhookRetryRandomValue(),
): number {
  const retryIndex = Math.max(0, Math.min(attemptCount - 1, WEBHOOK_RETRY_DELAYS_SECONDS.length - 1))
  let delaySeconds = WEBHOOK_RETRY_DELAYS_SECONDS[retryIndex]

  if (status && WEBHOOK_RETRY_THROTTLE_STATUSES.has(status))
    delaySeconds = Math.max(delaySeconds, 5 * 60)

  const retryAfterSeconds = parseRetryAfterSeconds(retryAfter)
  if (retryAfterSeconds !== null)
    delaySeconds = Math.max(delaySeconds, retryAfterSeconds)

  const minimumDelaySeconds = delaySeconds
  const jitterRange = Math.max(1, Math.ceil(delaySeconds * 0.1))
  const jitter = Math.floor(randomValue * (jitterRange * 2 + 1)) - jitterRange

  return Math.max(
    minimumDelaySeconds,
    Math.min(WEBHOOK_MAX_RETRY_AFTER_SECONDS, delaySeconds + jitter),
  )
}

async function readWebhookResponsePreview(response: Response, maxBytes: number): Promise<string> {
  const reader = response.body?.getReader()
  if (!reader)
    return ''

  const decoder = new TextDecoder()
  let preview = ''
  let receivedBytes = 0
  let shouldCancel = true

  try {
    while (receivedBytes < maxBytes) {
      const { done, value } = await reader.read()
      if (done) {
        shouldCancel = false
        break
      }

      if (!value)
        continue

      const remainingBytes = maxBytes - receivedBytes
      const chunk = value.byteLength > remainingBytes
        ? value.subarray(0, remainingBytes)
        : value

      receivedBytes += chunk.byteLength
      preview += decoder.decode(chunk, { stream: true })

      if (chunk.byteLength < value.byteLength)
        break
    }

    preview += decoder.decode()
    return sanitizePostgresText(preview)
  }
  finally {
    if (shouldCancel)
      await reader.cancel().catch(() => undefined)
  }
}

function insufficientLeaseTime(deadline: string): boolean {
  const remainingMs = Date.parse(deadline) - Date.now()
  return !Number.isFinite(remainingMs) || remainingMs < WEBHOOK_DELIVERY_TIMEOUT_MS + 5000
}

/**
 * Deliver a webhook to the user's endpoint
 */
export async function deliverWebhook(
  c: Context,
  deliveryId: string,
  url: string,
  payload: WebhookDeliveryPayload,
  secret: string,
  deliveryVersion: WebhookDeliveryVersion = 'legacy',
  options: { mcpSubscriptionId?: string, leaseDeadline?: string } = {},
): Promise<{ success: boolean, status?: number, body?: string, duration?: number, retryAfter?: string | null, leaseSkipped?: true }> {
  const { mcpSubscriptionId, leaseDeadline } = options
  const startTime = Date.now()
  const urlInfo = getWebhookLogUrlMetadata(url)

  const urlValidationError = await getWebhookPublicUrlValidationError(c, url)
  if (urlValidationError) {
    const duration = Date.now() - startTime
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Webhook delivery blocked by URL validation',
      deliveryId,
      urlInfo,
      error: urlValidationError,
      duration,
    })

    return {
      success: false,
      body: `Error: ${urlValidationError}`,
      duration,
    }
  }

  const deliveryPayload = buildWebhookDeliveryPayload(payload, deliveryVersion)
  const payloadString = JSON.stringify(deliveryPayload)
  const timestamp = Math.floor(Date.now() / 1000).toString()
  const mcpEnvelope = deliveryPayload as { eventId?: string, name?: string }
  const isMcpDelivery = Boolean(mcpSubscriptionId && mcpEnvelope.eventId && mcpEnvelope.name)
  const eventId = isMcpDelivery ? String(mcpEnvelope.eventId) : getWebhookPayloadEventId(deliveryPayload)
  const event = isMcpDelivery ? String(mcpEnvelope.name) : getWebhookPayloadEvent(deliveryPayload)

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': isMcpDelivery ? 'Capgo-MCP-Events/1.0' : 'Capgo-Webhook/1.0',
  }

  if (!isMcpDelivery) {
    const legacySignature = await generateWebhookSignature(secret, timestamp, payloadString)
    headers['X-Capgo-Event'] = event
    headers['X-Capgo-Event-ID'] = eventId
    headers['X-Capgo-Timestamp'] = timestamp
    headers['X-Capgo-Signature'] = legacySignature
  }

  if (deliveryVersion === 'standard' || isMcpDelivery) {
    const standardSignature = await generateStandardWebhookSignature(secret, eventId, timestamp, payloadString)
    headers['webhook-id'] = eventId
    headers['webhook-timestamp'] = timestamp
    headers['webhook-signature'] = standardSignature
  }

  if (isMcpDelivery && mcpSubscriptionId)
    headers['X-MCP-Subscription-Id'] = mcpSubscriptionId

  try {
    // Commit, DNS and signing can consume the lease even after lock acquisition.
    // Leave five seconds for reconnecting and persisting the result.
    if (leaseDeadline !== undefined && insufficientLeaseTime(leaseDeadline))
      return { success: false, leaseSkipped: true, body: 'Insufficient webhook lease time before dispatch', duration: Date.now() - startTime }

    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), WEBHOOK_DELIVERY_TIMEOUT_MS)

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: payloadString,
        redirect: 'manual',
        signal: controller.signal,
      })

      const responseBody = await readWebhookResponsePreview(response, WEBHOOK_RESPONSE_BODY_LIMIT_BYTES)
      const duration = Date.now() - startTime
      const retryAfter = response.headers.get('retry-after')

      cloudlog({
        requestId: c.get('requestId'),
        message: 'Webhook delivery attempt',
        deliveryId,
        urlInfo,
        status: response.status,
        success: response.ok,
        duration,
      })

      return {
        success: response.ok,
        status: response.status,
        body: responseBody,
        duration,
        retryAfter,
      }
    }
    finally {
      clearTimeout(timeoutId)
    }
  }
  catch (error) {
    const duration = Date.now() - startTime
    const errorMessage = error instanceof Error ? error.message : String(error)

    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Webhook delivery failed',
      deliveryId,
      urlInfo,
      error: errorMessage,
      duration,
    })

    return {
      success: false,
      body: 'Error: Webhook delivery failed',
      duration,
    }
  }
}

/**
 * Update delivery record with result
 */
export async function updateDeliveryResult(
  c: Context,
  deliveryId: string,
  success: boolean,
  responseStatus: number | null,
  responseBody: string | null,
  duration: number,
): Promise<void> {
  await updateOrLog(
    c,
    'Error updating delivery result',
    pg => updateWebhookDeliveryResult.run(pg, {
      deliveryId,
      status: success ? 'success' : 'failed',
      responseStatus,
      responseBody: responseBody === null ? null : sanitizePostgresText(responseBody),
      completedAt: new Date().toISOString(),
      durationMs: duration,
    }),
  )
}

export interface PreparedWebhookInfo {
  id: string
  org_id: string
  name: string
  url: string
  secret: string
  delivery_version: string
  source: 'console' | 'mcp'
  orgs: { management_email: string }
}

export type PreparedWebhookDeliveryAttempt
  = | { kind: 'delivery_not_found' }
    | { kind: 'already_succeeded' }
    | { kind: 'reconciled_stranded', webhook: PreparedWebhookInfo, attemptCount: number }
    | { kind: 'in_flight' }
    | { kind: 'retry_scheduled', attemptCount: number, retryDelaySeconds: number }
    | { kind: 'not_claimable' }
    | { kind: 'webhook_not_found' }
    | {
        kind: 'ready'
        delivery: {
          status: string
          max_attempts: number
          delivery_version: string
        }
        webhook: PreparedWebhookInfo
        attemptCount: number
        leaseDeadline: string
      }

// Recovery messages can only close the original lease. Manual retries reuse
// attempt numbers, so never claim or dispatch when the deadline is missing.
async function expireInterruptedClaim(
  pg: PgClient,
  webhook: PreparedWebhookInfo,
  deliveryId: string,
  attemptCount: number,
  leaseDeadline?: string,
): Promise<PreparedWebhookDeliveryAttempt> {
  if (!leaseDeadline)
    return { kind: 'not_claimable' }
  const expired = await expireWebhookDeliveryClaim.run(pg, { leaseDeadline, deliveryId, webhookId: webhook.id, attemptCount })
  return expired
    ? { kind: 'reconciled_stranded', webhook, attemptCount: expired.attempt_count }
    : { kind: 'not_claimable' }
}

/**
 * Pre-HTTP step for webhook delivery (1 PG connection, closed and ended before
 * outbound HTTP): loads delivery + webhook + org management_email, skips
 * already-succeeded deliveries, and atomically claims a pending, due delivery
 * below the effective attempt cap (`attempt_count < LEAST(COALESCE(NULLIF(max_attempts, 0), 5), 5)`
 * and `next_retry_at IS NULL OR next_retry_at <= now()`), clearing
 * `completed_at` and setting a claim lease on `next_retry_at`.
 * If the claim matches 0 rows, exhaustively partitions pending rows on a single
 * statement timestamp: reconciles exhausted pending rows once completed or lease-expired,
 * retries the guarded claim once if the row became due between statements (returning
 * `in_flight` if a concurrent worker claimed it in between), reports `in_flight` for a
 * live claim lease, or reports `retry_scheduled` when a delayed retry is still future.
 */
export async function prepareWebhookDeliveryAttempt(
  c: Context,
  deliveryId: string,
  webhookId: string,
  options?: {
    allowLegacyFailedRetry?: boolean
    forAttempt?: number
    expireAttempt?: number
    leaseDeadline?: string
    finalRead?: Pick<WebhookDeliveryPayload, 'event' | 'event_id'>
  },
): Promise<PreparedWebhookDeliveryAttempt> {
  const finalRead = options?.finalRead
  const messageId = c.req.header('x-capgo-queue-name') === 'webhook_delivery'
    ? c.req.header('x-capgo-queue-msg-id')
    : undefined
  // Legacy result writes always recorded a duration (including zero). Expiry
  // clears it so an untagged duplicate cannot reopen an interrupted delivery.
  const allowLegacyFailedRetry = options?.allowLegacyFailedRetry === true
  return withDirectEndedAdminPg(c, async (pg) => {
    const row = await getWebhookDeliveryContext.run(pg, { deliveryId, webhookId })
    if (!row)
      return { kind: 'delivery_not_found' }
    if (row.status === 'success')
      return { kind: 'already_succeeded' }
    if (!row.webhook_id)
      return { kind: 'webhook_not_found' }

    const webhook: PreparedWebhookInfo = {
      id: row.webhook_id,
      org_id: row.webhook_org_id!,
      name: row.webhook_name!,
      url: row.webhook_url!,
      secret: row.webhook_secret!,
      delivery_version: row.webhook_delivery_version!,
      source: row.webhook_source ?? 'console',
      orgs: { management_email: row.org_management_email! },
    }
    if (options?.expireAttempt !== undefined)
      return expireInterruptedClaim(pg, webhook, deliveryId, options.expireAttempt, options.leaseDeadline)

    const readyAttempt = (claim: { attempt_count: number, lease_deadline: string | null }): PreparedWebhookDeliveryAttempt => {
      if (!claim.lease_deadline)
        throw new Error('Missing webhook claim deadline')
      return {
        kind: 'ready',
        delivery: {
          status: row.status,
          max_attempts: row.max_attempts,
          delivery_version: row.delivery_delivery_version,
        },
        webhook,
        attemptCount: claim.attempt_count,
        leaseDeadline: claim.lease_deadline,
      }
    }

    const queueExpiry = async (tx: PgQueryClient | PgClient, attempt: number, deadline: string | null) => {
      if (!finalRead)
        return
      if (!deadline)
        throw new Error('Missing webhook claim deadline')
      // No target URL or customer data. Older workers cannot mistake
      // this maintenance message for another outbound delivery.
      await queueWebhookExpiry.run(tx, {
        queueName: 'webhook_delivery',
        message: {
          function_name: 'webhook_delivery',
          function_type: 'cloudflare',
          payload: {
            delivery_id: deliveryId,
            webhook_id: webhookId,
            expire_attempt: attempt,
            // Round-trip Postgres text without losing microseconds to JS Date.
            lease_deadline: deadline,
            payload: { event: finalRead.event, event_id: finalRead.event_id },
          },
        },
        delaySeconds: WEBHOOK_CLAIM_LEASE_SECONDS + 1,
      })
    }

    const claim = () => {
      // A completed attempt requires the exact next tag. An expired unfinished
      // lease can still be recovered by redelivery of its original message.
      const params = { deliveryId, messageId, claimLeaseSeconds: WEBHOOK_CLAIM_LEASE_SECONDS, allowLegacyFailedRetry, forAttempt: options?.forAttempt }
      if (!finalRead)
        return incrementWebhookDeliveryAttemptCount.run(pg, params)

      // The next queue read archives the source without dispatch. Persist a
      // delayed expiry check in the same transaction as the last-read claim.
      return withPgTransaction(pg, async (tx) => {
        const claimed = await incrementWebhookDeliveryAttemptCount.run(tx, params)
        if (claimed)
          await queueExpiry(tx, claimed.attempt_count, claimed.lease_deadline)
        return claimed
      })
    }

    const incremented = await claim()
    if (incremented)
      return readyAttempt(incremented)

    const effectiveMaxAttempts = getEffectiveWebhookMaxAttempts(row.max_attempts)
    const reconcile = () => reconcileStrandedWebhookDelivery.run(pg, {
      deliveryId,
      effectiveMaxAttempts,
      forAttempt: options?.forAttempt,
      maxRetryDelaySeconds: WEBHOOK_MAX_RETRY_AFTER_SECONDS,
      messageId: finalRead ? messageId : undefined,
    })
    let reconciliation = await reconcile()
    if (reconciliation?.is_claimable_now) {
      const retried = await claim()
      if (retried)
        return readyAttempt(retried)
      if (!finalRead)
        return { kind: 'in_flight' }
      // A competing worker may have claimed the row at the due boundary.
      reconciliation = await reconcile()
    }
    if (reconciliation?.reconciled) {
      return {
        kind: 'reconciled_stranded',
        webhook,
        attemptCount: reconciliation.attempt_count,
      }
    }
    if (reconciliation?.in_flight) {
      if (reconciliation.owns_claim)
        await queueExpiry(pg, reconciliation.attempt_count, reconciliation.lease_deadline)
      return { kind: 'in_flight' }
    }
    if (reconciliation?.retry_scheduled) {
      const rawDelay = reconciliation.retry_delay_seconds ?? 1
      const retryDelaySeconds = Math.max(1, Math.min(WEBHOOK_MAX_RETRY_AFTER_SECONDS, Math.ceil(rawDelay)))
      return {
        kind: 'retry_scheduled',
        attemptCount: reconciliation.attempt_count,
        retryDelaySeconds,
      }
    }
    return { kind: 'not_claimable' }
  })
}

export type WebhookDeliveryPostHttpOutcome
  = | { kind: 'success' }
    | { kind: 'not_dispatched' }
    | {
        kind: 'retry'
        retryDelaySeconds: number
        webhookId: string
        url: string
        payload: WebhookDeliveryPayload
      }
    | {
        kind: 'disable'
        webhookId: string
      }

export type CompleteWebhookDeliveryResult = 'applied' | 'stale'

export interface CompleteWebhookDeliveryInput {
  deliveryId: string
  attemptCount: number
  leaseDeadline: string
  responseStatus: number | null
  responseBody: string | null
  durationMs: number
  outcome: WebhookDeliveryPostHttpOutcome
}

const POST_HTTP_DB_RETRY_DELAY_MS = 100

function isRetryablePostHttpDbError(error: unknown): boolean {
  return isFreshPgClientRetryError(error) || readPgErrorCode(error) === '40001'
}

async function withPostHttpAdminPgRetry<T>(
  c: Context,
  run: (pg: PgClient, isRetry: boolean) => Promise<T>,
): Promise<T> {
  let firstPg: PgClient | undefined
  let closed = false
  try {
    firstPg = await getPgClient(c)
    return await run(firstPg, false)
  }
  catch (error) {
    if (!isRetryablePostHttpDbError(error))
      throw error
    if (firstPg) {
      closed = true
      await closeClientNow(c, firstPg).catch(() => undefined)
    }
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Transient DB error persisting webhook delivery outcome, retrying once',
      error: serializeError(error),
    })
    await new Promise(resolve => setTimeout(resolve, POST_HTTP_DB_RETRY_DELAY_MS))
    return await withAdminPg(c, pg => run(pg, true))
  }
  finally {
    if (firstPg && !closed)
      closeClient(c, firstPg)
  }
}

export interface WebhookDeliveryQueueMetadata {
  for_attempt?: number
  rescheduled?: boolean
}

function buildWebhookDeliveryQueueMessage(
  deliveryId: string,
  webhookId: string,
  url: string,
  payload: WebhookDeliveryPayload,
  metadata?: WebhookDeliveryQueueMetadata,
) {
  return {
    function_name: 'webhook_delivery',
    function_type: 'cloudflare',
    payload: {
      delivery_id: deliveryId,
      webhook_id: webhookId,
      url,
      payload,
      ...(metadata?.for_attempt !== undefined ? { for_attempt: metadata.for_attempt } : {}),
      ...(metadata?.rescheduled !== undefined ? { rescheduled: metadata.rescheduled } : {}),
    },
  }
}

interface FinalizeDeliveryBaseParams {
  deliveryId: string
  attemptCount: number
  leaseDeadline: string
  responseStatus: number | null
  responseBody: string | null
  completedAt: string
  durationMs: number
}

type RetryFinalizeResult
  = | { mode: 'stale' }
    | { mode: 'recovered', nextRetryAt: string | null }
    | { mode: 'delayed' | 'immediate', nextRetryAt: string | null }

async function finalizeAndEnqueueRetry(
  pg: PgClient,
  baseParams: FinalizeDeliveryBaseParams,
  message: JsonInput,
  retryDelaySeconds: number,
  useDelay: boolean,
  isRetry: boolean,
  hooks?: { onDelayedSendError?: () => void, onRollback?: () => void },
): Promise<RetryFinalizeResult> {
  return withPgTransaction(pg, async (tx) => {
    const finalized = await finalizeWebhookDelivery.run(tx, {
      ...baseParams,
      status: 'pending',
      retryDelaySeconds: useDelay ? retryDelaySeconds : 0,
    })
    if (!finalized?.applied) {
      if (isRetry && finalized?.already_committed)
        return { mode: 'recovered' as const, nextRetryAt: finalized.next_retry_at }
      return { mode: 'stale' as const }
    }
    if (useDelay) {
      try {
        await queueWebhookDeliveryWithDelayQuery.run(tx, {
          queueName: 'webhook_delivery',
          message,
          delaySeconds: retryDelaySeconds,
        })
      }
      catch (error) {
        hooks?.onDelayedSendError?.()
        throw error
      }
      return { mode: 'delayed' as const, nextRetryAt: finalized.next_retry_at }
    }
    await queueWebhookDeliveryQuery.run(tx, {
      queueName: 'webhook_delivery',
      message,
    })
    return { mode: 'immediate' as const, nextRetryAt: finalized.next_retry_at }
  }, hooks?.onRollback ? { onRollback: hooks.onRollback } : undefined)
}

/**
 * Post-HTTP step for webhook delivery (1 PG connection on happy path, plus 1
 * short DB-only retry on transient PG errors without re-sending outbound HTTP):
 * writes the final webhook_deliveries state in one guarded UPDATE
 * matching the pending, unfinished attempt and its exact lease deadline
 * and, on the same connection/transaction, either enqueues the pgmq retry message or
 * disables the webhook endpoint (410 Gone / max attempts reached) only when the
 * guarded UPDATE matched. On a DB-only retry after a lost COMMIT ACK, matches
 * `(status, attempt_count, completed_at)` to distinguish a recovered commit from
 * a genuinely superseded attempt without repeating side effects.
 */
export async function completeWebhookDelivery(
  c: Context,
  input: CompleteWebhookDeliveryInput,
): Promise<CompleteWebhookDeliveryResult> {
  const completedAt = new Date().toISOString()
  const { deliveryId, attemptCount, responseStatus, durationMs, outcome } = input
  const responseBody = input.responseBody === null ? null : (sanitizePostgresText(input.responseBody) || null)
  const baseParams: FinalizeDeliveryBaseParams = {
    leaseDeadline: input.leaseDeadline,
    deliveryId,
    attemptCount,
    responseStatus,
    responseBody,
    completedAt,
    durationMs,
  }

  if (outcome.kind === 'success' || outcome.kind === 'not_dispatched') {
    try {
      const applied = await withPostHttpAdminPgRetry(c, async (pg, isRetry) => {
        const finalized = await finalizeWebhookDelivery.run(pg, {
          ...baseParams,
          status: outcome.kind === 'success' ? 'success' : 'failed',
          // No HTTP duration. Untagged legacy retries must not reopen this failure.
          durationMs: outcome.kind === 'success' ? durationMs : null,
          retryDelaySeconds: null,
        })
        return Boolean(finalized?.applied || (isRetry && finalized?.already_committed))
      })
      return applied ? 'applied' : 'stale'
    }
    catch (error) {
      cloudlogErr({ requestId: c.get('requestId'), message: 'Error updating delivery result', error: serializeError(error) })
      throw error
    }
  }

  if (outcome.kind === 'disable') {
    try {
      const applied = await withPostHttpAdminPgRetry(c, (pg, isRetry) => withPgTransaction(pg, async (tx) => {
        const finalized = await finalizeWebhookDelivery.run(tx, {
          ...baseParams,
          status: 'failed',
          retryDelaySeconds: null,
        })
        if (finalized?.applied) {
          await disableWebhookQuery.run(tx, { webhookId: outcome.webhookId })
          return true
        }
        return Boolean(isRetry && finalized?.already_committed)
      }))
      if (!applied)
        return 'stale'
    }
    catch (error) {
      cloudlogErr({ requestId: c.get('requestId'), message: 'Error finalizing failed webhook delivery', error: serializeError(error) })
      throw error
    }
    cloudlog({
      requestId: c.get('requestId'),
      message: 'Disabled webhook endpoint',
      webhookId: outcome.webhookId,
    })
    return 'applied'
  }

  const message = buildWebhookDeliveryQueueMessage(
    deliveryId,
    outcome.webhookId,
    outcome.url,
    outcome.payload,
    { for_attempt: attemptCount + 1 },
  ) as unknown as JsonInput

  try {
    const result = await withPostHttpAdminPgRetry(c, async (pg, isRetry) => {
      let delayedSendFailed = false
      let rollbackConfirmed = false
      try {
        // Single UPDATE + pgmq.send with delay in one transaction so Hyperdrive
        // never answers pgmq.send from its query cache, Postgres computes
        // next_retry_at from the same DB clock as pgmq.send's visibility
        // timestamp, and the delivery row never becomes pending without a
        // queued retry.
        return await finalizeAndEnqueueRetry(pg, baseParams, message, outcome.retryDelaySeconds, true, isRetry, {
          onDelayedSendError: () => {
            delayedSendFailed = true
          },
          onRollback: () => {
            rollbackConfirmed = true
          },
        })
      }
      catch (error) {
        // Only fall back to immediate send when delayed pgmq.send itself failed
        // AND the enclosing transaction was confirmed rolled back. On a lost
        // COMMIT ack or dropped connection, rethrow so withPostHttpAdminPgRetry
        // retries on a fresh connection where `completed_at IS NULL` guarantees
        // at-most-once retry enqueue.
        if (!delayedSendFailed || !rollbackConfirmed)
          throw error
        cloudlogErr({
          requestId: c.get('requestId'),
          message: 'Error queuing webhook delivery with delay, falling back to immediate',
          error: serializeError(error),
        })
        try {
          return await finalizeAndEnqueueRetry(pg, baseParams, message, 0, false, isRetry)
        }
        catch (fallbackError) {
          cloudlogErr({
            requestId: c.get('requestId'),
            message: 'Error in fallback queue',
            error: serializeError(fallbackError),
          })
          throw fallbackError
        }
      }
    })

    if (result.mode === 'stale')
      return 'stale'

    cloudlog({
      requestId: c.get('requestId'),
      message: 'Scheduled webhook retry',
      deliveryId,
      attemptCount,
      nextRetryAt: result.nextRetryAt,
      retryDelaySeconds: result.mode === 'immediate' ? 0 : outcome.retryDelaySeconds,
      responseStatus,
    })
    if (result.mode === 'delayed') {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'Queued webhook delivery with delay',
        deliveryId,
        webhookId: outcome.webhookId,
        delaySeconds: outcome.retryDelaySeconds,
      })
    }
    return 'applied'
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Error scheduling retry',
      error: serializeError(error),
    })
    throw error
  }
}

/**
 * Increment attempt count for a delivery
 */
export async function incrementAttemptCount(
  c: Context,
  deliveryId: string,
): Promise<number> {
  return withAdminPg(c, async (pg) => {
    const row = await incrementWebhookDeliveryAttemptCount.run(pg, {
      deliveryId,
      claimLeaseSeconds: WEBHOOK_CLAIM_LEASE_SECONDS,
      allowLegacyFailedRetry: false,
    })
    if (!row) {
      cloudlogErr({ requestId: c.get('requestId'), message: 'Error getting attempt count', error: serializeError(null) })
      return 0
    }
    return row.attempt_count
  }).catch((error: unknown) => {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Error getting attempt count', error: serializeError(error) })
    return 0
  })
}

/**
 * Schedule a retry for a failed delivery
 */
export async function scheduleRetry(
  c: Context,
  deliveryId: string,
  attemptCount: number,
  retryAfter?: string | null,
  responseStatus?: number | null,
): Promise<number> {
  const retryDelaySeconds = getWebhookRetryDelaySeconds(attemptCount, retryAfter, responseStatus)
  const nextRetryAt = new Date(Date.now() + retryDelaySeconds * 1000).toISOString()

  await updateOrLog(
    c,
    'Error scheduling retry',
    pg => scheduleWebhookDeliveryRetry.run(pg, { deliveryId, nextRetryAt }),
  )

  cloudlog({
    requestId: c.get('requestId'),
    message: 'Scheduled webhook retry',
    deliveryId,
    attemptCount,
    nextRetryAt,
    retryDelaySeconds,
    responseStatus,
  })

  return retryDelaySeconds
}

/**
 * Disable a webhook endpoint after an explicit receiver opt-out.
 */
export async function disableWebhook(
  c: Context,
  webhookId: string,
): Promise<void> {
  if (!await updateOrLog(c, 'Error disabling webhook', pg => disableWebhookQuery.run(pg, { webhookId })))
    return

  cloudlog({
    requestId: c.get('requestId'),
    message: 'Disabled webhook endpoint',
    webhookId,
  })
}

/**
 * Mark a delivery as permanently failed
 */
export async function markDeliveryFailed(
  c: Context,
  deliveryId: string,
): Promise<void> {
  await updateOrLog(
    c,
    'Error marking delivery failed',
    pg => markWebhookDeliveryFailed.run(pg, { deliveryId }),
  )
}

/**
 * Get a webhook by ID with org management_email
 */
export async function getWebhookById(
  c: Context,
  webhookId: string,
) {
  try {
    const row = await withAdminPg(c, pg => getWebhookWithOrgEmail.run(pg, { webhookId }))
    if (!row)
      throw Object.assign(new Error('JSON object requested, multiple (or no) rows returned'), { code: 'PGRST116' })
    return row as unknown as WebhookRow & { orgs: { management_email: string } }
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Error getting webhook', error: serializeError(error) })
    return null
  }
}

/**
 * Get a delivery by ID
 */
export async function getDeliveryById(
  c: Context,
  deliveryId: string,
) {
  try {
    const row = await withAdminPg(c, pg => getWebhookDeliveryById.run(pg, { deliveryId }))
    if (!row)
      throw Object.assign(new Error('JSON object requested, multiple (or no) rows returned'), { code: 'PGRST116' })
    return mapWebhookDeliveryRow(row)
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Error getting delivery', error: serializeError(error) })
    return null
  }
}

/**
 * Create a test webhook payload
 */
export function createTestPayload(orgId: string): WebhookPayload {
  return {
    type: 'test.ping',
    event: 'test.ping',
    event_id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    org_id: orgId,
    data: {
      table: 'test',
      operation: 'TEST',
      record_id: 'test-record-id',
      old_record: null,
      new_record: {
        message: 'This is a test webhook from Capgo',
        timestamp: new Date().toISOString(),
      },
      changed_fields: null,
    },
  }
}

/**
 * Queue a webhook delivery message for processing using direct SQL via pg client
 */
export async function queueWebhookDelivery(
  c: Context,
  deliveryId: string,
  webhookId: string,
  url: string,
  payload: WebhookDeliveryPayload,
): Promise<boolean> {
  const message = buildWebhookDeliveryQueueMessage(deliveryId, webhookId, url, payload)

  const db = await getPgClient(c)
  try {
    // In a transaction: Hyperdrive may answer a bare SELECT pgmq.send() from its
    // query cache, and the message would never be queued.
    await withPgTransaction(db, tx => queueWebhookDeliveryQuery.run(tx, {
      queueName: 'webhook_delivery',
      message: message as unknown as JsonInput,
    }))
    cloudlog({
      requestId: c.get('requestId'),
      message: 'Queued webhook delivery',
      deliveryId,
      webhookId,
    })
    return true
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Error queuing webhook delivery', error: serializeError(error) })
    return false
  }
  finally {
    closeClient(c, db)
  }
}

export interface WebhookDeliveryTarget {
  webhookId: string
  orgId: string
  url: string
}

/**
 * Creates one pending delivery per target with a single multi-row INSERT, then queues them all with
 * one pgmq.send_batch, both on one pg client. Returns the queued delivery rows ({ id, webhook_id }).
 * Both statements run in one transaction, so a queue failure rolls the rows back and is logged.
 */
export async function createAndQueueWebhookDeliveries(
  c: Context,
  targets: WebhookDeliveryTarget[],
  eventType: string,
  payload: WebhookDeliveryPayload,
  deliveryVersion: WebhookDeliveryVersion = 'legacy',
): Promise<{ id: string, webhook_id: string }[]> {
  if (targets.length === 0)
    return []
  const requestPayload = buildWebhookDeliveryPayload(payload, deliveryVersion)
  let pg: PgClient | undefined
  try {
    pg = await getPgClient(c)
    const urlByWebhook = new Map(targets.map(target => [target.webhookId, target.url]))
    // Insert and send_batch commit together: a failed send rolls the rows back instead of
    // leaving every target in the batch pending with no queue message.
    const deliveries = await withPgTransaction(pg, async (client) => {
      const inserted = await insertWebhookDeliveriesBatch.run(client, {
        eventType,
        requestPayload: requestPayload as unknown as JsonInput,
        deliveryVersion,
        webhookIds: targets.map(target => target.webhookId),
        orgIds: targets.map(target => target.orgId),
      })
      if (inserted.length === 0)
        return inserted
      const messages = inserted.map(delivery => buildWebhookDeliveryQueueMessage(
        delivery.id,
        delivery.webhook_id,
        urlByWebhook.get(delivery.webhook_id) ?? '',
        payload,
      ))
      await queueWebhookDeliveriesBatch.run(client, {
        queueName: 'webhook_delivery',
        messages: messages as unknown as JsonInput,
      })
      return inserted
    })
    if (deliveries.length > 0)
      cloudlog({ requestId: c.get('requestId'), message: 'Queued webhook deliveries', count: deliveries.length })
    return deliveries
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Error creating and queuing webhook deliveries', error: serializeError(error) })
    return []
  }
  finally {
    if (pg)
      closeClient(c, pg)
  }
}

/**
 * Queue a webhook delivery with delay (for retries or legacy rollout
 * rescheduling) using direct SQL via pg client. Throws on failure so callers
 * can fail the queue handler instead of silently dropping the delivery.
 */
export async function queueWebhookDeliveryWithDelay(
  c: Context,
  deliveryId: string,
  webhookId: string,
  url: string,
  payload: WebhookDeliveryPayload,
  delaySeconds: number,
  metadata?: WebhookDeliveryQueueMetadata,
): Promise<void> {
  const message = buildWebhookDeliveryQueueMessage(deliveryId, webhookId, url, payload, metadata)

  const queueName = 'webhook_delivery'
  const sourceId = Number(c.req.header('x-capgo-queue-msg-id'))
  const fromQueue = c.req.header('x-capgo-queue-name') === queueName
  await withAdminPg(c, pg => withPgTransaction(pg, async (tx) => {
    // Replace the source message atomically. A replay after a lost commit
    // acknowledgement finds no source row and cannot enqueue a second copy.
    if (fromQueue && metadata?.rescheduled) {
      if (!Number.isSafeInteger(sourceId) || sourceId <= 0)
        throw new Error('Invalid webhook queue message ID')
      const removed = await deletePgmqQueueMessages.run(tx, { queueName, msgIds: [sourceId] })
      if (!removed.length)
        return
    }
    await queueWebhookDeliveryWithDelayQuery.run(tx, {
      queueName,
      message: message as unknown as JsonInput,
      delaySeconds,
    })
  }))
  cloudlog({
    requestId: c.get('requestId'),
    message: 'Queued webhook delivery with delay',
    deliveryId,
    webhookId,
    delaySeconds,
  })
}
