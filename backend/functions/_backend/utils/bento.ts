import type { Context } from 'hono'
import { cloudlog, cloudlogErr, serializeError } from './logging.ts'
import { getEnv } from './utils.ts'

export function isBentoConfigured(c: Context) {
  const publishableKey = (getEnv(c, 'BENTO_PUBLISHABLE_KEY') || '').trim()
  const secretKey = (getEnv(c, 'BENTO_SECRET_KEY') || '').trim()
  const siteUuid = (getEnv(c, 'BENTO_SITE_UUID') || '').trim()

  if (!publishableKey || !secretKey || !siteUuid)
    return false

  // CI sometimes sets placeholder values like "test" which should not trigger
  // outbound Bento requests or related DB work.
  const placeholders = new Set(['test', 'TEST', 'placeholder', 'changeme'])
  if (placeholders.has(publishableKey) || placeholders.has(secretKey) || placeholders.has(siteUuid))
    return false

  return true
}

function getBentoHeaders(c: Context) {
  if (!isBentoConfigured(c)) {
    cloudlog({ requestId: c.get('requestId'), context: 'getBentoHeaders', error: 'Bento is not enabled' })
    return null
  }

  const publishableKey = getEnv(c, 'BENTO_PUBLISHABLE_KEY')
  const secretKey = getEnv(c, 'BENTO_SECRET_KEY')

  const authKey = btoa(`${publishableKey}:${secretKey}`)

  return {
    'Authorization': `Basic ${authKey}`,
    'Content-Type': 'application/json; charset=utf-8',
    'User-Agent': 'Capgo',
  }
}

function bentoApiUrl(path: string, siteUuid: string, query?: Record<string, string>) {
  const url = new URL(`https://app.bentonow.com/api/v1/${path}`)
  url.searchParams.set('site_uuid', siteUuid)
  if (query) {
    for (const [key, value] of Object.entries(query))
      url.searchParams.set(key, value)
  }
  return url
}

export class BentoApiError extends Error {
  readonly status: number
  readonly retryAfterSeconds: number | null

  constructor(status: number, retryAfterSeconds: number | null) {
    super(`Bento API error: ${status}`)
    this.status = status
    this.retryAfterSeconds = retryAfterSeconds
  }
}

function parseRetryAfterSeconds(header: string | null): number | null {
  if (!header)
    return null
  const trimmed = header.trim()
  const asNumber = Number(trimmed)
  if (Number.isFinite(asNumber) && asNumber >= 0)
    return asNumber
  const asDate = Date.parse(trimmed)
  if (!Number.isFinite(asDate))
    return null
  const deltaSeconds = Math.ceil((asDate - Date.now()) / 1000)
  return deltaSeconds > 0 ? deltaSeconds : 0
}

async function readBentoJson(response: Response) {
  if (!response.ok) {
    try {
      await response.body?.cancel()
    }
    catch {
      // Preserve the sanitized status error when stream cleanup fails.
    }
    const retryAfterSeconds = response.status === 429
      ? parseRetryAfterSeconds(response.headers.get('Retry-After'))
      : null
    throw new BentoApiError(response.status, retryAfterSeconds)
  }

  try {
    return await response.json()
  }
  catch {
    throw new Error(`Bento API returned invalid JSON: ${response.status}`)
  }
}

async function bentoFetch(c: Context, path: string, siteUuid: string, body: any, signal?: AbortSignal) {
  const headers = getBentoHeaders(c)
  if (!headers)
    return null

  const response = await fetch(bentoApiUrl(path, siteUuid).toString(), {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal,
  })

  return await readBentoJson(response)
}

export async function bentoGet(c: Context, path: string, siteUuid: string, query: Record<string, string>, signal?: AbortSignal) {
  const headers = getBentoHeaders(c)
  if (!headers)
    return null

  const response = await fetch(bentoApiUrl(path, siteUuid, query).toString(), {
    method: 'GET',
    headers,
    signal,
  })

  if (response.status === 404) {
    try {
      await response.body?.cancel()
    }
    catch {
      // Unknown subscriber — treat as a miss, not a transport failure.
    }
    return null
  }

  return await readBentoJson(response)
}

export function parseBentoSubscriberEmail(result: unknown): string | null {
  if (!result || typeof result !== 'object')
    return null

  const data = (result as { data?: unknown }).data
  if (!data || typeof data !== 'object')
    return null

  const attributes = (data as { attributes?: unknown }).attributes
  if (!attributes || typeof attributes !== 'object')
    return null

  const email = (attributes as { email?: unknown }).email
  if (typeof email !== 'string')
    return null

  const normalized = email.trim().toLowerCase()
  return normalized.includes('@') ? normalized : null
}

/**
 * Resolve a Bento visitor UUID to an email.
 * `undefined` means Bento is off or the lookup failed; `null` means no subscriber.
 */
