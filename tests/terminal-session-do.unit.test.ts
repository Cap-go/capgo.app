/**
 * Loads the TerminalSession Durable Object class itself (agents McpAgent base stubbed) and checks
 * the wiring of the two billing/clock fixes:
 * - alarm() retries a failed finish with the saved original teardown time;
 * - onStart() seeds the session clock from the DB reservation started_at.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TERMINAL_DEFAULT_SESSION_MINUTES, TERMINAL_IDLE_MS } from '../cloudflare_workers/terminal/lib/constants.ts'

const finalizeMock = vi.hoisted(() => vi.fn())
const boatMock = vi.hoisted(() => ({
  createBoatSandbox: vi.fn(),
  waitForBoatSandboxReady: vi.fn(),
  execBoatCommand: vi.fn(),
  streamBoatCommand: vi.fn(),
  deleteBoatSandbox: vi.fn(),
}))

vi.mock('../cloudflare_workers/terminal/lib/boat.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../cloudflare_workers/terminal/lib/boat.ts')>()
  return { ...actual, ...boatMock }
})

const SANDBOX_ID = 'bx_test0001'

vi.mock('agents/mcp', () => ({
  McpAgent: class {
    ctx: unknown
    env: unknown
    props: unknown
    #state: unknown
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx
      this.env = env
    }

    get state() {
      return this.#state ?? (this as unknown as { initialState: unknown }).initialState
    }

    setState(next: unknown) {
      this.#state = next
    }

    async onStart(props?: unknown) {
      if (props)
        this.props = props
      await (this as unknown as { init: () => Promise<void> }).init()
    }

    connections: Array<{ close: (code?: number, reason?: string) => void }> = []

    getConnections() {
      return this.connections
    }

    broadcast() {}
  },
}))

vi.mock('../cloudflare_workers/terminal/lib/apikey.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../cloudflare_workers/terminal/lib/apikey.ts')>()
  return { ...actual, finalizeTerminalSession: finalizeMock }
})

function fakeCtx() {
  const data = new Map<string, unknown>()
  const alarms: number[] = []
  return {
    alarms,
    data,
    ctx: {
      storage: {
        get: async (key: string) => data.get(key),
        put: async (key: string, value: unknown) => {
          data.set(key, value)
        },
        delete: async (key: string | string[]) => {
          if (Array.isArray(key))
            return key.filter(k => data.delete(k)).length
          return data.delete(key)
        },
        deleteAlarm: async () => { alarms.length = 0 },
        setAlarm: async (ms: number) => {
          alarms.push(ms)
        },
        // The real deleteAll() also drops the agents SDK's SQL tables; the session must never call it.
        deleteAll: async () => {
          throw new Error('deleteAll must not be called')
        },
      },
    },
  }
}

async function newSession(extraEnv: Record<string, unknown> = {}) {
  const { TerminalSession } = await import('../cloudflare_workers/terminal/terminal_session.ts')
  const fake = fakeCtx()
  const env: Record<string, unknown> = { HYPERDRIVE_CAPGO_DIRECT_EU: { connectionString: 'postgres://unused' }, ...extraEnv }
  const Ctor = TerminalSession as unknown as new (ctx: unknown, env: unknown) => InstanceType<typeof TerminalSession>
  return { session: new Ctor(fake.ctx, env), env, ...fake }
}

/** Key id recorded as the creator in tests that are not about the creator check. */
const CREATOR_KEY = '7'

const SESSION = {
  sessionKey: '00000000-0000-4000-8000-000000000001:com.test.do:s1',
  orgId: '00000000-0000-4000-8000-000000000001',
  appId: 'com.test.do',
}

