import type { Context } from 'hono'
import { sql } from '../plugin_runtime/utils/pg_sql.ts'
import { CacheHelper } from '../utils/cache.ts'
import { honoFactory, useCors } from '../utils/hono.ts'
import { sendDiscordAlert } from '../utils/discord.ts'
import { cloudlog, cloudlogErr } from '../utils/logging.ts'
import { closeClient, getPgExecutor, getPgClient, logPgError } from '../utils/pg.ts'
import { validatePlatformAdminOrApiSecret } from '../utils/platform_admin_access.ts'
import { backgroundTask } from '../utils/utils.ts'
import { appVersionsRef } from '../utils/shared_queries/tenancy.generated.ts'
import { count as countRows } from '../utils/reylo_clauses.ts'
import { getPluginStateSyncBacklog, getReplicaFreshness, getUpdatesCachePurgeBacklog } from './queries.generated.ts'
import type { BacklogResult, BacklogsResult, CheckStatus, PluginStateSyncBacklogRow, ReplicaFreshnessResult, ReplicaFreshnessRow, UpdatesCachePurgeBacklogRow } from './replication_health.ts'
import {
  combineBacklogs,
  evaluateReplicaRouting,
  summarizeReplicationProblems,
  evaluatePluginStateSyncBacklog,
  evaluateReplicaFreshness,
  evaluateSlotStatus,
  evaluateUpdatesCachePurgeBacklog,
  failedBacklog,
  PLUGIN_STATE_SYNC_STALE_SECONDS,
  skippedReplicaFreshness,
  UPDATES_CACHE_PURGE_STALE_SECONDS,
} from './replication_health.ts'

const DEFAULT_THRESHOLD_SECONDS = 180
const DEFAULT_THRESHOLD_BYTES = 16 * 1024 * 1024
const DATA_CANARY_TABLE = 'app_versions'
export const DATA_CANARY_OK_TTL_SECONDS = 3600
export const DATA_CANARY_KO_TTL_SECONDS = 300
const DATA_CANARY_THRESHOLD_PERCENT = 0.01
const DATA_CANARY_CACHE_TIMEOUT_MS = 250

export function dataCanaryTtlSeconds(status: CheckStatus, allowLongOkTtl = true): number {
  return status === 'ok' && allowLongOkTtl ? DATA_CANARY_OK_TTL_SECONDS : DATA_CANARY_KO_TTL_SECONDS
}

type SlotStatus = 'ok' | 'ko'
type ReplicationQueryMode = 'wal_stats' | 'slots_only'

interface ReplicationSlotLag {
  slot_name: string
  active: boolean
  confirmed_flush_lsn: string | null
  restart_lsn: string | null
  lag_bytes: number | null
  slot_lag: string | null
  lag_seconds: number | null
  lag_seconds_est: number | null
  effective_lag_seconds: number | null
  lag_minutes: number | null
  status: SlotStatus
  reasons: string[]
}

export interface DataCanaryResult {
  status: CheckStatus
  table: typeof DATA_CANARY_TABLE
  primary_count: number | null
  replica_count: number | null
  diff: number | null
  diff_percent: number | null
  threshold_percent: number
  checked_at: string
  expires_at: string
  cached: boolean
  reasons: string[]
}

interface DataCanaryCacheEntry extends Omit<DataCanaryResult, 'cached'> {
  expiresAt: number
}

const dataCanaryMemoryCache = new Map<string, DataCanaryCacheEntry>()
const dataCanaryInflight = new Map<string, Promise<DataCanaryResult>>()

function toNumber(value: unknown): number | null {
  if (value === null || value === undefined)
    return null
  const num = Number(value)
  if (!Number.isFinite(num))
    return null
  return num
}

function isReplicaDatabaseSource(source: string): boolean {
  return source.startsWith('HYPERDRIVE_CAPGO_READ') || source === 'local_read_replica'
}

/**
 * The API Worker's ENV_NAME carries no region, so the region-routed read
 * (`getPgClient(c, true)`) falls back to the primary there. Read the EU replica
 * binding directly when the Worker has it; otherwise (preprod, local) keep the
 * routed read, which reports `no_replica_connection` instead of failing.
 */
