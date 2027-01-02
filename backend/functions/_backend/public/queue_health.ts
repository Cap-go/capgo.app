import { getAlertEnvironment } from '../plugin_runtime/utils/alert_webhook.ts'
import { honoFactory, useCors } from '../utils/hono.ts'
import { cloudlogErr } from '../utils/logging.ts'
import { closeClient, getPgClient, logPgError } from '../utils/pg.ts'
import { isTransientDatabaseError } from '../utils/pg_errors.ts'
import { validatePlatformAdminOrApiSecret } from '../utils/platform_admin_access.ts'
import { checkPgmqTablesExist, listEnabledQueueCronTasks, listPgmqQueues } from './queries.generated.ts'
import {
  buildQueueHealthErrorWebhookPayload,
  buildQueueUnhealthyWebhookPayload,
  dispatchQueueHealthWebhook,
} from './queue_health_webhook.ts'

type QueueStatus = 'ok' | 'ko'
type SqlCountValue = string | number | null

export const STUCK_READ_CT_THRESHOLD = 5
// cleanup_queue_messages purges archives older than 2 days; allow 1 day of batch lag.
export const ARCHIVE_STALE_SECONDS = 3 * 24 * 60 * 60
export const ARCHIVE_RECENT_WINDOW_SECONDS = 60 * 60
export const DEFAULT_ARCHIVE_RECENT_THRESHOLD = 5_000
export const DEFAULT_QUEUE_DEPTH_THRESHOLD = 50_000
export const DEFAULT_NEVER_READ_STALE_SECONDS = 60 * 60
export const MIN_NEVER_READ_STALE_SECONDS = 5 * 60
export const NEVER_READ_INTERVAL_MULTIPLIER = 3

const SAFE_QUEUE_NAME = /^[a-z_]\w*$/i

export interface QueueHealthThresholds {
  stuck_read_ct: number
  archive_stale_seconds: number
  archive_recent_window_seconds: number
  archive_recent_threshold: number
  queue_depth_threshold: number
  default_never_read_stale_seconds: number
  min_never_read_stale_seconds: number
  never_read_interval_multiplier: number
}

export interface QueueMetrics {
  queue_name: string
  queue_table_exists: boolean
  archive_table_exists: boolean
  queue_count: number
  never_read_count: number
  never_read_stale_count: number
  stuck_count: number
  max_read_ct: number | null
  oldest_message_age_seconds: number | null
  archive_count: number
  archive_stale_count: number
  archive_recent_count: number
  oldest_archive_age_seconds: number | null
  expected_interval_seconds: number | null
  never_read_stale_seconds: number
}

export interface QueueHealthResult {
  queue_name: string
  status: QueueStatus
  reasons: string[]
  reason_details: Record<string, string>
  queue_table_exists: boolean
  archive_table_exists: boolean
  queue_count: number
  never_read_count: number
  never_read_stale_count: number
  stuck_count: number
  max_read_ct: number | null
  oldest_message_age_seconds: number | null
  archive_count: number
  archive_stale_count: number
  archive_recent_count: number
  oldest_archive_age_seconds: number | null
  expected_interval_seconds: number | null
  never_read_stale_seconds: number
}

function toNumber(value: unknown): number | null {
  if (value === null || value === undefined)
    return null
  const num = Number(value)
  if (!Number.isFinite(num))
    return null
  return num
}

export function isSafeQueueName(queueName: string): boolean {
  return SAFE_QUEUE_NAME.test(queueName)
}

export function cronTaskIntervalSeconds(task: {
  second_interval?: number | null
  minute_interval?: number | null
  hour_interval?: number | null
  run_at_hour?: number | null
  run_on_dow?: number | null
  run_on_day?: number | null
}): number | null {
  if (task.second_interval != null && task.second_interval > 0)
    return task.second_interval
  if (task.minute_interval != null && task.minute_interval > 0)
    return task.minute_interval * 60
  if (task.hour_interval != null && task.hour_interval > 0)
    return task.hour_interval * 3600
  // Calendar schedules: prefer the coarsest cadence marker first.
  if (task.run_on_day != null)
    return 31 * 24 * 60 * 60
  if (task.run_on_dow != null)
    return 7 * 24 * 60 * 60
  if (task.run_at_hour != null)
    return 24 * 60 * 60
  return null
}

