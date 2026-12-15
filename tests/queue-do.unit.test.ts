import { Hono } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { QueueConsumer, QueueMessage } from '../cloudflare_workers/api/index.ts'
import { createQueueMessage, MESSAGE_BACKGROUND_TIMEOUT_MS, MESSAGE_RESET_REASON, messageDurableObjectDispatcher } from '../cloudflare_workers/api/queue_do.ts'
import { cloudlogErr } from '../supabase/functions/_backend/utils/logging.ts'
import { backgroundTask } from '../supabase/functions/_backend/utils/utils.ts'
import { readWorkerConfigs } from '../scripts/lib/cloudflare-config.ts'

// Run backgroundTask as on Cloudflare: work goes to executionCtx.waitUntil.
vi.mock('hono/adapter', async importOriginal => ({
  ...(await importOriginal<typeof import('hono/adapter')>()),
  getRuntimeKey: () => 'workerd',
}))

vi.mock('../supabase/functions/_backend/utils/logging.ts', async importOriginal => ({
  ...(await importOriginal<typeof import('../supabase/functions/_backend/utils/logging.ts')>()),
  cloudlogErr: vi.fn(),
}))

afterEach(() => {
  vi.useRealTimers()
  vi.mocked(cloudlogErr).mockClear()
})

function fakeState() {
  return { abort: vi.fn((reason?: string) => {
    throw new Error(reason)
  }) }
}

function runRequest(run: Record<string, unknown>) {
  return new Request('https://queue-message.capgo.internal/run', { method: 'POST', body: JSON.stringify(run) })
}

function messageObject(app: Hono, env: Record<string, unknown> = {}) {
  const Message = createQueueMessage(app as never)
  const state = fakeState()
  return { message: new Message(state as never, env as never), state }
}

describe('QueueMessage', () => {
  it('runs the trigger in-process and answers once its background work is done', async () => {
    let backgroundDone = false
    const app = new Hono()
    app.post('/triggers/sample', async (c) => {
      await backgroundTask(c, new Promise<void>(resolve => setTimeout(() => {
        backgroundDone = true
        resolve()
      }, 20)))
      return c.json({ msgId: c.req.header('x-capgo-queue-msg-id'), body: await c.req.json() }, 202)
    })
    const { message } = messageObject(app)

    const response = await message.fetch(runRequest({ functionName: 'sample', body: { a: 1 }, headers: { 'x-capgo-queue-msg-id': '7' } }))

    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({ msgId: '7', body: { a: 1 } })
    expect(backgroundDone).toBe(true)
  })

  it('stops waiting for background work after the Worker waitUntil cap', async () => {
    vi.useFakeTimers()
    const app = new Hono()
    app.post('/triggers/stuck', async (c) => {
      await backgroundTask(c, new Promise(() => {}))
      return c.json({ ok: true })
    })
    const { message } = messageObject(app)

    const pending = message.fetch(runRequest({ functionName: 'stuck', body: {}, headers: {} }))
    await vi.advanceTimersByTimeAsync(MESSAGE_BACKGROUND_TIMEOUT_MS)
    const response = await pending

    expect(response.status).toBe(200)
    expect(cloudlogErr).toHaveBeenCalledWith(expect.objectContaining({ message: 'queue_message_background_timeout', functionName: 'stuck' }))
  })

  it('resets itself on /reset', async () => {
    const { message, state } = messageObject(new Hono())
    await expect(message.fetch(new Request('https://queue-message.capgo.internal/reset', { method: 'POST' }))).rejects.toThrow(MESSAGE_RESET_REASON)
    expect(state.abort).toHaveBeenCalledWith(MESSAGE_RESET_REASON)
  })

  it('refuses function names that are not a trigger name', async () => {
    const app = new Hono()
    const handler = vi.fn()
    app.all('*', handler)
    const { message } = messageObject(app)

    const response = await message.fetch(runRequest({ functionName: '../private/log_as', body: {}, headers: {} }))

    expect(response.status).toBe(400)
    expect(handler).not.toHaveBeenCalled()
  })

  it('is wired to the API worker triggers', async () => {
    const message = new QueueMessage(fakeState() as never, {} as never)
    const response = await message.fetch(runRequest({ functionName: 'ok', body: {}, headers: { 'content-type': 'application/json' } }))
    expect(response.status).toBe(200)
  })
})

function fakeNamespace(fetchImpl: (url: string, init?: RequestInit) => Promise<Response>) {
  const names: string[] = []
  const calls: string[] = []
  const stubs = { count: 0 }
  const namespace = {
    idFromName: (name: string) => {
      names.push(name)
      return name
    },
    get: () => (stubs.count++, {
      fetch: async (url: string, init?: RequestInit) => {
        calls.push(new URL(url).pathname)
        return fetchImpl(url, init)
      },
    }),
  }
  return { namespace: namespace as never, names, calls, stubs }
}

const triggerRequest = {
  functionName: 'on_app_create',
  body: { record: { id: 1 } },
  headers: { apisecret: 'secret' },
  metadata: { queueName: 'on_app_create', msgId: 12, readCount: 3 },
  timeoutMs: 15_000,
}

