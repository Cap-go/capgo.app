import type { DurableObjectState } from '@cloudflare/workers-types'
import type { QueueMessageDispatcher, QueueTriggerRequest } from '../../supabase/functions/_backend/triggers/queue_consumer.ts'
import type { Bindings } from '../../supabase/functions/_backend/utils/cloudflare.ts'
import { runQueueBatch } from '../../supabase/functions/_backend/triggers/queue_consumer.ts'
import { DoRequestScope } from '../../supabase/functions/_backend/utils/do_request_scope.ts'
import { createAllCatch, createHono, simpleError } from '../../supabase/functions/_backend/utils/hono.ts'
import { cloudlogErr, serializeError } from '../../supabase/functions/_backend/utils/logging.ts'
import { version } from '../../supabase/functions/_backend/utils/version.ts'

// WARNING: runaway billing. Read docs/durable-objects.md before changing this
// file or any /triggers/* handler a queue runs (they run inside QueueMessage).
// One QueueMessage exists per message, thousands per hour. Anything left pending
// in one keeps it billed: one leftover 60 s timer = 60 s billed per message.
// Never remove the reset or the settle() calls below.
//
// Queue processing on Cloudflare Durable Objects, replacing the `/sync` call
// and its fetch() per message (which only gets six connections at a time).
//
// - QueueConsumer: one per pgmq queue. Runs the `/sync` batch logic in-process
//   and sends each message to its own QueueMessage.
// - QueueMessage: one per message run. Runs `/triggers/<fn>` in-process.
//
// A Durable Object is billed while anything is pending: background work, an
// open connection, a timer. DoRequestScope.settle() waits for background work
// and closes Hyperdrive clients. Trigger code also leaves timers behind
// (AbortSignal.timeout), which only a reset clears, so each QueueMessage is
// reset with ctx.abort() once its result is read. QueueConsumer has no timers
// of its own and is not reset: a reset would also kill an overlapping run.
//
// Plain classes (like QueueDispatcher), so Node unit tests can import them.

const MESSAGE_RUN_URL = 'https://queue-message.capgo.internal/run'
const MESSAGE_RESET_URL = 'https://queue-message.capgo.internal/reset'
const CONSUMER_RUN_URL = 'https://queue-consumer.capgo.internal/run'
const TRIGGER_ORIGIN = 'https://api-self.capgo.internal'
/** Error message the caller of /reset gets: the expected result of ctx.abort(). */
export const MESSAGE_RESET_REASON = 'queue_message_reset'
/** Same cap Cloudflare puts on waitUntil work after a Worker response. */
export const MESSAGE_BACKGROUND_TIMEOUT_MS = 30_000
const FUNCTION_NAME = /^[a-z0-9_]+$/

interface FetchApp {
  fetch: (request: Request, env: Bindings, executionCtx: DoRequestScope) => Response | Promise<Response>
}

interface QueueMessageRun {
  functionName: string
  body: Record<string, unknown>
  headers: Record<string, string>
}

interface QueueConsumerRun {
  queueName: string
  batchSize?: number
}

class TimeoutError extends Error {}

/** Resolve or reject with `promise`, or reject with TimeoutError after `ms`; the timer is always cleared. */
async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(`timed out after ${ms}ms`)), ms)
  })
  // The losing promise may still reject later; nothing awaits it then.
  promise.catch(() => {})
  try {
    return await Promise.race([promise, timeout])
  }
  finally {
    clearTimeout(timer)
  }
}

async function bufferResponse(response: Response): Promise<Response> {
  // Read the body now: the object that streams it is reset right after.
  const body = await response.arrayBuffer()
  const headers = new Headers()
  const contentType = response.headers.get('content-type')
  if (contentType)
    headers.set('content-type', contentType)
  return new Response(body, { status: response.status, statusText: response.statusText, headers })
}

/** Run `/triggers/<fn>` in-process on `app`, and return once its background work is done. */
export function createQueueMessage(app: FetchApp) {
  return class QueueMessage {
    constructor(private readonly ctx: DurableObjectState, private readonly env: Bindings) {}

    async fetch(request: Request): Promise<Response> {
      const { pathname } = new URL(request.url)
      if (pathname === '/reset') {
        // Throws in the caller with MESSAGE_RESET_REASON and drops every
        // pending timer and connection, like the end of a Worker request.
        this.ctx.abort(MESSAGE_RESET_REASON)
        return Response.json({ status: 'reset' })
      }
      if (pathname !== '/run' || request.method !== 'POST')
        return Response.json({ error: 'not_found' }, { status: 404 })

      const run = await request.json() as QueueMessageRun
      if (typeof run?.functionName !== 'string' || !FUNCTION_NAME.test(run.functionName))
        return Response.json({ error: 'invalid_function_name' }, { status: 400 })

      const scope = new DoRequestScope()
      try {
        const response = await app.fetch(new Request(`${TRIGGER_ORIGIN}/triggers/${run.functionName}`, {
          method: 'POST',
          headers: run.headers,
          body: JSON.stringify(run.body ?? {}),
        }), this.env, scope)
        return await bufferResponse(response)
      }
      finally {
        // Do not remove: waits for background work and closes DB connections.
        await this.settle(scope, run.functionName)
      }
    }

    private async settle(scope: DoRequestScope, functionName: string) {
      try {
        await withTimeout(scope.settle(), MESSAGE_BACKGROUND_TIMEOUT_MS)
      }
      catch (error) {
        // Whatever is still running is dropped by the reset, as Cloudflare
        // drops waitUntil work past its limit.
        cloudlogErr({ message: 'queue_message_background_timeout', functionName, error: serializeError(error) })
      }
    }
  }
}