export function parseCronQueueTargets(target: unknown): string[] {
  if (typeof target === 'string') {
    const trimmed = target.trim()
    if (!trimmed)
      return []
    if (trimmed.startsWith('[')) {
      try {
        return parseCronQueueTargets(JSON.parse(trimmed))
      }
      catch {
        return isSafeQueueName(trimmed) ? [trimmed] : []
      }
    }
    return isSafeQueueName(trimmed) ? [trimmed] : []
  }

  if (Array.isArray(target)) {
    return target
      .filter((value): value is string => typeof value === 'string' && isSafeQueueName(value))
  }

  return []
}

export function buildQueueIntervalMap(
  schedules: Array<{
    task_type: string
    target: unknown
    second_interval?: number | null
    minute_interval?: number | null
    hour_interval?: number | null
    run_at_hour?: number | null
    run_on_dow?: number | null
    run_on_day?: number | null
  }>,
): Map<string, number> {
  const intervals = new Map<string, number>()

  for (const schedule of schedules) {
    if (schedule.task_type !== 'function_queue' && schedule.task_type !== 'queue')
      continue

    const interval = cronTaskIntervalSeconds(schedule)
    if (interval == null)
      continue

    for (const queueName of parseCronQueueTargets(schedule.target)) {
      const existing = intervals.get(queueName)
      if (existing == null || interval < existing)
        intervals.set(queueName, interval)
    }
  }

  return intervals
}

export function resolveNeverReadStaleSeconds(
  expectedIntervalSeconds: number | null,
  thresholds: Pick<QueueHealthThresholds, 'default_never_read_stale_seconds' | 'min_never_read_stale_seconds' | 'never_read_interval_multiplier'>,
  queueName?: string,
): number {
  if (expectedIntervalSeconds == null || expectedIntervalSeconds <= 0)
    return thresholds.default_never_read_stale_seconds

  // At four jobs per ten seconds, a 500-job deploy batch takes ~21 minutes.
  // Allow the standard hour (1,440 slots) for overlapping weekly sends and retries.
  const drainSeconds = queueName === 'cron_email' ? thresholds.default_never_read_stale_seconds : 0
  return Math.max(
    drainSeconds,
    expectedIntervalSeconds * thresholds.never_read_interval_multiplier,
    thresholds.min_never_read_stale_seconds,
  )
}

