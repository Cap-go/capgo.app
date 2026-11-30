import { afterEach, describe, expect, it, vi } from 'vitest'
import { getAppStatus, setAppStatus } from '../supabase/functions/_backend/plugin_runtime/utils/appStatus.ts'
import { getDatabaseURL, getReadReplicaBinding } from '../supabase/functions/_backend/plugin_runtime/utils/pg.ts'
import { markPluginStateCohort, readsUseEUReplica } from '../supabase/functions/_backend/plugin_runtime/utils/pluginStateSwitch.ts'
import { resetReplicationLagMemory, setReplicationLagMemoryEntry } from '../supabase/functions/_backend/plugin_runtime/utils/replicaFreshness.ts'

/** A plugin worker request in the AF region (SB_REGION outside workerd) with the AF and EU replicas bound. */
function afContext(env: Record<string, unknown> = {}) {
  return {
    env: {
      HYPERDRIVE_CAPGO_READ_AF: { connectionString: 'postgresql://af' },
      HYPERDRIVE_CAPGO_READ_EU: { connectionString: 'postgresql://eu' },
      PLUGIN_STATE: {},
      ...env,
    },
    req: { url: 'https://plugin.capgo.test/stats', raw: new Request('https://plugin.capgo.test/stats'), header: () => undefined },
    get: () => undefined,
    set: vi.fn(),
    header: vi.fn(),
    res: { headers: new Headers() },
  } as any
}

/** In-memory Cache API stand-in that keeps what was put. */
function stubCaches() {
  const store = new Map<string, Response>()
  const cache = {
    match: vi.fn(async (request: Request) => store.get(request.url)?.clone()),
    put: vi.fn(async (request: Request, response: Response) => {
      store.set(request.url, response.clone())
    }),
    delete: vi.fn(async (request: Request) => store.delete(request.url)),
  }
  vi.stubGlobal('caches', { default: cache, open: vi.fn().mockResolvedValue(cache) })
  return cache
}

