import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

const ORG_ID = '11111111-1111-4111-8111-111111111111'
const APP_ID = 'com.example.r2delete'
const APP_PREFIX = `orgs/${ORG_ID}/apps/${APP_ID}/`

const mocks = vi.hoisted(() => ({
  cloudlog: vi.fn(),
  cloudlogErr: vi.fn(),
  deleteObjectsWithPrefix: vi.fn(),
  removeImageFolder: vi.fn(),
  pgQuery: vi.fn(),
}))

vi.mock('../backend/functions/_backend/utils/logging.ts', () => ({
  cloudlog: (...args: unknown[]) => mocks.cloudlog(...args),
  cloudlogErr: (...args: unknown[]) => mocks.cloudlogErr(...args),
}))

vi.mock('../backend/functions/_backend/utils/s3.ts', () => ({
  s3: {
    deleteObjectsWithPrefix: (...args: unknown[]) => mocks.deleteObjectsWithPrefix(...args),
  },
}))

vi.mock('../backend/functions/_backend/utils/image_storage.ts', () => ({
  removeImageFolder: (...args: unknown[]) => mocks.removeImageFolder(...args),
}))

vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({
  getPgClient: vi.fn(async () => mockPgClient((sql, params) => mocks.pgQuery(sql, params ? [...params] : []))),
  closeClient: vi.fn(),
  withPgTransaction: async (_pg: unknown, run: (client: unknown) => unknown) =>
    run(mockPgClient((sql, params) => mocks.pgQuery(sql, params ? [...params] : []))),
}))

const TEST_ENV: Record<string, string> = {
  ENV_NAME: 'capgo_api-prod',
  S3_BUCKET: 'capgo',
}

vi.mock('../backend/functions/_backend/utils/utils.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../backend/functions/_backend/utils/utils.ts')>()
  return {
    ...actual,
    getEnv: (c: { env?: Record<string, unknown> } | undefined, key: string) => {
      if (c?.env && Object.hasOwn(c.env, key)) {
        const fromCtx = c.env[key]
        return typeof fromCtx === 'string' ? fromCtx : ''
      }
      return TEST_ENV[key] ?? ''
    },
  }
})

const { deleteObjectsWithPrefixFast } = await import('../backend/functions/_backend/utils/r2_prefix_delete.ts')
const { cleanupDeletedAppResources } = await import('../backend/functions/_backend/triggers/on_app_delete.ts')

function makeContext(env: Record<string, unknown> = {}) {
  return {
    env,
    get: (key: string) => (key === 'requestId' ? 'req-test' : undefined),
  } as any
}

function createFakeR2Bucket(initialKeys: string[]) {
  const stored = new Set(initialKeys)
  const list = vi.fn(async (options?: { prefix?: string, limit?: number, cursor?: string }) => {
    const prefix = options?.prefix ?? ''
    const limit = options?.limit ?? 1_000
    const matching = [...stored].filter(key => key.startsWith(prefix)).sort()
    const start = options?.cursor ? matching.findIndex(key => key > options.cursor!) : 0
    const page = start < 0 ? [] : matching.slice(start, start + limit)
    const truncated = start >= 0 && start + page.length < matching.length
    return {
      objects: page.map(key => ({ key })),
      delimitedPrefixes: [],
      ...(truncated ? { truncated: true as const, cursor: page.at(-1)! } : { truncated: false as const }),
    }
  })
  const del = vi.fn(async (keys: string | string[]) => {
    for (const key of Array.isArray(keys) ? keys : [keys])
      stored.delete(key)
  })
  return { bucket: { list, delete: del }, stored, list, delete: del }
}

