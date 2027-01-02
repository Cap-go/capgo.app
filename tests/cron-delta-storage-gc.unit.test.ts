import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TrashCopyOutcome } from '../backend/functions/_backend/utils/s3.ts'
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

const { app, DELTA_GC_STORAGE_TIMEOUT_MS, DELTA_GC_LIST_PAGE_SIZE, deltaPrefix, selectAgedKeys } = await import('../backend/functions/_backend/triggers/cron_delta_storage_gc.ts')
const DAY = 24 * 60 * 60 * 1000
const prefix = deltaPrefix('org-1', 'com.example.gc')

function sqlText(query: ExecutedQuery) {
  return JSON.stringify(query)
}

function compileSql(query: ExecutedQuery) {
  return query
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

  it('keeps a file that is referenced again between the lookup and the delete', async () => {
    const keys = keyList(150)
    const state = fakeApp(keys)
    state.beforeBegin = () => state.referenced.add(key(5))
    await state.run()
    expect(state.bucket).toEqual([key(5)])
    expect(state.passDone).toBe(true)
  })
})
