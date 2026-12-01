import { PgDialect } from 'drizzle-orm/pg-core'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Every delta_gc_* function but delta_gc_unreferenced_paths writes (claims,
// leases, cursors). A bare SELECT of a custom function can be answered from
// Hyperdrive's query cache without running it, so each one must run inside a
// transaction, while the read stays a plain (cacheable) query.
const mocks = vi.hoisted(() => {
  const queries: { sql: string, inTransaction: boolean }[] = []
  const state = { inTransaction: false }
  return {
    queries,
    state,
    listObjectPage: vi.fn(),
    copyObjectToTrash: vi.fn(async () => true),
    deleteObjectKeysBounded: vi.fn(async () => ({ failed: [] as string[] })),
    withPgTransaction: vi.fn(async (pg: unknown, run: (client: unknown) => unknown) => {
      state.inTransaction = true
      try {
        return await run(pg)
      }
      finally {
        state.inTransaction = false
      }
    }),
  }
})

const dialect = new PgDialect()

vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({
  getPgClient: vi.fn(async () => ({})),
  closeClient: vi.fn(async () => {}),
  withPgTransaction: mocks.withPgTransaction,
  getDrizzleClient: () => ({
    execute: async (query: Parameters<PgDialect['sqlToQuery']>[0]) => {
      const text = dialect.sqlToQuery(query).sql
      mocks.queries.push({ sql: text, inTransaction: mocks.state.inTransaction })
      if (text.includes('delta_gc_claim_orphan_prefixes') || text.includes('delta_gc_claim_unsettled'))
        return { rows: [] }
      if (text.includes('delta_gc_claim'))
        return { rows: mocks.queries.filter(query => query.sql.includes('delta_gc_claim(')).length === 1 ? [{ app_id: 'com.example.gc', list_org: 'org-1', list_cursor: null }] : [] }
      if (text.includes('delta_gc_unreferenced_paths'))
        return { rows: [{ paths: ['orgs/org-1/apps/com.example.gc/delta/a_main.js'] }] }
      if (text.includes('delta_gc_begin_delete'))
        return { rows: [{ paths: ['orgs/org-1/apps/com.example.gc/delta/a_main.js'] }] }
      return { rows: [] }
    },
  }),
}))
vi.mock('../supabase/functions/_backend/utils/s3.ts', () => ({
  s3: {
    listObjectPage: mocks.listObjectPage,
    copyObjectToTrash: mocks.copyObjectToTrash,
    deleteObjectKeysBounded: mocks.deleteObjectKeysBounded,
    restoreFromTrashIfMissing: vi.fn(),
  },
}))
vi.mock('../supabase/functions/_backend/utils/hono.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../supabase/functions/_backend/utils/hono.ts')>(),
  middlewareAPISecret: async (_c: unknown, next: () => Promise<void>) => next(),
}))

const { app } = await import('../supabase/functions/_backend/triggers/cron_delta_storage_gc.ts')

describe('delta storage GC writes', () => {
  afterEach(() => {
    mocks.queries.length = 0
    vi.clearAllMocks()
  })

  it('runs every writing RPC in its own transaction and keeps the read cacheable', async () => {
    mocks.listObjectPage.mockResolvedValue({
      objects: [{ key: 'orgs/org-1/apps/com.example.gc/delta/a_main.js', lastModified: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000) }],
      nextToken: null,
    })

    const response = await app.request('/', { method: 'POST' })
    expect(response.status).toBe(200)

    const writes = mocks.queries.filter(query => /delta_gc_(claim|finish|begin_delete|end_delete|confirm_deleted|claim_unsettled|claim_orphan_prefixes)\(/.test(query.sql))
    for (const fn of ['delta_gc_claim(', 'delta_gc_finish(', 'delta_gc_begin_delete(', 'delta_gc_end_delete(', 'delta_gc_confirm_deleted(', 'delta_gc_claim_unsettled(', 'delta_gc_claim_orphan_prefixes('])
      expect(writes.some(query => query.sql.includes(fn))).toBe(true)
    expect(writes.every(query => query.inTransaction)).toBe(true)
    // One transaction per call, never one spanning the R2 work.
    expect(mocks.withPgTransaction).toHaveBeenCalledTimes(writes.length)

    const reads = mocks.queries.filter(query => query.sql.includes('delta_gc_unreferenced_paths'))
    expect(reads).toEqual([expect.objectContaining({ inTransaction: false })])
  })
})
