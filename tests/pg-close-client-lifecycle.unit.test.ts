import { beforeEach, describe, expect, it, vi } from 'vitest'

const { getRuntimeKeyMock, PoolMock, ClientMock, poolOnMock, clientOnMock, clientConnectMock } = vi.hoisted(() => {
  const poolOnMock = vi.fn()
  const clientOnMock = vi.fn()
  const clientConnectMock = vi.fn(async () => undefined)
  const PoolMock = vi.fn(function PoolMock(
    this: { on: typeof poolOnMock, end: ReturnType<typeof vi.fn> },
    _options?: { max?: number, connectionString?: string },
  ) {
    this.on = poolOnMock
    this.end = vi.fn(async () => undefined)
    ;(this as any).connect = vi.fn(async () => ({ release: vi.fn() }))
    return this
  })
  const ClientMock = vi.fn(function ClientMock(
    this: { on: typeof clientOnMock, connect: typeof clientConnectMock, end: ReturnType<typeof vi.fn> },
    _options?: { connectionString?: string },
  ) {
    this.on = clientOnMock
    this.connect = clientConnectMock
    this.end = vi.fn(async () => undefined)
    return this
  })
  return {
    getRuntimeKeyMock: vi.fn(() => 'workerd'),
    PoolMock,
    ClientMock,
    poolOnMock,
    clientOnMock,
    clientConnectMock,
  }
})

vi.mock('hono/adapter', () => ({
  getRuntimeKey: getRuntimeKeyMock,
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/pg_driver.ts', () => ({
  Pool: PoolMock,
  Client: ClientMock,
}))

vi.mock('../backend/functions/_backend/utils/logging.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../backend/functions/_backend/utils/logging.ts')>()
  return {
    ...actual,
    cloudlog: vi.fn(),
    cloudlogErr: vi.fn(),
  }
})

