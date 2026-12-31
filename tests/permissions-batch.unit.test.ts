import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  user: { id: 'user-1' } as { id: string } | null,
}))

vi.mock('~/services/console', () => ({ useConsole: () => ({ rpc: mocks.rpc }) }))
vi.mock('~/stores/main', () => ({ useMainStore: () => ({ user: mocks.user }) }))

const {
  checkPermissions,
  checkPermissionsBatch,
  checkPermissionsWithStatus,
  invalidatePermissionCache,
  MAX_CONCURRENT_FALLBACK_SINGLE_RPCS,
  MAX_CONCURRENT_PERMISSION_RPCS,
  MAX_PERMISSION_CHECKS_PER_RPC,
  userHasPermission,
  userHasPermissionsBatch,
} = await import('../src/services/permissions')

interface BatchEntry {
  key: string
  permission_key: string
  org_id: string | null
  app_id: string | null
  channel_id: number | null
  user_id?: string
}

// Grants the listed "permission@channelId|appId|orgId" combinations.
function grantBatch(isAllowed: (entry: BatchEntry) => boolean) {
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

describe('console permission batching', () => {
  it('sends every concurrent check in one RPC and keeps per-row results', async () => {
    grantBatch(entry => entry.permission_key === 'channel.read' || entry.channel_id === 2)

    const rows = [1, 2, 3]
    const results = await Promise.all(rows.flatMap(channelId => [
      checkPermissions('channel.read', { channelId }),
      checkPermissions('channel.promote_bundle', { channelId }),
      checkPermissions('channel.delete', { appId: 'com.test.app', channelId }),
    ]))

    expect(batchCalls()).toHaveLength(1)
    expect(batchCalls()[0][1].p_checks).toHaveLength(9)
    expect(results).toEqual([
      true,
      false,
      false,
      true,
      true,
      true,
      true,
      false,
      false,
    ])
  })

  it('maps scope fields and omits user_id for the signed-in user', async () => {
    grantBatch(() => true)
    await checkPermissions('app.read', { orgId: 'org-1', appId: 'com.test.app' })
    expect(batchCalls()[0][1].p_checks).toEqual([{
      key: '0',
      permission_key: 'app.read',
      org_id: 'org-1',
      app_id: 'com.test.app',
      channel_id: null,
    }])
  })

  it('deduplicates identical checks and serves repeats from the cache', async () => {
    grantBatch(() => true)
    await Promise.all([
      checkPermissions('app.read', { appId: 'a' }),
      checkPermissions('app.read', { appId: 'a' }),
    ])
    expect(batchCalls()).toHaveLength(1)
    expect(batchCalls()[0][1].p_checks).toHaveLength(1)

    await checkPermissions('app.read', { appId: 'a' })
    expect(batchCalls()).toHaveLength(1)
  })

  it('settles every caller when the cache is invalidated before the flush', async () => {
    grantBatch(() => true)
    const first = checkPermissions('app.read', { appId: 'a' })
    invalidatePermissionCache()
    const second = checkPermissions('app.read', { appId: 'a' })
    await expect(Promise.all([first, second])).resolves.toEqual([true, true])
    expect(batchCalls()).toHaveLength(1)
    expect(batchCalls()[0][1].p_checks).toHaveLength(1)
  })

  it('re-checks after invalidatePermissionCache and after the user changes', async () => {
    grantBatch(() => true)
    await checkPermissions('app.read', { appId: 'a' })
    invalidatePermissionCache()
    await checkPermissions('app.read', { appId: 'a' })
    expect(batchCalls()).toHaveLength(2)

    mocks.user = { id: 'user-2' }
    await checkPermissions('app.read', { appId: 'a' })
    expect(batchCalls()).toHaveLength(3)
  })

  it('denies without a signed-in user and does not call the API', async () => {
    mocks.user = null
    expect(await checkPermissions('app.read', { appId: 'a' })).toBe(false)
    expect(await checkPermissionsBatch([{ permissions: 'app.read', scope: { appId: 'a' } }])).toEqual([false])
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('keeps ALL / ANY semantics for multi-permission requests', async () => {
    grantBatch(entry => entry.permission_key === 'app.read')
    expect(await checkPermissionsBatch([
      { permissions: ['app.read', 'app.delete'], scope: { appId: 'a' } },
      { permissions: ['app.read', 'app.delete'], scope: { appId: 'a' }, mode: 'any' },
      { permissions: [], scope: { appId: 'a' } },
    ])).toEqual([false, true, false])
    expect(batchCalls()).toHaveLength(1)
  })

  it('splits large batches into RPCs of at most MAX_PERMISSION_CHECKS_PER_RPC entries', async () => {
    grantBatch(entry => (entry.channel_id ?? 0) % 2 === 0)
    const count = MAX_PERMISSION_CHECKS_PER_RPC * 2 + 5
    const results = await checkPermissionsBatch(Array.from({ length: count }, (_, channelId) => ({
      permissions: 'channel.read' as const,
      scope: { channelId },
    })))
    expect(batchCalls().map(([, args]) => args.p_checks.length)).toEqual([
      MAX_PERMISSION_CHECKS_PER_RPC,
      MAX_PERMISSION_CHECKS_PER_RPC,
      5,
    ])
    expect(results.filter(Boolean)).toHaveLength(Math.ceil(count / 2))
  })

  it('runs chunked RPCs in parallel with bounded concurrency and preserves out-of-order result mapping', async () => {
    const fullChunks = MAX_CONCURRENT_PERMISSION_RPCS + 4
    const remainder = 17
    const totalChecks = MAX_PERMISSION_CHECKS_PER_RPC * fullChunks + remainder
    let inFlight = 0
    let maxInFlight = 0
    let callIndex = 0

    mocks.rpc.mockImplementation(async (name: string, args: { p_checks: BatchEntry[] }) => {
      if (name !== 'rbac_check_permissions')
        throw new Error(`unexpected rpc ${name}`)
      const myCall = callIndex++
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      // Reverse latency across chunks so later chunks finish before earlier ones.
      await new Promise(resolve => setTimeout(resolve, (fullChunks + 2 - myCall) * 3))
      inFlight -= 1
      return {
        data: args.p_checks.map((entry, idx) => ({
          idx,
          key: entry.key,
          allowed: (entry.channel_id ?? 0) % 3 === 0,
        })),
        error: null,
      }
    })

    const results = await checkPermissionsBatch(Array.from({ length: totalChecks }, (_, channelId) => ({
      permissions: 'channel.read' as const,
      scope: { channelId },
    })))

    expect(maxInFlight).toBe(MAX_CONCURRENT_PERMISSION_RPCS)
    expect(batchCalls()).toHaveLength(fullChunks + 1)
    expect(batchCalls().map(([, args]) => args.p_checks.length)).toEqual([
      ...Array.from({ length: fullChunks }, () => MAX_PERMISSION_CHECKS_PER_RPC),
      remainder,
    ])
    expect(results).toHaveLength(totalChecks)
    expect(results.every((allowed, channelId) => allowed === (channelId % 3 === 0))).toBe(true)
  })

  it('isolates a failing chunk from succeeding concurrent chunks without corrupting cache', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      let chunk2Fails = true
      mocks.rpc.mockImplementation(async (name: string, args: Record<string, any>) => {
        await new Promise(resolve => setTimeout(resolve, 5))
        if (name === 'rbac_check_permissions') {
          const entries = args.p_checks as BatchEntry[]
          const isChunk2 = chunk2Fails && entries.some(entry => (entry.channel_id ?? -1) >= MAX_PERMISSION_CHECKS_PER_RPC && (entry.channel_id ?? -1) < MAX_PERMISSION_CHECKS_PER_RPC * 2)
          if (isChunk2)
            throw new Error('network drop')
          return {
            data: entries.map((entry, idx) => ({
              idx,
              key: entry.key,
              allowed: (entry.channel_id ?? 0) % 2 === 0,
            })),
            error: null,
          }
        }
        if (name === 'rbac_check_permission')
          throw new Error('network drop')
        throw new Error(`unexpected rpc ${name}`)
      })

      const total = MAX_PERMISSION_CHECKS_PER_RPC * 3
      const results = await checkPermissionsBatch(Array.from({ length: total }, (_, channelId) => ({
        permissions: 'channel.read' as const,
        scope: { channelId },
      })))

      // Chunks 1 and 3 succeed with exact per-item booleans; chunk 2 resolves false.
      for (let id = 0; id < total; id++) {
        const expected = id >= MAX_PERMISSION_CHECKS_PER_RPC && id < MAX_PERMISSION_CHECKS_PER_RPC * 2
          ? false
          : id % 2 === 0
        expect(results[id]).toBe(expected)
      }

      // Chunks 1 and 3 stay cached (0 new RPCs); chunk 2 was evicted and retries.
      mocks.rpc.mockClear()
      expect(await checkPermissions('channel.read', { channelId: 0 })).toBe(true)
      expect(await checkPermissions('channel.read', { channelId: 1 })).toBe(false)
      expect(await checkPermissions('channel.read', { channelId: MAX_PERMISSION_CHECKS_PER_RPC * 2 })).toBe(true)
      expect(mocks.rpc).not.toHaveBeenCalled()

      expect(await checkPermissionsWithStatus('channel.read', { channelId: MAX_PERMISSION_CHECKS_PER_RPC })).toBe('error')
      await expect(
        checkPermissions('channel.read', { channelId: MAX_PERMISSION_CHECKS_PER_RPC }, { throwOnError: true }),
      ).rejects.toThrow('Permission lookup failed')

      // Once the transient failure clears, chunk 2 retries cleanly and caches.
      chunk2Fails = false
      expect(await checkPermissionsWithStatus('channel.read', { channelId: MAX_PERMISSION_CHECKS_PER_RPC })).toBe('allowed')
    }
    finally {
      errorSpy.mockRestore()
    }
  })

  it('deduplicates repeated keys across multi-chunk batches before chunking', async () => {
    let inFlight = 0
    let maxInFlight = 0
    mocks.rpc.mockImplementation(async (name: string, args: { p_checks: BatchEntry[] }) => {
      if (name !== 'rbac_check_permissions')
        throw new Error(`unexpected rpc ${name}`)
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise(resolve => setTimeout(resolve, 10))
      inFlight -= 1
      return {
        data: args.p_checks.map((entry, idx) => ({
          idx,
          key: entry.key,
          allowed: (entry.channel_id ?? 0) % 2 === 0,
        })),
        error: null,
      }
    })

    const uniqueCount = MAX_PERMISSION_CHECKS_PER_RPC * 2 + 5
    const totalRequests = uniqueCount * 4
    const results = await checkPermissionsBatch(Array.from({ length: totalRequests }, (_, idx) => ({
      permissions: 'channel.read' as const,
      scope: { channelId: idx % uniqueCount },
    })))

    expect(batchCalls()).toHaveLength(3)
    expect(batchCalls().map(([, args]) => args.p_checks.length)).toEqual([
      MAX_PERMISSION_CHECKS_PER_RPC,
      MAX_PERMISSION_CHECKS_PER_RPC,
      5,
    ])
    expect(maxInFlight).toBe(3)
    expect(results).toHaveLength(totalRequests)
    expect(results.every((allowed, idx) => allowed === ((idx % uniqueCount) % 2 === 0))).toBe(true)
  })

  it('does not evict a newer cache entry when an earlier in-flight chunk fails after cache invalidation', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const gates: Array<() => void> = []
      let batchCallNum = 0

      mocks.rpc.mockImplementation(async (name: string, args: Record<string, any>) => {
        if (name === 'rbac_check_permissions') {
          batchCallNum += 1
          const myCall = batchCallNum
          const entries = args.p_checks as BatchEntry[]
          if (myCall <= 2) {
            await new Promise<void>(resolve => gates.push(resolve))
            if (myCall === 2)
              return { data: null, error: { message: 'stale chunk failed' } }
          }
          return {
            data: entries.map((entry, idx) => ({ idx, key: entry.key, allowed: true })),
            error: null,
          }
        }
        if (name === 'rbac_check_permission')
          return { data: null, error: { message: 'stale single failed' } }
        throw new Error(`unexpected rpc ${name}`)
      })

      // Launch 2 concurrent chunks for user-1.
      const firstBatchPromise = checkPermissionsBatch(Array.from({ length: MAX_PERMISSION_CHECKS_PER_RPC + 1 }, (_, channelId) => ({
        permissions: 'channel.read' as const,
        scope: { channelId },
      })))

      // Wait until both chunks are in flight.
      await vi.waitFor(() => expect(gates).toHaveLength(2))

      // Switch user / invalidate cache while first batch is still in flight, and cache a fresh check for channelId=200.
      mocks.user = { id: 'user-2' }
      const freshResult = await checkPermissions('channel.read', { channelId: MAX_PERMISSION_CHECKS_PER_RPC })
      expect(freshResult).toBe(true)

      // Now let the stale first batch finish (chunk 2 errors out).
      gates[0]()
      gates[1]()
      const firstResults = await firstBatchPromise
      expect(firstResults[0]).toBe(true)
      expect(firstResults[MAX_PERMISSION_CHECKS_PER_RPC]).toBe(false)

      // User-2's cached entry must still be intact (no extra RPC).
      mocks.rpc.mockClear()
      expect(await checkPermissions('channel.read', { channelId: MAX_PERMISSION_CHECKS_PER_RPC })).toBe(true)
      expect(mocks.rpc).not.toHaveBeenCalled()
    }
    finally {
      errorSpy.mockRestore()
    }
  })

  it('falls back to single checks when the batch RPC fails, without caching errors', async () => {
    mocks.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
      if (name === 'rbac_check_permissions')
        return { data: null, error: { message: 'not allowed' } }
      if (name === 'rbac_check_permission')
        return args.p_app_id === 'b' ? { data: null, error: { message: 'boom' } } : { data: true, error: null }
      throw new Error(`unexpected rpc ${name}`)
    })

    expect(await checkPermissionsBatch([
      { permissions: 'app.read', scope: { appId: 'a' } },
      { permissions: 'app.read', scope: { appId: 'b' } },
    ])).toEqual([true, false])
    expect(mocks.rpc).toHaveBeenCalledWith('rbac_check_permission', {
      p_permission_key: 'app.read',
      p_org_id: undefined,
      p_app_id: 'a',
      p_channel_id: undefined,
    })

    mocks.rpc.mockClear()
    await checkPermissionsBatch([
      { permissions: 'app.read', scope: { appId: 'a' } },
      { permissions: 'app.read', scope: { appId: 'b' } },
    ])
    // The successful result is cached; the errored one is retried.
    expect(batchCalls()).toHaveLength(1)
    expect(batchCalls()[0][1].p_checks).toHaveLength(1)
    expect(batchCalls()[0][1].p_checks[0]).toMatchObject({ app_id: 'b' })
    await expect(checkPermissions('app.read', { appId: 'b' }, { throwOnError: true })).rejects.toThrow('Permission lookup failed')
  })

  it('distinguishes confirmed denial from transient failure in checkPermissionsWithStatus', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      // Both batch and single RPC fail -> 'error', and transient errors are not cached.
      mocks.rpc.mockImplementation(async (name: string) => {
        if (name === 'rbac_check_permissions' || name === 'rbac_check_permission')
          return { data: null, error: { message: 'boom' } }
        throw new Error(`unexpected rpc ${name}`)
      })
      expect(await checkPermissionsWithStatus(['org.update_user_roles', 'org.manage_apikeys'], { orgId: 'org-1' })).toBe('error')

      // Partial failure + confirmed denial in 'all' mode -> 'denied'.
      mocks.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
        if (name === 'rbac_check_permissions')
          return { data: null, error: { message: 'batch down' } }
        if (name === 'rbac_check_permission')
          return args.p_permission_key === 'org.manage_apikeys' ? { data: false, error: null } : { data: null, error: { message: 'boom' } }
        throw new Error(`unexpected rpc ${name}`)
      })
      expect(await checkPermissionsWithStatus(['org.update_user_roles', 'org.manage_apikeys'], { orgId: 'org-1' })).toBe('denied')

      // Any mode: allowed dominates error, otherwise error dominates denial.
      invalidatePermissionCache()
      mocks.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
        if (name === 'rbac_check_permissions')
          return { data: null, error: { message: 'batch down' } }
        if (name === 'rbac_check_permission')
          return args.p_permission_key === 'app.read' ? { data: false, error: null } : { data: null, error: { message: 'boom' } }
        throw new Error(`unexpected rpc ${name}`)
      })
      expect(await checkPermissionsWithStatus(['app.read', 'app.delete'], { appId: 'a' }, { mode: 'any' })).toBe('error')

      // Recovery on retry -> 'allowed'.
      grantBatch(() => true)
      expect(await checkPermissionsWithStatus(['org.update_user_roles', 'org.manage_apikeys'], { orgId: 'org-1' })).toBe('allowed')
    }
    finally {
      errorSpy.mockRestore()
    }
  })

  it('bounds single-check fallback concurrency across concurrent failed chunks', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      let inFlightSingles = 0
      let maxInFlightSingles = 0

      mocks.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
        if (name === 'rbac_check_permissions')
          return { data: null, error: { message: 'batch rpc down' } }
        if (name === 'rbac_check_permission') {
          inFlightSingles += 1
          maxInFlightSingles = Math.max(maxInFlightSingles, inFlightSingles)
          await new Promise(resolve => setTimeout(resolve, 2))
          inFlightSingles -= 1
          const channelId = Number(args.p_channel_id ?? 0)
          return { data: channelId % 2 === 0, error: null }
        }
        throw new Error(`unexpected rpc ${name}`)
      })

      // 3 chunks (420 checks) + an overlapping flush all fail batch RPC concurrently.
      const total = MAX_PERMISSION_CHECKS_PER_RPC * 2 + 20
      const batchPromise = checkPermissionsBatch(Array.from({ length: total }, (_, channelId) => ({
        permissions: 'channel.read' as const,
        scope: { channelId },
      })))
      await new Promise(resolve => setTimeout(resolve, 1))
      const overlappingPromise = checkPermissionsBatch(Array.from({ length: 30 }, (_, idx) => ({
        permissions: 'channel.read' as const,
        scope: { channelId: total + idx },
      })))
      const [results, overlappingResults] = await Promise.all([batchPromise, overlappingPromise])

      expect(batchCalls()).toHaveLength(4)
      expect(maxInFlightSingles).toBe(MAX_CONCURRENT_FALLBACK_SINGLE_RPCS)
      expect(results).toHaveLength(total)
      expect(results.every((allowed, idx) => allowed === (idx % 2 === 0))).toBe(true)
      expect(overlappingResults.every((allowed, idx) => allowed === ((total + idx) % 2 === 0))).toBe(true)
    }
    finally {
      errorSpy.mockRestore()
    }
  })
})