export function evaluateQueueHealth(
  metrics: QueueMetrics,
  thresholds: QueueHealthThresholds,
): QueueHealthResult {
  const reasons: string[] = []
  const reason_details: Record<string, string> = {}

  if (!metrics.queue_table_exists) {
    reasons.push('missing_queue_table')
    reason_details.missing_queue_table = `Queue table pgmq.q_${metrics.queue_name} is missing while the queue is registered in pgmq.meta`
  }

  if (!metrics.archive_table_exists) {
    reasons.push('missing_archive_table')
    reason_details.missing_archive_table = `Archive table pgmq.a_${metrics.queue_name} is missing while the queue is registered in pgmq.meta`
  }

  if (metrics.queue_table_exists && metrics.never_read_stale_count > 0) {
    reasons.push('never_read_stale')
    reason_details.never_read_stale = `${metrics.never_read_stale_count} message(s) have been readable for over ${metrics.never_read_stale_seconds}s with read_ct=0 (oldest age ${metrics.oldest_message_age_seconds ?? 'unknown'}s). Consumers are not reading this queue in time.`
  }

  if (metrics.queue_table_exists && metrics.stuck_count > 0) {
    reasons.push('stuck_high_read_ct')
    reason_details.stuck_high_read_ct = `${metrics.stuck_count} message(s) have read_ct > ${thresholds.stuck_read_ct} (max ${metrics.max_read_ct ?? 'unknown'}). Hard retry budget is 5 for every queue; poison messages must be archived/deleted, not retried forever.`
  }

  if (metrics.queue_table_exists && metrics.queue_count > thresholds.queue_depth_threshold) {
    reasons.push('queue_depth_exceeded')
    reason_details.queue_depth_exceeded = `Queue depth is ${metrics.queue_count}, above threshold ${thresholds.queue_depth_threshold}. Consumers cannot keep up.`
  }

  if (metrics.archive_table_exists && metrics.archive_stale_count > 0) {
    reasons.push('archive_stale')
    reason_details.archive_stale = `${metrics.archive_stale_count} archived message(s) are older than ${thresholds.archive_stale_seconds}s. cleanup_queue_messages is not keeping archives from ramping up.`
  }

  if (metrics.archive_table_exists && metrics.archive_recent_count > thresholds.archive_recent_threshold) {
    reasons.push('archive_ramping')
    reason_details.archive_ramping = `${metrics.archive_recent_count} message(s) were archived in the last ${thresholds.archive_recent_window_seconds}s, above threshold ${thresholds.archive_recent_threshold}. Archive growth indicates consumers are failing and dumping work into archive.`
  }

  return {
    queue_name: metrics.queue_name,
    status: reasons.length > 0 ? 'ko' : 'ok',
    reasons,
    reason_details,
    queue_table_exists: metrics.queue_table_exists,
    archive_table_exists: metrics.archive_table_exists,
    queue_count: metrics.queue_count,
    never_read_count: metrics.never_read_count,
    never_read_stale_count: metrics.never_read_stale_count,
    stuck_count: metrics.stuck_count,
    max_read_ct: metrics.max_read_ct,
    oldest_message_age_seconds: metrics.oldest_message_age_seconds,
    archive_count: metrics.archive_count,
    archive_stale_count: metrics.archive_stale_count,
    archive_recent_count: metrics.archive_recent_count,
    oldest_archive_age_seconds: metrics.oldest_archive_age_seconds,
    expected_interval_seconds: metrics.expected_interval_seconds,
    never_read_stale_seconds: metrics.never_read_stale_seconds,
  }
}

export function buildQueueHealthCriteria(thresholds: QueueHealthThresholds) {
  return {
    never_read_stale: {
      healthy_when: 'No queue messages with read_ct=0 stay readable (vt <= now()) longer than the queue stale threshold (derived from cron interval when known), measured from vt so delayed sends and retries only count once they become readable.',
      unhealthy_when: 'Visible messages sit unread long enough that consumers are likely stuck or not scheduled.',
      default_threshold_seconds: thresholds.default_never_read_stale_seconds,
      min_threshold_seconds: thresholds.min_never_read_stale_seconds,
      interval_multiplier: thresholds.never_read_interval_multiplier,
    },
    stuck_high_read_ct: {
      healthy_when: `No queue messages have read_ct > ${thresholds.stuck_read_ct} (hard max retries = 5 for every queue).`,
      unhealthy_when: 'Messages keep retrying past the stuck threshold without successful processing.',
      threshold: thresholds.stuck_read_ct,
    },
    queue_depth_exceeded: {
      healthy_when: `Queue depth stays at or below ${thresholds.queue_depth_threshold}.`,
      unhealthy_when: 'Backlog is too large for consumers to drain safely.',
      threshold: thresholds.queue_depth_threshold,
    },
    archive_stale: {
      healthy_when: `No archived rows older than ${thresholds.archive_stale_seconds}s (cleanup window).`,
      unhealthy_when: 'Old archive rows remain, so archive storage is ramping instead of being cleaned.',
      threshold_seconds: thresholds.archive_stale_seconds,
    },
    archive_ramping: {
      healthy_when: `Archived rows created in the last ${thresholds.archive_recent_window_seconds}s stay at or below ${thresholds.archive_recent_threshold}.`,
      unhealthy_when: 'Recent archive volume is abnormally high, usually from retry-budget exhaustion.',
      window_seconds: thresholds.archive_recent_window_seconds,
      threshold: thresholds.archive_recent_threshold,
    },
    missing_queue_table: {
      healthy_when: 'Every registered queue has pgmq.q_<name>.',
      unhealthy_when: 'pgmq.meta references a queue whose queue table is missing.',
    },
    missing_archive_table: {
      healthy_when: 'Every registered queue has pgmq.a_<name>.',
      unhealthy_when: 'pgmq.meta references a queue whose archive table is missing.',
    },
  }
}