export function selectReplicaAccess(env: unknown): true | 'eu-replica' {
  const binding = (env as { HYPERDRIVE_CAPGO_READ_PLUGIN_STATE_EU?: { connectionString?: string } } | undefined)
    ?.HYPERDRIVE_CAPGO_READ_PLUGIN_STATE_EU
  return binding?.connectionString ? 'eu-replica' : true
}

export function evaluateAppVersionsCanary(
  primaryCount: number,
  replicaCount: number,
  thresholdPercent = DATA_CANARY_THRESHOLD_PERCENT,
): Pick<DataCanaryResult, 'status' | 'diff' | 'diff_percent' | 'reasons'> {
  const diff = Math.abs(primaryCount - replicaCount)
  const baseline = Math.max(primaryCount, replicaCount, 0)
  const diffPercent = baseline === 0 ? 0 : diff / baseline
  const reasons: string[] = []

  if (replicaCount === 0)
    reasons.push('replica_empty')
  else if (diffPercent > thresholdPercent)
    reasons.push('count_mismatch')

  return {
    status: reasons.length > 0 ? 'ko' : 'ok',
    diff,
    diff_percent: Number(diffPercent.toFixed(6)),
    reasons,
  }
}

function getFreshDataCanaryMemoryEntry(cacheKey: string, now = Date.now()): DataCanaryResult | null {
  const cached = dataCanaryMemoryCache.get(cacheKey)
  if (!cached)
    return null
  if (cached.expiresAt <= now) {
    dataCanaryMemoryCache.delete(cacheKey)
    return null
  }
  const { expiresAt: _expiresAt, ...payload } = cached
  return { ...payload, cached: true }
}

function setDataCanaryMemoryEntry(cacheKey: string, entry: DataCanaryCacheEntry) {
  dataCanaryMemoryCache.set(cacheKey, entry)
}

/** Test helper: clear in-process canary cache between unit tests. */
export function clearDataCanaryCacheForTests() {
  dataCanaryMemoryCache.clear()
  dataCanaryInflight.clear()
}

export function buildReplicationQuery(mode: ReplicationQueryMode) {
  const slotsCte = sql`
      WITH slots AS (
        SELECT
          slot_name,
          active,
          confirmed_flush_lsn,
          restart_lsn,
          pg_wal_lsn_diff(pg_current_wal_lsn(), confirmed_flush_lsn) AS lag_bytes,
          pg_size_pretty(pg_wal_lsn_diff(pg_current_wal_lsn(), confirmed_flush_lsn)) AS slot_lag
        FROM pg_replication_slots
        WHERE slot_type = 'logical'
          AND slot_name !~ '^pg_[0-9]+_sync_[0-9]+_[0-9]+$'
          AND slot_name !~ '^supabase_'
      )
  `

  if (mode === 'wal_stats') {
    return sql`
      WITH wal_stats AS (
        SELECT
          wal_bytes::numeric AS wal_bytes,
          EXTRACT(EPOCH FROM (now() - stats_reset))::numeric AS seconds_since_reset
        FROM pg_stat_wal
      ),
      slots AS (
        SELECT
          slot_name,
          active,
          confirmed_flush_lsn,
          restart_lsn,
          pg_wal_lsn_diff(pg_current_wal_lsn(), confirmed_flush_lsn) AS lag_bytes,
          pg_size_pretty(pg_wal_lsn_diff(pg_current_wal_lsn(), confirmed_flush_lsn)) AS slot_lag
        FROM pg_replication_slots
        WHERE slot_type = 'logical'
          AND slot_name !~ '^pg_[0-9]+_sync_[0-9]+_[0-9]+$'
          AND slot_name !~ '^supabase_'
      )
      SELECT
        slots.*,
        NULL::numeric AS lag_seconds,
        CASE
          WHEN wal_stats.seconds_since_reset > 0
            AND wal_stats.wal_bytes > 0
            AND slots.lag_bytes IS NOT NULL
            THEN (slots.lag_bytes / (wal_stats.wal_bytes / wal_stats.seconds_since_reset))
          ELSE NULL
        END AS lag_seconds_est
      FROM slots
      CROSS JOIN wal_stats
      ORDER BY slots.slot_name
    `
  }

  return sql`
    ${slotsCte}
    SELECT
      slots.*,
      NULL::numeric AS lag_seconds,
      NULL::numeric AS lag_seconds_est
    FROM slots
    ORDER BY slots.slot_name
  `
}

