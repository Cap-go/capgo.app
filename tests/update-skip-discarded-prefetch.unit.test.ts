import type { UpdatePathTiming } from '../backend/functions/_backend/plugin_runtime/utils/update.ts'
import { Hono } from 'hono/tiny'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const closeClientMock = vi.fn(() => Promise.resolve())
const getPgClientMock = vi.fn()
const getAppOwnerPostgresMock = vi.fn()
const getChannelDeviceOverridePgMock = vi.fn()
const requestInfosPostgresMock = vi.fn()
const requestInfosChannelPostgresMock = vi.fn()
const requestInfosChannelDevicePostgresMock = vi.fn()
const getChannelSelfOverrideMock = vi.fn()
const getAppStatusMock = vi.fn()
const sendStatsAndDeviceMock = vi.fn(() => Promise.resolve())
const onPremStatsMock = vi.fn(() => Promise.resolve(new Response(JSON.stringify({ error: 'on_premise_app' }), { status: 429 })))

;(globalThis as { EdgeRuntime?: unknown }).EdgeRuntime = undefined

vi.mock('../backend/functions/_backend/plugin_runtime/utils/appStatus.ts', () => ({
  defaultAppStatusMiss: () => ({ status: null, allow_device_custom_id: true, block_provider_infra_requests: false, cacheHit: false }),
  getAppStatus: getAppStatusMock,
  setAppStatus: vi.fn(() => Promise.resolve()),
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/channelSelfStore.ts', () => ({
  getChannelSelfOverride: getChannelSelfOverrideMock,
  isChannelSelfStoreEnabled: vi.fn(() => true),
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/downloadUrl.ts', () => ({
  getBundleUrl: vi.fn(() => Promise.resolve('https://files.example.com/bundle.zip')),
  getManifestUrl: vi.fn(() => []),
  servingDownloadGrant: vi.fn(() => Promise.resolve(null)),
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/notifications.ts', () => ({
  sendNotifOrgCached: vi.fn(() => Promise.resolve()),
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/org_email_notifications.ts', () => ({
  sendNotifToOrgMembersCached: vi.fn(() => Promise.resolve()),
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/pg.ts', () => ({
  closeClient: closeClientMock,
  createLazyPgClient: vi.fn(() => ({ client: { client: 'lazy-pg' }, isConnected: () => false, close: () => Promise.resolve() })),
  getAppBlockProviderInfraRequestsPostgres: vi.fn(() => Promise.resolve({ status: 'not_found' })),
  getAppOwnerPostgres: getAppOwnerPostgresMock,
  getChannelDeviceOverridePg: getChannelDeviceOverridePgMock,
  getDatabaseURL: vi.fn(() => 'postgres://localhost/test'),
  getLazyPgQueryCount: vi.fn(() => 0),
  getOverriddenDeviceIdsPg: vi.fn(() => Promise.resolve([])),
  getPgClient: getPgClientMock,
  getPgExecutor: vi.fn(() => ({})),
  getReadReplicaBinding: vi.fn(() => null),
  refreshReplicationLag: vi.fn(() => Promise.resolve()),
  requestInfosChannelDevicePostgres: requestInfosChannelDevicePostgresMock,
  requestInfosChannelPostgres: requestInfosChannelPostgresMock,
  requestInfosPostgres: requestInfosPostgresMock,
  requestManifestEntriesPostgres: vi.fn(() => Promise.resolve([])),
  setReplicationLagHeader: vi.fn(() => Promise.resolve()),
  withReadOnlyPgTransientRetry: vi.fn((_c, _op, create, run) => create().then(run)),
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/plugin_stats.ts', () => ({
  createStatsBandwidth: vi.fn(() => Promise.resolve()),
  createStatsMau: vi.fn(() => Promise.resolve()),
  createStatsVersion: vi.fn(() => Promise.resolve()),
  onPremStats: onPremStatsMock,
  sendStatsAndDevice: sendStatsAndDeviceMock,
}))

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function buildChannelRow(overrides: {
  versionName?: string
  channelName?: string
  channelId?: number
  isPublic?: boolean
  allowSelfSet?: boolean
} = {}) {
  return {
    version: {
      id: 1,
      name: overrides.versionName ?? '1.0.0',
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
      id: overrides.channelId ?? 7,
      name: overrides.channelName ?? 'production',
      allow_device_self_set: overrides.allowSelfSet ?? false,
      public: overrides.isPublic ?? true,
      disable_auto_update: 'none',
      disable_auto_update_under_native: false,
      ios: true,
      android: true,
      electron: false,
      allow_prod: true,
      allow_dev: true,
      allow_device: true,
      allow_emulator: true,
      paused_at: null,
    },
  }
}

