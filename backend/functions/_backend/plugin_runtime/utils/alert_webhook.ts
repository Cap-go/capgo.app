import type { RESTPostAPIWebhookWithTokenJSONBody } from 'discord-api-types/v10'
import type { Context } from 'hono'
import { cloudlogErr } from './logging.ts'
import { drizzleErrorFingerprintSegment, readPgErrorCauseMessage, readPgErrorCode, readQuickErrorOriginalCause } from './pg_errors.ts'
import { getEnv } from './utils.ts'

export interface AlertAgentPayload {
  source: 'capgo_alert'
  kind: 'http_5xx' | 'alert'
  envName: string
  functionName: string
  timestamp: string
  requestId: string
  fingerprint: string
  errorName?: string
  errorMessage?: string
  status?: number
  method?: string
  url?: string
  stack?: string
  content?: string
  title?: string
  description?: string
  fields?: Array<{ name: string, value: string }>
}

export interface SendDiscordAlertOptions {
  notifyAgent?: boolean
  agentContext?: Partial<AlertAgentPayload>
}

const ALERT_AGENT_WEBHOOK_TIMEOUT_MS = 5000
const SECRET_PATH_SEGMENT = /(\/build\/credentials\/upload\/)[^/?#\s]+/g
const SENSITIVE_QUERY_KEYS = new Set([
  'access_token',
  'api_key',
  'apikey',
  'auth',
  'authorization',
  'capgkey',
  'code',
  'credential',
  'key',
  'password',
  'private_key',
  'refresh_token',
  'secret',
  'sig',
  'signature',
  't',
  'token',
])
const BEARER_OR_BASIC_SECRET = /\b(Bearer|Basic)\s+[a-z0-9._~+/-]+=*/gi
const JSON_SECRET_FIELD = /("(?:password|x-chatgpt-token|capgkey|x-api-key|secret|token|apikey|api_key|authorization|credential|private_key)"\s*:\s*)"[^"]*"/gi
const KV_SECRET_FIELD = /\b(password|x-chatgpt-token|capgkey|x-api-key|secret|token|apikey|api_key|authorization|credential|private_key)(\s*[:=]\s*)([^\s"',;&]+)/gi

export function redactAlertUrl(rawUrl: string): string {
  const pathRedacted = rawUrl.replace(SECRET_PATH_SEGMENT, '$1[redacted]')
  try {
    const parsed = new URL(pathRedacted)
    let changed = false
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) {
        parsed.searchParams.set(key, '[redacted]')
        changed = true
      }
    }
    return changed ? parsed.toString() : pathRedacted
  }
  catch {
    return pathRedacted
  }
}

export function sanitizeAlertText(value: string): string {
  return value
    .replace(SECRET_PATH_SEGMENT, '$1[redacted]')
    .replace(JSON_SECRET_FIELD, '$1"[redacted]"')
    .replace(BEARER_OR_BASIC_SECRET, '$1 [redacted]')
    .replace(KV_SECRET_FIELD, '$1$2[redacted]')
}

export function getAlertEnvironment(c: Context): string {
  return getEnv(c, 'ENVIRONMENT') || getEnv(c, 'ENV_NAME') || 'unknown'
}

function normalizeFingerprintSegment(value: string, maxLength = 120): string {
  return value
    .replace(/(internal error; reference)\s*=\s*\S+/gi, '$1')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ':uuid')
    .replace(/\b[0-9a-f]{16,}\b/gi, ':hex')
    .replace(/(?<!pg:)\b\d+\b/g, ':n')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength)
}

export function normalizedAlertUrlPath(rawUrl: string): string {
  try {
    return normalizeFingerprintSegment(new URL(rawUrl).pathname, 120)
  }
  catch {
    return normalizeFingerprintSegment(rawUrl.split('?')[0] ?? rawUrl, 120)
  }
}

export function buildAlertFingerprint(parts: Array<string | number | undefined>): string {
  return parts
    .filter((part): part is string | number => part !== undefined && part !== '')
    .map(part => normalizeFingerprintSegment(sanitizeAlertText(String(part)), 120))
    .join('|')
}

