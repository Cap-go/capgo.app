import type { ReyloRows } from '../reylo.generated.ts'
import type { Context } from 'hono'
import type { PgClient } from './pg.ts'
import type { Database } from './supabase.types.ts'
import { cloudlog, cloudlogErr, serializeError } from './logging.ts'
import { closeClient, getPgClient, withPgTransaction } from './pg.ts'
import { queryJson } from './pg_rls.ts'
import { getPublicHostnameValidationError, getPublicUrlSyntaxValidationError } from './publicUrl.ts'
import { getEnv } from './utils.ts'

type WebhookRow = Database['public']['Tables']['webhooks']['Row']
type WebhookDeliveryRow = Database['public']['Tables']['webhook_deliveries']['Row']

async function withAdminPg<T>(c: Context, run: (pg: PgClient) => Promise<T>): Promise<T> {
  const pg = await getPgClient(c)
  try {
    return await run(pg)
  }
  finally {
    closeClient(c, pg)
  }
}

// Runs an UPDATE whose failure the callers only log.
async function updateOrLog(c: Context, message: string, text: string, values: unknown[]): Promise<boolean> {
  try {
    await withAdminPg(c, pg => pg.query(text, values))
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
const WEBHOOK_RESPONSE_BODY_LIMIT_BYTES = 10000
const WEBHOOK_MAX_RETRY_AFTER_SECONDS = 2 * 60 * 60
// HARD RULE: same ceiling as MAX_QUEUE_READS — never more than 5 delivery attempts.
export const WEBHOOK_MAX_ATTEMPTS = 5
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
    return await withAdminPg(c, pg => queryJson<WebhookRow>(
      pg,
      `SELECT * FROM public.webhooks
       WHERE org_id = $1
         AND enabled = true
         AND COALESCE(source, 'console') = 'console'
         AND events @> ARRAY[$2]::text[]`,
      [orgId, tableName],
    ))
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
    const [delivery] = await withAdminPg(c, pg => queryJson<WebhookDeliveryRow>(
      pg,
      `INSERT INTO public.webhook_deliveries (webhook_id, org_id, audit_log_id, event_type, request_payload, delivery_version, status)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, 'pending')
       RETURNING *`,
      [webhookId, orgId, auditLogId, eventType, JSON.stringify(requestPayload), deliveryVersion],
    ))
    return delivery ?? null
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Error creating delivery record', error: serializeError(error) })
    return null
  }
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
  const signaturePayload = `${timestamp}.${payload}`

  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )

  const signature = await crypto.subtle.sign(
    'HMAC',
    key,
    encoder.encode(signaturePayload),
  )

  const hexSignature = Array.from(new Uint8Array(signature))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')

  return `v1=${timestamp}.${hexSignature}`
}

function base64Encode(bytes: ArrayBuffer): string {
  const byteArray = new Uint8Array(bytes)
  const binary = Array.from(byteArray, byte => String.fromCodePoint(byte)).join('')
  return btoa(binary)
}

function bytesToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

function decodeSerializedWebhookSecret(secret: string): ArrayBuffer {
  const encoder = new TextEncoder()
  if (!secret.startsWith('whsec_'))
    return bytesToArrayBuffer(encoder.encode(secret))

  try {
    const decoded = atob(secret.slice('whsec_'.length))
    const bytes = new Uint8Array(decoded.length)
    for (let i = 0; i < decoded.length; i++)
      bytes[i] = decoded.codePointAt(i) ?? 0

    // Standard Webhooks symmetric keys are 24-64 random bytes. Existing Capgo
    // whsec hex strings decode to 24 bytes, so they can verify through standard
    // libraries without rotating customer secrets.
    if (bytes.length >= 24 && bytes.length <= 64)
      return bytesToArrayBuffer(bytes)
  }
  catch {
    // Fall through to legacy raw-text signing for malformed historical secrets.
  }

  return bytesToArrayBuffer(encoder.encode(secret))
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
  const signaturePayload = `${messageId}.${timestamp}.${payload}`
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    decodeSerializedWebhookSecret(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )

  const signature = await crypto.subtle.sign(
    'HMAC',
    key,
    encoder.encode(signaturePayload),
  )

  return `v1,${base64Encode(signature)}`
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
    return preview
  }
  finally {
    if (shouldCancel)
      await reader.cancel().catch(() => undefined)
  }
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
  mcpSubscriptionId?: string,
): Promise<{ success: boolean, status?: number, body?: string, duration?: number, retryAfter?: string | null }> {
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
    'UPDATE public.webhook_deliveries SET status = $2, response_status = $3, response_body = $4, completed_at = $5, duration_ms = $6 WHERE id = $1',
    [deliveryId, success ? 'success' : 'failed', responseStatus, responseBody, new Date().toISOString(), duration],
  )
}

/**
 * Increment attempt count for a delivery
 */