export async function getBentoSubscriberEmailByUuid(
  c: Context,
  uuid: string,
  signal?: AbortSignal,
): Promise<string | null | undefined> {
  if (!isBentoConfigured(c))
    return undefined

  try {
    const siteUuid = getEnv(c, 'BENTO_SITE_UUID')
    const result = await bentoGet(c, 'fetch/subscribers', siteUuid, { uuid }, signal)
    if (result == null)
      return null
    return parseBentoSubscriberEmail(result)
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'getBentoSubscriberEmailByUuid error',
      error: serializeError(error),
    })
    return undefined
  }
}

function acceptedBentoBatchResult(result: unknown, expectedResults: number) {
  if (!result || typeof result !== 'object')
    return false

  const response = result as { failed?: unknown, results?: unknown }
  return response.results === expectedResults && response.failed === 0
}

function bentoBatchResultSummary(result: unknown): { failed?: number, results?: number } {
  if (!result || typeof result !== 'object')
    return {}

  const response = result as { failed?: unknown, results?: unknown }
  return {
    ...(typeof response.failed === 'number' && Number.isFinite(response.failed) ? { failed: response.failed } : {}),
    ...(typeof response.results === 'number' && Number.isFinite(response.results) ? { results: response.results } : {}),
  }
}

function acceptedBentoCommandResult(result: unknown, expectedResults: number) {
  if (!result || typeof result !== 'object')
    return false

  return (result as { results?: unknown }).results === expectedResults
}

// Bento silently ignores a field update whose value is an empty string: the
// old value stays. Never send "" to clear a field; write this placeholder and
// make every Bento check treat it as empty.
export const BENTO_EMPTY_FIELD_VALUE = 'none'

function bentoFieldValue(value: unknown): unknown {
  return typeof value === 'string' && value.trim() === '' ? BENTO_EMPTY_FIELD_VALUE : value
}

function bentoFields(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, bentoFieldValue(value)]))
}

export const BENTO_BATCH_EVENTS_MAX_SIZE = 1000

export interface BentoBatchEvent {
  data?: Record<string, unknown>
  event: string
  fields?: Record<string, unknown>
}

export interface BentoMultiEmailBatchEvent extends BentoBatchEvent {
  email: string
}

// A caller holding a durable claim can retry an explicit rejection. A lost
// response may follow acceptance, so it must not release that claim.
export async function sendClaimedBentoEvent(c: Context, email: string, data: Record<string, unknown>, event: string, signal?: AbortSignal): Promise<'accepted' | 'rejected' | 'unknown' | 'disabled'> {
  if (!isBentoConfigured(c))
    return 'disabled'
  try {
    const result = await bentoFetch(c, 'batch/events', getEnv(c, 'BENTO_SITE_UUID'), {
      events: [{ type: event, email, details: data }],
    }, signal)
    if (acceptedBentoBatchResult(result, 1))
      return 'accepted'
    const summary = bentoBatchResultSummary(result)
    return summary.failed === 1 && summary.results === 0 ? 'rejected' : 'unknown'
  }
  catch (error) {
    if (error instanceof BentoApiError && [401, 403, 429].includes(error.status))
      return 'rejected'
    return 'unknown'
  }
}

async function sendBentoEventChunks(
  c: Context,
  events: readonly BentoMultiEmailBatchEvent[],
  logLabel: 'trackBentoEvents' | 'trackBentoEventBatch',
  signal?: AbortSignal,
) {
  if (!isBentoConfigured(c))
    return
  if (events.length === 0)
    return true

  const siteUuid = getEnv(c, 'BENTO_SITE_UUID')
  let allAccepted = true

  for (let i = 0; i < events.length; i += BENTO_BATCH_EVENTS_MAX_SIZE) {
    if (signal?.aborted) {
      allAccepted = false
      break
    }

    const chunk = events.slice(i, i + BENTO_BATCH_EVENTS_MAX_SIZE)
    const payload = {
      events: chunk.map(item => ({
        type: item.event,
        email: item.email,
        ...(item.data ? { details: item.data } : {}),
        ...(item.fields ? { fields: bentoFields(item.fields) } : {}),
      })),
    }

    try {
      const res = await bentoFetch(c, 'batch/events', siteUuid, payload, signal)
      if (!acceptedBentoBatchResult(res, payload.events.length)) {
        cloudlogErr({ requestId: c.get('requestId'), message: logLabel, error: bentoBatchResultSummary(res) })
        allAccepted = false
      }
    }
    catch (error) {
      cloudlogErr({ requestId: c.get('requestId'), message: `${logLabel} error`, error: serializeError(error) })
      allAccepted = false
      if (signal?.aborted || (error instanceof BentoApiError && (error.status === 401 || error.status === 403)))
        break
    }
  }

  return allAccepted
}

export async function trackBentoEventBatch(
  c: Context,
  events: readonly BentoMultiEmailBatchEvent[],
  signal?: AbortSignal,
) {
  return sendBentoEventChunks(c, events, 'trackBentoEventBatch', signal)
}

