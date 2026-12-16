import { afterEach, describe, expect, it, vi } from 'vitest'
import { app } from '../cloudflare_workers/api/queue_consumer_run.ts'

function consumerNamespace() {
  const calls: { name: string, body: unknown }[] = []
  const namespace = {
    idFromName: (name: string) => ({ name }),
    get: (id: { name: string }) => ({
      fetch: async (_url: string, init: RequestInit) => {
        calls.push({ name: id.name, body: JSON.parse(init.body as string) })
        return Response.json({ readSucceeded: true, processedCount: 0 })
      },
    }),
  }
  return { namespace, calls }
}

function run(env: Record<string, unknown>, body: unknown = { queue_name: 'cron_email', batch_size: 10 }) {
  return app.request('/run', { method: 'POST', headers: { 'apisecret': 'secret', 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, { API_SECRET: 'secret', ...env })
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('POST /triggers/queue_consumer/run', () => {
  it('runs one awaited batch on the queue\'s QueueConsumer', async () => {
    // Hono reads process.env in Node, so the bindings argument is not enough.
    vi.stubEnv('API_SECRET', 'secret')
    const { namespace, calls } = consumerNamespace()

    const response = await run({ QUEUE_DISPATCHER: {}, QUEUE_CONSUMER: namespace })

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ readSucceeded: true, processedCount: 0 })
    expect(calls).toEqual([{ name: 'cron_email', body: { queueName: 'cron_email', batchSize: 10 } }])
  })

  it('refuses where no queue dispatcher runs (alpha, or an emergency stop)', async () => {
    vi.stubEnv('API_SECRET', 'secret')
    const { namespace, calls } = consumerNamespace()

    const response = await run({ QUEUE_CONSUMER: namespace })

    expect(response.ok).toBe(false)
    expect(calls).toEqual([])
  })
})