async function signAlertPayload(body: string, secret: string): Promise<string> {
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

function isAllowedAlertWebhookUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  }
  catch {
    return false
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

const DRIZZLE_ALERT_ERROR_NAMES = new Set(['DrizzleError', 'DrizzleQueryError', 'TransactionRollbackError'])
const SKIPPED_SAFE_ERROR_KEYS = new Set(['name', 'message', 'stack', 'params', 'cause', 'code'])

function stripDrizzleQueryParamsFromMessage(message: string): string {
  if (!message.includes('Failed query:'))
    return message
  const paramsIndex = message.lastIndexOf('\nparams:')
  if (paramsIndex === -1)
    return message
  return `${message.slice(0, paramsIndex)}\nparams: [redacted]`
}

function stripDrizzleQueryParamsFromStack(stack: string): string {
  if (!stack.includes('Failed query:'))
    return stack
  const paramsIndex = stack.indexOf('\nparams:')
  if (paramsIndex === -1)
    return stack
  const firstFrameIndex = stack.indexOf('\n    at ', paramsIndex)
  if (firstFrameIndex === -1)
    return `${stack.slice(0, paramsIndex)}\nparams: [redacted]`
  return `${stack.slice(0, paramsIndex)}\nparams: [redacted]${stack.slice(firstFrameIndex)}`
}

function buildErrorCauseSummary(error: unknown): { code?: string, causeMessage?: string, summary?: string } {
  const root = readQuickErrorOriginalCause(error) ?? error
  const code = readPgErrorCode(root)
  const causeMessage = typeof root === 'string'
    ? root.replace(/\s+/g, ' ').slice(0, 500)
    : readPgErrorCauseMessage(root)
  if (code && causeMessage)
    return { code, causeMessage, summary: `[pg:${code}] ${causeMessage}` }
  if (code)
    return { code, summary: `[pg:${code}]` }
  if (causeMessage)
    return { causeMessage, summary: causeMessage }
  return {}
}

function buildSafeErrorObject(
  error: Error | undefined,
  errorName: string,
  errorMessage: string,
  code?: string,
  causeSummary?: string,
): Record<string, unknown> {
  const safeObject: Record<string, unknown> = {
    name: errorName,
    message: errorMessage,
  }
  if (code)
    safeObject.code = code
  if (causeSummary)
    safeObject.cause = causeSummary
  if (!error || typeof error !== 'object')
    return safeObject

  for (const key of Object.getOwnPropertyNames(error)) {
    if (SKIPPED_SAFE_ERROR_KEYS.has(key))
      continue
    const value = (error as unknown as Record<string, unknown>)[key]
    if (typeof value === 'string')
      safeObject[key] = stripDrizzleQueryParamsFromMessage(value)
    else if (typeof value === 'number' || typeof value === 'boolean')
      safeObject[key] = value
  }
  return safeObject
}

export function formatAlertErrorFor500(error: Error | undefined): {
  errorName: string
  errorMessage: string
  errorStack: string
  fingerprintSegment: string
  serializedObject: string
} {
  const errorName = error?.name ?? 'Error'
  const baseMessage = stripDrizzleQueryParamsFromMessage(error?.message ?? 'Unknown error')
  const errorStack = sanitizeAlertText(stripDrizzleQueryParamsFromStack(error?.stack ?? 'No stack trace'))
  const isDrizzleError = DRIZZLE_ALERT_ERROR_NAMES.has(errorName)
  const hasCause = Boolean(error && typeof error === 'object' && 'cause' in error && (error as { cause?: unknown }).cause !== undefined)
  const { code, causeMessage, summary } = isDrizzleError || hasCause
    ? buildErrorCauseSummary(error)
    : {}
  const shouldAppendCause = Boolean(summary && !baseMessage.includes(summary) && (!causeMessage || baseMessage !== causeMessage))
  const errorMessage = sanitizeAlertText(shouldAppendCause ? `${baseMessage}\nCause: ${summary}` : baseMessage)
  const drizzleSegment = isDrizzleError ? drizzleErrorFingerprintSegment(error) : undefined
  const fingerprintSegment = isDrizzleError
    ? [drizzleSegment, causeMessage].filter(Boolean).join('|') || errorMessage
    : errorMessage
  const safeObject = buildSafeErrorObject(error, errorName, errorMessage, code, summary)

  return {
    errorName,
    errorMessage,
    errorStack,
    fingerprintSegment,
    serializedObject: sanitizeAlertText(JSON.stringify(safeObject, null, 2)),
  }
}

function sanitizeOptionalText(value: string | undefined): string | undefined {
  return value ? sanitizeAlertText(value) : undefined
}

function buildOptionalAgentDetails(
  agentContext: Partial<AlertAgentPayload> | undefined,
  sanitized: { content?: string, title?: string, description?: string },
  fields: Array<{ name: string, value: string }> | undefined,
): Partial<AlertAgentPayload> {
  const details: Partial<AlertAgentPayload> = {}
  const errorMessage = sanitizeOptionalText(agentContext?.errorMessage)
  const stack = sanitizeOptionalText(agentContext?.stack)
  const url = agentContext?.url ? redactAlertUrl(agentContext.url) : undefined

  if (agentContext?.errorName)
    details.errorName = agentContext.errorName
  if (errorMessage)
    details.errorMessage = errorMessage
  if (typeof agentContext?.status === 'number')
    details.status = agentContext.status
  if (agentContext?.method)
    details.method = agentContext.method
  if (url)
    details.url = url
  if (stack)
    details.stack = stack
  if (sanitized.content)
    details.content = sanitized.content
  if (sanitized.title)
    details.title = sanitized.title
  if (sanitized.description)
    details.description = sanitized.description
  if (agentContext?.kind !== 'http_5xx' && fields && fields.length > 0)
    details.fields = fields

  return details
}

export function buildAgentPayloadFromDiscord(
  c: Context,
  body: RESTPostAPIWebhookWithTokenJSONBody,
  agentContext?: Partial<AlertAgentPayload>,
): AlertAgentPayload {
  const envName = agentContext?.envName ?? getAlertEnvironment(c)
  const firstEmbed = body.embeds?.[0]
  const functionName = agentContext?.functionName ?? 'alert'
  const rawFields = agentContext?.fields ?? firstEmbed?.fields?.slice(0, 8)
  const fields = rawFields?.map(field => ({
    name: field.name,
    value: sanitizeAlertText(field.value).slice(0, 600),
  }))
  const sanitized = {
    content: sanitizeOptionalText(agentContext?.content ?? body.content),
    title: sanitizeOptionalText(agentContext?.title ?? firstEmbed?.title),
    description: sanitizeOptionalText(agentContext?.description ?? firstEmbed?.description),
  }
  const fallbackTitle = sanitized.title ?? (sanitized.content ? undefined : 'alert')
  const fingerprint = agentContext?.fingerprint
    ? sanitizeAlertText(agentContext.fingerprint)
    : buildAlertFingerprint(['alert', envName, functionName, sanitized.content, fallbackTitle])

  return {
    source: 'capgo_alert',
    kind: agentContext?.kind ?? 'alert',
    envName,
    functionName,
    timestamp: agentContext?.timestamp ?? new Date().toISOString(),
    requestId: agentContext?.requestId ?? c.get('requestId') ?? 'unknown',
    fingerprint,
    ...buildOptionalAgentDetails(agentContext, sanitized, fields),
  }
}

const BOT_HUB_URL = 'https://bot-hub.capgo.app/in/generic/'

async function queueHubAlert(c: Context, payload: AlertAgentPayload, secret: string): Promise<boolean> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ALERT_AGENT_WEBHOOK_TIMEOUT_MS)
  try {
    const body = JSON.stringify(payload)
    // Missing request IDs must not collapse unrelated occurrences in durable storage.
    const requestId = payload.requestId && payload.requestId !== 'unknown' ? payload.requestId : crypto.randomUUID()
    const response = await fetch(BOT_HUB_URL, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        'X-Event-Type': 'capgo.alert',
        'X-Hub-Signature-256': await signAlertPayload(body, secret),
        'X-Delivery-Id': `capgo-alert:${encodeURIComponent(requestId.toWellFormed())}:${encodeURIComponent(payload.fingerprint.toWellFormed())}`,
      },
      body,
      signal: controller.signal,
    })
    if (!response.ok) {
      await response.body?.cancel()
      cloudlogErr({ requestId: c.get('requestId'), message: 'Bot Hub alert rejected', status: response.status })
      return false
    }
    const ack = await response.json<{ ok?: boolean, queued_subscribers?: unknown }>()
    return ack.ok === true && Array.isArray(ack.queued_subscribers) && ack.queued_subscribers.includes('t3-capgo-alerts')
  }
  catch {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Bot Hub alert delivery unconfirmed' })
    return false
  }
  finally {
    clearTimeout(timer)
  }
}