async function executeReplicationQuery(
  c: Parameters<typeof cloudlogErr>[0],
  pgDb: ReturnType<typeof getPgExecutor>,
): Promise<{ rows: any[], mode: ReplicationQueryMode }> {
  const modes: ReplicationQueryMode[] = ['wal_stats', 'slots_only']
  let lastError: unknown = null

  for (const mode of modes) {
    try {
      const query = buildReplicationQuery(mode)
      const result = await pgDb.execute<Record<string, unknown>>(query)
      return { rows: result.rows as any[], mode }
    }
    catch (error) {
      lastError = error
      cloudlogErr({
        requestId: c.requestId,
        message: 'replication_lag_query_failed',
        error,
        mode,
      })
    }
  }

  throw lastError
}

async function queryFreshnessRow(pgDb: ReturnType<typeof getPgExecutor>): Promise<ReplicaFreshnessRow> {
  const row = await getReplicaFreshness.run(pgDb, {})
  return {
    in_recovery: Boolean(row.in_recovery),
    marker_age_seconds: toNumber(row.marker_age_seconds),
    replay_age_seconds: toNumber(row.replay_age_seconds),
  }
}

/**
 * Ends the replica binding's origin connection when it runs on the primary, so
 * Hyperdrive drops it and its next connection goes through `|replica` again.
 * The check and the termination are one statement, so only that misrouted
 * connection can end. Ending our own backend fails the statement with
 * admin_shutdown (57P01): only that error confirms the termination.
 */
async function terminateIfOnPrimary(
  c: Context,
  replicaPgSession: ReturnType<typeof getPgExecutor>,
): Promise<boolean> {
  try {
    const result = await replicaPgSession.execute<Record<string, unknown>>(sql`
      SELECT pg_terminate_backend(pg_backend_pid()) AS terminated
      WHERE NOT pg_is_in_recovery()
    `)
    return (result.rows as unknown[]).length > 0
  }
  catch (error) {
    const code = (error as { code?: unknown } | null)?.code
    const message = error instanceof Error ? error.message : String(error)
    const terminated = code === '57P01' || message.includes('terminating connection due to administrator command')
    if (terminated)
      cloudlog({ requestId: c.get('requestId'), message: 'replication_misrouted_replica_session_terminated' })
    else
      cloudlogErr({ requestId: c.get('requestId'), message: 'replication_misrouted_replica_session_termination_failed', error })
    return terminated
  }
}

async function queryPluginStateSyncBacklog(pgDb: ReturnType<typeof getPgExecutor>): Promise<BacklogResult<PluginStateSyncBacklogRow>> {
  const row = await getPluginStateSyncBacklog.run(pgDb, { staleAfterSeconds: String(PLUGIN_STATE_SYNC_STALE_SECONDS) })
  return evaluatePluginStateSyncBacklog({
    pending_count: Number(row.pending_count),
    stale_count: Number(row.stale_count),
    oldest_age_seconds: toNumber(row.oldest_age_seconds),
    failed_count: Number(row.failed_count),
  })
}

async function queryUpdatesCachePurgeBacklog(pgDb: ReturnType<typeof getPgExecutor>): Promise<BacklogResult<UpdatesCachePurgeBacklogRow>> {
  const row = await getUpdatesCachePurgeBacklog.run(pgDb, { staleAfterSeconds: String(UPDATES_CACHE_PURGE_STALE_SECONDS) })
  return evaluateUpdatesCachePurgeBacklog({
    pending_count: Number(row.pending_count),
    stale_count: Number(row.stale_count),
    oldest_overdue_seconds: toNumber(row.oldest_overdue_seconds),
  })
}

