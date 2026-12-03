/**
 * Loads the TerminalSession Durable Object class itself (agents McpAgent base stubbed) and checks
 * the wiring of the two billing/clock fixes:
 * - alarm() retries a failed finish with the saved original teardown time;
 * - onStart() seeds the session clock from the DB reservation started_at.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TERMINAL_DEFAULT_SESSION_MINUTES, TERMINAL_IDLE_MS } from '../cloudflare_workers/terminal/lib/constants.ts'

const finalizeMock = vi.hoisted(() => vi.fn())

vi.mock('@cloudflare/sandbox', () => ({
  Files: class {},
}))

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

async function newSession() {
  const { TerminalSession } = await import('../cloudflare_workers/terminal/terminal_session.ts')
  const fake = fakeCtx()
  const env = { HYPERDRIVE_CAPGO_DIRECT_EU: { connectionString: 'postgres://unused' } }
  const Ctor = TerminalSession as unknown as new (ctx: unknown, env: unknown) => InstanceType<typeof TerminalSession>
  return { session: new Ctor(fake.ctx, env), ...fake }
}

const SESSION = {
  sessionKey: '00000000-0000-4000-8000-000000000001:com.test.do:s1',
  orgId: '00000000-0000-4000-8000-000000000001',
  appId: 'com.test.do',
}

beforeEach(() => {
  vi.useFakeTimers()
  finalizeMock.mockReset()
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

  it('teardown() keeps state and retries when the container destroy fails after the DB finish', async () => {
    const teardownAt = Date.UTC(2026, 10, 27, 12, 0, 0)
    vi.setSystemTime(teardownAt)
    const { session, alarms, data, ctx } = await newSession()
    session.props = SESSION
    const destroy = vi.fn()
      .mockRejectedValueOnce(new Error('destroy failed'))
      .mockImplementationOnce(async () => {
        container.running = false
      })
    const container = { running: true, destroy }
    ;(ctx as unknown as { container: unknown }).container = container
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
    expect(finalizeMock).toHaveBeenCalledTimes(1)
    expect(container.running).toBe(false)
    expect([...data.keys()]).toEqual(['terminal_session_ended'])
  })

  it('after a failed finish, a successful finish retry and a failed destroy, the next alarm only retries the destroy', async () => {
    const teardownAt = Date.UTC(2026, 10, 27, 12, 0, 0)
    vi.setSystemTime(teardownAt)
    const { session, data, ctx } = await newSession()
    session.props = SESSION
    const container = { running: true, destroy: vi.fn() }
    container.destroy
      .mockRejectedValueOnce(new Error('destroy failed'))
      .mockRejectedValueOnce(new Error('destroy failed again'))
      .mockImplementationOnce(async () => {
        container.running = false
      })
    ;(ctx as unknown as { container: unknown }).container = container
    finalizeMock
      .mockRejectedValueOnce(new Error('db down'))
      .mockResolvedValue({ billedMinutes: 1, finalized: true })

    await session.teardown('client_end') // finish fails, destroy fails
    vi.setSystemTime(teardownAt + 30_000)
    await session.alarm() // finish retry succeeds, destroy fails again
    vi.setSystemTime(teardownAt + 60_000)
    await session.alarm() // destroy only

    expect(finalizeMock).toHaveBeenCalledTimes(2)
    expect(container.destroy).toHaveBeenCalledTimes(3)
    expect(container.running).toBe(false)
    expect([...data.keys()]).toEqual(['terminal_session_ended'])
  })

  it('ensureContainer() serializes setup: intercept egress, then trust its CA, before any call proceeds', async () => {
    vi.useRealTimers()
    const { session, ctx } = await newSession()
    const events: string[] = []
    let releaseCaTrust!: () => void
    const caTrustDone = new Promise<void>((resolve) => {
      releaseCaTrust = resolve
    })
    const container = {
      running: false,
      images: { sandbox: 'img' },
      start: vi.fn(() => {
        container.running = true
        events.push('start')
      }),
      exec: vi.fn(async (_cmd: string, options?: { user?: string }) => {
        events.push(`exec_as_${options?.user}`)
        return { exitCode: await caTrustDone.then(() => 0) }
      }),
      interceptAllOutboundHttp: vi.fn(async () => {
        events.push('intercept_http')
      }),
      interceptOutboundHttps: vi.fn(async () => {
        events.push('intercept_https')
      }),
      setInactivityTimeout: vi.fn(async () => {}),
    }
    ;(ctx as Record<string, unknown>).container = container
    ;(session as unknown as { env: Record<string, unknown> }).env.TERMINAL_EGRESS = { fetch: vi.fn() }

    const first = session.ensureContainer().then(() => events.push('first_ready'))
    const second = session.ensureContainer().then(() => events.push('second_ready'))
    await new Promise(resolve => setTimeout(resolve, 10))
    // The CA only exists once interception is on, so the trust step runs last, as root.
    expect(events).toEqual(['start', 'intercept_http', 'intercept_https', 'exec_as_0'])
    releaseCaTrust()
    await Promise.all([first, second])

    expect(container.start).toHaveBeenCalledTimes(1)
    expect(events.indexOf('first_ready')).toBeGreaterThan(events.indexOf('exec_as_0'))
    expect(events.indexOf('second_ready')).toBeGreaterThan(events.indexOf('exec_as_0'))
  })

  it('ensureContainer() destroys the container when setup fails, so the next call repeats setup', async () => {
    vi.useRealTimers()
    const { session, ctx } = await newSession()
    let failIntercept = true
    const container = {
      running: false,
      images: { sandbox: 'img' },
      start: vi.fn(() => {
        container.running = true
      }),
      destroy: vi.fn(async () => {
        container.running = false
      }),
      exec: vi.fn(async () => ({ exitCode: Promise.resolve(0) })),
      interceptAllOutboundHttp: vi.fn(async () => {
        if (failIntercept)
          throw new Error('intercept_failed')
      }),
      interceptOutboundHttps: vi.fn(async () => {}),
      setInactivityTimeout: vi.fn(async () => {}),
    }
    ;(ctx as Record<string, unknown>).container = container
    ;(session as unknown as { env: Record<string, unknown> }).env.TERMINAL_EGRESS = { fetch: vi.fn() }

    await expect(session.ensureContainer()).rejects.toThrow('intercept_failed')
    expect(container.destroy).toHaveBeenCalledTimes(1)
    expect(container.running).toBe(false)

    failIntercept = false
    await session.ensureContainer()
    expect(container.start).toHaveBeenCalledTimes(2)
    expect(container.interceptAllOutboundHttp).toHaveBeenCalledTimes(2)
    expect(container.interceptOutboundHttps).toHaveBeenCalledTimes(1)
  })

  it('ensureContainer() repeats setup on a still running container when cleanup after a failed setup fails', async () => {
    vi.useRealTimers()
    const { session, ctx } = await newSession()
    let failIntercept = true
    const container = {
      running: false,
      images: { sandbox: 'img' },
      start: vi.fn(() => {
        container.running = true
      }),
      destroy: vi.fn(async () => {
        throw new Error('destroy_failed')
      }),
      exec: vi.fn(async () => ({ exitCode: Promise.resolve(0) })),
      interceptAllOutboundHttp: vi.fn(async () => {
        if (failIntercept)
          throw new Error('intercept_failed')
      }),
      interceptOutboundHttps: vi.fn(async () => {}),
      setInactivityTimeout: vi.fn(async () => {}),
    }
    ;(ctx as Record<string, unknown>).container = container
    ;(session as unknown as { env: Record<string, unknown> }).env.TERMINAL_EGRESS = { fetch: vi.fn() }
    vi.spyOn(console, 'error').mockImplementation(() => {})

    await expect(session.ensureContainer()).rejects.toThrow('intercept_failed')
    expect(container.running).toBe(true)
    await expect(session.ensureContainer()).rejects.toThrow('intercept_failed')
    expect(container.interceptAllOutboundHttp).toHaveBeenCalledTimes(2)

    failIntercept = false
    await session.ensureContainer()
    expect(container.start).toHaveBeenCalledTimes(1)
    expect(container.interceptOutboundHttps).toHaveBeenCalledTimes(1)
    await session.ensureContainer()
    expect(container.interceptAllOutboundHttp).toHaveBeenCalledTimes(3)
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
    const { session } = await newSession()
    const call = (body: unknown) => session.onRequest(new Request('https://do/terminal/tool', { method: 'POST', body: JSON.stringify(body) }))

    const unknownTool = await call({ tool: 'rm_rf', arguments: {} })
    expect(unknownTool.status).toBe(400)
    expect(await unknownTool.json()).toMatchObject({ error: 'invalid_tool_call' })

    const extraArg = await call({ tool: 'read_file', arguments: { path: 'a.txt', other: 1 } })
    expect(extraArg.status).toBe(400)

    const denied = await call({ tool: 'run_command', arguments: { command: 'sudo id' } })
    expect(denied.status).toBe(400)
    expect(await denied.json()).toEqual({ error: 'command_denied' })

    const outside = await call({ tool: 'read_file', arguments: { path: '../etc/passwd' } })
    expect(outside.status).toBe(400)
    expect(await outside.json()).toEqual({ error: 'path_outside_workspace' })

    session.setState({ ...session.state, ended: true })
    const ended = await call({ tool: 'run_command', arguments: { command: 'ls' } })
    expect(ended.status).toBe(410)
    expect(await ended.json()).toEqual({ error: 'session_ended' })
  })

  it('the arm route answers ok so a start can wake the session and arm its alarm', async () => {
    const { session } = await newSession()
    const response = await session.onRequest(new Request('https://do/terminal/arm', { method: 'POST' }))
    expect(response.status).toBe(200)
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

  it('a container destroy retry does not pull the hourly finish retry forward', async () => {
    const teardownAt = Date.UTC(2026, 10, 27, 12, 0, 0)
    vi.setSystemTime(teardownAt)
    const { session, alarms, data, ctx } = await newSession()
    session.props = SESSION
    const container = { running: true, destroy: vi.fn<() => Promise<void>>(async () => { throw new Error('destroy failed') }) }
    ;(ctx as unknown as { container: unknown }).container = container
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

    // Once the container is gone the alarm is armed for the finish only.
    container.destroy.mockImplementation(async () => {
      container.running = false
    })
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
    session.props = SESSION
    data.set('cf_agents_destroy_pending', true)
    await expect(session.readFile('a.txt')).rejects.toThrow('container_not_configured')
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

  it('refuses to run a command when the session ended while the container was being set up', async () => {
    const { session, ctx } = await newSession()
    const container = {
      running: false,
      images: { sandbox: 'img' },
      start: vi.fn(() => {
        container.running = true
        session.setState({ ...session.state, ended: true })
      }),
      exec: vi.fn(),
      setInactivityTimeout: vi.fn(async () => {}),
    }
    ;(ctx as Record<string, unknown>).container = container
    await expect(session.runCommand('ls')).rejects.toThrow('session_ended')
    expect(container.exec).not.toHaveBeenCalled()
  })

  it('clears the command deadline when exec itself fails', async () => {
    const { session, ctx } = await newSession()
    const container = {
      running: true,
      images: { sandbox: 'img' },
      start: vi.fn(),
      exec: vi.fn(async () => {
        throw new Error('exec failed')
      }),
      setInactivityTimeout: vi.fn(async () => {}),
    }
    ;(ctx as Record<string, unknown>).container = container
    ;(session as unknown as { containerNeedsSetup: boolean }).containerNeedsSetup = false
    await expect(session.runCommand('ls')).rejects.toThrow('exec failed')
    expect(vi.getTimerCount()).toBe(0)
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

    const response = await session.onRequest(new Request('https://do/terminal/end', { method: 'POST' }))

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