export async function sendAlertAgentWebhook(c: Context, agentPayload: AlertAgentPayload): Promise<void> {
  const secret = getEnv(c, 'BOT_HUB_INGEST_SECRET').trim()
  if (!secret)
    return sendDirectAlert(c, agentPayload)

  const queued = queueHubAlert(c, agentPayload, secret)
  // During rollout the signed direct path must not wait for hub ingestion.
  if (getEnv(c, 'BOT_HUB_ALERT_PRIMARY') !== 'true') {
    await Promise.allSettled([queued, sendDirectAlert(c, agentPayload)])
    return
  }
  if (!await queued)
    await sendDirectAlert(c, agentPayload)
}

async function sendDirectAlert(c: Context, agentPayload: AlertAgentPayload): Promise<void> {
  const agentWebhookUrl = getEnv(c, 'ALERT_AGENT_WEBHOOK_URL').trim()
  if (!agentWebhookUrl)
    return

  if (!isAllowedAlertWebhookUrl(agentWebhookUrl)) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Alert agent webhook URL is invalid' })
    return
  }

  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), ALERT_AGENT_WEBHOOK_TIMEOUT_MS)
  try {
    const serialized = JSON.stringify(agentPayload)
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    }
    const secret = getEnv(c, 'ALERT_AGENT_WEBHOOK_SECRET').trim()
    if (secret) {
      headers['X-Capgo-Alert-Signature'] = await signAlertPayload(serialized, secret)
      // Bearer is the webhook secret. Send it only on HTTPS when valid as an HTTP header value.
      if (new URL(agentWebhookUrl).protocol === 'https:' && isValidHttpHeaderValue(secret))
        headers.Authorization = `Bearer ${secret}`
    }

    const response = await fetch(agentWebhookUrl, {
      method: 'POST',
      headers,
      body: serialized,
      signal: controller.signal,
    })

    if (!response.ok) {
      await response.text()
      cloudlogErr({ requestId: c.get('requestId'), message: 'Alert agent webhook failed', status: response.status })
    }
    else {
      await response.body?.cancel().catch(() => {})
    }
  }
  catch {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Alert agent webhook error' })
  }
  finally {
    clearTimeout(timeoutId)
  }
}

export async function fanOutDiscordAndAgentAlert(
  c: Context,
  body: RESTPostAPIWebhookWithTokenJSONBody,
  options?: SendDiscordAlertOptions,
): Promise<boolean> {
  const webhookUrl = getEnv(c, 'DISCORD_ALERT')
  const tasks: Promise<void>[] = []

  if (webhookUrl) {
    tasks.push((async () => {
      try {
        const response = await fetch(webhookUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
        })

        if (!response.ok) {
          await response.text() // Consume body to prevent resource leak
          cloudlogErr({ requestId: c.get('requestId'), message: 'Discord webhook failed', status: response.status })
        }
      }
      catch (error) {
        cloudlogErr({ requestId: c.get('requestId'), message: 'Discord webhook error', error })
      }
    })())
  }

  if (options?.notifyAgent !== false && (getEnv(c, 'ALERT_AGENT_WEBHOOK_URL').trim() || getEnv(c, 'BOT_HUB_INGEST_SECRET').trim())) {
    tasks.push(sendAlertAgentWebhook(c, buildAgentPayloadFromDiscord(c, body, options?.agentContext)))
  }

  if (tasks.length > 0)
    await Promise.allSettled(tasks)

  return true
}