function defaultThresholds(): QueueHealthThresholds {
  return {
    stuck_read_ct: STUCK_READ_CT_THRESHOLD,
    archive_stale_seconds: ARCHIVE_STALE_SECONDS,
    archive_recent_window_seconds: ARCHIVE_RECENT_WINDOW_SECONDS,
    archive_recent_threshold: DEFAULT_ARCHIVE_RECENT_THRESHOLD,
    queue_depth_threshold: DEFAULT_QUEUE_DEPTH_THRESHOLD,
    default_never_read_stale_seconds: DEFAULT_NEVER_READ_STALE_SECONDS,
    min_never_read_stale_seconds: MIN_NEVER_READ_STALE_SECONDS,
    never_read_interval_multiplier: NEVER_READ_INTERVAL_MULTIPLIER,
  }
}

export interface RegisteredQueue {
  queue_name: string
  queue_table_exists: boolean
  archive_table_exists: boolean
}

interface BatchedQueueMetricsRow {
  queue_name: string
  queue_count: SqlCountValue
  never_read_count: SqlCountValue
  never_read_stale_count: SqlCountValue
  stuck_count: SqlCountValue
  max_read_ct: SqlCountValue
  oldest_message_age_seconds: SqlCountValue
}

interface BatchedArchiveMetricsRow {
  queue_name: string
  archive_count: SqlCountValue
  archive_stale_count: SqlCountValue
  archive_recent_count: SqlCountValue
  oldest_archive_age_seconds: SqlCountValue
}

function assertSafeNonNegativeNumber(value: number, label: string): number {
  if (!Number.isFinite(value) || value < 0)
    throw new Error(`Invalid ${label}: ${value}`)
  return value
}

function isUndefinedTableError(error: unknown): boolean {
  if (!error || typeof error !== 'object')
    return false
  const pgError = error as { code?: unknown, cause?: unknown }
  if (pgError.code === '42P01')
    return true
  if (pgError.cause && typeof pgError.cause === 'object' && (pgError.cause as { code?: unknown }).code === '42P01')
    return true
  return false
}

async function listQueues(client: Awaited<ReturnType<typeof getPgClient>>): Promise<RegisteredQueue[]> {
  const rows = await listPgmqQueues.run(client, {})
  return rows
    .filter((row): row is typeof row & { queue_name: string } =>
      typeof row.queue_name === 'string' && isSafeQueueName(row.queue_name))
    .map(row => ({
      queue_name: row.queue_name,
      queue_table_exists: Boolean(row.queue_table_exists),
      archive_table_exists: Boolean(row.archive_table_exists),
    }))
}

async function loadQueueIntervals(client: Awaited<ReturnType<typeof getPgClient>>): Promise<Map<string, number>> {
  const rows = await listEnabledQueueCronTasks.run(client, {})

  return buildQueueIntervalMap(rows)
}