beforeEach(() => {
  vi.useFakeTimers()
  finalizeMock.mockReset()
  for (const mock of Object.values(boatMock))
    mock.mockReset()
  boatMock.createBoatSandbox.mockResolvedValue({ id: SANDBOX_ID, state: 'provisioned' })
  boatMock.waitForBoatSandboxReady.mockResolvedValue({ id: SANDBOX_ID, state: 'ready' })
  boatMock.execBoatCommand.mockResolvedValue({ exitCode: 0, stdout: '', stderr: '', timedOut: false })
  boatMock.streamBoatCommand.mockResolvedValue({ exitCode: 0, timedOut: false, stopped: false })
  boatMock.deleteBoatSandbox.mockResolvedValue(undefined)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('TerminalSession durable object', () => {
  it('alarm() retries a failed finish with the saved original teardown time', async () => {
    const teardownAt = Date.UTC(2026, 10, 27, 12, 0, 0)
    vi.setSystemTime(teardownAt)
    const { session, alarms, data } = await newSession()
    session.props = SESSION
    finalizeMock
      .mockRejectedValueOnce(new Error('db down'))
      .mockResolvedValueOnce({ billedMinutes: 3, finalized: true })

    await session.teardown('client_end')
    expect(alarms.at(-1)).toBe(teardownAt + 30_000)

    vi.setSystemTime(teardownAt + 30_000)
    await session.alarm()

    expect(finalizeMock).toHaveBeenCalledTimes(2)
    expect(finalizeMock.mock.calls[1].slice(1)).toEqual([SESSION.sessionKey, 'client_end', teardownAt])
    expect([...data.keys()]).toEqual(['terminal_session_ended'])
  })

  it('alarm() retries a failing finish every 30 s 5 times, then hourly with the original teardown time', async () => {
    const teardownAt = Date.UTC(2026, 10, 27, 12, 0, 0)
    vi.setSystemTime(teardownAt)
    const { session, alarms, data } = await newSession()
    session.props = SESSION
    finalizeMock.mockRejectedValue(new Error('db down'))

    await session.teardown('client_end')
    for (let i = 1; i <= 4; i++) {
      vi.setSystemTime(teardownAt + i * 30_000)
      await session.alarm()
    }

    expect(finalizeMock).toHaveBeenCalledTimes(5)
    expect(alarms.at(-1)).toBe(teardownAt + 4 * 30_000 + 60 * 60_000)
    expect(JSON.parse(data.get('terminal_pending_finish') as string)).toEqual({ reason: 'client_end', endedAtMs: teardownAt, attempts: 5, exhausted: false, nextAttemptAtMs: teardownAt + 4 * 30_000 + 60 * 60_000 })

    // The database is back an hour later: the finish bills up to the original teardown.
    finalizeMock.mockReset()
    finalizeMock.mockResolvedValueOnce({ billedMinutes: 1, finalized: true })
    vi.setSystemTime(teardownAt + 4 * 30_000 + 60 * 60_000)
    await session.alarm()
    expect(finalizeMock.mock.calls[0]!.slice(1)).toEqual([SESSION.sessionKey, 'client_end', teardownAt])
    expect([...data.keys()]).toEqual(['terminal_session_ended'])
  })

  it('onStart() lets an ended session with a pending finish wake, so alarm() can retry', async () => {
    const teardownAt = Date.UTC(2026, 10, 27, 12, 0, 0)
    vi.setSystemTime(teardownAt)
    const { session } = await newSession()
    session.props = SESSION
    finalizeMock
      .mockRejectedValueOnce(new Error('db down'))
      .mockResolvedValueOnce({ billedMinutes: 1, finalized: true })
    await session.teardown('client_end')
    expect(session.state.ended).toBe(true)

    // Cold wake for the retry alarm: the agents lifecycle calls onStart first.
    vi.setSystemTime(teardownAt + 30_000)
    await expect(session.onStart(SESSION)).resolves.toBeUndefined()
    await session.alarm()
    expect(finalizeMock.mock.calls[1].slice(1)).toEqual([SESSION.sessionKey, 'client_end', teardownAt])

    // Without a pending finish an ended session still refuses to start.
    await expect(session.onStart(SESSION)).rejects.toThrow('session_ended')
  })

  it('teardown() keeps state and retries when the VM delete fails after the DB finish', async () => {
    const teardownAt = Date.UTC(2026, 10, 27, 12, 0, 0)
    vi.setSystemTime(teardownAt)
    const { session, alarms, data } = await newSession()
    session.props = SESSION
    data.set('terminal_boat_sandbox_id', SANDBOX_ID)
    const destroy = boatMock.deleteBoatSandbox.mockRejectedValueOnce(new Error('destroy failed')).mockResolvedValueOnce(undefined)
    finalizeMock.mockResolvedValue({ billedMinutes: 1, finalized: true })

    await session.teardown('client_end')
    expect(finalizeMock).toHaveBeenCalledTimes(1)
    expect(data.size).toBeGreaterThan(0)
    expect(alarms.at(-1)).toBe(teardownAt + 30_000)

    // Cold wake for the retry alarm: onStart must not refuse, and the alarm only retries the destroy.
    vi.setSystemTime(teardownAt + 30_000)
    await expect(session.onStart(SESSION)).resolves.toBeUndefined()
    await session.alarm()
    expect(destroy).toHaveBeenCalledTimes(2)
    expect(destroy).toHaveBeenLastCalledWith(expect.anything(), SANDBOX_ID)
    expect(finalizeMock).toHaveBeenCalledTimes(1)
    expect([...data.keys()]).toEqual(['terminal_session_ended'])
  })

  it('after a failed finish, a successful finish retry and a failed destroy, the next alarm only retries the destroy', async () => {
    const teardownAt = Date.UTC(2026, 10, 27, 12, 0, 0)
    vi.setSystemTime(teardownAt)
    const { session, data } = await newSession()
    session.props = SESSION
    data.set('terminal_boat_sandbox_id', SANDBOX_ID)
    boatMock.deleteBoatSandbox
      .mockRejectedValueOnce(new Error('destroy failed'))
      .mockRejectedValueOnce(new Error('destroy failed again'))
      .mockResolvedValueOnce(undefined)
    finalizeMock
      .mockRejectedValueOnce(new Error('db down'))
      .mockResolvedValue({ billedMinutes: 1, finalized: true })

    await session.teardown('client_end') // finish fails, destroy fails
    vi.setSystemTime(teardownAt + 30_000)
    await session.alarm() // finish retry succeeds, destroy fails again
    vi.setSystemTime(teardownAt + 60_000)
    await session.alarm() // destroy only

    expect(finalizeMock).toHaveBeenCalledTimes(2)
    expect(boatMock.deleteBoatSandbox).toHaveBeenCalledTimes(3)
    expect([...data.keys()]).toEqual(['terminal_session_ended'])
  })

  it('ensureSandbox() serializes setup: one VM create and one root bootstrap before any call proceeds', async () => {
    vi.useRealTimers()
    const { session, data } = await newSession()
    session.props = SESSION
    let releaseBootstrap!: () => void
    boatMock.execBoatCommand.mockImplementationOnce(() => new Promise((resolve) => {
      releaseBootstrap = () => resolve({ exitCode: 0, stdout: 'v24.22.1', stderr: '', timedOut: false })
    }))

    const first = session.ensureSandbox()
    const second = session.ensureSandbox()
    await vi.waitFor(() => expect(boatMock.execBoatCommand).toHaveBeenCalledTimes(1))
    expect(data.get('terminal_boat_sandbox_ready')).toBeUndefined()
    releaseBootstrap()
    await expect(Promise.all([first, second])).resolves.toEqual([SANDBOX_ID, SANDBOX_ID])

    expect(boatMock.createBoatSandbox).toHaveBeenCalledTimes(1)
    const create = boatMock.createBoatSandbox.mock.calls[0]![1] as { ttlSeconds: number, idempotencyKey: string, labels: Record<string, string> }
    expect(create.idempotencyKey).toMatch(/^capgo-terminal:[0-9a-f]{32}:0$/)
    expect(create.labels.app).toBe('capgo-terminal')
    expect(create.ttlSeconds).toBe(TERMINAL_DEFAULT_SESSION_MINUTES * 60 + 15 * 60)
    expect(boatMock.execBoatCommand.mock.calls[0]![2]).toMatchObject({ user: 'root' })
    expect(boatMock.execBoatCommand.mock.calls[0]![2].command).toContain('useradd')
    expect(data.get('terminal_boat_sandbox_ready')).toBe(SANDBOX_ID)
    // Ready: later calls neither create nor bootstrap again.
    await session.ensureSandbox()
    expect(boatMock.createBoatSandbox).toHaveBeenCalledTimes(1)
    expect(boatMock.execBoatCommand).toHaveBeenCalledTimes(1)
  })

  it('labels a new VM with the worker version, stores it and logs the session hash only', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { session, data } = await newSession({ CF_VERSION_METADATA: { id: 'version-a', tag: '', timestamp: '' } })
    session.props = SESSION
    await session.ensureSandbox()

    const { labels } = boatMock.createBoatSandbox.mock.calls[0]![1] as { labels: Record<string, string> }
    expect(labels).toEqual({
      app: 'capgo-terminal',
      session: expect.stringMatching(/^[0-9a-f]{32}$/),
      worker_version: 'version-a',
      git_layout: 'scope-v2',
    })
    expect(data.get('terminal_boat_sandbox_origin')).toEqual({ workerVersionId: 'version-a', gitLayout: 'scope-v2' })
    expect(log.mock.calls.map(([line]) => JSON.parse(line as string))).toEqual([{
      event: 'terminal_sandbox_created',
      sandbox_id: SANDBOX_ID,
      session: labels.session,
      worker_version_id: 'version-a',
    }])
    expect(log.mock.calls[0]![0]).not.toContain(SESSION.sessionKey)
  })

  it.each([
    ['no binding', {}],
    ['an empty id', { CF_VERSION_METADATA: { id: '' } }],
  ])('labels the VM "unknown" with %s and still starts', async (_name, extraEnv) => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { session } = await newSession(extraEnv)
    session.props = SESSION
    await expect(session.ensureSandbox()).resolves.toBe(SANDBOX_ID)
    expect(boatMock.createBoatSandbox.mock.calls[0]![1]).toMatchObject({ labels: { worker_version: 'unknown', git_layout: 'scope-v2' } })
  })

  it('a create retried after a deploy sends the same body; a replacement VM gets the new version', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { BoatApiError } = await import('../cloudflare_workers/terminal/lib/boat.ts')
    const { session, env, data } = await newSession({ CF_VERSION_METADATA: { id: 'version-a' } })
    session.props = SESSION
    boatMock.createBoatSandbox.mockRejectedValueOnce(new Error('boat_request_timeout'))
    await expect(session.ensureSandbox()).rejects.toThrow('boat_request_timeout')

    env.CF_VERSION_METADATA = { id: 'version-b' }
    boatMock.waitForBoatSandboxReady.mockRejectedValueOnce(new BoatApiError('gone', 404))
    await expect(session.ensureSandbox()).rejects.toThrow('gone')
    // Boat answers 409 to a known idempotency key with a different body.
    expect(boatMock.createBoatSandbox.mock.calls[1]![1]).toEqual(boatMock.createBoatSandbox.mock.calls[0]![1])
    expect(data.get('terminal_boat_sandbox_origin')).toBeUndefined()

    await session.ensureSandbox()
    expect(boatMock.createBoatSandbox.mock.calls[2]![1]).toMatchObject({ labels: { worker_version: 'version-b' } })
  })

  it('recovers a VM that a worker without version labels created, with the same key', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { BoatApiError } = await import('../cloudflare_workers/terminal/lib/boat.ts')
    const { session, data } = await newSession({ CF_VERSION_METADATA: { id: 'version-b' } })
    session.props = SESSION
    boatMock.createBoatSandbox.mockRejectedValueOnce(new BoatApiError('reused', 409, 'idempotency_key_reused'))

    await expect(session.ensureSandbox()).resolves.toBe(SANDBOX_ID)
    const [first, second] = boatMock.createBoatSandbox.mock.calls.map(call => call[1] as { labels: Record<string, string> })
    expect(second).toEqual({ ...first, labels: { app: 'capgo-terminal', session: first!.labels.session } })
    expect(data.get('terminal_boat_sandbox_origin')).toEqual({ workerVersionId: 'unknown', gitLayout: 'unknown' })
    expect(JSON.parse(log.mock.calls[0]![0] as string)).toMatchObject({ sandbox_id: SANDBOX_ID, worker_version_id: 'unknown' })
  })

  it('retries a refused create with the old labels once, and only for a reused key', async () => {
    const { BoatApiError } = await import('../cloudflare_workers/terminal/lib/boat.ts')
    const { session, data } = await newSession({ CF_VERSION_METADATA: { id: 'version-b' } })
    session.props = SESSION
    boatMock.createBoatSandbox.mockRejectedValueOnce(new BoatApiError('busy', 409, 'idempotency_in_progress'))
    await expect(session.ensureSandbox()).rejects.toThrow('busy')
    expect(boatMock.createBoatSandbox).toHaveBeenCalledTimes(1)

    boatMock.createBoatSandbox.mockRejectedValue(new BoatApiError('reused', 409, 'idempotency_key_reused'))
    await expect(session.ensureSandbox()).rejects.toThrow('reused')
    expect(boatMock.createBoatSandbox).toHaveBeenCalledTimes(3)
    expect(data.get('terminal_boat_sandbox_origin')).toMatchObject({ workerVersionId: 'version-b' })
    expect(data.get('terminal_boat_sandbox_id')).toBeUndefined()
  })

  it('forgets a VM and moves to the next create key in one synchronous batch', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { BoatApiError } = await import('../cloudflare_workers/terminal/lib/boat.ts')
    const { session, ctx, data } = await newSession()
    session.props = SESSION
    boatMock.waitForBoatSandboxReady.mockRejectedValueOnce(new BoatApiError('gone', 404))
    let releaseDelete!: () => void
    const del = ctx.storage.delete
    ctx.storage.delete = ((key: string | string[]) => {
      void del(key)
      return new Promise<number>((resolve) => { releaseDelete = () => resolve(1) })
    }) as typeof ctx.storage.delete

    const setup = expect(session.ensureSandbox()).rejects.toThrow('gone')
    // The new generation is written before the delete resolves: nothing awaits between the two.
    await vi.waitFor(() => expect(data.get('terminal_boat_sandbox_generation')).toBe(1))
    expect(data.get('terminal_boat_sandbox_id')).toBeUndefined()
    releaseDelete()
    await setup
  })

  it('ensureSandbox() repeats the bootstrap on the same VM after a failed setup', async () => {
    vi.useRealTimers()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { session, data } = await newSession()
    session.props = SESSION
    boatMock.execBoatCommand.mockResolvedValueOnce({ exitCode: 1, stdout: '', stderr: 'useradd failed', timedOut: false })

    await expect(session.ensureSandbox()).rejects.toThrow('boat_sandbox_bootstrap_failed')
    expect(data.get('terminal_boat_sandbox_id')).toBe(SANDBOX_ID)
    expect(data.get('terminal_boat_sandbox_ready')).toBeUndefined()

    await expect(session.ensureSandbox()).resolves.toBe(SANDBOX_ID)
    expect(boatMock.createBoatSandbox).toHaveBeenCalledTimes(1)
    expect(boatMock.execBoatCommand).toHaveBeenCalledTimes(2)
  })

  it('replaces a VM that Boat lost mid-session with a new create key', async () => {
    vi.useRealTimers()
    const { BoatApiError } = await import('../cloudflare_workers/terminal/lib/boat.ts')
    const { session, data } = await newSession()
    data.set('terminal_creator_apikey_id', CREATOR_KEY)
    session.props = SESSION
    boatMock.streamBoatCommand.mockRejectedValueOnce(new BoatApiError('gone', 404))

    await expect(session.runCommand('ls', CREATOR_KEY)).rejects.toThrow('gone')
    expect(data.get('terminal_boat_sandbox_id')).toBeUndefined()
    expect(data.get('terminal_boat_sandbox_generation')).toBe(1)

    boatMock.createBoatSandbox.mockResolvedValueOnce({ id: 'bx_test0002', state: 'provisioned' })
    await expect(session.runCommand('ls', CREATOR_KEY)).resolves.toMatchObject({ exitCode: 0 })
    expect((boatMock.createBoatSandbox.mock.calls[1]![1] as { idempotencyKey: string }).idempotencyKey).toMatch(/:1$/)
    expect(boatMock.streamBoatCommand.mock.calls[1]![1]).toBe('bx_test0002')
  })

  it('replaces a VM that Boat lost, or that died, before its setup finished', async () => {
    vi.useRealTimers()
    const { BoatApiError } = await import('../cloudflare_workers/terminal/lib/boat.ts')
    const { session, data } = await newSession()
    session.props = SESSION
    // Lost while waiting for ready: forgotten, nothing to delete.
    boatMock.waitForBoatSandboxReady.mockRejectedValueOnce(new BoatApiError('gone', 404))
    await expect(session.ensureSandbox()).rejects.toThrow('gone')
    expect(data.get('terminal_boat_sandbox_id')).toBeUndefined()
    expect(data.get('terminal_boat_sandbox_generation')).toBe(1)
    expect(boatMock.deleteBoatSandbox).not.toHaveBeenCalled()

    // Failed for good: deleted, then forgotten.
    boatMock.createBoatSandbox.mockResolvedValueOnce({ id: 'bx_test0002', state: 'provisioned' })
    boatMock.waitForBoatSandboxReady.mockRejectedValueOnce(new Error('boat_sandbox_error'))
    await expect(session.ensureSandbox()).rejects.toThrow('boat_sandbox_error')
    expect(boatMock.deleteBoatSandbox).toHaveBeenCalledWith(expect.anything(), 'bx_test0002')
    expect(data.get('terminal_boat_sandbox_generation')).toBe(2)

    // The next call gets a fresh VM under a new create key.
    boatMock.createBoatSandbox.mockResolvedValueOnce({ id: 'bx_test0003', state: 'provisioned' })
    await expect(session.ensureSandbox()).resolves.toBe('bx_test0003')
    expect((boatMock.createBoatSandbox.mock.calls[2]![1] as { idempotencyKey: string }).idempotencyKey).toMatch(/:2$/)
  })

  it('a late 404 from a replaced VM keeps the replacement, and a dead VM that cannot be deleted is deleted at teardown', async () => {
    vi.useRealTimers()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { BoatApiError } = await import('../cloudflare_workers/terminal/lib/boat.ts')
    const { session, data } = await newSession()
    session.props = SESSION
    data.set('terminal_creator_apikey_id', CREATOR_KEY)
    // A call still holding the first VM id fails after that VM was already replaced.
    await session.ensureSandbox()
    data.set('terminal_boat_sandbox_id', 'bx_test0002')
    data.set('terminal_boat_sandbox_ready', 'bx_test0002')
    boatMock.streamBoatCommand.mockImplementationOnce(async (_env, sandboxId) => {
      // The replacement shows up while this call, made on the first VM, is still running.
      expect(sandboxId).toBe('bx_test0002')
      data.set('terminal_boat_sandbox_id', 'bx_test0004')
      data.set('terminal_boat_sandbox_ready', 'bx_test0004')
      throw new BoatApiError('gone', 404)
    })
    await expect(session.runCommand('ls', CREATOR_KEY)).rejects.toThrow('gone')
    expect(data.get('terminal_boat_sandbox_id')).toBe('bx_test0004')
    expect(data.get('terminal_boat_sandbox_generation')).toBeUndefined()

    // A VM that died during setup and could not be deleted stays listed for teardown.
    data.delete('terminal_boat_sandbox_id')
    data.delete('terminal_boat_sandbox_ready')
    boatMock.createBoatSandbox.mockResolvedValueOnce({ id: 'bx_test0003', state: 'provisioned' })
    boatMock.waitForBoatSandboxReady.mockRejectedValueOnce(new Error('boat_sandbox_stopped'))
    boatMock.deleteBoatSandbox.mockRejectedValueOnce(new Error('delete failed'))
    await expect(session.ensureSandbox()).rejects.toThrow('boat_sandbox_stopped')
    expect(data.get('terminal_boat_orphan_sandbox_ids')).toEqual(['bx_test0003'])
    boatMock.deleteBoatSandbox.mockClear()
    finalizeMock.mockResolvedValue({ billedMinutes: 0, finalized: true })
    await session.teardown('client_end')
    expect(boatMock.deleteBoatSandbox).toHaveBeenCalledWith(expect.anything(), 'bx_test0003')
  })

  it('refuses every tool call until the start records a creator', async () => {
    vi.useRealTimers()
    const { session, data } = await newSession()
    session.props = SESSION
    await expect(session.runCommand('ls', '7')).rejects.toThrow('session_forbidden')
    await expect(session.readFile('a.txt', '7')).rejects.toThrow('session_forbidden')
    expect(boatMock.createBoatSandbox).not.toHaveBeenCalled()
    data.set('terminal_creator_apikey_id', '7')
    await expect(session.runCommand('ls', '7')).resolves.toMatchObject({ exitCode: 0 })
  })

  it('MCP tools read the caller key from each request, not from startup props', async () => {
    const { mcpCallerKeyId } = await import('../cloudflare_workers/terminal/terminal_session.ts')
    expect(mcpCallerKeyId({ requestInfo: { headers: { 'x-capgo-terminal-caller-key': '42' } } })).toBe('42')
    expect(mcpCallerKeyId({ requestInfo: { headers: { 'x-capgo-terminal-caller-key': 'abc' } } })).toBeUndefined()
    expect(mcpCallerKeyId({})).toBeUndefined()
    expect(mcpCallerKeyId(undefined)).toBeUndefined()
  })

  it('runs commands as the capgo user with the creator\'s Capgo key, and only for the creating key', async () => {
    vi.useRealTimers()
    const { session, data } = await newSession()
    await session.onStart(SESSION)
    await session.onRequest(new Request('https://do/terminal/arm', {
      method: 'POST',
      body: JSON.stringify({ ...SESSION, startedAtMs: Date.now(), creatorKeyId: '11', capgoApikey: 'key-of-user-a' }),
    }))
    // A later start reusing the session never replaces the creator or the key.
    await session.onRequest(new Request('https://do/terminal/arm', {
      method: 'POST',
      body: JSON.stringify({ ...SESSION, startedAtMs: Date.now(), creatorKeyId: '22', capgoApikey: 'key-of-user-b' }),
    }))
    expect(data.get('terminal_capgo_apikey')).toBe('key-of-user-a')
    boatMock.streamBoatCommand.mockImplementationOnce(async (_env, _id, _params, onOutput: (chunk: string) => boolean) => {
      onOutput('hello\n')
      return { exitCode: 0, timedOut: false, stopped: false }
    })

    await expect(session.runCommand('echo hello', '11')).resolves.toEqual({ exitCode: 0, stdout: 'hello\n', truncated: false })
    const params = boatMock.streamBoatCommand.mock.calls[0]![2] as { user: string, env: Record<string, string>, command: string }
    expect(params.user).toBe('capgo')
    expect(params.env.CAPGO_TOKEN).toBe('key-of-user-a')
    expect(params.env.HOME).toBe('/home/capgo')
    expect(params.command).toBe('exec sh -c "$CAPGO_SCRIPT"')
    expect(params.env.CAPGO_SCRIPT).toContain('cd /workspace/project')

    // Any other key, even one of the same user, and a call naming no key are refused.
    await expect(session.runCommand('ls', '22')).rejects.toThrow('session_forbidden')
    await expect(session.runCommand('ls')).rejects.toThrow('session_forbidden')
    await expect(session.readFile('a.txt', '22')).rejects.toThrow('session_forbidden')
    await expect(session.writeFile('a.txt', 'x', '22')).rejects.toThrow('session_forbidden')
    expect(boatMock.streamBoatCommand).toHaveBeenCalledTimes(1)
  })

  it('reads and writes files as the capgo user and maps script failures to file errors', async () => {
    vi.useRealTimers()
    const { session, data } = await newSession()
    data.set('terminal_creator_apikey_id', CREATOR_KEY)
    session.props = SESSION
    await session.ensureSandbox()
    boatMock.execBoatCommand.mockResolvedValueOnce({ exitCode: 0, stdout: btoa('hello'), stderr: '', timedOut: false })
    await expect(session.readFile('src/a.txt', CREATOR_KEY)).resolves.toEqual({ content: 'hello', truncated: false })
    expect(boatMock.execBoatCommand.mock.calls[1]![2]).toMatchObject({ user: 'capgo', env: { CAPGO_FILE: '/workspace/project/src/a.txt' } })

    await expect(session.writeFile('src/b.txt', 'content', CREATOR_KEY)).resolves.toEqual({ ok: true, path: '/workspace/project/src/b.txt' })
    expect(boatMock.execBoatCommand.mock.calls[2]![2]).toMatchObject({ user: 'capgo', stdin: 'content', env: { CAPGO_FILE: '/workspace/project/src/b.txt' } })

    boatMock.execBoatCommand.mockResolvedValueOnce({ exitCode: 2, stdout: '', stderr: '', timedOut: false })
    await expect(session.readFile('missing.txt', CREATOR_KEY)).rejects.toMatchObject({ name: 'SandboxFileError', code: 'ENOENT' })
  })

  it('drops the creator\'s key at teardown even when the VM delete must be retried', async () => {
    const { session, data } = await newSession()
    session.props = SESSION
    data.set('terminal_capgo_apikey', 'key-of-user-a')
    data.set('terminal_boat_sandbox_id', SANDBOX_ID)
    boatMock.deleteBoatSandbox.mockRejectedValueOnce(new Error('destroy failed'))
    finalizeMock.mockResolvedValueOnce({ billedMinutes: 1, finalized: true })
    vi.spyOn(console, 'error').mockImplementation(() => {})

    await session.teardown('client_end')
    expect(data.has('terminal_capgo_apikey')).toBe(false)
    expect(data.get('terminal_boat_sandbox_id')).toBe(SANDBOX_ID)
  })

  it('onStart() seeds the session clock from the reservation started_at', async () => {
    const dbStartedAtMs = Date.UTC(2026, 10, 27, 12, 0, 0)
    // DO wakes 55 minutes after the DB reservation: max expiry is sooner than the idle alarm.
    const now = dbStartedAtMs + 55 * 60_000
    vi.setSystemTime(now)
    const { session, alarms } = await newSession()

    await session.onStart({ ...SESSION, startedAtMs: dbStartedAtMs, maxDurationMinutes: 60 })

    expect(session.state.startedAtMs).toBe(dbStartedAtMs)
    expect(session.state.maxDurationMinutes).toBe(60)
    const expiresAt = dbStartedAtMs + 60 * 60_000
    expect(expiresAt).toBeLessThan(now + TERMINAL_IDLE_MS)
    expect(alarms.at(-1)).toBe(expiresAt)
  })

  it('onStart() keeps the plan session length from the reservation; a later wake cannot extend it', async () => {
    const dbStartedAtMs = Date.UTC(2026, 10, 27, 12, 0, 0)
    // 25 minutes in: a 30 minute (trial) session expires before the idle alarm.
    const now = dbStartedAtMs + 25 * 60_000
    vi.setSystemTime(now)
    const { session, alarms } = await newSession()

    // The reservation already set 30 minutes (a trial); a later wake carries a longer value.
    session.setState({ ...session.state, maxDurationMinutes: 30 })
    await session.onStart({ ...SESSION, startedAtMs: dbStartedAtMs, maxDurationMinutes: 120 })

    expect(session.state.maxDurationMinutes).toBe(30)
    expect(alarms.at(-1)).toBe(dbStartedAtMs + 30 * 60_000)
  })

  it('onStart() falls back to the default session length when none was reserved', async () => {
    const dbStartedAtMs = Date.UTC(2026, 10, 27, 12, 0, 0)
    const now = dbStartedAtMs + 55 * 60_000
    vi.setSystemTime(now)
    const { session, alarms } = await newSession()

    await session.onStart({ ...SESSION, startedAtMs: dbStartedAtMs, maxDurationMinutes: 500 })

    expect(session.state.maxDurationMinutes).toBe(0)
    expect(alarms.at(-1)).toBe(dbStartedAtMs + TERMINAL_DEFAULT_SESSION_MINUTES * 60_000)
  })

  it('the internal tool route validates the call, refuses ended sessions and blocked commands', async () => {
    const { session, data } = await newSession()
    data.set('terminal_creator_apikey_id', CREATOR_KEY)
    const call = (body: unknown) => session.onRequest(new Request('https://do/terminal/tool', { method: 'POST', body: JSON.stringify(body) }))

    const unknownTool = await call({ caller_key_id: CREATOR_KEY, tool: 'rm_rf', arguments: {} })
    expect(unknownTool.status).toBe(400)
    expect(await unknownTool.json()).toMatchObject({ error: 'invalid_tool_call' })

    const extraArg = await call({ caller_key_id: CREATOR_KEY, tool: 'read_file', arguments: { path: 'a.txt', other: 1 } })
    expect(extraArg.status).toBe(400)

    const denied = await call({ caller_key_id: CREATOR_KEY, tool: 'run_command', arguments: { command: 'sudo id' } })
    expect(denied.status).toBe(400)
    expect(await denied.json()).toEqual({ error: 'command_denied' })

    const outside = await call({ caller_key_id: CREATOR_KEY, tool: 'read_file', arguments: { path: '../etc/passwd' } })
    expect(outside.status).toBe(400)
    expect(await outside.json()).toEqual({ error: 'path_outside_workspace' })

    session.setState({ ...session.state, ended: true })
    const ended = await call({ caller_key_id: CREATOR_KEY, tool: 'run_command', arguments: { command: 'ls' } })
    expect(ended.status).toBe(410)
    expect(await ended.json()).toEqual({ error: 'session_ended' })
  })

  it('the arm route answers ok so a start can wake the session and arm its alarm', async () => {
    const { session } = await newSession()
    const response = await session.onRequest(new Request('https://do/terminal/arm', { method: 'POST' }))
    expect(response.status).toBe(200)
  })

  it('the arm route refuses a start with another API key and keeps the creator\'s credential', async () => {
    const { session, data } = await newSession()
    const arm = (body: object) => session.onRequest(new Request('https://do/terminal/arm', { method: 'POST', body: JSON.stringify({ ...SESSION, ...body }) }))
    expect((await arm({ creatorKeyId: '11', capgoApikey: 'key-a' })).status).toBe(200)
    const refused = await arm({ creatorKeyId: '22', capgoApikey: 'key-b' })
    expect(refused.status).toBe(403)
    expect(await refused.json()).toEqual({ error: 'session_forbidden' })
    expect((await arm({ creatorKeyId: '11', capgoApikey: 'key-a' })).status).toBe(200)
    expect(data.get('terminal_creator_apikey_id')).toBe('11')
    expect(data.get('terminal_capgo_apikey')).toBe('key-a')
  })

  it('a successful arm through the startup path leaves the session alarm armed', async () => {
    const startedAt = Date.UTC(2026, 10, 27, 12, 0, 0)
    vi.setSystemTime(startedAt + 60_000)
    const { session, alarms } = await newSession()
    // The agents SDK runs onStart (and so init) with the start's props before onRequest.
    await session.onStart({ ...SESSION, startedAtMs: startedAt, maxDurationMinutes: 5 })
    const response = await session.onRequest(new Request('https://do/terminal/arm', { method: 'POST' }))
    expect(response.status).toBe(200)
    // Armed for the reserved 5 minute deadline, which comes before the idle deadline.
    expect(alarms.at(-1)).toBe(startedAt + 5 * 60_000)
  })

  it('teardown closes the stdout WebSockets', async () => {
    const { session } = await newSession()
    session.props = SESSION
    finalizeMock.mockResolvedValueOnce({ billedMinutes: 1, finalized: true })
    const close = vi.fn()
    ;(session as unknown as { connections: unknown[] }).connections = [{ close }, { close }]
    await session.teardown('client_end')
    expect(close).toHaveBeenCalledTimes(2)
    expect(close).toHaveBeenCalledWith(1000, 'session_ended')
  })

  it('a VM delete retry does not pull the hourly finish retry forward', async () => {
    const teardownAt = Date.UTC(2026, 10, 27, 12, 0, 0)
    vi.setSystemTime(teardownAt)
    const { session, alarms, data } = await newSession()
    session.props = SESSION
    data.set('terminal_boat_sandbox_id', SANDBOX_ID)
    boatMock.deleteBoatSandbox.mockRejectedValue(new Error('destroy failed'))
    finalizeMock.mockRejectedValue(new Error('db down'))

    // Five quick finish attempts (teardown + 4 alarms): the next finish is an hour away.
    await session.teardown('client_end')
    for (let i = 1; i <= 4; i++) {
      vi.setSystemTime(teardownAt + i * 30_000)
      await session.alarm()
    }
    expect(finalizeMock).toHaveBeenCalledTimes(5)
    const finishDue = teardownAt + 4 * 30_000 + 60 * 60_000
    // The destroy keeps failing: the alarm wakes every 30 s for it, never for the finish.
    expect(alarms.at(-1)).toBe(teardownAt + 5 * 30_000)
    for (let i = 5; i <= 10; i++) {
      vi.setSystemTime(teardownAt + i * 30_000)
      await session.alarm()
    }
    expect(finalizeMock).toHaveBeenCalledTimes(5)
    expect(JSON.parse(data.get('terminal_pending_finish') as string)).toMatchObject({ attempts: 5, nextAttemptAtMs: finishDue })

    // Once the VM is gone the alarm is armed for the finish only.
    boatMock.deleteBoatSandbox.mockResolvedValue(undefined)
    vi.setSystemTime(teardownAt + 11 * 30_000)
    await session.alarm()
    expect(finalizeMock).toHaveBeenCalledTimes(5)
    expect(alarms.at(-1)).toBe(finishDue)

    finalizeMock.mockReset()
    finalizeMock.mockResolvedValueOnce({ billedMinutes: 1, finalized: true })
    vi.setSystemTime(finishDue)
    await session.alarm()
    expect(finalizeMock.mock.calls[0]!.slice(1)).toEqual([SESSION.sessionKey, 'client_end', teardownAt])
    expect([...data.keys()]).toEqual(['terminal_session_ended'])
  })

  it('tool activity does not push back the alarm once an MCP DELETE scheduled teardown', async () => {
    const { session, alarms, data } = await newSession()
    data.set('terminal_creator_apikey_id', CREATOR_KEY)
    session.props = SESSION
    data.set('cf_agents_destroy_pending', true)
    await session.readFile('a.txt', CREATOR_KEY)
    expect(alarms).toEqual([])
  })

  it('an alarm that fires while a client end awaits the finish bills at the client end time', async () => {
    const teardownAt = Date.UTC(2026, 10, 27, 12, 0, 0)
    vi.setSystemTime(teardownAt)
    const { session, data } = await newSession()
    session.props = SESSION
    let release!: (value: { billedMinutes: number, finalized: boolean }) => void
    finalizeMock
      .mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
      .mockResolvedValueOnce({ billedMinutes: 1, finalized: true })

    const clientEnd = session.teardown('client_end')
    await vi.waitFor(() => expect(finalizeMock).toHaveBeenCalledTimes(1))
    vi.setSystemTime(teardownAt + 5 * 60_000)
    const alarm = session.alarm()
    release({ billedMinutes: 1, finalized: true })
    await Promise.all([clientEnd, alarm])

    expect(finalizeMock).toHaveBeenCalledTimes(1)
    expect(finalizeMock.mock.calls[0].slice(1)).toEqual([SESSION.sessionKey, 'client_end', teardownAt])
    expect([...data.keys()]).toEqual(['terminal_session_ended'])
  })

  it('an end call with a pending finish retries it with the original reason and time', async () => {
    const teardownAt = Date.UTC(2026, 10, 27, 12, 0, 0)
    vi.setSystemTime(teardownAt)
    const { session } = await newSession()
    session.props = SESSION
    finalizeMock
      .mockRejectedValueOnce(new Error('db down'))
      .mockResolvedValueOnce({ billedMinutes: 2, finalized: true })
    await session.teardown('idle_timeout')

    vi.setSystemTime(teardownAt + 5_000)
    await session.onRequest(new Request('https://do/terminal/end', { method: 'POST' }))
    expect(finalizeMock).toHaveBeenCalledTimes(1)
    vi.setSystemTime(teardownAt + 30_000)
    const response = await session.onRequest(new Request('https://do/terminal/end', { method: 'POST' }))
    expect(response.status).toBe(200)
    expect(finalizeMock).toHaveBeenCalledTimes(2)
    expect(finalizeMock.mock.calls[1].slice(1)).toEqual([SESSION.sessionKey, 'idle_timeout', teardownAt])

    // Already ended with nothing pending: no new teardown.
    await session.onRequest(new Request('https://do/terminal/end', { method: 'POST' }))
    expect(finalizeMock).toHaveBeenCalledTimes(2)
  })

  it('deletes the VM and refuses the command when the session ended while the VM was being created', async () => {
    const { session, data } = await newSession()
    data.set('terminal_creator_apikey_id', CREATOR_KEY)
    session.props = SESSION
    boatMock.createBoatSandbox.mockImplementationOnce(async () => {
      session.setState({ ...session.state, ended: true })
      return { id: SANDBOX_ID, state: 'provisioned' }
    })
    await expect(session.runCommand('ls', CREATOR_KEY)).rejects.toThrow('session_ended')
    expect(boatMock.deleteBoatSandbox).toHaveBeenCalledWith(expect.anything(), SANDBOX_ID)
    expect(boatMock.streamBoatCommand).not.toHaveBeenCalled()
    expect(data.has('terminal_boat_sandbox_id')).toBe(false)
  })

  it('passes a command transport failure on to the caller', async () => {
    const { session, data } = await newSession()
    data.set('terminal_creator_apikey_id', CREATOR_KEY)
    session.props = SESSION
    boatMock.streamBoatCommand.mockRejectedValueOnce(new Error('exec failed'))
    await expect(session.runCommand('ls', CREATOR_KEY)).rejects.toThrow('exec failed')
  })

  it('a reused start only confirms the creator; it never becomes the creator', async () => {
    const { session, data } = await newSession()
    const arm = (body: object) => session.onRequest(new Request('https://do/terminal/arm', { method: 'POST', body: JSON.stringify({ ...SESSION, ...body }) }))
    const early = await arm({ creatorKeyId: '22', capgoApikey: 'key-b', reuse: true })
    expect(early.status).toBe(409)
    expect(data.get('terminal_creator_apikey_id')).toBeUndefined()
    expect(data.get('terminal_capgo_apikey')).toBeUndefined()
    expect((await arm({ creatorKeyId: '11', capgoApikey: 'key-a' })).status).toBe(200)
    expect((await arm({ creatorKeyId: '11', capgoApikey: 'key-a', reuse: true })).status).toBe(200)
    expect((await arm({ creatorKeyId: '22', capgoApikey: 'key-b', reuse: true })).status).toBe(403)
    expect(data.get('terminal_capgo_apikey')).toBe('key-a')
  })

  it('only the creating key can stop the session', async () => {
    const { session, data } = await newSession()
    session.props = SESSION
    // Before the creating start recorded its key, nobody can stop it.
    const early = await session.onRequest(new Request('https://do/terminal/end', { method: 'POST', body: JSON.stringify({ caller_key_id: '22' }) }))
    expect(early.status).toBe(403)
    data.set('terminal_creator_apikey_id', '11')
    finalizeMock.mockResolvedValue({ billedMinutes: 0, finalized: true })
    const end = (body?: object) => session.onRequest(new Request('https://do/terminal/end', { method: 'POST', ...(body ? { body: JSON.stringify(body) } : {}) }))
    expect((await end({ caller_key_id: '22' })).status).toBe(403)
    expect((await end()).status).toBe(403)
    expect(session.state.ended).toBe(false)
    const owner = (id: string) => session.onRequest(new Request('https://do/terminal/owner', { method: 'POST', body: JSON.stringify({ caller_key_id: id }) }))
    expect((await owner('22')).status).toBe(403)
    expect((await owner('11')).status).toBe(200)
    expect((await end({ caller_key_id: '11' })).status).toBe(200)
    expect(session.state.ended).toBe(true)
  })

  it('an arm that resumes after teardown started does not write the credential back', async () => {
    vi.useRealTimers()
    const { session, data } = await newSession()
    session.props = SESSION
    finalizeMock.mockResolvedValue({ billedMinutes: 0, finalized: true })
    // The arm passes its active check, then waits on its request body.
    let sendBody!: () => void
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        sendBody = () => {
          controller.enqueue(new TextEncoder().encode(JSON.stringify({ ...SESSION, creatorKeyId: '11', capgoApikey: 'key-a' })))
          controller.close()
        }
      },
    })
    const arm = session.onRequest(new Request('https://do/terminal/arm', { method: 'POST', body, duplex: 'half' } as RequestInit))
    // Teardown runs while the arm is paused.
    await session.teardown('client_end')
    sendBody()
    const response = await arm
    expect(response.status).toBe(410)
    expect(data.get('terminal_capgo_apikey')).toBeUndefined()
    expect(data.get('terminal_creator_apikey_id')).toBeUndefined()
  })

  it('reads a command to its exit after the output cap, so the exit code is real', async () => {
    vi.useRealTimers()
    const { session, data } = await newSession()
    session.props = SESSION
    data.set('terminal_creator_apikey_id', CREATOR_KEY)
    const keptReading: boolean[] = []
    boatMock.streamBoatCommand.mockImplementationOnce(async (_env, _id, _params, onOutput: (chunk: string) => boolean) => {
      keptReading.push(onOutput('x'.repeat(300 * 1024)))
      keptReading.push(onOutput('more'))
      return { exitCode: 0, timedOut: false, stopped: false }
    })
    const result = await session.runCommand('big', CREATOR_KEY)
    expect(keptReading).toEqual([true, true])
    expect(result).toMatchObject({ exitCode: 0, truncated: true })
    expect(result.stdout).not.toContain('more')
  })

  it('fast-drains many post-cap chunks and preserves non-zero exit status', async () => {
    vi.useRealTimers()
    const { session, data } = await newSession()
    session.props = SESSION
    data.set('terminal_creator_apikey_id', CREATOR_KEY)
    const keptReading: boolean[] = []
    boatMock.streamBoatCommand.mockImplementationOnce(async (_env, _id, _params, onOutput: (chunk: string) => boolean) => {
      keptReading.push(onOutput('a'.repeat(256 * 1024)))
      for (let i = 0; i < 50; i++)
        keptReading.push(onOutput(`dropped-${i}-😀\n`))
      return { exitCode: 42, timedOut: false, stopped: false }
    })
    const result = await session.runCommand('noisy-fail', CREATOR_KEY)
    expect(keptReading).toHaveLength(51)
    expect(keptReading.every(Boolean)).toBe(true)
    expect(result.exitCode).toBe(42)
    expect(result.truncated).toBe(true)
    expect(result.stdout.length).toBe(256 * 1024)
    expect(result.stdout).not.toContain('dropped-')
  })

  it('teardown keeps a VM stored during its deletes, so a retry deletes it', async () => {
    vi.useRealTimers()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { session, data } = await newSession()
    session.props = SESSION
    data.set('terminal_boat_sandbox_id', SANDBOX_ID)
    boatMock.deleteBoatSandbox.mockImplementationOnce(async () => {
      // A create stores a replacement while the first delete is in flight.
      data.set('terminal_boat_sandbox_id', 'bx_test0009')
    })
    finalizeMock.mockResolvedValue({ billedMinutes: 0, finalized: true })
    await session.teardown('client_end')
    expect(data.get('terminal_boat_sandbox_id')).toBe('bx_test0009')
  })

  it('issues the storage clear and the ended marker in one synchronous batch', async () => {
    const { session, ctx, data } = await newSession()
    session.props = SESSION
    finalizeMock.mockResolvedValueOnce({ billedMinutes: 1, finalized: true })
    const order: string[] = []
    let releaseClear!: () => void
    const del = ctx.storage.delete
    ctx.storage.delete = ((key: string | string[]) => {
      if (!Array.isArray(key))
        return del(key)
      order.push('clear')
      void del(key)
      return new Promise<number>((resolve) => { releaseClear = () => resolve(key.length) })
    }) as typeof ctx.storage.delete
    const put = ctx.storage.put
    ctx.storage.put = async (key: string, value: unknown) => {
      order.push(`put:${key}`)
      return put(key, value)
    }

    const teardown = session.teardown('client_end')
    // The marker is written before the clear resolves: nothing awaits between the two.
    await vi.waitFor(() => expect(order).toContain('put:terminal_session_ended'))
    expect(order.slice(-2)).toEqual(['clear', 'put:terminal_session_ended'])
    releaseClear()
    await teardown
    expect([...data.keys()]).toEqual(['terminal_session_ended'])
  })

  it('an end for a key with no session leaves no ended marker, so a later start with that key works', async () => {
    const { session, data, alarms } = await newSession()
    await session.onStart(SESSION)
    expect(alarms.length).toBeGreaterThan(0)
    finalizeMock.mockResolvedValueOnce({ billedMinutes: 0, finalized: true, sessionExists: false })

    // Nobody recorded a creator, so the stop is refused and changes nothing.
    const refused = await session.onRequest(new Request('https://do/terminal/end', { method: 'POST' }))
    expect(refused.status).toBe(403)
    expect(finalizeMock).not.toHaveBeenCalled()
    data.set('terminal_creator_apikey_id', CREATOR_KEY)
    const response = await session.onRequest(new Request('https://do/terminal/end', { method: 'POST', body: JSON.stringify({ caller_key_id: CREATOR_KEY }) }))

    expect(response.status).toBe(200)
    expect(data.has('terminal_session_ended')).toBe(false)
    expect(session.state.ended).toBe(false)
    expect(alarms).toEqual([])
    const startedAtMs = Date.now() - 60_000
    await session.onRequest(new Request('https://do/terminal/arm', {
      method: 'POST',
      body: JSON.stringify({ ...SESSION, startedAtMs, maxDurationMinutes: 5 }),
    }))
    expect(session.state.startedAtMs).toBe(startedAtMs)
    expect(alarms.at(-1)).toBe(startedAtMs + 5 * 60_000)
  })

  it('a recreated object for an ended session refuses to start, even after its storage was cleared', async () => {
    const { TerminalSession } = await import('../cloudflare_workers/terminal/terminal_session.ts')
    const { session, ctx, data } = await newSession()
    session.props = SESSION
    finalizeMock.mockResolvedValueOnce({ billedMinutes: 1, finalized: true })
    await session.teardown('client_end')
    expect([...data.keys()]).toEqual(['terminal_session_ended'])

    // Eviction: a new instance on the same storage, as a cached "active" status read would allow.
    const Ctor = TerminalSession as unknown as new (ctx: unknown, env: unknown) => InstanceType<typeof TerminalSession>
    const recreated = new Ctor(ctx, { HYPERDRIVE_CAPGO_DIRECT_EU: { connectionString: 'postgres://unused' } })
    await expect(recreated.onStart({ ...SESSION, startedAtMs: Date.now() })).rejects.toThrow('session_ended')
    expect(recreated.state.ended).toBe(true)
    await expect(recreated.runCommand('ls')).rejects.toThrow('session_ended')
  })
})
