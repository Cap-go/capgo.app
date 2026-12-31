import { beforeEach, describe, expect, it, vi } from 'vitest'

const closeClientMock = vi.fn(() => Promise.resolve())
const getPgClientMock = vi.fn(() => ({ client: 'pg' }))
const getPgExecutorMock = vi.fn(() => ({}))
const deleteChannelDevicePgMock = vi.fn(() => Promise.resolve(true))
const getAppOwnerPostgresMock = vi.fn()
const getChannelByIdPgMock = vi.fn()
const getChannelByNamePgMock = vi.fn()
const getChannelsPgMock = vi.fn()
const getChannelDeviceOverridePgMock = vi.fn()
const upsertChannelDevicePgMock = vi.fn(() => Promise.resolve(true))
const getAppByIdPgMock = vi.fn()
const queryAppOwnerPostgresMock = vi.fn()
const getCompatibleChannelsPgMock = vi.fn()

const sendNotifToOrgMembersCachedMock = vi.fn(() => Promise.resolve())

;(globalThis as any).EdgeRuntime = undefined

vi.mock('../backend/functions/_backend/plugin_runtime/utils/appStatus.ts', () => ({
  getAppStatus: vi.fn(() => Promise.resolve({ status: 'cloud', allow_device_custom_id: true })),
  setAppStatus: vi.fn(() => Promise.resolve()),
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/channelSelfRateLimit.ts', () => ({
  checkChannelSelfIPRateLimit: vi.fn(() => Promise.resolve({ limited: false })),
  isChannelSelfRateLimited: vi.fn(() => Promise.resolve({ limited: false })),
  recordChannelSelfIPRequest: vi.fn(() => Promise.resolve()),
  recordChannelSelfRequest: vi.fn(() => Promise.resolve()),
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/discord.ts', () => ({
  sendDiscordAlert500: vi.fn(() => Promise.resolve()),
  sendDiscordAlert: vi.fn(() => Promise.resolve()),
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/notifications.ts', () => ({
  sendNotifOrgCached: vi.fn(() => Promise.resolve()),
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/org_email_notifications.ts', () => ({
  sendNotifToOrgMembersCached: sendNotifToOrgMembersCachedMock,
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/pg.ts', () => ({
  closeClient: closeClientMock,
  deleteChannelDevicePg: deleteChannelDevicePgMock,
  getAppByIdPg: getAppByIdPgMock,
  getAppOwnerPostgres: getAppOwnerPostgresMock,
  getChannelByIdPg: getChannelByIdPgMock,
  getChannelByNamePg: getChannelByNamePgMock,
  getChannelDeviceOverridePg: getChannelDeviceOverridePgMock,
  getChannelsPg: getChannelsPgMock,
  getCompatibleChannelsPg: getCompatibleChannelsPgMock,
  getPgExecutor: getPgExecutorMock,
  getMainChannelsPg: vi.fn(),
  getPgClient: getPgClientMock,
  logPgError: vi.fn(),
  queryAppOwnerPostgres: queryAppOwnerPostgresMock,
  setReplicationLagHeader: vi.fn(() => Promise.resolve()),
  upsertChannelDevicePg: upsertChannelDevicePgMock,
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/plugin_stats.ts', () => ({
  sendStatsAndDevice: vi.fn(() => Promise.resolve()),
}))

function putBody(pluginVersion: string) {
  return {
    app_id: 'com.test.app',
    device_id: '11111111-1111-4111-8111-111111111111',
    platform: 'ios',
    version_name: '1.0.0',
    version_build: '1.0.0',
    is_emulator: false,
    is_prod: true,
    plugin_version: pluginVersion,
  }
}

function createKvStore() {
  const values = new Map<string, string>()
  return {
    values,
    get: vi.fn(async (key: string, options?: { type?: string }) => {
      const value = values.get(key)
      if (!value)
        return null
      return options?.type === 'json' ? JSON.parse(value) : value
    }),
    put: vi.fn(async (key: string, value: string) => {
      values.set(key, value)
    }),
    delete: vi.fn(async (key: string) => {
      values.delete(key)
    }),
  }
}

