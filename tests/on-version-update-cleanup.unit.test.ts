import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient, mockPgExecutor } from './support/reylo-mock-client.ts'

const ORG_1 = '11111111-1111-4111-8111-111111111111'
const ORG_2 = '22222222-2222-4222-8222-222222222222'

const {
  versionMeta,
  callOrder,
  closeClient,
  createStatsMeta,
  deleteObject,
  getPgExecutor,
  getPath,
  getPgClient,
  getSizeDiagnostics,
  moveObjectToTrash,
  pgQuery,
  purgeFileReadCache,
} = vi.hoisted(() => {
  const callOrder: string[] = []
  const versionMeta: { value: { size: number } | null } = { value: null }
  const manifestSelectWhere = vi.fn(async (): Promise<any[]> => [])
  // Every suite installs its SQL behavior through mockCleanupPg().
  const pgQuery = vi.fn(async (_sql: string, _params?: any[]): Promise<any> => ({ rows: [], rowCount: 0 }))
  const compilePgExecutorQuery = async (query: any) => {
    const { compileSql } = await import('../backend/functions/_backend/plugin_runtime/utils/pg_sql.ts')
    return compileSql(query)
  }
  const pgExecute = async (query: any) => {
    const { sql: queryText, params } = await compilePgExecutorQuery(query)
    return pgQuery(queryText, params)
  }
  const pgDelete = (_table: unknown) => ({
    where: async (condition: any) => {
      const { sql: whereSql, params } = await compilePgExecutorQuery(condition)
      return pgQuery(`DELETE FROM public.manifest WHERE ${whereSql}`, params)
    },
  })
  const pgTransaction = vi.fn(async (operation: (tx: any) => Promise<unknown>) => {
    callOrder.push('begin')
    try {
      const tx = Object.assign(mockPgExecutor((sql, params) => pgQuery(sql, params ? [...params] : [])), { delete: pgDelete })
      const result = await operation(tx)
      callOrder.push('commit_entry')
      return result
    }
    catch (error) {
      callOrder.push('rollback_entry')
      throw error
    }
  })
  const moveObjectToTrash = vi.fn(async (..._args: any[]) => {
    callOrder.push('r2_trash')
    return true
  })
  const getSizeDiagnostics = vi.fn(async (): Promise<any> => ({
    size: 4321,
    selectedCandidateKey: 'bundle.zip',
    lastModified: '2026-01-02T03:04:05.000Z',
    attempts: [],
  }))
  return {
    versionMeta,
    callOrder,
    closeClient: vi.fn(),
    createStatsMeta: vi.fn(),
    deleteObject: vi.fn(),
    pgTransaction,
    getPgExecutor: vi.fn(() => ({
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: manifestSelectWhere,
        })),
      })),
      execute: pgExecute,
      transaction: pgTransaction,
    })),
    getPath: vi.fn(),
    getPgClient: vi.fn(async () => mockPgClient((sql, params) => pgQuery(sql, params ? [...params] : []))),
    getSizeDiagnostics,
    manifestSelectWhere,
    moveObjectToTrash,
    pgQuery,
    purgeFileReadCache: vi.fn(async () => {}),
  }
})

vi.mock('../backend/functions/_backend/files/file_read_cache.ts', () => ({
  isVersionDeleted: (row: { deleted?: boolean | null, deleted_at?: string | Date | null } | null | undefined) => {
    if (!row)
      return false
    return row.deleted === true || row.deleted_at != null
  },
  purgeFileReadCache,
}))

vi.mock('../backend/functions/_backend/utils/s3.ts', () => ({
  getPath,
  s3: {
    deleteObject,
    moveObjectToTrash,
    getSizeDiagnostics,
  },
}))

vi.mock('../backend/functions/_backend/utils/stats.ts', () => ({
  createStatsMeta,
}))

vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({
  closeClient,
  getPgExecutor,
  getPgClient,
  // Runs the body on the mocked client: tests see the same queries.
  withPgTransaction: async (pg: any, run: (client: any) => unknown) => run(pg),
}))

vi.mock('../backend/functions/_backend/utils/logging.ts', () => ({
  cloudlog: vi.fn(),
  cloudlogErr: vi.fn(),
  serializeError: vi.fn((err: unknown) => String(err)),
}))

const { deleteIt, onVersionUpdateTestUtils } = await import('../backend/functions/_backend/triggers/on_version_update.ts')

// When the deleting update fired its trigger (server-side), unlike the client-writable deleted_at.
const OCCURRED_AT = '2026-01-02T03:04:05.000Z'

function createContext() {
  return {
    get: vi.fn((key: string) => key === 'webhookOccurredAt' ? OCCURRED_AT : undefined),
    json: vi.fn((body: unknown, status = 200) => new Response(JSON.stringify(body), { status })),
  } as any
}

function createVersion(overrides: Record<string, unknown> = {}) {
  return {
    deleted: true,
    deleted_at: '2026-01-01T00:00:00Z',
    app_id: 'com.cleanup.test',
    id: 123,
    manifest: null,
    manifest_count: 0,
    name: '1.0.0',
    owner_org: ORG_1,
    r2_path: `orgs/${ORG_1}/apps/com.cleanup.test/1.0.0.zip`,
    checksum: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    storage_provider: 'r2',
    ...overrides,
  } as any
}

