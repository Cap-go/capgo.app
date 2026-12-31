import type { Context } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(),
  lockDeltaGcShared: vi.fn(),
  lockVersionForManifestPersist: vi.fn(),
  advisoryXactLockById: vi.fn(),
  checkVersionFilesPresent: vi.fn(),
  upsertDeltaFiles: vi.fn(),
  insertVersionFiles: vi.fn(),
  queueUnsizedDeltaFiles: vi.fn(),
  updateAppVersionManifestCount: vi.fn(),
  updateAppVersionManifestCountAndClearManifest: vi.fn(),
  incrementAppManifestBundleCount: vi.fn(),
  closeClient: vi.fn(),
  cloudlog: vi.fn(),
}))

vi.mock('../backend/functions/_backend/utils/logging.ts', () => ({
  cloudlog: mocks.cloudlog,
}))
vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({
  getPgClient: async () => ({}),
  getPgExecutor: () => ({ transaction: mocks.transaction }),
  closeClient: mocks.closeClient,
}))
vi.mock('../backend/functions/_backend/utils/shared_queries/ops.generated.ts', () => ({
  advisoryXactLockById: { run: mocks.advisoryXactLockById },
}))
vi.mock('../backend/functions/_backend/utils/queries.generated.ts', () => ({
  checkVersionFilesPresent: { run: mocks.checkVersionFilesPresent },
  clearAppVersionLegacyManifest: { run: vi.fn() },
  incrementAppManifestBundleCount: { run: mocks.incrementAppManifestBundleCount },
  insertVersionFiles: { run: mocks.insertVersionFiles },
  lockDeltaGcShared: { run: mocks.lockDeltaGcShared },
  lockVersionForManifestPersist: { run: mocks.lockVersionForManifestPersist },
  queueUnsizedDeltaFiles: { run: mocks.queueUnsizedDeltaFiles },
  updateAppVersionManifestCount: { run: mocks.updateAppVersionManifestCount },
  updateAppVersionManifestCountAndClearManifest: { run: mocks.updateAppVersionManifestCountAndClearManifest },
  upsertDeltaFiles: { run: mocks.upsertDeltaFiles },
}))

const { persistVersionManifestEntries } = await import('../backend/functions/_backend/utils/manifest_persist.ts')

const ctx = { get: () => 'req-1' } as unknown as Context
const record = { id: 42, app_id: 'com.example.app' }
const entries = [{
  file_name: 'index.html',
  s3_path: 'orgs/org/apps/com.example.app/delta/hash_index.html',
  file_hash: 'hash1',
  file_size: 123,
}]

function makePgUniqueError(constraint: string, table: string, message = `duplicate key value violates unique constraint "${constraint}"`) {
  return Object.assign(new Error(message), {
    code: '23505',
    constraint,
    table,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.transaction.mockImplementation(async (run: (tx: unknown) => Promise<boolean>) => await run({}))
  mocks.lockVersionForManifestPersist.mockResolvedValue({
    deleted: false,
    deleted_at: null,
    storage_provider: 'r2-direct',
    upload_in_progress: true,
  })
  mocks.checkVersionFilesPresent.mockResolvedValue({ present: false })
})

describe('persistVersionManifestEntries unique-violation retry', () => {
  it('retries whole transaction on delta_files_entry_key_cover_idx 23505 (including wrapped cause)', async () => {
    const wrapped = new Error('Failed query', {
      cause: makePgUniqueError('delta_files_entry_key_cover_idx', 'delta_files'),
    })
    mocks.upsertDeltaFiles
      .mockRejectedValueOnce(wrapped)
      .mockResolvedValueOnce(undefined)

    const result = await persistVersionManifestEntries(ctx, record, entries, { trustFileSizes: true })

    expect(result).toEqual({ inserted: 1, alreadyPresent: false })
    expect(mocks.transaction).toHaveBeenCalledTimes(2)
    expect(mocks.upsertDeltaFiles).toHaveBeenCalledTimes(2)
    expect(mocks.insertVersionFiles).toHaveBeenCalledOnce()
    expect(mocks.cloudlog).toHaveBeenCalledWith(expect.objectContaining({
      message: 'retrying manifest persist after delta_files unique conflict',
      attempt: 1,
      id: 42,
    }))
    expect(mocks.closeClient).toHaveBeenCalledOnce()
  })

  it('does not retry unrelated 23505 unique violations', async () => {
    mocks.insertVersionFiles.mockRejectedValueOnce(makePgUniqueError('version_files_pkey', 'version_files'))

    await expect(persistVersionManifestEntries(ctx, record, entries, { trustFileSizes: true }))
      .rejects
      .toThrow('version_files_pkey')
    expect(mocks.transaction).toHaveBeenCalledOnce()
    expect(mocks.closeClient).toHaveBeenCalledOnce()
  })

  it('stops after 2 retries (3 total attempts) and rethrows the 23505 error', async () => {
    mocks.upsertDeltaFiles.mockRejectedValue(makePgUniqueError('delta_files_entry_key_cover_idx', 'delta_files'))

    await expect(persistVersionManifestEntries(ctx, record, entries, { trustFileSizes: true }))
      .rejects
      .toThrow('delta_files_entry_key_cover_idx')
    expect(mocks.transaction).toHaveBeenCalledTimes(3)
    expect(mocks.upsertDeltaFiles).toHaveBeenCalledTimes(3)
    expect(mocks.closeClient).toHaveBeenCalledOnce()
  })
})
