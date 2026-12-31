import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient, mockPgExecutor } from './support/reylo-mock-client.ts'

const ORG_1 = '11111111-1111-4111-8111-111111111111'

const mocks = vi.hoisted(() => ({
  purgeUpdatesCache: vi.fn(async () => ({ nudged: true, purgedApps: ['com.mock.app'], purged: true, enqueued: true })),
  pgQuery: vi.fn<(...args: unknown[]) => Promise<{ rows: Record<string, unknown>[], rowCount?: number }>>(async () => ({ rows: [], rowCount: 0 })),
  getPgClient: vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => ({})),
  closeClient: vi.fn(),
  getPgExecutor: vi.fn(() => ({})),
  deleteVersionManifestBatch: vi.fn(async () => {}),
  moveObjectToTrash: vi.fn(async () => true),
  getSizeDiagnostics: vi.fn(async () => ({
    size: 4096,
    selectedCandidateKey: `orgs/${ORG_1}/apps/com.manifest.check/1.0.0.zip`,
    lastModified: '2026-01-02T03:04:05.000Z',
    candidates: [],
  })),
  createStatsMeta: vi.fn(async () => ({ error: null })),
  purgeFileReadCache: vi.fn(async () => {}),
}))

vi.mock('../backend/functions/_backend/utils/purgeUpdatesCache.ts', () => ({
  purgeUpdatesCache: mocks.purgeUpdatesCache,
}))

vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({
  getPgClient: mocks.getPgClient,
  closeClient: mocks.closeClient,
  getPgExecutor: mocks.getPgExecutor,
  withPgTransaction: async (pg: any, run: (client: any) => unknown) => run(pg),
}))

vi.mock('../backend/functions/_backend/utils/logging.ts', () => ({
  cloudlog: vi.fn(),
  cloudlogErr: vi.fn(),
}))

vi.mock('../backend/functions/_backend/utils/manifest_cleanup.ts', () => ({
  deleteVersionManifestBatch: mocks.deleteVersionManifestBatch,
}))

vi.mock('../backend/functions/_backend/utils/s3.ts', () => ({
  getPath: vi.fn(),
  s3: {
    moveObjectToTrash: mocks.moveObjectToTrash,
    deleteObject: vi.fn(),
    getSizeDiagnostics: mocks.getSizeDiagnostics,
  },
}))

vi.mock('../backend/functions/_backend/utils/stats.ts', () => ({
  createStatsMeta: mocks.createStatsMeta,
}))

vi.mock('../backend/functions/_backend/files/file_read_cache.ts', () => ({
  purgeFileReadCache: mocks.purgeFileReadCache,
  isVersionDeleted: (row: { deleted?: boolean | null, deleted_at?: string | null }) =>
    row?.deleted === true || row?.deleted_at != null,
}))

vi.mock('../backend/functions/_backend/utils/hono.ts', () => ({
  BRES: { status: 'ok' },
  middlewareAPISecret: async (_c: unknown, next: () => Promise<void>) => next(),
  simpleError: (code: string, message: string) => new Error(`${code}: ${message}`),
  triggerValidator: () => async (c: any, next: () => Promise<void>) => {
    const body = await c.req.json()
    c.set('webhookBody', body.record)
    if (body.old_record)
      c.set('oldRecord', body.old_record)
    await next()
  },
}))

const { app } = await import('../backend/functions/_backend/triggers/on_version_update.ts')

function postTrigger(record: Record<string, unknown>, oldRecord: Record<string, unknown>) {
  return app.request('http://local/', {
    method: 'POST',
    headers: { 'content-type': 'application/json', apisecret: 'test-secret' },
    body: JSON.stringify({
      type: 'UPDATE',
      table: 'app_versions',
      record,
      old_record: oldRecord,
    }),
  })
}

function makeRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: 42,
    app_id: 'com.manifest.check',
    owner_org: ORG_1,
    name: '1.0.0',
    deleted: false,
    deleted_at: null,
    r2_path: `orgs/${ORG_1}/apps/com.manifest.check/1.0.0.zip`,
    storage_provider: 'r2',
    checksum: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    manifest_count: 0,
    ...overrides,
  }
}

