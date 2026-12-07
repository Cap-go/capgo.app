import type { MiddlewareKeyVariables } from '../../supabase/functions/_backend/utils/hono.ts'
import type { Bindings } from '../../supabase/functions/_backend/utils/cloudflare.ts'
import { Hono } from 'hono/tiny'
import { middlewareAPISecret, parseBody, simpleError } from '../../supabase/functions/_backend/utils/hono.ts'

const QUEUE_CONSUMER_RUN_URL = 'https://queue-consumer.capgo.internal/run'

export const app = new Hono<MiddlewareKeyVariables>()

/**
 * Runs one batch of a pgmq queue on its QueueConsumer Durable Object and waits
 * for the result: the same path the QueueDispatcher takes, for tests and
 * manual drains. Body: `{ queue_name, batch_size? }`.
 */
app.post('/run', middlewareAPISecret, async (c) => {
  const body = await parseBody<{ queue_name?: unknown, batch_size?: unknown }>(c)
  const queueName = body?.queue_name
  const batchSize = body?.batch_size
  if (typeof queueName !== 'string' || queueName.length === 0)
    throw simpleError('missing_or_invalid_queue_name', 'Missing or invalid queue_name in body', { body })
  if (batchSize !== undefined && (typeof batchSize !== 'number' || batchSize <= 0))
    throw simpleError('invalid_batch_size', 'batch_size must be a positive number', { batchSize })
  const env = c.env as Bindings
  // Same guard as the dispatcher: alpha (prod database) and an environment
  // stopped by removing QUEUE_DISPATCHER must not run queues.
  if (!env.QUEUE_DISPATCHER)
    throw simpleError('queue_dispatcher_disabled', 'Queues do not run in this environment (no QUEUE_DISPATCHER binding)')
  const namespace = env.QUEUE_CONSUMER
  if (!namespace)
    throw simpleError('queue_consumer_binding_missing', 'QUEUE_CONSUMER binding is required')

  const stub = namespace.get(namespace.idFromName(queueName))
  const response = await stub.fetch(QUEUE_CONSUMER_RUN_URL, {
    method: 'POST',
    body: JSON.stringify(batchSize === undefined ? { queueName } : { queueName, batchSize }),
  })
  return new Response(response.body, { status: response.status, headers: { 'content-type': 'application/json' } })
})
