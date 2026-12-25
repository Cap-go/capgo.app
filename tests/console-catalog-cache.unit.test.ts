import type { Context } from 'hono'
import type { ConsoleQueryRequest } from '../backend/functions/_backend/private/console_query_sql.ts'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

const mocks = vi.hoisted(() => ({
  catalog: vi.fn(),
  transactionQuery: vi.fn(),
  execute: vi.fn(),
  release: vi.fn(),
  events: [] as string[],
}))

vi.mock('../backend/functions/_backend/utils/logging.ts', () => ({ cloudlogErr: vi.fn() }))
vi.mock('../backend/functions/_backend/utils/pg.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('../backend/functions/_backend/utils/pg.ts')>()
  const client = Object.assign(
    mockPgClient((text, values) => values === undefined ? mocks.transactionQuery(text) : mocks.transactionQuery(text, values)),
    { release: mocks.release },
  )
  return {
    ...original,
    getPgClient: async () => ({ connect: async () => client }),
    closeClient: vi.fn(),
  }
})

const { clearConsoleQueryCatalogCache, runConsoleQuery } = await import('../backend/functions/_backend/private/console_query_run.ts')
const c = { get: () => undefined } as unknown as Context
const request: ConsoleQueryRequest = {
  kind: 'table', name: 'orgs', args: [], operations: [{ method: 'select', args: ['id'] }],
}
const session = { role: 'authenticated' as const, claims: { sub: '11111111-1111-4111-8111-111111111111' } }

beforeEach(() => {
  vi.clearAllMocks()
  clearConsoleQueryCatalogCache()
  mocks.events.length = 0
  mocks.catalog.mockImplementation(async () => {
    mocks.events.push('catalog')
    return { rows: [{ columns: [{ table_name: 'orgs', column_name: 'id', udt: 'uuid' }], foreign_keys: [], functions: [] }] }
  })
  mocks.transactionQuery.mockImplementation(async (text: string) => {
    if (text.includes('AS foreign_keys'))
      return mocks.catalog()
    if (text.includes('FROM "public"."orgs"'))
      return mocks.execute(text)
    mocks.events.push(text.startsWith('BEGIN') ? 'begin' : text.includes('SET LOCAL ROLE') ? 'role' : text)
    return { rows: [] }
  })
  mocks.execute.mockImplementation(async () => {
    mocks.events.push('user query')
    return { rows: [{ row: { id: session.claims.sub } }] }
  })
})

