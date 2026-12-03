import type { RESTPostAPIWebhookWithTokenJSONBody } from 'discord-api-types/v10'
import type { Context } from 'hono'
import { cloudlogErr } from './logging.ts'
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

export function getAlertEnvironment(c: Context): string {
  return getEnv(c, 'ENVIRONMENT') || getEnv(c, 'ENV_NAME') || 'unknown'
}

function normalizeFingerprintSegment(value: string, maxLength = 120): string {
  return value
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ':uuid')
    .replace(/\b[0-9a-f]{16,}\b/gi, ':hex')
    .replace(/\b\d+\b/g, ':n')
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
    .map(part => normalizeFingerprintSegment(String(part), 120))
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

export function buildAgentPayloadFromDiscord(
  c: Context,
  body: RESTPostAPIWebhookWithTokenJSONBody,
  agentContext?: Partial<AlertAgentPayload>,
): AlertAgentPayload {
  const envName = agentContext?.envName ?? getAlertEnvironment(c)
  const firstEmbed = body.embeds?.[0]
  const title = agentContext?.title ?? firstEmbed?.title
  const description = agentContext?.description ?? firstEmbed?.description
  const content = agentContext?.content ?? body.content
  const functionName = agentContext?.functionName ?? 'alert'
  const fields = agentContext?.fields ?? firstEmbed?.fields?.slice(0, 8).map(field => ({
    name: field.name,
    value: field.value.slice(0, 600),
  }))
  const fingerprint = agentContext?.fingerprint ?? buildAlertFingerprint([
    'alert',
    envName,
    functionName,
    title || content || 'alert',
  ])

  return {
    source: 'capgo_alert',
    kind: agentContext?.kind ?? 'alert',
    envName,
    functionName,
    timestamp: agentContext?.timestamp ?? new Date().toISOString(),
    requestId: agentContext?.requestId ?? c.get('requestId') ?? 'unknown',
    fingerprint,
    ...(agentContext?.errorName ? { errorName: agentContext.errorName } : {}),
    ...(agentContext?.errorMessage ? { errorMessage: agentContext.errorMessage } : {}),
    ...(typeof agentContext?.status === 'number' ? { status: agentContext.status } : {}),
    ...(agentContext?.method ? { method: agentContext.method } : {}),
    ...(agentContext?.url ? { url: agentContext.url } : {}),
    ...(agentContext?.stack ? { stack: agentContext.stack } : {}),
    ...(content ? { content } : {}),
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    ...(agentContext?.kind !== 'http_5xx' && fields && fields.length > 0 ? { fields } : {}),
  }
}

export async function sendAlertAgentWebhook(c: Context, agentPayload: AlertAgentPayload): Promise<void> {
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
    if (secret)
      headers['X-Capgo-Alert-Signature'] = await signAlertPayload(serialized, secret)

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
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Alert agent webhook error', error })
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

  if (options?.notifyAgent !== false && getEnv(c, 'ALERT_AGENT_WEBHOOK_URL').trim()) {
    tasks.push(sendAlertAgentWebhook(c, buildAgentPayloadFromDiscord(c, body, options?.agentContext)))
  }

  if (tasks.length > 0)
    await Promise.allSettled(tasks)

  return true
}
