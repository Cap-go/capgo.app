import type { Context } from 'hono'
import {
  buildAlertFingerprint,
  formatAlertErrorFor500,
  sanitizeAlertText,
} from '../plugin_runtime/utils/alert_webhook.ts'
import { isPreprodEnv } from '../utils/discord.ts'
import { cloudlogErr } from '../utils/logging.ts'
import { getEnv } from '../utils/utils.ts'

const QUEUE_HEALTH_WEBHOOK_TIMEOUT_MS = 5000
const MAX_FINGERPRINT_QUEUES = 10
const MAX_SUMMARY_QUEUES = 10
const MAX_PAYLOAD_QUEUES = 20
const MAX_SUMMARY_LENGTH = 2500
const MAX_ERROR_MESSAGE_LENGTH = 1000
const MAX_ERROR_SUMMARY_LENGTH = 1200
const MAX_DELIVERY_ID_FINGERPRINT_LENGTH = 160
const MAX_DELIVERY_ID_PREFIX_LENGTH = 100

export const QUEUE_HEALTH_HUB_EVENT_TYPE = 'capgo.queue_health'
export const QUEUE_HEALTH_HUB_SUBSCRIBER_NAME = 't3-queue-health'
export const QUEUE_HEALTH_HUB_DELIVERY_WINDOW_MS = 30 * 60 * 1000

export interface QueueHealthWebhookQueueSummary {
  queue_name: string
  reasons: string[]
  reason_details: Record<string, string>
  queue_count: number
  never_read_count: number
  never_read_stale_count: number
  stuck_count: number
  max_read_ct: number | null
  oldest_message_age_seconds: number | null
  archive_count: number
  archive_stale_count: number
  archive_recent_count: number
  expected_interval_seconds: number | null
  never_read_stale_seconds: number
}

export interface QueueHealthWebhookPayload {
  source: 'capgo_queue_health'
  kind: 'queue_unhealthy' | 'queue_health_error'
  envName: string
  status: 503 | 500
  checkedAt: string
  requestId: string
  fingerprint: string
  unhealthyCount: number
  queueCount: number
  totalNeverReadStaleCount: number
  totalStuckCount: number
  maxQueueDepth: number
  maxArchiveRecentCount: number
  totalArchiveStaleCount: number
  summary: string
  errorMessage?: string
  unhealthyQueues: QueueHealthWebhookQueueSummary[]
}

export interface BuildQueueUnhealthyWebhookParams {
  envName: string
  checkedAt: string
  requestId: string
  queueCount: number
  maxQueueDepth: number
  maxArchiveRecentCount: number
  totalStuckCount: number
  totalNeverReadStaleCount: number
  totalArchiveStaleCount: number
  unhealthy: QueueHealthWebhookQueueSummary[]
}

export interface BuildQueueHealthErrorWebhookParams {
  envName: string
  checkedAt: string
  requestId: string
  error: unknown
  status?: 500 | 503
}

function sortedStrings(values: readonly string[]): string[] {
  return [...values].sort((a, b) => a.localeCompare(b))
}

function sortedQueues(queues: readonly QueueHealthWebhookQueueSummary[]): QueueHealthWebhookQueueSummary[] {
  return [...queues]
    .sort((a, b) => a.queue_name.localeCompare(b.queue_name))
    .map(queue => ({
      queue_name: queue.queue_name,
      reasons: sortedStrings(queue.reasons),
      reason_details: Object.fromEntries(
        Object.entries(queue.reason_details)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, value]) => [key, sanitizeAlertText(value)]),
      ),
      queue_count: queue.queue_count,
      never_read_count: queue.never_read_count,
      never_read_stale_count: queue.never_read_stale_count,
      stuck_count: queue.stuck_count,
      max_read_ct: queue.max_read_ct,
      oldest_message_age_seconds: queue.oldest_message_age_seconds,
      archive_count: queue.archive_count,
      archive_stale_count: queue.archive_stale_count,
      archive_recent_count: queue.archive_recent_count,
      expected_interval_seconds: queue.expected_interval_seconds,
      never_read_stale_seconds: queue.never_read_stale_seconds,
    }))
}

function formatQueueSummaryLine(queue: QueueHealthWebhookQueueSummary): string {
  const detailText = queue.reasons
    .map(reason => queue.reason_details[reason] ?? reason)
    .join('; ')
  return `${queue.queue_name} [${queue.reasons.join(', ')}]: ${detailText}`
}

function buildUnhealthySummary(queues: readonly QueueHealthWebhookQueueSummary[]): string {
  const lines = queues.slice(0, MAX_SUMMARY_QUEUES).map(formatQueueSummaryLine)
  const remaining = queues.length - MAX_SUMMARY_QUEUES
  if (remaining > 0)
    lines.push(`...and ${remaining} more`)
  return sanitizeAlertText(lines.join('\n')).slice(0, MAX_SUMMARY_LENGTH)
}