export function buildBatchedQueueMetricsQuery(
  entries: ReadonlyArray<{ queueName: string, neverReadStaleSeconds: number }>,
  stuckReadCt: number,
): { text: string, values: Array<string | number> } | null {
  if (entries.length === 0)
    return null

  const safeStuckReadCt = assertSafeNonNegativeNumber(stuckReadCt, 'stuck_read_ct')
  const values: Array<string | number> = [safeStuckReadCt]
  const staleParamBySeconds = new Map<number, number>()

  const branches = entries.map(({ queueName, neverReadStaleSeconds }) => {
    if (!isSafeQueueName(queueName))
      throw new Error(`Invalid queue name: ${queueName}`)
    const safeStaleSeconds = assertSafeNonNegativeNumber(neverReadStaleSeconds, 'never_read_stale_seconds')
    let staleParamIndex = staleParamBySeconds.get(safeStaleSeconds)
    if (staleParamIndex === undefined) {
      values.push(String(safeStaleSeconds))
      staleParamIndex = values.length
      staleParamBySeconds.set(safeStaleSeconds, staleParamIndex)
    }

    return `
      SELECT
        '${queueName}'::text AS queue_name,
        COUNT(*)::bigint AS queue_count,
        -- All unread rows (including delayed vt > now()). Public metric — keep meaning stable.
        COUNT(*) FILTER (WHERE read_ct = 0)::bigint AS never_read_count,
        -- Staleness only cares about messages consumers can already read. An
        -- unread message's vt is when it became readable (enqueued_at + send
        -- delay), so delayed sends from staggered bursts are not stale the
        -- moment their slot opens.
        COUNT(*) FILTER (
          WHERE read_ct = 0
            AND vt < now() - ($${staleParamIndex}::text || ' seconds')::interval
        )::bigint AS never_read_stale_count,
        COUNT(*) FILTER (WHERE read_ct > $1)::bigint AS stuck_count,
        MAX(read_ct)::bigint AS max_read_ct,
        EXTRACT(EPOCH FROM (
          now() - MIN(enqueued_at) FILTER (WHERE vt <= now())
        ))::numeric AS oldest_message_age_seconds
      FROM pgmq.q_${queueName}
    `
  })

  return {
    text: branches.join('\n      UNION ALL\n'),
    values,
  }
}

export function buildBatchedArchiveMetricsQuery(
  queueNames: readonly string[],
  archiveStaleSeconds: number,
  archiveRecentWindowSeconds: number,
): { text: string, values: string[] } | null {
  if (queueNames.length === 0)
    return null

  const safeArchiveStaleSeconds = assertSafeNonNegativeNumber(archiveStaleSeconds, 'archive_stale_seconds')
  const safeArchiveRecentWindowSeconds = assertSafeNonNegativeNumber(archiveRecentWindowSeconds, 'archive_recent_window_seconds')

  const branches = queueNames.map((queueName) => {
    if (!isSafeQueueName(queueName))
      throw new Error(`Invalid queue name: ${queueName}`)

    return `
      SELECT
        '${queueName}'::text AS queue_name,
        COUNT(*)::bigint AS archive_count,
        COUNT(*) FILTER (
          WHERE archived_at < now() - ($1::text || ' seconds')::interval
        )::bigint AS archive_stale_count,
        COUNT(*) FILTER (
          WHERE archived_at >= now() - ($2::text || ' seconds')::interval
        )::bigint AS archive_recent_count,
        EXTRACT(EPOCH FROM (now() - MIN(archived_at)))::numeric AS oldest_archive_age_seconds
      FROM pgmq.a_${queueName}
    `
  })

  return {
    text: branches.join('\n      UNION ALL\n'),
    values: [String(safeArchiveStaleSeconds), String(safeArchiveRecentWindowSeconds)],
  }
}

