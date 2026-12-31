import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppInfos } from '../backend/functions/_backend/plugin_runtime/utils/types.ts'

const getAppStatusMock = vi.fn(async () => ({
  status: 'cloud' as const,
  cacheHit: true,
  allow_device_custom_id: true,
  block_provider_infra_requests: true,
  device_data_collection: {
    version_build: true,
    version_os: true,
    platform: true,
    install_source: true,
    country_code: true,
  },
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/appStatus.ts', () => ({
  getAppStatus: getAppStatusMock,
  setAppStatus: vi.fn(async () => {}),
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/servingPolicy.ts', () => ({
  enforceServingPolicy: vi.fn(async () => {}),
  requestServingPolicy: vi.fn(() => null),
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/updateReadCache.ts', () => ({
  getUpdateReadCache: vi.fn(async () => null),
  setUpdateReadCache: vi.fn(async () => {}),
  canServeUpToDateFromCache: vi.fn(() => false),
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/pluginState.ts', () => ({
  startPluginStateRequest: vi.fn(async () => null),
  shouldUsePluginState: vi.fn(() => false),
  createPluginStateDatabase: vi.fn(),
  isPluginStateMiss: vi.fn(() => false),
  markPluginStateResponse: vi.fn(),
  abandonPluginStateRequest: vi.fn(),
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/updatesEdgeCache.ts', () => ({
  shouldUseUpdatesEdgeCache: vi.fn(() => false),
  getCachedDefaultChannel: vi.fn(),
  planValidUntilMs: vi.fn(() => null),
  hasUpdatesPurgeTarget: vi.fn(() => false),
  parseEdgeShareBps: vi.fn(() => 0),
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/pg.ts', () => ({
  getPgClient: vi.fn(async () => ({ query: vi.fn() })),
  closeClient: vi.fn(async () => {}),
  getPgExecutor: vi.fn(() => ({})),
  setReplicationLagHeader: vi.fn(async () => {}),
  withReadOnlyPgTransientRetry: vi.fn(async (_c, _label, open, run) => {
    const session = await open()
    return run(session)
  }),
  getAppOwnerPostgres: vi.fn(async () => ({
    owner_org: '00000000-0000-4000-8000-000000000001',
    plan_valid: true,
    allow_device_custom_id: true,
    block_provider_infra_requests: true,
    device_data_collection: null,
    channel_device_count: 0,
    manifest_bundle_count: 0,
    rollout_channel_count: 0,
    rollout_paused_version_names: [],
    expose_metadata: false,
    orgs: { management_email: 'owner@example.com' },
  })),
  getAppBlockProviderInfraRequestsPostgres: vi.fn(async () => ({ status: 'found', blockProviderInfraRequests: true })),
  getChannelDeviceOverridePg: vi.fn(async () => null),
  requestInfosChannelPostgres: vi.fn(async () => null),
  requestInfosChannelDevicePostgres: vi.fn(async () => null),
  requestInfosPostgres: vi.fn(async () => ({
    channelData: {
      channels: {
        id: 1,
        name: 'production',
        ios: true,
        android: true,
        electron: true,
        public: true,
        allow_device_self_set: true,
        allow_prod: true,
        allow_dev: true,
        allow_device: true,
        allow_emulator: true,
        disable_auto_update: 'none',
        disable_auto_update_under_native: false,
        paused_at: null,
        update_package: 'all',
      },
      version: {
        id: 10,
        name: '1.0.2',
        r2_path: 'bundles/1.0.2.zip',
        external_url: null,
        checksum: 'abc',
        key_id: null,
        deleted_at: null,
      },
    },
    channelOverride: null,
  })),
  requestManifestEntriesPostgres: vi.fn(async () => []),
  getOverriddenDeviceIdsPg: vi.fn(async () => []),
  getDatabaseURL: vi.fn(() => ''),
  createLazyPgClient: vi.fn(),
  getLazyPgQueryCount: vi.fn(() => 0),
  getReadReplicaBinding: vi.fn(() => null),
  refreshReplicationLag: vi.fn(async () => {}),
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/downloadUrl.ts', () => ({
  getBundleUrl: vi.fn(async () => 'https://cdn.capgo.test/bundles/1.0.2.zip'),
  getManifestUrl: vi.fn(() => []),
  servingDownloadGrant: vi.fn(async () => null),
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/plugin_stats.ts', () => ({
  createStatsMau: vi.fn(async () => {}),
  createStatsVersion: vi.fn(async () => {}),
  createStatsBandwidth: vi.fn(async () => {}),
  onPremStats: vi.fn(async () => new Response(JSON.stringify({ status: 'ok' }), { status: 200 })),
  sendStatsAndDevice: vi.fn(async () => {}),
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/updateOracleGuard.ts', () => ({
  isUpdateEnumerationLimited: vi.fn(async () => ({ limited: false })),
  recordUpdateEnumerationMiss: vi.fn(async () => ({ limited: false })),
  updateEnumerationLimitedResponse: vi.fn(),
}))

function buildContext(ip: string, asn?: number) {
  const raw = new Request('https://plugin.capgo.test/updates', {
    method: 'POST',
    headers: { 'cf-connecting-ip': ip },
  })
  if (asn !== undefined)
    Object.defineProperty(raw, 'cf', { value: { asn } })
  const store = new Map<string, unknown>()
  return {
    req: {
      url: raw.url,
      raw,
      header: (name: string) => raw.headers.get(name) ?? undefined,
    },
    res: new Response(null),
    env: {},
    get: (key: string) => store.get(key),
    set: (key: string, value: unknown) => { store.set(key, value) },
    header: () => {},
    json: (data: unknown, status = 200) => new Response(JSON.stringify(data), {
      status,
      headers: { 'Content-Type': 'application/json' },
    }),
    executionCtx: { waitUntil: (promise: Promise<unknown>) => void promise.catch(() => {}) },
  } as any
}