function channelSelfStoreKey() {
  return 'channel_self:v1:com.test.app:11111111-1111-4111-8111-111111111111'
}

async function fetchPut(pluginVersion: string, env = {}) {
  const { app } = await import('../backend/functions/_backend/plugin_runtime/plugins/channel_self.ts')
  return app.fetch(new Request('http://localhost/', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(putBody(pluginVersion)),
  }), env, { waitUntil: () => { } } as any)
}

async function fetchPost(pluginVersion: string, env = {}) {
  const { app } = await import('../backend/functions/_backend/plugin_runtime/plugins/channel_self.ts')
  return app.fetch(new Request('http://localhost/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...putBody(pluginVersion),
      channel: 'beta',
    }),
  }), env, { waitUntil: () => { } } as any)
}

async function fetchDelete(pluginVersion: string, env = {}) {
  const { app } = await import('../backend/functions/_backend/plugin_runtime/plugins/channel_self.ts')
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(putBody(pluginVersion))) {
    params.set(key, String(value))
  }
  return app.fetch(new Request(`http://localhost/?${params.toString()}`, {
    method: 'DELETE',
  }), env, { waitUntil: () => { } } as any)
}

const { resetLegacyChannelShutdownSkipCacheForTests } = await import('../backend/functions/_backend/plugin_runtime/utils/legacy_channel_shutdown.ts')

