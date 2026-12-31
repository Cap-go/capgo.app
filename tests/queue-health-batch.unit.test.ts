import type { QueueHealthThresholds, RegisteredQueue } from '../backend/functions/_backend/public/queue_health.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

const mockGetPgClient = vi.hoisted(() => vi.fn())
const mockCloseClient = vi.hoisted(() => vi.fn(async () => {}))
const mockValidateAccess = vi.hoisted(() => vi.fn(async () => {}))

vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({
  getPgClient: mockGetPgClient,
  closeClient: mockCloseClient,
  logPgError: vi.fn(),
}))

vi.mock('../backend/functions/_backend/utils/platform_admin_access.ts', () => ({
  validatePlatformAdminOrApiSecret: mockValidateAccess,
}))

import {
  app,
  ARCHIVE_RECENT_WINDOW_SECONDS,
  ARCHIVE_STALE_SECONDS,
  buildBatchedArchiveMetricsQuery,
  buildBatchedQueueMetricsQuery,
  DEFAULT_ARCHIVE_RECENT_THRESHOLD,
  DEFAULT_NEVER_READ_STALE_SECONDS,
  DEFAULT_QUEUE_DEPTH_THRESHOLD,
  fetchAllQueueMetrics,
  fetchQueueMetrics,
  MIN_NEVER_READ_STALE_SECONDS,
  NEVER_READ_INTERVAL_MULTIPLIER,
  STUCK_READ_CT_THRESHOLD,
} from '../backend/functions/_backend/public/queue_health.ts'

const thresholds: QueueHealthThresholds = {
  stuck_read_ct: STUCK_READ_CT_THRESHOLD,
  archive_stale_seconds: ARCHIVE_STALE_SECONDS,
  archive_recent_window_seconds: ARCHIVE_RECENT_WINDOW_SECONDS,
  archive_recent_threshold: DEFAULT_ARCHIVE_RECENT_THRESHOLD,
  queue_depth_threshold: DEFAULT_QUEUE_DEPTH_THRESHOLD,
  default_never_read_stale_seconds: DEFAULT_NEVER_READ_STALE_SECONDS,
  min_never_read_stale_seconds: MIN_NEVER_READ_STALE_SECONDS,
  never_read_interval_multiplier: NEVER_READ_INTERVAL_MULTIPLIER,
}

function makeQueueList(count: number): RegisteredQueue[] {
  return Array.from({ length: count }, (_, idx) => ({
    queue_name: `queue_${String(idx + 1).padStart(2, '0')}`,
    queue_table_exists: true,
    archive_table_exists: true,
  }))
}

