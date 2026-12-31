import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Verifies that on-prem `/stats` batches coalesce `APP_LOG_EXTERNAL.writeDataPoint`
 * (1 weighted point with `doubles: [0, count]`) and `cloudlog` while preserving exact
 * HTTP 200 response shapes, `Cache-Control` caching semantics for
 * `cloudflare_workers/snippet/index.js`, per-event validation on mixed batches,
 * self-hosted `trackLogsSB` per-event count preservation, unchanged single-event
 * `/stats` behavior, and zero extra D1 writes.
 */

const REPLICA_CLIENT = { kind: 'replica' }

const getPgClientMock = vi.fn(async () => REPLICA_CLIENT)
const getPgExecutorMock = vi.fn((client: { kind: string }) => client)
const getAppOwnerPostgresMock = vi.fn(async () => null)
const setAppStatusMock = vi.fn(() => Promise.resolve())
const getAppStatusMock = vi.fn(async () => ({
  status: 'onprem' as 'onprem' | null,
  allow_device_custom_id: true,
  block_provider_infra_requests: false,
  cacheHit: true,
}))
const cloudlogMock = vi.fn()
const cloudlogErrMock = vi.fn()

;(globalThis as any).EdgeRuntime = undefined

vi.mock('../backend/functions/_backend/plugin_runtime/utils/appStatus.ts', () => ({
  getAppStatus: getAppStatusMock,
  setAppStatus: setAppStatusMock,
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/discord.ts', () => ({
  sendDiscordAlert500: vi.fn(() => Promise.resolve()),
  sendDiscordAlert: vi.fn(() => Promise.resolve()),
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/invalids_ip.ts', () => ({
  invalidIpInfo: vi.fn(async () => ({ blocked: false })),
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/logging.ts', () => ({
  cloudlog: cloudlogMock,
  cloudlogErr: cloudlogErrMock,
  serializeError: vi.fn((error: unknown) => error),
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/notifications.ts', () => ({
  sendNotifOrgCached: vi.fn(() => Promise.resolve()),
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/pg.ts', () => ({
  closeClient: vi.fn(() => Promise.resolve()),
  getAppOwnerPostgres: getAppOwnerPostgresMock,
  getPgExecutor: getPgExecutorMock,
  getEffectiveDeviceChannelNamePostgres: vi.fn(async () => null),
  getPgClient: getPgClientMock,
  getReadReplicaBinding: vi.fn(() => null),
  lookupAppVersionPostgres: vi.fn(async () => ({ value: null, failed: false })),
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/utils.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../backend/functions/_backend/plugin_runtime/utils/utils.ts')>()
  return {
    ...actual,
    // Match real backgroundTask(c, promise): never invoke function arguments.
    backgroundTask: vi.fn((_c: unknown, p: Promise<unknown> | (() => Promise<unknown>)) => {
      if (typeof p === 'function')
        return Promise.resolve()
      return Promise.resolve(p).catch(() => undefined)
    }),
    isLimited: vi.fn(() => false),
  }
})

const APP_ID = 'com.onprem.batch'
const DEVICE_ID = 'ac4135b3-fda6-449e-b0fe-88680ab67105'

function statsEvent(overrides: Record<string, unknown> = {}) {
  return {
    platform: 'android',
    device_id: DEVICE_ID,
    app_id: APP_ID,
    version_build: '5.5.2',
    version_name: '5.5.6',
    plugin_version: '8.51.0',
    version_os: '17',
    action: 'app_moved_to_foreground',
    is_emulator: false,
    is_prod: true,
    ...overrides,
  }
}

interface EnvOptions {
  storeAppExists?: boolean
  d1Throws?: boolean
  aeCap?: number
  aeThrows?: boolean
}

function createEnv(options: EnvOptions = {}) {
  const storeAppExists = options.storeAppExists ?? true
  const d1SelectCalls: Array<{ sql: string, args: unknown[] }> = []
  const d1WriteCalls: Array<{ sql: string, args: unknown[] }> = []
  const aePoints: Array<{ blobs?: string[], doubles?: number[], indexes?: string[] }> = []

  const session = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async first() {
              d1SelectCalls.push({ sql, args })
              if (options.d1Throws)
                throw new Error('D1_ERROR: connection dropped')
              return storeAppExists ? { app_id: APP_ID } : null
            },
            async run() {
              d1WriteCalls.push({ sql, args })
              if (options.d1Throws)
                throw new Error('D1_ERROR: connection dropped')
              return { success: true }
            },
          }
        },
      }
    },
  }

  const writeDataPoint = vi.fn((point: { blobs?: string[], doubles?: number[], indexes?: string[] }) => {
    if (options.aeThrows)
      throw new Error('AE_ERROR: dropped write')
    if (options.aeCap !== undefined && aePoints.length >= options.aeCap)
      throw new Error(`Analytics Engine cap exceeded (${options.aeCap})`)
    aePoints.push(point)
  })

  return {
    env: {
      DB_STOREAPPS: {
        withSession: () => session,
        prepare: session.prepare,
      },
      APP_LOG_EXTERNAL: {
        writeDataPoint,
      },
    },
    d1SelectCalls,
    d1WriteCalls,
    aePoints,
    writeDataPoint,
  }
}