export async function trackBentoEvents(
  c: Context,
  email: string,
  events: readonly BentoBatchEvent[],
  signal?: AbortSignal,
) {
  return sendBentoEventChunks(
    c,
    events.map(item => ({ ...item, email })),
    'trackBentoEvents',
    signal,
  )
}

export function updateBentoFields(
  c: Context,
  email: string,
  fields: Record<string, unknown>,
  signal?: AbortSignal,
) {
  if (Object.keys(fields).length === 0)
    return Promise.resolve(true)

  return trackBentoEvents(c, email, [{ event: '$update_fields', fields }], signal)
}

// Only use this function when a specific member of the organization needs to be tracked in Bento. For organization-level events, use sendNotifToOrgMembers in org_email_notifications.ts which will call trackBentoEvent for each member with an email in the background.
export async function trackBentoEvent(
  c: Context,
  email: string,
  data: Record<string, unknown>,
  event: string,
  signal?: AbortSignal,
) {
  return trackBentoEvents(c, email, [{ data, event }], signal)
}

export async function addTagBento(c: Context, email: string, segments: { segments: string[], deleteSegments: string[] }) {
  if (!isBentoConfigured(c))
    return

  try {
    const siteUuid = getEnv(c, 'BENTO_SITE_UUID')

    const commands = [
      ...segments.deleteSegments.map(segment => ({
        command: 'remove_tag',
        email,
        query: segment,
      })),
      ...segments.segments.map(segment => ({
        command: 'add_tag',
        email,
        query: segment,
      })),
    ]

    const results = await Promise.all(commands.map(command =>
      bentoFetch(c, 'fetch/commands', siteUuid, { command }),
    ))

    cloudlog({ requestId: c.get('requestId'), message: 'addTagBento', email, commands, results })
    return true
  }
  catch (e) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'addTagBento error', error: serializeError(e) })
    return false
  }
}

export async function importBentoSubscriberProfile(
  c: Context,
  subscriber: { email: string, first_name: string, last_name: string },
  signal?: AbortSignal,
) {
  if (!isBentoConfigured(c))
    return true

  try {
    const siteUuid = getEnv(c, 'BENTO_SITE_UUID')
    const payload = {
      subscribers: [{
        email: subscriber.email,
        first_name: subscriber.first_name,
        last_name: subscriber.last_name,
      }],
    }
    const res = await bentoFetch(c, 'batch/subscribers', siteUuid, payload, signal)
    if (!acceptedBentoBatchResult(res, 1)) {
      cloudlogErr({ requestId: c.get('requestId'), message: 'importBentoSubscriberProfile', error: bentoBatchResultSummary(res) })
      return false
    }
    return true
  }
  catch (e) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'importBentoSubscriberProfile error', error: serializeError(e) })
    return false
  }
}

export async function syncBentoSubscriberTags(
  c: Context,
  update: { email: string, segments: string[], deleteSegments: string[] } | Array<{ email: string, segments: string[], deleteSegments: string[] }>,
  signal?: AbortSignal,
) {
  if (!isBentoConfigured(c))
    return

  const updates = Array.isArray(update) ? update : [update]
  const subscribers = updates
    .filter(item => item.segments.length > 0 || item.deleteSegments.length > 0)
    .map((item) => {
      const tags = item.segments.join(',')
      const removeTags = item.deleteSegments.join(',')
      return {
        email: item.email,
        ...(tags ? { tags } : {}),
        ...(removeTags ? { remove_tags: removeTags } : {}),
      }
    })

  if (subscribers.length === 0)
    return true

  try {
    const siteUuid = getEnv(c, 'BENTO_SITE_UUID')
    const chunkSize = 1000
    for (let i = 0; i < subscribers.length; i += chunkSize) {
      const chunk = subscribers.slice(i, i + chunkSize)
      const payload = { subscribers: chunk }
      const res = await bentoFetch(c, 'batch/subscribers', siteUuid, payload, signal)
      if (!acceptedBentoBatchResult(res, chunk.length)) {
        cloudlogErr({ requestId: c.get('requestId'), message: 'syncBentoSubscriberTags', error: bentoBatchResultSummary(res) })
        return false
      }
    }
    return true
  }
  catch (e) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'syncBentoSubscriberTags error', error: serializeError(e) })
    return false
  }
}

export async function unsubscribeBento(c: Context, email: string, signal?: AbortSignal) {
  if (!isBentoConfigured(c))
    return

  try {
    const siteUuid = getEnv(c, 'BENTO_SITE_UUID')
    const command = {
      command: 'unsubscribe',
      email,
    }

    const result = await bentoFetch(c, 'fetch/commands', siteUuid, { command }, signal)

    if (!acceptedBentoCommandResult(result, 1)) {
      cloudlogErr({ requestId: c.get('requestId'), message: 'unsubscribeBento rejected', error: result })
      return false
    }
    cloudlog({ requestId: c.get('requestId'), message: 'unsubscribeBento', email, result })
    return true
  }
  catch (e) {
    cloudlog({ requestId: c.get('requestId'), message: 'unsubscribeBento error', error: e })
    return false
  }
}