export async function fetchAllQueueMetrics(
  client: Awaited<ReturnType<typeof getPgClient>>,
  queues: readonly RegisteredQueue[],
  intervalMap: ReadonlyMap<string, number>,
  thresholds: QueueHealthThresholds,
): Promise<QueueMetrics[]> {
  if (queues.length === 0)
    return []

  const prepared = queues.map((queue) => {
    if (!isSafeQueueName(queue.queue_name))
      throw new Error(`Invalid queue name: ${queue.queue_name}`)
    const expectedIntervalSeconds = intervalMap.get(queue.queue_name) ?? null
    const neverReadStaleSeconds = resolveNeverReadStaleSeconds(expectedIntervalSeconds, thresholds, queue.queue_name)
    return {
      ...queue,
      expectedIntervalSeconds,
      neverReadStaleSeconds,
    }
  })

  const queueQuery = buildBatchedQueueMetricsQuery(
    prepared
      .filter(queue => queue.queue_table_exists)
      .map(queue => ({
        queueName: queue.queue_name,
        neverReadStaleSeconds: queue.neverReadStaleSeconds,
      })),
    thresholds.stuck_read_ct,
  )

  const archiveQuery = buildBatchedArchiveMetricsQuery(
    prepared
      .filter(queue => queue.archive_table_exists)
      .map(queue => queue.queue_name),
    thresholds.archive_stale_seconds,
    thresholds.archive_recent_window_seconds,
  )

  try {
    const queueRowsByName = new Map<string, BatchedQueueMetricsRow>()
    if (queueQuery) {
      const { rows } = await client.query<BatchedQueueMetricsRow>(queueQuery.text, queueQuery.values)
      for (const row of rows)
        queueRowsByName.set(row.queue_name, row)
    }

    const archiveRowsByName = new Map<string, BatchedArchiveMetricsRow>()
    if (archiveQuery) {
      const { rows } = await client.query<BatchedArchiveMetricsRow>(archiveQuery.text, archiveQuery.values)
      for (const row of rows)
        archiveRowsByName.set(row.queue_name, row)
    }

    return prepared.map((queue) => {
      const queueRow = queue.queue_table_exists ? queueRowsByName.get(queue.queue_name) : undefined
      const archiveRow = queue.archive_table_exists ? archiveRowsByName.get(queue.queue_name) : undefined

      return {
        queue_name: queue.queue_name,
        queue_table_exists: queue.queue_table_exists,
        archive_table_exists: queue.archive_table_exists,
        queue_count: toNumber(queueRow?.queue_count) ?? 0,
        never_read_count: toNumber(queueRow?.never_read_count) ?? 0,
        never_read_stale_count: toNumber(queueRow?.never_read_stale_count) ?? 0,
        stuck_count: toNumber(queueRow?.stuck_count) ?? 0,
        max_read_ct: toNumber(queueRow?.max_read_ct ?? null),
        oldest_message_age_seconds: toNumber(queueRow?.oldest_message_age_seconds ?? null),
        archive_count: toNumber(archiveRow?.archive_count) ?? 0,
        archive_stale_count: toNumber(archiveRow?.archive_stale_count) ?? 0,
        archive_recent_count: toNumber(archiveRow?.archive_recent_count) ?? 0,
        oldest_archive_age_seconds: toNumber(archiveRow?.oldest_archive_age_seconds ?? null),
        expected_interval_seconds: queue.expectedIntervalSeconds,
        never_read_stale_seconds: queue.neverReadStaleSeconds,
      }
    })
  }
  catch (error) {
    if (!isUndefinedTableError(error))
      throw error

    // A queue table was dropped concurrently between listing queues and running
    // the batched UNION ALL; fall back to per-queue queries so /queue_health never 500s.
    const fallback: QueueMetrics[] = []
    for (const queue of prepared) {
      fallback.push(await fetchQueueMetrics(
        client,
        queue.queue_name,
        queue.expectedIntervalSeconds,
        thresholds,
      ))
    }
    return fallback
  }
}