describe('on_version_update manifest presence checks', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('API_SECRET', 'test-secret')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    mocks.getPgClient.mockImplementation(async () => mockPgClient((sql, params) => mocks.pgQuery(sql, params ? [...params] : [])))
    mocks.getPgExecutor.mockImplementation(() => mockPgExecutor((sql, params) => mocks.pgQuery(sql, params ? [...params] : [])))
    mocks.pgQuery.mockResolvedValue({ rows: [], rowCount: 0 })
  })

  afterEach(() => vi.unstubAllEnvs())

  it('runs zero manifest queries on soft delete and opens only one PG connection', async () => {
    mocks.pgQuery.mockImplementation(async (sql) => {
      const text = String(sql)
      if (text.includes('FROM public.app_versions_meta'))
        return { rows: [{ size: 0 }], rowCount: 1 }
      if (text.includes('notify_updates_edge_cache_purge'))
        return { rows: [{ ok: null }], rowCount: 1 }
      return { rows: [], rowCount: 0 }
    })

    const response = await postTrigger(
      makeRecord({ deleted: true, deleted_at: '2026-01-01T00:00:00.000Z' }),
      makeRecord({ deleted: false, deleted_at: null }),
    )

    expect(response.status).toBe(200)
    expect(mocks.getPgClient).toHaveBeenCalledTimes(1)
    expect(mocks.closeClient).toHaveBeenCalledTimes(1)
    const manifestQueries = mocks.pgQuery.mock.calls.filter(([sql]) => String(sql).includes('manifest'))
    expect(manifestQueries).toHaveLength(0)
    expect(mocks.deleteVersionManifestBatch).toHaveBeenCalledTimes(1)
  })

  it('runs zero manifest queries on sweeper cleanup_manifest retries', async () => {
    mocks.pgQuery.mockImplementation(async (sql) => {
      const text = String(sql)
      if (text.includes('FROM public.app_versions_meta'))
        return { rows: [{ size: 0 }], rowCount: 1 }
      if (text.includes('notify_updates_edge_cache_purge'))
        return { rows: [{ ok: null }], rowCount: 1 }
      return { rows: [], rowCount: 0 }
    })

    const deletedRecord = makeRecord({ deleted: true, deleted_at: '2026-01-01T00:00:00.000Z', manifest_count: 5 })
    const response = await postTrigger(deletedRecord, deletedRecord)

    expect(response.status).toBe(200)
    expect(mocks.getPgClient).toHaveBeenCalledTimes(1)
    expect(mocks.closeClient).toHaveBeenCalledTimes(1)
    const manifestQueries = mocks.pgQuery.mock.calls.filter(([sql]) => String(sql).includes('manifest'))
    expect(manifestQueries).toHaveLength(0)
    expect(mocks.deleteVersionManifestBatch).toHaveBeenCalledTimes(1)
  })

  it('runs zero manifest queries for non-deleted updates when r2_path is set', async () => {
    const response = await postTrigger(
      makeRecord({ checksum: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' }),
      makeRecord(),
    )

    expect(response.status).toBe(200)
    expect(mocks.getPgClient).toHaveBeenCalledTimes(1)
    expect(mocks.closeClient).toHaveBeenCalledTimes(1)
    const manifestQueries = mocks.pgQuery.mock.calls.filter(([sql]) => String(sql).includes('manifest'))
    expect(manifestQueries).toHaveLength(0)
    expect(mocks.getSizeDiagnostics).toHaveBeenCalledTimes(1)
    expect(mocks.createStatsMeta).toHaveBeenCalledTimes(1)
  })

  it('uses a boolean manifest IS NOT NULL check when !r2_path and skips updateIt when false', async () => {
    mocks.pgQuery.mockImplementation(async (sql) => {
      if (String(sql).includes('has_manifest'))
        return { rows: [{ has_manifest: false }], rowCount: 1 }
      return { rows: [], rowCount: 0 }
    })

    const response = await postTrigger(
      makeRecord({ r2_path: null, storage_provider: 'r2-direct' }),
      makeRecord({ r2_path: null, storage_provider: 'r2-direct' }),
    )

    expect(response.status).toBe(200)
    expect(mocks.getPgClient).toHaveBeenCalledTimes(1)
    expect(mocks.closeClient).toHaveBeenCalledTimes(1)
    expect(mocks.pgQuery).toHaveBeenCalledTimes(1)
    const [sql, params] = mocks.pgQuery.mock.calls[0]!
    expect(String(sql)).toContain('manifest IS NOT NULL')
    expect(String(sql)).toContain('has_manifest')
    expect(String(sql)).not.toMatch(/SELECT\s+manifest\b/)
    expect(params).toEqual([42])
    expect(mocks.getSizeDiagnostics).not.toHaveBeenCalled()
    expect(mocks.purgeUpdatesCache).toHaveBeenCalledWith(expect.anything(), 'com.manifest.check')
  })

  it('uses the boolean manifest check when !r2_path and reuses the same PG client for updateIt when true', async () => {
    mocks.pgQuery.mockImplementation(async (sql) => {
      if (String(sql).includes('has_manifest'))
        return { rows: [{ has_manifest: true }], rowCount: 1 }
      return { rows: [], rowCount: 1 }
    })

    const response = await postTrigger(
      makeRecord({ r2_path: null, storage_provider: 'r2-direct' }),
      makeRecord({ r2_path: null, storage_provider: 'r2-direct' }),
    )

    expect(response.status).toBe(200)
    expect(mocks.getPgClient).toHaveBeenCalledTimes(1)
    expect(mocks.closeClient).toHaveBeenCalledTimes(1)
    expect(mocks.pgQuery.mock.calls.some(([sql]) => String(sql).includes('manifest IS NOT NULL'))).toBe(true)
    expect(mocks.pgQuery.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO public.app_versions_meta'))).toBe(true)
    expect(mocks.purgeUpdatesCache).toHaveBeenCalledWith(expect.anything(), 'com.manifest.check')
  })

  it('fails retryably when the boolean manifest presence check errors', async () => {
    mocks.pgQuery.mockRejectedValueOnce(new Error('hyperdrive timeout'))

    const response = await postTrigger(
      makeRecord({ r2_path: null, storage_provider: 'r2-direct' }),
      makeRecord({ r2_path: null, storage_provider: 'r2-direct' }),
    )

    expect(response.status).toBe(500)
    expect(mocks.getPgClient).toHaveBeenCalledTimes(1)
    expect(mocks.closeClient).toHaveBeenCalledTimes(1)
  })
})
