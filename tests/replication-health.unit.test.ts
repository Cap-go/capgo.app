import { describe, expect, it } from 'vitest'
import {
  combineBacklogs,
  evaluatePluginStateSyncBacklog,
  evaluateReplicaFreshness,
  evaluateReplicaRouting,
  evaluateSlotStatus,
  evaluateUpdatesCachePurgeBacklog,
  failedBacklog,
  isReplicaIdentityDistinct,
  isRoutedToPrimary,
  PLUGIN_STATE_SYNC_STALE_SECONDS,
  REPLICA_FRESHNESS_THRESHOLD_SECONDS,
  summarizeReplicationProblems,
  UPDATES_CACHE_PURGE_STALE_SECONDS,
} from '../backend/functions/_backend/public/replication_health.ts'
import { resolveSubscriptionCheck } from '../backend/functions/_backend/public/replication.ts'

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

  it('reports a logical subscriber as logical', () => {
    expect(evaluateReplicaFreshness({ ...physical, in_recovery: false, replay_age_seconds: null }, 2).replica_type).toBe('logical')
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

describe('subscription check on a physical replica', () => {
  const disabledShim = {
    status: 'ko' as const,
    checked_at: '2026-12-16T12:00:00.000Z',
    threshold_seconds: 180,
    subscriptions: [],
    reasons: ['subscription_disabled'],
  }

  it('skips the subscription check on a physical standby (disabled shim is not health)', () => {
    expect(resolveSubscriptionCheck(true, { status: 'fulfilled', value: disabledShim })).toMatchObject({
      status: 'skipped',
      reasons: ['physical_replica'],
    })
  })

  it('skips on a physical standby even if the subscription query failed', () => {
    expect(resolveSubscriptionCheck(true, { status: 'rejected', reason: new Error('boom') }).status).toBe('skipped')
  })

  it('keeps today\'s rule on a logical subscriber', () => {
    expect(resolveSubscriptionCheck(false, { status: 'fulfilled', value: disabledShim })).toBe(disabledShim)
  })

  it('keeps today\'s rule when the replica type is unknown', () => {
    expect(resolveSubscriptionCheck(null, { status: 'fulfilled', value: disabledShim })).toBe(disabledShim)
  })

  it('fails a logical subscriber whose subscription query failed', () => {
    expect(resolveSubscriptionCheck(false, { status: 'rejected', reason: new Error('boom') })).toMatchObject({
      status: 'ko',
      reasons: ['replica_check_failed'],
    })
  })
})

describe('replica binding routed to the primary', () => {
  const primary = { in_recovery: false, server_addr: '10.206.6.45/32', started_at: '2026-12-18 11:51:23.546654+00' }
  const standby = { in_recovery: true, server_addr: '10.206.129.1/32', started_at: '2026-12-18 11:52:26.188936+00' }
  const subscriber = { in_recovery: false, server_addr: '10.1.2.3/32', started_at: '2026-12-01 00:00:00+00' }
  const noSubscription = {
    status: 'ko' as const,
    checked_at: '2026-12-18T12:09:35.263Z',
    threshold_seconds: 180,
    subscriptions: [],
    reasons: ['no_subscription'],
  }

  it('detects a replica session that runs on the primary', () => {
    expect(isRoutedToPrimary(primary, primary)).toBe(true)
  })

  it('does not flag a physical standby or a separate logical subscriber', () => {
    expect(isRoutedToPrimary(standby, primary)).toBe(false)
    expect(isRoutedToPrimary(subscriber, primary)).toBe(false)
  })

  it('does not flag a server restarted at another time on the same address', () => {
    expect(isRoutedToPrimary({ ...primary, started_at: '2026-12-01 00:00:00+00' }, primary)).toBe(false)
  })

  it('does not decide without both identities', () => {
    expect(isRoutedToPrimary(null, primary)).toBe(false)
    expect(isRoutedToPrimary(primary, null)).toBe(false)
    expect(isRoutedToPrimary({ ...primary, server_addr: null }, { ...primary, server_addr: null })).toBe(false)
  })

  it('confirms distinct replica identity only when both servers are known and different', () => {
    expect(isReplicaIdentityDistinct(standby, primary)).toBe(true)
    expect(isReplicaIdentityDistinct(subscriber, primary)).toBe(true)
    expect(isReplicaIdentityDistinct({ ...primary, started_at: '2026-12-01 00:00:00+00' }, primary)).toBe(true)
    expect(isReplicaIdentityDistinct({ ...standby, server_addr: null }, { ...primary, server_addr: null })).toBe(true)

    expect(isReplicaIdentityDistinct(primary, primary)).toBe(false)
    expect(isReplicaIdentityDistinct(null, primary)).toBe(false)
    expect(isReplicaIdentityDistinct(standby, null)).toBe(false)
    expect(isReplicaIdentityDistinct({ ...standby, started_at: null }, primary)).toBe(false)
    expect(isReplicaIdentityDistinct({ ...primary, server_addr: null }, { ...primary, server_addr: null })).toBe(false)
    expect(isReplicaIdentityDistinct({ ...subscriber, server_addr: null }, primary)).toBe(false)
  })

  it('skips the subscription check instead of failing with no_subscription', () => {
    expect(resolveSubscriptionCheck(false, { status: 'fulfilled', value: noSubscription }, true)).toMatchObject({
      status: 'skipped',
      reasons: ['replica_routed_to_primary'],
    })
  })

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
      subscription: { status: 'ko', reasons: ['no_subscription'] },
      data_canary: { status: 'ok', reasons: [] },
      updates_cache_purge: { status: 'ko', reasons: ['updates_cache_purge_stale'] },
      replica_routing: { status: 'warning', reasons: ['replica_routed_to_primary'] },
      missing: undefined,
    })).toEqual([
      'subscription: no_subscription',
      'updates_cache_purge: updates_cache_purge_stale',
      'replica_routing (warning): replica_routed_to_primary',
    ])
  })

  it('returns nothing when every check passes', () => {
    expect(summarizeReplicationProblems({ subscription: { status: 'skipped', reasons: ['physical_replica'] } })).toEqual([])
  })
})