vi.mock('../backend/functions/_backend/utils/utils.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../backend/functions/_backend/utils/utils.ts')>()
  return {
    ...actual,
    backgroundTask: vi.fn((_c: any, p: any) => p),
    getEnv: vi.fn((_c, key: string) => {
      if (key === 'ENV_NAME')
        return 'capgo_api-eu-prod-test'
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
  const variables = new Map<string, unknown>([['requestId', 'request-id']])
  return {
    env: {
      HYPERDRIVE_CAPGO_READ_EU: { connectionString: 'postgres://hyperdrive-eu' },
      ...env,
    },
    get: (key: string) => variables.get(key),
    set: (key: string, value: unknown) => variables.set(key, value),
    req: {
      raw: {
        cf: { continent: 'EU' },
        headers: new Headers(),
      },
      url: 'http://localhost/private/latency',
      header: () => undefined,
    },
    res: {
      headers: new Headers([['X-Worker-Source', 'api']]),
    },
  } as any
}

describe('main pg.ts Hyperdrive pg Client lifecycle', () => {
  beforeEach(() => {
    vi.resetModules()
    PoolMock.mockClear()
    ClientMock.mockClear()
    poolOnMock.mockClear()
    clientOnMock.mockClear()
    clientConnectMock.mockReset()
    clientConnectMock.mockImplementation(async () => undefined)
    getRuntimeKeyMock.mockReturnValue('workerd')
  })

  it('uses a fresh connected Client per Hyperdrive request and does not end() it', async () => {
    const { getPgClient, closeClient } = await import('../backend/functions/_backend/utils/pg.ts')
    const c = createContext()

    const first = await getPgClient(c, true)
    const second = await getPgClient(c, true)

    expect(first).not.toBe(second)
    expect(ClientMock).toHaveBeenCalledTimes(2)
    expect(PoolMock).not.toHaveBeenCalled()
    expect(clientConnectMock).toHaveBeenCalledTimes(2)

    await closeClient(c, first)
    expect(first.end).not.toHaveBeenCalled()
  })

  it('shares one Pool per request outside workerd and ends it after the last close', async () => {
    getRuntimeKeyMock.mockReturnValue('node')
    const { getPgClient, closeClient } = await import('../backend/functions/_backend/utils/pg.ts')
    const c = createContext()

    const first = await getPgClient(c, true)
    const second = await getPgClient(c, true)

    expect(first).toBe(second)
    expect(PoolMock).toHaveBeenCalledTimes(1)
    expect(ClientMock).not.toHaveBeenCalled()
    expect(PoolMock.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ max: 4 }))

    await closeClient(c, first)
    expect(first.end).not.toHaveBeenCalled()
    await closeClient(c, second)
    expect(first.end).toHaveBeenCalledTimes(1)

    // Once ended, the next call opens a fresh Pool; other requests never share it.
    const third = await getPgClient(c, true)
    const otherRequest = await getPgClient(createContext(), true)
    expect(third).not.toBe(first)
    expect(otherRequest).not.toBe(third)
    expect(PoolMock).toHaveBeenCalledTimes(3)
  })

  it('ends non-Hyperdrive workerd Pools and logs end failures without throwing', async () => {
    const { cloudlogErr } = await import('../backend/functions/_backend/utils/logging.ts')
    PoolMock.mockImplementation(function PoolMock(
      this: { on: typeof poolOnMock, end: ReturnType<typeof vi.fn> },
      _options?: { max?: number },
    ) {
      this.on = poolOnMock
      this.end = vi.fn(async () => {
        throw new Error('end unsupported')
      })
      return this
    })

    const { getPgClient, closeClient } = await import('../backend/functions/_backend/utils/pg.ts')
    const c = createContext({
      HYPERDRIVE_CAPGO_READ_EU: undefined,
    })

    const client = await getPgClient(c, false)
    expect(PoolMock).toHaveBeenCalled()
    expect(PoolMock.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ max: 1 }))
    expect(ClientMock).not.toHaveBeenCalled()

    await expect(closeClient(c, client)).resolves.toBeUndefined()
    expect(cloudlogErr).toHaveBeenCalledWith(expect.objectContaining({
      message: 'PG client end failed',
    }))
  })

  it('keeps Hyperdrive primary readers free of pinned transactions and never ends them', async () => {
    const query = vi.fn().mockResolvedValue({})
    ClientMock.mockImplementation(function (this: any) {
      this.on = clientOnMock
      this.connect = clientConnectMock
      this.query = query
      this.end = vi.fn()
      return this
    })
    const { getPgClient, closeClient } = await import('../backend/functions/_backend/utils/pg.ts')
    const c = createContext({
      HYPERDRIVE_CAPGO_READ_EU: undefined,
      HYPERDRIVE_CAPGO_DIRECT_EU: { connectionString: 'postgres://hyperdrive-primary' },
    })
    const reader = await getPgClient(c, true)
    expect(closeClient(c, reader)).toBeUndefined()
    expect(query).not.toHaveBeenCalled()
    expect(reader.end).not.toHaveBeenCalled()
  })

  it('retries a direct Pool checkout refused with 53300, for promise and callback callers', async () => {
    getRuntimeKeyMock.mockReturnValue('node')
    const client = { release: vi.fn() }
    const tooMany = Object.assign(new Error('sorry, too many clients already'), { code: '53300' })
    const rawConnect = vi.fn()
      .mockRejectedValueOnce(tooMany)
      .mockRejectedValueOnce(tooMany)
      .mockResolvedValue(client)
    PoolMock.mockImplementationOnce(function (this: any) {
      this.on = poolOnMock
      this.end = vi.fn(async () => undefined)
      this.connect = rawConnect
      return this
    })
    const { getPgClient } = await import('../backend/functions/_backend/utils/pg.ts')
    const pool = await getPgClient(createContext({ HYPERDRIVE_CAPGO_READ_EU: undefined }), false) as any

    await expect(pool.connect()).resolves.toBe(client)
    expect(rawConnect).toHaveBeenCalledTimes(3)

    const other = Object.assign(new Error('password authentication failed'), { code: '28P01' })
    rawConnect.mockRejectedValueOnce(other)
    const callback = vi.fn()
    pool.connect(callback)
    await vi.waitFor(() => expect(callback).toHaveBeenCalledWith(other))
    expect(rawConnect).toHaveBeenCalledTimes(4)
  })

  describe('per-request Hyperdrive Client reuse', () => {
    function useFakeHyperdriveClients() {
      const instances: any[] = []
      ClientMock.mockImplementation(function (this: any) {
        this.on = clientOnMock
        this.connect = clientConnectMock
        this.end = vi.fn()
        this.txStatus = 'I'
        this.readyForQuery = true
        this.getTransactionStatus = () => this.txStatus
        this.isFakeClient = true
        // Like pg.Client#query, which reads its own state through `this` (the Client or its handle).
        this.query = vi.fn(async function (this: { isFakeClient?: boolean } | undefined) {
          if (this?.isFakeClient !== true)
            throw new TypeError('query called without its Client as this')
          return { rows: [] }
        })
        instances.push(this)
        return this
      })
      return instances
    }

    it('reuses a closed idle Client for the next call in the same request only', async () => {
      const instances = useFakeHyperdriveClients()
      const { getPgClient, closeClient } = await import('../backend/functions/_backend/utils/pg.ts')
      const c = createContext()

      const first = await getPgClient(c, true)
      await closeClient(c, first)
      const second = await getPgClient(c, true)
      expect(instances).toHaveLength(1)
      expect(second).not.toBe(first)

      // Another request never gets this request's Client.
      await getPgClient(createContext(), true)
      expect(instances).toHaveLength(2)
    })

    it('never hands one Client to two open holders', async () => {
      const instances = useFakeHyperdriveClients()
      const { getPgClient, closeClient } = await import('../backend/functions/_backend/utils/pg.ts')
      const c = createContext()

      const a = await getPgClient(c, true)
      const b = await getPgClient(c, true)
      expect(instances).toHaveLength(2)

      // A double close must not put the Client on the idle list twice.
      await closeClient(c, a)
      await closeClient(c, a)
      await getPgClient(c, true)
      await getPgClient(c, true)
      expect(instances).toHaveLength(3)
      await closeClient(c, b)
    })

    it('does not reuse a Client closed inside a transaction, mid-query or after a failed release', async () => {
      const instances = useFakeHyperdriveClients()
      const { getPgClient, closeClient, releasePgClient, checkoutPgClient } = await import('../backend/functions/_backend/utils/pg.ts')
      const c = createContext()

      const inTx = await getPgClient(c, true)
      instances[0].txStatus = 'T'
      await closeClient(c, inTx)
      const busy = await getPgClient(c, true)
      instances[1].readyForQuery = false
      await closeClient(c, busy)
      const locked = await getPgClient(c, true)
      releasePgClient(locked, await checkoutPgClient(locked), new Error('unlock failed'))
      await closeClient(c, locked)
      await getPgClient(c, true)
      expect(instances).toHaveLength(4)
    })

    it('sends queries made after close to a dedicated Client, not the reused one', async () => {
      const instances = useFakeHyperdriveClients()
      const { getPgClient, closeClient } = await import('../backend/functions/_backend/utils/pg.ts')
      const c = createContext()

      const first = await getPgClient(c, true)
      await closeClient(c, first)
      const second = await getPgClient(c, true)
      await second.query('SELECT 2')
      await first.query('SELECT 1')

      expect(instances).toHaveLength(2)
      expect(instances[0].query).toHaveBeenCalledWith('SELECT 2')
      expect(instances[0].query).not.toHaveBeenCalledWith('SELECT 1')
      expect(instances[1].query).toHaveBeenCalledWith('SELECT 1')
    })
  })

  describe('durable Object request scope', () => {
    function useEndableHyperdriveClients() {
      const instances: any[] = []
      ClientMock.mockImplementation(function (this: any) {
        this.on = clientOnMock
        this.connect = clientConnectMock
        this.end = vi.fn(async () => undefined)
        this.getTransactionStatus = () => 'I'
        this.readyForQuery = true
        this.query = vi.fn(async () => ({ rows: [] }))
        instances.push(this)
        return this
      })
      return instances
    }

    async function useEveryKindOfClient(c: any) {
      const { getPgClient, closeClient } = await import('../backend/functions/_backend/utils/pg.ts')
      const first = await getPgClient(c, true)
      const held = await getPgClient(c, true)
      await closeClient(c, first)
      // Reuses the idle Client, then a query after close opens a dedicated one.
      const reused = await getPgClient(c, true)
      await first.query('SELECT 1')
      await closeClient(c, reused)
      await closeClient(c, held)
    }

    it('ends every Hyperdrive Client it opened, once, at settle and not before', async () => {
      const instances = useEndableHyperdriveClients()
      // Same module instance as pg.ts after vi.resetModules, so instanceof matches.
      const { DoRequestScope } = await import('../backend/functions/_backend/utils/do_request_scope.ts')
      const scope = new DoRequestScope()

      await useEveryKindOfClient({ ...createContext(), executionCtx: scope })

      expect(instances).toHaveLength(3)
      for (const client of instances)
        expect(client.end).not.toHaveBeenCalled()
      await scope.settle()
      for (const client of instances)
        expect(client.end).toHaveBeenCalledTimes(1)
    })

    it('never ends Hyperdrive Clients in a normal Worker request', async () => {
      const instances = useEndableHyperdriveClients()
      const workerCtx = { waitUntil: vi.fn(), passThroughOnException: vi.fn(), props: {} }

      await useEveryKindOfClient({ ...createContext(), executionCtx: workerCtx })

      expect(instances).toHaveLength(3)
      for (const client of instances)
        expect(client.end).not.toHaveBeenCalled()
    })

    it('closeClientNow ends a DO Hyperdrive Client immediately, drops it from idle reuse, and avoids double-end at settle', async () => {
      const instances = useEndableHyperdriveClients()
      const { DoRequestScope } = await import('../backend/functions/_backend/utils/do_request_scope.ts')
      const { getPgClient, closeClient, closeClientNow } = await import('../backend/functions/_backend/utils/pg.ts')
      const scope = new DoRequestScope()
      const c = { ...createContext(), executionCtx: scope }

      const first = await getPgClient(c, true)
      await closeClientNow(c, first)
      expect(instances).toHaveLength(1)
      expect(instances[0].end).toHaveBeenCalledTimes(1)

      // Ended client must not be reused from the idle list.
      const second = await getPgClient(c, true)
      expect(instances).toHaveLength(2)
      expect(instances[1].end).not.toHaveBeenCalled()
      closeClient(c, second)

      await scope.settle()
      expect(instances[0].end).toHaveBeenCalledTimes(1)
      expect(instances[1].end).toHaveBeenCalledTimes(1)
    })

    it('closeClientNow does not end Hyperdrive Clients in a normal Worker request', async () => {
      const instances = useEndableHyperdriveClients()
      const { getPgClient, closeClientNow } = await import('../backend/functions/_backend/utils/pg.ts')
      const workerCtx = { waitUntil: vi.fn(), passThroughOnException: vi.fn(), props: {} }
      const c = { ...createContext(), executionCtx: workerCtx }

      const first = await getPgClient(c, true)
      await closeClientNow(c, first)
      expect(instances).toHaveLength(1)
      expect(instances[0].end).not.toHaveBeenCalled()
    })
  })
})