describe('console catalog caching and caller isolation', () => {
  it('bounds cold metadata with a server timeout before assuming the caller role', async () => {
    const result = await runConsoleQuery(c, request, session)
    expect(result.error).toBeNull()
    expect(mocks.events).toEqual(['begin', 'catalog', 'role', 'user query', 'COMMIT'])
    const begin = mocks.transactionQuery.mock.calls[0][0] as string
    expect(begin).toContain('SET LOCAL statement_timeout = 10000')
    expect(begin).toContain('SET LOCAL idle_in_transaction_session_timeout = 15000')
    expect(begin).not.toContain('SET LOCAL ROLE')
    const setup = mocks.transactionQuery.mock.calls[2][0] as string
    expect(setup).toContain('SET LOCAL ROLE authenticated')
    expect(setup).toContain(session.claims.sub)
    expect(setup).toContain('SET LOCAL row_security = on')
    expect(mocks.release).toHaveBeenCalledOnce()
  })

  it('reuses only metadata across callers and sets each caller in a new transaction', async () => {
    await runConsoleQuery(c, request, session)
    const other = { role: 'authenticated' as const, claims: { sub: '22222222-2222-4222-8222-222222222222' } }
    await runConsoleQuery(c, request, other)
    expect(mocks.catalog).toHaveBeenCalledOnce()
    expect(mocks.execute).toHaveBeenCalledTimes(2)
    const setup = mocks.transactionQuery.mock.calls[5][0] as string
    expect(setup).toContain(other.claims.sub)
    expect(setup).not.toContain(session.claims.sub)
  })

  it('lets a second caller populate the cache while the first read is pending', async () => {
    const started = Promise.withResolvers<void>()
    const pending = Promise.withResolvers<never>()
    mocks.catalog.mockImplementationOnce(() => {
      started.resolve()
      return pending.promise
    })
    const first = expect(runConsoleQuery(c, request, session)).rejects.toThrow('request ended')
    await started.promise
    try {
      expect((await runConsoleQuery(c, request, session)).error).toBeNull()
    }
    finally {
      pending.reject(new Error('request ended'))
      await first
    }

    // A late failure must not evict the other caller's completed catalog.
    expect((await runConsoleQuery(c, request, session)).error).toBeNull()
    expect(mocks.catalog).toHaveBeenCalledTimes(2)
    expect(mocks.execute).toHaveBeenCalledTimes(2)
  })

  it('rolls back failed metadata and retries discovery on the next request', async () => {
    mocks.catalog.mockRejectedValueOnce(new Error('catalog unavailable'))
    await expect(runConsoleQuery(c, request, session)).rejects.toThrow('catalog unavailable')
    expect(mocks.transactionQuery).toHaveBeenLastCalledWith('ROLLBACK')
    expect(mocks.execute).not.toHaveBeenCalled()
    await runConsoleQuery(c, request, session)
    expect(mocks.catalog).toHaveBeenCalledTimes(2)
    expect(mocks.execute).toHaveBeenCalledOnce()
  })

  it('never executes a data query if assuming the caller role fails', async () => {
    await runConsoleQuery(c, request, session)
    mocks.execute.mockClear()
    mocks.release.mockClear()
    mocks.transactionQuery.mockRejectedValueOnce(new Error('role setup failed'))
    await expect(runConsoleQuery(c, request, session)).rejects.toThrow('role setup failed')
    expect(mocks.execute).not.toHaveBeenCalled()
    expect(mocks.transactionQuery).toHaveBeenLastCalledWith('ROLLBACK')
    expect(mocks.release).toHaveBeenCalledOnce()
  })

  it('reuses a valid cross-isolate Cache API catalog without querying Postgres metadata', async () => {
    const store = new Map<string, Response>()
    vi.stubGlobal('caches', {
      open: async () => ({
        match: async (req: Request) => store.get(req.url)?.clone(),
        put: async (req: Request, res: Response) => {
          store.set(req.url, res.clone())
        },
      }),
    })
    const ctx = {
      get: () => undefined,
      req: {
        url: 'https://api.capgo.app/private/console/query',
        header: () => undefined,
      },
    } as unknown as Context
    try {
      // Cold miss reads Postgres metadata once and populates Cache API.
      const first = await runConsoleQuery(ctx, request, session)
      expect(first.error).toBeNull()
      expect(mocks.catalog).toHaveBeenCalledOnce()
      expect(store.size).toBe(1)

      // Simulated fresh isolate hits Cache API with zero DB catalog reads.
      clearConsoleQueryCatalogCache()
      const second = await runConsoleQuery(ctx, request, session)
      expect(second.error).toBeNull()
      expect(mocks.catalog).toHaveBeenCalledOnce()

      // Invalid cached payload falls back to the database catalog read.
      const [key] = [...store.keys()]
      store.set(key, new Response(JSON.stringify({ columns: [], foreign_keys: [], functions: [] })))
      clearConsoleQueryCatalogCache()
      const third = await runConsoleQuery(ctx, request, session)
      expect(third.error).toBeNull()
      expect(mocks.catalog).toHaveBeenCalledTimes(2)
    }
    finally {
      vi.unstubAllGlobals()
    }
  })

  it('partitions Cache API keys by CF_VERSION_METADATA.id when available', async () => {
    const store = new Map<string, Response>()
    vi.stubGlobal('caches', {
      open: async () => ({
        match: async (req: Request) => store.get(req.url)?.clone(),
        put: async (req: Request, res: Response) => {
          store.set(req.url, res.clone())
        },
      }),
    })
    const ctxV1 = {
      get: () => undefined,
      env: { CF_VERSION_METADATA: { id: 'deploy-v1' } },
      req: { url: 'https://api.capgo.app/private/console/query', header: () => undefined },
    } as unknown as Context
    const ctxV2 = {
      get: () => undefined,
      env: { CF_VERSION_METADATA: { id: 'deploy-v2' } },
      req: { url: 'https://api.capgo.app/private/console/query', header: () => undefined },
    } as unknown as Context
    try {
      await runConsoleQuery(ctxV1, request, session)
      expect(mocks.catalog).toHaveBeenCalledOnce()
      expect([...store.keys()][0]).toContain('deploy-v1')

      clearConsoleQueryCatalogCache()
      await runConsoleQuery(ctxV2, request, session)
      expect(mocks.catalog).toHaveBeenCalledTimes(2)
      expect([...store.keys()].some(k => k.includes('deploy-v2'))).toBe(true)
    }
    finally {
      vi.unstubAllGlobals()
    }
  })

  it('refreshes a stale cached catalog once on schema mismatch and enforces the refresh cooldown', async () => {
    const store = new Map<string, Response>()
    vi.stubGlobal('caches', {
      open: async () => ({
        match: async (req: Request) => store.get(req.url)?.clone(),
        put: async (req: Request, res: Response) => {
          store.set(req.url, res.clone())
        },
      }),
    })
    const ctx = {
      get: () => undefined,
      req: { url: 'https://api.capgo.app/private/console/query', header: () => undefined },
    } as unknown as Context
    const newColRequest: ConsoleQueryRequest = {
      kind: 'table', name: 'orgs', args: [], operations: [{ method: 'select', args: ['id, added_col'] }],
    }
    const stillMissingRequest: ConsoleQueryRequest = {
      kind: 'table', name: 'orgs', args: [], operations: [{ method: 'select', args: ['id, nonexistent_col'] }],
    }
    const nowSpy = vi.spyOn(Date, 'now')
    try {
      // Seed stale catalog missing added_col at t=1000.
      nowSpy.mockReturnValue(1000)
      mocks.catalog.mockResolvedValueOnce({
        rows: [{ columns: [{ table_name: 'orgs', column_name: 'id', udt: 'uuid' }], foreign_keys: [], functions: [] }],
      })
      await runConsoleQuery(ctx, request, session)
      expect(mocks.catalog).toHaveBeenCalledOnce()

      // After cooldown (t=15000), a new column refreshes catalog once and updates Cache API.
      nowSpy.mockReturnValue(15_000)
      mocks.catalog.mockResolvedValueOnce({
        rows: [{
          columns: [
            { table_name: 'orgs', column_name: 'id', udt: 'uuid' },
            { table_name: 'orgs', column_name: 'added_col', udt: 'text' },
          ],
          foreign_keys: [],
          functions: [],
        }],
      })
      const refreshed = await runConsoleQuery(ctx, newColRequest, session)
      expect(refreshed.error).toBeNull()
      expect(mocks.catalog).toHaveBeenCalledTimes(2)
      const [key] = [...store.keys()]
      expect(await store.get(key)?.text()).toContain('added_col')

      // Within the 10s cooldown (t=16000), genuinely missing columns do not re-query pg_catalog.
      nowSpy.mockReturnValue(16_000)
      const missing = await runConsoleQuery(ctx, stillMissingRequest, session)
      expect(missing.error?.code).toBe('42703')
      expect(mocks.catalog).toHaveBeenCalledTimes(2)
    }
    finally {
      nowSpy.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it('prevents concurrent schema-mismatch requests from stampeding catalog refreshes', async () => {
    const store = new Map<string, Response>()
    vi.stubGlobal('caches', {
      open: async () => ({
        match: async (req: Request) => store.get(req.url)?.clone(),
        put: async (req: Request, res: Response) => {
          store.set(req.url, res.clone())
        },
      }),
    })
    const ctx = {
      get: () => undefined,
      req: { url: 'https://api.capgo.app/private/console/query', header: () => undefined },
    } as unknown as Context
    const newColRequest: ConsoleQueryRequest = {
      kind: 'table', name: 'orgs', args: [], operations: [{ method: 'select', args: ['id, added_col'] }],
    }
    const nowSpy = vi.spyOn(Date, 'now')
    const refreshStarted = Promise.withResolvers<void>()
    const refreshGate = Promise.withResolvers<void>()
    try {
      nowSpy.mockReturnValue(1000)
      mocks.catalog.mockResolvedValueOnce({
        rows: [{ columns: [{ table_name: 'orgs', column_name: 'id', udt: 'uuid' }], foreign_keys: [], functions: [] }],
      })
      await runConsoleQuery(ctx, request, session)
      expect(mocks.catalog).toHaveBeenCalledOnce()

      nowSpy.mockReturnValue(15_000)
      mocks.catalog.mockImplementationOnce(async () => {
        refreshStarted.resolve()
        await refreshGate.promise
        return {
          rows: [{
            columns: [
              { table_name: 'orgs', column_name: 'id', udt: 'uuid' },
              { table_name: 'orgs', column_name: 'added_col', udt: 'text' },
            ],
            foreign_keys: [],
            functions: [],
          }],
        }
      })

      const first = runConsoleQuery(ctx, newColRequest, session)
      await refreshStarted.promise
      // Second concurrent request arrives while the first refresh is still in flight.
      const second = await runConsoleQuery(ctx, newColRequest, session)
      expect(second.error?.code).toBe('42703')
      expect(mocks.catalog).toHaveBeenCalledTimes(2)

      refreshGate.resolve()
      const firstResult = await first
      expect(firstResult.error).toBeNull()
      expect(mocks.catalog).toHaveBeenCalledTimes(2)
    }
    finally {
      refreshGate.resolve()
      nowSpy.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it('refreshes a stale cached catalog when Postgres raises driver 42703 for a removed column', async () => {
    const store = new Map<string, Response>()
    vi.stubGlobal('caches', {
      open: async () => ({
        match: async (req: Request) => store.get(req.url)?.clone(),
        put: async (req: Request, res: Response) => {
          store.set(req.url, res.clone())
        },
      }),
    })
    const ctx = {
      get: () => undefined,
      req: { url: 'https://api.capgo.app/private/console/query', header: () => undefined },
    } as unknown as Context
    const removedColRequest: ConsoleQueryRequest = {
      kind: 'table', name: 'orgs', args: [], operations: [{ method: 'select', args: ['id, removed_col'] }],
    }
    const nowSpy = vi.spyOn(Date, 'now')
    try {
      nowSpy.mockReturnValue(1000)
      mocks.catalog.mockResolvedValueOnce({
        rows: [{
          columns: [
            { table_name: 'orgs', column_name: 'id', udt: 'uuid' },
            { table_name: 'orgs', column_name: 'removed_col', udt: 'text' },
          ],
          foreign_keys: [],
          functions: [],
        }],
      })
      await runConsoleQuery(ctx, request, session)
      expect(mocks.catalog).toHaveBeenCalledOnce()

      nowSpy.mockReturnValue(15_000)
      const pgErr = Object.assign(new Error('column orgs.removed_col does not exist'), {
        name: 'DatabaseError',
        code: '42703',
        severity: 'ERROR',
      })
      mocks.execute.mockRejectedValueOnce(pgErr)
      mocks.catalog.mockResolvedValueOnce({
        rows: [{
          columns: [{ table_name: 'orgs', column_name: 'id', udt: 'uuid' }],
          foreign_keys: [],
          functions: [],
        }],
      })
      const result = await runConsoleQuery(ctx, removedColRequest, session)
      expect(result.error?.code).toBe('42703')
      expect(mocks.catalog).toHaveBeenCalledTimes(2)
      const [key] = [...store.keys()]
      expect(await store.get(key)?.text()).not.toContain('removed_col')
    }
    finally {
      nowSpy.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it('expires the in-isolate catalog after the 60s shared cache TTL even without schema mismatch errors', async () => {
    const store = new Map<string, Response>()
    vi.stubGlobal('caches', {
      open: async () => ({
        match: async (req: Request) => store.get(req.url)?.clone(),
        put: async (req: Request, res: Response) => {
          store.set(req.url, res.clone())
        },
      }),
    })
    const ctx = {
      get: () => undefined,
      req: { url: 'https://api.capgo.app/private/console/query', header: () => undefined },
    } as unknown as Context
    const nowSpy = vi.spyOn(Date, 'now')
    try {
      nowSpy.mockReturnValue(1000)
      const first = await runConsoleQuery(ctx, request, session)
      expect(first.error).toBeNull()
      expect(mocks.catalog).toHaveBeenCalledOnce()

      // Within TTL (t=30_000), the isolate serves directly from memory without querying DB.
      nowSpy.mockReturnValue(30_000)
      const warm = await runConsoleQuery(ctx, request, session)
      expect(warm.error).toBeNull()
      expect(mocks.catalog).toHaveBeenCalledOnce()

      // After TTL (t=62_000) with no shared cache entry, the isolate reloads even for a normal query.
      store.clear()
      nowSpy.mockReturnValue(62_000)
      const reloaded = await runConsoleQuery(ctx, request, session)
      expect(reloaded.error).toBeNull()
      expect(mocks.catalog).toHaveBeenCalledTimes(2)
    }
    finally {
      nowSpy.mockRestore()
      vi.unstubAllGlobals()
    }
  })
})
