import { beforeEach, describe, expect, it, vi } from 'vitest'
import { isNativeVersionOnReviewHold, normalizeReviewHoldVersion, normalizeReviewHoldVersions } from '../supabase/functions/_backend/plugin_runtime/utils/review_hold.ts'
import type { AppInfos } from '../supabase/functions/_backend/plugin_runtime/utils/types.ts'

const setSnippetOfferFillMock = vi.fn(async () => {})
const requestInfosPostgresMock = vi.fn()

vi.mock('../supabase/functions/_backend/plugin_runtime/utils/appStatus.ts', () => ({
  getAppStatus: vi.fn(async () => ({
    status: 'cloud' as const,
    cacheHit: true,
    allow_device_custom_id: true,
    block_provider_infra_requests: false,
    device_data_collection: {
      version_build: true,
      version_os: true,
      platform: true,
      install_source: true,
      country_code: true,
    },
  })),
  setAppStatus: vi.fn(async () => {}),
}))

vi.mock('../supabase/functions/_backend/plugin_runtime/utils/servingPolicy.ts', () => ({
  enforceServingPolicy: vi.fn(async () => {}),
  requestServingPolicy: vi.fn(() => null),
  SERVING_REGIONS_HEADER: 'X-Capgo-Serving-Regions',
}))

vi.mock('../supabase/functions/_backend/plugin_runtime/utils/updateReadCache.ts', () => ({
  getUpdateReadCache: vi.fn(async () => null),
  setUpdateReadCache: vi.fn(async () => {}),
  canServeUpToDateFromCache: vi.fn(() => false),
}))

vi.mock('../supabase/functions/_backend/plugin_runtime/utils/pluginState.ts', () => ({
  startPluginStateRequest: vi.fn(async () => null),
  shouldUsePluginState: vi.fn(() => false),
  createPluginStateDatabase: vi.fn(),
  isPluginStateMiss: vi.fn(() => false),
  markPluginStateResponse: vi.fn(),
  abandonPluginStateRequest: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/plugin_runtime/utils/updatesEdgeCache.ts', () => ({
  shouldUseUpdatesEdgeCache: vi.fn(() => false),
  getCachedDefaultChannel: vi.fn(),
  planValidUntilMs: vi.fn(() => null),
  hasUpdatesPurgeTarget: vi.fn(() => false),
  parseEdgeShareBps: vi.fn(() => 0),
}))

vi.mock('../supabase/functions/_backend/plugin_runtime/utils/snippetEdgeAnswer.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../supabase/functions/_backend/plugin_runtime/utils/snippetEdgeAnswer.ts')>()
  return {
    ...actual,
    getSnippetEdgeAnswerBps: vi.fn(() => 10_000),
    getSnippetEdgeOfferAnswerBps: vi.fn(() => 10_000),
    setSnippetOfferFill: setSnippetOfferFillMock,
    setSnippetUpdatesFill: vi.fn(async () => {}),
  }
})

vi.mock('../supabase/functions/_backend/plugin_runtime/utils/pg.ts', () => ({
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
    block_provider_infra_requests: false,
    device_data_collection: null,
    channel_device_count: 0,
    manifest_bundle_count: 0,
    rollout_channel_count: 0,
    rollout_paused_version_names: [],
    expose_metadata: false,
    orgs: { management_email: 'owner@example.com' },
  })),
  getAppBlockProviderInfraRequestsPostgres: vi.fn(async () => ({ status: 'found', blockProviderInfraRequests: false })),
  requestInfosChannelPostgres: vi.fn(async () => null),
  requestInfosChannelDevicePostgres: vi.fn(async () => null),
  requestInfosPostgres: requestInfosPostgresMock,
  requestManifestEntriesPostgres: vi.fn(async () => []),
  getOverriddenDeviceIdsPg: vi.fn(async () => []),
  getDatabaseURL: vi.fn(() => ''),
  createLazyPgClient: vi.fn(),
  getLazyPgQueryCount: vi.fn(() => 0),
  getReadReplicaBinding: vi.fn(() => null),
  refreshReplicationLag: vi.fn(async () => {}),
}))

vi.mock('../supabase/functions/_backend/plugin_runtime/utils/downloadUrl.ts', () => ({
  getBundleUrl: vi.fn(async () => 'https://cdn.capgo.test/bundles/1.5.1.zip'),
  getManifestUrl: vi.fn(() => []),
  servingDownloadGrant: vi.fn(async () => null),
}))

