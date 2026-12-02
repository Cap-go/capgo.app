import { afterEach, describe, expect, it, vi } from 'vitest'
import { getAppStatus, setAppStatus } from '../supabase/functions/_backend/plugin_runtime/utils/appStatus.ts'
import { getDatabaseURL, getPgClient, getReadReplicaBinding, missingAppReadSource, queryAppOwnerPostgres, recordMissingAppRead } from '../supabase/functions/_backend/plugin_runtime/utils/pg.ts'
import { markPluginStateCohort, readsUseEUReplica } from '../supabase/functions/_backend/plugin_runtime/utils/pluginStateSwitch.ts'
import { resetReplicationLagMemory, setReplicationLagMemoryEntry } from '../supabase/functions/_backend/plugin_runtime/utils/replicaFreshness.ts'

/** A plugin worker request in the SA region (SB_REGION outside workerd) with the SA and EU replicas bound. */
function saContext(env: Record<string, unknown> = {}) {
  return {
    env: {
      HYPERDRIVE_CAPGO_READ_SA: { connectionString: 'postgresql://sa' },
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
    vi.stubEnv('SB_REGION', 'sa-east-1')
    vi.stubEnv('PLUGIN_STATE_KV', 'off')
    const c = saContext()
    expect(readsUseEUReplica(c)).toBe(false)
    expect(getDatabaseURL(c, true)).toBe('postgresql://sa')
    expect(getReadReplicaBinding(c)).toBe('HYPERDRIVE_CAPGO_READ_SA')
  })

  it('reads EU for every request once the region serves all devices from KV', () => {
    vi.stubEnv('SB_REGION', 'sa-east-1')
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    const c = saContext()
    expect(getDatabaseURL(c, true)).toBe('postgresql://eu')
    expect(c.set).toHaveBeenLastCalledWith('databaseSource', 'HYPERDRIVE_CAPGO_READ_EU')
    // Answers filled from it carry the EU replica's lag cap.
    expect(getReadReplicaBinding(c)).toBe('HYPERDRIVE_CAPGO_READ_EU')
  })

  it('moves only the KV share of a partial rollout to EU', () => {
    vi.stubEnv('SB_REGION', 'sa-east-1')
    vi.stubEnv('PLUGIN_STATE_KV', '50%')
    const databaseCohort = saContext()
    expect(getDatabaseURL(databaseCohort, true)).toBe('postgresql://sa')

    const kvCohort = saContext()
    markPluginStateCohort(kvCohort)
    expect(getDatabaseURL(kvCohort, true)).toBe('postgresql://eu')
    expect(getReadReplicaBinding(kvCohort)).toBe('HYPERDRIVE_CAPGO_READ_EU')
  })

  it('does not depend on the regional replica lag once it reads EU', () => {
    vi.stubEnv('SB_REGION', 'sa-east-1')
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    setReplicationLagMemoryEntry('HYPERDRIVE_CAPGO_READ_EU', { status: 'lagging', max_lag_seconds: 6000 })
    expect(getDatabaseURL(saContext(), true)).toBe('postgresql://eu')
  })

  it('stays on the regional replica without an EU binding or without the KV binding', () => {
    vi.stubEnv('SB_REGION', 'sa-east-1')
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    expect(getDatabaseURL(saContext({ HYPERDRIVE_CAPGO_READ_EU: undefined }), true)).toBe('postgresql://sa')
    expect(getDatabaseURL(saContext({ PLUGIN_STATE: undefined }), true)).toBe('postgresql://sa')
  })

  it('keeps reading EU once the regional binding is removed from a region at on', () => {
    vi.stubEnv('SB_REGION', 'sa-east-1')
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    const c = saContext({ HYPERDRIVE_CAPGO_READ_SA: undefined })
    expect(getDatabaseURL(c, true)).toBe('postgresql://eu')
    expect(getReadReplicaBinding(c)).toBe('HYPERDRIVE_CAPGO_READ_EU')
  })

  it('reads EU in a region without a replica of its own, even off KV', () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'off')
    for (const region of ['af-south-1', 'me-central-1', 'ap-south-1']) {
      vi.stubEnv('SB_REGION', region)
      const c = saContext()
      expect(readsUseEUReplica(c)).toBe(false)
      expect(getDatabaseURL(c, true), region).toBe('postgresql://eu')
      expect(c.set).toHaveBeenLastCalledWith('databaseSource', 'HYPERDRIVE_CAPGO_READ_EU')
      expect(getReadReplicaBinding(c), region).toBe('HYPERDRIVE_CAPGO_READ_EU')
    }
  })

  it('fails closed in a region without a replica when EU is not bound either', () => {
    vi.stubEnv('SB_REGION', 'af-south-1')
    vi.stubEnv('PLUGIN_STATE_KV', 'off')
    const c = saContext({ HYPERDRIVE_CAPGO_READ_EU: undefined, HYPERDRIVE_CAPGO_DIRECT_EU: { connectionString: 'postgresql://primary' } })
    expect(() => getDatabaseURL(c, true)).toThrow('Read replica is required')
    expect(getReadReplicaBinding(c)).toBeNull()
  })

  it('leaves the EU region on its own replica', () => {
    vi.stubEnv('SB_REGION', 'eu-west-3')
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    expect(getDatabaseURL(saContext(), true)).toBe('postgresql://eu')
  })
})

