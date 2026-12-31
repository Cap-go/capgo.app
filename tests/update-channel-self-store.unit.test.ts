import { Hono } from 'hono/tiny'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { bindPluginStateQueries, PluginStateMiss } from '../backend/functions/_backend/plugin_runtime/utils/pluginStateRegistry.ts'

const closeClientMock = vi.fn(() => Promise.resolve())
const getPgClientMock = vi.fn(() => Promise.resolve({ client: 'pg' }))
const getAppOwnerPostgresMock = vi.fn()
const getChannelDeviceOverridePgMock = vi.fn()
const requestInfosPostgresMock = vi.fn()
const requestInfosChannelPostgresMock = vi.fn()
const requestInfosChannelDevicePostgresMock = vi.fn()
const getChannelSelfOverrideMock = vi.fn()

const sendNotifToOrgMembersCachedMock = vi.fn(() => Promise.resolve())

;(globalThis as any).EdgeRuntime = undefined

const getAppStatusMock = vi.fn(async (): Promise<{ status: 'cloud' | 'onprem' | 'cancelled' | null, allow_device_custom_id: boolean, block_provider_infra_requests: boolean, cacheHit: boolean }> => ({ status: null, allow_device_custom_id: true, block_provider_infra_requests: false, cacheHit: false }))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/appStatus.ts', () => ({
  getAppStatus: getAppStatusMock,
  setAppStatus: vi.fn(() => Promise.resolve()),
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/channelSelfStore.ts', () => ({
  getChannelSelfOverride: getChannelSelfOverrideMock,
  isChannelSelfStoreEnabled: vi.fn(() => true),
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/downloadUrl.ts', () => ({
  getBundleUrl: vi.fn(),
  getManifestUrl: vi.fn(),
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/notifications.ts', () => ({
  sendNotifOrgCached: vi.fn(() => Promise.resolve()),
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/org_email_notifications.ts', () => ({
  sendNotifToOrgMembersCached: sendNotifToOrgMembersCachedMock,
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/pg.ts', () => ({
  closeClient: closeClientMock,
  getAppOwnerPostgres: getAppOwnerPostgresMock,
  getChannelDeviceOverridePg: getChannelDeviceOverridePgMock,
  getPgExecutor: vi.fn(() => ({})),
  getPgClient: getPgClientMock,
  requestInfosChannelDevicePostgres: requestInfosChannelDevicePostgresMock,
  requestInfosChannelPostgres: requestInfosChannelPostgresMock,
  requestInfosPostgres: requestInfosPostgresMock,
  setReplicationLagHeader: vi.fn(() => Promise.resolve()),
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/plugin_stats.ts', () => ({
  createStatsBandwidth: vi.fn(() => Promise.resolve()),
  createStatsMau: vi.fn(() => Promise.resolve()),
  createStatsVersion: vi.fn(() => Promise.resolve()),
  onPremStats: vi.fn(() => Promise.resolve(new Response('{}'))),
  sendStatsAndDevice: vi.fn(() => Promise.resolve()),
}))

const { resetLegacyChannelShutdownSkipCacheForTests } = await import('../backend/functions/_backend/plugin_runtime/utils/legacy_channel_shutdown.ts')