vi.mock('../supabase/functions/_backend/plugin_runtime/utils/plugin_stats.ts', () => ({
  createStatsMau: vi.fn(async () => {}),
  createStatsVersion: vi.fn(async () => {}),
  createStatsBandwidth: vi.fn(async () => {}),
  onPremStats: vi.fn(async () => new Response(JSON.stringify({ status: 'ok' }), { status: 200 })),
  sendStatsAndDevice: vi.fn(async () => {}),
}))

vi.mock('../supabase/functions/_backend/plugin_runtime/utils/updateOracleGuard.ts', () => ({
  isUpdateEnumerationLimited: vi.fn(async () => ({ limited: false })),
  recordUpdateEnumerationMiss: vi.fn(async () => ({ limited: false })),
  updateEnumerationLimitedResponse: vi.fn(),
}))

function buildContext(ip = '198.51.100.10') {
  const raw = new Request('https://plugin.capgo.test/updates', {
    method: 'POST',
    headers: { 'cf-connecting-ip': ip },
  })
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
    app_id: 'com.example.reviewhold',
    device_id: '00000000-0000-4000-8000-000000000002',
    platform: 'ios',
    version_name: '1.5.0',
    version_build: '1.5.0',
    version_os: '18.2',
    plugin_version: '8.52.0',
    defaultChannel: 'production',
    is_prod: true,
    is_emulator: false,
    ...overrides,
  }
}

describe('review hold helpers', () => {
  it('normalizes, trims, and deduplicates version strings while rejecting whitespace or overly long values', () => {
    expect(normalizeReviewHoldVersion(' 1.5.0 ')).toBe('1.5.0')
    expect(normalizeReviewHoldVersion('')).toBeNull()
    expect(normalizeReviewHoldVersion('1.5.0 beta')).toBeNull()
    expect(normalizeReviewHoldVersion('x'.repeat(65))).toBeNull()
    expect(normalizeReviewHoldVersions([' 1.5.0 ', '1.5.0', '1.6.0', '', 'bad value'])).toEqual(['1.5.0', '1.6.0'])
  })

  it('matches exact and normalized semver native builds', () => {
    expect(isNativeVersionOnReviewHold(['1.5.0'], '1.5.0')).toBe(true)
    expect(isNativeVersionOnReviewHold(['1.5'], '1.5.0')).toBe(true)
    expect(isNativeVersionOnReviewHold(['1.5.0'], '1.5')).toBe(true)
    expect(isNativeVersionOnReviewHold(['1.5.0'], '1.4.9')).toBe(false)
    expect(isNativeVersionOnReviewHold([], '1.5.0')).toBe(false)
  })
})

describe('/updates channel review_hold_versions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    requestInfosPostgresMock.mockResolvedValue({
      channelData: {
        channels: {
          id: 42,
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
          review_hold_versions: ['1.5.0'],
          update_package: 'all',
        },
        version: {
          id: 10,
          name: '1.5.1',
          r2_path: 'bundles/1.5.1.zip',
          external_url: null,
          checksum: 'abc',
          key_id: null,
          deleted_at: null,
        },
      },
      channelOverride: null,
    })
  })

  it('returns neutral no_new_version_available for any caller on a held native version_build', async () => {
    const { update } = await import('../supabase/functions/_backend/plugin_runtime/utils/update.ts')
    const response = await update(buildContext('198.51.100.10'), buildBody({
      version_name: 'builtin',
      version_build: '1.5.0',
    }))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      error: 'no_new_version_available',
      message: 'No new version available',
      kind: 'up_to_date',
    })
    expect(setSnippetOfferFillMock).not.toHaveBeenCalled()
  })

  it('continues delivering OTA bundles to non-held native versions without emitting a snippet offer fill', async () => {
    const { update } = await import('../supabase/functions/_backend/plugin_runtime/utils/update.ts')
    const response = await update(buildContext('198.51.100.10'), buildBody({
      version_name: '1.4.0',
      version_build: '1.4.0',
    }))
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      version: '1.5.1',
      url: 'https://cdn.capgo.test/bundles/1.5.1.zip',
    })
    // Offer fill must stay off while review_hold_versions is non-empty so the
    // snippet never serves an update offer to a held native version_build.
    expect(setSnippetOfferFillMock).not.toHaveBeenCalled()
  })
})
