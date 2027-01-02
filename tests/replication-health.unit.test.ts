import { describe, expect, it } from 'vitest'
import {
  combineBacklogs,
  evaluatePluginStateSyncBacklog,
  evaluateReplicaFreshness,
  evaluateReplicaRouting,
  evaluateSlotStatus,
  evaluateUpdatesCachePurgeBacklog,
  failedBacklog,
  PLUGIN_STATE_SYNC_STALE_SECONDS,
  REPLICA_FRESHNESS_THRESHOLD_SECONDS,
  summarizeReplicationProblems,
  UPDATES_CACHE_PURGE_STALE_SECONDS,
} from '../backend/functions/_backend/public/replication_health.ts'

const physical = { in_recovery: true, marker_age_seconds: 4, replay_age_seconds: 4 }

describe('replica freshness', () => {
  it('accepts a physical replica with a fresh marker', () => {
    expect(evaluateReplicaFreshness(physical, 2)).toMatchObject({
      status: 'ok',
      replica_type: 'physical',
      marker_age_seconds: 4,
      primary_marker_age_seconds: 2,
      reasons: [],
    })
  })

  it('blames the replica when only the replica marker is stale', () => {
    expect(evaluateReplicaFreshness({ ...physical, marker_age_seconds: 400 }, 3)).toMatchObject({
      status: 'ko',
      reasons: ['replica_behind'],
    })
  })

  it('blames the marker cron when the primary marker is stale too', () => {
    expect(evaluateReplicaFreshness({ ...physical, marker_age_seconds: 400 }, 395).reasons).toEqual(['primary_marker_stale'])
  })

  it('blames the marker cron when the primary marker age is unknown', () => {
    expect(evaluateReplicaFreshness({ ...physical, marker_age_seconds: 400 }, null).reasons).toEqual(['primary_marker_stale'])
  })

  it('fails when the replica has no marker row', () => {
    expect(evaluateReplicaFreshness({ ...physical, marker_age_seconds: null }, 2)).toMatchObject({
      status: 'ko',
      reasons: ['marker_missing'],
    })
  })

  it('uses the threshold as an inclusive bound', () => {
    const atThreshold = { ...physical, marker_age_seconds: REPLICA_FRESHNESS_THRESHOLD_SECONDS }
    expect(evaluateReplicaFreshness(atThreshold, 1).status).toBe('ok')
  })

  it('ignores replay age: an idle primary does not make the replica stale', () => {
    expect(evaluateReplicaFreshness({ ...physical, replay_age_seconds: 3600 }, 2).status).toBe('ok')
  })
})

describe('plugin state sync backlog', () => {
  const healthy = { pending_count: 12, stale_count: 0, oldest_age_seconds: 30, failed_count: 0 }

  it('accepts a moving queue', () => {
    expect(evaluatePluginStateSyncBacklog(healthy)).toMatchObject({
      status: 'ok',
      stale_after_seconds: PLUGIN_STATE_SYNC_STALE_SECONDS,
      reasons: [],
      details: healthy,
    })
  })

  it('fails when changes wait past the threshold (stuck sync, 2026-12-16)', () => {
    expect(evaluatePluginStateSyncBacklog({ ...healthy, pending_count: 500, stale_count: 480, oldest_age_seconds: 7200 })).toMatchObject({
      status: 'ko',
      reasons: ['plugin_state_sync_stale'],
    })
  })

  it('reports failed keys without failing the check', () => {
    const result = evaluatePluginStateSyncBacklog({ ...healthy, failed_count: 3 })
    expect(result.status).toBe('ok')
    expect(result.details?.failed_count).toBe(3)
  })
})

describe('updates cache purge backlog', () => {
  it('accepts an empty or draining queue', () => {
    expect(evaluateUpdatesCachePurgeBacklog({ pending_count: 40, stale_count: 0, oldest_overdue_seconds: 5 })).toMatchObject({
      status: 'ok',
      stale_after_seconds: UPDATES_CACHE_PURGE_STALE_SECONDS,
    })
    expect(evaluateUpdatesCachePurgeBacklog({ pending_count: 0, stale_count: 0, oldest_overdue_seconds: null }).status).toBe('ok')
  })

  it('fails when due purges go unclaimed past the threshold', () => {
    expect(evaluateUpdatesCachePurgeBacklog({ pending_count: 40, stale_count: 2, oldest_overdue_seconds: 900 })).toMatchObject({
      status: 'ko',
      reasons: ['updates_cache_purge_stale'],
    })
  })
})

describe('combined backlogs', () => {
  const okPlugin = evaluatePluginStateSyncBacklog({ pending_count: 0, stale_count: 0, oldest_age_seconds: null, failed_count: 0 })
  const okPurge = evaluateUpdatesCachePurgeBacklog({ pending_count: 0, stale_count: 0, oldest_overdue_seconds: null })

  it('is ok only when both backlogs are ok', () => {
    expect(combineBacklogs(okPlugin, okPurge).status).toBe('ok')
    expect(combineBacklogs(okPlugin, failedBacklog(UPDATES_CACHE_PURGE_STALE_SECONDS)).status).toBe('ko')
  })

  it('treats a failed backlog query as a failure, not as healthy', () => {
    expect(failedBacklog(PLUGIN_STATE_SYNC_STALE_SECONDS)).toMatchObject({
      status: 'ko',
      reasons: ['check_failed'],
      details: null,
    })
  })
})

describe('logical slot status', () => {
  it('skips when the primary has no logical slots (physical replicas)', () => {
    expect(evaluateSlotStatus([])).toBe('skipped')
  })

  it('still fails when an existing logical slot is unhealthy', () => {
    expect(evaluateSlotStatus(['ok', 'ko'])).toBe('ko')
    expect(evaluateSlotStatus(['ok'])).toBe('ok')
  })
})

describe('replica binding routed to the primary', () => {
  it('reports misrouting as a warning that does not fail the probe', () => {
    expect(evaluateReplicaRouting(true, true, true)).toEqual({
      status: 'warning',
      routed_to_primary: true,
      healed: true,
      reasons: ['replica_routed_to_primary'],
    })
    expect(evaluateReplicaRouting(false, false, true).status).toBe('ok')
    expect(evaluateReplicaRouting(false, false, false).status).toBe('skipped')
  })
})

describe('replication problem summary for Discord', () => {
  it('lists failing checks with their reasons and skips healthy ones', () => {
    expect(summarizeReplicationProblems({
      slots: { status: 'skipped', reasons: [] },
      replica_freshness: { status: 'ko', reasons: ['replica_behind'] },
      data_canary: { status: 'ok', reasons: [] },
      updates_cache_purge: { status: 'ko', reasons: ['updates_cache_purge_stale'] },
      replica_routing: { status: 'warning', reasons: ['replica_routed_to_primary'] },
      missing: undefined,
    })).toEqual([
      'replica_freshness: replica_behind',
      'updates_cache_purge: updates_cache_purge_stale',
      'replica_routing (warning): replica_routed_to_primary',
    ])
  })

  it('returns nothing when every check passes', () => {
    expect(summarizeReplicationProblems({ replica_freshness: { status: 'skipped', reasons: ['no_replica_connection'] } })).toEqual([])
  })
})