function buildBody(overrides: Partial<{
  plugin_version: string
  version_name: string
  version_build: string
  defaultChannel: string
}> = {}) {
  return {
    app_id: 'com.test.app',
    device_id: '11111111-1111-4111-8111-111111111111',
    platform: 'ios',
    version_build: overrides.version_build ?? '1.0.0',
    version_name: overrides.version_name ?? '1.0.0',
    version_os: '17.0',
    plugin_version: overrides.plugin_version ?? '7.35.0',
    defaultChannel: overrides.defaultChannel ?? '',
    is_emulator: false,
    is_prod: true,
  }
}

function buildOwner(overrides: Partial<{
  expose_metadata: boolean
  rollout_channel_count: number
  rollout_paused_version_names: string[]
  channel_device_count: number
  plan_valid: boolean
}> = {}) {
  return {
    allow_device_custom_id: true,
    block_provider_infra_requests: false,
    channel_device_count: overrides.channel_device_count ?? 0,
    expose_metadata: overrides.expose_metadata ?? false,
    manifest_bundle_count: 0,
    rollout_channel_count: overrides.rollout_channel_count ?? 0,
    rollout_paused_version_names: overrides.rollout_paused_version_names ?? [],
    owner_org: 'test-org',
    orgs: { management_email: 'owner@example.com' },
    plan_valid: overrides.plan_valid ?? true,
  }
}

async function flushMicrotasks(rounds = 32) {
  for (let i = 0; i < rounds; i += 1)
    await Promise.resolve()
}

function prefetchTimeoutCalls(spy: { mock: { calls: unknown[][] } }) {
  return spy.mock.calls.filter(call => call[1] === 50)
}