describe('plugin state requests read the EU replica', () => {
  afterEach(() => {
    resetReplicationLagMemory()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('keeps the regional replica while the region does not use KV', () => {
    vi.stubEnv('SB_REGION', 'af-south-1')
    vi.stubEnv('PLUGIN_STATE_KV', 'off')
    const c = afContext()
    expect(readsUseEUReplica(c)).toBe(false)
    expect(getDatabaseURL(c, true)).toBe('postgresql://af')
    expect(getReadReplicaBinding(c)).toBe('HYPERDRIVE_CAPGO_READ_AF')
  })

  it('reads EU for every request once the region serves all devices from KV', () => {
    vi.stubEnv('SB_REGION', 'af-south-1')
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    const c = afContext()
    expect(getDatabaseURL(c, true)).toBe('postgresql://eu')
    expect(c.set).toHaveBeenLastCalledWith('databaseSource', 'HYPERDRIVE_CAPGO_READ_EU')
    // Answers filled from it carry the EU replica's lag cap.
    expect(getReadReplicaBinding(c)).toBe('HYPERDRIVE_CAPGO_READ_EU')
  })

  it('moves only the KV share of a partial rollout to EU', () => {
    vi.stubEnv('SB_REGION', 'af-south-1')
    vi.stubEnv('PLUGIN_STATE_KV', '50%')
    const databaseCohort = afContext()
    expect(getDatabaseURL(databaseCohort, true)).toBe('postgresql://af')

    const kvCohort = afContext()
    markPluginStateCohort(kvCohort)
    expect(getDatabaseURL(kvCohort, true)).toBe('postgresql://eu')
    expect(getReadReplicaBinding(kvCohort)).toBe('HYPERDRIVE_CAPGO_READ_EU')
  })

  it('does not depend on the regional replica lag once it reads EU', () => {
    vi.stubEnv('SB_REGION', 'af-south-1')
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    setReplicationLagMemoryEntry('HYPERDRIVE_CAPGO_READ_EU', { status: 'lagging', max_lag_seconds: 6000 })
    expect(getDatabaseURL(afContext(), true)).toBe('postgresql://eu')
  })

  it('stays on the regional replica without an EU binding or without the KV binding', () => {
    vi.stubEnv('SB_REGION', 'af-south-1')
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    expect(getDatabaseURL(afContext({ HYPERDRIVE_CAPGO_READ_EU: undefined }), true)).toBe('postgresql://af')
    expect(getDatabaseURL(afContext({ PLUGIN_STATE: undefined }), true)).toBe('postgresql://af')
  })

  it('leaves the EU region on its own replica', () => {
    vi.stubEnv('SB_REGION', 'eu-west-3')
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    expect(getDatabaseURL(afContext(), true)).toBe('postgresql://eu')
  })
})

describe('unknown app status cache', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  function cacheControlOfLastPut(cache: ReturnType<typeof stubCaches>) {
    const response = cache.put.mock.calls.at(-1)?.[1] as Response | undefined
    return { control: response?.headers.get('Cache-Control'), tag: response?.headers.get('Cache-Tag') }
  }

  it('keeps an unknown app for the on-prem retry window when an apps INSERT can purge it', async () => {
    const cache = stubCaches()
    vi.stubEnv('UPDATES_EDGE_CACHE', 'on')
    vi.stubEnv('CF_CACHE_PURGE_TOKEN', 'token')
    const c = afContext()
    await setAppStatus(c, 'com.unknown.app', 'onprem', true)
    expect(cacheControlOfLastPut(cache)).toEqual({ control: 'public, s-maxage=3600', tag: expect.stringContaining('com.unknown.app') })
    expect((await getAppStatus(c, 'com.unknown.app')).status).toBe('onprem')

    // Known apps keep the short status TTL.
    await setAppStatus(c, 'com.known.app', 'cloud', true)
    expect(cacheControlOfLastPut(cache).control).toBe('public, s-maxage=60')
    await setAppStatus(c, 'com.unpaid.app', 'cancelled', true)
    expect(cacheControlOfLastPut(cache).control).toBe('public, s-maxage=60')
  })

  it('keeps the short TTL when the answer came from a replica measured behind', async () => {
    const cache = stubCaches()
    vi.stubEnv('UPDATES_EDGE_CACHE', 'on')
    vi.stubEnv('CF_CACHE_PURGE_TOKEN', 'token')
    vi.stubEnv('SB_REGION', 'af-south-1')
    try {
      // No database read in this request: the home replica (AF) vouches for the answer.
      setReplicationLagMemoryEntry('HYPERDRIVE_CAPGO_READ_AF', { status: 'lagging', max_lag_seconds: 900 })
      await setAppStatus(afContext(), 'com.new.app', 'onprem', true)
      expect(cacheControlOfLastPut(cache).control).toBe('public, s-maxage=60')

      // The replica this request read is the one that counts.
      setReplicationLagMemoryEntry('HYPERDRIVE_CAPGO_READ_AF', { status: 'ok', max_lag_seconds: 1 })
      setReplicationLagMemoryEntry('HYPERDRIVE_CAPGO_READ_EU', { status: 'lagging', max_lag_seconds: 900 })
      const readEU = { ...afContext(), get: (key: string) => key === 'databaseSource' ? 'HYPERDRIVE_CAPGO_READ_EU' : undefined }
      await setAppStatus(readEU, 'com.new.app', 'onprem', true)
      expect(cacheControlOfLastPut(cache).control).toBe('public, s-maxage=60')

      await setAppStatus(afContext(), 'com.new.app', 'onprem', true)
      expect(cacheControlOfLastPut(cache).control).toBe('public, s-maxage=3600')
    }
    finally {
      resetReplicationLagMemory()
    }
  })

  it('keeps the short TTL when nothing could purge the entry', async () => {
    const cache = stubCaches()
    vi.stubEnv('UPDATES_EDGE_CACHE', 'off')
    await setAppStatus(afContext(), 'com.unknown.app', 'onprem', true)
    expect(cacheControlOfLastPut(cache)).toEqual({ control: 'public, s-maxage=60', tag: null })
  })
})
