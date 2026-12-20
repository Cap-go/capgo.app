import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

const queryMock = vi.fn()
const closeClientMock = vi.fn()
const getPgClientMock = vi.fn(async () => mockPgClient(queryMock))

vi.mock('hono/adapter', async (importOriginal) => {
  const actual = await importOriginal<typeof import('hono/adapter')>()
  return {
    ...actual,
    getRuntimeKey: () => 'workerd',
  }
})

vi.mock('../supabase/functions/_backend/plugin_runtime/utils/pg.ts', () => ({
  closeClient: closeClientMock,
  getPgClient: getPgClientMock,
}))

const originalCaches = globalThis.caches

function createContext(requestId = 'req-1') {
  return { get: (key: string) => (key === 'requestId' ? requestId : undefined) } as any
}

describe('file_read_cache deleted lookup', () => {
  it('uses a 2 second deleted lookup timeout budget', async () => {
    const { fileReadCacheTestUtils } = await import('../supabase/functions/_backend/files/file_read_cache.ts')
    expect(fileReadCacheTestUtils.DELETED_LOOKUP_TIMEOUT_MS).toBe(2000)
  })

  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    queryMock.mockResolvedValue({ rows: [] })
    globalThis.caches = undefined as any
  })

  afterEach(() => {
    globalThis.caches = originalCaches
  })

  it('creates a fresh pg client per request, not a module-level pool', async () => {
    const { isAttachmentVersionDeleted } = await import('../supabase/functions/_backend/files/file_read_cache.ts')
    const fileId = 'orgs/test-org/apps/test-app/bundle.zip'
    const contextA = createContext('req-a')
    const contextB = createContext('req-b')

    await isAttachmentVersionDeleted(contextA, fileId)
    await isAttachmentVersionDeleted(contextB, fileId)

    expect(getPgClientMock).toHaveBeenCalledTimes(2)
    expect(getPgClientMock).toHaveBeenNthCalledWith(1, contextA, false)
    expect(getPgClientMock).toHaveBeenNthCalledWith(2, contextB, false)
  })

  it('closes the pg client after the lookup finishes', async () => {
    const { isAttachmentVersionDeleted } = await import('../supabase/functions/_backend/files/file_read_cache.ts')
    const context = createContext()
    const client = mockPgClient(queryMock)

    getPgClientMock.mockResolvedValueOnce(client)

    await isAttachmentVersionDeleted(context, 'orgs/test-org/apps/test-app/bundle.zip')

    expect(closeClientMock).toHaveBeenCalledTimes(1)
    expect(closeClientMock).toHaveBeenCalledWith(context, client)
  })

  it('runs a single standalone cacheable primary SELECT at most once per request context', async () => {
    const { isAttachmentVersionDeleted } = await import('../supabase/functions/_backend/files/file_read_cache.ts')
    const context = createContext()
    const fileId = 'orgs/test-org/apps/test-app/bundle.zip'

    await Promise.all([
      isAttachmentVersionDeleted(context, fileId),
      isAttachmentVersionDeleted(context, fileId),
      isAttachmentVersionDeleted(context, fileId),
    ])

    expect(getPgClientMock).toHaveBeenCalledTimes(1)
    expect(queryMock).toHaveBeenCalledTimes(1)
    expect(queryMock.mock.calls[0]?.[0]).toContain('SELECT deleted, deleted_at')
    expect(queryMock.mock.calls[0]?.[0]).not.toMatch(/BEGIN|COMMIT|now\(|transaction_timestamp/i)
    expect(queryMock.mock.calls[0]?.[1]).toEqual([fileId])
  })

  it('fails open on query error without issuing transaction statements', async () => {
    const { isAttachmentVersionDeleted } = await import('../supabase/functions/_backend/files/file_read_cache.ts')
    queryMock.mockRejectedValueOnce(new Error('query failed'))

    await expect(isAttachmentVersionDeleted(createContext(), 'orgs/test-org/apps/test-app/bundle.zip')).resolves.toBe(false)

    expect(queryMock).toHaveBeenCalledTimes(1)
    expect(queryMock.mock.calls[0]?.[0]).toContain('SELECT deleted, deleted_at')
    expect(closeClientMock).toHaveBeenCalledTimes(1)
  })

  it('uses an uncached bounded transaction for R2 restore verification and rolls back + fails closed on error', async () => {
    const { isAttachmentVersionDeletedForRestore } = await import('../supabase/functions/_backend/files/file_read_cache.ts')
    const fileId = 'orgs/test-org/apps/test-app/bundle.zip'

    await expect(isAttachmentVersionDeletedForRestore(createContext('req-live'), fileId)).resolves.toBe(false)
    expect(queryMock).toHaveBeenCalledTimes(3)
    expect(queryMock.mock.calls[0]?.[0]).toMatch(/^BEGIN READ ONLY; SET LOCAL statement_timeout = '2000ms'; SET LOCAL idle_in_transaction_session_timeout = '2000ms'$/)
    expect(queryMock.mock.calls[1]?.[0]).toContain('SELECT deleted, deleted_at')
    expect(queryMock.mock.calls[1]?.[1]).toEqual([fileId])
    expect(queryMock.mock.calls[2]?.[0]).toBe('COMMIT')

    queryMock.mockClear()
    closeClientMock.mockClear()
    queryMock.mockRejectedValueOnce(new Error('SET LOCAL failed'))

    await expect(isAttachmentVersionDeletedForRestore(createContext('req-err'), fileId)).resolves.toBe(true)
    expect(queryMock.mock.calls.map(([text]) => text).at(-1)).toBe('ROLLBACK')
    expect(closeClientMock).toHaveBeenCalledTimes(1)
  })

  it('re-checks the deleted marker on every call within the same request', async () => {
    const { isAttachmentVersionDeleted } = await import('../supabase/functions/_backend/files/file_read_cache.ts')
    const fileId = 'orgs/test-org/apps/test-app/bundle.zip'
    let markerPresent = false
    globalThis.caches = {
      default: {
        match: async () => (markerPresent ? new Response('deleted') : null),
      },
    } as any

    const context = createContext()
    await isAttachmentVersionDeleted(context, fileId)
    markerPresent = true

    await expect(isAttachmentVersionDeleted(context, fileId)).resolves.toBe(true)
    expect(getPgClientMock).toHaveBeenCalledTimes(1)
  })

  it('fails open when client acquisition exceeds the timeout budget', async () => {
    vi.useFakeTimers()
    try {
      const { fileReadCacheTestUtils, isAttachmentVersionDeleted } = await import('../supabase/functions/_backend/files/file_read_cache.ts')
      const context = createContext()
      const fileId = 'orgs/test-org/apps/test-app/bundle.zip'
      const lateClient = mockPgClient(queryMock)
      let resolveClient: (client: typeof lateClient) => void = () => {}

      getPgClientMock.mockImplementation(() => new Promise((resolve) => {
        resolveClient = resolve
      }))

      const pending = isAttachmentVersionDeleted(context, fileId)
      await vi.advanceTimersByTimeAsync(fileReadCacheTestUtils.DELETED_LOOKUP_TIMEOUT_MS + 50)
      await expect(pending).resolves.toBe(false)

      resolveClient(lateClient)
      await Promise.resolve()
      expect(closeClientMock).toHaveBeenCalledWith(context, lateClient)
    }
    finally {
      vi.useRealTimers()
      getPgClientMock.mockImplementation(async () => mockPgClient(queryMock))
    }
  })

  it('fails open when the lookup exceeds the timeout budget', async () => {
    vi.useFakeTimers()
    try {
      const { fileReadCacheTestUtils, isAttachmentVersionDeleted } = await import('../supabase/functions/_backend/files/file_read_cache.ts')
      const context = createContext()
      const fileId = 'orgs/test-org/apps/test-app/bundle.zip'

      queryMock.mockImplementation(() => new Promise(() => {}))

      const pending = isAttachmentVersionDeleted(context, fileId)
      await vi.advanceTimersByTimeAsync(fileReadCacheTestUtils.DELETED_LOOKUP_TIMEOUT_MS + 50)
      await expect(pending).resolves.toBe(false)

      expect(closeClientMock).toHaveBeenCalledTimes(1)
    }
    finally {
      vi.useRealTimers()
    }
  })
})