describe('messageDurableObjectDispatcher', () => {
  it('runs one message on its own object, then resets that object', async () => {
    let runBody: unknown
    const { namespace, names, calls, stubs } = fakeNamespace(async (url, init) => {
      if (url.endsWith('/reset'))
        throw new Error(MESSAGE_RESET_REASON)
      runBody = JSON.parse(String(init?.body))
      return Response.json({ status: 'ok' }, { status: 202 })
    })

    const response = await messageDurableObjectDispatcher(namespace)(triggerRequest)

    expect(names).toEqual(['on_app_create:12:3'])
    expect(runBody).toEqual({ functionName: 'on_app_create', body: { record: { id: 1 } }, headers: { apisecret: 'secret' } })
    expect(calls).toEqual(['/run', '/reset'])
    // The reset goes through a fresh stub: a stub whose call threw cannot be reused.
    expect(stubs.count).toBe(2)
    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({ status: 'ok' })
    expect(cloudlogErr).not.toHaveBeenCalled()
  })

  it('logs a reset that failed for another reason', async () => {
    const { namespace } = fakeNamespace(async (url) => {
      if (url.endsWith('/reset'))
        throw new Error('object unreachable')
      return Response.json({ status: 'ok' })
    })

    const response = await messageDurableObjectDispatcher(namespace)(triggerRequest)

    expect(response.status).toBe(200)
    expect(cloudlogErr).toHaveBeenCalledWith(expect.objectContaining({ message: 'queue_message_reset_failed', key: 'on_app_create:12:3' }))
  })

  it('fails the message after its timeout plus the background cap, and still resets the object', async () => {
    vi.useFakeTimers()
    const { namespace, calls } = fakeNamespace(async (url) => {
      if (url.endsWith('/reset'))
        throw new Error(MESSAGE_RESET_REASON)
      return new Promise<Response>(() => {})
    })

    const pending = messageDurableObjectDispatcher(namespace)(triggerRequest)
    const outcome = pending.catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(triggerRequest.timeoutMs + MESSAGE_BACKGROUND_TIMEOUT_MS)
    const error = await outcome as { cause?: { error?: string } }

    expect(error.cause?.error).toBe('queue_message_do_failed')
    expect(calls).toEqual(['/run', '/reset'])
  })
})

describe('QueueConsumer', () => {
  it('needs the QUEUE_MESSAGE binding', async () => {
    const consumer = new QueueConsumer({} as never, { API_SECRET: 'secret' } as never)
    const response = await consumer.fetch(new Request('https://queue-consumer.capgo.internal/run', { method: 'POST', body: JSON.stringify({ queueName: 'on_app_create' }) }))
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'queue_message_binding_missing' })
  })

  it('only serves POST /run', async () => {
    const consumer = new QueueConsumer({} as never, {} as never)
    const response = await consumer.fetch(new Request('https://queue-consumer.capgo.internal/other'))
    expect(response.status).toBe(404)
  })
})

describe('queue Durable Object config', () => {
  it('stores every class in SQLite, in every mode', async () => {
    for (const [mode, config] of Object.entries(await readWorkerConfigs('api'))) {
      expect(config.exports, mode).toEqual(Object.fromEntries(['ConsoleEvents', 'QueueDispatcher', 'QueueConsumer', 'QueueMessage']
        .map(className => [className, { type: 'durable-object', storage: 'sqlite' }])))
    }
  })

  it('binds them in every mode that runs the queue dispatcher', async () => {
    const modes = Object.entries(await readWorkerConfigs('api')).filter(([, config]) => config.durable_objects?.bindings?.some(binding => binding.name === 'QUEUE_DISPATCHER'))
    expect(modes.map(([name]) => name).sort()).toEqual(['local', 'preprod', 'prod', 'selfhost'])
    for (const [, { name: script_name, durable_objects }] of modes) {
      expect(durable_objects?.bindings).toContainEqual({ name: 'QUEUE_CONSUMER', class_name: 'QueueConsumer', script_name })
      expect(durable_objects?.bindings).toContainEqual({ name: 'QUEUE_MESSAGE', class_name: 'QueueMessage', script_name })
    }
  })

  it('runs no queue dispatcher in alpha: it shares the prod database, so it would run prod queues on alpha code', async () => {
    const { alpha } = await readWorkerConfigs('api')
    expect(alpha?.durable_objects?.bindings?.map(binding => binding.name)).not.toContain('QUEUE_DISPATCHER')
  })

  it('routes the cache purge and plugin state sync wakeups to the API worker in every mode that runs the queue dispatcher', async () => {
    const routing = Object.entries(await readWorkerConfigs('api')).filter(([, config]) => config.vars?.QUEUE_DO_ROUTING !== undefined)
    expect(routing.map(([name, config]) => [name, config.vars?.QUEUE_DO_ROUTING]).sort()).toEqual([['local', 'on'], ['preprod', 'on'], ['prod', 'on'], ['selfhost', 'on']])
  })
})