export async function incrementAttemptCount(
  c: Context,
  deliveryId: string,
): Promise<number> {
  return withAdminPg(c, async (pg) => {
    let attemptCount: number | undefined
    let error: unknown = null
    try {
      attemptCount = (await pg.query<ReyloRows['incrementAttemptCount']>('SELECT attempt_count FROM public.webhook_deliveries WHERE id = $1', [deliveryId])).rows[0]?.attempt_count
    }
    catch (lookupError) {
      error = lookupError
    }
    if (attemptCount === undefined) {
      cloudlogErr({ requestId: c.get('requestId'), message: 'Error getting attempt count', error: serializeError(error) })
      return 0
    }

    const newCount = attemptCount + 1
    // As before, a failed write is not reported: the caller proceeds with the new count.
    await pg.query('UPDATE public.webhook_deliveries SET attempt_count = $2 WHERE id = $1', [deliveryId, newCount]).catch(() => {})
    return newCount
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
    'UPDATE public.webhook_deliveries SET next_retry_at = $2, status = \'pending\' WHERE id = $1',
    [deliveryId, nextRetryAt],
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
  if (!await updateOrLog(c, 'Error disabling webhook', 'UPDATE public.webhooks SET enabled = false WHERE id = $1', [webhookId]))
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
    'UPDATE public.webhook_deliveries SET status = \'failed\', next_retry_at = NULL WHERE id = $1',
    [deliveryId],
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
    const rows = await withAdminPg(c, pg => queryJson<WebhookRow & { orgs: { management_email: string } }>(
      pg,
      `SELECT w.*, pg_catalog.json_build_object('management_email', o.management_email) AS orgs
       FROM public.webhooks AS w
       INNER JOIN public.orgs AS o ON o.id = w.org_id
       WHERE w.id = $1`,
      [webhookId],
    ))
    if (rows.length !== 1)
      throw Object.assign(new Error('JSON object requested, multiple (or no) rows returned'), { code: 'PGRST116' })
    return rows[0]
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
    const rows = await withAdminPg(c, pg => queryJson<WebhookDeliveryRow>(pg, 'SELECT * FROM public.webhook_deliveries WHERE id = $1', [deliveryId]))
    if (rows.length !== 1)
      throw Object.assign(new Error('JSON object requested, multiple (or no) rows returned'), { code: 'PGRST116' })
    return rows[0]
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
  const message = {
    function_name: 'webhook_delivery',
    function_type: 'cloudflare',
    payload: {
      delivery_id: deliveryId,
      webhook_id: webhookId,
      url,
      payload,
    },
  }

  const db = await getPgClient(c)
  try {
    // In a transaction: Hyperdrive may answer a bare SELECT pgmq.send() from its
    // query cache, and the message would never be queued.
    await withPgTransaction(db, tx => tx.query<ReyloRows['queueWebhookDelivery']>(
      'SELECT pgmq.send($1, $2::jsonb)',
      ['webhook_delivery', JSON.stringify(message)],
    ))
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
      const inserted = await queryJson<{ id: string, webhook_id: string }>(
        client,
        `INSERT INTO public.webhook_deliveries (webhook_id, org_id, audit_log_id, event_type, request_payload, delivery_version, status)
         SELECT target.webhook_id, target.org_id, NULL, $3, $4::jsonb, $5, 'pending'
         FROM unnest($1::uuid[], $2::uuid[]) AS target(webhook_id, org_id)
         -- Skip subscriptions deleted since dispatch read them, so one deletion cannot fail
         -- the foreign key for the whole batch.
         JOIN public.webhooks AS webhook ON webhook.id = target.webhook_id
         RETURNING id, webhook_id`,
        [targets.map(target => target.webhookId), targets.map(target => target.orgId), eventType, JSON.stringify(requestPayload), deliveryVersion],
      )
      if (inserted.length === 0)
        return inserted
      const messages = inserted.map(delivery => ({
        function_name: 'webhook_delivery',
        function_type: 'cloudflare',
        payload: {
          delivery_id: delivery.id,
          webhook_id: delivery.webhook_id,
          url: urlByWebhook.get(delivery.webhook_id),
          payload,
        },
      }))
      await client.query(
        'SELECT pgmq.send_batch($1::text, ARRAY(SELECT jsonb_array_elements($2::jsonb)))',
        ['webhook_delivery', JSON.stringify(messages)],
      )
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
 * Queue a webhook delivery with delay (for retries) using direct SQL via pg client
 */
export async function queueWebhookDeliveryWithDelay(
  c: Context,
  deliveryId: string,
  webhookId: string,
  url: string,
  payload: WebhookDeliveryPayload,
  delaySeconds: number,
): Promise<void> {
  const message = {
    function_name: 'webhook_delivery',
    function_type: 'cloudflare',
    payload: {
      delivery_id: deliveryId,
      webhook_id: webhookId,
      url,
      payload,
    },
  }

  const db = await getPgClient(c)
  try {
    // pgmq.send with delay parameter, in a transaction so Hyperdrive never
    // answers it from its query cache without queuing the message.
    await withPgTransaction(db, tx => tx.query<ReyloRows['queueWebhookDeliveryWithDelay']>(
      'SELECT pgmq.send($1::text, $2::jsonb, $3::integer)',
      ['webhook_delivery', JSON.stringify(message), delaySeconds],
    ))
    cloudlog({
      requestId: c.get('requestId'),
      message: 'Queued webhook delivery with delay',
      deliveryId,
      webhookId,
      delaySeconds,
    })
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Error queuing webhook delivery with delay, falling back to immediate', error: serializeError(error) })
    // Fallback to regular queue without delay
    try {
      await withPgTransaction(db, tx => tx.query<ReyloRows['queueWebhookDeliveryWithDelay.2']>(
        'SELECT pgmq.send($1, $2::jsonb)',
        ['webhook_delivery', JSON.stringify(message)],
      ))
    }
    catch (fallbackError) {
      cloudlogErr({ requestId: c.get('requestId'), message: 'Error in fallback queue', error: serializeError(fallbackError) })
    }
  }
  finally {
    closeClient(c, db)
  }
}