export async function fetchQueueMetrics(
  client: Awaited<ReturnType<typeof getPgClient>>,
  queueName: string,
  expectedIntervalSeconds: number | null,
  thresholds: QueueHealthThresholds,
): Promise<QueueMetrics> {
  if (!isSafeQueueName(queueName))
    throw new Error(`Invalid queue name: ${queueName}`)

  const neverReadStaleSeconds = resolveNeverReadStaleSeconds(expectedIntervalSeconds, thresholds, queueName)

  const existence = await checkPgmqTablesExist.run(client, {
    queueTable: `pgmq.q_${queueName}`,
    archiveTable: `pgmq.a_${queueName}`,
  })

  let queueExists = Boolean(existence.queue_table_exists)
  let archiveExists = Boolean(existence.archive_table_exists)

  let queue_count = 0
  let never_read_count = 0
  let never_read_stale_count = 0
  let stuck_count = 0
  let max_read_ct: number | null = null
  let oldest_message_age_seconds: number | null = null

  if (queueExists) {
    try {
      const { rows } = await client.query<{
        queue_count: SqlCountValue
        never_read_count: SqlCountValue
        never_read_stale_count: SqlCountValue
        stuck_count: SqlCountValue
        max_read_ct: SqlCountValue
        oldest_message_age_seconds: SqlCountValue
      }>(
        `
      SELECT
        COUNT(*)::bigint AS queue_count,
        -- All unread rows (including delayed vt > now()). Public metric — keep meaning stable.
        COUNT(*) FILTER (WHERE read_ct = 0)::bigint AS never_read_count,
        -- Staleness only cares about messages consumers can already read. An
        -- unread message's vt is when it became readable (enqueued_at + send
        -- delay), so delayed sends from staggered bursts are not stale the
        -- moment their slot opens.
        COUNT(*) FILTER (
          WHERE read_ct = 0
            AND vt < now() - ($1::text || ' seconds')::interval
        )::bigint AS never_read_stale_count,
        COUNT(*) FILTER (WHERE read_ct > $2)::bigint AS stuck_count,
        MAX(read_ct)::bigint AS max_read_ct,
        EXTRACT(EPOCH FROM (
          now() - MIN(enqueued_at) FILTER (WHERE vt <= now())
        ))::numeric AS oldest_message_age_seconds
      FROM pgmq.q_${queueName}
      `,
        [String(neverReadStaleSeconds), thresholds.stuck_read_ct],
      )

      queue_count = toNumber(rows[0]?.queue_count) ?? 0
      never_read_count = toNumber(rows[0]?.never_read_count) ?? 0
      never_read_stale_count = toNumber(rows[0]?.never_read_stale_count) ?? 0
      stuck_count = toNumber(rows[0]?.stuck_count) ?? 0
      max_read_ct = toNumber(rows[0]?.max_read_ct ?? null)
      oldest_message_age_seconds = toNumber(rows[0]?.oldest_message_age_seconds ?? null)
    }
    catch (error) {
      if (!isUndefinedTableError(error))
        throw error
      queueExists = false
    }
  }

  let archive_count = 0
  let archive_stale_count = 0
  let archive_recent_count = 0
  let oldest_archive_age_seconds: number | null = null

  if (archiveExists) {
    try {
      const { rows } = await client.query<{
        archive_count: SqlCountValue
        archive_stale_count: SqlCountValue
        archive_recent_count: SqlCountValue
        oldest_archive_age_seconds: SqlCountValue
      }>(
        `
      SELECT
        COUNT(*)::bigint AS archive_count,
        COUNT(*) FILTER (
          WHERE archived_at < now() - ($1::text || ' seconds')::interval
        )::bigint AS archive_stale_count,
        COUNT(*) FILTER (
          WHERE archived_at >= now() - ($2::text || ' seconds')::interval
        )::bigint AS archive_recent_count,
        EXTRACT(EPOCH FROM (now() - MIN(archived_at)))::numeric AS oldest_archive_age_seconds
      FROM pgmq.a_${queueName}
      `,
        [String(thresholds.archive_stale_seconds), String(thresholds.archive_recent_window_seconds)],
      )

      archive_count = toNumber(rows[0]?.archive_count) ?? 0
      archive_stale_count = toNumber(rows[0]?.archive_stale_count) ?? 0
      archive_recent_count = toNumber(rows[0]?.archive_recent_count) ?? 0
      oldest_archive_age_seconds = toNumber(rows[0]?.oldest_archive_age_seconds ?? null)
    }
    catch (error) {
      if (!isUndefinedTableError(error))
        throw error
      archiveExists = false
    }
  }

  return {
    queue_name: queueName,
    queue_table_exists: queueExists,
    archive_table_exists: archiveExists,
    queue_count,
    never_read_count,
    never_read_stale_count,
    stuck_count,
    max_read_ct,
    oldest_message_age_seconds,
    archive_count,
    archive_stale_count,
    archive_recent_count,
    oldest_archive_age_seconds,
    expected_interval_seconds: expectedIntervalSeconds,
    never_read_stale_seconds: neverReadStaleSeconds,
  }
}

export const app = honoFactory.createApp()

app.use('*', useCors)