async function resetMessage(stub: DurableObjectStub, key: string) {
  try {
    await stub.fetch(MESSAGE_RESET_URL, { method: 'POST' })
    cloudlogErr({ message: 'queue_message_reset_not_applied', key })
  }
  catch (error) {
    if (error instanceof Error && error.message.includes(MESSAGE_RESET_REASON))
      return
    // Not fatal: the object stays billed until its timers fire.
    cloudlogErr({ message: 'queue_message_reset_failed', key, error: serializeError(error) })
  }
}

/** Send each message to its own QueueMessage, then reset that object. */
export function messageDurableObjectDispatcher(namespace: DurableObjectNamespace): QueueMessageDispatcher {
  return async ({ functionName, body, headers, metadata, timeoutMs }: QueueTriggerRequest) => {
    const key = `${metadata.queueName}:${metadata.msgId}:${metadata.readCount}`
    const id = namespace.idFromName(key)
    // The trigger's own timeout plus the background-work cap the object applies before answering.
    const limitMs = timeoutMs + MESSAGE_BACKGROUND_TIMEOUT_MS
    try {
      const run: QueueMessageRun = { functionName, body, headers }
      const response = namespace.get(id).fetch(MESSAGE_RUN_URL, { method: 'POST', body: JSON.stringify(run) }) as unknown as Promise<Response>
      return await withTimeout(response.then(bufferResponse), limitMs)
    }
    catch (error) {
      throw simpleError('queue_message_do_failed', error instanceof TimeoutError ? 'Queue message Durable Object timed out' : 'Queue message Durable Object failed', {
        error: serializeError(error),
        functionName,
        key,
        limitMs,
      }, error)
    }
    finally {
      // Do not remove: the reset is the only thing that clears timers trigger code
      // left behind (docs/durable-objects.md).
      // After a timeout too: the reset stops the run, and the message is read again later.
      // A fresh stub: one whose call threw cannot be used again.
      await resetMessage(namespace.get(id), key)
    }
  }
}

const consumerApp = createHono('queue_consumer_do', version)
consumerApp.post('/run', async (c) => {
  const env = c.env as Bindings
  if (!env.QUEUE_MESSAGE)
    throw simpleError('queue_message_binding_missing', 'QUEUE_MESSAGE binding is required')
  const { queueName, batchSize } = await c.req.json() as QueueConsumerRun
  if (typeof queueName !== 'string' || queueName.length === 0)
    throw simpleError('missing_or_invalid_queue_name', 'Missing or invalid queueName')
  if (batchSize !== undefined && (typeof batchSize !== 'number' || batchSize <= 0))
    throw simpleError('invalid_batch_size', 'batchSize must be a positive number', { batchSize })
  const result = await runQueueBatch(c, queueName, batchSize, messageDurableObjectDispatcher(env.QUEUE_MESSAGE))
  return c.json(result)
})
createAllCatch(consumerApp, 'queue_consumer_do')

/** Process one batch of a pgmq queue: POST /run with `{ queueName, batchSize? }`. */
export class QueueConsumer {
  constructor(_ctx: DurableObjectState, private readonly env: Bindings) {}

  async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url)
    if (pathname !== '/run' || request.method !== 'POST')
      return Response.json({ error: 'not_found' }, { status: 404 })
    const scope = new DoRequestScope()
    try {
      // A fresh Request on purpose: the caller's abort signal must not reach the
      // batch, or a hang-up would skip the QueueMessage resets (docs/durable-objects.md).
      const response = await consumerApp.fetch(new Request(CONSUMER_RUN_URL, { method: 'POST', body: await request.text() }), this.env, scope)
      return await bufferResponse(response)
    }
    finally {
      // Do not remove. This object is never reset, so do not add timers or
      // sockets to its path either (docs/durable-objects.md).
      // Closes the pgmq connection and any opened by on_manifest_create, which runs here.
      await scope.settle()
    }
  }
}
