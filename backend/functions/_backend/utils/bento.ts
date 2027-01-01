import type { Context } from 'hono'
import { bentoVisitorIdLookupCandidates } from './bento_visitor_id.ts'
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
  if (!trimmed)
    return null
  const asNumber = Number(trimmed)
  if (Number.isFinite(asNumber) && asNumber >= 0)
    return asNumber
  const asDate = Date.parse(trimmed)
  if (!Number.isFinite(asDate))
    return null
  const deltaSeconds = Math.ceil((asDate - Date.now()) / 1000)
  return deltaSeconds > 0 ? deltaSeconds : 0
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')
}

async function readBentoJson(response: Response, signal?: AbortSignal) {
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
  catch (error) {
    if (signal?.aborted || isAbortError(error))
      throw error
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

  return await readBentoJson(response, signal)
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

  if (response.status === 404 || response.status === 204) {
    try {
      await response.body?.cancel()
    }
    catch {
      // Unknown subscriber — treat as a miss, not a transport failure.
    }
    return null
  }

  return await readBentoJson(response, signal)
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

const BENTO_SUBSCRIBER_LOOKUP_TIMEOUT_MS = 10_000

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

  const candidates = bentoVisitorIdLookupCandidates(uuid)
  if (candidates.length === 0)
    return null

  const controller = signal ? undefined : new AbortController()
  const timeoutId = controller ? setTimeout(() => controller.abort(), BENTO_SUBSCRIBER_LOOKUP_TIMEOUT_MS) : undefined
  const lookupSignal = signal ?? controller!.signal

  try {
    const siteUuid = getEnv(c, 'BENTO_SITE_UUID')
    for (const candidate of candidates) {
      const result = await bentoGet(c, 'fetch/subscribers', siteUuid, { uuid: candidate }, lookupSignal)
      if (result == null)
        continue
      const email = parseBentoSubscriberEmail(result)
      if (email)
        return email
    }
    return null
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'getBentoSubscriberEmailByUuid error',
      error: serializeError(error),
    })
    return undefined
  }
  finally {
    if (timeoutId !== undefined)
      clearTimeout(timeoutId)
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
export const BENTO_BATCH_CHUNK_TIMEOUT_MS = 10_000
export const BENTO_BATCH_DEFAULT_TOTAL_TIMEOUT_MS = 25_000
export const BENTO_BATCH_MAX_429_RETRIES = 1
export const BENTO_BATCH_DEFAULT_RETRY_AFTER_MS = 1_000
export const BENTO_BATCH_MAX_RETRY_AFTER_MS = 5_000
export const BENTO_BATCH_MAX_TOTAL_RETRY_DELAY_MS = 10_000

export interface BentoBatchEvent {
  data?: Record<string, unknown>
  event: string
  fields?: Record<string, unknown>
}

export interface BentoMultiEmailBatchEvent extends BentoBatchEvent {
  email: string
}

export interface BentoBatchOutcome {
  rejection?: 'HTTP 401' | 'HTTP 403' | 'HTTP 429' | 'all events rejected'
  acceptedChunks: number
  acceptedEvents: number
  failedChunks: number
  failedEvents: number
  /**
   * True only when zero chunks were accepted and delivery stopped due to an
   * explicit Bento rejection (HTTP 401/403/429 or `{ results: 0, failed: N }`),
   * so callers can safely retry without duplicating events.
   */
  retryable: boolean
}

export interface TrackBentoEventBatchOptions {
  chunkTimeoutMs?: number
  totalTimeoutMs?: number
  max429Retries?: number
  defaultRetryAfterMs?: number
  maxRetryAfterMs?: number
  maxTotalRetryDelayMs?: number
  onOutcome?: (outcome: BentoBatchOutcome) => void
}

async function withBatchDeadline<T>(
  callerSignal: AbortSignal | undefined,
  totalTimeoutMs: number | undefined,
  run: (context: {
    signal: AbortSignal | undefined
    getRemainingMs: () => number | undefined
    isDeadlineExceeded: () => boolean
  }) => Promise<T>,
): Promise<T> {
  if (totalTimeoutMs === undefined) {
    return run({
      signal: callerSignal,
      getRemainingMs: () => undefined,
      isDeadlineExceeded: () => false,
    })
  }

  const deadlineAt = Date.now() + totalTimeoutMs
  const controller = new AbortController()
  let deadlineExceeded = false

  if (callerSignal?.aborted) {
    controller.abort(callerSignal.reason)
    return run({
      signal: controller.signal,
      getRemainingMs: () => 0,
      isDeadlineExceeded: () => false,
    })
  }

  const onCallerAbort = () => controller.abort(callerSignal?.reason)
  callerSignal?.addEventListener('abort', onCallerAbort, { once: true })

  // Single batch-level deadline timer, always cleared in finally so Durable
  // Objects never stay billed for a leftover timeout (see docs/durable-objects.md).
  const timer = setTimeout(() => {
    deadlineExceeded = true
    controller.abort(new DOMException(`Bento batch timed out after ${totalTimeoutMs}ms`, 'TimeoutError'))
  }, totalTimeoutMs)

  try {
    return await run({
      signal: controller.signal,
      getRemainingMs: () => Math.max(0, deadlineAt - Date.now()),
      isDeadlineExceeded: () => deadlineExceeded || (!callerSignal?.aborted && Date.now() >= deadlineAt),
    })
  }
  finally {
    clearTimeout(timer)
    callerSignal?.removeEventListener('abort', onCallerAbort)
  }
}

async function withChunkAbortSignal<T>(
  callerSignal: AbortSignal | undefined,
  timeoutMs: number | undefined,
  run: (signal: AbortSignal | undefined) => Promise<T>,
): Promise<T> {
  if (timeoutMs === undefined)
    return run(callerSignal)

  const controller = new AbortController()
  const onCallerAbort = () => controller.abort(callerSignal?.reason)
  if (callerSignal?.aborted) {
    controller.abort(callerSignal.reason)
  }
  else {
    callerSignal?.addEventListener('abort', onCallerAbort, { once: true })
  }

  // Always clear this timer in finally so Durable Objects never stay billed
  // for a leftover timeout after a chunk finishes (see docs/durable-objects.md).
  const timer = setTimeout(() => {
    controller.abort(new DOMException(`Bento request timed out after ${timeoutMs}ms`, 'TimeoutError'))
  }, timeoutMs)

  try {
    return await run(controller.signal)
  }
  finally {
    clearTimeout(timer)
    callerSignal?.removeEventListener('abort', onCallerAbort)
  }
}

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted)
    return Promise.resolve(false)
  if (ms <= 0)
    return Promise.resolve(true)

  return new Promise<boolean>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer)
      resolve(false)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve(true)
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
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
  options?: TrackBentoEventBatchOptions,
) {
  if (!isBentoConfigured(c))
    return
  if (events.length === 0) {
    options?.onOutcome?.({
      acceptedChunks: 0,
      acceptedEvents: 0,
      failedChunks: 0,
      failedEvents: 0,
      retryable: false,
    })
    return true
  }

  const siteUuid = getEnv(c, 'BENTO_SITE_UUID')
  const totalChunks = Math.ceil(events.length / BENTO_BATCH_EVENTS_MAX_SIZE)
  // Preserve exact signal forwarding for trackBentoEvents callers that pass
  // their own AbortController; enforce a bounded per-chunk timeout for
  // trackBentoEventBatch and for any caller that passes no signal.
  const chunkTimeoutMs = options?.chunkTimeoutMs !== undefined
    ? Math.max(1, options.chunkTimeoutMs)
    : (logLabel === 'trackBentoEventBatch' || !signal ? BENTO_BATCH_CHUNK_TIMEOUT_MS : undefined)
  const totalTimeoutMs = options?.totalTimeoutMs !== undefined && Number.isFinite(options.totalTimeoutMs)
    ? Math.max(1, options.totalTimeoutMs)
    : undefined
  const max429Retries = Math.max(0, options?.max429Retries ?? BENTO_BATCH_MAX_429_RETRIES)
  const defaultRetryAfterMs = Math.max(0, options?.defaultRetryAfterMs ?? BENTO_BATCH_DEFAULT_RETRY_AFTER_MS)
  const maxRetryAfterMs = Math.max(0, options?.maxRetryAfterMs ?? BENTO_BATCH_MAX_RETRY_AFTER_MS)
  const maxTotalRetryDelayMs = Math.max(0, options?.maxTotalRetryDelayMs ?? BENTO_BATCH_MAX_TOTAL_RETRY_DELAY_MS)

  let acceptedChunks = 0
  let acceptedEvents = 0
  let failedChunks = 0
  let failedEvents = 0
  let sawAmbiguousFailure = false
  let rejection: BentoBatchOutcome['rejection']
  let abortedOrTimedOut = false
  let remainingRetryDelayMs = maxTotalRetryDelayMs

  await withBatchDeadline(signal, totalTimeoutMs, async ({ signal: effectiveSignal, getRemainingMs, isDeadlineExceeded }) => {
    const recordRemainingAbortOrDeadline = (chunkIndex: number, start: number) => {
      abortedOrTimedOut = true
      if (!signal?.aborted) {
        cloudlogErr({
          requestId: c.get('requestId'),
          message: `${logLabel} deadline exceeded`,
          acceptedChunks,
          acceptedEvents,
          failedChunks: totalChunks - chunkIndex,
          failedEvents: events.length - start,
          totalTimeoutMs,
        })
      }
      failedChunks += totalChunks - chunkIndex
      failedEvents += events.length - start
    }

    for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
      const start = chunkIndex * BENTO_BATCH_EVENTS_MAX_SIZE
      const chunk = events.slice(start, start + BENTO_BATCH_EVENTS_MAX_SIZE)

      const remainingBeforeChunkMs = getRemainingMs()
      if (effectiveSignal?.aborted || (remainingBeforeChunkMs !== undefined && remainingBeforeChunkMs <= 0)) {
        recordRemainingAbortOrDeadline(chunkIndex, start)
        break
      }

      const payload = {
        events: chunk.map(item => ({
          type: item.event,
          email: item.email,
          ...(item.data ? { details: item.data } : {}),
          ...(item.fields ? { fields: bentoFields(item.fields) } : {}),
        })),
      }

      let stopRemainingChunks = false
      let retriesUsed = 0

      while (true) {
        const remainingMs = getRemainingMs()
        if (effectiveSignal?.aborted || (remainingMs !== undefined && remainingMs <= 0)) {
          recordRemainingAbortOrDeadline(chunkIndex, start)
          stopRemainingChunks = true
          break
        }

        // Cap each chunk attempt to Math.min(chunkTimeoutMs, remainingMs): when
        // remainingMs <= chunkTimeoutMs, effectiveSignal (the batch deadline
        // controller) already aborts at remainingMs without a second timer.
        const effectiveChunkTimeoutMs = remainingMs !== undefined
          ? (chunkTimeoutMs !== undefined && chunkTimeoutMs < remainingMs ? chunkTimeoutMs : undefined)
          : chunkTimeoutMs

        try {
          const res = await withChunkAbortSignal(
            effectiveSignal,
            effectiveChunkTimeoutMs,
            chunkSignal => bentoFetch(c, 'batch/events', siteUuid, payload, chunkSignal),
          )
          if (acceptedBentoBatchResult(res, payload.events.length)) {
            acceptedChunks++
            acceptedEvents += chunk.length
          }
          else {
            const summary = bentoBatchResultSummary(res)
            cloudlogErr({ requestId: c.get('requestId'), message: logLabel, error: summary })
            failedChunks++
            failedEvents += chunk.length
            if (summary.results === 0 && summary.failed === payload.events.length)
              rejection = 'all events rejected'
            else
              sawAmbiguousFailure = true
          }
          break
        }
        catch (error) {
          if (error instanceof BentoApiError && error.status === 429 && !effectiveSignal?.aborted && !isDeadlineExceeded()) {
            const retryAfterMs = error.retryAfterSeconds !== null
              ? error.retryAfterSeconds * 1000
              : defaultRetryAfterMs
            const remainingAfterErrorMs = getRemainingMs()
            const fitsInBatchDeadline = remainingAfterErrorMs === undefined || retryAfterMs < remainingAfterErrorMs
            const canRetry = retriesUsed < max429Retries
              && retryAfterMs <= maxRetryAfterMs
              && retryAfterMs <= remainingRetryDelayMs
              && fitsInBatchDeadline

            if (canRetry) {
              retriesUsed++
              remainingRetryDelayMs -= retryAfterMs
              const sleepMs = remainingAfterErrorMs !== undefined
                ? Math.min(retryAfterMs, remainingAfterErrorMs)
                : retryAfterMs
              const completedSleep = await sleepWithSignal(sleepMs, effectiveSignal)
              if (completedSleep && !effectiveSignal?.aborted && !isDeadlineExceeded())
                continue
              abortedOrTimedOut = true
              cloudlogErr({ requestId: c.get('requestId'), message: `${logLabel} error`, error: serializeError(error) })
              failedChunks += totalChunks - chunkIndex
              failedEvents += events.length - start
              stopRemainingChunks = true
              break
            }

            // Rate limit retries exhausted or Retry-After exceeds budget: stop
            // remaining chunks cleanly instead of hammering Bento.
            cloudlogErr({ requestId: c.get('requestId'), message: `${logLabel} error`, error: serializeError(error) })
            rejection = 'HTTP 429'
            failedChunks += totalChunks - chunkIndex
            failedEvents += events.length - start
            stopRemainingChunks = true
            break
          }

          cloudlogErr({ requestId: c.get('requestId'), message: `${logLabel} error`, error: serializeError(error) })

          if (effectiveSignal?.aborted || isDeadlineExceeded()) {
            abortedOrTimedOut = true
            failedChunks += totalChunks - chunkIndex
            failedEvents += events.length - start
            stopRemainingChunks = true
            break
          }

          if (error instanceof BentoApiError && (error.status === 401 || error.status === 403)) {
            rejection = `HTTP ${error.status}`
            failedChunks += totalChunks - chunkIndex
            failedEvents += events.length - start
            stopRemainingChunks = true
            break
          }

          // Ambiguous failure (5xx, dropped connection, or per-chunk timeout):
          // do not blindly retry to avoid duplicates, but continue later chunks.
          sawAmbiguousFailure = true
          failedChunks++
          failedEvents += chunk.length
          break
        }
      }

      if (stopRemainingChunks)
        break
    }

    if (effectiveSignal?.aborted || isDeadlineExceeded())
      abortedOrTimedOut = true
  })

  const allAccepted = failedChunks === 0
  const retryable = !allAccepted && acceptedChunks === 0 && rejection !== undefined && !sawAmbiguousFailure && !abortedOrTimedOut
  options?.onOutcome?.({
    acceptedChunks,
    acceptedEvents,
    failedChunks,
    failedEvents,
    retryable,
    ...(retryable ? { rejection } : {}),
  })

  return allAccepted
}

export async function trackBentoEventBatch(
  c: Context,
  events: readonly BentoMultiEmailBatchEvent[],
  signal?: AbortSignal,
  options?: TrackBentoEventBatchOptions,
) {
  return sendBentoEventChunks(c, events, 'trackBentoEventBatch', signal, options)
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
