/**
 * Health rules for /replication that fit a physical-replica setup
 * (PlanetScale, since 2026-12-16): replica freshness from the commit marker,
 * and the plugin-state sync and /updates cache purge backlogs on the primary.
 * Pure functions only: replication.ts runs the queries.
 */

export type CheckStatus = 'ok' | 'ko' | 'skipped'

/** Marker age past which a replica counts as behind. The primary cron touches it every 10 s. */
export const REPLICA_FRESHNESS_THRESHOLD_SECONDS = 180
/** A plugin-state change waiting longer than this (since its first claim) means the sync is stuck. */
export const PLUGIN_STATE_SYNC_STALE_SECONDS = 600
/** A due purge left unclaimed this long means the purge drain is stalled (its wake cron runs every 10 s). */
export const UPDATES_CACHE_PURGE_STALE_SECONDS = 300

export interface ReplicaFreshnessRow {
  in_recovery: boolean
  marker_age_seconds: number | null
  replay_age_seconds: number | null
}

export interface ReplicaFreshnessResult {
  status: CheckStatus
  checked_at: string
  threshold_seconds: number
  replica_type: 'physical' | 'logical' | null
  marker_age_seconds: number | null
  primary_marker_age_seconds: number | null
  replay_age_seconds: number | null
  reasons: string[]
}

export interface PluginStateSyncBacklogRow {
  pending_count: number
  stale_count: number
  oldest_age_seconds: number | null
  failed_count: number
}

export interface UpdatesCachePurgeBacklogRow {
  pending_count: number
  stale_count: number
  oldest_overdue_seconds: number | null
}

export interface BacklogResult<Row> {
  status: CheckStatus
  checked_at: string
  stale_after_seconds: number
  reasons: string[]
  details: Row | null
}

export interface BacklogsResult {
  status: CheckStatus
  plugin_state_sync: BacklogResult<PluginStateSyncBacklogRow>
  updates_cache_purge: BacklogResult<UpdatesCachePurgeBacklogRow>
}

/**
 * Fails when the replica's commit marker is older than the threshold. The
 * primary's own marker age says why: stale there too means the marker cron
 * stopped; fresh there means the replica is behind.
 */
export function evaluateReplicaFreshness(
  replica: ReplicaFreshnessRow,
  primaryMarkerAgeSeconds: number | null,
  thresholdSeconds = REPLICA_FRESHNESS_THRESHOLD_SECONDS,
  checkedAt = new Date().toISOString(),
): ReplicaFreshnessResult {
  const reasons: string[] = []
  if (replica.marker_age_seconds === null)
    reasons.push('marker_missing')
  else if (replica.marker_age_seconds > thresholdSeconds)
    reasons.push(primaryMarkerAgeSeconds === null || primaryMarkerAgeSeconds > thresholdSeconds ? 'primary_marker_stale' : 'replica_behind')

  return {
    status: reasons.length > 0 ? 'ko' : 'ok',
    checked_at: checkedAt,
    threshold_seconds: thresholdSeconds,
    replica_type: replica.in_recovery ? 'physical' : 'logical',
    marker_age_seconds: replica.marker_age_seconds,
    primary_marker_age_seconds: primaryMarkerAgeSeconds,
    replay_age_seconds: replica.replay_age_seconds,
    reasons,
  }
}

/**
 * Fails when a plugin-state change has waited past the threshold.
 * plugin_state_sync_failed is reported only: its rows stay until a manual
 * full repair, so gating on it would keep the monitor red for days.
 */
export function evaluatePluginStateSyncBacklog(
  row: PluginStateSyncBacklogRow,
  staleAfterSeconds = PLUGIN_STATE_SYNC_STALE_SECONDS,
  checkedAt = new Date().toISOString(),
): BacklogResult<PluginStateSyncBacklogRow> {
  const reasons = row.stale_count > 0 ? ['plugin_state_sync_stale'] : []
  return {
    status: reasons.length > 0 ? 'ko' : 'ok',
    checked_at: checkedAt,
    stale_after_seconds: staleAfterSeconds,
    reasons,
    details: row,
  }
}

/** Fails when a due purge has gone unclaimed past the threshold. */
export function evaluateUpdatesCachePurgeBacklog(
  row: UpdatesCachePurgeBacklogRow,
  staleAfterSeconds = UPDATES_CACHE_PURGE_STALE_SECONDS,
  checkedAt = new Date().toISOString(),
): BacklogResult<UpdatesCachePurgeBacklogRow> {
  const reasons = row.stale_count > 0 ? ['updates_cache_purge_stale'] : []
  return {
    status: reasons.length > 0 ? 'ko' : 'ok',
    checked_at: checkedAt,
    stale_after_seconds: staleAfterSeconds,
    reasons,
    details: row,
  }
}