describe('other-member permission batching', () => {
  it('sends user_id and combines member permissions with ANY by default', async () => {
    grantBatch(entry => entry.user_id === 'member-1' && entry.permission_key === 'org.update_user_roles')

    const results = await userHasPermissionsBatch([
      { permissions: ['org.invite_user', 'org.update_user_roles'], userId: 'member-1', scope: { orgId: 'org-1' } },
      { permissions: ['org.invite_user', 'org.update_user_roles'], userId: 'member-2', scope: { orgId: 'org-1' } },
    ])

    expect(results).toEqual([true, false])
    expect(batchCalls()).toHaveLength(1)
    expect(batchCalls()[0][1].p_checks).toHaveLength(4)
    expect(batchCalls()[0][1].p_checks[0]).toMatchObject({ user_id: 'member-1', org_id: 'org-1' })
  })

  it('keeps the self cache separate from other members', async () => {
    grantBatch(entry => !entry.user_id)
    expect(await checkPermissions('org.read', { orgId: 'org-1' })).toBe(true)
    expect(await userHasPermission('org.read', 'member-1', { orgId: 'org-1' })).toBe(false)
    expect(batchCalls()).toHaveLength(2)
  })

  it('denies org-less or user-less member checks without calling the API', async () => {
    expect(await userHasPermission('org.read', 'member-1', {})).toBe(false)
    expect(await userHasPermission('org.read', '', { orgId: 'org-1' })).toBe(false)
    expect(mocks.rpc).not.toHaveBeenCalled()
  })
})