function buildUnhealthyFingerprint(envName: string, queues: readonly QueueHealthWebhookQueueSummary[]): string {
  const segments = queues
    .slice(0, MAX_FINGERPRINT_QUEUES)
    .map(queue => `${queue.queue_name}:${queue.reasons.join(',')}`)
  if (queues.length > MAX_FINGERPRINT_QUEUES)
    segments.push('+more')
  return buildAlertFingerprint(['queue_health', envName, ...segments])
}

export function buildQueueUnhealthyWebhookPayload(
  params: BuildQueueUnhealthyWebhookParams,
): QueueHealthWebhookPayload {
  const ordered = sortedQueues(params.unhealthy)
  return {
    source: 'capgo_queue_health',
    kind: 'queue_unhealthy',
    envName: params.envName,
    status: 503,
    checkedAt: params.checkedAt,
    requestId: params.requestId,
    fingerprint: buildUnhealthyFingerprint(params.envName, ordered),
    unhealthyCount: ordered.length,
    queueCount: params.queueCount,
    totalNeverReadStaleCount: params.totalNeverReadStaleCount,
    totalStuckCount: params.totalStuckCount,
    maxQueueDepth: params.maxQueueDepth,
    maxArchiveRecentCount: params.maxArchiveRecentCount,
    totalArchiveStaleCount: params.totalArchiveStaleCount,
    summary: buildUnhealthySummary(ordered),
    unhealthyQueues: ordered.slice(0, MAX_PAYLOAD_QUEUES),
  }
}

export function buildQueueHealthErrorWebhookPayload(
  params: BuildQueueHealthErrorWebhookParams,
): QueueHealthWebhookPayload {
  const formatted = formatAlertErrorFor500(params.error instanceof Error ? params.error : undefined)
  const errorMessage = formatted.errorMessage.slice(0, MAX_ERROR_MESSAGE_LENGTH)
  return {
    source: 'capgo_queue_health',
    kind: 'queue_health_error',
    envName: params.envName,
    status: params.status ?? 500,
    checkedAt: params.checkedAt,
    requestId: params.requestId,
    fingerprint: buildAlertFingerprint(['queue_health_error', params.envName, formatted.errorName, formatted.fingerprintSegment]),
    unhealthyCount: 0,
    queueCount: 0,
    totalNeverReadStaleCount: 0,
    totalStuckCount: 0,
    maxQueueDepth: 0,
    maxArchiveRecentCount: 0,
    totalArchiveStaleCount: 0,
    summary: sanitizeAlertText(`${formatted.errorName}: ${errorMessage}`).slice(0, MAX_ERROR_SUMMARY_LENGTH),
    errorMessage,
    unhealthyQueues: [],
  }
}

function parseAllowedWebhookUrl(rawUrl: string, requireHttps = false): URL | null {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol === 'https:')
      return parsed
    return !requireHttps && parsed.protocol === 'http:' ? parsed : null
  }
  catch {
    return null
  }
}

function isValidHttpHeaderValue(value: string): boolean {
  if (!value)
    return false
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? -1
    if (code < 0x20 || (code >= 0x7F && code <= 0x9F) || code > 0xFF)
      return false
  }
  return true
}

function isAsciiHeaderTokenSafe(value: string): boolean {
  if (!value)
    return false
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? -1
    if (code < 0x21 || code > 0x7E)
      return false
  }
  return true
}

function sanitizeAsciiTokenPrefix(value: string, maxLength: number): string {
  let result = ''
  for (const ch of value) {
    if (result.length >= maxLength)
      break
    const code = ch.codePointAt(0) ?? -1
    result += code >= 0x21 && code <= 0x7E ? ch : '_'
  }
  return result
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

export async function buildQueueHealthDeliveryId(
  payload: Pick<QueueHealthWebhookPayload, 'checkedAt' | 'fingerprint'>,
): Promise<string> {
  const parsedMs = Date.parse(payload.checkedAt)
  const windowBucket = Math.floor((Number.isFinite(parsedMs) ? parsedMs : Date.now()) / QUEUE_HEALTH_HUB_DELIVERY_WINDOW_MS)
  const compact = payload.fingerprint.length <= MAX_DELIVERY_ID_FINGERPRINT_LENGTH && isAsciiHeaderTokenSafe(payload.fingerprint)
    ? payload.fingerprint
    : `${sanitizeAsciiTokenPrefix(payload.fingerprint, MAX_DELIVERY_ID_PREFIX_LENGTH)}:${(await sha256Hex(payload.fingerprint)).slice(0, 16)}`
  return `capgo-queue-health:${compact}:${windowBucket}`
}

async function signQueueHealthPayload(body: string, secret: string): Promise<string> {
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(body))
  const hex = Array.from(new Uint8Array(signature), byte => byte.toString(16).padStart(2, '0')).join('')
  return `sha256=${hex}`
}

function shouldSkipWebhook(c: Context): boolean {
  return isPreprodEnv(c)
    || c.req.method !== 'GET'
    || c.req.query('notify') === 'false'
}

