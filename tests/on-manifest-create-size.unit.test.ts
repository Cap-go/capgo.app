import type { Context } from 'hono'
import type { PgClient } from '../backend/functions/_backend/utils/pg.ts'
import type { Database } from '../backend/functions/_backend/utils/supabase.types.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { onManifestCreateTestUtils, updateDeltaFileSize, updateDeltaFileSizesBatch } from '../backend/functions/_backend/triggers/on_manifest_create.ts'
import { __queueConsumerTestUtils__ } from '../backend/functions/_backend/triggers/queue_consumer.ts'
import * as pgModule from '../backend/functions/_backend/utils/pg.ts'
import { s3, s3TestUtils, type StorageSizeDiagnostics } from '../backend/functions/_backend/utils/s3.ts'
import { DRIZZLE_CONNECTION_SYMBOL, encodeMockQueryResult } from './support/reylo-mock-client.ts'

type DeltaFileRow = Database['public']['Tables']['delta_files']['Row']

function makeDeltaRecord(id: number | null, overrides: Partial<DeltaFileRow> = {}): DeltaFileRow {
  return {
    app_id: 'com.example.app',
    created_at: '2026-12-01T00:00:00Z',
    entry_key: `entry-${id ?? 'null'}`,
    file_hash: 'a'.repeat(64),
    file_name: `file-${id ?? 'null'}.js`,
    file_size: 0,
    id: id as number,
    path_key: `path-${id ?? 'null'}`,
    s3_path: `orgs/org-1/apps/com.example.app/delta/${'a'.repeat(64)}_file-${id ?? 'null'}.js`,
    ...overrides,
  } as DeltaFileRow
}

function makeQueueMeta(msgId: number, readCount = 1) {
  return {
    cfId: `cf-${msgId}`,
    queueMsgId: String(msgId),
    queueName: 'on_manifest_create',
    queueReadCount: String(readCount),
  }
}

function makeMockContext(options: {
  attachmentBucket?: { head: ReturnType<typeof vi.fn> } | Record<string, unknown>
  perMessageBudget?: number
} = {}): Context {
  const vars = new Map<string, unknown>([
    ['requestId', 'req-test'],
  ])
  if (options.perMessageBudget !== undefined)
    vars.set('manifestSizeLookupSubrequestBudgetPerMessage', options.perMessageBudget)

  const env: Record<string, unknown> = {
    S3_BUCKET: 'capgo',
    S3_ENDPOINT: 'https://r2.example.invalid',
  }
  if (options.attachmentBucket !== undefined)
    env.ATTACHMENT_BUCKET = options.attachmentBucket

  return {
    env,
    get: (key: string) => vars.get(key),
    set: (key: string, value: unknown) => vars.set(key, value),
    req: {
      header: () => undefined,
    },
    json: (body: unknown, status = 200) => new Response(JSON.stringify(body), {
      headers: { 'content-type': 'application/json' },
      status,
    }),
  } as unknown as Context
}

interface RecordedQuery {
  sql: string
  values?: unknown[]
}

function parsePgNumArray(value: unknown): number[] {
  if (Array.isArray(value))
    return value.map(Number)
  if (typeof value === 'string' && value.startsWith('{') && value.endsWith('}')) {
    const inner = value.slice(1, -1)
    return inner ? inner.split(',').map(part => Number(part.replaceAll('"', ''))) : []
  }
  return []
}

function makeMockDb(rowsById: Map<number, { id: number, file_size: number, s3_path: string | null }>, options: {
  failSelect?: Error
  failUpdate?: Error
} = {}) {
  const queries: RecordedQuery[] = []
  const deletedMsgIds: number[][] = []

  const runQuery = async (sql: string, values?: unknown[], queryOptions?: any) => {
    queries.push({ sql, values })
    if (sql.includes('UPDATE public.delta_files')) {
      if (options.failUpdate)
        throw options.failUpdate
      const ids = parsePgNumArray(values?.[0])
      const sizes = parsePgNumArray(values?.[1])
      for (let i = 0; i < ids.length; i++) {
        const existing = rowsById.get(ids[i]!)
        if (existing && existing.file_size === 0)
          existing.file_size = sizes[i]!
      }
      return encodeMockQueryResult({ rowCount: ids.length, rows: [] }, queryOptions)
    }
    if (sql.includes('FROM public.delta_files')) {
      if (options.failSelect)
        throw options.failSelect
      const ids = parsePgNumArray(values?.[0])
      const rows = ids
        .map(id => rowsById.get(id))
        .filter((row): row is { id: number, file_size: number, s3_path: string | null } => Boolean(row))
      return encodeMockQueryResult({ rows }, queryOptions, sql)
    }
    if (sql.includes('pgmq.delete')) {
      const msgIds = parsePgNumArray(values?.[1])
      deletedMsgIds.push(msgIds)
      return encodeMockQueryResult({ rows: msgIds.map(id => ({ delete: BigInt(id) })) }, queryOptions)
    }
    return encodeMockQueryResult({ rows: [] }, queryOptions)
  }

  const txClient = {
    [DRIZZLE_CONNECTION_SYMBOL]: true,
    isPooled: false,
    query: vi.fn(runQuery),
    release: vi.fn(),
  }

  const db = {
    [DRIZZLE_CONNECTION_SYMBOL]: true,
    isPooled: false,
    query: vi.fn(runQuery),
    connect: vi.fn(async () => txClient),
  }

  return {
    db: db as unknown as PgClient,
    deletedMsgIds,
    queries,
    txClient,
  }
}

