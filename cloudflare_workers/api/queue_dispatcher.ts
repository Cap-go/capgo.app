import type { DurableObjectNamespace, DurableObjectState } from '@cloudflare/workers-types'
import type { HttpDispatchRequest, HttpDispatchRow, QueueDoRun } from '../../backend/functions/_backend/utils/http_dispatch.ts'
import { buildHttpDispatchRequests, dispatchAllowedOrigins, selfTriggerUrl, splitQueueDoRows } from '../../backend/functions/_backend/utils/http_dispatch.ts'

const TICK_MS = 1000
const CLAIM_TIMEOUT_MS = 10_000
// While claims keep failing (database down or gone), wait longer between
// ticks: 1 s for the first failures so a blip costs nothing, then 2, 4, 8 and
// at most 15 s. The first claim that works goes back to the 1 s tick.
const CLAIM_FAILURES_BEFORE_BACKOFF = 3
const MAX_FAILED_TICK_MS = 15_000
const CLAIM_FAILURES_KEY = 'claim_failures'
const CLAIM_URL = 'https://api-self.capgo.internal/triggers/http_dispatch/claim'
const QUEUE_CONSUMER_RUN_URL = 'https://queue-consumer.capgo.internal/run'
export const QUEUE_DISPATCHER_NAME = 'global'

interface Env {
  API_SECRET?: string
  SUPABASE_URL?: string
  // Comma-separated origins the outbox URLs may use (get_db_url() can differ
  // from SUPABASE_URL). The API secret is only ever sent to these origins.
  HTTP_DISPATCH_ALLOWED_ORIGINS?: string
  // Self service binding: claims run as normal Worker requests so the
  // Hyperdrive connection follows the per-request lifecycle instead of living
  // as long as this object.
  API_SELF?: { fetch: (input: string, init?: RequestInit) => Promise<Response> }
  // The object sees the Worker's bindings: without its own binding the
  // environment no longer runs a dispatcher, so an alarm armed earlier stops.
  QUEUE_DISPATCHER?: unknown
  // Queue Durable Objects (queue_do.ts): every pgmq queue wakeup runs there.
  QUEUE_CONSUMER?: DurableObjectNamespace
  // "on" (prod, preprod, local): send the updates_cache_purge and
  // plugin_state_sync wakeups to API_SELF instead of the Supabase Edge URL.
  QUEUE_DO_ROUTING?: string
}

function log(event: string, fields: Record<string, unknown> = {}) {
  console.log(JSON.stringify({ event, ...fields }))
}

function logError(event: string, error: unknown, fields: Record<string, unknown> = {}) {
  console.error(JSON.stringify({ event, ...fields, error: error instanceof Error ? error.message : String(error) }))
}

// Cloudflare allows six connections awaiting response headers per invocation
// and queues the rest, so starting every claimed call at once would let their
// timeouts expire while they wait. Calls are scheduled through these slots and
// each timeout starts only when its request is sent.
const MAX_OPEN_REQUESTS = 6
// Awaited consumers (on_manifest_create 60s, onboarding 100s) can use at most
// this many slots, so ordinary 8s wakeups always have one free.
const MAX_SLOW_REQUESTS = 4
const SLOW_REQUEST_TIMEOUT_MS = 10_000
// Same cap as process_function_queue's calls_needed: unsent calls for a target
// beyond this add no consumer capacity, the backlog is still in pgmq.
const MAX_PENDING_PER_TARGET = 10

function isSlow(request: HttpDispatchRequest) {
  return request.timeoutMs > SLOW_REQUEST_TIMEOUT_MS
}

export function failedClaimDelayMs(failures: number) {
  const doublings = Math.max(0, failures - CLAIM_FAILURES_BEFORE_BACKOFF)
  return Math.min(TICK_MS * 2 ** Math.min(doublings, 10), MAX_FAILED_TICK_MS)
}

// Like AbortSignal.timeout, but `clear()` stops the timer once the call is
// done, so no timer outlives the tick (docs/durable-objects.md).
function timeoutSignal(ms: number) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new DOMException(`timed out after ${ms}ms`, 'TimeoutError')), ms)
  return { signal: controller.signal, clear: () => clearTimeout(timer) }
}

// WARNING: runaway billing. Read docs/durable-objects.md before changing this
// file. This is the only Durable Object allowed to loop forever: exactly one
// object, a 1 s alarm, stopped by removing the QUEUE_DISPATCHER binding.
// Never create more than one, and never copy this alarm loop into another DO.

