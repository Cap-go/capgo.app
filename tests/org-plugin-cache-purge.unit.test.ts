import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  listOrgAppIds: vi.fn(),
  isEnabled: vi.fn(),
  enqueue: vi.fn(),
  hasPurgeTarget: vi.fn(),
  nudge: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/utils/logging.ts', () => ({ cloudlog: vi.fn(), cloudlogErr: vi.fn(), serializeError: vi.fn(error => error) }))
vi.mock('../supabase/functions/_backend/utils/cloudflare_cache_purge.ts', () => ({ listOrgAppIds: mocks.listOrgAppIds, isUpdatesCachePurgeEnabled: mocks.isEnabled }))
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
    mocks.isEnabled.mockResolvedValue(true)
  })

  it('queues the updates edge cache and plugin state purges for every app of the org, then drains', async () => {
    mocks.listOrgAppIds.mockResolvedValue(['com.example.a', 'com.example.b'])

    await expect(purgeOrgPluginCaches(c, 'org-1')).resolves.toBe(true)

    expect(mocks.enqueue.mock.calls.map(call => call[2])).toEqual(['app', 'plugin_state', 'plugin_state_snippet'])
    for (const call of mocks.enqueue.mock.calls)
      expect(call[1]).toEqual(['com.example.a', 'com.example.b'])
    expect(mocks.nudge).toHaveBeenCalledTimes(1)
  })

  it('honors the updates cache purge rollout switch and queues nothing when it is off', async () => {
    mocks.isEnabled.mockResolvedValue(false)
    mocks.listOrgAppIds.mockResolvedValue(['com.example.a'])

    await expect(purgeOrgPluginCaches(c, 'org-1')).resolves.toBe(false)

    expect(mocks.listOrgAppIds).not.toHaveBeenCalled()
    expect(mocks.enqueue).not.toHaveBeenCalled()
    expect(mocks.nudge).not.toHaveBeenCalled()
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

  it('passes cancellation signal and drain budget through to nudgeUpdatesCachePurgeDrain', async () => {
    mocks.listOrgAppIds.mockResolvedValue(['com.example.a'])
    const controller = new AbortController()

    await expect(purgeOrgPluginCaches(c, 'org-1', controller.signal, 10_000)).resolves.toBe(true)

    expect(mocks.nudge).toHaveBeenCalledWith(c, { budgetMs: 10_000, signal: controller.signal })
  })

  it('settles to false immediately when the abort signal fires during a slow step', async () => {
    const controller = new AbortController()
    mocks.isEnabled.mockImplementation(() => new Promise(() => {}))

    const pending = purgeOrgPluginCaches(c, 'org-1', controller.signal, 10_000)
    controller.abort()

    await expect(pending).resolves.toBe(false)
    expect(mocks.enqueue).not.toHaveBeenCalled()
    expect(mocks.nudge).not.toHaveBeenCalled()
  })
})