async function postStats(body: unknown, env: Record<string, unknown>) {
  const { app } = await import('../backend/functions/_backend/plugin_runtime/plugins/stats.ts')
  return app.fetch(new Request('http://localhost/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'user-agent': 'capgo-test/1.0' },
    body: JSON.stringify(body),
  }), env, { waitUntil: () => {} } as any)
}

describe('on-prem /stats batch coalescing', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.restoreAllMocks()
    getAppStatusMock.mockResolvedValue({
      status: 'onprem',
      allow_device_custom_id: true,
      block_provider_infra_requests: false,
      cacheHit: true,
    })
    getAppOwnerPostgresMock.mockResolvedValue(null)
  })

  it('coalesces a 500-event cached on-prem batch to 1 weighted AE point and 1 cloudlog without adding D1 writes while preserving HTTP 200 shape and Cache-Control', async () => {
    const harness = createEnv({ storeAppExists: true, aeCap: 250 })
    const events = Array.from({ length: 500 }, (_, i) => statsEvent({
      action: i % 2 === 0 ? 'app_moved_to_foreground' : 'app_moved_to_background',
    }))

    const response = await postStats(events, harness.env)
    const body = await response.json() as { status: string, results: Array<{ status: string, error?: string, message?: string, index: number }> }

    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=3600')
    expect(response.headers.get('Retry-After')).toBeNull()
    expect(response.headers.get('X-RateLimit-Reset')).toBeNull()
    expect(body.status).toBe('ok')
    expect(body.results).toHaveLength(500)
    expect(body.results[0]).toEqual({
      status: 'error',
      error: 'on_premise_app',
      message: 'On-premise app detected',
      index: 0,
    })
    expect(body.results[499]).toEqual({
      status: 'error',
      error: 'on_premise_app',
      message: 'On-premise app detected',
      index: 499,
    })
    expect(body.results.every((r, idx) => r.status === 'error' && r.error === 'on_premise_app' && r.index === idx)).toBe(true)

    // Preserves 0 D1 calls (matching single-event Workers behavior)
    expect(harness.d1SelectCalls).toHaveLength(0)
    expect(harness.d1WriteCalls).toHaveLength(0)

    // 1 weighted APP_LOG_EXTERNAL point compatible with countUpdatesFromLogsExternalCF
    expect(harness.writeDataPoint).toHaveBeenCalledTimes(1)
    expect(harness.aePoints[0]).toEqual({
      blobs: [DEVICE_ID, 'stats', '5.5.6', '', 'android', '', '8.51.0', '', ''],
      doubles: [0, 500],
      indexes: [APP_ID],
    })

    // 1 coalesced cloudlog with count
    const onPremLogs = cloudlogMock.mock.calls.filter(([entry]) => entry?.app_id === APP_ID && entry?.count === 500)
    expect(onPremLogs).toHaveLength(1)
    expect(cloudlogMock).toHaveBeenCalledTimes(1)
  })

  it('coalesces an uncached on-prem batch (!appOwner) with 1 owner lookup, 1 setAppStatus, and 1 weighted AE point', async () => {
    getAppStatusMock.mockResolvedValue({
      status: null,
      allow_device_custom_id: true,
      block_provider_infra_requests: false,
      cacheHit: false,
    })
    const harness = createEnv({ storeAppExists: false })
    const events = Array.from({ length: 50 }, () => statsEvent())

    const response = await postStats(events, harness.env)
    const body = await response.json() as { status: string, results: Array<{ status: string, error?: string, index: number }> }

    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=3600')
    expect(body.results).toHaveLength(50)
    expect(body.results.every(r => r.error === 'on_premise_app')).toBe(true)

    expect(getAppOwnerPostgresMock).toHaveBeenCalledTimes(1)
    expect(setAppStatusMock).toHaveBeenCalledTimes(1)
    expect(harness.d1SelectCalls).toHaveLength(0)
    expect(harness.d1WriteCalls).toHaveLength(0)
    expect(harness.writeDataPoint).toHaveBeenCalledTimes(1)
    expect(harness.aePoints[0]?.doubles).toEqual([0, 50])
    expect(harness.aePoints[0]?.blobs?.[1]).toBe('stats')
    expect(harness.aePoints[0]?.indexes).toEqual([APP_ID])
  })

  it('coalesces mixed get and stats actions into per-kind weighted AE points', async () => {
    const harness = createEnv({ storeAppExists: true })
    const events = [
      ...Array.from({ length: 12 }, () => statsEvent({ action: 'app_moved_to_foreground' })),
      ...Array.from({ length: 3 }, () => statsEvent({ action: 'get' })),
    ]

    const response = await postStats(events, harness.env)
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=3600')

    expect(harness.d1SelectCalls).toHaveLength(0)
    expect(harness.d1WriteCalls).toHaveLength(0)

    expect(harness.writeDataPoint).toHaveBeenCalledTimes(2)
    expect(harness.aePoints.map(p => ({ action: p.blobs?.[1], weight: p.doubles?.[1] }))).toEqual([
      { action: 'stats', weight: 12 },
      { action: 'get', weight: 3 },
    ])
  })

  it('preserves per-event validation on mixed valid + invalid batches, counts only valid on-prem events, and omits Cache-Control', async () => {
    const harness = createEnv({ storeAppExists: true })
    const events = [
      statsEvent({ version_build: 'not-a-semver!!!' }), // index 0: semver_error
      statsEvent(), // index 1: valid on-prem
      statsEvent({ device_id: '' }), // index 2: missing_device_id
      statsEvent({ action: 'set' }), // index 3: valid on-prem
      statsEvent({ action: 'totally_invalid_action' }), // index 4: invalid_json_body
      statsEvent({ action: 'app_moved_to_background' }), // index 5: valid on-prem
    ]

    const response = await postStats(events, harness.env)
    const body = await response.json() as { status: string, results: Array<{ status: string, error?: string, message?: string, index: number }> }

    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBeNull()
    expect(response.headers.get('Retry-After')).toBeNull()
    expect(body.status).toBe('ok')
    expect(body.results).toHaveLength(6)
    expect(body.results[0]).toMatchObject({ status: 'error', error: 'semver_error', index: 0 })
    expect(body.results[1]).toEqual({ status: 'error', error: 'on_premise_app', message: 'On-premise app detected', index: 1 })
    expect(body.results[2]).toMatchObject({ status: 'error', error: 'missing_device_id', index: 2 })
    expect(body.results[3]).toEqual({ status: 'error', error: 'on_premise_app', message: 'On-premise app detected', index: 3 })
    expect(body.results[4]).toMatchObject({ status: 'error', error: 'invalid_json_body', index: 4 })
    expect(body.results[5]).toEqual({ status: 'error', error: 'on_premise_app', message: 'On-premise app detected', index: 5 })

    // Only the 3 valid events are counted
    expect(harness.d1SelectCalls).toHaveLength(0)
    expect(harness.writeDataPoint).toHaveBeenCalledTimes(1)
    expect(harness.aePoints[0]?.doubles).toEqual([0, 3])
    expect(cloudlogMock).toHaveBeenCalledTimes(1)
    expect(cloudlogMock.mock.calls[0]?.[0]).toMatchObject({ app_id: APP_ID, count: 3 })
  })

  it('skips on-prem writes completely when every event in a batch fails validation', async () => {
    const harness = createEnv({ storeAppExists: true })
    const events = [
      statsEvent({ device_id: '' }),
      statsEvent({ version_build: 'bad!!!' }),
    ]

    const response = await postStats(events, harness.env)
    const body = await response.json() as { status: string, results: Array<{ status: string, error?: string, index: number }> }

    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBeNull()
    expect(body.results.map(r => r.error)).toEqual(['missing_device_id', 'semver_error'])
    expect(harness.d1SelectCalls).toHaveLength(0)
    expect(harness.writeDataPoint).not.toHaveBeenCalled()
    expect(cloudlogMock).not.toHaveBeenCalled()
  })

  it('keeps single-event /stats on-prem behavior completely unchanged (HTTP 429 + Retry-After + 1-in-10 AE sampling)', async () => {
    const { APP_LOG_EXTERNAL_SAMPLE_RATE } = await import('../backend/functions/_backend/plugin_runtime/utils/cloudflare.ts')
    vi.spyOn(crypto, 'getRandomValues').mockImplementation(<T extends ArrayBufferView | null>(arr: T): T => {
      if (arr instanceof Uint32Array)
        arr.fill(0)
      return arr
    })

    const harness = createEnv({ storeAppExists: true })
    const response = await postStats(statsEvent(), harness.env)
    const body = await response.json() as { error: string, message: string, moreInfo?: { retryAfterSeconds?: number } }

    expect(response.status).toBe(429)
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=3600')
    expect(response.headers.get('Retry-After')).toBe('3600')
    expect(response.headers.get('X-RateLimit-Reset')).toBeTruthy()
    expect(body).toMatchObject({
      error: 'on_premise_app',
      message: 'On-premise app detected',
      moreInfo: { retryAfterSeconds: expect.any(Number) },
    })

    expect(harness.writeDataPoint).toHaveBeenCalledTimes(1)
    expect(harness.aePoints[0]?.doubles).toEqual([0, APP_LOG_EXTERNAL_SAMPLE_RATE])
    expect(harness.aePoints[0]?.blobs?.[1]).toBe('stats')
    expect(harness.aePoints[0]?.indexes).toEqual([APP_ID])
  })

  it('handles AE write errors gracefully and preserves per-event counts on self-hosted trackLogsSB fallback', async () => {
    // 1. AE write error: HTTP 200 + Cache-Control preserved
    const aeFail = createEnv({ aeThrows: true })
    const resAe = await postStats(Array.from({ length: 20 }, () => statsEvent()), aeFail.env)
    expect(resAe.status).toBe(200)
    expect(resAe.headers.get('Cache-Control')).toBe('public, max-age=3600')
    expect(aeFail.d1SelectCalls).toHaveLength(0)
    expect(aeFail.writeDataPoint).toHaveBeenCalledTimes(1)
    expect(cloudlogErrMock).toHaveBeenCalledTimes(1)

    vi.clearAllMocks()

    // 2. Self-hosted fallback (no APP_LOG_EXTERNAL): preserves each event's own device_id, version, and metadata
    const { registerPluginStatsSupabaseFallbacks } = await import('../backend/functions/_backend/plugin_runtime/utils/plugin_stats.ts')
    const trackLogsSBMock = vi.fn(async (..._args: unknown[]) => undefined)
    registerPluginStatsSupabaseFallbacks({
      trackVersionUsageSB: vi.fn(async () => undefined),
      trackDevicesSB: vi.fn(async () => undefined),
      trackDeviceUsageSB: vi.fn(async () => undefined),
      trackBandwidthUsageSB: vi.fn(async () => undefined),
      trackLogsSB: trackLogsSBMock,
    })
    try {
      const selfhostEvents = [
        statsEvent({ device_id: '11111111-1111-4111-8111-111111111111', action: 'set', version_name: '1.0.0', metadata: { attempt_id: 'att-1' } }),
        statsEvent({ device_id: '22222222-2222-4222-8222-222222222222', action: 'get', version_name: '2.0.0', metadata: { attempt_id: 'att-2' } }),
        statsEvent({ device_id: '33333333-3333-4333-8333-333333333333', action: 'download_complete', version_name: '3.1.0', metadata: { attempt_id: 'att-3' } }),
      ]
      const resSelfhost = await postStats(selfhostEvents, {
        SELFHOSTED: 'true',
      })
      expect(resSelfhost.status).toBe(200)
      expect(resSelfhost.headers.get('Cache-Control')).toBe('public, max-age=3600')
      expect(trackLogsSBMock).toHaveBeenCalledTimes(3)
      expect(trackLogsSBMock.mock.calls.map(call => [call[1], call[2], call[3], call[4], call[5]])).toEqual([
        [APP_ID, '11111111-1111-4111-8111-111111111111', 'get', '1.0.0', { attempt_id: 'att-1' }],
        [APP_ID, '22222222-2222-4222-8222-222222222222', 'get', '2.0.0', { attempt_id: 'att-2' }],
        [APP_ID, '33333333-3333-4333-8333-333333333333', 'get', '3.1.0', { attempt_id: 'att-3' }],
      ])
    }
    finally {
      registerPluginStatsSupabaseFallbacks(null as any)
    }
  })

  it('integrates cleanly with cloudflare_workers/snippet/index.js on-prem batch caching', async () => {
    const { default: snippet } = await import('../cloudflare_workers/snippet/index.js')
    const store = new Map<string, Response>()
    vi.stubGlobal('caches', {
      default: {
        match: vi.fn(async (key: string | Request) => store.get(typeof key === 'string' ? key : key.url)?.clone()),
        put: vi.fn(async (key: string | Request, res: Response) => {
          store.set(typeof key === 'string' ? key : key.url, res.clone())
        }),
        delete: vi.fn(async (key: string | Request) => store.delete(typeof key === 'string' ? key : key.url)),
      },
    })

    const harness = createEnv({ storeAppExists: true })
    const batch = Array.from({ length: 10 }, () => statsEvent({ action: 'set' }))

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const req = input instanceof Request ? input : new Request(input)
      const bodyText = await req.text()
      return postStats(JSON.parse(bodyText), harness.env)
    })

    try {
      // First request reaches worker -> coalesced 1 AE point, snippet caches via Cache-Control
      const first = await snippet.fetch(new Request('https://plugin.capgo.app/stats', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(batch),
      }))
      expect(first.status).toBe(200)
      expect(await first.json()).toEqual({
        status: 'ok',
        results: batch.map((_, index) => ({
          status: 'error',
          error: 'on_premise_app',
          message: 'On-premise app detected',
          index,
        })),
      })
      expect(fetchSpy).toHaveBeenCalledTimes(1)
      expect(harness.d1SelectCalls).toHaveLength(0)
      expect(harness.writeDataPoint).toHaveBeenCalledTimes(1)
      expect(harness.aePoints[0]?.doubles).toEqual([0, 10])

      // Second request is served directly from snippet cache (0 worker calls)
      const second = await snippet.fetch(new Request('https://plugin.capgo.app/stats', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify([...batch, statsEvent()]),
      }))
      expect(second.status).toBe(200)
      expect(second.headers.get('X-Onprem-Cached')).toBe('true')
      expect(second.headers.get('X-Onprem-Count')).toBe('11')
      expect(fetchSpy).toHaveBeenCalledTimes(1)
    }
    finally {
      vi.unstubAllGlobals()
    }
  })
})