/** Result for a backlog query that threw: counted as a failure, never as healthy. */
export function failedBacklog<Row>(staleAfterSeconds: number, checkedAt = new Date().toISOString()): BacklogResult<Row> {
  return {
    status: 'ko',
    checked_at: checkedAt,
    stale_after_seconds: staleAfterSeconds,
    reasons: ['check_failed'],
    details: null,
  }
}

export function combineBacklogs(
  pluginStateSync: BacklogResult<PluginStateSyncBacklogRow>,
  updatesCachePurge: BacklogResult<UpdatesCachePurgeBacklogRow>,
): BacklogsResult {
  const failing = pluginStateSync.status === 'ko' || updatesCachePurge.status === 'ko'
  return {
    status: failing ? 'ko' : 'ok',
    plugin_state_sync: pluginStateSync,
    updates_cache_purge: updatesCachePurge,
  }
}

export function skippedReplicaFreshness(reason: string, status: CheckStatus = 'skipped', checkedAt = new Date().toISOString()): ReplicaFreshnessResult {
  return {
    status,
    checked_at: checkedAt,
    threshold_seconds: REPLICA_FRESHNESS_THRESHOLD_SECONDS,
    replica_type: null,
    marker_age_seconds: null,
    primary_marker_age_seconds: null,
    replay_age_seconds: null,
    reasons: [reason],
  }
}

/**
 * Logical slots on the primary. None at all is normal with physical replicas
 * (skipped); a slot that exists must be healthy, because an idle or lagging
 * logical slot keeps WAL on the primary.
 */
export function evaluateSlotStatus(slotStatuses: ReadonlyArray<'ok' | 'ko'>): CheckStatus {
  if (slotStatuses.length === 0)
    return 'skipped'
  return slotStatuses.includes('ko') ? 'ko' : 'ok'
}

/** Which Postgres server a session runs on: the same statement answers all three. */
export interface ServerIdentityRow {
  in_recovery: boolean
  server_addr: string | null
  started_at: string | null
}

export interface ReplicaRoutingResult {
  status: 'ok' | 'warning' | 'skipped'
  routed_to_primary: boolean
  healed: boolean
  reasons: string[]
}

/**
 * True when the replica binding's session runs on the primary itself.
 * PlanetScale sends `|replica` logins to the primary while no replica is up
 * (failover, restart), and Hyperdrive keeps those pooled connections after
 * the replicas return. Such a session is not a logical subscriber: it has
 * no subscription and the same server address and start time as the primary.
 */
export function isRoutedToPrimary(replica: ServerIdentityRow | null, primary: ServerIdentityRow | null): boolean {
  if (!replica || !primary || replica.in_recovery || primary.in_recovery)
    return false
  return replica.server_addr !== null
    && replica.server_addr === primary.server_addr
    && replica.started_at !== null
    && replica.started_at === primary.started_at
}

/**
 * True when both identity queries succeeded and confirm the replica session is
 * on a different Postgres server than the primary (a physical standby in
 * recovery, or a distinct server_addr / started_at pair). Returns false when
 * either identity is missing or incomplete so unknown routing is not treated
 * as verified.
 */
export function isReplicaIdentityDistinct(
  replica: ServerIdentityRow | null,
  primary: ServerIdentityRow | null,
): boolean {
  if (!replica || !primary)
    return false
  if (replica.started_at === null || primary.started_at === null)
    return false
  if (replica.in_recovery && !primary.in_recovery)
    return true
  if (replica.server_addr === null || primary.server_addr === null)
    return false
  return replica.server_addr !== primary.server_addr || replica.started_at !== primary.started_at
}

/**
 * Reads still return primary data, so a misrouted session is a warning, not a
 * replication failure; for the internal API-secret caller, /replication
 * terminates that session so Hyperdrive reconnects through `|replica`.
 */
export function evaluateReplicaRouting(routedToPrimary: boolean, healed: boolean, identityKnown: boolean): ReplicaRoutingResult {
  if (!identityKnown)
    return { status: 'skipped', routed_to_primary: false, healed: false, reasons: ['identity_unknown'] }
  if (!routedToPrimary)
    return { status: 'ok', routed_to_primary: false, healed: false, reasons: [] }
  return { status: 'warning', routed_to_primary: true, healed, reasons: ['replica_routed_to_primary'] }
}

interface CheckSummary {
  status: string
  reasons?: string[]
}

/**
 * One line per failing check with its reasons ("subscription: no_subscription"),
 * plus misrouting warnings. OpenStatus alerts show only the HTTP status of a
 * 503, so /replication posts these lines to Discord itself.
 */
export function summarizeReplicationProblems(checks: Record<string, CheckSummary | undefined>): string[] {
  const lines: string[] = []
  for (const [name, check] of Object.entries(checks)) {
    if (!check || (check.status !== 'ko' && check.status !== 'warning'))
      continue
    const reasons = check.reasons?.length ? check.reasons.join(', ') : 'failed'
    lines.push(`${name}${check.status === 'warning' ? ' (warning)' : ''}: ${reasons}`)
  }
  return lines
}