function buildBody(overrides: Partial<AppInfos> = {}): AppInfos {
  return {
    app_id: 'com.example.reviewtest',
    device_id: '00000000-0000-4000-8000-000000000001',
    platform: 'ios',
    version_name: '1.0.0',
    version_build: '1.0.0',
    version_os: '18.2',
    plugin_version: '7.35.0',
    defaultChannel: 'production',
    is_prod: true,
    is_emulator: false,
    ...overrides,
  }
}

describe('/updates store reviewer blocking', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('blocks Apple iOS store binary (builtin) on US and international Apple networks', async () => {
    const { update } = await import('../backend/functions/_backend/plugin_runtime/utils/update.ts')
    for (const [ip, versionName] of [
      ['139.178.129.20', 'builtin'],
      ['17.64.126.20', '1.0.0'], // Cork / Ireland international App Review (normalized builtin)
    ]) {
      const response = await update(buildContext(ip, 714), buildBody({ platform: 'ios', version_name: versionName, version_build: '1.0.0' }))
      expect(response.status).toBe(200)
      // Indistinguishable from an up-to-date device: no block code, no provider.
      expect(await response.json()).toEqual({
        error: 'no_new_version_available',
        message: 'No new version available',
        kind: 'up_to_date',
      })
    }
  })

  it('answers a blocked store review exactly like a genuinely up-to-date device, without recording stats', async () => {
    const { update } = await import('../backend/functions/_backend/plugin_runtime/utils/update.ts')
    const { sendStatsAndDevice } = await import('../backend/functions/_backend/plugin_runtime/utils/plugin_stats.ts')
    const { getAppBlockProviderInfraRequestsPostgres, getAppOwnerPostgres } = await import('../backend/functions/_backend/plugin_runtime/utils/pg.ts')

    const upToDate = await update(buildContext('203.0.113.5', 64500), buildBody({ platform: 'ios', version_name: '1.0.2', version_build: '1.0.0' }))
    const upToDateBody = await upToDate.json()
    expect(upToDateBody).toMatchObject({ error: 'no_new_version_available' })
    vi.mocked(sendStatsAndDevice).mockClear()

    for (const cacheHit of [true, false]) {
      getAppStatusMock.mockResolvedValueOnce({ ...await getAppStatusMock(), cacheHit })
      vi.mocked(getAppBlockProviderInfraRequestsPostgres).mockClear()
      vi.mocked(getAppOwnerPostgres).mockClear()
      const blocked = await update(buildContext('17.64.126.20', 714), buildBody({ platform: 'ios', version_name: 'builtin', version_build: '1.0.0' }))
      expect(blocked.status, `cacheHit=${cacheHit}`).toBe(upToDate.status)
      expect(await blocked.json(), `cacheHit=${cacheHit}`).toEqual(upToDateBody)
      if (!cacheHit) {
        // The cold-cache check blocks before the owner lookup runs.
        expect(getAppBlockProviderInfraRequestsPostgres).toHaveBeenCalled()
        expect(getAppOwnerPostgres).not.toHaveBeenCalled()
      }
    }
    expect(sendStatsAndDevice).not.toHaveBeenCalled()
  })

  it('allows an Apple-network iOS device that is already running an OTA bundle', async () => {
    const { update } = await import('../backend/functions/_backend/plugin_runtime/utils/update.ts')
    const response = await update(buildContext('17.11.151.20', 714), buildBody({
      platform: 'ios',
      version_name: '1.0.1',
      version_build: '1.0.0',
    }))
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      version: '1.0.2',
      url: 'https://cdn.capgo.test/bundles/1.0.2.zip',
    })
  })

  it('allows Android devices on Apple networks and iOS devices on Google networks', async () => {
    const { update } = await import('../backend/functions/_backend/plugin_runtime/utils/update.ts')
    const androidOnApple = await update(buildContext('17.11.151.20', 714), buildBody({ platform: 'android' }))
    expect(await androidOnApple.json()).toMatchObject({ version: '1.0.2' })

    const iosOnGoogle = await update(buildContext('66.249.84.10', 15169), buildBody({ platform: 'ios' }))
    expect(await iosOnGoogle.json()).toMatchObject({ version: '1.0.2' })
  })

  it('blocks Google Play Android store binary (builtin) while allowing VPN by Google, Google Fi VPN, GCP proxies, and already-updated devices', async () => {
    const { update } = await import('../backend/functions/_backend/plugin_runtime/utils/update.ts')

    const playReview = await update(buildContext('66.249.84.10', 15169), buildBody({ platform: 'android', version_name: '1.0.0', version_build: '1.0.0' }))
    expect(await playReview.json()).toEqual({
      error: 'no_new_version_available',
      message: 'No new version available',
      kind: 'up_to_date',
    })

    for (const [label, ip, asn, versionName] of [
      ['VPN by Google', '136.23.48.10', 15169, '1.0.0'],
      ['Google Fi VPN', '216.252.222.10', 15169, '1.0.0'],
      ['GCP customer VM on AS15169', '35.214.164.10', 15169, '1.0.0'],
      ['GCP corporate proxy on AS396982', '199.19.248.10', 396982, '1.0.0'],
      ['already running OTA bundle on AS15169', '66.249.84.10', 15169, '1.0.1'],
    ] as const) {
      const response = await update(buildContext(ip, asn), buildBody({ platform: 'android', version_name: versionName, version_build: '1.0.0' }))
      expect(await response.json(), label).toMatchObject({ version: '1.0.2' })
    }
  })
})