describe('channel_self PUT database routing', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetLegacyChannelShutdownSkipCacheForTests()
    getAppOwnerPostgresMock.mockResolvedValue({
      allow_device_custom_id: true,
      owner_org: 'test-org',
      orgs: { management_email: 'owner@example.com' },
      plan_valid: true,
    })
    getChannelsPgMock.mockResolvedValue([
      {
        android: true,
        electron: true,
        ios: true,
        name: 'production',
      },
    ])
    getChannelDeviceOverridePgMock.mockResolvedValue(null)
    getChannelByNamePgMock.mockResolvedValue({
      id: 12,
      name: 'beta',
      allow_device_self_set: true,
      public: false,
      owner_org: 'test-org',
    })
    getChannelByIdPgMock.mockResolvedValue({
      id: 12,
      name: 'beta-current',
      allow_device_self_set: true,
      public: false,
      owner_org: 'test-org',
    })
  })

  it('uses primary for old plugin channel_devices read-after-write consistency', async () => {
    const response = await fetchPut('7.33.0')

    expect(response.status).toBe(200)
    expect(getPgClientMock).toHaveBeenCalledWith(expect.anything(), false)
  })

  it('uses replica for new plugin local channel storage reads', async () => {
    const response = await fetchPut('7.34.0')

    expect(response.status).toBe(200)
    expect(getPgClientMock).toHaveBeenCalledWith(expect.anything(), true)
  })

  it('uses replica and KV for old plugin reads when channel self store is bound', async () => {
    const kv = createKvStore()
    const response = await fetchPut('7.33.0', { CHANNEL_SELF_STORE: kv })

    expect(response.status).toBe(200)
    expect(getPgClientMock).toHaveBeenCalledWith(expect.anything(), true)
    expect(getChannelDeviceOverridePgMock).not.toHaveBeenCalled()
    expect(kv.get).toHaveBeenCalled()
  })

  it('resolves KV channel id through current channel metadata for old plugin reads', async () => {
    const kv = createKvStore()
    kv.values.set(channelSelfStoreKey(), JSON.stringify({
      app_id: 'com.test.app',
      device_id: '11111111-1111-4111-8111-111111111111',
      channel_id: 12,
      channel_name: 'stale-name',
      allow_device_self_set: false,
      updated_at: '2026-01-01T00:00:00.000Z',
    }))

    const response = await fetchPut('7.33.0', { CHANNEL_SELF_STORE: kv })

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      channel: 'beta-current',
      status: 'override',
      allowSet: true,
    })
    expect(getChannelByIdPgMock).toHaveBeenCalledWith(expect.anything(), 'com.test.app', 12, expect.anything())
  })

  it('uses replica and KV for old plugin writes when channel self store is bound', async () => {
    const kv = createKvStore()
    const response = await fetchPost('7.33.0', { CHANNEL_SELF_STORE: kv })

    expect(response.status).toBe(200)
    expect(getPgClientMock).toHaveBeenCalledWith(expect.anything(), true)
    expect(upsertChannelDevicePgMock).not.toHaveBeenCalled()
    expect(kv.put).toHaveBeenCalled()
    expect(JSON.parse(kv.put.mock.calls[0][1])).toEqual({
      app_id: 'com.test.app',
      device_id: '11111111-1111-4111-8111-111111111111',
      channel_id: 12,
      is_device_self_set: true,
      updated_at: expect.any(String),
    })
  })

  it('does not query KV for new plugin channel self storage when store is bound', async () => {
    const putKv = createKvStore()
    const putResponse = await fetchPut('7.34.0', { CHANNEL_SELF_STORE: putKv })

    expect(putResponse.status).toBe(200)
    expect(putKv.get).not.toHaveBeenCalled()
    expect(putKv.put).not.toHaveBeenCalled()
    expect(putKv.delete).not.toHaveBeenCalled()

    const postKv = createKvStore()
    const postResponse = await fetchPost('7.34.0', { CHANNEL_SELF_STORE: postKv })

    expect(postResponse.status).toBe(200)
    expect(postKv.get).not.toHaveBeenCalled()
    expect(postKv.put).not.toHaveBeenCalled()
    expect(postKv.delete).not.toHaveBeenCalled()

    const deleteKv = createKvStore()
    const deleteResponse = await fetchDelete('7.34.0', { CHANNEL_SELF_STORE: deleteKv })

    expect(deleteResponse.status).toBe(200)
    expect(deleteKv.get).not.toHaveBeenCalled()
    expect(deleteKv.put).not.toHaveBeenCalled()
    expect(deleteKv.delete).not.toHaveBeenCalled()
    expect(sendNotifToOrgMembersCachedMock).not.toHaveBeenCalled()
  })

  it('notifies legacy channel shutdown on POST set, main-channel reset, and already-set', async () => {
    const kv = createKvStore()
    const setRes = await fetchPost('7.33.0', { CHANNEL_SELF_STORE: kv })
    expect(setRes.status).toBe(200)
    expect(sendNotifToOrgMembersCachedMock).toHaveBeenCalledWith(
      expect.anything(),
      'plugin:legacy_channel_upgrade',
      'channel_self_rejected',
      expect.objectContaining({
        app_id: 'com.test.app',
        channel: 'beta',
        plugin_version: '7.33.0',
        cutoff_date: '2027-03-31',
        source: 'channel_self_set',
      }),
      'test-org',
      expect.stringMatching(/^legacy-channel-shutdown:2027-03-31:/),
      '0 0 * * *',
      expect.anything(),
    )

    sendNotifToOrgMembersCachedMock.mockClear()
    const alreadySetRes = await fetchPost('7.33.0', { CHANNEL_SELF_STORE: kv })
    expect(alreadySetRes.status).toBe(200)
    expect(sendNotifToOrgMembersCachedMock).toHaveBeenCalledWith(
      expect.anything(),
      'plugin:legacy_channel_upgrade',
      'channel_self_rejected',
      expect.objectContaining({
        app_id: 'com.test.app',
        channel: 'beta',
        source: 'channel_self_set',
      }),
      'test-org',
      expect.stringMatching(/^legacy-channel-shutdown:2027-03-31:/),
      '0 0 * * *',
      expect.anything(),
    )

    sendNotifToOrgMembersCachedMock.mockClear()
    const { getMainChannelsPg } = await import('../backend/functions/_backend/plugin_runtime/utils/pg.ts')
    vi.mocked(getMainChannelsPg).mockResolvedValue([{ name: 'beta', ios: true, android: false, electron: false }] as any)
    const resetRes = await fetchPost('7.33.0', { CHANNEL_SELF_STORE: kv })
    expect(resetRes.status).toBe(200)
    expect(sendNotifToOrgMembersCachedMock).toHaveBeenCalledWith(
      expect.anything(),
      'plugin:legacy_channel_upgrade',
      'channel_self_rejected',
      expect.objectContaining({
        app_id: 'com.test.app',
        channel: 'beta',
        source: 'channel_self_set',
      }),
      'test-org',
      expect.stringMatching(/^legacy-channel-shutdown:2027-03-31:/),
      '0 0 * * *',
      expect.anything(),
    )
  })

  it('notifies legacy channel shutdown on PUT only for self-settable overrides and on DELETE', async () => {
    const kv = createKvStore()
    kv.values.set(channelSelfStoreKey(), JSON.stringify({
      app_id: 'com.test.app',
      device_id: '11111111-1111-4111-8111-111111111111',
      channel_id: 12,
      updated_at: '2026-01-01T00:00:00.000Z',
    }))

    const flushBackground = () => new Promise(resolve => setTimeout(resolve, 0))
    const putRes = await fetchPut('7.33.0', { CHANNEL_SELF_STORE: kv })
    expect(putRes.status).toBe(200)
    await flushBackground()
    expect(sendNotifToOrgMembersCachedMock).toHaveBeenCalledWith(
      expect.anything(),
      'plugin:legacy_channel_upgrade',
      'channel_self_rejected',
      expect.objectContaining({
        app_id: 'com.test.app',
        channel: 'beta-current',
        plugin_version: '7.33.0',
        source: 'channel_self_get',
      }),
      'test-org',
      expect.stringMatching(/^legacy-channel-shutdown:2027-03-31:/),
      '0 0 * * *',
      expect.anything(),
    )

    sendNotifToOrgMembersCachedMock.mockClear()
    getChannelByIdPgMock.mockResolvedValueOnce({
      id: 12,
      name: 'forced-private',
      allow_device_self_set: false,
      public: false,
      owner_org: 'test-org',
    })
    const forcedPutRes = await fetchPut('7.33.0', { CHANNEL_SELF_STORE: kv })
    expect(forcedPutRes.status).toBe(200)
    expect(sendNotifToOrgMembersCachedMock).not.toHaveBeenCalled()

    sendNotifToOrgMembersCachedMock.mockClear()
    kv.values.set(channelSelfStoreKey(), JSON.stringify({
      app_id: 'com.test.app',
      device_id: '11111111-1111-4111-8111-111111111111',
      channel_id: 12,
      is_device_self_set: false,
      updated_at: '2026-01-01T00:00:00.000Z',
    }))
    const forcedSelfSettableChannelPutRes = await fetchPut('7.33.0', { CHANNEL_SELF_STORE: kv })
    expect(forcedSelfSettableChannelPutRes.status).toBe(200)
    expect(sendNotifToOrgMembersCachedMock).not.toHaveBeenCalled()

    kv.values.set(channelSelfStoreKey(), JSON.stringify({
      app_id: 'com.test.app',
      device_id: '11111111-1111-4111-8111-111111111111',
      channel_id: 12,
      updated_at: '2026-01-01T00:00:00.000Z',
    }))

    sendNotifToOrgMembersCachedMock.mockClear()
    const deleteRes = await fetchDelete('7.33.0', { CHANNEL_SELF_STORE: kv })
    expect(deleteRes.status).toBe(200)
    expect(sendNotifToOrgMembersCachedMock).toHaveBeenCalledWith(
      expect.anything(),
      'plugin:legacy_channel_upgrade',
      'channel_self_rejected',
      expect.objectContaining({
        app_id: 'com.test.app',
        channel: 'beta-current',
        plugin_version: '7.33.0',
        source: 'channel_self_delete',
      }),
      'test-org',
      expect.stringMatching(/^legacy-channel-shutdown:2027-03-31:/),
      '0 0 * * *',
      expect.anything(),
    )

    sendNotifToOrgMembersCachedMock.mockClear()
    kv.values.delete(channelSelfStoreKey())
    const noOverridePutRes = await fetchPut('7.33.0', { CHANNEL_SELF_STORE: kv })
    expect(noOverridePutRes.status).toBe(200)
    expect(sendNotifToOrgMembersCachedMock).not.toHaveBeenCalled()
  })

  it('skips unmarked pre-deploy forced overrides matching channel_devices on PUT', async () => {
    const kv = createKvStore()
    kv.values.set(channelSelfStoreKey(), JSON.stringify({
      app_id: 'com.test.app',
      device_id: '11111111-1111-4111-8111-111111111111',
      channel_id: 12,
      updated_at: '2026-01-01T00:00:00.000Z',
    }))

    const flushBackground = () => new Promise(resolve => setTimeout(resolve, 0))
    getChannelDeviceOverridePgMock.mockResolvedValueOnce({
      app_id: 'com.test.app',
      device_id: '11111111-1111-4111-8111-111111111111',
      channel_id: { id: 12, allow_device_self_set: true, name: 'beta-current' },
    })
    expect((await fetchPut('7.33.0', { CHANNEL_SELF_STORE: kv })).status).toBe(200)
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
    expect((await fetchPut('7.33.0', { CHANNEL_SELF_STORE: kv })).status).toBe(200)
    await flushBackground()
    expect(getChannelDeviceOverridePgMock).toHaveBeenCalledOnce()
    expect(sendNotifToOrgMembersCachedMock).toHaveBeenCalledOnce()

    getChannelDeviceOverridePgMock.mockClear()
    sendNotifToOrgMembersCachedMock.mockClear()
    getAppOwnerPostgresMock.mockResolvedValueOnce({
      allow_device_custom_id: true,
      channel_device_count: 0,
      owner_org: 'test-org',
      orgs: { management_email: 'owner@example.com' },
      plan_valid: true,
    })
    getChannelDeviceOverridePgMock.mockResolvedValueOnce({
      app_id: 'com.test.app',
      device_id: '11111111-1111-4111-8111-111111111111',
      channel_id: { id: 12, allow_device_self_set: true, name: 'beta-current' },
    })
    expect((await fetchPut('7.33.0', { CHANNEL_SELF_STORE: kv })).status).toBe(200)
    await flushBackground()
    expect(getChannelDeviceOverridePgMock).toHaveBeenCalledOnce()
    expect(sendNotifToOrgMembersCachedMock).not.toHaveBeenCalled()

    getChannelDeviceOverridePgMock.mockClear()
    sendNotifToOrgMembersCachedMock.mockClear()
    resetLegacyChannelShutdownSkipCacheForTests()
    getAppOwnerPostgresMock.mockResolvedValueOnce({
      allow_device_custom_id: true,
      channel_device_count: 0,
      owner_org: 'test-org',
      orgs: { management_email: 'owner@example.com' },
      plan_valid: true,
    })
    expect((await fetchPut('7.33.0', { CHANNEL_SELF_STORE: kv })).status).toBe(200)
    await flushBackground()
    expect(getChannelDeviceOverridePgMock).toHaveBeenCalledOnce()
    expect(sendNotifToOrgMembersCachedMock).toHaveBeenCalledOnce()

    getChannelDeviceOverridePgMock.mockClear()
    sendNotifToOrgMembersCachedMock.mockClear()
    resetLegacyChannelShutdownSkipCacheForTests()
    getChannelDeviceOverridePgMock.mockRejectedValueOnce(new Error('replica down'))
    expect((await fetchPut('7.33.0', { CHANNEL_SELF_STORE: kv })).status).toBe(200)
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
    kv.values.set(channelSelfStoreKey(), JSON.stringify({
      app_id: 'com.test.app',
      device_id: '11111111-1111-4111-8111-111111111111',
      channel_id: 12,
      is_device_self_set: true,
      updated_at: '2026-01-01T00:00:00.000Z',
    }))
    expect((await fetchPut('7.33.0', { CHANNEL_SELF_STORE: kv })).status).toBe(200)
    await flushBackground()
    expect(getChannelDeviceOverridePgMock).not.toHaveBeenCalled()
    expect(sendNotifToOrgMembersCachedMock).toHaveBeenCalledOnce()

    // A slow/stalled replica lookup must not block PUT /channel_self, and
    // must close its dedicated read-only client once it settles.
    getChannelDeviceOverridePgMock.mockClear()
    sendNotifToOrgMembersCachedMock.mockClear()
    closeClientMock.mockClear()
    getPgClientMock.mockClear()
    resetLegacyChannelShutdownSkipCacheForTests()
    const requestClient = { client: 'request-pg' }
    const lookupClient = { client: 'lookup-pg' }
    getPgClientMock.mockReturnValueOnce(requestClient as any).mockReturnValueOnce(lookupClient as any)
    kv.values.set(channelSelfStoreKey(), JSON.stringify({
      app_id: 'com.test.app',
      device_id: '11111111-1111-4111-8111-111111111111',
      channel_id: 12,
      updated_at: '2026-01-01T00:00:00.000Z',
    }))
    let resolveLookup!: (value: null) => void
    getChannelDeviceOverridePgMock.mockImplementationOnce(() => new Promise((resolve) => {
      resolveLookup = resolve
    }))
    expect((await fetchPut('7.33.0', { CHANNEL_SELF_STORE: kv })).status).toBe(200)
    expect(sendNotifToOrgMembersCachedMock).not.toHaveBeenCalled()
    expect(closeClientMock).not.toHaveBeenCalledWith(expect.anything(), lookupClient)
    resolveLookup(null)
    await flushBackground()
    expect(getPgClientMock).toHaveBeenNthCalledWith(2, expect.anything(), true)
    expect(closeClientMock).toHaveBeenCalledWith(expect.anything(), lookupClient)
    expect(sendNotifToOrgMembersCachedMock).toHaveBeenCalledOnce()
  })
})