/**
 * Every second, claim the wakeups the database wrote to
 * public.http_dispatch_outbox: pgmq queue wakeups run on their QueueConsumer
 * Durable Object, the other targets are sent as HTTP calls.
 *
 * Requests are not awaited by the alarm, matching pg_net's fire-and-forget
 * behavior: one slow consumer (onboarding waits up to 100s) must not hold back
 * the next tick. A Durable Object stays alive while its requests are in flight.
 */
// A plain class (like ConsoleEvents) instead of extending DurableObject from
// cloudflare:workers, so Node unit tests can still import the API worker.
export class QueueDispatcher {
  private readonly pending: HttpDispatchRequest[] = []
  private active = 0
  private activeSlow = 0
  // Claims that failed in a row. Stored too, but only while claims fail: a long
  // wait lets this object leave memory, and forgetting the count would restart
  // the fast retries.
  private claimFailures: number | undefined

  constructor(private readonly ctx: DurableObjectState, private readonly env: Env) {}

  async fetch(_request: Request): Promise<Response> {
    if (!this.enabled()) {
      await this.ctx.storage.deleteAlarm()
      return Response.json({ status: 'disabled' })
    }
    await this.ensureAlarm()
    return Response.json({ status: 'ok', active: this.active, activeSlow: this.activeSlow, pending: this.pending.length })
  }

  async alarm(): Promise<void> {
    // An enabled dispatcher with an empty outbox just claims nothing. Removing
    // the binding is what stops the loop.
    if (!this.enabled()) {
      await this.ctx.storage.deleteAlarm()
      return
    }
    // Schedule the next tick first so a failing claim never stops the loop.
    await this.ctx.storage.setAlarm(Date.now() + TICK_MS)
    let rows: HttpDispatchRow[]
    try {
      rows = await this.claim()
    }
    catch (error) {
      // Claimed rows are only lost if the claim response is lost; the next
      // cron tick re-requests the wakeup and pgmq still holds the work.
      await this.backOff(error)
      return
    }
    // Send the claimed rows before touching storage, so a storage error can
    // never lose them.
    if (rows.length > 0)
      this.dispatch(rows)
    await this.resetBackoff()
  }

  // The next tick is already armed 1 s away, so an error in here never stops
  // the loop: it only leaves that tick in place.
  private async backOff(error: unknown) {
    const failures = await this.loadClaimFailures() + 1
    this.claimFailures = failures
    const delayMs = failedClaimDelayMs(failures)
    logError('queue_dispatcher_claim_failed', error, { failures, retryInMs: delayMs })
    if (delayMs <= TICK_MS)
      return
    await this.ctx.storage.put(CLAIM_FAILURES_KEY, failures)
    await this.ctx.storage.setAlarm(Date.now() + delayMs)
  }

  private async resetBackoff() {
    if (await this.loadClaimFailures() === 0)
      return
    this.claimFailures = 0
    await this.ctx.storage.delete(CLAIM_FAILURES_KEY)
  }

  // Reads storage once per object start; healthy ticks add no storage work.
  private async loadClaimFailures() {
    this.claimFailures ??= await this.ctx.storage.get<number>(CLAIM_FAILURES_KEY) ?? 0
    return this.claimFailures
  }

  private enabled() {
    return Boolean(this.env.QUEUE_DISPATCHER && this.env.API_SELF && this.env.API_SECRET)
  }

  private async ensureAlarm() {
    if (await this.ctx.storage.getAlarm() === null)
      await this.ctx.storage.setAlarm(Date.now() + TICK_MS)
  }

  private async claim(): Promise<HttpDispatchRow[]> {
    if (!this.env.API_SELF || !this.env.API_SECRET)
      throw new Error('API_SELF and API_SECRET are required')
    const timeout = timeoutSignal(CLAIM_TIMEOUT_MS)
    try {
      const response = await this.env.API_SELF.fetch(CLAIM_URL, {
        method: 'POST',
        headers: { apisecret: this.env.API_SECRET },
        signal: timeout.signal,
      })
      if (!response.ok)
        throw new Error(`claim HTTP ${response.status}`)
      const body = await response.json() as { rows?: HttpDispatchRow[] }
      return body.rows ?? []
    }
    finally {
      timeout.clear()
    }
  }

