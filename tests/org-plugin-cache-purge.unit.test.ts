import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  listOrgAppIds: vi.fn(),
  enqueue: vi.fn(),
  hasPurgeTarget: vi.fn(),
  nudge: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/utils/logging.ts', () => ({ cloudlog: vi.fn(), cloudlogErr: vi.fn(), serializeError: vi.fn(error => error) }))
vi.mock('../supabase/functions/_backend/utils/cloudflare_cache_purge.ts', () => ({ listOrgAppIds: mocks.listOrgAppIds }))
vi.mock('../supabase/functions/_backend/triggers/updates_cache_purge.ts', () => ({
  enqueueUpdatesEdgeCachePurge: mocks.enqueue,
  hasPurgeTarget: mocks.hasPurgeTarget,
  nudgeUpdatesCachePurgeDrain: mocks.nudge,
}))

const { purgeOrgPluginCaches } = await import('../supabase/functions/_backend/utils/org_plugin_cache_purge.ts')
const c = { get: () => 'req-1' } as any

describe('purgeOrgPluginCaches', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.enqueue.mockResolvedValue(true)
    mocks.hasPurgeTarget.mockReturnValue(true)
  })

  it('queues the updates edge cache and plugin state purges for every app of the org, then drains', async () => {
    mocks.listOrgAppIds.mockResolvedValue(['com.example.a', 'com.example.b'])

    await expect(purgeOrgPluginCaches(c, 'org-1')).resolves.toBe(true)

    expect(mocks.enqueue.mock.calls.map(call => call[2])).toEqual(['app', 'plugin_state', 'plugin_state_snippet'])
    for (const call of mocks.enqueue.mock.calls)
      expect(call[1]).toEqual(['com.example.a', 'com.example.b'])
    expect(mocks.nudge).toHaveBeenCalledTimes(1)
  })

  it('does nothing for an org without apps', async () => {
    mocks.listOrgAppIds.mockResolvedValue([])
    await expect(purgeOrgPluginCaches(c, 'org-1')).resolves.toBe(false)
    expect(mocks.enqueue).not.toHaveBeenCalled()
  })

  it('reports failure but still drains when a scope could not be queued', async () => {
    mocks.listOrgAppIds.mockResolvedValue(['com.example.a'])
    mocks.enqueue.mockResolvedValueOnce(true).mockResolvedValueOnce(false).mockResolvedValueOnce(true)

    await expect(purgeOrgPluginCaches(c, 'org-1')).resolves.toBe(false)

    expect(mocks.enqueue).toHaveBeenCalledTimes(3)
    expect(mocks.nudge).toHaveBeenCalledTimes(1)
  })

  it('never throws when a purge step fails', async () => {
    mocks.listOrgAppIds.mockResolvedValue(['com.example.a'])
    mocks.enqueue.mockRejectedValue(new Error('db down'))
    await expect(purgeOrgPluginCaches(c, 'org-1')).resolves.toBe(false)
  })
})
