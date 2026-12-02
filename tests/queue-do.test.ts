import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createQueueMessage, QueueConsumer } from '../cloudflare_workers/api/queue_do.ts'
import { middlewareAPISecret } from '../supabase/functions/_backend/utils/hono.ts'
import { getPostgresClient, POSTGRES_URL } from './test-utils.ts'

// Run pg.ts, getEnv and backgroundTask as on Cloudflare: Hyperdrive Clients, c.env, waitUntil.
vi.mock('hono/adapter', async importOriginal => ({
  ...(await importOriginal<typeof import('hono/adapter')>()),
  getRuntimeKey: () => 'workerd',
}))

const API_SECRET = 'queue-do-test-secret'
const queueName = `queue_do_${randomUUID().replace(/-/g, '').slice(0, 12)}`

// Stands in for the API worker: the Message DO runs these routes in-process.
const triggers = new Hono()
triggers.use('/triggers/*', middlewareAPISecret)
triggers.post('/triggers/queue_do_ok', c => c.json({ status: 'ok' }))
triggers.post('/triggers/queue_do_fail', c => c.json({ error: 'queue_do_fail', message: 'expected failure' }, 500))
const QueueMessage = createQueueMessage(triggers as never)

// A Durable Object namespace in memory: one QueueMessage per name, reset like ctx.abort().
function messageNamespace() {
  const runs: string[] = []
  const resets: string[] = []
  const namespace = {
    idFromName: (name: string) => name,
    get: (name: string) => {
      const state = { abort: (reason?: string) => {
        resets.push(name)
        throw new Error(reason)
      } }
      const message = new QueueMessage(state as never, env as never)
      return {
        fetch: (url: string, init?: RequestInit) => {
          if (url.endsWith('/run'))
            runs.push(name)
          return message.fetch(new Request(url, init))
        },
      }
    },
  }
  return { namespace, runs, resets }
}

const messages = messageNamespace()
const env = {
  API_SECRET,
  HYPERDRIVE_CAPGO_DIRECT_EU: { connectionString: POSTGRES_URL },
  QUEUE_MESSAGE: messages.namespace,
}

async function send(functionName: string): Promise<number> {
  const db = await getPostgresClient()
  const { rows } = await db.query<{ msg_id: string }>('SELECT pgmq.send($1, $2::jsonb) AS msg_id', [queueName, JSON.stringify({ function_name: functionName, function_type: 'cloudflare', payload: { test: true } })])
  return Number(rows[0].msg_id)
}

beforeAll(async () => {
  // getEnv reads process.env under Node (hono's env() ignores the mocked runtime key).
  vi.stubEnv('API_SECRET', API_SECRET)
  const db = await getPostgresClient()
  await db.query('SELECT pgmq.create($1)', [queueName])
})

afterAll(async () => {
  vi.unstubAllEnvs()
  const db = await getPostgresClient()
  await db.query('SELECT pgmq.drop_queue($1)', [queueName])
  await db.end()
})

describe('QueueConsumer with QueueMessage objects on a real pgmq queue', () => {
  it('runs each message on its own object, then deletes, archives or keeps it like /sync', async () => {
    const db = await getPostgresClient()
    const okIds = [await send('queue_do_ok'), await send('queue_do_ok')]
    const failId = await send('queue_do_fail')
    const exhaustedId = await send('queue_do_ok')
    // Past the 5-read budget: archived without being run.
    await db.query(`UPDATE pgmq.q_${queueName} SET read_ct = 5 WHERE msg_id = $1`, [exhaustedId])

    const consumer = new QueueConsumer({} as never, env as never)
    const response = await consumer.fetch(new Request('https://queue-consumer.capgo.internal/run', {
      method: 'POST',
      body: JSON.stringify({ queueName }),
    }))

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      archivedCount: 1,
      failedCount: 1,
      processedCount: 3,
      readSucceeded: true,
      successCount: 2,
    })

    const expectedRuns = [...okIds, failId].map(id => `${queueName}:${id}:1`).sort()
    expect([...messages.runs].sort()).toEqual(expectedRuns)
    // Every object that ran a message was reset afterwards.
    expect([...messages.resets].sort()).toEqual(expectedRuns)

    const { rows: left } = await db.query<{ msg_id: string }>(`SELECT msg_id FROM pgmq.q_${queueName}`)
    expect(left.map(row => Number(row.msg_id))).toEqual([failId])
    const { rows: archived } = await db.query<{ msg_id: string }>(`SELECT msg_id FROM pgmq.a_${queueName}`)
    expect(archived.map(row => Number(row.msg_id))).toEqual([exhaustedId])
  })
})
