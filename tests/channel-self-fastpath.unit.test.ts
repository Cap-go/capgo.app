import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { app as channelSelfApp } from '../backend/functions/_backend/plugin_runtime/plugins/channel_self.ts'
import { checkChannelSelfIPRateLimit, isChannelSelfRateLimited, recordChannelSelfIPRequest, recordChannelSelfRequest } from '../backend/functions/_backend/plugin_runtime/utils/channelSelfRateLimit.ts'
import { resetPluginStateMemory } from '../backend/functions/_backend/plugin_runtime/utils/pluginState.ts'
import { pluginStateAppKey } from '../backend/functions/_backend/plugin_runtime/utils/pluginStateFormat.ts'

const pgMocks = vi.hoisted(() => ({
  getPgClient: vi.fn(),
  closeClient: vi.fn(() => Promise.resolve()),
  getAppOwnerPostgres: vi.fn(),
  queryAppOwnerPostgres: vi.fn(),
  getChannelByNamePg: vi.fn(),
  getCompatibleChannelsPg: vi.fn(),
  setReplicationLagHeader: vi.fn(() => Promise.resolve()),
}))

const statsMocks = vi.hoisted(() => ({
  sendStatsAndDevice: vi.fn(() => Promise.resolve()),
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/pg.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../backend/functions/_backend/plugin_runtime/utils/pg.ts')>()
  return {
    ...actual,
    getPgClient: pgMocks.getPgClient,
    closeClient: pgMocks.closeClient,
    getAppOwnerPostgres: (...args: Parameters<typeof actual.getAppOwnerPostgres>) => {
      if (pgMocks.getAppOwnerPostgres.getMockImplementation())
        return pgMocks.getAppOwnerPostgres(...args)
      return actual.getAppOwnerPostgres(...args)
    },
    queryAppOwnerPostgres: (...args: Parameters<typeof actual.queryAppOwnerPostgres>) => {
      if (pgMocks.queryAppOwnerPostgres.getMockImplementation())
        return pgMocks.queryAppOwnerPostgres(...args)
      return actual.queryAppOwnerPostgres(...args)
    },
    getChannelByNamePg: (...args: Parameters<typeof actual.getChannelByNamePg>) => {
      if (pgMocks.getChannelByNamePg.getMockImplementation())
        return pgMocks.getChannelByNamePg(...args)
      return actual.getChannelByNamePg(...args)
    },
    getCompatibleChannelsPg: (...args: Parameters<typeof actual.getCompatibleChannelsPg>) => {
      if (pgMocks.getCompatibleChannelsPg.getMockImplementation())
        return pgMocks.getCompatibleChannelsPg(...args)
      return actual.getCompatibleChannelsPg(...args)
    },
    setReplicationLagHeader: pgMocks.setReplicationLagHeader,
  }
})

vi.mock('../backend/functions/_backend/plugin_runtime/utils/plugin_stats.ts', () => ({
  sendStatsAndDevice: statsMocks.sendStatsAndDevice,
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/notifications.ts', () => ({
  sendNotifOrgCached: vi.fn(() => Promise.resolve()),
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/pluginStateStore.ts', () => ({
  readPublishedGeneration: async () => null,
  readPublishedPluginState: async (_context: unknown, store: { get: (key: string) => unknown }, key: string) => ({
    value: await store.get(key),
    revision: '1',
  }),
}))

const APP_ID = 'com.example.channelselffast'
const ORG_ID = '00000000-0000-4000-8000-000000000001'

function makeAppDoc(overrides: Record<string, unknown> = {}) {
  return {
    f: 1,
    app_id: APP_ID,
    exists: true,
    built_at: Date.now(),
    owner: {
      owner_org: ORG_ID,
      allow_device_custom_id: true,
      block_provider_infra_requests: false,
      management_email: 'owner@example.com',
      channel_device_count: 0,
    },
    plan: { has_credits: true, customer_id: null, stripe: null },
    channels: [
      {
        channels: {
          id: 1,
          name: 'beta',
          app_id: APP_ID,
          public: true,
          allow_device_self_set: true,
          ios: true,
          android: true,
          electron: true,
          allow_emulator: false,
          allow_device: true,
          allow_dev: false,
          allow_prod: true,
        },
        version_ref: 11,
        version: { id: 11, name: '1.0.0', comment: null, link: null },
        rolloutVersion: { id: null },
        owner_org: ORG_ID,
      },
    ],
    overrides: {},
    ...overrides,
  }
}

function makeCacheMock(options: { delayMs?: number } = {}) {
  const entries = new Map<string, Response>()
  const matchUrls: string[] = []
  const putUrls: string[] = []
  let activeMatches = 0
  let maxConcurrentMatches = 0
  let activePuts = 0
  let maxConcurrentPuts = 0
  const delay = () => options.delayMs ? new Promise(resolve => setTimeout(resolve, options.delayMs)) : Promise.resolve()

  const cache = {
    entries,
    matchUrls,
    putUrls,
    get maxConcurrentMatches() { return maxConcurrentMatches },
    get maxConcurrentPuts() { return maxConcurrentPuts },
    resetCounters() {
      matchUrls.length = 0
      putUrls.length = 0
      maxConcurrentMatches = 0
      maxConcurrentPuts = 0
    },
    async match(request: Request) {
      matchUrls.push(request.url)
      activeMatches++
      maxConcurrentMatches = Math.max(maxConcurrentMatches, activeMatches)
      try {
        await delay()
        return entries.get(request.url)?.clone()
      }
      finally {
        activeMatches--
      }
    },
    async put(request: Request, response: Response) {
      putUrls.push(request.url)
      activePuts++
      maxConcurrentPuts = Math.max(maxConcurrentPuts, activePuts)
      try {
        await delay()
        entries.set(request.url, response.clone())
      }
      finally {
        activePuts--
      }
    },
    async delete(request: Request) {
      return entries.delete(request.url)
    },
  }

  vi.stubGlobal('caches', { open: async () => cache })
  return cache
}

function makeRequest(method: 'POST' | 'PUT' | 'DELETE' | 'GET', bodyOverrides: Record<string, unknown> = {}, ip = '203.0.113.10') {
  const body: Record<string, unknown> = {
    app_id: APP_ID,
    device_id: '11111111-1111-4111-8111-111111111111',
    platform: 'ios',
    version_name: '1.0.0',
    version_build: '1.0.0',
    version_code: '1',
    version_os: '17.0',
    plugin_version: '7.40.0',
    is_emulator: false,
    is_prod: true,
    channel: 'beta',
    ...bodyOverrides,
  }
  const headers: Record<string, string> = { 'cf-connecting-ip': ip }
  if (method === 'GET' || method === 'DELETE') {
    const params = new URLSearchParams()
    for (const [k, v] of Object.entries(body)) {
      if (v !== undefined && v !== null)
        params.set(k, String(v))
    }
    return new Request(`https://plugin.eu.capgo.app/?${params.toString()}`, { method, headers })
  }
  return new Request('https://plugin.eu.capgo.app/', {
    method,
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

const allBackgroundPromises: Promise<unknown>[] = []

async function runChannelSelf(request: Request, env: Record<string, unknown>) {
  const pushBackground = (promise: Promise<unknown>) => {
    allBackgroundPromises.push(promise)
  }
  ;(globalThis as any).EdgeRuntime = { waitUntil: pushBackground }
  const response = await channelSelfApp.fetch(request, env as any, { waitUntil: pushBackground } as any)
  return {
    response,
    async flushBackground() {
      while (allBackgroundPromises.length > 0) {
        const batch = allBackgroundPromises.splice(0, allBackgroundPromises.length)
        await Promise.all(batch)
      }
    },
  }
}

describe('/channel_self fast path & rate-limit parallelization', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    allBackgroundPromises.length = 0
    resetPluginStateMemory()
    pgMocks.getAppOwnerPostgres.mockReset()
    pgMocks.queryAppOwnerPostgres.mockReset()
    pgMocks.getChannelByNamePg.mockReset()
    pgMocks.getCompatibleChannelsPg.mockReset()
    pgMocks.getPgClient.mockResolvedValue({ query: vi.fn() })
  })

  afterEach(() => {
    ;(globalThis as any).EdgeRuntime = undefined
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it.each(['POST', 'PUT', 'DELETE', 'GET'] as const)('%s skips getAppStatus on KV hits, parallelizes critical reads, and re-reads counters in waitUntil before parallel writes', async (method) => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('PLUGIN_STATE_KV_STRICT', 'true')
    const cache = makeCacheMock({ delayMs: 5 })
    const appKey = await pluginStateAppKey(APP_ID)
    const appDoc = makeAppDoc()
    // Seed cached plugin state doc AND cached app-status so we can verify app-status is never read.
    cache.entries.set(
      `https://plugin.eu.capgo.app/.plugin-state-app-v2?app_id=${APP_ID}`,
      new Response(JSON.stringify({ v: appDoc }), { headers: { 'Content-Type': 'application/json', 'X-Plugin-State-Revision': '1' } }),
    )
    cache.entries.set(
      `https://plugin.eu.capgo.app/.app-status-v3?app_id=${APP_ID}`,
      new Response(JSON.stringify({ status: 'cloud', allow_device_custom_id: true, block_provider_infra_requests: false }), { headers: { 'Content-Type': 'application/json' } }),
    )

    const env = {
      PLUGIN_STATE_KV: 'on',
      PLUGIN_STATE_KV_STRICT: 'true',
      PLUGIN_STATE: { get: async (k: string) => k === appKey ? appDoc : null },
    }

    const { response, flushBackground } = await runChannelSelf(makeRequest(method), env)
    expect(response.status).toBe(200)
    expect(response.headers.get('X-Plugin-State')).toBe('kv')
    expect(pgMocks.getPgClient).not.toHaveBeenCalled()

    // Critical path must never read /.app-status-v3 and must issue rate-limit + KV reads concurrently.
    expect(cache.matchUrls.some(url => url.includes('/.app-status-v3'))).toBe(false)
    expect(cache.maxConcurrentMatches).toBeGreaterThanOrEqual(method === 'POST' ? 4 : 3)

    // Flush waitUntil: recording re-reads live op + IP counters at record time and writes in parallel.
    await flushBackground()
    expect(cache.matchUrls.filter(url => url.includes('/.channel-self-'))).toHaveLength(method === 'POST' ? 5 : 4)
    expect(cache.putUrls.length).toBe(method === 'POST' ? 3 : 2)
    expect(cache.maxConcurrentPuts).toBeGreaterThanOrEqual(method === 'POST' ? 3 : 2)
  })

  it('preserves same-set, per-op (10/s), and IP rate limits on KV-served requests without leaking X-Plugin-State on 429', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('PLUGIN_STATE_KV_STRICT', 'true')
    makeCacheMock()
    const appKey = await pluginStateAppKey(APP_ID)
    const appDoc = makeAppDoc()
    const env = {
      PLUGIN_STATE_KV: 'on',
      PLUGIN_STATE_KV_STRICT: 'true',
      PLUGIN_STATE: { get: async (k: string) => k === appKey ? appDoc : null },
    }

    // 1. Same-set rate limit on POST for identical channel within 1s
    const firstSet = await runChannelSelf(makeRequest('POST', { device_id: '11111111-1111-4111-8111-000000000001', channel: 'beta' }), env)
    expect(firstSet.response.status).toBe(200)
    await firstSet.flushBackground()

    const dupSet = await runChannelSelf(makeRequest('POST', { device_id: '11111111-1111-4111-8111-000000000001', channel: 'beta' }), env)
    expect(dupSet.response.status).toBe(429)
    expect(dupSet.response.headers.get('X-Plugin-State')).toBeNull()

    // 2. Per-op 10/s limit on PUT
    const opDevice = '11111111-1111-4111-8111-000000000002'
    for (let i = 0; i < 10; i++) {
      const res = await runChannelSelf(makeRequest('PUT', { device_id: opDevice }), env)
      expect(res.response.status, `PUT #${i + 1}`).toBe(200)
      await res.flushBackground()
    }
    const eleventh = await runChannelSelf(makeRequest('PUT', { device_id: opDevice }), env)
    expect(eleventh.response.status).toBe(429)
    expect(eleventh.response.headers.get('X-Plugin-State')).toBeNull()

    // 3. IP rate limit takes precedence over op limit and missing_channel
    vi.stubEnv('RATE_LIMIT_CHANNEL_SELF_IP', '2')
    const ip = '198.51.100.77'
    for (let i = 0; i < 2; i++) {
      const res = await runChannelSelf(makeRequest('PUT', { device_id: `11111111-1111-4111-8111-00000000010${i}` }, ip), env)
      expect(res.response.status).toBe(200)
      await res.flushBackground()
    }
    const ipBlocked = await runChannelSelf(makeRequest('PUT', { device_id: '11111111-1111-4111-8111-000000000109' }, ip), env)
    expect(ipBlocked.response.status).toBe(429)
    expect(ipBlocked.response.headers.get('X-Plugin-State')).toBeNull()

    const missingChannelIpBlocked = await runChannelSelf(makeRequest('POST', { device_id: '11111111-1111-4111-8111-000000000110', channel: undefined }, ip), env)
    expect(missingChannelIpBlocked.response.status).toBe(429)
  })

  it('preserves on-prem 429 and plan-upgrade 429 headers and bodies on KV hits', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('PLUGIN_STATE_KV_STRICT', 'true')
    const cache = makeCacheMock()
    const appKey = await pluginStateAppKey(APP_ID)

    // Authoritative missing-app tombstone -> on-prem 429
    const deletedDoc = { f: 1, app_id: APP_ID, built_at: Date.now(), exists: false }
    const deletedEnv = {
      PLUGIN_STATE_KV: 'on',
      PLUGIN_STATE_KV_STRICT: 'true',
      PLUGIN_STATE: { get: async (k: string) => k === appKey ? deletedDoc : null },
    }
    for (const method of ['POST', 'PUT', 'DELETE', 'GET'] as const) {
      resetPluginStateMemory()
      cache.entries.clear()
      const { response } = await runChannelSelf(makeRequest(method), deletedEnv)
      expect(response.status, `${method} on-prem status`).toBe(429)
      expect(response.headers.get('Cache-Control')).toMatch(/^public, max-age=\d+$/)
      expect(response.headers.get('Retry-After')).toMatch(/^\d+$/)
      expect(response.headers.get('X-RateLimit-Reset')).toMatch(/^\d+$/)
      expect(await response.json()).toMatchObject({ error: 'on_premise_app', message: 'On-premise app detected' })
    }

    // Expired plan -> needPlanUpgrade stat + on-prem 429
    const expiredPlanDoc = makeAppDoc({
      plan: {
        has_credits: false,
        customer_id: 'cus_test',
        stripe: { status: 'canceled', trial_at: null, trial_date: null, mau_exceeded: false, bandwidth_exceeded: false, storage_exceeded: false },
      },
    })
    const expiredEnv = {
      PLUGIN_STATE_KV: 'on',
      PLUGIN_STATE_KV_STRICT: 'true',
      PLUGIN_STATE: { get: async (k: string) => k === appKey ? expiredPlanDoc : null },
    }
    resetPluginStateMemory()
    cache.entries.clear()
    statsMocks.sendStatsAndDevice.mockClear()
    const { response: planRes } = await runChannelSelf(makeRequest('PUT'), expiredEnv)
    expect(planRes.status).toBe(429)
    expect(planRes.headers.get('Cache-Control')).toMatch(/^public, max-age=\d+$/)
    expect(await planRes.json()).toMatchObject({ error: 'on_premise_app' })
    expect(statsMocks.sendStatsAndDevice).toHaveBeenCalledWith(expect.anything(), expect.anything(), [{ action: 'needPlanUpgrade' }])
  })

  it('calls getAppStatus on KV miss/fallback and honors cached onprem/cancelled status', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('PLUGIN_STATE_KV_AUTHORITATIVE', 'false')
    const cache = makeCacheMock()
    const env = {
      PLUGIN_STATE_KV: 'on',
      PLUGIN_STATE_KV_AUTHORITATIVE: 'false',
      PLUGIN_STATE: { get: async () => null },
    }

    // Seed cached onprem status in /.app-status-v3
    cache.entries.set(
      `https://plugin.eu.capgo.app/.app-status-v3?app_id=${APP_ID}`,
      new Response(JSON.stringify({ status: 'onprem', allow_device_custom_id: true, block_provider_infra_requests: false }), { headers: { 'Content-Type': 'application/json' } }),
    )

    const { response, flushBackground } = await runChannelSelf(makeRequest('PUT'), env)
    expect(response.status).toBe(429)
    expect(response.headers.get('Cache-Control')).toMatch(/^public, max-age=\d+$/)
    expect(await response.json()).toMatchObject({ error: 'on_premise_app' })
    expect(cache.matchUrls.some(url => url.includes('/.app-status-v3'))).toBe(true)
    expect(pgMocks.getPgClient).toHaveBeenCalledWith(expect.anything(), true)
    await flushBackground()

    // Seed cached cancelled status (requires STRIPE_SECRET_KEY to treat cancelled as cancelled)
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_fake')
    cache.resetCounters()
    cache.entries.clear()
    cache.entries.set(
      `https://plugin.eu.capgo.app/.app-status-v3?app_id=${APP_ID}`,
      new Response(JSON.stringify({ status: 'cancelled', allow_device_custom_id: true, block_provider_infra_requests: false }), { headers: { 'Content-Type': 'application/json' } }),
    )
    statsMocks.sendStatsAndDevice.mockClear()
    const cancelled = await runChannelSelf(makeRequest('GET'), env)
    expect(cancelled.response.status).toBe(429)
    expect(cache.matchUrls.some(url => url.includes('/.app-status-v3'))).toBe(true)
    expect(statsMocks.sendStatsAndDevice).toHaveBeenCalledWith(expect.anything(), expect.anything(), [{ action: 'needPlanUpgrade' }])
    await cancelled.flushBackground()
  })

  it('does not clobber op or IP rate-limit counters when an earlier overlapping request finishes last', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('PLUGIN_STATE_KV_STRICT', 'true')
    const cache = makeCacheMock()
    const appKey = await pluginStateAppKey(APP_ID)
    const appDoc = makeAppDoc()
    const env = {
      PLUGIN_STATE_KV: 'on',
      PLUGIN_STATE_KV_STRICT: 'true',
      PLUGIN_STATE: { get: async (k: string) => k === appKey ? appDoc : null },
    }

    const deviceId = '11111111-1111-4111-8111-000000000999'
    const ip = '198.51.100.99'

    let signalRequestAInHandler!: () => void
    let releaseRequestA!: () => void
    const requestAInHandler = new Promise<void>((resolve) => { signalRequestAInHandler = resolve })
    const requestAGate = new Promise<void>((resolve) => { releaseRequestA = resolve })

    const actualPg = await vi.importActual<typeof import('../backend/functions/_backend/plugin_runtime/utils/pg.ts')>('../backend/functions/_backend/plugin_runtime/utils/pg.ts')
    let ownerCalls = 0
    pgMocks.getAppOwnerPostgres.mockImplementation(async (...args: Parameters<typeof actualPg.getAppOwnerPostgres>) => {
      ownerCalls++
      if (ownerCalls === 1) {
        signalRequestAInHandler()
        await requestAGate
      }
      return actualPg.getAppOwnerPostgres(...args)
    })

    async function readCounter(pathFragment: string): Promise<{ count: number, resetAt?: number } | null> {
      for (const [url, res] of cache.entries.entries()) {
        if (url.includes(pathFragment))
          return await res.clone().json() as { count: number, resetAt?: number }
      }
      return null
    }

    // Request A starts when both op and IP counters are at 0, then pauses mid-handler.
    const requestAPromise = runChannelSelf(makeRequest('PUT', { device_id: deviceId }, ip), env)
    await requestAInHandler

    // Requests B..F run to completion and flush their rate-limit writes while A is still in flight.
    for (let i = 0; i < 5; i++) {
      const res = await runChannelSelf(makeRequest('PUT', { device_id: deviceId }, ip), env)
      expect(res.response.status, `overlapping PUT #${i + 2}`).toBe(200)
      await res.flushBackground()
    }

    expect((await readCounter('/.channel-self-op-rate'))?.count).toBe(5)
    expect((await readCounter('/.channel-self-ip-rate'))?.count).toBe(5)

    // Request A finishes and records: it must re-read live counters (5 -> 6), NOT overwrite them back to 1.
    releaseRequestA()
    const requestA = await requestAPromise
    expect(requestA.response.status).toBe(200)
    await requestA.flushBackground()

    expect((await readCounter('/.channel-self-op-rate'))?.count).toBe(6)
    expect((await readCounter('/.channel-self-ip-rate'))?.count).toBe(6)

    // Verify the live IP limiter sees count 6 (limit 6 blocks the 7th request).
    vi.stubEnv('RATE_LIMIT_CHANNEL_SELF_IP', '6')
    const ipBlocked = await runChannelSelf(makeRequest('PUT', { device_id: deviceId }, ip), env)
    expect(ipBlocked.response.status).toBe(429)

    // Raise IP limit and verify the per-op limiter (10/s) also preserved all 6 counts (4 more succeed, 11th blocks).
    vi.stubEnv('RATE_LIMIT_CHANNEL_SELF_IP', '100')
    for (let i = 0; i < 4; i++) {
      const res = await runChannelSelf(makeRequest('PUT', { device_id: deviceId }, ip), env)
      expect(res.response.status, `follow-up PUT #${i + 7}`).toBe(200)
      await res.flushBackground()
    }
    const opBlocked = await runChannelSelf(makeRequest('PUT', { device_id: deviceId }, ip), env)
    expect(opBlocked.response.status).toBe(429)
  })

  it('keeps standalone recordChannelSelfRequest and recordChannelSelfIPRequest working', async () => {
    vi.stubEnv('RATE_LIMIT_CHANNEL_SELF_IP', '1')
    const cache = makeCacheMock()
    const app = new Hono()
    app.get('/', async (c) => {
      const opBefore = await isChannelSelfRateLimited(c, APP_ID, 'dev-1', 'set', 'beta')
      expect(opBefore.limited).toBe(false)
      await recordChannelSelfRequest(c, APP_ID, 'dev-1', 'set', 'beta')
      const opAfter = await isChannelSelfRateLimited(c, APP_ID, 'dev-1', 'set', 'beta')
      expect(opAfter.limited).toBe(true)

      const ipBefore = await checkChannelSelfIPRateLimit(c, APP_ID, 'ip limited')
      expect(ipBefore.limited).toBe(false)
      await recordChannelSelfIPRequest(c, APP_ID)
      const ipAfter = await checkChannelSelfIPRateLimit(c, APP_ID, 'ip limited')
      expect(ipAfter.limited).toBe(true)
      return c.json({ ok: true })
    })

    const res = await app.request('https://plugin.eu.capgo.app/', { headers: { 'cf-connecting-ip': '203.0.113.55' } })
    expect(res.status).toBe(200)
    expect(cache.putUrls.length).toBe(3)
  })

  it('abandoned KV PluginStateMiss falls back to getAppStatus + Postgres and records rate limits only once', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    const cache = makeCacheMock()
    const appKey = await pluginStateAppKey(APP_ID)
    const appDoc = makeAppDoc()
    cache.entries.set(
      `https://plugin.eu.capgo.app/.app-status-v3?app_id=${APP_ID}`,
      new Response(JSON.stringify({ status: 'onprem', allow_device_custom_id: true, block_provider_infra_requests: false }), { headers: { 'Content-Type': 'application/json' } }),
    )
    const { PluginStateMiss } = await import('../backend/functions/_backend/plugin_runtime/utils/pluginStateRegistry.ts')
    pgMocks.getAppOwnerPostgres.mockRejectedValueOnce(new PluginStateMiss('simulated miss'))

    const env = {
      PLUGIN_STATE_KV: 'on',
      PLUGIN_STATE: { get: async (k: string) => k === appKey ? appDoc : null },
    }
    const { response, flushBackground } = await runChannelSelf(makeRequest('PUT'), env)
    expect(response.status).toBe(429)
    expect(await response.json()).toMatchObject({ error: 'on_premise_app' })
    expect(cache.matchUrls.some(url => url.includes('/.app-status-v3'))).toBe(true)
    expect(pgMocks.getPgClient).toHaveBeenCalledTimes(1)
    await flushBackground()
    // Rate limits recorded exactly once (op + ip = 2 puts), not duplicated across KV attempt + fallback.
    expect(cache.putUrls.filter(url => url.includes('/.channel-self-'))).toHaveLength(2)
  })
})
