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
  const remaining = queues.length - MAX_FINGERPRINT_QUEUES
  if (remaining > 0)
    segments.push(`+${remaining}_more`)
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
    status: 500,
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

function parseAllowedWebhookUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed : null
  }
  catch {
    return null
  }
}

function isValidHttpHeaderValue(value: string): boolean {
  if (!value)
    return false
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code < 0x20 || (code >= 0x7F && code <= 0x9F) || code > 0xFF)
      return false
  }
  return true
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

export async function sendQueueHealthAlertWebhook(
  c: Context,
  payload: QueueHealthWebhookPayload,
): Promise<boolean> {
  if (shouldSkipWebhook(c))
    return false

  const rawWebhookUrl = getEnv(c, 'QUEUE_HEALTH_ALERT_WEBHOOK_URL').trim()
  if (!rawWebhookUrl)
    return false

  const parsedUrl = parseAllowedWebhookUrl(rawWebhookUrl)
  if (!parsedUrl) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Queue health alert webhook URL is invalid' })
    return false
  }

  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), QUEUE_HEALTH_WEBHOOK_TIMEOUT_MS)
  try {
    const serialized = JSON.stringify(payload)
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    }
    const secret = getEnv(c, 'QUEUE_HEALTH_ALERT_WEBHOOK_SECRET').trim()
    if (secret) {
      headers['X-Capgo-Queue-Health-Signature'] = await signQueueHealthPayload(serialized, secret)
      if (parsedUrl.protocol === 'https:' && isValidHttpHeaderValue(secret))
        headers.Authorization = `Bearer ${secret}`
    }

    const response = await fetch(parsedUrl.toString(), {
      method: 'POST',
      headers,
      body: serialized,
      signal: controller.signal,
    })

    if (!response.ok) {
      await response.text().catch(() => {})
      cloudlogErr({ requestId: c.get('requestId'), message: 'Queue health alert webhook failed', status: response.status })
      return false
    }

    await response.body?.cancel().catch(() => {})
    return true
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Queue health alert webhook error', error })
    return false
  }
  finally {
    clearTimeout(timeoutId)
  }
}

export async function dispatchQueueHealthWebhook(
  c: Context,
  payload: QueueHealthWebhookPayload,
): Promise<void> {
  const work = sendQueueHealthAlertWebhook(c, payload).then(() => {})
  try {
    c.executionCtx.waitUntil(work)
  }
  catch {
    await work
  }
}