function listRequest() {
  const params = new URLSearchParams({
    app_id: 'com.test.app',
    platform: 'ios',
    is_emulator: 'false',
    is_prod: 'true',
  })
  return new Request(`http://localhost/?${params.toString()}`)
}

async function fetchList() {
  const { app } = await import('../backend/functions/_backend/plugin_runtime/plugins/channel_self.ts')
  return app.fetch(listRequest(), {}, { waitUntil: () => { } } as any)
}

describe('channel_self read fan-out', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    const owner = {
      allow_device_custom_id: true,
      owner_org: 'test-org',
      orgs: { management_email: 'owner@example.com' },
      plan_valid: true,
    }
    getAppOwnerPostgresMock.mockResolvedValue(owner)
    queryAppOwnerPostgresMock.mockResolvedValue(owner)
    getCompatibleChannelsPgMock.mockResolvedValue([
      { id: 7, name: 'beta', public: false, allow_device_self_set: true },
    ])
    getChannelDeviceOverridePgMock.mockResolvedValue(null)
  })

  it('lists compatible channels with a single app owner read', async () => {
    const response = await fetchList()

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual([{ id: 7, name: 'beta', public: false, allow_self_set: true }])
    expect(queryAppOwnerPostgresMock).toHaveBeenCalledTimes(1)
    expect(getAppByIdPgMock).not.toHaveBeenCalled()
    expect(getAppOwnerPostgresMock).not.toHaveBeenCalled()
  })

  it('answers a missing app as on-premise after one owner read', async () => {
    queryAppOwnerPostgresMock.mockResolvedValue(null)
    const response = await fetchList()

    expect(response.status).toBe(429)
    expect(queryAppOwnerPostgresMock).toHaveBeenCalledTimes(1)
    expect(getCompatibleChannelsPgMock).not.toHaveBeenCalled()
  })

  it('does not answer on-premise when the owner read fails', async () => {
    queryAppOwnerPostgresMock.mockRejectedValue(new Error('connection lost'))
    const response = await fetchList()

    expect(response.status).toBeGreaterThanOrEqual(500)
    expect(getCompatibleChannelsPgMock).not.toHaveBeenCalled()
  })
})
