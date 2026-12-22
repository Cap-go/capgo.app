import { beforeEach, describe, expect, it, vi } from 'vitest'

const { getRuntimeKeyMock, ClientMock, clientOnMock, clientConnectMock, clientQueryMock } = vi.hoisted(() => {
  const clientOnMock = vi.fn()
  const clientConnectMock = vi.fn(async () => undefined)
  const clientQueryMock = vi.fn(async () => ({ rows: [], rowCount: 0, command: 'SELECT' }))
  const ClientMock = vi.fn(function ClientMock(
    this: { on: typeof clientOnMock, connect: typeof clientConnectMock, query: typeof clientQueryMock, end: ReturnType<typeof vi.fn> },
    _options?: { connectionString?: string },
  ) {
    this.on = clientOnMock
    this.connect = clientConnectMock
    this.query = clientQueryMock
    this.end = vi.fn(async () => undefined)
    return this
  })
  return {
    getRuntimeKeyMock: vi.fn(() => 'workerd'),
    ClientMock,
    clientOnMock,
    clientConnectMock,
    clientQueryMock,
  }
})

vi.mock('hono/adapter', () => ({
  getRuntimeKey: getRuntimeKeyMock,
}))

vi.mock('../supabase/functions/_backend/plugin_runtime/utils/pg_client.ts', () => ({
  Client: ClientMock,
}))

vi.mock('../supabase/functions/_backend/plugin_runtime/utils/logging.ts', () => ({
  cloudlog: vi.fn(),
  cloudlogErr: vi.fn(),
  serializeError: vi.fn(error => error),
}))

vi.mock('../supabase/functions/_backend/plugin_runtime/utils/utils.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../supabase/functions/_backend/plugin_runtime/utils/utils.ts')>()
  return {
    ...actual,
    backgroundTask: vi.fn((_c, p) => p),
    getEnv: vi.fn((_c, key: string) => {
      if (key === 'ENV_NAME')
        return 'capgo_plugin-eu-prod-test'
      if (key === 'SB_REGION')
        return 'eu-west-3'
      if (key === 'SUPABASE_DB_URL')
        return 'postgres://supabase-direct'
      if (key === 'MAIN_SUPABASE_DB_URL')
        return 'postgres://main-pooler'
      return ''
    }),
    existInEnv: vi.fn((_c, key: string) => key === 'ENV_NAME' || key === 'SB_REGION' || key === 'MAIN_SUPABASE_DB_URL'),
  }
})

function createContext(env: Record<string, any> = {}) {
  const variables = new Map<string, unknown>()
  return {
    env: {
      HYPERDRIVE_CAPGO_READ_EU: { connectionString: 'postgres://hyperdrive-eu' },
      ...env,
    },
    get: (key: string) => {
      if (key === 'requestId')
        return 'request-id'
      if (key === 'requireReadReplica')
        return true
      if (key === 'skipSupabaseStatsFallback')
        return true
      if (key === 'skipSupabaseNotificationWrites')
        return true
      if (key === 'queuePluginNotifications')
        return true
      if (key === 'skipChannelSelfPostgresFallback')
        return true
      return variables.get(key)
    },
    set: (key: string, value: unknown) => variables.set(key, value),
    req: {
      raw: {
        cf: { continent: 'EU' },
        headers: new Headers(),
      },
      url: 'http://localhost/updates',
      header: () => undefined,
    },
    res: {
      headers: new Headers([['X-Worker-Source', 'plugin']]),
    },
  } as any
}

