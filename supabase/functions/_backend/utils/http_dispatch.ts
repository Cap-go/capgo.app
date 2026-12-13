// HTTP wakeups the database writes to public.http_dispatch_outbox when a target
// is routed away from pg_net (see 20261027220420_durable_object_http_dispatch).

export interface HttpDispatchRow {
  id: string
  target: string
  url: string
  body: unknown
  timeout_ms: number
  calls: number
  // The target is listed in public.queue_do_targets: send it to its Queue
  // Durable Object instead of the URL.
  queue_do?: boolean
}

export interface HttpDispatchRequest {
  target: string
  url: string
  timeoutMs: number
  init: RequestInit
}

// Rows are append-only (one per wakeup, including one per cache-purge business
// write), so a claim must drain a dispatcher outage backlog quickly; rows are
// tiny and coalesced right after the claim.
export const HTTP_DISPATCH_CLAIM_LIMIT = 5000
// Same ceiling process_function_queue applies to calls_needed.
export const HTTP_DISPATCH_MAX_CALLS_PER_ROW = 10

// A top-level DELETE is never served from the Hyperdrive query cache, and
// SKIP LOCKED lets an overlapping claim take the remaining rows. queue_do reads
// the per-queue switch (public.queue_do_targets) at claim time.
export const HTTP_DISPATCH_CLAIM_SQL = `
DELETE FROM public.http_dispatch_outbox AS o
WHERE o.id IN (
  SELECT id FROM public.http_dispatch_outbox
  ORDER BY id
  LIMIT $1
  FOR UPDATE SKIP LOCKED
)
RETURNING o.id::text, o.target, o.url, o.body, o.timeout_ms, o.calls,
  EXISTS (SELECT 1 FROM public.queue_do_targets q WHERE q.queue_name = o.target) AS queue_do`

/**
 * Identical wakeups add nothing over one: keep one row per request with the
 * largest call count and timeout, like pg_net would have sent the latest tick.
 */
export function coalesceHttpDispatchRows(rows: readonly HttpDispatchRow[]): HttpDispatchRow[] {
  const byRequest = new Map<string, HttpDispatchRow>()
  for (const row of rows) {
    const key = JSON.stringify([row.target, row.url, row.body])
    const existing = byRequest.get(key)
    if (!existing) {
      byRequest.set(key, { ...row })
      continue
    }
    existing.calls = Math.max(existing.calls, row.calls)
    existing.timeout_ms = Math.max(existing.timeout_ms, row.timeout_ms)
  }
  return [...byRequest.values()]
}

function originOf(url: string): string | null {
  try {
    return new URL(url).origin
  }
  catch {
    return null
  }
}

/** The dispatcher attaches the API secret, so it only calls origins we own. */
export function isAllowedDispatchUrl(url: string, allowedOrigins: readonly string[]): boolean {
  const origin = originOf(url)
  return origin !== null && allowedOrigins.includes(origin)
}

export function dispatchAllowedOrigins(urls: readonly (string | undefined)[]): string[] {
  return [...new Set(urls.map(url => (url ? originOf(url) : null)).filter((origin): origin is string => origin !== null))]
}

// Wakeups whose handlers also run on the API Worker. The SQL writes the Supabase
// Edge URL (get_db_url()), and the Edge copy only forwards to the API Worker or
// drains against the database from Supabase's runtime.
const SELF_TRIGGER_PATHS = new Set([
  '/functions/v1/triggers/updates_cache_purge',
  '/functions/v1/triggers/plugin_state_sync',
])
const SELF_TRIGGER_ORIGIN = 'https://api-self.capgo.internal'

/** The API_SELF URL for a wakeup the API Worker handles itself, else null. */
export function selfTriggerUrl(url: string): string | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  }
  catch {
    return null
  }
  if (!SELF_TRIGGER_PATHS.has(parsed.pathname))
    return null
  return `${SELF_TRIGGER_ORIGIN}${parsed.pathname.slice('/functions/v1'.length)}${parsed.search}`
}

function dispatchCallCount(row: HttpDispatchRow): number {
  return Math.min(Math.max(Math.trunc(row.calls), 1), HTTP_DISPATCH_MAX_CALLS_PER_ROW)
}

/**
 * One batch for a QueueConsumer Durable Object: its POST /run body.
 * Intentionally omits outbox `timeout_ms`: that value is the 8 s HTTP `/sync`
 * 202-handshake timeout, not a QueueConsumer batch duration limit (see
 * `QueueDispatcher.runQueueDo`).
 */
export interface QueueDoRun {
  queueName: string
  batchSize?: number
}

/**
 * Split claimed rows into Queue Durable Object runs (one per call) and the
 * wakeups that stay HTTP calls. A row is a run only when the switch is on for
 * its target and its body is a queue_consumer wakeup for that same queue.
 */
export function splitQueueDoRows(rows: readonly HttpDispatchRow[]): { runs: QueueDoRun[], http: HttpDispatchRow[] } {
  const runs: QueueDoRun[] = []
  const http: HttpDispatchRow[] = []
  for (const row of coalesceHttpDispatchRows(rows)) {
    const body = row.body as { queue_name?: unknown, batch_size?: unknown } | null
    if (row.queue_do !== true || typeof body !== 'object' || body === null || body.queue_name !== row.target) {
      http.push(row)
      continue
    }
    const batchSize = typeof body.batch_size === 'number' && body.batch_size > 0 ? body.batch_size : undefined
    for (let i = 0; i < dispatchCallCount(row); i++)
      runs.push(batchSize === undefined ? { queueName: row.target } : { queueName: row.target, batchSize })
  }
  return { runs, http }
}

export function buildHttpDispatchRequests(
  rows: readonly HttpDispatchRow[],
  apiSecret: string,
  allowedOrigins: readonly string[],
): { requests: HttpDispatchRequest[], rejected: HttpDispatchRow[] } {
  const requests: HttpDispatchRequest[] = []
  const rejected: HttpDispatchRow[] = []
  for (const row of coalesceHttpDispatchRows(rows)) {
    if (!isAllowedDispatchUrl(row.url, allowedOrigins)) {
      rejected.push(row)
      continue
    }
    const body = JSON.stringify(row.body)
    const calls = dispatchCallCount(row)
    for (let i = 0; i < calls; i++) {
      requests.push({
        target: row.target,
        url: row.url,
        timeoutMs: row.timeout_ms,
        init: {
          method: 'POST',
          // fetch keeps custom headers across cross-origin redirects, so a
          // redirect would carry the API secret past the allowlist. pg_net
          // does not follow redirects either.
          redirect: 'manual',
          headers: { 'Content-Type': 'application/json', 'apisecret': apiSecret },
          body,
        },
      })
    }
  }
  return { requests, rejected }
}