/** Primary-side checks: its own marker age and both backlogs. A failed query is a failed check. */
async function queryPrimaryChecks(
  c: Context,
  pgDb: ReturnType<typeof getPgExecutor>,
): Promise<{ primaryMarkerAgeSeconds: number | null, backlogs: BacklogsResult }> {
  const [markerSettled, pluginStateSettled, purgeSettled] = await Promise.allSettled([
    queryFreshnessRow(pgDb),
    queryPluginStateSyncBacklog(pgDb),
    queryUpdatesCachePurgeBacklog(pgDb),
  ])
  const failures = [
    ['replication_primary_marker_check_failed', markerSettled],
    ['replication_plugin_state_backlog_check_failed', pluginStateSettled],
    ['replication_purge_backlog_check_failed', purgeSettled],
  ] as const
  for (const [message, settled] of failures) {
    if (settled.status === 'rejected')
      cloudlogErr({ requestId: c.get('requestId'), message, error: settled.reason })
  }
  return {
    primaryMarkerAgeSeconds: markerSettled.status === 'fulfilled' ? markerSettled.value.marker_age_seconds : null,
    backlogs: combineBacklogs(
      pluginStateSettled.status === 'fulfilled' ? pluginStateSettled.value : failedBacklog(PLUGIN_STATE_SYNC_STALE_SECONDS),
      purgeSettled.status === 'fulfilled' ? purgeSettled.value : failedBacklog(UPDATES_CACHE_PURGE_STALE_SECONDS),
    ),
  }
}

async function countAppVersions(pgDb: ReturnType<typeof getPgExecutor>): Promise<number> {
  const total = await appVersionsRef.extend(countRows()).run(pgDb)
  const count = toNumber(total)
  if (count === null)
    throw new Error('app_versions count missing')
  return count
}

async function queryDataCanary(
  primaryPgSession: ReturnType<typeof getPgExecutor>,
  replicaPgSession: ReturnType<typeof getPgExecutor>,
  allowLongOkTtl: boolean,
): Promise<Omit<DataCanaryResult, 'cached' | 'expires_at'> & { expiresAt: number, ttlSeconds: number }> {
  const [primaryCount, replicaCount] = await Promise.all([
    countAppVersions(primaryPgSession),
    countAppVersions(replicaPgSession),
  ])
  const evaluation = evaluateAppVersionsCanary(primaryCount, replicaCount)
  const now = Date.now()
  const checkedAt = new Date(now).toISOString()
  const ttlSeconds = dataCanaryTtlSeconds(evaluation.status, allowLongOkTtl)
  const expiresAt = now + ttlSeconds * 1000

  return {
    status: evaluation.status,
    table: DATA_CANARY_TABLE,
    primary_count: primaryCount,
    replica_count: replicaCount,
    diff: evaluation.diff,
    diff_percent: evaluation.diff_percent,
    threshold_percent: DATA_CANARY_THRESHOLD_PERCENT,
    checked_at: checkedAt,
    expiresAt,
    ttlSeconds,
    reasons: evaluation.reasons,
  }
}

export async function getCachedDataCanary(
  c: Context,
  primaryPgSession: ReturnType<typeof getPgExecutor>,
  replicaPgSession: ReturnType<typeof getPgExecutor>,
  replicaSource: string,
  options?: { routedToPrimary?: boolean, replicaIdentityVerified?: boolean },
): Promise<DataCanaryResult> {
  if (options?.routedToPrimary)
    return skippedDataCanary('replica_routed_to_primary')

  const allowLongOkTtl = options?.replicaIdentityVerified ?? false
  const cacheKey = `app_versions:${replicaSource}`
  const memoryEntry = getFreshDataCanaryMemoryEntry(cacheKey)
  if (memoryEntry)
    return memoryEntry

  const existingQuery = dataCanaryInflight.get(cacheKey)
  if (existingQuery)
    return existingQuery

  const cacheHelper = new CacheHelper(c)
  const cacheRequest = cacheHelper.buildRequest('/cache/replication-data-canary', { source: cacheKey })
  const cachedEntry = await cacheHelper.matchJson<DataCanaryCacheEntry>(cacheRequest, {
    timeoutMs: DATA_CANARY_CACHE_TIMEOUT_MS,
  })

  if (cachedEntry && cachedEntry.expiresAt > Date.now()) {
    setDataCanaryMemoryEntry(cacheKey, cachedEntry)
    const { expiresAt: _expiresAt, ...payload } = cachedEntry
    return { ...payload, cached: true }
  }

  const existingQueryAfterCache = dataCanaryInflight.get(cacheKey)
  if (existingQueryAfterCache)
    return existingQueryAfterCache

  const query = queryDataCanary(primaryPgSession, replicaPgSession, allowLongOkTtl)
    .then(async (result) => {
      const cacheEntry: DataCanaryCacheEntry = {
        status: result.status,
        table: result.table,
        primary_count: result.primary_count,
        replica_count: result.replica_count,
        diff: result.diff,
        diff_percent: result.diff_percent,
        threshold_percent: result.threshold_percent,
        checked_at: result.checked_at,
        expires_at: new Date(result.expiresAt).toISOString(),
        expiresAt: result.expiresAt,
        reasons: result.reasons,
      }
      setDataCanaryMemoryEntry(cacheKey, cacheEntry)
      await cacheHelper.putJson(cacheRequest, cacheEntry, result.ttlSeconds, { timeoutMs: DATA_CANARY_CACHE_TIMEOUT_MS })
      const { expiresAt: _expiresAt, ...payload } = cacheEntry
      return { ...payload, cached: false }
    })
    .finally(() => {
      dataCanaryInflight.delete(cacheKey)
    })

  dataCanaryInflight.set(cacheKey, query)
  return query
}