describe('updateWithPG channel prefetch discard and timer hygiene', () => {
  const unhandledRejections: unknown[] = []
  const onUnhandledRejection = (reason: unknown) => {
    unhandledRejections.push(reason)
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    unhandledRejections.length = 0
    process.on('unhandledRejection', onUnhandledRejection)

    getPgClientMock.mockResolvedValue({ client: 'prefetch-pg' })
    getAppStatusMock.mockResolvedValue({
      status: 'cloud',
      allow_device_custom_id: true,
      block_provider_infra_requests: false,
      cacheHit: true,
    })
    getChannelDeviceOverridePgMock.mockResolvedValue(null)
    getChannelSelfOverrideMock.mockResolvedValue(null)
    requestInfosChannelDevicePostgresMock.mockResolvedValue(null)
    requestInfosChannelPostgresMock.mockResolvedValue(buildChannelRow())
    requestInfosPostgresMock.mockResolvedValue({
      channelData: buildChannelRow(),
      channelOverride: null,
    })
    getAppOwnerPostgresMock.mockResolvedValue(buildOwner())
  })

  afterEach(() => {
    process.off('unhandledRejection', onUnhandledRejection)
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('skips the 50ms prefetch wait for rollout requests and survives late prefetch rejection', async () => {
    const { updateWithPG } = await import('../backend/functions/_backend/plugin_runtime/utils/update.ts')
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
    const prefetchDeferred = createDeferred<ReturnType<typeof buildChannelRow> | null>()
    const prefetchClient = { client: 'slow-rollout-prefetch' }
    getPgClientMock.mockResolvedValueOnce(prefetchClient)
    requestInfosChannelPostgresMock.mockImplementationOnce(() => prefetchDeferred.promise)
    getAppOwnerPostgresMock.mockResolvedValueOnce(buildOwner({ rollout_channel_count: 1 }))

    const pathTiming: UpdatePathTiming = {}
    const app = new Hono()
    app.get('/', c => updateWithPG(c, buildBody(), {} as any, undefined, pathTiming))

    // Resolves immediately at t=0 without advancing fake timers (0ms wait vs 50ms before).
    const response = await app.fetch(new Request('http://localhost/'), {}, { waitUntil: () => {} } as any)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ error: 'no_new_version_available' })
    expect(pathTiming.channelPrefetchHit).toBe(false)
    expect(requestInfosPostgresMock).toHaveBeenCalledOnce()
    expect(prefetchTimeoutCalls(setTimeoutSpy)).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)

    // Late rejection in background must close its client and never raise unhandledRejection.
    prefetchDeferred.reject(new Error('slow prefetch failed'))
    await flushMicrotasks()
    expect(closeClientMock).toHaveBeenCalledWith(expect.anything(), prefetchClient)
    expect(unhandledRejections).toEqual([])
  })

  it('skips the 50ms prefetch wait for paused rollout version requests', async () => {
    const { updateWithPG } = await import('../backend/functions/_backend/plugin_runtime/utils/update.ts')
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
    const prefetchDeferred = createDeferred<ReturnType<typeof buildChannelRow> | null>()
    requestInfosChannelPostgresMock.mockImplementationOnce(() => prefetchDeferred.promise)
    getAppOwnerPostgresMock.mockResolvedValueOnce(buildOwner({
      rollout_channel_count: 0,
      rollout_paused_version_names: ['1.0.0'],
    }))

    const pathTiming: UpdatePathTiming = {}
    const app = new Hono()
    app.get('/', c => updateWithPG(c, buildBody({ version_name: '1.0.0' }), {} as any, undefined, pathTiming))

    const response = await app.fetch(new Request('http://localhost/'), {}, { waitUntil: () => {} } as any)
    expect(response.status).toBe(200)
    expect(pathTiming.channelPrefetchHit).toBe(false)
    expect(requestInfosPostgresMock).toHaveBeenCalledOnce()
    expect(prefetchTimeoutCalls(setTimeoutSpy)).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)

    prefetchDeferred.resolve(null)
    await flushMicrotasks()
    expect(unhandledRejections).toEqual([])
  })

  it('skips the 50ms prefetch wait for metadata requests and survives late prefetch rejection', async () => {
    const { updateWithPG } = await import('../backend/functions/_backend/plugin_runtime/utils/update.ts')
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
    const prefetchDeferred = createDeferred<ReturnType<typeof buildChannelRow> | null>()
    const prefetchClient = { client: 'slow-metadata-prefetch' }
    getPgClientMock.mockResolvedValueOnce(prefetchClient)
    requestInfosChannelPostgresMock.mockImplementationOnce(() => prefetchDeferred.promise)
    getAppOwnerPostgresMock.mockResolvedValueOnce(buildOwner({ expose_metadata: true }))

    const pathTiming: UpdatePathTiming = {}
    const app = new Hono()
    app.get('/', c => updateWithPG(c, buildBody({ plugin_version: '7.35.0' }), {} as any, undefined, pathTiming))

    const response = await app.fetch(new Request('http://localhost/'), {}, { waitUntil: () => {} } as any)
    expect(response.status).toBe(200)
    expect(pathTiming.channelPrefetchHit).toBe(false)
    expect(requestInfosPostgresMock).toHaveBeenCalledWith(expect.objectContaining({ includeMetadata: true }))
    expect(prefetchTimeoutCalls(setTimeoutSpy)).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)

    prefetchDeferred.reject(new Error('metadata slow prefetch error'))
    await flushMicrotasks()
    expect(closeClientMock).toHaveBeenCalledWith(expect.anything(), prefetchClient)
    expect(unhandledRejections).toEqual([])
  })

  it('skips the 50ms prefetch wait for channel_self override requests and survives late rejection', async () => {
    const { updateWithPG } = await import('../backend/functions/_backend/plugin_runtime/utils/update.ts')
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
    const prefetchDeferred = createDeferred<ReturnType<typeof buildChannelRow> | null>()
    const prefetchClient = { client: 'slow-self-override-prefetch' }
    getPgClientMock.mockResolvedValueOnce(prefetchClient)
    requestInfosChannelPostgresMock.mockImplementationOnce(() => prefetchDeferred.promise)
    getChannelSelfOverrideMock.mockResolvedValueOnce({
      app_id: 'com.test.app',
      device_id: '11111111-1111-4111-8111-111111111111',
      channel_id: { id: 42 },
    })

    const pathTiming: UpdatePathTiming = {}
    const app = new Hono()
    app.get('/', c => updateWithPG(c, buildBody({ plugin_version: '7.33.0' }), {} as any, undefined, pathTiming))

    const response = await app.fetch(new Request('http://localhost/'), { CHANNEL_SELF_STORE: {} }, { waitUntil: () => {} } as any)
    expect(response.status).toBe(200)
    expect(pathTiming.channelPrefetchHit).toBe(false)
    expect(requestInfosPostgresMock).toHaveBeenCalledWith(expect.objectContaining({
      channelSelfOverrideChannelId: 42,
    }))
    expect(prefetchTimeoutCalls(setTimeoutSpy)).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)

    prefetchDeferred.reject(new Error('self-override slow prefetch error'))
    await flushMicrotasks()
    expect(closeClientMock).toHaveBeenCalledWith(expect.anything(), prefetchClient)
    expect(unhandledRejections).toEqual([])
  })

  it('uses prefetched channel when it settles within 50ms and clears the timer in finally', async () => {
    const { updateWithPG } = await import('../backend/functions/_backend/plugin_runtime/utils/update.ts')
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout')
    const prefetchDeferred = createDeferred<ReturnType<typeof buildChannelRow> | null>()
    requestInfosChannelPostgresMock.mockImplementationOnce(() => prefetchDeferred.promise)

    const pathTiming: UpdatePathTiming = {}
    const app = new Hono()
    app.get('/', c => updateWithPG(c, buildBody(), {} as any, undefined, pathTiming))

    const responsePromise = app.fetch(new Request('http://localhost/'), {}, { waitUntil: () => {} } as any)
    await flushMicrotasks()

    // Prefetch is still pending, so the 50ms bounded race timer is active.
    const prefetchTimerIndex = setTimeoutSpy.mock.calls.findIndex(call => call[1] === 50)
    expect(prefetchTimerIndex).toBeGreaterThanOrEqual(0)
    const prefetchTimerId = setTimeoutSpy.mock.results[prefetchTimerIndex]?.value
    expect(prefetchTimeoutCalls(setTimeoutSpy)).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(1)

    // Settle before the 50ms timeout fires.
    prefetchDeferred.resolve(buildChannelRow())
    const response = await responsePromise

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ error: 'no_new_version_available' })
    expect(pathTiming.channelPrefetchHit).toBe(true)
    expect(requestInfosPostgresMock).not.toHaveBeenCalled()
    expect(clearTimeoutSpy).toHaveBeenCalledWith(prefetchTimerId)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('reuses already-settled prefetch without allocating a 50ms timer', async () => {
    const { updateWithPG } = await import('../backend/functions/_backend/plugin_runtime/utils/update.ts')
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
    const ownerDeferred = createDeferred<ReturnType<typeof buildOwner>>()
    getAppOwnerPostgresMock.mockImplementationOnce(() => ownerDeferred.promise)

    const pathTiming: UpdatePathTiming = {}
    const app = new Hono()
    app.get('/', c => updateWithPG(c, buildBody(), {} as any, undefined, pathTiming))

    const responsePromise = app.fetch(new Request('http://localhost/'), {}, { waitUntil: () => {} } as any)
    // Let prefetch finish while owner lookup is still pending.
    await flushMicrotasks()
    ownerDeferred.resolve(buildOwner())

    const response = await responsePromise
    expect(response.status).toBe(200)
    expect(pathTiming.channelPrefetchHit).toBe(true)
    expect(requestInfosPostgresMock).not.toHaveBeenCalled()
    expect(prefetchTimeoutCalls(setTimeoutSpy)).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('falls back cleanly to requestInfosPostgres after 50ms timeout and clears timer', async () => {
    const { updateWithPG } = await import('../backend/functions/_backend/plugin_runtime/utils/update.ts')
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout')
    const prefetchDeferred = createDeferred<ReturnType<typeof buildChannelRow> | null>()
    const prefetchClient = { client: 'timed-out-prefetch' }
    getPgClientMock.mockResolvedValueOnce(prefetchClient)
    requestInfosChannelPostgresMock.mockImplementationOnce(() => prefetchDeferred.promise)

    const pathTiming: UpdatePathTiming = {}
    const app = new Hono()
    app.get('/', c => updateWithPG(c, buildBody(), {} as any, undefined, pathTiming))

    const responsePromise = app.fetch(new Request('http://localhost/'), {}, { waitUntil: () => {} } as any)
    await flushMicrotasks()

    const prefetchTimerIndex = setTimeoutSpy.mock.calls.findIndex(call => call[1] === 50)
    expect(prefetchTimerIndex).toBeGreaterThanOrEqual(0)
    const prefetchTimerId = setTimeoutSpy.mock.results[prefetchTimerIndex]?.value
    expect(prefetchTimeoutCalls(setTimeoutSpy)).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(1)

    await vi.advanceTimersByTimeAsync(50)
    const response = await responsePromise

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ error: 'no_new_version_available' })
    expect(pathTiming.channelPrefetchHit).toBe(false)
    expect(requestInfosPostgresMock).toHaveBeenCalledOnce()
    expect(clearTimeoutSpy).toHaveBeenCalledWith(prefetchTimerId)
    expect(vi.getTimerCount()).toBe(0)

    // Late rejection after timeout must still clean up cleanly.
    prefetchDeferred.reject(new Error('late timeout rejection'))
    await flushMicrotasks()
    expect(closeClientMock).toHaveBeenCalledWith(expect.anything(), prefetchClient)
    expect(unhandledRejections).toEqual([])
  })

  it('preserves behavioral parity for private channel, on-prem 429, and cache-miss paths with zero leaked timers', async () => {
    const { updateWithPG } = await import('../backend/functions/_backend/plugin_runtime/utils/update.ts')
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')

    // 1. Private channel via prefetched channel still rejects self-assignment
    requestInfosChannelPostgresMock.mockResolvedValueOnce(buildChannelRow({
      versionName: '2.0.0',
      isPublic: false,
      allowSelfSet: false,
    }))
    const app = new Hono()
    app.get('/private', c => updateWithPG(c, buildBody({ version_name: '1.0.0' }), {} as any))
    app.get('/onprem', c => updateWithPG(c, buildBody(), {} as any))
    app.get('/cache-miss', c => updateWithPG(c, buildBody(), {} as any))

    const privateRes = await app.fetch(new Request('http://localhost/private'), {}, { waitUntil: () => {} } as any)
    expect(privateRes.status).toBe(200)
    expect(await privateRes.json()).toMatchObject({ error: 'cannot_update_via_private_channel' })
    expect(vi.getTimerCount()).toBe(0)

    // 2. On-prem status returns 429 without creating any prefetch timer
    getAppStatusMock.mockResolvedValueOnce({
      status: 'onprem',
      allow_device_custom_id: true,
      block_provider_infra_requests: false,
      cacheHit: true,
    })
    const onPremRes = await app.fetch(new Request('http://localhost/onprem'), {}, { waitUntil: () => {} } as any)
    expect(onPremRes.status).toBe(429)
    expect(onPremStatsMock).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)

    // 3. Cache-miss (status: null) does not allocate a prefetch timer
    setTimeoutSpy.mockClear()
    getAppStatusMock.mockResolvedValueOnce({
      status: null,
      allow_device_custom_id: true,
      block_provider_infra_requests: false,
      cacheHit: false,
    })
    const missRes = await app.fetch(new Request('http://localhost/cache-miss'), {}, { waitUntil: () => {} } as any)
    expect(missRes.status).toBe(200)
    expect(await missRes.json()).toMatchObject({ error: 'no_new_version_available' })
    expect(prefetchTimeoutCalls(setTimeoutSpy)).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)
  })
})
