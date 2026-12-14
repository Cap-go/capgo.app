import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  user: { id: 'user-1' } as { id: string } | null,
}))

vi.mock('~/services/console', () => ({ useConsole: () => ({ rpc: mocks.rpc }) }))
vi.mock('~/stores/main', () => ({ useMainStore: () => ({ user: mocks.user }) }))

const { invalidatePermissionCache } = await import('../src/services/permissions')
const { executeCompatibilityRollbacks, getPermittedRollbackChannelIds } = await import('../src/services/compatibilityRollback')
const { findBillableFallbackOrg } = await import('../src/services/billableFallbackOrg')

interface BatchEntry {
  key: string
  permission_key: string
  org_id: string | null
  app_id: string | null
  channel_id: number | null
  user_id?: string
}

function mockBatchRpc(isAllowed: (entry: BatchEntry) => boolean) {
  mocks.rpc.mockImplementation(async (name: string, args: { p_checks: BatchEntry[] }) => {
    if (name !== 'rbac_check_permissions')
      throw new Error(`unexpected rpc ${name}`)
    return {
      data: args.p_checks.map((entry, idx) => ({ idx, key: entry.key, allowed: isAllowed(entry) })),
      error: null,
    }
  })
}

function batchCalls() {
  return mocks.rpc.mock.calls.filter(([name]) => name === 'rbac_check_permissions')
}

beforeEach(() => {
  mocks.rpc.mockReset()
  mocks.user = { id: 'user-1' }
  invalidatePermissionCache()
})

describe('parallel compatibility rollback permission checks', () => {
  it('coalesces 20 channel permission checks into 1 batched rbac_check_permissions RPC', async () => {
    mockBatchRpc(entry =>
      entry.permission_key === 'channel.promote_bundle' && (entry.channel_id ?? 0) % 2 === 0,
    )

    const targets = Array.from({ length: 20 }, (_, index) => ({
      channelId: index + 1,
      channelName: `channel-${index + 1}`,
      versionId: 100 + index,
      versionName: `1.0.${index}`,
    }))

    const permitted = await getPermittedRollbackChannelIds(targets)

    expect(batchCalls()).toHaveLength(1)
    expect(batchCalls()[0][1].p_checks).toHaveLength(20)
    expect([...permitted].sort((a, b) => a - b)).toEqual([2, 4, 6, 8, 10, 12, 14, 16, 18, 20])
  })

  it('returns an empty set with 0 RPCs when targets is empty', async () => {
    const permitted = await getPermittedRollbackChannelIds([])
    expect(permitted.size).toBe(0)
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('batches re-checks into 1 RPC, updates permitted channels concurrently, and preserves target order in outcomes', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      // Channels 1, 3, 4, 5 allowed; channel 2 revoked; channel 6..12 allowed
      mockBatchRpc(entry =>
        entry.permission_key === 'channel.promote_bundle' && entry.channel_id !== 2,
      )

      const targets = Array.from({ length: 12 }, (_, index) => ({
        channelId: index + 1,
        channelName: `ch-${index + 1}`,
        versionId: 200 + index,
        versionName: `2.0.${index}`,
      }))

      let inFlight = 0
      let maxInFlight = 0
      const updatedIds: number[] = []

      const result = await executeCompatibilityRollbacks(targets, async (target) => {
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        updatedIds.push(target.channelId)
        // Deliberately vary completion times so reverse-finishing updates prove order preservation.
        await new Promise(resolve => setTimeout(resolve, (15 - target.channelId) * 2))
        inFlight -= 1
        if (target.channelId === 4)
          return { error: { message: 'db error' } }
        if (target.channelId === 7)
          throw new Error('network error')
        return { error: null }
      })

      expect(batchCalls()).toHaveLength(1)
      expect(batchCalls()[0][1].p_checks).toHaveLength(12)
      // Denied channel 2 must not be updated.
      expect(updatedIds).not.toContain(2)
      expect(updatedIds).toHaveLength(11)
      // Updates ran concurrently rather than strictly sequentially.
      expect(maxInFlight).toBeGreaterThan(1)
      // Exact input order preserved in both lists despite out-of-order completion.
      expect(result.failedChannels).toEqual(['ch-2', 'ch-4', 'ch-7'])
      expect(result.rolledBackChannels).toEqual([
        'ch-1',
        'ch-3',
        'ch-5',
        'ch-6',
        'ch-8',
        'ch-9',
        'ch-10',
        'ch-11',
        'ch-12',
      ])
    }
    finally {
      errorSpy.mockRestore()
    }
  })
})

describe('parallel billable fallback org lookup', () => {
  it('coalesces 20 candidate org checks into 1 batched RPC and picks the highest app_count match', async () => {
    const allowedOrgIds = new Set(['org-5', 'org-14', 'org-19'])
    mockBatchRpc(entry =>
      entry.permission_key === 'org.read_billing' && allowedOrgIds.has(entry.org_id ?? ''),
    )

    // Intentionally unsorted input with distinct app_count values
    const orgs = Array.from({ length: 20 }, (_, index) => ({
      gid: `org-${index + 1}`,
      name: `Org ${index + 1}`,
      // org-14 gets highest app_count among allowed (50), org-5 gets 30, org-19 gets 10;
      // org-1 (denied) gets 100 so the lookup must skip it.
      app_count: index === 0 ? 100 : index === 13 ? 50 : index === 4 ? 30 : index === 18 ? 10 : index,
    }))

    const fallback = await findBillableFallbackOrg(orgs)

    expect(batchCalls()).toHaveLength(1)
    expect(batchCalls()[0][1].p_checks).toHaveLength(20)
    expect(fallback?.gid).toBe('org-14')
  })

  it('preserves candidate priority order on app_count ties when multiple orgs have org.read_billing', async () => {
    const allowedOrgIds = new Set(['org-b', 'org-c', 'org-d'])
    mockBatchRpc(entry =>
      entry.permission_key === 'org.read_billing' && allowedOrgIds.has(entry.org_id ?? ''),
    )

    const orgs = [
      { gid: 'org-a', app_count: 10 }, // denied, highest count
      { gid: 'org-b', app_count: 5 }, // allowed, first tie at 5
      { gid: 'org-c', app_count: 5 }, // allowed, second tie at 5
      { gid: 'org-d', app_count: 2 }, // allowed, lower count
    ]

    const fallback = await findBillableFallbackOrg(orgs)

    expect(batchCalls()).toHaveLength(1)
    expect(fallback?.gid).toBe('org-b')
  })

  it('returns undefined when no org grants org.read_billing (still only 1 RPC)', async () => {
    mockBatchRpc(() => false)

    const orgs = Array.from({ length: 10 }, (_, index) => ({
      gid: `org-${index + 1}`,
      app_count: index,
    }))

    const fallback = await findBillableFallbackOrg(orgs)

    expect(batchCalls()).toHaveLength(1)
    expect(batchCalls()[0][1].p_checks).toHaveLength(10)
    expect(fallback).toBeUndefined()
  })

  it('returns undefined with 0 RPCs when candidate list is empty', async () => {
    const fallback = await findBillableFallbackOrg([])
    expect(fallback).toBeUndefined()
    expect(mocks.rpc).not.toHaveBeenCalled()
  })
})
