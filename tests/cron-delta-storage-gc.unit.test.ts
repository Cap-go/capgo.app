import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TrashCopyOutcome } from '../backend/functions/_backend/utils/s3.ts'
import { cloudlog } from '../backend/functions/_backend/utils/logging.ts'
import { mockPgClient } from './support/reylo-mock-client.ts'

interface ExecutedQuery {
  sql: string
  params: unknown[]
}

const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
  unsettled: [] as Array<{ path: string, referenced: boolean, backup_id: string | null }>,
  restoreFromTrashIfMissing: vi.fn(),
  listObjectPage: vi.fn(),
  copyObjectToTrash: vi.fn(),
  deleteObjectKeysBounded: vi.fn(),
  deleteObjectKey: vi.fn(),
}))

function createMockPg() {
  return mockPgClient(async (sql: string, values?: readonly unknown[]) => {
    const query: ExecutedQuery = { sql, params: values ? [...values] : [] }
    if (sql.includes('delta_gc_claim_unsettled'))
      return { rows: mocks.unsettled }
    const res = await mocks.execute(query)
    if (res?.rows?.length)
      return res
    if (
      sql.includes('delta_gc_end_delete')
      || sql.includes('delta_gc_confirm_deleted')
      || sql.includes('delta_gc_settle')
      || sql.includes('delta_gc_finish')
      || sql.includes('delta_gc_end_orphan_delete')
      || sql.includes('delta_gc_begin_orphan_delete')
    )
      return { rows: [{ paths: null }] }
    return res ?? { rows: [] }
  })
}

vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({
  getPgClient: vi.fn(async () => createMockPg()),
  closeClient: vi.fn(async () => {}),
  withPgTransaction: vi.fn(async (pg: unknown, run: (client: unknown) => unknown) => run(pg)),
  getPgExecutor: () => createMockPg(),
}))
vi.mock('../backend/functions/_backend/utils/s3.ts', () => ({
  s3: {
    listObjectPage: mocks.listObjectPage,
    copyObjectToTrash: mocks.copyObjectToTrash,
    deleteObjectKeysBounded: mocks.deleteObjectKeysBounded,
    // Single-key deletes must never be used by GC.
    deleteObjectKey: mocks.deleteObjectKey,
    restoreFromTrashIfMissing: mocks.restoreFromTrashIfMissing,
  },
}))
vi.mock('../backend/functions/_backend/utils/logging.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../backend/functions/_backend/utils/logging.ts')>(),
  cloudlog: vi.fn(),
}))
vi.mock('../backend/functions/_backend/utils/hono.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../backend/functions/_backend/utils/hono.ts')>(),
  middlewareAPISecret: async (_c: unknown, next: () => Promise<void>) => next(),
}))

const { app, DELTA_GC_BUDGET_MS, DELTA_GC_DELETE_BATCH, DELTA_GC_STORAGE_CONCURRENCY, DELTA_GC_DELETE_START_WINDOW_MS, DELTA_GC_STORAGE_TIMEOUT_MS, DELTA_GC_DELETE_TIMEOUT_MS, DELTA_GC_LEASE_MS, DELTA_GC_LIST_PAGE_SIZE, DELTA_GC_LOOKUP_KEYS, DELTA_GC_MAX_COPY_TIMEOUTS, deltaPrefix, parsePageCursor, partialPageCursor, selectAgedKeys } = await import('../backend/functions/_backend/triggers/cron_delta_storage_gc.ts')

// Mirrors utils/s3.ts, which is mocked here.
const COPY_ABORT_GRACE_MS = 250
const DAY = 24 * 60 * 60 * 1000
const prefix = deltaPrefix('org-1', 'com.example.gc')

function sqlText(query: ExecutedQuery) {
  return JSON.stringify(query)
}

function compileSql(query: ExecutedQuery) {
  return query
}

function parsePgTextArray(value: unknown): string[] {
  if (Array.isArray(value))
    return value as string[]
  if (typeof value === 'string' && value.startsWith('{') && value.endsWith('}')) {
    const inner = value.slice(1, -1)
    if (!inner)
      return []
    return inner.split(',').map(part => part.replace(/^"|"$/g, ''))
  }
  return []
}