function skippedDataCanary(reason: string): DataCanaryResult {
  const checkedAt = new Date().toISOString()
  return {
    status: 'skipped',
    table: DATA_CANARY_TABLE,
    primary_count: null,
    replica_count: null,
    diff: null,
    diff_percent: null,
    threshold_percent: DATA_CANARY_THRESHOLD_PERCENT,
    checked_at: checkedAt,
    expires_at: checkedAt,
    cached: false,
    reasons: [reason],
  }
}

const PROBLEM_ALERT_COOLDOWN_SECONDS = 600

/**
 * Posts the failing checks and their reasons to Discord: the OpenStatus alert
 * only says "503". The same set of problems is posted at most once per
 * PROBLEM_ALERT_COOLDOWN_SECONDS per data center, so a 30 s probe does not
 * repeat it.
 */
async function alertReplicationProblems(c: Context, lines: string[], failing: boolean) {
  const signature = lines.join('|')
  const cacheHelper = new CacheHelper(c)
  const cacheRequest = cacheHelper.buildRequest('/cache/replication-problem-alert', { signature })
  if (await cacheHelper.matchJson<{ sent: boolean }>(cacheRequest, { timeoutMs: DATA_CANARY_CACHE_TIMEOUT_MS }))
    return
  // Reserve the cooldown before posting, so neither Discord nor the alert agent
  // gets the same problem set again within the cooldown, even if a post
  // fails: the OpenStatus alert still fires on its own. Best effort: two
  // concurrent probes may both post once.
  await cacheHelper.putJson(cacheRequest, { sent: true }, PROBLEM_ALERT_COOLDOWN_SECONDS, { timeoutMs: DATA_CANARY_CACHE_TIMEOUT_MS })
  await sendDiscordAlert(c, {
    content: failing ? '🚨 **/replication is failing**' : '⚠️ **/replication warning**',
    embeds: [{
      title: failing ? 'Verify replication: failing checks' : 'Verify replication: warnings',
      description: lines.map(line => `• ${line}`).join('\n').slice(0, 3900),
      color: failing ? 0xFF0000 : 0xFFA500,
      timestamp: new Date().toISOString(),
      fields: [{ name: 'Request ID', value: String(c.get('requestId') ?? 'unknown'), inline: true }],
    }],
  })
}

export const app = honoFactory.createApp()

app.use('*', useCors)