  private dispatch(rows: HttpDispatchRow[]) {
    const { runs, http } = splitQueueDoRows(rows)
    this.runQueueDos(runs)
    const { requests, rejected } = buildHttpDispatchRequests(
      http,
      this.env.API_SECRET!,
      dispatchAllowedOrigins([this.env.SUPABASE_URL, ...(this.env.HTTP_DISPATCH_ALLOWED_ORIGINS ?? '').split(',').map(origin => origin.trim())]),
      url => this.selfTriggerUrl(url) !== null,
    )
    for (const row of rejected)
      logError('queue_dispatcher_url_rejected', new Error('dispatch URL origin is not allowed'), { target: row.target, url: row.url })
    for (const request of requests) {
      if (this.pending.filter(waiting => waiting.target === request.target).length < MAX_PENDING_PER_TARGET)
        this.pending.push(request)
    }
    this.pump()
  }

  private pump() {
    for (let i = 0; i < this.pending.length && this.active < MAX_OPEN_REQUESTS;) {
      const request = this.pending[i]
      const slow = isSlow(request)
      if (slow && this.activeSlow >= MAX_SLOW_REQUESTS) {
        i++
        continue
      }
      this.pending.splice(i, 1)
      this.active++
      if (slow)
        this.activeSlow++
      void this.send(request).finally(() => {
        this.active--
        if (slow)
          this.activeSlow--
        this.pump()
      })
    }
  }

  private runQueueDos(runs: QueueDoRun[]) {
    const namespace = this.env.QUEUE_CONSUMER
    if (!namespace) {
      // Queues have no other consumer: the messages wait in pgmq until a
      // Worker with the binding runs them.
      for (const queueName of new Set(runs.map(run => run.queueName)))
        logError('queue_dispatcher_queue_do_unavailable', new Error('QUEUE_CONSUMER binding is missing'), { target: queueName })
      return
    }
    for (const run of runs)
      void this.runQueueDo(namespace, run)
  }

  // DO NOT add a timeout or AbortSignal to this stub.fetch() call (reverted
  // from PR #4396). Reasons:
  // 1. QueueConsumer responds only after the whole batch finishes (minutes for
  //    slow or version queues), so the outbox `timeout_ms` (8 s for most queues)
  //    would abort healthy batches.
  // 2. Aborting stub.fetch() from QueueDispatcher does NOT cancel QueueConsumer:
  //    the DO keeps processing in the background while Cloudflare records client-
  //    disconnect DO errors (masking real failures) and logs
  //    `queue_dispatcher_queue_do_error`.
  // 3. This call is fire-and-forget (`void`) and does not consume any of the 6
  //    HTTP connection slots; work is already bounded inside the Queue DO layer
  //    by per-message `withTimeout(timeoutMs + 30 s)` + `ctx.abort()` resets on
  //    QueueMessage (see `cloudflare_workers/api/queue_do.ts` and
  //    `docs/durable-objects.md`).
  private async runQueueDo(namespace: DurableObjectNamespace, run: QueueDoRun) {
    try {
      const stub = namespace.get(namespace.idFromName(run.queueName))
      const response = await stub.fetch(QUEUE_CONSUMER_RUN_URL, { method: 'POST', body: JSON.stringify(run) })
      await response.arrayBuffer()
      if (!response.ok)
        log('queue_dispatcher_queue_do_failed', { target: run.queueName, status: response.status })
    }
    catch (error) {
      // Unprocessed messages become readable again in pgmq, as after a lost HTTP call.
      logError('queue_dispatcher_queue_do_error', error, { target: run.queueName })
    }
  }

  // Prod, preprod and local enable QUEUE_DO_ROUTING. Self-host keeps the outbox URL.
  // Internally routed calls skip the origin allowlist because they never
  // leave the Worker, whatever host get_db_url() put in the outbox URL.
  private selfTriggerUrl(url: string) {
    return this.env.QUEUE_DO_ROUTING === 'on' && this.env.API_SELF ? selfTriggerUrl(url) : null
  }

  private async send(request: HttpDispatchRequest) {
    const timeout = timeoutSignal(request.timeoutMs)
    try {
      const init = { ...request.init, signal: timeout.signal }
      // Cache purge and plugin state sync run on this Worker: call it directly
      // instead of the Supabase Edge triggers function.
      const selfUrl = this.selfTriggerUrl(request.url)
      const response = selfUrl ? await this.env.API_SELF!.fetch(selfUrl, init) : await fetch(request.url, init)
      // Drain the body so the connection is released.
      await response.arrayBuffer()
      if (!response.ok)
        log('queue_dispatcher_call_failed', { target: request.target, status: response.status })
    }
    catch (error) {
      // pg_net also drops timed-out calls; the consumer keeps running server
      // side and unprocessed messages become readable again in pgmq.
      logError('queue_dispatcher_call_error', error, { target: request.target })
    }
    finally {
      timeout.clear()
    }
  }
}