function createDeferred<T = void>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('deleteObjectsWithPrefixFast', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.deleteObjectsWithPrefix.mockResolvedValue({ deleted: 0, failed: 0, done: true })
    mocks.removeImageFolder.mockResolvedValue(0)
    mocks.pgQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('finish_app_storage_cleanup_pass'))
        return { rows: [{ msg_id: null }], rowCount: 1 }
      return { rows: [], rowCount: 0 }
    })
  })

  it.each([
    ['capgo_api-prod', 'capgo'],
    ['capgo_api-preprod', 'capgo-preprod'],
    ['capgo_api-local', 'capgo-local'],
  ])('deletes multi-page prefixes via direct ATTACHMENT_BUCKET when ENV_NAME=%s matches S3_BUCKET=%s with 0 S3 calls', async (envName, bucketName) => {
    const r2 = createFakeR2Bucket([
      ...Array.from({ length: 2_500 }, (_, i) => `${APP_PREFIX}bundles/${String(i).padStart(5, '0')}.zip`),
      `orgs/${ORG_ID}/apps/com.example.other/keep.zip`,
    ])

    const result = await deleteObjectsWithPrefixFast(
      makeContext({ ATTACHMENT_BUCKET: r2.bucket, ENV_NAME: envName, S3_BUCKET: bucketName }),
      APP_PREFIX,
    )

    expect(result).toEqual({ deleted: 2_500, failed: 0, done: true })
    expect(mocks.deleteObjectsWithPrefix).not.toHaveBeenCalled()
    expect(r2.list).toHaveBeenCalledTimes(3)
    expect(r2.delete).toHaveBeenCalledTimes(3)
    expect(r2.delete.mock.calls.map(([keys]) => (keys as string[]).length)).toEqual([1_000, 1_000, 500])
    expect([...r2.stored]).toEqual([`orgs/${ORG_ID}/apps/com.example.other/keep.zip`])
  })

  it('pipelines next bucket.list while awaiting current bucket.delete and bounds concurrency to 2 ops', async () => {
    const keys = Array.from({ length: 2_500 }, (_, i) => `${APP_PREFIX}${String(i).padStart(5, '0')}`)
    const stored = new Set(keys)
    let inFlight = 0
    let maxInFlight = 0
    const events: string[] = []
    const deleteGate1 = createDeferred()
    const listGate2 = createDeferred()
    let listCallCount = 0
    let deleteCallCount = 0

    const bucket = {
      list: vi.fn(async (options?: { prefix?: string, limit?: number, cursor?: string }) => {
        const callNo = ++listCallCount
        events.push(`list-${callNo}:start`)
        inFlight++
        maxInFlight = Math.max(maxInFlight, inFlight)
        try {
          if (callNo === 2)
            await listGate2.promise
          const prefix = options?.prefix ?? ''
          const limit = options?.limit ?? 1_000
          const matching = [...stored].filter(key => key.startsWith(prefix)).sort()
          const start = options?.cursor ? matching.findIndex(key => key > options.cursor!) : 0
          const page = start < 0 ? [] : matching.slice(start, start + limit)
          const truncated = start >= 0 && start + page.length < matching.length
          return {
            objects: page.map(key => ({ key })),
            delimitedPrefixes: [],
            ...(truncated ? { truncated: true as const, cursor: page.at(-1)! } : { truncated: false as const }),
          }
        }
        finally {
          inFlight--
          events.push(`list-${callNo}:end`)
        }
      }),
      delete: vi.fn(async (batch: string | string[]) => {
        const callNo = ++deleteCallCount
        events.push(`delete-${callNo}:start`)
        inFlight++
        maxInFlight = Math.max(maxInFlight, inFlight)
        try {
          if (callNo === 1)
            await deleteGate1.promise
          for (const key of Array.isArray(batch) ? batch : [batch])
            stored.delete(key)
        }
        finally {
          inFlight--
          events.push(`delete-${callNo}:end`)
        }
      }),
    }

    const runPromise = deleteObjectsWithPrefixFast(
      makeContext({ ATTACHMENT_BUCKET: bucket, ENV_NAME: 'capgo_api-prod', S3_BUCKET: 'capgo' }),
      APP_PREFIX,
    )

    // Wait for list-1 to finish and both delete-1 and list-2 to start in parallel.
    await vi.waitFor(() => {
      expect(events).toContain('delete-1:start')
      expect(events).toContain('list-2:start')
    })
    // Proves list-2 started BEFORE delete-1 completed (true pipelining).
    expect(events).not.toContain('delete-1:end')
    expect(inFlight).toBe(2)

    // Release list-2 and delete-1; pages 2 and 3 run through to completion.
    listGate2.resolve()
    deleteGate1.resolve()

    const result = await runPromise
    expect(result).toEqual({ deleted: 2_500, failed: 0, done: true })
    expect(maxInFlight).toBe(2)
    expect(inFlight).toBe(0)
    expect(stored.size).toBe(0)
    expect(bucket.list).toHaveBeenCalledTimes(3)
    expect(bucket.delete).toHaveBeenCalledTimes(3)
    expect(mocks.deleteObjectsWithPrefix).not.toHaveBeenCalled()
  })

  it('returns done: true with 0 deletes for an empty prefix', async () => {
    const r2 = createFakeR2Bucket([`orgs/${ORG_ID}/apps/com.example.other/keep.zip`])

    const result = await deleteObjectsWithPrefixFast(
      makeContext({ ATTACHMENT_BUCKET: r2.bucket }),
      APP_PREFIX,
    )

    expect(result).toEqual({ deleted: 0, failed: 0, done: true })
    expect(r2.list).toHaveBeenCalledTimes(1)
    expect(r2.delete).not.toHaveBeenCalled()
  })

  it('chunks oversized R2 list pages into <= 1,000-key bucket.delete calls', async () => {
    const allKeys = Array.from({ length: 1_500 }, (_, i) => `${APP_PREFIX}file-${String(i).padStart(4, '0')}`)
    const del = vi.fn(async (_keys: string | string[]) => {})
    const list = vi.fn(async () => ({
      objects: allKeys.map(key => ({ key })),
      delimitedPrefixes: [],
      truncated: false as const,
    }))

    const result = await deleteObjectsWithPrefixFast(
      makeContext({ ATTACHMENT_BUCKET: { list, delete: del } }),
      APP_PREFIX,
    )

    expect(result).toEqual({ deleted: 1_500, failed: 0, done: true })
    expect(del).toHaveBeenCalledTimes(2)
    expect((del.mock.calls[0]![0] as string[])).toHaveLength(1_000)
    expect((del.mock.calls[1]![0] as string[])).toHaveLength(500)
  })

  it('stops at the deadline and reports done: false with remaining objects left for the next pass', async () => {
    const r2 = createFakeR2Bucket(
      Array.from({ length: 2_500 }, (_, i) => `${APP_PREFIX}${String(i).padStart(5, '0')}`),
    )
    let now = 1_000
    const dateNow = vi.spyOn(Date, 'now').mockImplementation(() => now)
    r2.delete.mockImplementation(async (keys: string | string[]) => {
      for (const key of Array.isArray(keys) ? keys : [keys])
        r2.stored.delete(key)
      now += 10_000
    })

    try {
      const result = await deleteObjectsWithPrefixFast(
        makeContext({ ATTACHMENT_BUCKET: r2.bucket }),
        APP_PREFIX,
        { deadline: 15_000 },
      )
      expect(result).toEqual({ deleted: 2_000, failed: 0, done: false })
      expect(r2.delete).toHaveBeenCalledTimes(2)
      expect(r2.stored.size).toBe(500)
    }
    finally {
      dateNow.mockRestore()
    }
  })

  it('respects budgetMs and skips R2 calls when budget is already exhausted', async () => {
    const r2 = createFakeR2Bucket([`${APP_PREFIX}a.zip`])

    const result = await deleteObjectsWithPrefixFast(
      makeContext({ ATTACHMENT_BUCKET: r2.bucket }),
      APP_PREFIX,
      { budgetMs: 0 },
    )

    expect(result).toEqual({ deleted: 0, failed: 0, done: false })
    expect(r2.list).not.toHaveBeenCalled()
    expect(r2.delete).not.toHaveBeenCalled()
  })

  it('skips starting delete when the deadline expires during the initial list', async () => {
    let now = 1_000
    const dateNow = vi.spyOn(Date, 'now').mockImplementation(() => now)
    const r2 = createFakeR2Bucket([`${APP_PREFIX}a.zip`])
    r2.list.mockImplementationOnce(async () => {
      now = 2_500
      return { objects: [{ key: `${APP_PREFIX}a.zip` }], delimitedPrefixes: [], truncated: false as const }
    })

    try {
      const result = await deleteObjectsWithPrefixFast(
        makeContext({ ATTACHMENT_BUCKET: r2.bucket }),
        APP_PREFIX,
        { deadline: 2_000 },
      )
      expect(result).toEqual({ deleted: 0, failed: 0, done: false })
      expect(r2.delete).not.toHaveBeenCalled()
    }
    finally {
      dateNow.mockRestore()
    }
  })

  it.each(['', '/', '///', '   '])('refuses empty or slash-only prefix %j before touching R2 or S3', async (badPrefix) => {
    const r2 = createFakeR2Bucket([`${APP_PREFIX}a.zip`])

    await expect(deleteObjectsWithPrefixFast(makeContext({ ATTACHMENT_BUCKET: r2.bucket }), badPrefix))
      .rejects.toThrow('non-empty prefix')
    await expect(deleteObjectsWithPrefixFast(makeContext(), badPrefix))
      .rejects.toThrow('non-empty prefix')
    expect(r2.list).not.toHaveBeenCalled()
    expect(r2.delete).not.toHaveBeenCalled()
    expect(mocks.deleteObjectsWithPrefix).not.toHaveBeenCalled()
  })

  it('handles R2 delete failure cleanly and settles any in-flight pipelined list before returning (DO safety)', async () => {
    const listGate2 = createDeferred<any>()
    let listSettled = false
    let listCalls = 0
    const bucket = {
      list: vi.fn(async () => {
        listCalls++
        if (listCalls === 1) {
          return {
            objects: Array.from({ length: 1_000 }, (_, i) => ({ key: `${APP_PREFIX}${i}` })),
            delimitedPrefixes: [],
            truncated: true as const,
            cursor: 'cursor-1',
          }
        }
        try {
          return await listGate2.promise
        }
        finally {
          listSettled = true
        }
      }),
      delete: vi.fn(async () => {
        throw new Error('r2 delete 503')
      }),
    }

    let resolved = false
    const resultPromise = deleteObjectsWithPrefixFast(
      makeContext({ ATTACHMENT_BUCKET: bucket }),
      APP_PREFIX,
    ).then((res) => {
      resolved = true
      return res
    })

    // Give microtasks a chance to run: delete failed, but list-2 is still pending so
    // deleteObjectsWithPrefixFast MUST wait for list-2 to settle (no hanging DO promise).
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(resolved).toBe(false)
    expect(listSettled).toBe(false)

    // Even if the in-flight list also rejects, no unhandled rejection occurs.
    listGate2.reject(new Error('secondary list error'))

    const result = await resultPromise
    expect(listSettled).toBe(true)
    expect(result).toEqual({ deleted: 0, failed: 1_000, done: false })
    expect(mocks.cloudlog).toHaveBeenCalledWith(expect.objectContaining({
      message: 'deleteObjectsWithPrefixFast R2 delete failed',
      prefix: APP_PREFIX,
      failed: 1_000,
    }))
  })

  it('continues deleting subsequent pages after a failed batch delete and returns done: false', async () => {
    const r2 = createFakeR2Bucket(
      Array.from({ length: 2_500 }, (_, i) => `${APP_PREFIX}page-${String(i).padStart(5, '0')}.zip`),
    )
    let deleteAttempt = 0
    r2.delete.mockImplementation(async (keys: string | string[]) => {
      deleteAttempt++
      if (deleteAttempt === 1)
        throw new Error('persistent page 1 error')
      for (const key of Array.isArray(keys) ? keys : [keys])
        r2.stored.delete(key)
    })

    const result = await deleteObjectsWithPrefixFast(
      makeContext({ ATTACHMENT_BUCKET: r2.bucket }),
      APP_PREFIX,
    )

    expect(result).toEqual({ deleted: 1_500, failed: 1_000, done: false })
    expect(r2.list).toHaveBeenCalledTimes(3)
    expect(r2.delete).toHaveBeenCalledTimes(3)
    expect(r2.stored.size).toBe(1_000)
    expect([...r2.stored][0]).toBe(`${APP_PREFIX}page-00000.zip`)
    expect([...r2.stored].at(-1)).toBe(`${APP_PREFIX}page-00999.zip`)
    expect(mocks.cloudlog).toHaveBeenCalledWith(expect.objectContaining({
      message: 'deleteObjectsWithPrefixFast R2 delete failed',
      prefix: APP_PREFIX,
      deleted: 0,
      failed: 1_000,
    }))
  })

  it('respects deadline after a failed batch delete instead of starting subsequent pages', async () => {
    const r2 = createFakeR2Bucket(
      Array.from({ length: 2_500 }, (_, i) => `${APP_PREFIX}${String(i).padStart(5, '0')}`),
    )
    let now = 1_000
    const dateNow = vi.spyOn(Date, 'now').mockImplementation(() => now)
    r2.delete.mockImplementation(async () => {
      now = 10_000
      throw new Error('r2 delete 503')
    })

    try {
      const result = await deleteObjectsWithPrefixFast(
        makeContext({ ATTACHMENT_BUCKET: r2.bucket }),
        APP_PREFIX,
        { deadline: 5_000 },
      )
      expect(result).toEqual({ deleted: 0, failed: 1_000, done: false })
      expect(r2.delete).toHaveBeenCalledTimes(1)
      expect(r2.stored.size).toBe(2_500)
    }
    finally {
      dateNow.mockRestore()
    }
  })

  it('continues remaining chunks within an oversized page when an earlier chunk fails', async () => {
    const allKeys = Array.from({ length: 1_500 }, (_, i) => `${APP_PREFIX}chunk-${String(i).padStart(4, '0')}`)
    let calls = 0
    const del = vi.fn(async () => {
      calls++
      if (calls === 1)
        throw new Error('chunk 1 failed')
    })
    const list = vi.fn(async () => ({
      objects: allKeys.map(key => ({ key })),
      delimitedPrefixes: [],
      truncated: false as const,
    }))

    const result = await deleteObjectsWithPrefixFast(
      makeContext({ ATTACHMENT_BUCKET: { list, delete: del } }),
      APP_PREFIX,
    )

    expect(result).toEqual({ deleted: 500, failed: 1_000, done: false })
    expect(del).toHaveBeenCalledTimes(2)
  })

  it('preserves deleted count and returns done: false when a pipelined list rejects', async () => {
    let listCalls = 0
    const bucket = {
      list: vi.fn(async () => {
        listCalls++
        if (listCalls === 1) {
          return {
            objects: [{ key: `${APP_PREFIX}a` }, { key: `${APP_PREFIX}b` }],
            delimitedPrefixes: [],
            truncated: true as const,
            cursor: 'cursor-1',
          }
        }
        throw new Error('r2 list 503')
      }),
      delete: vi.fn(async () => {}),
    }

    const result = await deleteObjectsWithPrefixFast(
      makeContext({ ATTACHMENT_BUCKET: bucket }),
      APP_PREFIX,
    )

    expect(result).toEqual({ deleted: 2, failed: 0, done: false })
    expect(mocks.cloudlog).toHaveBeenCalledWith(expect.objectContaining({
      message: 'deleteObjectsWithPrefixFast R2 list failed',
      prefix: APP_PREFIX,
      deleted: 2,
    }))
  })

  it('stops cleanly with done: false if R2 reports truncated without a cursor', async () => {
    const bucket = {
      list: vi.fn(async () => ({
        objects: [{ key: `${APP_PREFIX}a` }],
        delimitedPrefixes: [],
        truncated: true as const,
        cursor: undefined,
      })),
      delete: vi.fn(async () => {}),
    }

    const result = await deleteObjectsWithPrefixFast(
      makeContext({ ATTACHMENT_BUCKET: bucket }),
      APP_PREFIX,
    )

    expect(result).toEqual({ deleted: 1, failed: 0, done: false })
    expect(bucket.list).toHaveBeenCalledTimes(1)
  })

  it('falls back to s3.deleteObjectsWithPrefix when ATTACHMENT_BUCKET is absent or incomplete', async () => {
    mocks.deleteObjectsWithPrefix.mockResolvedValue({ deleted: 12, failed: 0, done: true })

    for (const env of [{}, { ATTACHMENT_BUCKET: null }, { ATTACHMENT_BUCKET: { list: vi.fn() } }]) {
      const ctx = makeContext(env)
      const result = await deleteObjectsWithPrefixFast(ctx, APP_PREFIX, { deadline: 99_999 })
      expect(result).toEqual({ deleted: 12, failed: 0, done: true })
      expect(mocks.deleteObjectsWithPrefix).toHaveBeenLastCalledWith(ctx, APP_PREFIX, { deadline: 99_999 })
    }
    expect(mocks.deleteObjectsWithPrefix).toHaveBeenCalledTimes(3)
  })

  it.each([
    ['capgo_api-preprod', 'capgo'],
    ['capgo_api-prod', 'custom-bucket'],
    ['capgo_api-local', 'capgo'],
    ['capgo_api-selfhost', 'capgo'],
    ['', 'capgo'],
    ['   ', 'capgo'],
    [undefined, 'custom-bucket'],
    ['capgo_api-prod', ''],
    ['capgo_api-prod', '   '],
    ['capgo_api-prod', undefined],
    ['capgo_api-selfhost', ''],
    ['', ''],
    [undefined, undefined],
  ])('falls back to s3.deleteObjectsWithPrefix when ENV_NAME=%j and S3_BUCKET=%j are missing or disagree', async (envName, bucketName) => {
    const r2 = createFakeR2Bucket([`${APP_PREFIX}wrong-bucket.zip`])
    mocks.deleteObjectsWithPrefix.mockResolvedValue({ deleted: 7, failed: 0, done: true })
    const ctx = makeContext({ ATTACHMENT_BUCKET: r2.bucket, ENV_NAME: envName, S3_BUCKET: bucketName })

    const result = await deleteObjectsWithPrefixFast(ctx, APP_PREFIX, { deadline: 50_000 })

    expect(result).toEqual({ deleted: 7, failed: 0, done: true })
    expect(r2.list).not.toHaveBeenCalled()
    expect(r2.delete).not.toHaveBeenCalled()
    expect(mocks.deleteObjectsWithPrefix).toHaveBeenCalledWith(ctx, APP_PREFIX, { deadline: 50_000 })
    expect(r2.stored.size).toBe(1)
  })

  it('wires direct ATTACHMENT_BUCKET deletion into on_app_delete cleanupDeletedAppResources', async () => {
    const r2 = createFakeR2Bucket([
      ...Array.from({ length: 1_200 }, (_, i) => `${APP_PREFIX}manifest/${String(i).padStart(4, '0')}`),
      `orgs/${ORG_ID}/apps/com.example.other/keep.zip`,
    ])
    const ctx = makeContext({
      ATTACHMENT_BUCKET: r2.bucket,
      ENV_NAME: 'capgo_api-prod',
      S3_BUCKET: 'capgo',
    })

    await cleanupDeletedAppResources(
      ctx,
      { app_id: APP_ID, owner_org: ORG_ID } as any,
      1,
      'claimed',
    )

    expect(mocks.deleteObjectsWithPrefix).not.toHaveBeenCalled()
    expect(r2.list).toHaveBeenCalledTimes(2)
    expect(r2.delete).toHaveBeenCalledTimes(2)
    expect([...r2.stored]).toEqual([`orgs/${ORG_ID}/apps/com.example.other/keep.zip`])
    const finishCall = mocks.pgQuery.mock.calls.find(([sql]) => String(sql).includes('finish_app_storage_cleanup_pass'))
    expect(finishCall?.[1]?.[3]).toBe(true)
  })
})