app.get('/', async (c) => {
  await validatePlatformAdminOrApiSecret(c, {
    logPrefix: 'queue_health',
    forbiddenMessage: 'Not admin - only admin users can access queue health',
  })

  const thresholds = defaultThresholds()
  const checkedAt = new Date().toISOString()
  let pgClient: Awaited<ReturnType<typeof getPgClient>>
  try {
    pgClient = await getPgClient(c, false)
  }
  catch (error) {
    await dispatchQueueHealthWebhook(c, buildQueueHealthErrorWebhookPayload({
      envName: getAlertEnvironment(c),
      checkedAt,
      requestId: c.get('requestId') ?? 'unknown',
      error,
      status: isTransientDatabaseError(error) ? 503 : 500,
    }))
    throw error
  }

  try {
    const registeredQueues = await listQueues(pgClient)
    const intervalMap = registeredQueues.length > 0
      ? await loadQueueIntervals(pgClient)
      : new Map<string, number>()

    const metricsList = await fetchAllQueueMetrics(
      pgClient,
      registeredQueues,
      intervalMap,
      thresholds,
    )

    const queues = metricsList.map(metrics => evaluateQueueHealth(metrics, thresholds))
    const unhealthy = queues.filter(queue => queue.status === 'ko')
    // Empty registry is not a processing failure (fresh installs / no pgmq queues yet).
    const overallStatus: QueueStatus = unhealthy.length > 0 ? 'ko' : 'ok'

    const maxQueueDepth = queues.reduce((max, queue) => Math.max(max, queue.queue_count), 0)
    const maxArchiveRecent = queues.reduce((max, queue) => Math.max(max, queue.archive_recent_count), 0)
    const totalStuck = queues.reduce((sum, queue) => sum + queue.stuck_count, 0)
    const totalNeverReadStale = queues.reduce((sum, queue) => sum + queue.never_read_stale_count, 0)
    const totalArchiveStale = queues.reduce((sum, queue) => sum + queue.archive_stale_count, 0)

    if (overallStatus === 'ko') {
      await dispatchQueueHealthWebhook(c, buildQueueUnhealthyWebhookPayload({
        envName: getAlertEnvironment(c),
        checkedAt,
        requestId: c.get('requestId') ?? 'unknown',
        queueCount: queues.length,
        maxQueueDepth,
        maxArchiveRecentCount: maxArchiveRecent,
        totalStuckCount: totalStuck,
        totalNeverReadStaleCount: totalNeverReadStale,
        totalArchiveStaleCount: totalArchiveStale,
        unhealthy,
      }))
    }

    return c.json({
      status: overallStatus,
      checked_at: checkedAt,
      no_queues_registered: queues.length === 0,
      queue_count: queues.length,
      healthy_count: queues.length - unhealthy.length,
      unhealthy_count: unhealthy.length,
      max_queue_depth: maxQueueDepth,
      max_archive_recent_count: maxArchiveRecent,
      total_stuck_count: totalStuck,
      total_never_read_stale_count: totalNeverReadStale,
      total_archive_stale_count: totalArchiveStale,
      thresholds,
      criteria: buildQueueHealthCriteria(thresholds),
      unhealthy_queues: unhealthy.map(queue => ({
        queue_name: queue.queue_name,
        status: queue.status,
        reasons: queue.reasons,
        reason_details: queue.reason_details,
      })),
      queues,
    }, overallStatus === 'ok' ? 200 : 503)
  }
  catch (error) {
    logPgError(c, 'queue_health', error)
    cloudlogErr({ requestId: c.get('requestId'), message: 'queue_health_error', error })
    await dispatchQueueHealthWebhook(c, buildQueueHealthErrorWebhookPayload({
      envName: getAlertEnvironment(c),
      checkedAt,
      requestId: c.get('requestId') ?? 'unknown',
      error,
    }))
    return c.json({
      status: 'ko',
      error: 'queue_health_error',
      message: 'Failed to check queue health',
      checked_at: checkedAt,
      no_queues_registered: null,
      queue_count: 0,
      healthy_count: 0,
      unhealthy_count: 0,
      max_queue_depth: 0,
      max_archive_recent_count: 0,
      total_stuck_count: 0,
      total_never_read_stale_count: 0,
      total_archive_stale_count: 0,
      thresholds,
      criteria: buildQueueHealthCriteria(thresholds),
      unhealthy_queues: [],
      queues: [],
    }, 500)
  }
  finally {
    await closeClient(c, pgClient)
  }
})