function mockCleanupPg() {
  pgQuery.mockImplementation(async (query: string) => {
    if (query.includes('set_config'))
      return { rows: [{ set_config: 'ok' }] }
    if (query.includes('pg_advisory_xact_lock'))
      return { rows: [{ pg_advisory_xact_lock: '' }] }
    if (query.includes('SELECT deleted'))
      return { rows: [{ deleted: true, deleted_at: null }] }
    if (query.includes('WITH prev AS'))
      callOrder.push('finalize')
    if (query.includes('SELECT size') && query.includes('FROM public.app_versions_meta'))
      return { rows: versionMeta.value ? [versionMeta.value] : [] }
    if (query.includes('notify_updates_edge_cache_purge'))
      return { rows: [{ ok: null }] }
    return { rows: [], rowCount: 0 }
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  callOrder.length = 0
  mockCleanupPg()
  moveObjectToTrash.mockImplementation(async () => {
    callOrder.push('r2_trash')
    return true
  })
  createStatsMeta.mockResolvedValue({ error: null })
  versionMeta.value = { size: 1234 }
})

describe('deleted version storage boundaries', () => {
  it('leaves shared and unreferenced delta objects intact and trashes only the canonical ZIP', async () => {
    const response = await deleteIt(createContext(), createVersion({ manifest_count: 2 }))
    expect(response.status).toBe(200)
    expect(callOrder).toContain('finalize')
    expect(moveObjectToTrash.mock.calls.map(args => args[1])).toEqual([createVersion().r2_path])
    expect(deleteObject).not.toHaveBeenCalled()
    const statements = pgQuery.mock.calls.map(([sql]) => sql)
    expect(statements.filter(sql => sql.startsWith('UPDATE public.channels'))).toHaveLength(2)
    expect(purgeFileReadCache).toHaveBeenCalledWith(createVersion().r2_path, createVersion().checksum)
    // The files snippet copies of the app are purged zone-wide with the deletion.
    expect(pgQuery).toHaveBeenCalledWith('SELECT public.notify_updates_edge_cache_purge($1::text[], $2::text)', ['{"com.cleanup.test"}', 'files'])
    expect(pgQuery).toHaveBeenCalledWith(expect.stringMatching(/UPDATE public\.app_versions_meta\s+SET size = 0\s+WHERE id = \$1/), [123])
    // Removed when the deleting update happened (server time), not when the job runs nor at the
    // client-writable deleted_at.
    expect(createStatsMeta).toHaveBeenCalledWith(expect.anything(), 'com.cleanup.test', 123, -1234, OCCURRED_AT)
  })

  it('fails without zeroing the size when the removal storage event is not recorded', async () => {
    // Storage is billed from version_meta: the retry must still find the size to record it.
    createStatsMeta.mockResolvedValue({ error: new Error('connection reset') })
    await expect(deleteIt(createContext(), createVersion())).rejects.toThrow()
    expect(pgQuery).not.toHaveBeenCalledWith('UPDATE public.app_versions_meta SET size = 0 WHERE id = $1', [123])
    expect(moveObjectToTrash).not.toHaveBeenCalled()
  })

  it('skips a noncanonical ZIP path', async () => {
    await deleteIt(createContext(), createVersion({ r2_path: `orgs/${ORG_1}/apps/com.cleanup.test/9.9.9.zip` }))
    expect(moveObjectToTrash).not.toHaveBeenCalled()
  })

  it('trashes a retained source-org ZIP after ownership transfer', async () => {
    await deleteIt(createContext(), createVersion({ owner_org: ORG_2 }))
    expect(moveObjectToTrash).toHaveBeenCalledWith(expect.anything(), createVersion().r2_path)
  })

  it.each(['false', 'throw'])('does not finalize manifest_count when ZIP trash fails (%s), then finalizes after ZIP trash succeeds', async (failure) => {
    moveObjectToTrash.mockImplementationOnce(async () => {
      callOrder.push('r2_trash_fail')
      if (failure === 'throw')
        throw new Error('storage unavailable')
      return false
    })
    await expect(deleteIt(createContext(), createVersion({ manifest_count: 3 }))).rejects.toThrow('Cannot move S3 object for deleted version to trash')
    expect(callOrder).not.toContain('finalize')
    expect(pgQuery.mock.calls.some(([sql]) => String(sql).includes('SET manifest_count = 0'))).toBe(false)
    expect(closeClient).toHaveBeenCalledTimes(1)

    // Subsequent retry succeeds: ZIP is trashed first, then manifest_count is finalized to 0.
    callOrder.length = 0
    const response = await deleteIt(createContext(), createVersion({ manifest_count: 3 }))
    expect(response.status).toBe(200)
    expect(callOrder.indexOf('r2_trash')).toBeGreaterThanOrEqual(0)
    expect(callOrder.indexOf('finalize')).toBeGreaterThan(callOrder.indexOf('r2_trash'))
    expect(pgQuery.mock.calls.some(([sql]) => String(sql).includes('SET manifest_count = 0'))).toBe(true)
    expect(closeClient).toHaveBeenCalledTimes(2)
  })
})

describe('bundle size metadata reliability', () => {
  it('guards upsertVersionMeta SQL against overwriting an existing positive size with zero', async () => {
    pgQuery.mockImplementation(async () => ({ rows: [], rowCount: 1 }))
    const version = createVersion({ storage_provider: 'r2-direct' })
    await onVersionUpdateTestUtils.upsertVersionMeta(mockPgClient((sql, params) => pgQuery(sql, params ? [...params] : [])) as any, version, ORG_1, 0)

    const insertCall = pgQuery.mock.calls.find(([sql]) => (sql as string).includes('INSERT INTO public.app_versions_meta'))
    expect(insertCall).toBeDefined()
    expect(insertCall?.[0]).toContain('WHEN EXCLUDED.size > 0 THEN EXCLUDED.size')
    expect(insertCall?.[0]).toContain('WHEN public.app_versions_meta.size > 0 THEN public.app_versions_meta.size')
    expect(insertCall?.[1]).toEqual([123, 'com.cleanup.test', ORG_1, 0, version.checksum])
  })
})