describe('queue_health batched queries', () => {
  afterEach(() => {
    vi.clearAllMocks()
  })

  it('batches 35 queues into 2 metric queries (4 total HTTP queries vs 107) with exact per-queue metric parity', async () => {
    const queues = makeQueueList(35)
    const intervalMap = new Map<string, number>([
      ['queue_01', 10], // resolves to 300s min
      ['queue_02', 600], // resolves to 1800s
      ['queue_03', 7200], // resolves to 21600s
    ])

    const expectedQueueRows = new Map(
      queues.map((q, idx) => [
        q.queue_name,
        {
          queue_name: q.queue_name,
          queue_count: String(idx * 10),
          never_read_count: String(idx % 4),
          never_read_stale_count: idx === 5 ? '2' : '0',
          stuck_count: idx === 10 ? '1' : '0',
          max_read_ct: idx === 10 ? '6' : idx === 0 ? null : '2',
          oldest_message_age_seconds: idx === 0 ? null : String(idx * 12.5),
        },
      ]),
    )
    const expectedArchiveRows = new Map(
      queues.map((q, idx) => [
        q.queue_name,
        {
          queue_name: q.queue_name,
          archive_count: String(idx * 3),
          archive_stale_count: idx === 15 ? '4' : '0',
          archive_recent_count: String(idx),
          oldest_archive_age_seconds: idx === 0 ? null : String(idx * 100),
        },
      ]),
    )

    // 1) Verify fetchAllQueueMetrics executes only 2 queries and matches per-queue fetchQueueMetrics 100%.
    const batchQueryFn = vi.fn(async (sql: string) => {
      if (sql.includes('FROM pgmq.q_'))
        return { rows: [...expectedQueueRows.values()] }
      if (sql.includes('FROM pgmq.a_'))
        return { rows: [...expectedArchiveRows.values()] }
      throw new Error(`Unexpected SQL: ${sql}`)
    })
    const batchClient = mockPgClient(batchQueryFn)
    const batchedMetrics = await fetchAllQueueMetrics(batchClient as never, queues, intervalMap, thresholds)

    expect(batchQueryFn).toHaveBeenCalledTimes(2)
    expect(batchedMetrics).toHaveLength(35)

    // Compare every single queue against the per-queue fetchQueueMetrics implementation.
    const perQueueQueryFn = vi.fn(async (sql: string, values?: readonly unknown[]) => {
      if (sql.includes('to_regclass($1)'))
        return { rows: [{ queue_table_exists: true, archive_table_exists: true }] }
      const qMatch = sql.match(/FROM pgmq\.q_([a-z_]\w*)/i)
      if (qMatch)
        return { rows: [expectedQueueRows.get(qMatch[1])!] }
      const aMatch = sql.match(/FROM pgmq\.a_([a-z_]\w*)/i)
      if (aMatch)
        return { rows: [expectedArchiveRows.get(aMatch[1])!] }
      throw new Error(`Unexpected SQL: ${sql} (${JSON.stringify(values)})`)
    })
    const perQueueClient = mockPgClient(perQueueQueryFn)
    const perQueueMetrics = await Promise.all(
      queues.map(q => fetchQueueMetrics(perQueueClient as never, q.queue_name, intervalMap.get(q.queue_name) ?? null, thresholds)),
    )

    expect(perQueueQueryFn).toHaveBeenCalledTimes(35 * 3) // 105 queries before batching
    expect(batchedMetrics).toEqual(perQueueMetrics)

    // 2) Verify full HTTP GET / handler runs 4 total DB queries (down from 3*35 + 2 = 107).
    const httpQueryFn = vi.fn(async (sql: string) => {
      if (sql.includes('pgmq.list_queues()'))
        return { rows: queues.map(q => ({ ...q })) }
      if (sql.includes('FROM public.cron_tasks')) {
        return {
          rows: [
            { task_type: 'function_queue', target: '["queue_01"]', second_interval: 10, minute_interval: null, hour_interval: null, run_at_hour: null, run_on_dow: null, run_on_day: null },
            { task_type: 'function_queue', target: '["queue_02"]', second_interval: null, minute_interval: 10, hour_interval: null, run_at_hour: null, run_on_dow: null, run_on_day: null },
            { task_type: 'function_queue', target: '["queue_03"]', second_interval: null, minute_interval: null, hour_interval: 2, run_at_hour: null, run_on_dow: null, run_on_day: null },
          ],
        }
      }
      if (sql.includes('FROM pgmq.q_'))
        return { rows: [...expectedQueueRows.values()] }
      if (sql.includes('FROM pgmq.a_'))
        return { rows: [...expectedArchiveRows.values()] }
      throw new Error(`Unexpected SQL: ${sql}`)
    })
    mockGetPgClient.mockResolvedValueOnce(mockPgClient(httpQueryFn))

    const res = await app.request('http://localhost/')
    expect(res.status).toBe(503) // 3 unhealthy queues (idx 5, 10, 15)
    expect(httpQueryFn).toHaveBeenCalledTimes(4)

    const body = await res.json() as Record<string, any>
    expect(body.status).toBe('ko')
    expect(body.no_queues_registered).toBe(false)
    expect(body.queue_count).toBe(35)
    expect(body.healthy_count).toBe(32)
    expect(body.unhealthy_count).toBe(3)
    expect(body.total_never_read_stale_count).toBe(2)
    expect(body.total_stuck_count).toBe(1)
    expect(body.total_archive_stale_count).toBe(4)
    expect(body.thresholds.stuck_read_ct).toBe(5)
    expect(body.queues).toHaveLength(35)
    expect(body.queues[0].never_read_stale_seconds).toBe(300)
    expect(body.queues[1].never_read_stale_seconds).toBe(1800)
    expect(body.queues[2].never_read_stale_seconds).toBe(21600)
    expect(body.queues[3].never_read_stale_seconds).toBe(3600)
  })

  it('deduplicates per-queue neverReadStaleSeconds params and binds STUCK_READ_CT_THRESHOLD=5 as $1', () => {
    const built = buildBatchedQueueMetricsQuery(
      [
        { queueName: 'q_fast', neverReadStaleSeconds: 300 },
        { queueName: 'q_default', neverReadStaleSeconds: 3600 },
        { queueName: 'q_fast_2', neverReadStaleSeconds: 300 },
        { queueName: 'q_slow', neverReadStaleSeconds: 21600 },
      ],
      STUCK_READ_CT_THRESHOLD,
    )
    expect(built).not.toBeNull()
    expect(built!.values).toEqual([5, '300', '3600', '21600'])
    expect(built!.text).toContain('FROM pgmq.q_q_fast')
    expect(built!.text).toContain('FROM pgmq.q_q_default')
    expect(built!.text).toContain('FROM pgmq.q_q_fast_2')
    expect(built!.text).toContain('FROM pgmq.q_q_slow')
    expect(built!.text).toContain('WHERE read_ct > $1')
    expect(built!.text.match(/UNION ALL/g)).toHaveLength(3)
  })

  it('handles 0 queues without issuing metric or cron queries', async () => {
    const queryFn = vi.fn(async (sql: string) => {
      if (sql.includes('pgmq.list_queues()'))
        return { rows: [] }
      throw new Error(`Unexpected SQL: ${sql}`)
    })
    mockGetPgClient.mockResolvedValueOnce(mockPgClient(queryFn))

    const res = await app.request('http://localhost/')
    expect(res.status).toBe(200)
    expect(queryFn).toHaveBeenCalledTimes(1)

    const body = await res.json() as Record<string, any>
    expect(body.status).toBe('ok')
    expect(body.no_queues_registered).toBe(true)
    expect(body.queue_count).toBe(0)
    expect(body.queues).toEqual([])
  })

  it('handles missing q_* and missing a_* tables cleanly without querying nonexistent tables', async () => {
    const queues: RegisteredQueue[] = [
      { queue_name: 'only_q', queue_table_exists: true, archive_table_exists: false },
      { queue_name: 'only_a', queue_table_exists: false, archive_table_exists: true },
      { queue_name: 'neither', queue_table_exists: false, archive_table_exists: false },
    ]
    const executedSql: string[] = []
    const client = mockPgClient(async (sql: string) => {
      executedSql.push(sql)
      if (sql.includes('FROM pgmq.q_')) {
        return {
          rows: [{
            queue_name: 'only_q',
            queue_count: '7',
            never_read_count: '1',
            never_read_stale_count: '0',
            stuck_count: '0',
            max_read_ct: '2',
            oldest_message_age_seconds: '42',
          }],
        }
      }
      if (sql.includes('FROM pgmq.a_')) {
        return {
          rows: [{
            queue_name: 'only_a',
            archive_count: '0',
            archive_stale_count: '0',
            archive_recent_count: '0',
            oldest_archive_age_seconds: null,
          }],
        }
      }
      throw new Error(`Unexpected SQL: ${sql}`)
    })

    const metrics = await fetchAllQueueMetrics(client as never, queues, new Map(), thresholds)
    expect(executedSql).toHaveLength(2)
    expect(executedSql[0]).toContain('FROM pgmq.q_only_q')
    expect(executedSql[0]).not.toContain('only_a')
    expect(executedSql[0]).not.toContain('neither')
    expect(executedSql[1]).toContain('FROM pgmq.a_only_a')
    expect(executedSql[1]).not.toContain('only_q')
    expect(executedSql[1]).not.toContain('neither')

    expect(metrics[0]).toMatchObject({
      queue_name: 'only_q',
      queue_table_exists: true,
      archive_table_exists: false,
      queue_count: 7,
      archive_count: 0,
      oldest_archive_age_seconds: null,
    })
    expect(metrics[1]).toMatchObject({
      queue_name: 'only_a',
      queue_table_exists: false,
      archive_table_exists: true,
      queue_count: 0,
      max_read_ct: null,
      oldest_message_age_seconds: null,
      archive_count: 0,
      oldest_archive_age_seconds: null,
    })
    expect(metrics[2]).toMatchObject({
      queue_name: 'neither',
      queue_table_exists: false,
      archive_table_exists: false,
      queue_count: 0,
      archive_count: 0,
    })
  })

  it('skips batched query completely when no tables of that kind exist', async () => {
    const queues: RegisteredQueue[] = [
      { queue_name: 'missing_both', queue_table_exists: false, archive_table_exists: false },
    ]
    const queryFn = vi.fn()
    const client = mockPgClient(queryFn)

    const metrics = await fetchAllQueueMetrics(client as never, queues, new Map(), thresholds)
    expect(queryFn).not.toHaveBeenCalled()
    expect(metrics).toHaveLength(1)
    expect(metrics[0].queue_table_exists).toBe(false)
    expect(metrics[0].archive_table_exists).toBe(false)
  })

  it('rejects unsafe queue names and invalid numeric inputs before SQL interpolation', async () => {
    expect(() => buildBatchedQueueMetricsQuery([{ queueName: 'bad; DROP TABLE users', neverReadStaleSeconds: 300 }], 5))
      .toThrow(/Invalid queue name/)
    expect(() => buildBatchedQueueMetricsQuery([{ queueName: 'a-b', neverReadStaleSeconds: 300 }], 5))
      .toThrow(/Invalid queue name/)
    expect(() => buildBatchedArchiveMetricsQuery(['1starts_with_digit'], ARCHIVE_STALE_SECONDS, ARCHIVE_RECENT_WINDOW_SECONDS))
      .toThrow(/Invalid queue name/)
    expect(() => buildBatchedQueueMetricsQuery([{ queueName: 'valid_q', neverReadStaleSeconds: Number.NaN }], 5))
      .toThrow(/Invalid never_read_stale_seconds/)
    expect(() => buildBatchedQueueMetricsQuery([{ queueName: 'valid_q', neverReadStaleSeconds: -1 }], 5))
      .toThrow(/Invalid never_read_stale_seconds/)
    expect(() => buildBatchedQueueMetricsQuery([{ queueName: 'valid_q', neverReadStaleSeconds: 300 }], Number.POSITIVE_INFINITY))
      .toThrow(/Invalid stuck_read_ct/)
    expect(() => buildBatchedArchiveMetricsQuery(['valid_q'], -5, 3600))
      .toThrow(/Invalid archive_stale_seconds/)
    expect(() => buildBatchedArchiveMetricsQuery(['valid_q'], 3600, Number.NaN))
      .toThrow(/Invalid archive_recent_window_seconds/)

    const client = mockPgClient(vi.fn())
    await expect(fetchAllQueueMetrics(
      client as never,
      [{ queue_name: 'bad;name', queue_table_exists: true, archive_table_exists: true }],
      new Map(),
      thresholds,
    )).rejects.toThrow(/Invalid queue name/)
  })

  it('falls back to per-queue queries on 42P01 (undefined_table) when a queue is dropped concurrently', async () => {
    const queues: RegisteredQueue[] = [
      { queue_name: 'live_queue', queue_table_exists: true, archive_table_exists: true },
      { queue_name: 'dropped_queue', queue_table_exists: true, archive_table_exists: true },
    ]
    let batchedAttempted = false

    const queryFn = vi.fn(async (sql: string, values?: readonly unknown[]) => {
      if (sql.includes('UNION ALL')) {
        batchedAttempted = true
        const err = Object.assign(new Error('relation "pgmq.q_dropped_queue" does not exist'), { code: '42P01' })
        throw err
      }
      if (sql.includes('to_regclass($1)')) {
        const isLive = values?.[0] === 'pgmq.q_live_queue'
        return { rows: [{ queue_table_exists: isLive, archive_table_exists: isLive }] }
      }
      if (sql.includes('FROM pgmq.q_live_queue')) {
        return {
          rows: [{
            queue_count: '3',
            never_read_count: '0',
            never_read_stale_count: '0',
            stuck_count: '0',
            max_read_ct: '1',
            oldest_message_age_seconds: '10',
          }],
        }
      }
      if (sql.includes('FROM pgmq.a_live_queue')) {
        return {
          rows: [{
            archive_count: '5',
            archive_stale_count: '0',
            archive_recent_count: '1',
            oldest_archive_age_seconds: '20',
          }],
        }
      }
      throw new Error(`Unexpected SQL: ${sql}`)
    })

    const client = mockPgClient(queryFn)
    const metrics = await fetchAllQueueMetrics(client as never, queues, new Map(), thresholds)

    expect(batchedAttempted).toBe(true)
    expect(metrics).toHaveLength(2)
    expect(metrics[0]).toMatchObject({
      queue_name: 'live_queue',
      queue_table_exists: true,
      archive_table_exists: true,
      queue_count: 3,
      archive_count: 5,
    })
    expect(metrics[1]).toMatchObject({
      queue_name: 'dropped_queue',
      queue_table_exists: false,
      archive_table_exists: false,
      queue_count: 0,
      archive_count: 0,
    })
  })

  it('also falls back on wrapped 42P01 errors from batched archive query and handles double-race in fallback', async () => {
    const queues: RegisteredQueue[] = [
      { queue_name: 'q_a', queue_table_exists: true, archive_table_exists: true },
      { queue_name: 'q_b', queue_table_exists: true, archive_table_exists: true },
    ]
    const queryFn = vi.fn(async (sql: string) => {
      if (sql.includes('UNION ALL') && sql.includes('FROM pgmq.q_')) {
        return {
          rows: [
            { queue_name: 'q_a', queue_count: '1', never_read_count: '0', never_read_stale_count: '0', stuck_count: '0', max_read_ct: '1', oldest_message_age_seconds: '5' },
            { queue_name: 'q_b', queue_count: '0', never_read_count: '0', never_read_stale_count: '0', stuck_count: '0', max_read_ct: null, oldest_message_age_seconds: null },
          ],
        }
      }
      if (sql.includes('UNION ALL') && sql.includes('FROM pgmq.a_'))
        throw new Error('wrapped undefined table', { cause: { code: '42P01' } })
      if (sql.includes('to_regclass($1)'))
        return { rows: [{ queue_table_exists: true, archive_table_exists: true }] }
      if (sql.includes('FROM pgmq.q_q_a'))
        return { rows: [{ queue_count: '1', never_read_count: '0', never_read_stale_count: '0', stuck_count: '0', max_read_ct: '1', oldest_message_age_seconds: '5' }] }
      if (sql.includes('FROM pgmq.a_q_a'))
        return { rows: [{ archive_count: '2', archive_stale_count: '0', archive_recent_count: '0', oldest_archive_age_seconds: '10' }] }
      if (sql.includes('FROM pgmq.q_q_b'))
        return { rows: [{ queue_count: '0', never_read_count: '0', never_read_stale_count: '0', stuck_count: '0', max_read_ct: null, oldest_message_age_seconds: null }] }
      if (sql.includes('FROM pgmq.a_q_b'))
        throw Object.assign(new Error('relation "pgmq.a_q_b" does not exist'), { code: '42P01' })
      throw new Error(`Unexpected SQL: ${sql}`)
    })

    const client = mockPgClient(queryFn)
    const metrics = await fetchAllQueueMetrics(client as never, queues, new Map(), thresholds)

    expect(metrics[0]).toMatchObject({ queue_name: 'q_a', queue_table_exists: true, archive_table_exists: true, archive_count: 2 })
    expect(metrics[1]).toMatchObject({ queue_name: 'q_b', queue_table_exists: true, archive_table_exists: false, archive_count: 0 })
  })

  it('rethrows non-42P01 database errors without falling back', async () => {
    const queues: RegisteredQueue[] = [
      { queue_name: 'q_a', queue_table_exists: true, archive_table_exists: true },
      { queue_name: 'q_b', queue_table_exists: true, archive_table_exists: true },
    ]
    const queryFn = vi.fn(async () => {
      throw Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' })
    })
    const client = mockPgClient(queryFn)

    await expect(fetchAllQueueMetrics(client as never, queues, new Map(), thresholds))
      .rejects.toThrow(/statement timeout/)
    expect(queryFn).toHaveBeenCalledTimes(1)
  })
})