describe('updates channel_self store override routing', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetLegacyChannelShutdownSkipCacheForTests()
    getAppStatusMock.mockResolvedValue({ status: null, allow_device_custom_id: true, block_provider_infra_requests: false, cacheHit: false })
    getChannelDeviceOverridePgMock.mockResolvedValue(null)
    requestInfosChannelPostgresMock.mockResolvedValue(null)
    requestInfosChannelDevicePostgresMock.mockResolvedValue(null)
    getAppOwnerPostgresMock.mockResolvedValue({
      allow_device_custom_id: true,
      channel_device_count: 12,
      expose_metadata: false,
      manifest_bundle_count: 0,
      owner_org: 'test-org',
      orgs: { management_email: 'owner@example.com' },
      plan_valid: true,
    })
    getChannelSelfOverrideMock.mockResolvedValue({
      app_id: 'com.test.app',
      device_id: '11111111-1111-4111-8111-111111111111',
      channel_id: {
        id: 42,
      },
    })
    requestInfosPostgresMock.mockRejectedValue(new Error('stop-after-request-infos'))
  })

  it('queries KV-backed channel_self override only for old plugin versions', async () => {
    const { updateWithPG } = await import('../backend/functions/_backend/plugin_runtime/utils/update.ts')
    const app = new Hono()
    const buildBody = (pluginVersion: string) => ({
      app_id: 'com.test.app',
      device_id: '11111111-1111-4111-8111-111111111111',
      platform: 'ios',
      version_build: '1.0.0',
      version_name: '1.0.0',
      version_os: '17.0',
      plugin_version: pluginVersion,
      defaultChannel: '',
      is_emulator: false,
      is_prod: true,
    })

    app.get('/old', c => updateWithPG(c, buildBody('7.33.0'), {} as any))
    app.get('/old-missing-kv', c => updateWithPG(c, buildBody('7.33.0'), {} as any))
    app.get('/new', c => updateWithPG(c, buildBody('7.34.0'), {} as any))

    const oldResponse = await app.fetch(new Request('http://localhost/old'), { CHANNEL_SELF_STORE: {} }, { waitUntil: () => { } } as any)

    expect(oldResponse.status).toBe(500)
    expect(getChannelSelfOverrideMock).toHaveBeenCalledOnce()

    expect(requestInfosPostgresMock).toHaveBeenCalledWith(expect.objectContaining({
      app_id: 'com.test.app',
      channelDeviceCount: 12,
      channelSelfOverrideChannelId: 42,
      defaultChannel: '',
      device_id: '11111111-1111-4111-8111-111111111111',
      includeMetadata: false,
      manifestBundleCount: 0,
      platform: 'ios',
    }))

    getChannelSelfOverrideMock.mockClear()
    requestInfosPostgresMock.mockClear()

    const newResponse = await app.fetch(new Request('http://localhost/new'), { CHANNEL_SELF_STORE: {} }, { waitUntil: () => { } } as any)

    expect(newResponse.status).toBe(500)
    expect(getChannelSelfOverrideMock).not.toHaveBeenCalled()
    expect(requestInfosPostgresMock).toHaveBeenCalledWith(expect.objectContaining({
      app_id: 'com.test.app',
      channelDeviceCount: 12,
      channelSelfOverrideChannelId: undefined,
      defaultChannel: '',
      device_id: '11111111-1111-4111-8111-111111111111',
      includeMetadata: false,
      manifestBundleCount: 0,
      platform: 'ios',
    }))

    getChannelSelfOverrideMock.mockResolvedValue(null)
    requestInfosPostgresMock.mockClear()

    const oldMissingKvResponse = await app.fetch(new Request('http://localhost/old-missing-kv'), { CHANNEL_SELF_STORE: {} }, { waitUntil: () => { } } as any)

    expect(oldMissingKvResponse.status).toBe(500)
    expect(getChannelSelfOverrideMock).toHaveBeenCalledOnce()
    expect(requestInfosPostgresMock).toHaveBeenCalledWith(expect.objectContaining({
      app_id: 'com.test.app',
      channelDeviceCount: 12,
      channelSelfOverrideChannelId: undefined,
      defaultChannel: '',
      device_id: '11111111-1111-4111-8111-111111111111',
      includeMetadata: false,
      manifestBundleCount: 0,
      platform: 'ios',
    }))
  })

  it('keeps native build errors ahead of channel prefetch and plugin rejection', async () => {
    const { updateWithPG } = await import('../backend/functions/_backend/plugin_runtime/utils/update.ts')
    getAppStatusMock.mockResolvedValue({ status: 'cloud', cacheHit: true, allow_device_custom_id: true, block_provider_infra_requests: false })
    const app = new Hono()
    app.get('/:build', c => updateWithPG(c, {
      app_id: 'com.example.app',
      device_id: '11111111-1111-4111-8111-111111111111',
      platform: 'ios',
      version_build: c.req.param('build'),
      version_name: '1.0.0',
      version_os: '17.0',
      plugin_version: '4.0.1',
      defaultChannel: '',
    }, {} as any))

    const unknown = await app.request('/unknown')
    expect(await unknown.json()).toMatchObject({ error: 'unknown_version_build' })
    expect(getAppOwnerPostgresMock).not.toHaveBeenCalled()
    const invalid = await app.request('/1.0.01')
    expect(invalid.status).toBe(200)
    expect(await invalid.json()).toMatchObject({ error: 'semver_error', message: expect.stringContaining('1.0.01') })
    expect(getAppOwnerPostgresMock).toHaveBeenCalledOnce()
    expect(requestInfosChannelPostgresMock).not.toHaveBeenCalled()
    expect(requestInfosPostgresMock).not.toHaveBeenCalled()
  })

  it('reuses cloud channel prefetch and skips requestInfosPostgres', async () => {
    const { updateWithPG } = await import('../backend/functions/_backend/plugin_runtime/utils/update.ts')
    getAppStatusMock.mockResolvedValue({
      status: 'cloud',
      allow_device_custom_id: true,
      block_provider_infra_requests: false,
      cacheHit: true,
    })
    requestInfosChannelPostgresMock.mockResolvedValue({
      version: {
        id: 1,
        name: '1.0.0',
        external_url: null,
        r2_path: 'app/1.0.0.zip',
        checksum: null,
        session_key: null,
        storage_provider: 'r2',
        min_update_version: null,
        comment: null,
        link: null,
      },
      channels: {
        id: 7,
        name: 'production',
        allow_device_self_set: false,
        public: true,
        disable_auto_update: 'major',
        disable_auto_update_under_native: true,
        ios: true,
        android: true,
        electron: false,
      },
    } as any)
    getAppOwnerPostgresMock.mockResolvedValue({
      allow_device_custom_id: true,
      channel_device_count: 0,
      expose_metadata: false,
      manifest_bundle_count: 0,
      rollout_channel_count: 0,
      rollout_paused_version_names: [],
      owner_org: 'test-org',
      orgs: { management_email: 'owner@example.com' },
      plan_valid: true,
      block_provider_infra_requests: false,
    })

    const app = new Hono()
    app.get('/', c => updateWithPG(c, {
      app_id: 'com.test.app',
      device_id: '11111111-1111-4111-8111-111111111111',
      platform: 'ios',
      version_build: '1.0.0',
      version_name: '1.0.0',
      version_os: '17.0',
      plugin_version: '7.34.0',
      defaultChannel: '',
      is_emulator: false,
      is_prod: true,
    }, {} as any))

    const response = await app.fetch(new Request('http://localhost/'), { CHANNEL_SELF_STORE: {} }, { waitUntil: () => { } } as any)
    expect(response.status).toBe(200)
    expect(requestInfosChannelPostgresMock).toHaveBeenCalled()
    expect(requestInfosPostgresMock).not.toHaveBeenCalled()
    expect(sendNotifToOrgMembersCachedMock).not.toHaveBeenCalled()
  })

  it('emits legacy channel shutdown notification when update resolves via self-settable KV override', async () => {
    const { updateWithPG } = await import('../backend/functions/_backend/plugin_runtime/utils/update.ts')
    const overrideRow = (allowSelfSet: boolean) => ({
      channelData: null,
      channelOverride: {
        version: {
          id: 1,
          name: '1.0.0',
          external_url: null,
          r2_path: 'app/1.0.0.zip',
          checksum: null,
          session_key: null,
          storage_provider: 'r2',
          min_update_version: null,
          comment: null,
          link: null,
        },
        channels: {
          id: 42,
          name: 'beta',
          allow_device_self_set: allowSelfSet,
          public: false,
          disable_auto_update: 'none',
          disable_auto_update_under_native: false,
          ios: true,
          android: true,
          electron: false,
        },
      },
    })
    requestInfosPostgresMock.mockResolvedValue(overrideRow(true))

    const app = new Hono()
    const run = (pluginVersion: string) => app.fetch(new Request(`http://localhost/?v=${pluginVersion}`), { CHANNEL_SELF_STORE: {} }, { waitUntil: () => { } } as any)
    app.get('/', (c) => {
      const pluginVersion = new URL(c.req.url).searchParams.get('v') ?? '7.33.0'
      return updateWithPG(c, {
        app_id: 'com.test.app',
        device_id: '11111111-1111-4111-8111-111111111111',
        platform: 'ios',
        version_build: '1.0.0',
        version_name: '1.0.0',
        version_os: '17.0',
        plugin_version: pluginVersion,
        defaultChannel: '',
        is_emulator: false,
        is_prod: true,
      }, {} as any)
    })

    const legacyRes = await run('7.33.0')
    expect(legacyRes.status).toBe(200)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(sendNotifToOrgMembersCachedMock).toHaveBeenCalledWith(
      expect.anything(),
      'plugin:legacy_channel_upgrade',
      'channel_self_rejected',
      expect.objectContaining({
        app_id: 'com.test.app',
        channel: 'beta',
        plugin_version: '7.33.0',
        source: 'updates_override',
      }),
      'test-org',
      expect.stringMatching(/^legacy-channel-shutdown:2027-03-31:/),
      '0 0 * * *',
      expect.anything(),
    )

    sendNotifToOrgMembersCachedMock.mockClear()
    requestInfosPostgresMock.mockResolvedValue(overrideRow(false))
    const forcedRes = await run('7.33.0')
    expect(forcedRes.status).toBe(200)
    expect(sendNotifToOrgMembersCachedMock).not.toHaveBeenCalled()

    sendNotifToOrgMembersCachedMock.mockClear()
    getChannelSelfOverrideMock.mockResolvedValue({
      app_id: 'com.test.app',
      device_id: '11111111-1111-4111-8111-111111111111',
      channel_id: {
        id: 42,
      },
      is_device_self_set: false,
    })
    requestInfosPostgresMock.mockResolvedValue(overrideRow(true))
    const forcedSelfSettableRes = await run('7.33.0')
    expect(forcedSelfSettableRes.status).toBe(200)
    expect(sendNotifToOrgMembersCachedMock).not.toHaveBeenCalled()

    getChannelSelfOverrideMock.mockResolvedValue({
      app_id: 'com.test.app',
      device_id: '11111111-1111-4111-8111-111111111111',
      channel_id: {
        id: 42,
      },
    })
    sendNotifToOrgMembersCachedMock.mockClear()
    requestInfosPostgresMock.mockResolvedValue(overrideRow(true))
    const modernRes = await run('7.34.0')
    expect(modernRes.status).toBe(200)
    expect(sendNotifToOrgMembersCachedMock).not.toHaveBeenCalled()
  })

  it('skips unmarked pre-deploy forced overrides matching channel_devices or plugin state', async () => {
    const { updateWithPG } = await import('../backend/functions/_backend/plugin_runtime/utils/update.ts')
    const overrideRow = {
      channelData: null,
      channelOverride: {
        version: {
          id: 1,
          name: '1.0.0',
          external_url: null,
          r2_path: 'app/1.0.0.zip',
          checksum: null,
          session_key: null,
          storage_provider: 'r2',
          min_update_version: null,
          comment: null,
          link: null,
        },
        channels: {
          id: 42,
          name: 'beta',
          allow_device_self_set: true,
          public: false,
          disable_auto_update: 'none',
          disable_auto_update_under_native: false,
          ios: true,
          android: true,
          electron: false,
        },
      },
    }
    const body = {
      app_id: 'com.test.app',
      device_id: '11111111-1111-4111-8111-111111111111',
      platform: 'ios',
      version_build: '1.0.0',
      version_name: '1.0.0',
      version_os: '17.0',
      plugin_version: '7.33.0',
      defaultChannel: '',
      is_emulator: false,
      is_prod: true,
    }
    requestInfosPostgresMock.mockResolvedValue(overrideRow)

    let currentPgDb: Record<string, unknown> = {}
    const app = new Hono()
    app.get('/', c => updateWithPG(c, body, currentPgDb as any))
    const run = () => app.fetch(new Request('http://localhost/'), { CHANNEL_SELF_STORE: {} }, { waitUntil: () => { } } as any)
    const flushBackground = () => new Promise(resolve => setTimeout(resolve, 0))

    getChannelDeviceOverridePgMock.mockResolvedValueOnce({
      app_id: 'com.test.app',
      device_id: '11111111-1111-4111-8111-111111111111',
      channel_id: { id: 42, allow_device_self_set: true, name: 'beta' },
    })
    expect((await run()).status).toBe(200)
    await flushBackground()
    expect(getChannelDeviceOverridePgMock).toHaveBeenCalledOnce()
    expect(sendNotifToOrgMembersCachedMock).not.toHaveBeenCalled()

    getChannelDeviceOverridePgMock.mockClear()
    sendNotifToOrgMembersCachedMock.mockClear()
    resetLegacyChannelShutdownSkipCacheForTests()
    getChannelDeviceOverridePgMock.mockResolvedValueOnce({
      app_id: 'com.test.app',
      device_id: '11111111-1111-4111-8111-111111111111',
      channel_id: { id: 99, allow_device_self_set: true, name: 'other' },
    })
    expect((await run()).status).toBe(200)
    await flushBackground()
    expect(getChannelDeviceOverridePgMock).toHaveBeenCalledOnce()
    expect(sendNotifToOrgMembersCachedMock).toHaveBeenCalledOnce()

    getChannelDeviceOverridePgMock.mockClear()
    sendNotifToOrgMembersCachedMock.mockClear()
    getAppOwnerPostgresMock.mockResolvedValueOnce({
      allow_device_custom_id: true,
      channel_device_count: 0,
      expose_metadata: false,
      manifest_bundle_count: 0,
      owner_org: 'test-org',
      orgs: { management_email: 'owner@example.com' },
      plan_valid: true,
    })
    getChannelDeviceOverridePgMock.mockResolvedValueOnce({
      app_id: 'com.test.app',
      device_id: '11111111-1111-4111-8111-111111111111',
      channel_id: { id: 42, allow_device_self_set: true, name: 'beta' },
    })
    expect((await run()).status).toBe(200)
    await flushBackground()
    expect(getChannelDeviceOverridePgMock).toHaveBeenCalledOnce()
    expect(sendNotifToOrgMembersCachedMock).not.toHaveBeenCalled()

    getChannelDeviceOverridePgMock.mockClear()
    sendNotifToOrgMembersCachedMock.mockClear()
    resetLegacyChannelShutdownSkipCacheForTests()
    getAppOwnerPostgresMock.mockResolvedValueOnce({
      allow_device_custom_id: true,
      channel_device_count: 0,
      expose_metadata: false,
      manifest_bundle_count: 0,
      owner_org: 'test-org',
      orgs: { management_email: 'owner@example.com' },
      plan_valid: true,
    })
    expect((await run()).status).toBe(200)
    await flushBackground()
    expect(getChannelDeviceOverridePgMock).toHaveBeenCalledOnce()
    expect(sendNotifToOrgMembersCachedMock).toHaveBeenCalledOnce()

    getChannelDeviceOverridePgMock.mockClear()
    sendNotifToOrgMembersCachedMock.mockClear()
    resetLegacyChannelShutdownSkipCacheForTests()
    currentPgDb = {}
    const channelDeviceOverride = vi.fn(async () => ({
      app_id: 'com.test.app',
      device_id: '11111111-1111-4111-8111-111111111111',
      channel_id: { id: 42, allow_device_self_set: true, name: 'beta' },
    }))
    bindPluginStateQueries(currentPgDb, {
      appId: 'com.test.app',
      channelDeviceOverride,
    } as any)
    expect((await run()).status).toBe(200)
    await flushBackground()
    expect(channelDeviceOverride).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111')
    expect(getChannelDeviceOverridePgMock).not.toHaveBeenCalled()
    expect(sendNotifToOrgMembersCachedMock).not.toHaveBeenCalled()

    getChannelDeviceOverridePgMock.mockClear()
    sendNotifToOrgMembersCachedMock.mockClear()
    resetLegacyChannelShutdownSkipCacheForTests()
    channelDeviceOverride.mockRejectedValueOnce(new PluginStateMiss('device override not synced'))
    expect((await run()).status).toBe(200)
    await flushBackground()
    expect(getChannelDeviceOverridePgMock).not.toHaveBeenCalled()
    expect(sendNotifToOrgMembersCachedMock).not.toHaveBeenCalled()

    currentPgDb = {}
    getChannelDeviceOverridePgMock.mockClear()
    sendNotifToOrgMembersCachedMock.mockClear()
    resetLegacyChannelShutdownSkipCacheForTests()
    getChannelDeviceOverridePgMock.mockRejectedValueOnce(new Error('replica down'))
    expect((await run()).status).toBe(200)
    await flushBackground()
    expect(getChannelDeviceOverridePgMock).toHaveBeenCalledWith(
      expect.anything(),
      'com.test.app',
      '11111111-1111-4111-8111-111111111111',
      expect.anything(),
      { rethrowErrors: true },
    )
    expect(sendNotifToOrgMembersCachedMock).not.toHaveBeenCalled()

    getChannelDeviceOverridePgMock.mockClear()
    sendNotifToOrgMembersCachedMock.mockClear()
    getChannelSelfOverrideMock.mockResolvedValueOnce({
      app_id: 'com.test.app',
      device_id: '11111111-1111-4111-8111-111111111111',
      channel_id: { id: 42 },
      is_device_self_set: true,
    })
    expect((await run()).status).toBe(200)
    await flushBackground()
    expect(getChannelDeviceOverridePgMock).not.toHaveBeenCalled()
    expect(sendNotifToOrgMembersCachedMock).toHaveBeenCalledOnce()

    // A slow/stalled replica lookup must not block the update response, and
    // must close its dedicated read-only client once it settles.
    getChannelDeviceOverridePgMock.mockClear()
    sendNotifToOrgMembersCachedMock.mockClear()
    closeClientMock.mockClear()
    getPgClientMock.mockClear()
    resetLegacyChannelShutdownSkipCacheForTests()
    const lookupClient = { client: 'lookup-pg' }
    getPgClientMock.mockResolvedValueOnce(lookupClient)
    let resolveLookup!: (value: null) => void
    getChannelDeviceOverridePgMock.mockImplementationOnce(() => new Promise((resolve) => {
      resolveLookup = resolve
    }))
    expect((await run()).status).toBe(200)
    expect(sendNotifToOrgMembersCachedMock).not.toHaveBeenCalled()
    expect(closeClientMock).not.toHaveBeenCalled()
    resolveLookup(null)
    await flushBackground()
    expect(getPgClientMock).toHaveBeenCalledWith(expect.anything(), true)
    expect(closeClientMock).toHaveBeenCalledWith(expect.anything(), lookupClient)
    expect(sendNotifToOrgMembersCachedMock).toHaveBeenCalledOnce()
  })

})