app.get('/', async (c) => {
  await validatePlatformAdminOrApiSecret(c, {
    logPrefix: 'replication',
    forbiddenMessage: 'Not admin - only admin users can access replication status',
  })

  const thresholdSeconds = DEFAULT_THRESHOLD_SECONDS
  const thresholdBytes = DEFAULT_THRESHOLD_BYTES

  const pgClient = await getPgClient(c, false)
  const pgDb = getPgExecutor(pgClient)
  let replicaPgClient: Awaited<ReturnType<typeof getPgClient>> | null = null

  try {
    const { rows, mode } = await executeReplicationQuery({ requestId: c.get('requestId') }, pgDb)

    const slots: ReplicationSlotLag[] = rows.map((row: any) => {
      const lagSeconds = toNumber(row.lag_seconds)
      const lagSecondsEst = toNumber(row.lag_seconds_est)
      const lagBytes = toNumber(row.lag_bytes)
      const active = Boolean(row.active)

      let effectiveLagSeconds = lagSeconds ?? lagSecondsEst
      if (effectiveLagSeconds === null && lagBytes === 0)
        effectiveLagSeconds = 0

      const reasons: string[] = []
      if (!active)
        reasons.push('inactive')
      if (effectiveLagSeconds === null) {
        if (lagBytes === null) {
          reasons.push('lag_unknown')
        }
        else if (lagBytes > thresholdBytes) {
          reasons.push('lag_bytes_threshold_exceeded')
        }
      }
      else if (effectiveLagSeconds > thresholdSeconds) {
        reasons.push('lag_threshold_exceeded')
      }

      const status: SlotStatus = reasons.length > 0 ? 'ko' : 'ok'

      return {
        slot_name: row.slot_name,
        active,
        confirmed_flush_lsn: row.confirmed_flush_lsn ?? null,
        restart_lsn: row.restart_lsn ?? null,
        lag_bytes: lagBytes,
        slot_lag: row.slot_lag ?? null,
        lag_seconds: lagSeconds,
        lag_seconds_est: lagSecondsEst,
        effective_lag_seconds: effectiveLagSeconds,
        lag_minutes: effectiveLagSeconds !== null ? Number((effectiveLagSeconds / 60).toFixed(2)) : null,
        status,
        reasons,
      }
    })

    const activeCount = slots.filter(slot => slot.active).length
    const inactiveCount = slots.length - activeCount
    const maxLagSlot = slots.reduce<{ slot: string | null, lag: number | null }>((acc, slot) => {
      if (slot.effective_lag_seconds === null)
        return acc
      if (acc.lag === null || slot.effective_lag_seconds > acc.lag) {
        return { slot: slot.slot_name, lag: slot.effective_lag_seconds }
      }
      return acc
    }, { slot: null, lag: null })

    const primaryChecks = queryPrimaryChecks(c, pgDb)
    let dataCanary = skippedDataCanary('no_replica_connection')
    let replicaFreshnessRow: ReplicaFreshnessRow | null = null
    let freshness: ReplicaFreshnessResult = skippedReplicaFreshness('no_replica_connection')
    let routedToPrimary = false
    let replicaRouting = evaluateReplicaRouting(false, false, false)

    try {
      replicaPgClient = await getPgClient(c, selectReplicaAccess(c.env))
      const replicaSource = c.res.headers.get('X-Database-Source') ?? ''
      if (!isReplicaDatabaseSource(replicaSource)) {
        dataCanary = skippedDataCanary('no_replica_connection')
      }
      else {
        const replicaPgSession = getPgExecutor(replicaPgClient)
        try {
          replicaFreshnessRow = await queryFreshnessRow(replicaPgSession)
        }
        catch (error) {
          cloudlogErr({ requestId: c.get('requestId'), message: 'replication_freshness_check_failed', error })
          freshness = skippedReplicaFreshness('replica_check_failed', 'ko')
        }
        routedToPrimary = replicaFreshnessRow !== null && !replicaFreshnessRow.in_recovery
        // Run after the routing check so a replica session routed to the primary
        // skips the canary instead of caching a primary-vs-primary 'ok' for 1 hour,
        // and unknown routing caps any 'ok' cache TTL at 5 minutes.
        try {
          dataCanary = await getCachedDataCanary(c, pgDb, replicaPgSession, replicaSource, {
            routedToPrimary,
            replicaIdentityVerified: replicaFreshnessRow?.in_recovery === true,
          })
        }
        catch (error) {
          cloudlogErr({ requestId: c.get('requestId'), message: 'replication_canary_check_failed', error })
          dataCanary = {
            ...skippedDataCanary('replica_check_failed'),
            status: 'ko',
          }
        }
        // Last replica statement: terminating the session ends this Client.
        // Only the internal API-secret caller (the uptime probe) may end a
        // session; a platform-admin JWT keeps /replication read-only.
        const healed = routedToPrimary && Boolean(c.get('APISecret'))
          ? await terminateIfOnPrimary(c, replicaPgSession)
          : false
        replicaRouting = evaluateReplicaRouting(routedToPrimary, healed, replicaFreshnessRow !== null)
      }
    }
    catch (error) {
      cloudlogErr({ requestId: c.get('requestId'), message: 'replication_replica_check_failed', error })
      dataCanary = {
        ...skippedDataCanary('replica_check_failed'),
        status: 'ko',
      }
      freshness = skippedReplicaFreshness('replica_check_failed', 'ko')
    }

    const { primaryMarkerAgeSeconds, backlogs } = await primaryChecks
    if (replicaFreshnessRow && !routedToPrimary)
      freshness = evaluateReplicaFreshness(replicaFreshnessRow, primaryMarkerAgeSeconds)
    else if (replicaFreshnessRow)
      freshness = skippedReplicaFreshness('replica_routed_to_primary')

    const slotStatus: CheckStatus = evaluateSlotStatus(slots.map(slot => slot.status))
    const failingChecks = [
      slotStatus === 'ko',
      dataCanary.status === 'ko',
      freshness.status === 'ko',
      backlogs.status === 'ko',
    ]
    // Intentionally includes every check: /replication is the admin health probe.
    const overallStatus: SlotStatus = failingChecks.some(Boolean) ? 'ko' : 'ok'

    const response = {
      status: overallStatus,
      slot_status: slotStatus,
      estimation_source: mode,
      threshold_seconds: thresholdSeconds,
      threshold_minutes: Number((thresholdSeconds / 60).toFixed(2)),
      threshold_bytes: thresholdBytes,
      checked_at: new Date().toISOString(),
      slot_count: slots.length,
      active_count: activeCount,
      inactive_count: inactiveCount,
      max_lag_seconds: maxLagSlot.lag,
      max_lag_minutes: maxLagSlot.lag !== null ? Number((maxLagSlot.lag / 60).toFixed(2)) : null,
      max_lag_slot: maxLagSlot.slot,
      slots,
      data_canary: dataCanary,
      replica_freshness: freshness,
      replica_routing: replicaRouting,
      backlogs,
    }

    const problems = summarizeReplicationProblems({
      slots: { status: slotStatus, reasons: slots.flatMap(slot => slot.reasons.map(reason => `${slot.slot_name}=${reason}`)) },
      data_canary: dataCanary,
      replica_freshness: freshness,
      replica_routing: replicaRouting,
      plugin_state_sync: backlogs.plugin_state_sync,
      updates_cache_purge: backlogs.updates_cache_purge,
    })
    if (problems.length > 0) {
      await backgroundTask(c, alertReplicationProblems(c, problems, overallStatus === 'ko').catch((error) => {
        cloudlogErr({ requestId: c.get('requestId'), message: 'replication_problem_alert_failed', error })
      }))
    }

    return c.json(response, overallStatus === 'ok' ? 200 : 503)
  }
  catch (error) {
    logPgError(c, 'replication_lag', error)
    cloudlogErr({ requestId: c.get('requestId'), message: 'replication_lag_error', error })
    return c.json({
      status: 'ko',
      error: 'replication_lag_error',
      message: 'Failed to fetch replication lag',
      threshold_seconds: thresholdSeconds,
      threshold_minutes: Number((thresholdSeconds / 60).toFixed(2)),
      threshold_bytes: thresholdBytes,
      checked_at: new Date().toISOString(),
      slot_count: 0,
      active_count: 0,
      inactive_count: 0,
      max_lag_seconds: null,
      max_lag_minutes: null,
      max_lag_slot: null,
      slots: [],
      slot_status: 'ko',
      data_canary: skippedDataCanary('replication_lag_error'),
      replica_freshness: skippedReplicaFreshness('replication_lag_error'),
    }, 500)
  }
  finally {
    await closeClient(c, pgClient)
    if (replicaPgClient)
      await closeClient(c, replicaPgClient)
  }
})
