import { afterEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'
import { getAppStatus, setAppStatus } from '../backend/functions/_backend/plugin_runtime/utils/appStatus.ts'
import { withFreshReads } from '../backend/functions/_backend/plugin_runtime/utils/hyperdriveFreshRead.ts'
import { getDatabaseURL, getPgClient, getReadReplicaBinding, missingAppReadSource, queryAppOwnerPostgres, recordMissingAppRead } from '../backend/functions/_backend/plugin_runtime/utils/pg.ts'
import { markPluginStateCohort, readsUseEUReplica } from '../backend/functions/_backend/plugin_runtime/utils/pluginStateSwitch.ts'
import { resetReplicationLagMemory, setReplicationLagMemoryEntry } from '../backend/functions/_backend/plugin_runtime/utils/replicaFreshness.ts'

/** A plugin worker request in the SA region (SB_REGION outside workerd) with the EU replica bound, plus the SA binding of an older deploy (retired: never read). */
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

  it('reads EU for every request once the region serves all devices from KV', () => {
    vi.stubEnv('SB_REGION', 'sa-east-1')
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    const c = saContext()
    expect(getDatabaseURL(c, true)).toBe('postgresql://eu')
    expect(c.set).toHaveBeenLastCalledWith('databaseSource', 'HYPERDRIVE_CAPGO_READ_EU')
    // Answers filled from it carry the EU replica's lag cap.
    expect(getReadReplicaBinding(c)).toBe('HYPERDRIVE_CAPGO_READ_EU')
  })

  it('reads EU for both cohorts of a partial rollout', () => {
    vi.stubEnv('SB_REGION', 'sa-east-1')
    vi.stubEnv('PLUGIN_STATE_KV', '50%')
    const databaseCohort = saContext()
    expect(readsUseEUReplica(databaseCohort)).toBe(false)
    expect(getDatabaseURL(databaseCohort, true)).toBe('postgresql://eu')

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

  it('reads EU without the KV binding, and never the retired regional binding without EU', () => {
    vi.stubEnv('SB_REGION', 'sa-east-1')
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    expect(getDatabaseURL(saContext({ PLUGIN_STATE: undefined }), true)).toBe('postgresql://eu')
    expect(() => getDatabaseURL(saContext({ HYPERDRIVE_CAPGO_READ_EU: undefined }), true)).toThrow('Read replica is required')
  })

  it('keeps reading EU once the regional binding is removed from a region at on', () => {
    vi.stubEnv('SB_REGION', 'sa-east-1')
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    const c = saContext({ HYPERDRIVE_CAPGO_READ_SA: undefined })
    expect(getDatabaseURL(c, true)).toBe('postgresql://eu')
    expect(getReadReplicaBinding(c)).toBe('HYPERDRIVE_CAPGO_READ_EU')
  })

  it('reads EU in every region, even off KV', () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'off')
    for (const region of ['af-south-1', 'me-central-1', 'ap-south-1', 'ca-central-1', 'sa-east-1', 'eu-west-3']) {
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

  it('records a missing app read by the owner query only inside withFreshReads, not for found or Hyperdrive-cached reads', async () => {
    /** pg executor answering `rows`. */
    const pgAnswering = (rows: Record<string, unknown>[]) => mockPgClient(async () => ({ rows })) as any
    // Outside withFreshReads, Hyperdrive may answer from its query cache, so no replica read is recorded.
    const cachedMiss = readFrom('HYPERDRIVE_CAPGO_READ_SA')
    expect(await queryAppOwnerPostgres(cachedMiss, 'com.unknown.app', pgAnswering([]), ['mau'])).toBeNull()
    expect(missingAppReadSource(cachedMiss, 'com.unknown.app')).toBeNull()

    const c = readFrom('HYPERDRIVE_CAPGO_READ_SA')
    expect(await withFreshReads(() => queryAppOwnerPostgres(c, 'com.unknown.app', pgAnswering([]), ['mau']))).toBeNull()
    expect(missingAppReadSource(c, 'com.unknown.app')).toBe('HYPERDRIVE_CAPGO_READ_SA')
    expect(missingAppReadSource(readFrom('HYPERDRIVE_CAPGO_READ_SA'), 'com.unknown.app')).toBeNull()

    const found = readFrom('HYPERDRIVE_CAPGO_READ_SA')
    await withFreshReads(() => queryAppOwnerPostgres(found, 'com.known.app', pgAnswering([{
      owner_org: 'org-1',
      channel_device_count: 0,
      manifest_bundle_count: 0,
      rollout_channel_count: 0,
      rollout_paused_version_names: [],
      expose_metadata: false,
      allow_device_custom_id: false,
      block_provider_infra_requests: false,
      device_data_collection: {},
      orgs: { created_by: 'u-1', id: 'org-1', management_email: 'org@example.com' },
      serving_regions: ['EU'],
      serving_region_mode: 'route',
      plan_valid: true,
      plan_trial_at: null,
    }]), ['mau']))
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
      const missing: any = { $client: euClient, ...mockPgClient(async () => ({ rows: [] })) }
      await withFreshReads(() => queryAppOwnerPostgres(c, 'com.new.app', missing, ['mau']))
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