describe('delta storage GC worker', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.unsettled = []
    mocks.copyObjectToTrash.mockResolvedValue('copied')
    mocks.deleteObjectKeysBounded.mockResolvedValue({ failed: [] })
  })

  it.concurrent('skips objects younger than a day and unparseable dates', () => {
    const now = Date.now()
    expect(selectAgedKeys([
      { key: 'old', lastModified: new Date(now - 2 * DAY) },
      { key: 'fresh', lastModified: new Date(now - 60_000) },
      { key: 'invalid', lastModified: new Date('invalid') },
    ], now)).toEqual(['old'])
  })

  it('copies unreferenced objects first and deletes only the paths the lease allows', async () => {
    const old = new Date(Date.now() - 2 * DAY)
    mocks.listObjectPage.mockResolvedValue({
      objects: [
        { key: `${prefix}a_main.js`, lastModified: old },
        { key: `${prefix}b_index.html`, lastModified: old },
        { key: `${prefix}c_new.js`, lastModified: new Date() },
      ],
      nextToken: 'next-page',
    })
    const calls: string[] = []
    mocks.execute.mockImplementation(async (query: ExecutedQuery) => {
      const text = sqlText(query)
      if (text.includes('delta_gc_claim_orphan_prefixes'))
        return { rows: [] }
      if (text.includes('delta_gc_claim')) {
        calls.push('claim')
        // The claim moved the app's next run, so the next claim finds nothing due.
        return { rows: calls.filter(call => call === 'claim').length === 1 ? [{ app_id: 'com.example.gc', list_org: 'org-1', list_cursor: null }] : [] }
      }
      if (text.includes('delta_gc_unreferenced_paths')) {
        calls.push('unreferenced')
        return { rows: [{ paths: [`${prefix}a_main.js`, `${prefix}b_index.html`] }] }
      }
      if (text.includes('delta_gc_begin_delete')) {
        calls.push('begin')
        // A concurrent upload referenced b_index.html: only a_main.js may go.
        return { rows: [{ paths: [`${prefix}a_main.js`] }] }
      }
      if (text.includes('delta_gc_end_delete')) {
        calls.push('end')
        return { rows: [] }
      }
      if (text.includes('delta_gc_confirm_deleted')) {
        calls.push('confirm')
        return { rows: [] }
      }
      if (text.includes('delta_gc_finish')) {
        calls.push('finish')
        return { rows: [] }
      }
      throw new Error(`unexpected query ${text}`)
    })
    mocks.copyObjectToTrash.mockImplementation(async (_c: unknown, key: string) => {
      calls.push(`copy:${key.slice(prefix.length)}`)
      return 'copied'
    })
    mocks.deleteObjectKeysBounded.mockImplementation(async (_c: unknown, keys: string[]) => {
      calls.push(`delete:${keys.map(key => key.slice(prefix.length)).join(',')}`)
      return { failed: [] }
    })

    const response = await app.request('/', { method: 'POST' })

    expect(response.status).toBe(200)
    expect(mocks.listObjectPage).toHaveBeenCalledWith(expect.anything(), prefix, null, 1000)
    expect(calls).toEqual([
      'claim',
      'unreferenced',
      'copy:a_main.js',
      'copy:b_index.html',
      'begin',
      'delete:a_main.js',
      'end',
      'confirm',
      'finish',
      'claim',
    ])
    const finish = mocks.execute.mock.calls.map(([query]) => sqlText(query)).find(text => text.includes('delta_gc_finish'))
    expect(finish).toContain('next-page')
  })

  it('claims apps until the budget and pages each app once per run', async () => {
    mocks.listObjectPage.mockResolvedValue({ objects: [], nextToken: 'more' })
    let claims = 0
    const finishes: string[] = []
    mocks.execute.mockImplementation(async (query: ExecutedQuery) => {
      const text = sqlText(query)
      if (text.includes('delta_gc_claim_orphan_prefixes') || text.includes('delta_gc_claim_unsettled'))
        return { rows: [] }
      if (text.includes('delta_gc_claim')) {
        claims++
        // Second group: one new app and one already paged (its next page is due now).
        if (claims === 1)
          return { rows: [{ app_id: 'app.one', list_org: 'org-1', list_cursor: null }] }
        if (claims === 2)
          return { rows: [{ app_id: 'app.one', list_org: 'org-1', list_cursor: 'more' }, { app_id: 'app.two', list_org: 'org-1', list_cursor: null }] }
        return { rows: [{ app_id: 'app.two', list_org: 'org-1', list_cursor: 'more' }] }
      }
      if (text.includes('delta_gc_unreferenced_paths'))
        return { rows: [{ paths: [] }] }
      if (text.includes('delta_gc_finish'))
        finishes.push(text)
      return { rows: [] }
    })

    const response = await app.request('/', { method: 'POST' })

    expect(response.status).toBe(200)
    expect(claims).toBe(3)
    expect(mocks.listObjectPage).toHaveBeenCalledTimes(2)
    // Two pages done, two re-claimed apps handed back without listing.
    expect(finishes).toHaveLength(4)
    expect(finishes.filter(text => text.includes('false'))).toHaveLength(2)
  })

  it('drains former-owner prefixes before live apps can use the whole budget', async () => {
    const orphanPrefix = 'orgs/former-org/apps/com.example.gone/'
    mocks.listObjectPage.mockResolvedValue({ objects: [], nextToken: null })
    let claims = 0
    mocks.execute.mockImplementation(async (query: ExecutedQuery) => {
      const text = sqlText(query)
      if (text.includes('delta_gc_claim_orphan_prefixes'))
        return { rows: [{ prefix: orphanPrefix, list_cursor: null }] }
      if (text.includes('delta_gc_claim_unsettled'))
        return { rows: [] }
      // Live apps always have more due pages.
      if (text.includes('delta_gc_claim')) {
        claims++
        return { rows: claims > 50 ? [] : [{ app_id: `app.${claims}`, list_org: 'org-1', list_cursor: null }] }
      }
      if (text.includes('delta_gc_unreferenced_paths'))
        return { rows: [{ paths: [] }] }
      return { rows: [] }
    })

    await app.request('/', { method: 'POST' })

    expect(mocks.listObjectPage.mock.calls[0]?.[1]).toBe(orphanPrefix)
  })

  it('binds each path array as one Postgres parameter', async () => {
    const old = new Date(Date.now() - 2 * DAY)
    const keys = [`${prefix}a.js`, `${prefix}b.js`]
    mocks.listObjectPage.mockResolvedValue({ objects: keys.map(key => ({ key, lastModified: old })), nextToken: null })
    mocks.execute.mockImplementation(async (query: ExecutedQuery) => {
      const text = sqlText(query)
      if (text.includes('delta_gc_claim_orphan_prefixes'))
        return { rows: [] }
      if (text.includes('delta_gc_claim'))
        return { rows: [{ app_id: 'com.example.gc', list_org: 'org-1', list_cursor: null }] }
      if (text.includes('delta_gc_unreferenced_paths') || text.includes('delta_gc_begin_delete'))
        return { rows: [{ paths: keys }] }
      return { rows: [] }
    })

    await app.request('/', { method: 'POST' })

    const rendered = mocks.execute.mock.calls
      .map(([query]) => compileSql(query))
      .filter(query => query.sql.includes('delta_gc_unreferenced_paths') || query.sql.includes('delta_gc_begin_delete'))
    expect(rendered).toHaveLength(2)
    for (const query of rendered) {
      expect(query.sql).toMatch(/\$\d+::text\[\]/)
      expect(query.params.some(param => (Array.isArray(param) && param.length === 2) || (typeof param === 'string' && param.startsWith('{') && param.includes('a.js') && param.includes('b.js')))).toBe(true)
    }
  })

  it('trashes a former-owner prefix page under the orphan lease and keeps the cursor', async () => {
    const orphanPrefix = 'orgs/former-org/apps/com.example.gone/'
    const key = `${orphanPrefix}delta/a.js`
    mocks.listObjectPage.mockResolvedValue({ objects: [{ key, lastModified: new Date() }], nextToken: 'more' })
    const calls: string[] = []
    mocks.copyObjectToTrash.mockImplementation(async () => {
      calls.push('copy')
      return 'copied'
    })
    mocks.deleteObjectKeysBounded.mockImplementation(async () => {
      calls.push('delete')
      return { failed: [] }
    })
    mocks.execute.mockImplementation(async (query: ExecutedQuery) => {
      const text = sqlText(query)
      if (text.includes('delta_gc_claim_orphan_prefixes'))
        return { rows: [{ prefix: orphanPrefix, list_cursor: null }] }
      if (text.includes('delta_gc_begin_orphan_delete')) {
        calls.push('begin')
        return { rows: [{ paths: [key] }] }
      }
      if (text.includes('delta_gc_end_orphan_delete'))
        calls.push('end')
      return { rows: [] }
    })

    const response = await app.request('/', { method: 'POST' })

    expect(response.status).toBe(200)
    expect(mocks.listObjectPage).toHaveBeenCalledWith(expect.anything(), orphanPrefix, null, 1000)
    expect(calls).toEqual(['copy', 'begin', 'delete', 'end'])
    const backupId = mocks.copyObjectToTrash.mock.calls[0][3]
    expect(backupId).toBeTruthy()
    expect(mocks.execute.mock.calls.find(([query]) => query.sql.includes('delta_gc_begin_orphan_delete'))?.[0].params[3]).toBe(backupId)
    expect(mocks.execute.mock.calls.find(([query]) => query.sql.includes('delta_gc_confirm_deleted'))?.[0].params[1]).toBe(backupId)
    expect(mocks.deleteObjectKeysBounded).toHaveBeenCalledWith(expect.anything(), [key], { startBy: expect.any(Number), timeoutMs: DELTA_GC_DELETE_TIMEOUT_MS })
    expect(DELTA_GC_BUDGET_MS + DELTA_GC_STORAGE_TIMEOUT_MS).toBeLessThan(15_000 - 2_000)
    const finish = mocks.execute.mock.calls.map(([query]) => sqlText(query)).find(text => text.includes('delta_gc_finish_orphan_prefix'))
    expect(finish).toContain('more')
  })

  it('lists an orphan page again when the prefix cannot be drained now', async () => {
    const orphanPrefix = 'orgs/former-org/apps/com.example.gone/'
    mocks.listObjectPage.mockResolvedValue({ objects: [{ key: `${orphanPrefix}delta/a.js`, lastModified: new Date() }], nextToken: 'more' })
    mocks.execute.mockImplementation(async (query: ExecutedQuery) => {
      const text = sqlText(query)
      if (text.includes('delta_gc_claim_orphan_prefixes'))
        return { rows: [{ prefix: orphanPrefix, list_cursor: 'here' }] }
      if (text.includes('delta_gc_begin_orphan_delete'))
        return { rows: [{ paths: null }] }
      return { rows: [] }
    })

    await app.request('/', { method: 'POST' })

    expect(mocks.deleteObjectKeysBounded).not.toHaveBeenCalled()
    const finish = mocks.execute.mock.calls
      .map(([query]) => compileSql(query))
      .find(query => query.sql.includes('delta_gc_finish_orphan_prefix'))
    expect(finish?.params).toEqual([orphanPrefix, 'here', false])
  })

  it('lists a page again when a candidate could not be copied', async () => {
    const old = new Date(Date.now() - 2 * DAY)
    const keys = [`${prefix}a.js`, `${prefix}b.js`]
    mocks.listObjectPage.mockResolvedValue({ objects: keys.map(key => ({ key, lastModified: old })), nextToken: 'next' })
    mocks.copyObjectToTrash.mockImplementation(async (_c: unknown, key: string) => key === `${prefix}b.js` ? 'failed' : 'copied')
    mocks.execute.mockImplementation(async (query: ExecutedQuery) => {
      const text = sqlText(query)
      if (text.includes('delta_gc_claim_orphan_prefixes'))
        return { rows: [] }
      if (text.includes('delta_gc_claim'))
        return { rows: [{ app_id: 'com.example.gc', list_org: 'org-1', list_cursor: 'token' }] }
      if (text.includes('delta_gc_unreferenced_paths'))
        return { rows: [{ paths: keys }] }
      if (text.includes('delta_gc_begin_delete'))
        return { rows: [{ paths: [`${prefix}a.js`] }] }
      return { rows: [] }
    })

    await app.request('/', { method: 'POST' })

    const begin = mocks.execute.mock.calls.map(([query]) => compileSql(query)).find(query => query.sql.includes('delta_gc_begin_delete'))
    expect(JSON.stringify(begin?.params)).toContain('a.js')
    expect(JSON.stringify(begin?.params)).not.toContain('b.js')
    const finish = mocks.execute.mock.calls
      .map(([query]) => compileSql(query))
      .find(query => query.sql.includes('delta_gc_finish('))
    expect(finish?.params).toEqual(['com.example.gc', partialPageCursor(`${prefix}b.js`, 'token'), null, false])
  })

  it('lists a page again when an allowed delete fails', async () => {
    const old = new Date(Date.now() - 2 * DAY)
    mocks.listObjectPage.mockResolvedValue({ objects: [{ key: `${prefix}a.js`, lastModified: old }], nextToken: null })
    mocks.deleteObjectKeysBounded.mockResolvedValue(null)
    mocks.execute.mockImplementation(async (query: ExecutedQuery) => {
      const text = sqlText(query)
      if (text.includes('delta_gc_claim_orphan_prefixes'))
        return { rows: [] }
      if (text.includes('delta_gc_claim'))
        return { rows: [{ app_id: 'com.example.gc', list_org: 'org-1', list_cursor: 'token' }] }
      if (text.includes('delta_gc_unreferenced_paths') || text.includes('delta_gc_begin_delete'))
        return { rows: [{ paths: [`${prefix}a.js`] }] }
      return { rows: [] }
    })

    await app.request('/', { method: 'POST' })

    const finish = mocks.execute.mock.calls
      .map(([query]) => compileSql(query))
      .find(query => query.sql.includes('delta_gc_finish('))
    expect(finish?.params).toEqual(['com.example.gc', partialPageCursor(`${prefix}a.js`, 'token'), null, false])
  })

  it.each([90, DELTA_GC_DELETE_BATCH])('resumes promptly after %i retained orphan keys consume the budget', async (retained) => {
    const prefix = 'orgs/former-org/apps/com.example.gone/'
    const objects = Array.from({ length: retained + 1 }, (_, i) => ({
      key: `${prefix}delta/${i}.js`, lastModified: new Date(),
    }))
    mocks.listObjectPage.mockResolvedValue({ objects, nextToken: null })
    let cursor = 'same-page'
    const lastKey = objects[retained].key
    const start = Date.now()
    const now = vi.spyOn(Date, 'now').mockReturnValue(start)
    try {
      mocks.copyObjectToTrash.mockImplementation(async () => {
        if (mocks.copyObjectToTrash.mock.calls.length === retained)
          now.mockReturnValue(start + DELTA_GC_BUDGET_MS)
        return 'copied'
      })
      mocks.execute.mockImplementation(async (query: ExecutedQuery) => {
        if (query.sql.includes('delta_gc_claim_orphan_prefixes'))
          return { rows: [{ prefix, list_cursor: cursor }] }
        if (query.sql.includes('delta_gc_begin_orphan_delete')) {
          if (mocks.copyObjectToTrash.mock.calls.at(-1)?.[1] === lastKey)
            return { rows: [{ paths: [lastKey] }] }
          return { rows: [{ paths: [] }] }
        }
        return { rows: [] }
      })
      await app.request('/', { method: 'POST' })
      expect(mocks.copyObjectToTrash).toHaveBeenCalledTimes(retained)
      expect(mocks.deleteObjectKeysBounded).not.toHaveBeenCalled()
      const queries = mocks.execute.mock.calls.map(([query]) => query)
      cursor = queries.find(query => query.sql.includes('delta_gc_finish_orphan_prefix'))?.params[1] as string
      expect(cursor).toBe(partialPageCursor(lastKey, 'same-page'))
      expect(queries.some(query => query.sql.includes('SET claimed_until'))).toBe(false)
      await app.request('/', { method: 'POST' })
      expect(mocks.listObjectPage).toHaveBeenLastCalledWith(expect.anything(), prefix, 'same-page', DELTA_GC_LIST_PAGE_SIZE)
      expect(mocks.copyObjectToTrash).toHaveBeenCalledTimes(objects.length)
      expect(mocks.deleteObjectKeysBounded).toHaveBeenCalledWith(expect.anything(), [lastKey], expect.anything())
      expect(mocks.execute.mock.calls.filter(([query]) => query.sql.includes('delta_gc_finish_orphan_prefix')).at(-1)?.[0].params).toEqual([prefix, null, true])
    }
    finally {
      now.mockRestore()
    }
  })

  it('defers a blocked orphan even when another delete succeeds', async () => {
    const prefix = 'orgs/former-org/apps/com.example.gone/'
    const paths = ['a', 'b'].map(name => `${prefix}delta/${name}.js`)
    mocks.listObjectPage.mockResolvedValue({ objects: paths.map(key => ({ key, lastModified: new Date() })), nextToken: null })
    mocks.copyObjectToTrash.mockResolvedValue('copied')
    mocks.deleteObjectKeysBounded.mockResolvedValue({ failed: [paths[0]] })
    mocks.execute.mockImplementation(async (query: ExecutedQuery) => {
      if (query.sql.includes('delta_gc_claim_orphan_prefixes'))
        return { rows: [{ prefix, list_cursor: null }] }
      if (query.sql.includes('delta_gc_begin_orphan_delete'))
        return { rows: [{ paths }] }
      return { rows: [] }
    })

    await app.request('/', { method: 'POST' })
    expect(mocks.deleteObjectKeysBounded).toHaveBeenCalledTimes(1)
    expect(mocks.execute.mock.calls.some(([query]) => query.sql.includes('SET claimed_until') && query.params[0] === prefix)).toBe(true)
  })

  it('keeps an orphan prefix task when a delete of its page fails', async () => {
    const orphanPrefix = 'orgs/former-org/apps/com.example.gone/'
    mocks.listObjectPage.mockResolvedValue({ objects: [{ key: `${orphanPrefix}delta/a.js`, lastModified: new Date() }], nextToken: null })
    mocks.deleteObjectKeysBounded.mockResolvedValue(null)
    mocks.execute.mockImplementation(async (query: ExecutedQuery) => {
      if (sqlText(query).includes('delta_gc_claim_orphan_prefixes'))
        return { rows: [{ prefix: orphanPrefix, list_cursor: null }] }
      return { rows: [] }
    })

    await app.request('/', { method: 'POST' })

    const finish = mocks.execute.mock.calls
      .map(([query]) => compileSql(query))
      .find(query => query.sql.includes('delta_gc_finish_orphan_prefix'))
    expect(finish?.params).toEqual([orphanPrefix, null, false])
    expect(mocks.execute.mock.calls.some(([query]) => query.sql.includes('SET claimed_until') && query.params[0] === orphanPrefix)).toBe(true)
  })

  it('confirms only acknowledged deletes and restores a reused, missing object later', async () => {
    const old = new Date(Date.now() - 2 * DAY)
    mocks.listObjectPage.mockResolvedValue({ objects: [{ key: `${prefix}a.js`, lastModified: old }], nextToken: null })
    mocks.deleteObjectKeysBounded.mockResolvedValue(null)
    mocks.execute.mockImplementation(async (query: ExecutedQuery) => {
      const text = sqlText(query)
      if (text.includes('delta_gc_claim_orphan_prefixes'))
        return { rows: [] }
      if (text.includes('delta_gc_claim'))
        return { rows: [{ app_id: 'com.example.gc', list_org: 'org-1', list_cursor: null }] }
      if (text.includes('delta_gc_unreferenced_paths') || text.includes('delta_gc_begin_delete'))
        return { rows: [{ paths: [`${prefix}a.js`] }] }
      return { rows: [] }
    })

    await app.request('/', { method: 'POST' })
    // delta_gc_begin_delete recorded the path; an unanswered delete is not confirmed.
    const queries = mocks.execute.mock.calls.map(([query]) => sqlText(query))
    expect(queries.some(text => text.includes('delta_gc_confirm_deleted'))).toBe(false)
    expect(queries.some(text => text.includes('delta_gc_end_delete'))).toBe(false)

    const backupId = mocks.copyObjectToTrash.mock.calls[0][3]
    expect(backupId).toBeTruthy()
    expect(mocks.execute.mock.calls.find(([query]) => query.sql.includes('delta_gc_begin_delete'))?.[0].params[3]).toBe(backupId)

    // A later run: the key was reused by an upload and the late delete removed it.
    vi.clearAllMocks()
    mocks.unsettled = [{ path: `${prefix}a.js`, referenced: true, backup_id: backupId }, { path: `${prefix}b.js`, referenced: false, backup_id: null }]
    mocks.restoreFromTrashIfMissing.mockResolvedValue('restored')
    // b.js is unreferenced.
    mocks.execute.mockImplementation(async (query: ExecutedQuery) => {
      const text = sqlText(query)
      if (text.includes('delta_gc_unreferenced_paths'))
        return { rows: [{ paths: [`${prefix}b.js`] }] }
      return { rows: [] }
    })
    await app.request('/', { method: 'POST' })

    expect(mocks.restoreFromTrashIfMissing).toHaveBeenCalledOnce()
    expect(mocks.restoreFromTrashIfMissing).toHaveBeenCalledWith(expect.anything(), `${prefix}a.js`, backupId)
    const settled = mocks.execute.mock.calls
      .map(([query]) => compileSql(query))
      .filter(query => query.sql.includes('delta_gc_settle'))
    // The restored object stays recorded for later checks; the unreferenced one goes.
    expect(settled.map(query => query.params)).toEqual([[`${prefix}a.js`, true, backupId], [`${prefix}b.js`, false, null]])
  })

  it('stops an app page after an unconfirmed delete so no later batch releases the lease', async () => {
    const old = new Date(Date.now() - 2 * DAY)
    const keys = Array.from({ length: DELTA_GC_DELETE_BATCH * 2 + 50 }, (_, index) => `${prefix}f${index}.js`)
    mocks.listObjectPage.mockResolvedValue({ objects: keys.map(key => ({ key, lastModified: old })), nextToken: null })
    mocks.deleteObjectKeysBounded.mockResolvedValue({ failed: [`${prefix}f0.js`] })
    const begins: unknown[] = []
    mocks.execute.mockImplementation(async (query: ExecutedQuery) => {
      const text = sqlText(query)
      if (text.includes('delta_gc_claim_orphan_prefixes'))
        return { rows: [] }
      if (text.includes('delta_gc_claim'))
        return { rows: [{ app_id: 'com.example.gc', list_org: 'org-1', list_cursor: null }] }
      if (text.includes('delta_gc_unreferenced_paths'))
        return { rows: [{ paths: keys }] }
      if (text.includes('delta_gc_begin_delete')) {
        const params = compileSql(query as never).params
        begins.push(params)
        return { rows: [{ paths: parsePgTextArray(params[1]) }] }
      }
      return { rows: [] }
    })

    await app.request('/', { method: 'POST' })

    expect(begins).toHaveLength(1)
    const texts = mocks.execute.mock.calls.map(([query]) => sqlText(query))
    expect(texts.some(text => text.includes('delta_gc_end_delete'))).toBe(false)
  })

  it('never deletes when the database refuses the lease', async () => {
    mocks.listObjectPage.mockResolvedValue({ objects: [{ key: `${prefix}a.js`, lastModified: new Date(Date.now() - 2 * DAY) }], nextToken: null })
    mocks.execute.mockImplementation(async (query: ExecutedQuery) => {
      const text = sqlText(query)
      if (text.includes('delta_gc_claim_orphan_prefixes'))
        return { rows: [] }
      if (text.includes('delta_gc_claim'))
        return { rows: [{ app_id: 'com.example.gc', list_org: 'org-1', list_cursor: 'token' }] }
      if (text.includes('delta_gc_unreferenced_paths'))
        return { rows: [{ paths: [`${prefix}a.js`] }] }
      if (text.includes('delta_gc_begin_delete'))
        return { rows: [{ paths: [] }] }
      return { rows: [] }
    })

    const response = await app.request('/', { method: 'POST' })

    expect(response.status).toBe(200)
    expect(mocks.listObjectPage).toHaveBeenCalledWith(expect.anything(), prefix, 'token', 1000)
    expect(mocks.copyObjectToTrash).toHaveBeenCalledOnce()
    expect(mocks.deleteObjectKeysBounded).not.toHaveBeenCalled()
  })

  it('bounds every delete and keeps the lease when a delete is not confirmed', async () => {
    const old = new Date(Date.now() - 2 * DAY)
    mocks.listObjectPage.mockResolvedValue({ objects: [{ key: `${prefix}a.js`, lastModified: old }], nextToken: null })
    const queries: string[] = []
    mocks.execute.mockImplementation(async (query: ExecutedQuery) => {
      const text = sqlText(query)
      if (text.includes('delta_gc_claim_orphan_prefixes'))
        return { rows: [] }
      queries.push(text)
      if (text.includes('delta_gc_claim'))
        return { rows: [{ app_id: 'com.example.gc', list_org: 'org-1', list_cursor: null }] }
      if (text.includes('delta_gc_unreferenced_paths') || text.includes('delta_gc_begin_delete'))
        return { rows: [{ paths: [`${prefix}a.js`] }] }
      return { rows: [] }
    })
    // Aborted, failed or unreadable: the outcome is unknown.
    mocks.deleteObjectKeysBounded.mockResolvedValue(null)

    const response = await app.request('/', { method: 'POST' })

    expect(response.status).toBe(200)
    expect(mocks.deleteObjectKeysBounded).toHaveBeenCalledWith(expect.anything(), [`${prefix}a.js`], { startBy: expect.any(Number), timeoutMs: DELTA_GC_DELETE_TIMEOUT_MS })
    expect(queries.some(text => text.includes('delta_gc_confirm_deleted'))).toBe(false)
    expect(DELTA_GC_DELETE_START_WINDOW_MS + DELTA_GC_DELETE_TIMEOUT_MS).toBeLessThan(DELTA_GC_LEASE_MS)
    // The lease runs to its end: an unconfirmed delete may still be applied.
    expect(queries.some(text => text.includes('delta_gc_end_delete'))).toBe(false)
  })

  it('deletes each batch with one bulk request started inside the window, never key by key', async () => {
    const old = new Date(Date.now() - 2 * DAY)
    const keys = Array.from({ length: DELTA_GC_DELETE_BATCH + 50 }, (_, index) => `${prefix}f${index}.js`)
    mocks.listObjectPage.mockResolvedValue({ objects: keys.map(key => ({ key, lastModified: old })), nextToken: 'next' })
    const beganAt: number[] = []
    mocks.execute.mockImplementation(async (query: ExecutedQuery) => {
      const text = sqlText(query)
      if (text.includes('delta_gc_claim_orphan_prefixes'))
        return { rows: [] }
      if (text.includes('delta_gc_claim'))
        return { rows: [{ app_id: 'com.example.gc', list_org: 'org-1', list_cursor: null }] }
      if (text.includes('delta_gc_unreferenced_paths'))
        return { rows: [{ paths: keys }] }
      if (text.includes('delta_gc_begin_delete')) {
        beganAt.push(Date.now())
        return { rows: [{ paths: parsePgTextArray(compileSql(query as never).params[1]) }] }
      }
      return { rows: [] }
    })

    await app.request('/', { method: 'POST' })

    const deletes = mocks.deleteObjectKeysBounded.mock.calls
    expect(deletes.map(([, paths]) => paths.length)).toEqual([DELTA_GC_DELETE_BATCH, 50])
    expect(deletes.flatMap(([, paths]) => paths)).toEqual(keys)
    deletes.forEach(([, , options], index) => {
      // The window is measured from before the lease was requested.
      expect(options.startBy - DELTA_GC_DELETE_START_WINDOW_MS).toBeLessThanOrEqual(beganAt[index])
      expect(options.timeoutMs).toBe(DELTA_GC_DELETE_TIMEOUT_MS)
    })
    expect(mocks.deleteObjectKey).not.toHaveBeenCalled()

    const rendered = mocks.execute.mock.calls.map(([query]) => compileSql(query))
    const confirms = rendered.filter(query => query.sql.includes('delta_gc_confirm_deleted'))
    expect(confirms.map(query => parsePgTextArray(query.params[0]).length)).toEqual([DELTA_GC_DELETE_BATCH, 50])
    expect(rendered.filter(query => query.sql.includes('delta_gc_end_delete'))).toHaveLength(2)
    expect(rendered.find(query => query.sql.includes('delta_gc_finish('))?.params).toEqual(['com.example.gc', 'next', null, true])
  })

  it('confirms only the keys the bulk response did not report as errors', async () => {
    const old = new Date(Date.now() - 2 * DAY)
    const keys = [`${prefix}a.js`, `${prefix}b.js`, `${prefix}c.js`]
    mocks.listObjectPage.mockResolvedValue({ objects: keys.map(key => ({ key, lastModified: old })), nextToken: 'next' })
    mocks.deleteObjectKeysBounded.mockResolvedValue({ failed: [`${prefix}b.js`] })
    mocks.execute.mockImplementation(async (query: ExecutedQuery) => {
      const text = sqlText(query)
      if (text.includes('delta_gc_claim_orphan_prefixes'))
        return { rows: [] }
      if (text.includes('delta_gc_claim'))
        return { rows: [{ app_id: 'com.example.gc', list_org: 'org-1', list_cursor: 'token' }] }
      if (text.includes('delta_gc_unreferenced_paths') || text.includes('delta_gc_begin_delete'))
        return { rows: [{ paths: keys }] }
      return { rows: [] }
    })

    await app.request('/', { method: 'POST' })

    expect(mocks.deleteObjectKeysBounded).toHaveBeenCalledOnce()
    expect(mocks.deleteObjectKey).not.toHaveBeenCalled()
    const rendered = mocks.execute.mock.calls.map(([query]) => compileSql(query))
    expect(rendered.filter(query => query.sql.includes('delta_gc_confirm_deleted')).map(query => [parsePgTextArray(query.params[0])])).toEqual([[[`${prefix}a.js`, `${prefix}c.js`]]])
    // b.js may still be deleted late: the lease runs to its end, the page is listed again.
    expect(rendered.some(query => query.sql.includes('delta_gc_end_delete'))).toBe(false)
    expect(rendered.find(query => query.sql.includes('delta_gc_finish('))?.params).toEqual(['com.example.gc', partialPageCursor(`${prefix}b.js`, 'token'), null, false])
  })

  it('stops starting storage work for the whole run after a cancelled copy does not end', async () => {
    vi.useFakeTimers()
    try {
      const old = new Date(Date.now() - 2 * DAY)
      // More than one delete batch, and a second claimed app plus an orphan prefix.
      const keys = Array.from({ length: DELTA_GC_DELETE_BATCH + 50 }, (_, index) => `${prefix}f${index}.js`)
      mocks.listObjectPage.mockResolvedValue({ objects: keys.map(key => ({ key, lastModified: old })), nextToken: null })
      mocks.copyObjectToTrash.mockImplementation((_c: unknown, _key: string, timeoutMs: number) => new Promise(resolve => setTimeout(resolve, timeoutMs, 'stuck')))
      mocks.execute.mockImplementation(async (query: ExecutedQuery) => {
        const text = sqlText(query)
        if (text.includes('delta_gc_claim_orphan_prefixes'))
          return { rows: [{ prefix: 'orgs/former/apps/gone/', list_cursor: null }] }
        if (text.includes('delta_gc_claim'))
          return { rows: [{ app_id: 'com.example.gc', list_org: 'org-1', list_cursor: null }, { app_id: 'com.example.other', list_org: 'org-1', list_cursor: null }] }
        if (text.includes('delta_gc_unreferenced_paths'))
          return { rows: [{ paths: keys }] }
        return { rows: [] }
      })

      const pending = app.request('/', { method: 'POST' })
      await vi.advanceTimersByTimeAsync(DELTA_GC_STORAGE_TIMEOUT_MS + 10)
      await pending

      // One concurrency window was started; nothing after the first stuck copy:
      // no second batch, no second app, no orphan prefix.
      expect(mocks.copyObjectToTrash).toHaveBeenCalledTimes(DELTA_GC_STORAGE_CONCURRENCY)
      expect(mocks.listObjectPage).toHaveBeenCalledOnce()
      expect(mocks.deleteObjectKeysBounded).not.toHaveBeenCalled()
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('fails a stalled listing within the storage timeout', async () => {
    vi.useFakeTimers()
    try {
      mocks.listObjectPage.mockReturnValue(new Promise(() => {}))
      mocks.execute.mockImplementation(async (query: ExecutedQuery) => {
        const text = sqlText(query)
        if (text.includes('delta_gc_claim_orphan_prefixes'))
          return { rows: [] }
        if (text.includes('delta_gc_claim'))
          return { rows: [{ app_id: 'com.example.gc', list_org: 'org-1', list_cursor: null }] }
        return { rows: [] }
      })

      const pending = app.request('/', { method: 'POST' })
      await vi.advanceTimersByTimeAsync(DELTA_GC_STORAGE_TIMEOUT_MS + 10)
      const response = await pending

      expect(response.status).toBe(200)
      const finish = mocks.execute.mock.calls.map(([query]) => sqlText(query)).find(text => text.includes('delta_gc_finish('))
      expect(finish).toContain('R2 listing timed out')
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('restarts the listing after a storage error', async () => {
    mocks.listObjectPage.mockRejectedValue(new Error('list failed'))
    mocks.execute.mockImplementation(async (query: ExecutedQuery) => {
      if (sqlText(query).includes('delta_gc_claim_orphan_prefixes'))
        return { rows: [] }
      if (sqlText(query).includes('delta_gc_claim'))
        return { rows: [{ app_id: 'com.example.gc', list_org: 'org-1', list_cursor: 'stale' }] }
      return { rows: [] }
    })

    const response = await app.request('/', { method: 'POST' })

    expect(response.status).toBe(200)
    const finish = mocks.execute.mock.calls.map(([query]) => sqlText(query)).find(text => text.includes('delta_gc_finish'))
    expect(finish).toContain('list failed')
    expect(finish).not.toContain('stale')
  })
})

/**
 * One app whose bucket, trash and GC state are kept in memory across runs, with
 * the rules of the SQL functions the worker relies on. Listing tokens are
 * opaque here too: anything the bucket did not hand out is refused.
 */
function fakeApp(keys: string[], referenced: Iterable<string> = []) {
  const old = new Date(Date.now() - 2 * DAY)
  const state = {
    bucket: [...keys],
    trash: new Set<string>(),
    referenced: new Set(referenced),
    cursor: null as string | null,
    uploading: false,
    passDone: false,
    lastError: null as string | null,
    lookups: [] as string[][],
    copies: [] as string[],
    copyOutcome: (_key: string): boolean | Promise<TrashCopyOutcome> => true,
    openCopies: 0,
    maxOpenCopies: 0,
    beforeBegin: () => {},
    async run() {
      state.passDone = false
      state.lastError = null
      claimed = false
      state.lookups = []
      state.copies = []
      const response = await app.request('/', { method: 'POST' })
      expect(response.status).toBe(200)
    },
  }
  let claimed = false
  const tokens = new Map<string, string>()
  mocks.listObjectPage.mockImplementation(async (_c: unknown, _prefix: string, token: string | null, size: number) => {
    if (token != null && !tokens.has(token))
      throw new Error('invalid continuation token')
    // The position survives the deletion of the key it was taken at.
    const after = token == null ? -1 : keys.indexOf(tokens.get(token)!)
    const rest = state.bucket.filter(key => keys.indexOf(key) > after)
    const page = rest.slice(0, size)
    let nextToken: string | null = null
    if (rest.length > size) {
      nextToken = `opaque+/=${keys.indexOf(page.at(-1)!)}`
      tokens.set(nextToken, page.at(-1)!)
    }
    return { objects: page.map(key => ({ key, lastModified: old })), nextToken }
  })
  mocks.copyObjectToTrash.mockImplementation(async (_c: unknown, key: string) => {
    state.copies.push(key)
    state.maxOpenCopies = Math.max(state.maxOpenCopies, ++state.openCopies)
    const outcome = await state.copyOutcome(key)
    state.openCopies--
    if (outcome === true || outcome === 'copied')
      state.trash.add(key)
    return typeof outcome === 'boolean' ? (outcome ? 'copied' : 'failed') : outcome
  })
  mocks.deleteObjectKeysBounded.mockImplementation(async (_c: unknown, deleted: string[]) => {
    for (const key of deleted) {
      expect(state.trash.has(key), 'deleted without a trash copy').toBe(true)
      expect(state.referenced.has(key), 'deleted a referenced file').toBe(false)
    }
    state.bucket = state.bucket.filter(key => !deleted.includes(key))
    return { failed: [] }
  })
  mocks.execute.mockImplementation(async ({ sql, params }: ExecutedQuery) => {
    const paths = () => pathArray(params.find(param => typeof param === 'string' && param.startsWith('{') || Array.isArray(param)))
    if (sql.includes('delta_gc_claim_orphan_prefixes'))
      return { rows: [] }
    if (sql.includes('delta_gc_claim')) {
      const rows = claimed ? [] : [{ app_id: 'com.example.gc', list_org: 'org-1', list_cursor: state.cursor }]
      claimed = true
      return { rows }
    }
    if (sql.includes('delta_gc_unreferenced_paths')) {
      state.lookups.push(paths())
      // SQL returns them in no particular order.
      return { rows: [{ paths: paths().filter(path => !state.referenced.has(path)).reverse() }] }
    }
    if (sql.includes('delta_gc_begin_delete')) {
      state.beforeBegin()
      return { rows: [{ paths: state.uploading ? [] : paths().filter(path => !state.referenced.has(path)) }] }
    }
    if (sql.includes('delta_gc_finish(')) {
      if (sql.includes('NULL')) {
        state.lastError = String(params[1])
        state.cursor = null
      }
      else {
        state.cursor = params[1] as string | null
        state.passDone = params[3] === true && params[1] == null
      }
    }
    return { rows: [] }
  })
  return state
}

// Full array syntax: quotes, backslashes, commas and braces in keys.
function pathArray(value: unknown): string[] {
  if (Array.isArray(value))
    return value as string[]
  return [...String(value).slice(1, -1).matchAll(/"((?:[^"\\]|\\.)*)"|([^,]+)/g)].map(([, quoted, bare]) => bare ?? quoted.replace(/\\(.)/g, '$1'))
}

describe('delta storage GC page cursor', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.unsettled = []
  })

  const key = (index: number) => `${prefix}${String(index).padStart(5, '0')}_f.js`
  const keyList = (count: number) => Array.from({ length: count }, (_, index) => key(index))

  const after = (ms: number, outcome: TrashCopyOutcome) => new Promise<TrashCopyOutcome>(resolve => setTimeout(resolve, ms, outcome))

  /** Runs once on a fake clock; returns how long the run took on it. */
  async function timedRun(state: ReturnType<typeof fakeApp>) {
    vi.useFakeTimers({ now: Date.now() })
    try {
      const startedAt = Date.now()
      let endedAt = 0
      const pending = state.run().then(() => {
        endedAt = Date.now()
      })
      await vi.advanceTimersByTimeAsync(60_000)
      await pending
      return endedAt - startedAt
    }
    finally {
      vi.useRealTimers()
    }
  }

  /** Lets `copies` copies through, then a stuck one ends the run. */
  async function runCutAfter(state: ReturnType<typeof fakeApp>, copies: number) {
    vi.useFakeTimers({ now: Date.now() })
    try {
      let started = 0
      state.copyOutcome = () => ++started <= copies ? true : after(DELTA_GC_STORAGE_TIMEOUT_MS, 'stuck')
      const pending = state.run()
      await vi.advanceTimersByTimeAsync(DELTA_GC_STORAGE_TIMEOUT_MS + 10)
      await pending
    }
    finally {
      vi.useRealTimers()
    }
  }

  it.concurrent('reads the tokens stored before as they are, and its own cursor back', () => {
    for (const token of [null, '', 'abc+/=', '1x5s-_', '{', '{}', '[minio]', key(1)])
      expect(parsePageCursor(token)).toEqual({ token, from: null })
    for (const token of [null, 'abc+/="\\'])
      expect(parsePageCursor(partialPageCursor(`${prefix}a"\\ é😀.js`, token))).toEqual({ from: `${prefix}a"\\ é😀.js`, token })
    expect(() => parsePageCursor('{"from":"cut sho')).toThrow()
  })

  it('does not open a lease or delete after a mixed copied and stuck batch, even on resume', async () => {
    const keys = keyList(20)
    const state = fakeApp(keys)
    const begin = vi.fn()
    state.beforeBegin = begin
    for (let attempt = 0; attempt < 2; attempt++) {
      await runCutAfter(state, 13)
      expect(state.trash.size).toBe(13)
      expect(begin).not.toHaveBeenCalled()
      expect(mocks.deleteObjectKeysBounded).not.toHaveBeenCalled()
      expect(state.bucket).toEqual(keys)
      expect(state.cursor).toBe(partialPageCursor(key(0), null))
    }
    state.copyOutcome = () => true
    await state.run()
    expect(state.bucket).toEqual([])
    expect(state.passDone).toBe(true)
  })

  it('looks up few keys, and none before the first unfinished one again', async () => {
    const keys = keyList(DELTA_GC_LIST_PAGE_SIZE + 5)
    const state = fakeApp(keys, keys.filter((_, index) => index % 2 === 0))

    // Settled timeouts leave the successful copies eligible for deletion.
    state.copyOutcome = name => keys.indexOf(name) < 27 || after(DELTA_GC_STORAGE_TIMEOUT_MS, 'timeout')
    await timedRun(state)
    expect(state.lookups).toEqual([keys.slice(0, DELTA_GC_LOOKUP_KEYS)])
    expect(state.bucket).toHaveLength(keys.length - 13)
    // 1, 3, ... 25 are deleted; 27 is the first one left.
    expect(state.cursor).toBe(partialPageCursor(key(27), null))

    await runCutAfter(state, 13)
    expect(state.lookups).toHaveLength(1)
    expect(state.lookups[0][0]).toBe(key(27))
    expect(state.lookups[0]).toHaveLength(DELTA_GC_LOOKUP_KEYS)
  })

  it('drains every page whatever cuts the runs short, and deletes no referenced file', async () => {
    // Listing order is the bucket's own: never compare keys to find a position.
    const odd = ['Z.js', 'a,b.js', 'a"b\\.js', '{"from":"x"}.js', '{}', 'NULL', '%2Ehidden/é.js', '😀.js', '\uFFFD.js', ' space .js'].map(name => `${prefix}${name}`)
    const keys = keyList(2 * DELTA_GC_LIST_PAGE_SIZE + 150)
    odd.forEach((name, index) => keys.splice(index * 211, 0, name))
    const kept = keys.filter((name, index) => index % 3 === 0 && !odd.includes(name))
    const state = fakeApp(keys, kept)
    let runs = 0
    for (; runs < 400 && !state.passDone; runs++) {
      // Killed before it saved its cursor: the previous one is used again.
      const before = state.cursor
      if (runs % 4 === 3)
        await runCutAfter(state, 12)
      else if (runs % 4 === 1)
        state.copyOutcome = name => name.length % 2 === 0 || runs % 3 !== 0
      if (runs % 4 !== 3)
        await state.run()
      if (runs % 7 === 5) {
        state.cursor = before
        state.passDone = false
      }
      expect(state.lastError).toBeNull()
    }
    expect(state.passDone).toBe(true)
    expect(state.bucket).toEqual(kept)
  })

  it('defers a repeated cursor even when another key is deleted', async () => {
    const state = fakeApp(keyList(2))
    state.cursor = partialPageCursor(key(0), null)
    mocks.deleteObjectKeysBounded.mockResolvedValue({ failed: [key(0)] })
    await state.run()
    expect(state.cursor).toBe(partialPageCursor(key(0), null))
    expect(mocks.execute.mock.calls.some(([query]) => query.sql.includes('SET next_run_at'))).toBe(true)
  })

  it('does not postpone a resumed app the run had no time to work on', async () => {
    const state = fakeApp(keyList(2))
    state.cursor = partialPageCursor(key(0), null)
    const list = mocks.listObjectPage.getMockImplementation()!
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      mocks.listObjectPage.mockImplementationOnce(async (...args: unknown[]) => {
        const page = await list(...args)
        vi.setSystemTime(Date.now() + DELTA_GC_BUDGET_MS)
        return page
      })
      await state.run()
    }
    finally {
      vi.useRealTimers()
    }
    expect(state.copies).toEqual([])
    expect(state.cursor).toBe(partialPageCursor(key(0), null))
    const deferred = () => mocks.execute.mock.calls.some(([query]) => query.sql.includes('SET next_run_at'))
    expect(deferred()).toBe(false)
    // The next run finds the app due at once and finishes it.
    await state.run()
    expect(state.bucket).toEqual([])
    expect(deferred()).toBe(false)
  })

  it('uses a fresh backup on retry and backs off when deletes keep failing', async () => {
    const state = fakeApp([key(0)])
    mocks.deleteObjectKeysBounded.mockResolvedValue(null)
    const deferred = () => mocks.execute.mock.calls.filter(([query]) => query.sql.includes('SET next_run_at'))
    await state.run()
    expect(deferred()).toHaveLength(0)
    await state.run()
    expect(deferred()).toHaveLength(1)
    const ids = mocks.copyObjectToTrash.mock.calls.map(call => call[3])
    expect(new Set(ids).size).toBe(2)
    expect(mocks.execute.mock.calls.filter(([query]) => query.sql.includes('delta_gc_begin_delete')).map(([query]) => query.params[3])).toEqual(ids)
  })

  it('goes on after a failed copy and comes back to it', async () => {
    const keys = keyList(DELTA_GC_LIST_PAGE_SIZE)
    const state = fakeApp(keys)
    state.copyOutcome = name => name !== key(3)
    await state.run()
    expect(state.bucket).toEqual([key(3)])
    expect(state.cursor).toBe(partialPageCursor(key(3), null))

    state.copyOutcome = () => true
    await state.run()
    expect(state.bucket).toEqual([])
    expect(state.passDone).toBe(true)
  })

  it('goes on after slow copies are cancelled, keeps their files and comes back to them', async () => {
    const keys = keyList(DELTA_GC_DELETE_BATCH + 50)
    const slow = keys.filter((_, index) => index % 15 === 3)
    const state = fakeApp(keys)
    state.copyOutcome = name => slow.includes(name) ? after(DELTA_GC_STORAGE_TIMEOUT_MS, 'timeout') : after(50, 'copied')
    await timedRun(state)
    // R2 may still write their trash copy later: not seen, so not deleted.
    expect(state.bucket).toEqual(slow)
    expect(state.copies).toHaveLength(keys.length)
    expect(state.cursor).toBe(partialPageCursor(slow[0], null))
    expect(state.maxOpenCopies).toBe(DELTA_GC_STORAGE_CONCURRENCY)
    // One lease per batch, as before.
    expect(mocks.deleteObjectKeysBounded).toHaveBeenCalledTimes(2)
    expect(vi.mocked(cloudlog).mock.calls.map(([entry]) => entry as Record<string, unknown>).at(-1)).toMatchObject({ stalled: false, copied: 140, failed: 0, timedOut: slow.length })

    state.copyOutcome = () => true
    await state.run()
    expect(state.bucket).toEqual([])
    expect(state.passDone).toBe(true)
  })

  it('is not held back by many files that always take too long', async () => {
    const keys = keyList(200)
    // Side by side and scattered.
    const slow = keys.filter((_, index) => index % 5 === 0 || (index > 90 && index < 120))
    const state = fakeApp(keys)
    state.copyOutcome = name => slow.includes(name) ? after(DELTA_GC_STORAGE_TIMEOUT_MS, 'timeout') : true
    let runs = 0
    for (; runs < 30 && !state.passDone; runs++)
      await timedRun(state)
    expect(state.passDone).toBe(true)
    expect(state.bucket).toEqual(slow)
    // A run leaves up to 6 of these 63 to the next pass, not one.
    expect(runs).toBeLessThan(20)

    state.copyOutcome = () => true
    await state.run()
    expect(state.bucket).toEqual([])
  })

  it('stops a run in which too many copies time out', async () => {
    const keys = keyList(DELTA_GC_LIST_PAGE_SIZE)
    const state = fakeApp(keys)
    state.copyOutcome = () => after(DELTA_GC_STORAGE_TIMEOUT_MS, 'timeout')
    await timedRun(state)
    expect(state.copies.length).toBeGreaterThanOrEqual(DELTA_GC_MAX_COPY_TIMEOUTS)
    // The others were already open.
    expect(state.copies.length).toBeLessThan(DELTA_GC_MAX_COPY_TIMEOUTS + DELTA_GC_STORAGE_CONCURRENCY)
    expect(mocks.deleteObjectKeysBounded).not.toHaveBeenCalled()
    expect(state.bucket).toEqual(keys)
    expect(state.cursor).toBe(partialPageCursor(key(0), null))
  })

  it.each<[string, (index: number) => Promise<TrashCopyOutcome>]>([
    ['slow', () => after(DELTA_GC_STORAGE_TIMEOUT_MS - 1, 'copied')],
    ['failing slowly', () => after(DELTA_GC_STORAGE_TIMEOUT_MS - 1, 'failed')],
    ['cancelled', () => after(DELTA_GC_STORAGE_TIMEOUT_MS, 'timeout')],
    ['stuck', () => after(DELTA_GC_STORAGE_TIMEOUT_MS + COPY_ABORT_GRACE_MS, 'stuck')],
    ['a mix of all', index => [after(700, 'copied'), after(DELTA_GC_STORAGE_TIMEOUT_MS, 'timeout'), after(1_300, 'copied'), after(400, 'failed'), after(1_900, 'copied')][index % 5]],
    ['cancelled only at the end', index => index < 40 ? after(1_300, 'copied') : after(DELTA_GC_STORAGE_TIMEOUT_MS, 'timeout')],
  ])('ends in time when copies are %s', async (_name, outcome) => {
    const state = fakeApp(keyList(DELTA_GC_LIST_PAGE_SIZE))
    let started = 0
    state.copyOutcome = () => outcome(started++)
    // A delete that uses its whole time limit.
    const deleteNow = mocks.deleteObjectKeysBounded.getMockImplementation()!
    mocks.deleteObjectKeysBounded.mockImplementation(async (...args: unknown[]) => {
      await new Promise(resolve => setTimeout(resolve, DELTA_GC_DELETE_TIMEOUT_MS))
      return deleteNow(...args)
    })
    // The queue cancels the trigger after 15 s.
    expect(await timedRun(state)).toBeLessThanOrEqual(DELTA_GC_BUDGET_MS + DELTA_GC_STORAGE_TIMEOUT_MS + COPY_ABORT_GRACE_MS + DELTA_GC_DELETE_TIMEOUT_MS)
    expect(state.maxOpenCopies).toBe(DELTA_GC_STORAGE_CONCURRENCY)
    expect(state.openCopies).toBe(0)
  })

  it('leaves files that can never be copied to the next pass, which tries them again', async () => {
    const keys = keyList(DELTA_GC_LIST_PAGE_SIZE + 300)
    // More than one run can try at once, side by side and scattered.
    const uncopyable = keys.filter((_, index) => (index >= 10 && index < 30) || index % 400 === 0)
    const state = fakeApp(keys)
    state.copyOutcome = name => !uncopyable.includes(name)
    let runs = 0
    for (; runs < 30 && !state.passDone; runs++)
      await state.run()
    expect(state.passDone).toBe(true)
    expect(state.bucket).toEqual(uncopyable)

    state.copyOutcome = () => true
    await state.run()
    expect(state.passDone).toBe(true)
    expect(state.bucket).toEqual([])
  })

  it('skips nothing on the first failure, nor a file it had no time to try', async () => {
    const state = fakeApp(keyList(3))
    state.copyOutcome = () => false
    await state.run()
    expect(state.cursor).toBe(partialPageCursor(key(0), null))

    // The budget runs out during the lookup: no copy is tried.
    const now = vi.spyOn(Date, 'now')
    const start = Date.now()
    const { execute } = mocks
    const answer = execute.getMockImplementation()!
    execute.mockImplementation(async (query: ExecutedQuery) => {
      if (query.sql.includes('delta_gc_unreferenced_paths'))
        now.mockReturnValue(start + 2 * DELTA_GC_BUDGET_MS)
      return answer(query)
    })
    await state.run()
    now.mockRestore()
    expect(state.copies).toEqual([])
    expect(state.cursor).toBe(partialPageCursor(key(0), null))
    expect(state.passDone).toBe(false)
  })

  it('looks further, but not at the whole page, where few files can be deleted', async () => {
    const keys = keyList(DELTA_GC_LIST_PAGE_SIZE)
    const state = fakeApp(keys, keys.filter((_, index) => index % 10 !== 0))
    state.copyOutcome = name => keys.indexOf(name) < 120 || after(DELTA_GC_STORAGE_TIMEOUT_MS, 'timeout')
    await timedRun(state)
    // 10 + 20 candidates make one batch, sent once.
    expect(state.lookups).toEqual([keys.slice(0, 100), keys.slice(100, 300)])
    expect(mocks.deleteObjectKeysBounded).toHaveBeenCalledOnce()
    expect(state.cursor).toBe(partialPageCursor(key(120), null))
  })

  it('skips only one file per run while no copy works at all', async () => {
    const keys = keyList(DELTA_GC_LIST_PAGE_SIZE)
    const state = fakeApp(keys)
    state.copyOutcome = () => false
    await state.run()
    expect(state.copies).toHaveLength(DELTA_GC_DELETE_BATCH)
    expect(state.cursor).toBe(partialPageCursor(key(0), null))
    await state.run()
    expect(state.cursor).toBe(partialPageCursor(key(1), null))
    expect(state.bucket).toEqual(keys)
  })

  it('keeps a file that is referenced again between the lookup and the delete', async () => {
    const keys = keyList(150)
    const state = fakeApp(keys)
    state.beforeBegin = () => state.referenced.add(key(5))
    await state.run()
    expect(state.bucket).toEqual([key(5)])
    expect(state.passDone).toBe(true)
  })

  it('starts the page over when the saved key is gone, and the listing when the cursor is invalid', async () => {
    const keys = keyList(DELTA_GC_LIST_PAGE_SIZE + 50)
    const state = fakeApp(keys, keys.slice(0, 40))
    state.cursor = partialPageCursor(`${prefix}gone.js`, null)
    await state.run()
    expect(state.lookups[0][0]).toBe(key(0))
    expect(state.bucket).toHaveLength(90)

    for (const invalid of ['{"from":"cut sho', 'expired-token', partialPageCursor(key(1), 'expired-token')]) {
      state.cursor = invalid
      await state.run()
      expect(state.lastError).toBeTruthy()
      expect(state.cursor).toBeNull()
      expect(state.copies).toEqual([])
    }
  })

  it('finishes an empty app and logs why a run was cut short without naming files', async () => {
    const state = fakeApp([])
    await state.run()
    expect(state.passDone).toBe(true)
    expect(state.lookups).toEqual([])

    await runCutAfter(fakeApp(keyList(50)), 13)
    const logs = vi.mocked(cloudlog).mock.calls.map(([entry]) => entry as Record<string, unknown>)
    expect(logs.at(-1)).toMatchObject({ message: 'delta gc run done', stalled: true, copied: 13, failed: 0, timedOut: DELTA_GC_STORAGE_CONCURRENCY })
    expect(JSON.stringify(logs)).not.toContain(prefix)
  })
})