function hasQueuedSubscriber(responseText: string): boolean {
  if (!responseText)
    return false
  try {
    const parsed = JSON.parse(responseText) as { queued_subscribers?: unknown }
    return Boolean(
      parsed
      && typeof parsed === 'object'
      && Array.isArray(parsed.queued_subscribers)
      && parsed.queued_subscribers.includes(QUEUE_HEALTH_HUB_SUBSCRIBER_NAME),
    )
  }
  catch {
    return false
  }
}

async function sendQueueHealthToBotHub(
  c: Context,
  serialized: string,
  payload: QueueHealthWebhookPayload,
): Promise<{ ok: boolean, hubQueuedSubscriber: boolean }> {
  const rawUrl = getEnv(c, 'BOT_HUB_INGEST_URL').trim()
  const secret = getEnv(c, 'BOT_HUB_INGEST_SECRET').trim()
  if (!rawUrl && !secret)
    return { ok: false, hubQueuedSubscriber: false }
  if (!rawUrl || !secret) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Queue health bot-hub ingest is partially configured' })
    return { ok: false, hubQueuedSubscriber: false }
  }

  const parsedUrl = parseAllowedWebhookUrl(rawUrl, true)
  if (!parsedUrl) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Queue health bot-hub ingest URL is invalid' })
    return { ok: false, hubQueuedSubscriber: false }
  }

  const controller = new AbortController()
  let timeoutId: ReturnType<typeof setTimeout> | undefined
  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Event-Type': QUEUE_HEALTH_HUB_EVENT_TYPE,
      'X-Hub-Signature-256': await signQueueHealthPayload(serialized, secret),
      'X-Delivery-Id': await buildQueueHealthDeliveryId(payload),
    }

    timeoutId = setTimeout(() => controller.abort(), QUEUE_HEALTH_WEBHOOK_TIMEOUT_MS)
    const response = await fetch(parsedUrl.toString(), {
      method: 'POST',
      headers,
      body: serialized,
      redirect: 'manual',
      signal: controller.signal,
    })

    if (!response.ok) {
      await response.text().catch(() => '')
      cloudlogErr({ requestId: c.get('requestId'), message: 'Queue health bot-hub ingest failed', status: response.status })
      return { ok: false, hubQueuedSubscriber: false }
    }

    const text = await response.text().catch(() => '')
    return { ok: true, hubQueuedSubscriber: hasQueuedSubscriber(text) }
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Queue health bot-hub ingest error', error })
    return { ok: false, hubQueuedSubscriber: false }
  }
  finally {
    if (timeoutId !== undefined)
      clearTimeout(timeoutId)
  }
}

async function sendDirectQueueHealthWebhook(
  c: Context,
  serialized: string,
): Promise<boolean> {
  const rawWebhookUrl = getEnv(c, 'QUEUE_HEALTH_ALERT_WEBHOOK_URL').trim()
  const secret = getEnv(c, 'QUEUE_HEALTH_ALERT_WEBHOOK_SECRET').trim()
  if (!rawWebhookUrl && !secret)
    return false
  if (!rawWebhookUrl || !secret) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Queue health alert webhook is partially configured' })
    return false
  }

  const parsedUrl = parseAllowedWebhookUrl(rawWebhookUrl)
  if (!parsedUrl) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Queue health alert webhook URL is invalid' })
    return false
  }

  const controller = new AbortController()
  let timeoutId: ReturnType<typeof setTimeout> | undefined
  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Capgo-Queue-Health-Signature': await signQueueHealthPayload(serialized, secret),
    }
    if (parsedUrl.protocol === 'https:' && isValidHttpHeaderValue(secret))
      headers.Authorization = `Bearer ${secret}`

    timeoutId = setTimeout(() => controller.abort(), QUEUE_HEALTH_WEBHOOK_TIMEOUT_MS)
    const response = await fetch(parsedUrl.toString(), {
      method: 'POST',
      headers,
      body: serialized,
      redirect: 'manual',
      signal: controller.signal,
    })

    if (!response.ok) {
      await response.text().catch(() => '')
      cloudlogErr({ requestId: c.get('requestId'), message: 'Queue health alert webhook failed', status: response.status })
      return false
    }

    await response.body?.cancel().catch(() => undefined)
    return true
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Queue health alert webhook error', error })
    return false
  }
  finally {
    if (timeoutId !== undefined)
      clearTimeout(timeoutId)
  }
}

export async function sendQueueHealthAlertWebhook(
  c: Context,
  payload: QueueHealthWebhookPayload,
): Promise<boolean> {
  if (shouldSkipWebhook(c))
    return false

  const serialized = JSON.stringify(payload)
  const hubResult = await sendQueueHealthToBotHub(c, serialized, payload)
  if (hubResult.ok && hubResult.hubQueuedSubscriber)
    return true

  const directSent = await sendDirectQueueHealthWebhook(c, serialized)
  return directSent || hubResult.ok
}

export async function dispatchQueueHealthWebhook(
  c: Context,
  payload: QueueHealthWebhookPayload,
): Promise<void> {
  const work = sendQueueHealthAlertWebhook(c, payload)
  try {
    c.executionCtx.waitUntil(work)
  }
  catch {
    await work
  }
}