describe('unknown app status cache', () => {
  afterEach(() => {
    resetReplicationLagMemory()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  function cacheControlOfLastPut(cache: ReturnType<typeof stubCaches>) {
    const response = cache.put.mock.calls.at(-1)?.[1] as Response | undefined
    return { control: response?.headers.get('Cache-Control'), tag: response?.headers.get('Cache-Tag') }
  }

  /** A request that read the database from `source` (set by getDatabaseURL in production). */
  function readFrom(source: string) {
    return { ...saContext(), get: (key: string) => key === 'databaseSource' ? source : undefined }
  }

  function purgeable() {
    vi.stubEnv('UPDATES_EDGE_CACHE', 'on')
    vi.stubEnv('CF_CACHE_PURGE_TOKEN', 'token')
  }

  it('keeps an unknown app for the on-prem retry window when this request read it from a fresh replica', async () => {
    const cache = stubCaches()
    purgeable()
    setReplicationLagMemoryEntry('HYPERDRIVE_CAPGO_READ_SA', { status: 'ok', max_lag_seconds: 1 })
    const c = readFrom('HYPERDRIVE_CAPGO_READ_SA')
    recordMissingAppRead(c, 'com.unknown.app')
    await setAppStatus(c, 'com.unknown.app', 'onprem', true)
    expect(cacheControlOfLastPut(cache)).toEqual({ control: 'public, s-maxage=3600', tag: expect.stringContaining('com.unknown.app') })
    expect((await getAppStatus(c, 'com.unknown.app')).status).toBe('onprem')

    // Known apps keep the short status TTL.
    await setAppStatus(c, 'com.known.app', 'cloud', true)
    expect(cacheControlOfLastPut(cache).control).toBe('public, s-maxage=60')
    await setAppStatus(c, 'com.unpaid.app', 'cancelled', true)
    expect(cacheControlOfLastPut(cache).control).toBe('public, s-maxage=60')
  })

  it('records a missing app read by the owner query, not a found one', async () => {
    /** Drizzle select chain answering `rows`. */
    const drizzleAnswering = (rows: unknown[]) => {
      const chain: any = { select: () => chain, from: () => chain, where: () => chain, leftJoin: () => chain, limit: () => chain, then: (resolve: (rows: unknown[]) => unknown) => Promise.resolve(resolve(rows)) }
      return chain
    }
    const c = readFrom('HYPERDRIVE_CAPGO_READ_SA')
    expect(await queryAppOwnerPostgres(c, 'com.unknown.app', drizzleAnswering([]), ['mau'])).toBeNull()
    expect(missingAppReadSource(c, 'com.unknown.app')).toBe('HYPERDRIVE_CAPGO_READ_SA')
    expect(missingAppReadSource(readFrom('HYPERDRIVE_CAPGO_READ_SA'), 'com.unknown.app')).toBeNull()

    const found = readFrom('HYPERDRIVE_CAPGO_READ_SA')
    await queryAppOwnerPostgres(found, 'com.known.app', drizzleAnswering([{ owner_org: 'org-1', plan_valid: true, orgs: { id: 'org-1' } }]), ['mau'])
    expect(missingAppReadSource(found, 'com.known.app')).toBeNull()
  })

  it('judges the replica of the client that ran the owner query, as measured at that moment', async () => {
    const cache = stubCaches()
    purgeable()
    vi.stubEnv('SB_REGION', 'sa-east-1')
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    // The request label still names AF; the owner query ran on an EU client.
    const c = readFrom('HYPERDRIVE_CAPGO_READ_SA')
    const vars = new Map<string, unknown>()
    const clientContext = { ...saContext({ HYPERDRIVE_CAPGO_READ_EU: { connectionString: 'postgresql://u:p@eu.invalid/db' } }), get: (key: string) => vars.get(key), set: (key: string, value: unknown) => vars.set(key, value) }
    const euClient = await getPgClient(clientContext, true)
    try {
      setReplicationLagMemoryEntry('HYPERDRIVE_CAPGO_READ_EU', { status: 'lagging', max_lag_seconds: 900 })
      const missing: any = { $client: euClient, select: () => missing, from: () => missing, where: () => missing, leftJoin: () => missing, limit: () => missing, then: (resolve: (rows: unknown[]) => unknown) => Promise.resolve(resolve([])) }
      await queryAppOwnerPostgres(c, 'com.new.app', missing, ['mau'])
      expect(missingAppReadSource(c, 'com.new.app')).toBe('HYPERDRIVE_CAPGO_READ_EU')
      // A lag figure cleared after the read does not vouch for the answer read while behind.
      resetReplicationLagMemory()
      await setAppStatus(c, 'com.new.app', 'onprem', true)
      expect(cacheControlOfLastPut(cache).control).toBe('public, s-maxage=60')
    }
    finally {
      await (euClient as any).end()
    }
  })

  it('keeps the short TTL without a current lag figure in this isolate at the read', async () => {
    const cache = stubCaches()
    purgeable()
    // No figure: fail closed, even if the data center cache holds one (not consulted at the read).
    const noFigure = readFrom('HYPERDRIVE_CAPGO_READ_SA')
    recordMissingAppRead(noFigure, 'com.new.app')
    setReplicationLagMemoryEntry('HYPERDRIVE_CAPGO_READ_SA', { status: 'ok', max_lag_seconds: 1 })
    await setAppStatus(noFigure, 'com.new.app', 'onprem', true)
    expect(cacheControlOfLastPut(cache).control).toBe('public, s-maxage=60')

    // A failed probe (unknown) does not vouch for the answer either.
    setReplicationLagMemoryEntry('HYPERDRIVE_CAPGO_READ_SA', { status: 'unknown', max_lag_seconds: null })
    const unknown = readFrom('HYPERDRIVE_CAPGO_READ_SA')
    recordMissingAppRead(unknown, 'com.new.app')
    await setAppStatus(unknown, 'com.new.app', 'onprem', true)
    expect(cacheControlOfLastPut(cache).control).toBe('public, s-maxage=60')
  })

  it('keeps the short TTL for an answer from a read cache', async () => {
    const cache = stubCaches()
    purgeable()
    // No database read of this app in the request: the cached answer does not say which replica produced it.
    await setAppStatus(readFrom('HYPERDRIVE_CAPGO_READ_SA'), 'com.unknown.app', 'onprem', true)
    expect(cacheControlOfLastPut(cache).control).toBe('public, s-maxage=60')

    // A read of another app does not vouch for this one.
    setReplicationLagMemoryEntry('HYPERDRIVE_CAPGO_READ_SA', { status: 'ok', max_lag_seconds: 1 })
    const c = readFrom('HYPERDRIVE_CAPGO_READ_SA')
    recordMissingAppRead(c, 'com.other.app')
    await setAppStatus(c, 'com.unknown.app', 'onprem', true)
    expect(cacheControlOfLastPut(cache).control).toBe('public, s-maxage=60')
  })

  it('keeps the short TTL when the replica it read is measured behind', async () => {
    const cache = stubCaches()
    purgeable()
    setReplicationLagMemoryEntry('HYPERDRIVE_CAPGO_READ_EU', { status: 'lagging', max_lag_seconds: 900 })
    const c = readFrom('HYPERDRIVE_CAPGO_READ_EU')
    recordMissingAppRead(c, 'com.new.app')
    await setAppStatus(c, 'com.new.app', 'onprem', true)
    expect(cacheControlOfLastPut(cache).control).toBe('public, s-maxage=60')
  })

  it('keeps the short TTL when nothing could purge the entry', async () => {
    const cache = stubCaches()
    vi.stubEnv('UPDATES_EDGE_CACHE', 'off')
    setReplicationLagMemoryEntry('HYPERDRIVE_CAPGO_READ_SA', { status: 'ok', max_lag_seconds: 1 })
    const c = readFrom('HYPERDRIVE_CAPGO_READ_SA')
    recordMissingAppRead(c, 'com.unknown.app')
    await setAppStatus(c, 'com.unknown.app', 'onprem', true)
    expect(cacheControlOfLastPut(cache)).toEqual({ control: 'public, s-maxage=60', tag: null })
  })
})
