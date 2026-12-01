import { afterEach, describe, expect, it, vi } from 'vitest'
import { backgroundTask, canRunInBackground, WAIT_FOR_COMPLETION_HEADER } from '../supabase/functions/_backend/utils/utils.ts'

const runtimeKey = vi.hoisted(() => ({ value: 'node' }))

vi.mock('hono/adapter', async importOriginal => ({
  ...(await importOriginal<typeof import('hono/adapter')>()),
  getRuntimeKey: () => runtimeKey.value,
}))

function createContext({ apiSecret, completionHeader = false, executionCtx }: {
  apiSecret?: string
  completionHeader?: boolean
  executionCtx?: { waitUntil: (promise: Promise<unknown>) => void }
} = {}) {
  return {
    env: {},
    get(key: string) {
      return key === 'APISecret' ? apiSecret : undefined
    },
    req: {
      header(key: string) {
        return completionHeader && key === WAIT_FOR_COMPLETION_HEADER ? 'true' : undefined
      },
    },
    get executionCtx() {
      if (!executionCtx)
        throw new Error('This context has no ExecutionContext')
      return executionCtx
    },
  } as any
}

afterEach(() => {
  vi.unstubAllEnvs()
  runtimeKey.value = 'node'
})

async function expectAwaited(result: unknown, task: Promise<unknown>) {
  expect(result).toBe(task)
  await expect(result).resolves.toBe('completed')
}

describe('backgroundTask outside workerd (Node)', () => {
  it('awaits the task: there is no background scheduler', async () => {
    const task = Promise.resolve('completed')

    await expectAwaited(backgroundTask(createContext(), task), task)
  })

  it('awaits each request task when the test runtime disables background functions', async () => {
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    const task = Promise.resolve('completed')

    await expectAwaited(backgroundTask(createContext(), task), task)
  })
})

describe('backgroundTask on workerd', () => {
  it('uses waitUntil when the context has an ExecutionContext', async () => {
    runtimeKey.value = 'workerd'
    const waitUntil = vi.fn()
    const task = Promise.resolve('completed')

    const result = backgroundTask(createContext({ executionCtx: { waitUntil } }), task)

    await expect(result).resolves.toBeNull()
    expect(waitUntil).toHaveBeenCalledWith(task)
  })

  it('keeps an untrusted completion header in the background', async () => {
    runtimeKey.value = 'workerd'
    const waitUntil = vi.fn()
    const task = Promise.resolve('completed')

    const result = backgroundTask(createContext({ completionHeader: true, executionCtx: { waitUntil } }), task)

    await expect(result).resolves.toBeNull()
    expect(waitUntil).toHaveBeenCalledWith(task)
  })

  it('awaits a completion header only after internal secret validation', async () => {
    runtimeKey.value = 'workerd'
    const waitUntil = vi.fn()
    const task = Promise.resolve('completed')

    await expectAwaited(backgroundTask(createContext({ apiSecret: 'verified-secret', completionHeader: true, executionCtx: { waitUntil } }), task), task)
    expect(waitUntil).not.toHaveBeenCalled()
  })

  it('returns the task instead of throwing when no ExecutionContext exists (Durable Object router)', async () => {
    runtimeKey.value = 'workerd'
    const task = Promise.resolve('completed')

    await expectAwaited(backgroundTask(createContext(), task), task)
  })
})

describe('canRunInBackground', () => {
  afterEach(() => {
    runtimeKey.value = 'node'
    runtime.EdgeRuntime = originalEdgeRuntime
  })

  it('is false without a waitUntil facility', () => {
    runtime.EdgeRuntime = undefined
    expect(canRunInBackground(createContext())).toBe(false)
  })

  it('is true on the edge runtime with waitUntil', () => {
    runtime.EdgeRuntime = { waitUntil: vi.fn() }
    expect(canRunInBackground(createContext())).toBe(true)
  })

  it('follows the Workers execution context', () => {
    runtimeKey.value = 'workerd'
    expect(canRunInBackground(createContext())).toBe(false)
    expect(canRunInBackground(createContext({ executionCtx: { waitUntil: vi.fn() } }))).toBe(true)
  })
})