describe('plugin_runtime Hyperdrive pg Client lifecycle', () => {
  beforeEach(() => {
    vi.resetModules()
    ClientMock.mockClear()
    clientOnMock.mockClear()
    clientConnectMock.mockReset()
    clientConnectMock.mockImplementation(async () => undefined)
    clientQueryMock.mockReset()
    clientQueryMock.mockImplementation(async () => ({ rows: [], rowCount: 0, command: 'SELECT' }))
    getRuntimeKeyMock.mockReturnValue('workerd')
  })

  it.each(['workerd', 'node'])('serializes %s connection errors without copying the client', async (runtime) => {
    getRuntimeKeyMock.mockReturnValue(runtime)
    const { getPgClient } = await import('../supabase/functions/_backend/plugin_runtime/utils/pg.ts')
    const { cloudlogErr } = await import('../supabase/functions/_backend/plugin_runtime/utils/logging.ts')
    vi.mocked(cloudlogErr).mockClear()
    await getPgClient(createContext(), true)
    const listener = clientOnMock.mock.calls.find(([event]) => event === 'error')?.[1]
    expect(listener).toBeTypeOf('function')
    const error = Object.assign(new Error('connection failed'), {
      retryable: true,
      client: { password: 'test-db-password' },
      cause: Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' }),
    })

    listener(error)

    const payload = vi.mocked(cloudlogErr).mock.calls[0][0]
    expect(payload).toMatchObject({
      requestId: 'request-id',
      message: 'PG Client Error',
      databaseSource: expect.any(String),
      error: {
        message: 'connection failed',
        stack: expect.any(String),
        retryable: true,
        cause: { message: 'connect ETIMEDOUT', code: 'ETIMEDOUT' },
      },
    })
    expect(JSON.stringify(payload)).not.toContain('test-db-password')
    expect(payload.error).not.toHaveProperty('client')
  })

  it('uses a fresh connected Client per Hyperdrive request and does not end() it', async () => {
    const { getPgClient, closeClient } = await import('../supabase/functions/_backend/plugin_runtime/utils/pg.ts')
    const c = createContext()

    const first = await getPgClient(c, true)
    const second = await getPgClient(c, true)

    expect(first).not.toBe(second)
    expect(ClientMock).toHaveBeenCalledTimes(2)
    expect(clientConnectMock).toHaveBeenCalledTimes(2)
    expect(ClientMock.mock.calls[0]?.[0]).toEqual(expect.objectContaining({
      connectionString: 'postgres://hyperdrive-eu',
    }))

    await closeClient(c, first)
    expect(first.end).not.toHaveBeenCalled()
  })

  it('does not return the Hyperdrive Client until connect() resolves', async () => {
    let releaseConnect!: () => void
    clientConnectMock.mockImplementation(() => new Promise<undefined>((resolve) => {
      releaseConnect = () => resolve(undefined)
    }))

    const { getPgClient } = await import('../supabase/functions/_backend/plugin_runtime/utils/pg.ts')
    const c = createContext()

    let settled: 'pending' | 'done' = 'pending'
    const pending = getPgClient(c, true).then((client) => {
      settled = 'done'
      return client
    })

    // Yield so connect() is reached, but do not release it yet.
    await Promise.resolve()
    expect(clientConnectMock).toHaveBeenCalledTimes(1)
    expect(settled).toBe('pending')

    releaseConnect()
    const client = await pending
    expect(settled).toBe('done')
    expect(client).toBeTruthy()
  })

  it('isolates Clients across different Hyperdrive connection strings', async () => {
    const { getPgClient } = await import('../supabase/functions/_backend/plugin_runtime/utils/pg.ts')
    const a = createContext({
      HYPERDRIVE_CAPGO_READ_EU: { connectionString: 'postgres://hyperdrive-a' },
    })
    const b = createContext({
      HYPERDRIVE_CAPGO_READ_EU: { connectionString: 'postgres://hyperdrive-b' },
    })

    const clientA = await getPgClient(a, true)
    const clientB = await getPgClient(b, true)

    expect(clientA).not.toBe(clientB)
    expect(ClientMock).toHaveBeenCalledTimes(2)
    expect(ClientMock.mock.calls[0]?.[0]).toEqual(expect.objectContaining({
      connectionString: 'postgres://hyperdrive-a',
    }))
    expect(ClientMock.mock.calls[1]?.[0]).toEqual(expect.objectContaining({
      connectionString: 'postgres://hyperdrive-b',
    }))
  })

  it('uses Client + end() outside workerd (non-Hyperdrive contract)', async () => {
    getRuntimeKeyMock.mockReturnValue('node')
    const { getPgClient, closeClient } = await import('../supabase/functions/_backend/plugin_runtime/utils/pg.ts')
    const c = createContext()

    const first = await getPgClient(c, true)
    const second = await getPgClient(c, true)

    expect(first).not.toBe(second)
    expect(ClientMock).toHaveBeenCalledTimes(2)
    expect(clientConnectMock).toHaveBeenCalledTimes(0)

    await first.query('SELECT 1')
    expect(clientConnectMock).toHaveBeenCalledTimes(1)
    expect(clientQueryMock).toHaveBeenCalledTimes(1)

    await first.query('SELECT 2')
    expect(clientConnectMock).toHaveBeenCalledTimes(1)
    expect(clientQueryMock).toHaveBeenCalledTimes(2)

    await closeClient(c, first)
    expect(first.end).toHaveBeenCalledTimes(1)
  })

  it('shares a single lazy connect across concurrent first queries outside workerd', async () => {
    getRuntimeKeyMock.mockReturnValue('node')
    let releaseConnect!: () => void
    clientConnectMock.mockImplementationOnce(() => new Promise<undefined>((resolve) => {
      releaseConnect = () => resolve(undefined)
    }))

    const { getPgClient } = await import('../supabase/functions/_backend/plugin_runtime/utils/pg.ts')
    const client = await getPgClient(createContext(), true)

    const p1 = client.query('SELECT 1')
    const p2 = client.query('SELECT 2')
    expect(clientConnectMock).toHaveBeenCalledTimes(1)
    expect(clientQueryMock).toHaveBeenCalledTimes(0)

    releaseConnect()
    await Promise.all([p1, p2])
    expect(clientConnectMock).toHaveBeenCalledTimes(1)
    expect(clientQueryMock).toHaveBeenCalledTimes(2)
  })

  it('retries lazy connect after a failed connection attempt outside workerd', async () => {
    getRuntimeKeyMock.mockReturnValue('node')
    clientConnectMock
      .mockRejectedValueOnce(new Error('transient dial failure'))
      .mockResolvedValueOnce(undefined)

    const { getPgClient } = await import('../supabase/functions/_backend/plugin_runtime/utils/pg.ts')
    const client = await getPgClient(createContext(), true)

    await expect(client.query('SELECT 1')).rejects.toThrow('transient dial failure')
    expect(clientConnectMock).toHaveBeenCalledTimes(1)
    expect(clientQueryMock).toHaveBeenCalledTimes(0)

    await expect(client.query('SELECT 2')).resolves.toBeTruthy()
    expect(clientConnectMock).toHaveBeenCalledTimes(2)
    expect(clientQueryMock).toHaveBeenCalledTimes(1)
  })

  it('ends non-Hyperdrive workerd Clients and logs end failures without throwing', async () => {
    const { cloudlogErr } = await import('../supabase/functions/_backend/plugin_runtime/utils/logging.ts')
    // No Hyperdrive binding → falls through to MAIN_SUPABASE_DB_URL / non-Hyperdrive Client path
    ClientMock.mockImplementationOnce(function ClientMock(
      this: { on: typeof clientOnMock, connect: typeof clientConnectMock, query: typeof clientQueryMock, end: ReturnType<typeof vi.fn> },
      _options?: { connectionString?: string },
    ) {
      this.on = clientOnMock
      this.connect = clientConnectMock
      this.query = clientQueryMock
      this.end = vi.fn(async () => {
        throw new Error('end unsupported')
      })
      return this
    })

    const { getPgClient, closeClient } = await import('../supabase/functions/_backend/plugin_runtime/utils/pg.ts')
    const c = createContext({
      HYPERDRIVE_CAPGO_READ_EU: undefined,
    })
    // Allow fallback when replica is missing
    c.get = (key: string) => {
      if (key === 'requestId')
        return 'request-id'
      return undefined
    }

    const client = await getPgClient(c, false)
    expect(ClientMock).toHaveBeenCalledTimes(1)

    await expect(closeClient(c, client)).resolves.toBeUndefined()
    expect(cloudlogErr).toHaveBeenCalledWith(expect.objectContaining({
      message: 'PG client end failed',
    }))
  })
})