function missingDiagnostics(): StorageSizeDiagnostics {
  return {
    bucket: 'capgo',
    candidateKeys: ['path/file.js'],
    candidates: [{
      fileId: 'path/file.js',
      finalSize: 0,
      head: { error: { status: 404, message: 'not found', name: 'Error', stack: undefined, cause: undefined }, size: 0, success: false },
      usedFallback: false,
    }],
    endpoint: 'https://example.invalid/',
    fileId: 'path/file.js',
    selectedCandidateKey: null,
    size: 0,
  }
}

function transientDiagnostics(): StorageSizeDiagnostics {
  return {
    bucket: 'capgo',
    candidateKeys: ['path/file.js'],
    candidates: [{
      fileId: 'path/file.js',
      finalSize: 0,
      head: { rawSize: 0, size: 0, success: true },
      range: { reason: 'missing_head_size', size: 0, status: 200, statusText: 'OK' },
      usedFallback: true,
    }],
    endpoint: 'https://example.invalid/',
    fileId: 'path/file.js',
    selectedCandidateKey: null,
    size: 0,
  }
}

describe('on_manifest_create size lookup', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.concurrent('retries R2 size reads a few times inside one queue attempt', () => {
    expect(onManifestCreateTestUtils.sizeRetryAttempts).toBe(4)
  })

  it.concurrent('treats definitive storage 404 as terminal missing object', () => {
    expect(s3TestUtils.isManifestStorageObjectDefinitelyMissing(missingDiagnostics())).toBe(true)
    expect(s3TestUtils.isManifestStorageObjectDefinitelyMissing({
      bucket: 'capgo',
      candidateKeys: ['path/file.js'],
      candidates: [{
        fileId: 'path/file.js',
        finalSize: 0,
        head: { error: { status: 503, message: 'unavailable', name: 'Error', stack: undefined, cause: undefined }, size: 0, success: false },
        range: { reason: 'head_error', size: 0, status: 404, statusText: 'Not Found' },
        usedFallback: true,
      }],
      endpoint: 'https://example.invalid/',
      fileId: 'path/file.js',
      selectedCandidateKey: null,
      size: 0,
    })).toBe(true)
    expect(s3TestUtils.isManifestStorageObjectDefinitelyMissing(transientDiagnostics())).toBe(false)
    expect(s3TestUtils.isManifestStorageObjectDefinitelyMissing({
      ...missingDiagnostics(),
      size: 12,
    })).toBe(false)
  })

  it.concurrent('acks only successful manifest queue messages inside a chunk', () => {
    const ok = new Response('ok', { status: 200 })
    const retry = new Response(JSON.stringify({ error: 'manifest_size_not_found' }), { status: 503 })
    const chunk = [
      { httpResponse: ok, msg_id: 1 },
      { httpResponse: retry, msg_id: 2 },
      { httpResponse: ok, msg_id: 3 },
    ]
    const { successful, failed } = __queueConsumerTestUtils__.partitionQueueResultsForAck(chunk)
    expect(successful.map(row => row.msg_id)).toEqual([1, 3])
    expect(failed.map(row => row.msg_id)).toEqual([2])
    expect(__queueConsumerTestUtils__.isSuccessfulQueueResult(chunk[0]!)).toBe(true)
    expect(__queueConsumerTestUtils__.isSuccessfulQueueResult(chunk[1]!)).toBe(false)
  })

  it('batches a 100-item chunk into 1 SELECT and 1 UPDATE on the shared DB handle using ATTACHMENT_BUCKET.head()', async () => {
    const rowsById = new Map<number, { id: number, file_size: number, s3_path: string | null }>()
    const items = Array.from({ length: 100 }, (_, i) => {
      const id = i + 1
      const s3Path = `orgs/org-1/apps/com.example.app/delta/${'b'.repeat(64)}_chunk-${id}.js`
      rowsById.set(id, { id, file_size: 0, s3_path: s3Path })
      return {
        queue: makeQueueMeta(id),
        record: makeDeltaRecord(id, { s3_path: s3Path }),
      }
    })

    const { db, queries } = makeMockDb(rowsById)
    const getPgClientSpy = vi.spyOn(pgModule, 'getPgClient')
    const s3Spy = vi.spyOn(s3, 'getSizeDiagnostics')

    const head = vi.fn(async (key: string) => {
      const match = /chunk-(\d+)\.js$/.exec(key)
      const id = match ? Number(match[1]) : 1
      return {
        size: 1000 + id,
        uploaded: new Date('2026-12-01T12:00:00Z'),
      }
    })
    const c = makeMockContext({ attachmentBucket: { head } })

    const outcomes = await updateDeltaFileSizesBatch(c, items, db, { sizeRetryDelayMs: 0 })

    expect(outcomes).toHaveLength(100)
    expect(outcomes.every(outcome => outcome.ok && outcome.response.status === 200)).toBe(true)
    // Shared DB handle: zero extra getPgClient calls, exactly 1 batched SELECT and 1 batched UPDATE.
    expect(getPgClientSpy).not.toHaveBeenCalled()
    expect(queries).toHaveLength(2)
    expect(queries[0]!.sql).toContain('WHERE delta_file.id = ANY($1::bigint[])')
    expect(parsePgNumArray(queries[0]!.values?.[0])).toHaveLength(100)
    expect(queries[1]!.sql).toContain('unnest(input.ids, input.sizes) AS v(id, file_size)')
    expect(queries[1]!.sql).toContain('WHERE df.id = v.id AND df.file_size = 0')
    expect(parsePgNumArray(queries[1]!.values?.[0])).toHaveLength(100)
    expect(parsePgNumArray(queries[1]!.values?.[1])).toHaveLength(100)

    // Direct R2 binding used, zero external S3 HTTP calls.
    expect(head).toHaveBeenCalledTimes(100)
    expect(s3Spy).not.toHaveBeenCalled()
    for (let id = 1; id <= 100; id++) {
      expect(rowsById.get(id)?.file_size).toBe(1000 + id)
    }
  })

  it('falls back to s3.getSizeDiagnostics when ATTACHMENT_BUCKET is unbound', async () => {
    const s3Path = `orgs/org-1/apps/com.example.app/delta/${'c'.repeat(64)}_fallback.js`
    const rowsById = new Map([[7, { id: 7, file_size: 0, s3_path: s3Path }]])
    const { db, queries } = makeMockDb(rowsById)
    const s3Spy = vi.spyOn(s3, 'getSizeDiagnostics').mockResolvedValue({
      bucket: 'capgo',
      candidateKeys: [s3Path],
      candidates: [{
        fileId: s3Path,
        finalSize: 4096,
        head: { rawSize: 4096, size: 4096, success: true },
        usedFallback: false,
      }],
      endpoint: 'https://r2.example.invalid',
      fileId: s3Path,
      selectedCandidateKey: s3Path,
      size: 4096,
    })

    const c = makeMockContext() // no ATTACHMENT_BUCKET binding
    const response = await updateDeltaFileSize(c, makeDeltaRecord(7, { s3_path: s3Path }), makeQueueMeta(7), db)

    expect(response.status).toBe(200)
    expect(s3Spy).toHaveBeenCalledTimes(1)
    expect(s3Spy).toHaveBeenCalledWith(c, s3Path)
    expect(queries).toHaveLength(2)
    expect(rowsById.get(7)?.file_size).toBe(4096)
  })

  it('handles mixed outcomes in one chunk without failing healthy siblings', async () => {
    const prefix = `orgs/org-1/apps/com.example.app/delta/${'d'.repeat(64)}_`
    const rowsById = new Map<number, { id: number, file_size: number, s3_path: string | null }>([
      [1, { id: 1, file_size: 512, s3_path: `${prefix}already-sized.js` }], // already sized -> 200 ack, no R2 head, no UPDATE
      [2, { id: 2, file_size: 0, s3_path: `${prefix}found.js` }], // found in R2 -> 200 ack, UPDATE
      [3, { id: 3, file_size: 0, s3_path: `${prefix}missing.js` }], // 404 missing -> 200 ack, no UPDATE
      [4, { id: 4, file_size: 0, s3_path: `${prefix}transient.js` }], // transient R2 error -> 503 retry, no UPDATE
      // id 5 is gone from DB -> 200 ack, no R2 head, no UPDATE
      [6, { id: 6, file_size: 0, s3_path: `${prefix}found.js` }], // duplicate s3_path -> reuses lookup, UPDATE
    ])

    const head = vi.fn(async (key: string) => {
      if (key.endsWith('found.js'))
        return { size: 2048, uploaded: new Date('2026-12-01T12:00:00Z') }
      if (key.endsWith('missing.js'))
        return null
      if (key.endsWith('transient.js'))
        throw Object.assign(new Error('R2 temporary outage'), { status: 503 })
      return null
    })

    const { db, queries } = makeMockDb(rowsById)
    const c = makeMockContext({ attachmentBucket: { head }, perMessageBudget: 8 })

    const items = [
      { queue: makeQueueMeta(101), record: makeDeltaRecord(1) }, // already sized
      { queue: makeQueueMeta(102), record: makeDeltaRecord(2) }, // found in R2
      { queue: makeQueueMeta(103), record: makeDeltaRecord(3) }, // 404 missing
      { queue: makeQueueMeta(104), record: makeDeltaRecord(4) }, // transient error
      { queue: makeQueueMeta(105), record: makeDeltaRecord(5) }, // gone from DB
      { queue: makeQueueMeta(106), record: makeDeltaRecord(6) }, // shares s3_path with id 2
      { queue: makeQueueMeta(107), record: makeDeltaRecord(null) }, // invalid missing id -> 400 no_s3_path
      { queue: makeQueueMeta(108), record: makeDeltaRecord(2) }, // duplicate id 2 in same chunk
    ]

    const outcomes = await updateDeltaFileSizesBatch(c, items, db, { sizeRetryDelayMs: 0 })

    // 1. Already sized -> 200
    expect(outcomes[0]!.ok).toBe(true)
    // 2. Found in R2 -> 200
    expect(outcomes[1]!.ok).toBe(true)
    // 3. Definitive 404 missing -> 200 (acked without file_size)
    expect(outcomes[2]!.ok).toBe(true)
    // 4. Transient R2 error -> 503 manifest_size_not_found (kept for queue retry)
    expect(outcomes[3]!.ok).toBe(false)
    const err3 = !outcomes[3]!.ok ? __queueConsumerTestUtils__.httpExceptionToQueueResponse(outcomes[3]!.error) : null
    expect(err3?.status).toBe(503)
    expect(await err3?.json()).toMatchObject({ error: 'manifest_size_not_found' })
    // 5. Gone from DB -> 200
    expect(outcomes[4]!.ok).toBe(true)
    // 6. Duplicate s3_path -> 200
    expect(outcomes[5]!.ok).toBe(true)
    // 7. Missing id -> 400 no_s3_path (did not poison the chunk's SELECT)
    expect(outcomes[6]!.ok).toBe(false)
    const err6 = !outcomes[6]!.ok ? __queueConsumerTestUtils__.httpExceptionToQueueResponse(outcomes[6]!.error) : null
    expect(err6?.status).toBe(400)
    expect(await err6?.json()).toMatchObject({ error: 'no_s3_path' })
    // 8. Duplicate id 2 -> 200
    expect(outcomes[7]!.ok).toBe(true)

    // Exactly 1 SELECT + 1 UPDATE (only ids 2 and 6, deduplicated).
    expect(queries).toHaveLength(2)
    expect(queries[1]!.values?.map(parsePgNumArray)).toEqual([[2, 6], [2048, 2048]])
    expect(rowsById.get(1)?.file_size).toBe(512)
    expect(rowsById.get(2)?.file_size).toBe(2048)
    expect(rowsById.get(3)?.file_size).toBe(0)
    expect(rowsById.get(4)?.file_size).toBe(0)
    expect(rowsById.get(6)?.file_size).toBe(2048)

    // Deduplicated found.js called once, missing.js called once (no retry on 404), transient.js retried up to budget (4 attempts).
    const calledKeys = head.mock.calls.map(call => call[0] as string)
    expect(calledKeys.filter(k => k.endsWith('found.js'))).toHaveLength(1)
    expect(calledKeys.filter(k => k.endsWith('missing.js'))).toHaveLength(1)
    expect(calledKeys.filter(k => k.endsWith('transient.js'))).toHaveLength(4)
  })

  it('processes an on_manifest_create chunk through queue_consumer with 1 SELECT, 1 UPDATE, and per-message checkpoint acks', async () => {
    const prefix = `orgs/org-1/apps/com.example.app/delta/${'e'.repeat(64)}_`
    const rowsById = new Map<number, { id: number, file_size: number, s3_path: string | null }>([
      [11, { id: 11, file_size: 0, s3_path: `${prefix}ok.js` }],
      [12, { id: 12, file_size: 900, s3_path: `${prefix}sized.js` }],
      [13, { id: 13, file_size: 0, s3_path: `${prefix}missing.js` }],
      [14, { id: 14, file_size: 0, s3_path: `${prefix}transient.js` }],
    ])
    const head = vi.fn(async (key: string) => {
      if (key.endsWith('ok.js'))
        return { size: 3072, uploaded: new Date('2026-12-01T12:00:00Z') }
      if (key.endsWith('missing.js'))
        return null
      throw Object.assign(new Error('R2 503'), { status: 503 })
    })

    const { db, deletedMsgIds, queries } = makeMockDb(rowsById)
    const getPgClientSpy = vi.spyOn(pgModule, 'getPgClient')
    // Per-message budget of 2 keeps the transient case to 1 attempt so the test runs instantaneously without fake timers.
    const c = makeMockContext({ attachmentBucket: { head }, perMessageBudget: 2 })

    const messages = [
      { msg_id: 1, read_ct: 1, message: { function_name: 'on_manifest_create', function_type: 'cloudflare' as const, payload: { type: 'INSERT', table: 'delta_files', record: makeDeltaRecord(11) } } },
      { msg_id: 2, read_ct: 1, message: { function_name: 'on_manifest_create', function_type: 'cloudflare' as const, payload: { type: 'INSERT', table: 'delta_files', record: makeDeltaRecord(12) } } },
      { msg_id: 3, read_ct: 1, message: { function_name: 'on_manifest_create', function_type: 'cloudflare' as const, payload: { type: 'INSERT', table: 'delta_files', record: makeDeltaRecord(13) } } },
      { msg_id: 4, read_ct: 1, message: { function_name: 'on_manifest_create', function_type: 'cloudflare' as const, payload: { type: 'INSERT', table: 'delta_files', record: makeDeltaRecord(14) } } },
      { msg_id: 5, read_ct: 1, message: { function_name: 'on_manifest_create', function_type: 'cloudflare' as const, payload: { type: 'INSERT', table: 'manifest', record: { id: 99 } } } },
      { msg_id: 6, read_ct: 1, message: { function_name: 'on_manifest_create', function_type: 'cloudflare' as const, payload: { type: 'UPDATE', table: 'apps', record: {} } } },
    ]

    // on_manifest_create runs in-process: the Queue DO dispatcher is never called.
    const dispatcher = async (): Promise<Response> => {
      throw new Error('on_manifest_create must not go through the Queue DO dispatcher')
    }
    const results = await __queueConsumerTestUtils__.processQueueMessageChunks(c, db, 'on_manifest_create', messages, 100, dispatcher)

    expect(getPgClientSpy).not.toHaveBeenCalled()
    expect(results.map(r => [r.msg_id, r.httpResponse.status])).toEqual([
      [1, 200],
      [2, 200],
      [3, 200],
      [4, 503],
      [5, 200],
      [6, 400],
    ])
    expect(results[3]!.errorDetails.errorCode).toBe('manifest_size_not_found')
    expect(results[5]!.errorDetails.errorCode).toBe('invalid_manifest_queue_payload')

    // Only successful messages (1, 2, 3, 5) are checkpoint-deleted from pgmq; 4 and 6 remain for retry/alerting.
    expect(deletedMsgIds).toEqual([[1, 2, 3, 5]])

    // Delta table touched by exactly 1 SELECT + 1 UPDATE (only id 11).
    const deltaQueries = queries.filter(q => q.sql.includes('delta_files'))
    expect(deltaQueries).toHaveLength(2)
    expect(rowsById.get(11)?.file_size).toBe(3072)
  })

  it('keeps already-resolved siblings successful if the batched UPDATE fails', async () => {
    const prefix = `orgs/org-1/apps/com.example.app/delta/${'f'.repeat(64)}_`
    const rowsById = new Map<number, { id: number, file_size: number, s3_path: string | null }>([
      [21, { id: 21, file_size: 128, s3_path: `${prefix}already-sized.js` }],
      [22, { id: 22, file_size: 0, s3_path: `${prefix}needs-update.js` }],
      [23, { id: 23, file_size: 0, s3_path: `${prefix}missing.js` }],
    ])
    const head = vi.fn(async (key: string) => key.endsWith('needs-update.js') ? { size: 777, uploaded: new Date() } : null)
    const { db } = makeMockDb(rowsById, { failUpdate: new Error('non-transient permission error') })
    const c = makeMockContext({ attachmentBucket: { head } })

    const outcomes = await updateDeltaFileSizesBatch(c, [
      { queue: makeQueueMeta(21), record: makeDeltaRecord(21) },
      { queue: makeQueueMeta(22), record: makeDeltaRecord(22) },
      { queue: makeQueueMeta(23), record: makeDeltaRecord(23) },
    ], db, { sizeRetryDelayMs: 0 })

    expect(outcomes[0]!.ok).toBe(true) // already sized stays 200
    expect(outcomes[1]!.ok).toBe(false) // pending DB write fails
    expect(outcomes[2]!.ok).toBe(true) // 404 missing stays 200
  })

  it('rejects out-of-range bigint string ids without failing valid siblings and locks updates in entry_key order', async () => {
    const prefix = `orgs/org-1/apps/com.example.app/delta/${'d'.repeat(64)}_`
    const rowsById = new Map<number, { id: number, file_size: number, s3_path: string | null }>([
      [31, { id: 31, file_size: 0, s3_path: `${prefix}valid.js` }],
    ])
    const head = vi.fn(async () => ({ size: 512, uploaded: new Date() }))
    const { db, queries } = makeMockDb(rowsById)
    const c = makeMockContext({ attachmentBucket: { head } })

    const outcomes = await updateDeltaFileSizesBatch(c, [
      { queue: makeQueueMeta(1), record: makeDeltaRecord(31) },
      { queue: makeQueueMeta(2), record: makeDeltaRecord(null, { id: '9223372036854775808' as unknown as number }) },
      { queue: makeQueueMeta(3), record: makeDeltaRecord(null, { id: '99999999999999999999999999' as unknown as number }) },
    ], db, { sizeRetryDelayMs: 0 })

    expect(outcomes[0]!.ok).toBe(true)
    expect(outcomes[1]!.ok).toBe(false)
    expect(outcomes[2]!.ok).toBe(false)
    expect(rowsById.get(31)?.file_size).toBe(512)

    const selectQuery = queries.find(q => !q.sql.includes('UPDATE public.delta_files') && q.sql.includes('FROM public.delta_files'))
    expect(selectQuery?.values?.map(parsePgNumArray)).toEqual([[31]])

    const updateQuery = queries.find(q => q.sql.includes('UPDATE public.delta_files'))
    expect(updateQuery?.sql).toContain('ORDER BY df.entry_key')
    expect(updateQuery?.sql).toContain('FOR NO KEY UPDATE')
  })

  it('bounds concurrent R2 head() calls without holding slots during retry backoff sleeps', async () => {
    const prefix = `orgs/org-1/apps/com.example.app/delta/${'c'.repeat(64)}_`
    const count = 18
    const rowsById = new Map<number, { id: number, file_size: number, s3_path: string | null }>()
    const items = []
    for (let i = 1; i <= count; i++) {
      const s3Path = `${prefix}retry-${i}.js`
      rowsById.set(i, { id: i, file_size: 0, s3_path: s3Path })
      items.push({ queue: makeQueueMeta(i), record: makeDeltaRecord(i, { s3_path: s3Path }) })
    }

    // Hold every head() open until the test settles it, and fake timers so a backoff only
    // ends when the test advances the clock. Nothing here depends on wall-clock time.
    const inFlight: Array<{ key: string, settle: () => void }> = []
    const attemptsByKey = new Map<string, number>()
    const head = vi.fn((key: string) => new Promise((resolve, reject) => {
      const attempt = (attemptsByKey.get(key) ?? 0) + 1
      attemptsByKey.set(key, attempt)
      inFlight.push({
        key,
        settle: () => attempt === 1
          ? reject(Object.assign(new Error('transient R2 503'), { status: 503 }))
          : resolve({ size: 2048, uploaded: new Date() }),
      })
    }))
    const settleInFlight = async () => {
      const keys = inFlight.map(({ key }) => key)
      for (const { settle } of inFlight.splice(0))
        settle()
      // Flush promise callbacks without moving the clock, so no backoff can finish.
      await vi.advanceTimersByTimeAsync(0)
      return keys
    }

    vi.useFakeTimers()
    try {
      const { db } = makeMockDb(rowsById)
      const c = makeMockContext({ attachmentBucket: { head } })
      const batch = updateDeltaFileSizesBatch(c, items, db, { sizeLookupConcurrency: 6, sizeRetryDelayMs: 40 })
      await vi.advanceTimersByTimeAsync(0)

      // With the clock stopped, all 18 first attempts must start in waves of 6. If a backoff
      // kept its slot, the second wave could not start while the first is still sleeping.
      const firstAttempts: string[] = []
      for (let wave = 1; wave <= 3; wave++) {
        expect(inFlight).toHaveLength(6)
        firstAttempts.push(...await settleInFlight())
      }
      expect(new Set(firstAttempts).size).toBe(count)
      expect(inFlight).toHaveLength(0)
      expect(head).toHaveBeenCalledTimes(count)

      // Once every backoff (40ms plus up to 10% jitter) is over, the retries share the same bound.
      await vi.advanceTimersByTimeAsync(50)
      for (let wave = 1; wave <= 3; wave++) {
        expect(inFlight).toHaveLength(6)
        await settleInFlight()
      }
      expect(inFlight).toHaveLength(0)

      const outcomes = await batch
      expect(outcomes).toHaveLength(count)
      expect(outcomes.every(outcome => outcome.ok)).toBe(true)
      expect(head).toHaveBeenCalledTimes(count * 2)
    }
    finally {
      vi.useRealTimers()
    }
  })

  function makeSizedBatch(count: number, prefix: string) {
    const rowsById = new Map<number, { id: number, file_size: number, s3_path: string | null }>()
    const items = Array.from({ length: count }, (_, i) => {
      const id = i + 1
      const s3Path = `${prefix}file-${id}.js`
      rowsById.set(id, { id, file_size: 0, s3_path: s3Path })
      return {
        queue: makeQueueMeta(id),
        record: makeDeltaRecord(id, { s3_path: s3Path }),
      }
    })
    return { items, rowsById }
  }

  function makeListedBucket(objects: Map<string, number>, options: {
    dropList?: boolean
    truncateAfter?: number
  } = {}) {
    const head = vi.fn(async (key: string) => {
      const size = objects.get(key)
      return size ? { size, uploaded: new Date('2026-12-01T12:00:00Z') } : null
    })
    const list = vi.fn(async ({ prefix, limit = 1000, cursor }: { prefix?: string, limit?: number, cursor?: string }) => {
      if (options.dropList)
        throw Object.assign(new Error('list dropped'), { status: 503 })
      const keys = [...objects.keys()].filter(key => !prefix || key.startsWith(prefix)).sort()
      const start = cursor ? Number(cursor) : 0
      const pageLimit = options.truncateAfter ?? limit
      const page = keys.slice(start, start + pageLimit)
      const next = start + page.length
      const truncated = next < keys.length
      return {
        objects: page.map(key => ({ key, size: objects.get(key)!, uploaded: new Date('2026-12-01T12:00:00Z') })),
        truncated,
        cursor: truncated ? String(next) : undefined,
      }
    })
    return { head, list }
  }

  it('lists a shared delta prefix instead of HEAD-per-key when a batch has many unsized paths', async () => {
    const prefix = `orgs/org-1/apps/com.example.app/delta/`
    const { items, rowsById } = makeSizedBatch(50, prefix)
    const objects = new Map([...rowsById.values()].map(row => [row.s3_path!, 2000 + row.id]))
    const { head, list } = makeListedBucket(objects)
    const { db } = makeMockDb(rowsById)
    const c = makeMockContext({ attachmentBucket: { head, list } })

    const outcomes = await updateDeltaFileSizesBatch(c, items, db, { sizeRetryDelayMs: 0 })

    expect(outcomes.every(outcome => outcome.ok)).toBe(true)
    expect(list).toHaveBeenCalled()
    expect(head).not.toHaveBeenCalled()
    expect(rowsById.get(1)?.file_size).toBe(2001)
    expect(rowsById.get(50)?.file_size).toBe(2050)
  })

  it('stops listing a history-heavy prefix once pages would cost more than the HEADs they replace', async () => {
    const prefix = `orgs/org-1/apps/com.example.app/delta/`
    const count = onManifestCreateTestUtils.r2SizeListMinKeys
    const { items, rowsById } = makeSizedBatch(count, prefix)
    const objects = new Map<string, number>()
    // 50,000 historical objects sort before every requested key.
    for (let i = 0; i < 50_000; i++)
      objects.set(`${prefix}a-old-${String(i).padStart(6, '0')}.js`, 10)
    for (const row of rowsById.values())
      objects.set(row.s3_path!, 4000 + row.id)
    const { head, list } = makeListedBucket(objects)
    const { db } = makeMockDb(rowsById)
    const c = makeMockContext({ attachmentBucket: { head, list } })

    const outcomes = await updateDeltaFileSizesBatch(c, items, db, { sizeRetryDelayMs: 0 })

    expect(outcomes.every(outcome => outcome.ok)).toBe(true)
    expect(list.mock.calls.length).toBeLessThanOrEqual(Math.ceil(count / 6))
    expect(head).toHaveBeenCalledTimes(count)
    expect(rowsById.get(1)?.file_size).toBe(4001)
  })

  it('keeps HEAD for small batches even when ATTACHMENT_BUCKET.list is available', async () => {
    const prefix = `orgs/org-1/apps/com.example.app/delta/`
    const count = onManifestCreateTestUtils.r2SizeListMinKeys - 1
    const { items, rowsById } = makeSizedBatch(count, prefix)
    const objects = new Map([...rowsById.values()].map(row => [row.s3_path!, 3000 + row.id]))
    const { head, list } = makeListedBucket(objects)
    const { db } = makeMockDb(rowsById)
    const c = makeMockContext({ attachmentBucket: { head, list } })

    const outcomes = await updateDeltaFileSizesBatch(c, items, db, { sizeRetryDelayMs: 0 })

    expect(outcomes.every(outcome => outcome.ok)).toBe(true)
    expect(list).not.toHaveBeenCalled()
    expect(head).toHaveBeenCalledTimes(count)
  })

  it('falls back to HEAD when a listed prefix misses a key, including encoded candidate keys', async () => {
    const prefix = `orgs/org-1/apps/com.example.app/delta/`
    const { items, rowsById } = makeSizedBatch(16, prefix)
    const encodedPath = `${prefix}${'a'.repeat(64)}_%2Ehtaccess`
    rowsById.set(16, { id: 16, file_size: 0, s3_path: `${prefix}${'a'.repeat(64)}_.htaccess` })
    items[15] = {
      queue: makeQueueMeta(16),
      record: makeDeltaRecord(16, { s3_path: `${prefix}${'a'.repeat(64)}_.htaccess` }),
    }
    const objects = new Map<string, number>()
    for (const row of rowsById.values()) {
      if (row.id === 16)
        objects.set(encodedPath, 4096)
      else
        objects.set(row.s3_path!, 2000 + row.id)
    }
    const { head, list } = makeListedBucket(objects)
    const { db } = makeMockDb(rowsById)
    const c = makeMockContext({ attachmentBucket: { head, list } })

    const outcomes = await updateDeltaFileSizesBatch(c, items, db, { sizeRetryDelayMs: 0 })

    expect(outcomes.every(outcome => outcome.ok)).toBe(true)
    expect(list).toHaveBeenCalled()
    expect(head.mock.calls.map(call => call[0])).toContain(`${prefix}${'a'.repeat(64)}_.htaccess`)
    expect(head.mock.calls.map(call => call[0])).toContain(encodedPath)
    expect(rowsById.get(16)?.file_size).toBe(4096)
  })

  it('HEADs leftover keys when listing is truncated without a continuation cursor', async () => {
    const prefix = `orgs/org-1/apps/com.example.app/delta/`
    const { items, rowsById } = makeSizedBatch(20, prefix)
    const objects = new Map([...rowsById.values()].map(row => [row.s3_path!, 4000 + row.id]))
    const head = vi.fn(async (key: string) => {
      const size = objects.get(key)
      return size ? { size, uploaded: new Date('2026-12-01T12:00:00Z') } : null
    })
    const list = vi.fn(async () => ({
      objects: [...objects.entries()].slice(0, 5).map(([key, size]) => ({
        key,
        size,
        uploaded: new Date('2026-12-01T12:00:00Z'),
      })),
      truncated: true,
    }))
    const { db } = makeMockDb(rowsById)
    const c = makeMockContext({ attachmentBucket: { head, list } })

    const outcomes = await updateDeltaFileSizesBatch(c, items, db, { sizeRetryDelayMs: 0 })

    expect(outcomes.every(outcome => outcome.ok)).toBe(true)
    expect(list).toHaveBeenCalledTimes(1)
    expect(head).toHaveBeenCalledTimes(15)
    expect([...rowsById.values()].every(row => row.file_size > 0)).toBe(true)
  })

  it('falls back to HEAD when ATTACHMENT_BUCKET.list throws', async () => {
    const prefix = `orgs/org-1/apps/com.example.app/delta/`
    const { items, rowsById } = makeSizedBatch(50, prefix)
    const objects = new Map([...rowsById.values()].map(row => [row.s3_path!, 5000 + row.id]))
    const { head, list } = makeListedBucket(objects, { dropList: true })
    const { db } = makeMockDb(rowsById)
    const c = makeMockContext({ attachmentBucket: { head, list } })

    const outcomes = await updateDeltaFileSizesBatch(c, items, db, { sizeRetryDelayMs: 0 })

    expect(outcomes.every(outcome => outcome.ok)).toBe(true)
    expect(list).toHaveBeenCalled()
    expect(head).toHaveBeenCalledTimes(50)
    expect(rowsById.get(50)?.file_size).toBe(5050)
  })

  it('preserves missing-object ack and size=0 retry after a prefix list', async () => {
    const prefix = `orgs/org-1/apps/com.example.app/delta/`
    const { items, rowsById } = makeSizedBatch(16, prefix)
    const objects = new Map<string, number>()
    for (const row of rowsById.values()) {
      if (row.id === 15)
        continue
      objects.set(row.s3_path!, row.id === 16 ? 0 : 2000 + row.id)
    }
    const { head, list } = makeListedBucket(objects)
    head.mockImplementation(async (key: string) => {
      if (key.endsWith('file-15.js'))
        return null
      if (key.endsWith('file-16.js'))
        return { size: 0, uploaded: new Date('2026-12-01T12:00:00Z') }
      const size = objects.get(key)
      return size ? { size, uploaded: new Date('2026-12-01T12:00:00Z') } : null
    })
    const { db } = makeMockDb(rowsById)
    const c = makeMockContext({ attachmentBucket: { head, list }, perMessageBudget: 8 })

    const outcomes = await updateDeltaFileSizesBatch(c, items, db, { sizeRetryDelayMs: 0 })

    expect(outcomes[14]!.ok).toBe(true)
    expect(rowsById.get(15)?.file_size).toBe(0)
    expect(outcomes[15]!.ok).toBe(false)
    const err = !outcomes[15]!.ok ? __queueConsumerTestUtils__.httpExceptionToQueueResponse(outcomes[15]!.error) : null
    expect(err?.status).toBe(503)
    expect(await err?.json()).toMatchObject({ error: 'manifest_size_not_found' })
    expect(rowsById.get(16)?.file_size).toBe(0)
    expect(rowsById.get(1)?.file_size).toBe(2001)
  })
})
