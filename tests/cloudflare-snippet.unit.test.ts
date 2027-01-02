import { format, tryParse } from '@std/semver'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import snippet from '../cloudflare_workers/snippet/index.js'
import { pluginStateBucket } from '../backend/functions/_backend/plugin_runtime/utils/pluginStateSwitch.ts'
import { PROVIDER_INFRA_ASNS } from '../backend/functions/_backend/plugin_runtime/utils/providerAsns.ts'
import { snippetDeviceHash } from '../backend/functions/_backend/plugin_runtime/utils/snippetEdgeAnswer.ts'
import { decodeSnippetEdgeStat } from '../backend/functions/_backend/plugin_runtime/utils/snippetEdgeReplay.ts'
import { updatesCacheTagForScope } from '../backend/functions/_backend/plugin_runtime/utils/updatesCacheTag.ts'
import { updatesEdgeCacheBucket } from '../backend/functions/_backend/plugin_runtime/utils/updatesEdgeCache.ts'
import { fixSemver } from '../backend/functions/_backend/plugin_runtime/utils/utils.ts'

const PLAIN_SEMVER_RE = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/

const APP_ID = 'com.edge.app'
const DEVICE_ID = '00000000-0000-4000-8000-000000000001'
const OTHER_DEVICE_ID = '00000000-0000-4000-8000-000000000002'
const NO_NEW_BODY = { error: 'no_new_version_available', message: 'No new version available', kind: 'up_to_date' }

function updatesBody(overrides: Record<string, unknown> = {}) {
  return {
    app_id: APP_ID,
    device_id: DEVICE_ID,
    platform: 'ios',
    version_name: '1.2.3',
    version_build: '2.0',
    plugin_version: '7.40.0',
    is_emulator: false,
    is_prod: true,
    defaultChannel: 'production',
    ...overrides,
  }
}

function statsEvent(overrides: Record<string, unknown> = {}) {
  return {
    app_id: APP_ID,
    device_id: DEVICE_ID,
    platform: 'android',
    version_name: '1.2.3',
    version_os: '14',
    is_emulator: false,
    is_prod: true,
    action: 'app_moved_to_foreground',
    ...overrides,
  }
}

function buildRequest(path: string, body: unknown, headers: Record<string, string> = {}, options: { host?: string, colo?: string, asn?: number } = {}) {
  const request = new Request(`https://${options.host ?? 'plugin.capgo.app'}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.7', ...headers },
    body: JSON.stringify(body),
  })
  Object.defineProperty(request, 'cf', { value: { colo: options.colo ?? 'CDG', asn: options.asn ?? 3215 } })
  return request
}

function fillHeader(fill: Record<string, unknown>) {
  return encodeURIComponent(JSON.stringify({ v: 2, bps: 10000, ttl: 900, tags: 'capgo-updates-com.edge.app,capgo-updates-com.edge.app:versions,capgo-snippet-edge-answers', ...fill }))
}

const updatesFill = fillHeader({ e: 'updates', n: '1.2.3', k: null, cs: true })
const statsFill = fillHeader({ e: 'stats', actions: ['ping', 'app_moved_to_foreground', 'app_moved_to_background'] })

function noNewWithFill(fill = updatesFill) {
  return new Response(JSON.stringify(NO_NEW_BODY), { status: 200, headers: { 'Content-Type': 'application/json', 'X-Capgo-Edge-Fill': fill } })
}

/** The snippet's /stats learning sample: FNV bucket of app, device and minute under 100 bps. */
function isLearnSample(deviceId: string, minute: number) {
  return updatesEdgeCacheBucket(APP_ID, `${deviceId}:${minute}`) < 100
}

/** A time (ms) in the first minute that matches. */
function minuteWhere(predicate: (minute: number) => boolean) {
  for (let minute = 29_700_000; ; minute++) {
    if (predicate(minute))
      return minute * 60_000
  }
}

/** Both test devices teach the worker: /stats without a fill reach it. */
const LEARN_TIME = minuteWhere(minute => isLearnSample(DEVICE_ID, minute) && isLearnSample(OTHER_DEVICE_ID, minute))
/** Neither does: /stats without a fill are answered at the edge. */
const ANSWER_TIME = minuteWhere(minute => !isLearnSample(DEVICE_ID, minute) && !isLearnSample(OTHER_DEVICE_ID, minute))

function buildCache() {
  const store = new Map<string, Response>()
  // Like the Cache API: a string key becomes a Request URL (dot segments resolved).
  const keyOf = (key: RequestInfo | URL) => key instanceof Request ? key.url : new URL(String(key)).href
  return {
    store,
    match: vi.fn(async (key: RequestInfo | URL) => store.get(keyOf(key))?.clone()),
    put: vi.fn(async (key: RequestInfo | URL, response: Response) => {
      store.set(keyOf(key), response.clone())
    }),
    delete: vi.fn(async (key: RequestInfo | URL) => store.delete(keyOf(key))),
  }
}

type Cache = ReturnType<typeof buildCache>

function subrequests(cache: Cache, fetchMock: ReturnType<typeof vi.fn>) {
  return cache.match.mock.calls.length + cache.put.mock.calls.length + cache.delete.mock.calls.length + fetchMock.mock.calls.length
}

function installFetch(workerFetch: (...args: any[]) => unknown) {
  // The snippet makes no serving policy request: every fetch is a worker attempt.
  vi.stubGlobal('fetch', async (input: Request | string, ...args: unknown[]) => workerFetch(input, ...args))
}

/** A device id whose KV cohort bucket (share 5000) matches. */
function deviceInKvCohort(inCohort: boolean, skip = 0) {
  for (let i = 100; ; i++) {
    const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
    if ((pluginStateBucket(APP_ID, id) < 5000) === inCohort && skip-- <= 0)
      return id
  }
}

describe('cloudflare snippet edge answers per KV cohort', () => {
  let cache: Cache
  const kvFill = fillHeader({ v: 4, kv: true, ks: 5000, e: 'updates', n: '1.2.3', k: null, cs: true, tags: 'capgo-updates-com.edge.app,capgo-plugin-state-com.edge.app' })
  const dbFill = fillHeader({ ks: 5000, e: 'updates', n: '1.2.3', k: null, cs: true })
  const KV_DEVICE = deviceInKvCohort(true)
  const KV_DEVICE_2 = deviceInKvCohort(true, 1)
  const DB_DEVICE = deviceInKvCohort(false)
  const DB_DEVICE_2 = deviceInKvCohort(false, 1)

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    cache = buildCache()
    vi.stubGlobal('caches', { default: cache })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  function workerAnswer(fill: string, kv: boolean) {
    return vi.fn(async () => new Response(JSON.stringify(NO_NEW_BODY), {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'X-Capgo-Edge-Fill': fill, ...(kv ? { 'X-Plugin-State': 'kv' } : {}) },
    }))
  }

  it('never serves a DB answer to the KV cohort and stays within 3 subrequests on /updates', async () => {
    // A database answer tells the snippet the KV share.
    installFetch(workerAnswer(dbFill, false))
    await snippet.fetch(buildRequest('/updates', updatesBody({ device_id: DB_DEVICE_2 })))
    const fetchMock = workerAnswer(kvFill, true)
    installFetch(fetchMock)
    await snippet.fetch(buildRequest('/updates', updatesBody({ device_id: KV_DEVICE })))
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // On Business (3 subrequests), partial-KV /updates skips the 2nd cache lookup
    // and falls through to the worker without ever serving the DB answer.
    cache.match.mockClear()
    cache.put.mockClear()
    fetchMock.mockClear()
    const cohort = await snippet.fetch(buildRequest('/updates', updatesBody({ device_id: KV_DEVICE_2 })))
    expect(cohort.headers.get('X-Capgo-Edge')).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(subrequests(cache, fetchMock)).toBeLessThanOrEqual(3)

    // The database answer purged: its devices never fall back to the KV one.
    for (const key of [...cache.store.keys()].filter(key => key.includes('/edge-v4/')))
      cache.store.delete(key)
    await snippet.fetch(buildRequest('/updates', updatesBody({ device_id: DB_DEVICE })))
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('never serves a database answer to the KV cohort', async () => {
    const fetchMock = workerAnswer(dbFill, false)
    installFetch(fetchMock)
    await snippet.fetch(buildRequest('/updates', updatesBody({ device_id: DB_DEVICE })))
    const other = await snippet.fetch(buildRequest('/updates', updatesBody({ device_id: DB_DEVICE_2 })))
    expect(other.headers.get('X-Capgo-Edge')).toBe('answer')
    expect(fetchMock).toHaveBeenCalledTimes(1)

    await snippet.fetch(buildRequest('/updates', updatesBody({ device_id: KV_DEVICE })))
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('keeps each cohort under its own key and purge tags, within the subrequest budget', async () => {
    installFetch(workerAnswer(dbFill, false))
    await snippet.fetch(buildRequest('/updates', updatesBody({ device_id: DB_DEVICE })))
    const fetchMock = workerAnswer(kvFill, true)
    installFetch(fetchMock)
    const kvTeach = await snippet.fetch(buildRequest('/updates', updatesBody({ device_id: KV_DEVICE })))
    expect(kvTeach.headers.get('X-Capgo-Edge-Fill')).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    const tagsOf = (part: string) => [...cache.store.entries()].filter(([key]) => key.includes(part)).map(([, response]) => response.headers.get('Cache-Tag') ?? '')
    // Under the 3-subrequest Business budget, unread v4 partial-KV fills are skipped
    // (never stored and never written into the database slot).
    expect(tagsOf('/edge-v4-kv/')).toEqual([])
    expect(tagsOf('/edge-v4/').join(',')).not.toContain('capgo-plugin-state-com.edge.app')

    // Database /updates device hits in 2 lookups (app entry + IP limit);
    // partial-KV /updates skips the unreadable 2nd entry lookup and calls the worker within 3 subrequests.
    cache.match.mockClear()
    cache.put.mockClear()
    fetchMock.mockClear()
    const dbAnswer = await snippet.fetch(buildRequest('/updates', updatesBody({ device_id: DB_DEVICE_2 })))
    expect(dbAnswer.headers.get('X-Capgo-Edge')).toBe('answer')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(cache.match).toHaveBeenCalledTimes(2)
    expect(cache.put).not.toHaveBeenCalled()
    expect(subrequests(cache, fetchMock)).toBeLessThanOrEqual(3)

    cache.match.mockClear()
    cache.put.mockClear()
    fetchMock.mockClear()
    const kvUpdatesAnswer = await snippet.fetch(buildRequest('/updates', updatesBody({ device_id: KV_DEVICE_2 })))
    expect(kvUpdatesAnswer.headers.get('X-Capgo-Edge')).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(cache.match).toHaveBeenCalledTimes(1)
    expect(subrequests(cache, fetchMock)).toBeLessThanOrEqual(3)

    // On /stats, partial-KV skips the 2nd lookup so unanswerable events (e.g. `set`)
    // forward once within 3 subrequests and answerable events hit via the fill-free 1-lookup path.
    // Use action: 'set' on the teaching calls so entry.miss sampling never bypasses the worker.
    const dbStatsFill = fillHeader({ ks: 5000, e: 'stats', actions: ['install'] })
    const kvStatsFill = fillHeader({ v: 4, kv: true, ks: 5000, e: 'stats', actions: ['install'], tags: 'capgo-updates-com.edge.app,capgo-plugin-state-com.edge.app' })
    installFetch(workerAnswer(dbStatsFill, false))
    await snippet.fetch(buildRequest('/stats', statsEvent({ device_id: DB_DEVICE, action: 'set' })))
    cache.match.mockClear()
    cache.put.mockClear()
    const statsDirectFetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify(NO_NEW_BODY), {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'X-Capgo-Edge-Fill': kvStatsFill, 'X-Plugin-State': 'kv' },
    }))
    installFetch(statsDirectFetch)
    const kvStatsPass = await snippet.fetch(buildRequest('/stats', statsEvent({ device_id: KV_DEVICE, action: 'set' })))
    expect(kvStatsPass.status).toBe(200)
    expect(statsDirectFetch.mock.calls.map(([input]) => input instanceof Request ? input.url : String(input))).toEqual(['https://plugin.capgo.app/stats'])
    expect(cache.match).toHaveBeenCalledTimes(1)
    expect(subrequests(cache, statsDirectFetch)).toBeLessThanOrEqual(3)
    expect([...cache.store.keys()].some(key => key.includes('/edge-v4-kv/') && key.includes('/stats/'))).toBe(false)

    cache.match.mockClear()
    cache.put.mockClear()
    statsDirectFetch.mockClear()
    const kvStatsHit = await snippet.fetch(buildRequest('/stats', statsEvent({ device_id: KV_DEVICE_2, action: 'ping' })))
    expect(kvStatsHit.headers.get('X-Capgo-Edge')).toBe('answer')
    expect(statsDirectFetch).not.toHaveBeenCalled()
    expect(cache.match).toHaveBeenCalledTimes(1)
    expect(cache.put).not.toHaveBeenCalled()
    expect(subrequests(cache, statsDirectFetch)).toBeLessThanOrEqual(3)
  })

  it('refuses a KV canary response that carries a database fill', async () => {
    const fetchMock = workerAnswer(dbFill, true)
    installFetch(fetchMock)
    await snippet.fetch(buildRequest('/updates', updatesBody({ device_id: DB_DEVICE })))
    await snippet.fetch(buildRequest('/updates', updatesBody({ device_id: DB_DEVICE_2 })))
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})

describe('cloudflare snippet edge answers', () => {
  let cache: Cache

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    // /stats without a fill: the test devices are in the learning sample, so
    // the fill tests below reach the worker first.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(LEARN_TIME)
    cache = buildCache()
    vi.stubGlobal('caches', { default: cache })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('learns an up-to-date answer from the worker and serves it without a worker', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(NO_NEW_BODY), {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'X-Capgo-Edge-Fill': updatesFill },
    }))
    installFetch( fetchMock)

    const first = await snippet.fetch(buildRequest('/updates', updatesBody()))
    expect(first.headers.get('X-Capgo-Edge-Fill')).toBeNull()
    expect(await first.json()).toEqual(NO_NEW_BODY)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(subrequests(cache, fetchMock)).toBeLessThanOrEqual(3)

    cache.match.mockClear()
    cache.put.mockClear()
    const body = updatesBody({ device_id: OTHER_DEVICE_ID })
    const second = await snippet.fetch(buildRequest('/updates', body))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(second.status).toBe(200)
    expect(second.headers.get('X-Capgo-Edge')).toBe('answer')
    expect(await second.json()).toEqual(NO_NEW_BODY)
    // Hit: the app entry plus the IP limit lookup.
    expect(cache.match).toHaveBeenCalledTimes(2)
    expect(cache.put).not.toHaveBeenCalled()

    const stat = decodeSnippetEdgeStat(second.headers.get('X-Capgo-Edge-Stat')!)
    // No owner org in a header the device can read.
    expect(stat).toEqual({ e: 'updates', b: JSON.stringify(body), n: '1.2.3' })
  })

  it('sends devices that are not on the served bundle, or not answerable, to the worker', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(NO_NEW_BODY), {
      status: 200,
      headers: { 'X-Capgo-Edge-Fill': updatesFill },
    }))
    installFetch( fetchMock)
    await snippet.fetch(buildRequest('/updates', updatesBody()))

    const forwarded = [
      updatesBody({ version_name: '1.2.2' }),
      updatesBody({ defaultChannel: 'beta' }),
      updatesBody({ platform: 'android' }),
      // Legacy channel_self store plugins (cs) and deprecated plugins keep the worker path.
      updatesBody({ plugin_version: '6.30.0' }),
      updatesBody({ plugin_version: '4.20.0' }),
      updatesBody({ version_build: 'unknown' }),
      updatesBody({ version_build: '1.0-beta.1' }),
      updatesBody({ is_prod: 'yes' }),
      updatesBody({ device_id: 'not-a-uuid' }),
    ]
    for (const body of forwarded)
      await snippet.fetch(buildRequest('/updates', body))
    expect(fetchMock).toHaveBeenCalledTimes(1 + forwarded.length)

    // A browser caller needs the worker's CORS answer.
    await snippet.fetch(buildRequest('/updates', updatesBody(), { Origin: 'https://example.com' }))
    expect(fetchMock).toHaveBeenCalledTimes(2 + forwarded.length)
  })

  it('stops answering an IP the update enumeration guard limited', async () => {
    const resetAt = Math.floor(Date.now() / 1000) + 600
    let limited = false
    const fetchMock = vi.fn(async () => {
      if (limited) {
        return new Response(JSON.stringify({ error: 'on_premise_app', message: 'On-premise app detected' }), {
          status: 429,
          headers: { 'Cache-Control': 'private, no-store', 'X-RateLimit-Reset': String(resetAt), 'X-Capgo-Edge-Ip-Limit': String(resetAt) },
        })
      }
      return new Response(JSON.stringify(NO_NEW_BODY), { status: 200, headers: { 'X-Capgo-Edge-Fill': updatesFill } })
    })
    installFetch( fetchMock)
    await snippet.fetch(buildRequest('/updates', updatesBody()))

    limited = true
    const limitedAnswer = await snippet.fetch(buildRequest('/updates', updatesBody({ version_name: '0.0.1' })))
    expect(limitedAnswer.status).toBe(429)
    expect(limitedAnswer.headers.get('X-Capgo-Edge-Ip-Limit')).toBeNull()
    // The IP limit is not an app-wide on-prem answer.
    expect([...cache.store.keys()].some(key => key.includes('/edge-ip-limit-v1/'))).toBe(true)

    const guess = await snippet.fetch(buildRequest('/updates', updatesBody()))
    expect(guess.status).toBe(429)
    expect(fetchMock).toHaveBeenCalledTimes(3)

    // Another IP still gets the edge answer.
    await snippet.fetch(buildRequest('/updates', updatesBody(), { 'cf-connecting-ip': '198.51.100.9' }))
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('leaves provider networks to the worker on /updates for apps that block provider infrastructure', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: 'no_new_version_available', message: 'No new version available' }), {
      status: 200,
      headers: { 'X-Capgo-Edge-Fill': fillHeader({ v: 3, e: 'updates', n: '1.2.3', k: null, cs: false, pa: [15169, 714] }) },
    }))
    installFetch(fetchMock)
    await snippet.fetch(buildRequest('/updates', updatesBody()))
    expect(fetchMock).toHaveBeenCalledTimes(1)

    const answered = await snippet.fetch(buildRequest('/updates', updatesBody()))
    expect(answered.headers.get('X-Capgo-Edge')).toBe('answer')
    expect(fetchMock).toHaveBeenCalledTimes(1)

    await snippet.fetch(buildRequest('/updates', updatesBody(), {}, { asn: 15169 }))
    await snippet.fetch(buildRequest('/updates', updatesBody(), {}, { asn: 714 }))
    const unknownNetwork = new Request('https://plugin.capgo.app/updates', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(updatesBody()) })
    Object.defineProperty(unknownNetwork, 'cf', { value: { colo: 'CDG' } })
    await snippet.fetch(unknownNetwork)
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })

  it('ignores provider networks a v2 fill carries, and v3 fills without them', async () => {
    for (const fill of [fillHeader({ e: 'stats', actions: ['app_moved_to_foreground'], pa: [15169] }), fillHeader({ v: 3, e: 'stats', actions: ['app_moved_to_foreground'] })]) {
      cache.store.clear()
      const fetchMock = vi.fn(async () => new Response(JSON.stringify({ status: 'ok' }), { status: 200, headers: { 'X-Capgo-Edge-Fill': fill } }))
      installFetch( fetchMock)
      await snippet.fetch(buildRequest('/stats', statsEvent()))
      await snippet.fetch(buildRequest('/stats', statsEvent()))
      expect(fetchMock).toHaveBeenCalledTimes(2)
    }
  })

  it('answers devices outside the sampled share through the worker', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(NO_NEW_BODY), {
      status: 200,
      headers: { 'X-Capgo-Edge-Fill': fillHeader({ e: 'updates', n: '1.2.3', k: null, cs: false, bps: 1 }) },
    }))
    installFetch( fetchMock)
    for (let i = 0; i < 5; i++)
      await snippet.fetch(buildRequest('/updates', updatesBody({ device_id: `00000000-0000-4000-8000-00000000001${i}` })))
    expect(fetchMock).toHaveBeenCalledTimes(5)
  })

  it('answers /stats batches once learned, keeping installs and failures live', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const events = (input instanceof Request ? await input.clone().json() : JSON.parse(new TextDecoder().decode(init?.body as ArrayBuffer))) as unknown[]
      return new Response(JSON.stringify({ status: 'ok', results: events.map((_, index) => ({ status: 'ok', index })) }), {
        status: 200,
        headers: { 'X-Capgo-Edge-Fill': statsFill },
      })
    })
    installFetch( fetchMock)

    await snippet.fetch(buildRequest('/stats', [statsEvent(), statsEvent({ action: 'app_moved_to_background' })]))
    expect(fetchMock).toHaveBeenCalledTimes(1)

    const batch = [statsEvent({ action: 'app_moved_to_background' }), statsEvent()]
    const answered = await snippet.fetch(buildRequest('/stats', batch))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(await answered.json()).toEqual({ status: 'ok', results: [{ status: 'ok', index: 0 }, { status: 'ok', index: 1 }] })
    expect(decodeSnippetEdgeStat(answered.headers.get('X-Capgo-Edge-Stat')!)).toEqual({ e: 'stats', b: JSON.stringify(batch) })

    // Actions the fill does not list are replayed (the handler rejects unknown
    // ones). Installs, failures (also inside a batch), native versions the
    // worker would reject and actions that are not a word go to the worker.
    const unknown = await snippet.fetch(buildRequest('/stats', [statsEvent({ action: 'unknown_action' })]))
    expect(unknown.headers.get('X-Capgo-Edge')).toBe('answer')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await snippet.fetch(buildRequest('/stats', [statsEvent({ action: 'set' })]))
    await snippet.fetch(buildRequest('/stats', [statsEvent({ action: 'download_fail' })]))
    await snippet.fetch(buildRequest('/stats', [statsEvent(), statsEvent({ action: 'update_fail' })]))
    await snippet.fetch(buildRequest('/stats', [statsEvent({ version_build: 'bad-version' })]))
    await snippet.fetch(buildRequest('/stats', [statsEvent({ action: 'not an action' })]))
    expect(fetchMock).toHaveBeenCalledTimes(6)
    await snippet.fetch(buildRequest('/stats', [statsEvent({ version_build: '2.1' })]))
    expect(fetchMock).toHaveBeenCalledTimes(6)
  })

  it('answers /stats native versions only when the worker parses them', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ status: 'ok' }), { status: 200, headers: { 'X-Capgo-Edge-Fill': statsFill } }))
    installFetch( fetchMock)
    await snippet.fetch(buildRequest('/stats', [statsEvent()]))
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // parsePluginBody: plain x.y.z, or @std/semver tryParse(fixSemver(version)).
    const workerParses = (version: string) => PLAIN_SEMVER_RE.test(version) || tryParse(fixSemver(version)) !== undefined
    const versions = [
      '0.9.315-native.0.0.1',
      '0.9.314-native.93140001',
      '1.2.3+ota.8016.ios',
      '1.2.3-beta.1+build.5',
      'v1.2.3',
      '2.1',
      '1-rc',
      'V1.2.3',
      '1.2.3-a..b',
      '1.2.3+a+b',
      '1.2.3--x',
      '1.0-beta.1',
      '1.2.3-01',
      '1.2.3-',
      '1.2.3+',
      '1.2.3_4',
      '01.2.3',
      ' 1.2.3',
      '1.2.3.4',
      '9007199254740993.0.0',
      `1.2.3-${'a'.repeat(260)}`,
    ]
    let forwarded = 1
    for (const version_build of versions) {
      const response = await snippet.fetch(buildRequest('/stats', [statsEvent({ version_build })]))
      const answered = response.headers.get('X-Capgo-Edge') === 'answer'
      if (!answered)
        forwarded++
      expect(fetchMock).toHaveBeenCalledTimes(forwarded)
      // Never answer a version the worker rejects with semver_error.
      if (answered)
        expect(workerParses(version_build), version_build).toBe(true)
    }
    // The prerelease and build tags of real plugins are answered.
    for (const version_build of versions.slice(0, 6)) {
      const response = await snippet.fetch(buildRequest('/stats', [statsEvent({ version_build })]))
      expect(response.headers.get('X-Capgo-Edge'), version_build).toBe('answer')
    }
  })

  it('answers up-to-date devices on any native version the worker parses', async () => {
    const fetchMock = vi.fn(async () => noNewWithFill())
    installFetch(fetchMock)
    await snippet.fetch(buildRequest('/updates', updatesBody()))
    expect(fetchMock).toHaveBeenCalledTimes(1)

    const workerParses = (version: string) => PLAIN_SEMVER_RE.test(version) || tryParse(fixSemver(version)) !== undefined
    const versions = ['3.14.0+328', '1.2.3-beta.1+build.5', '0.9.315-native.0.0.1', 'v1.2.3', '2.1', '7', '7.08.274', '1.0.0.32', ' 1.2.3', '1.2.3+', '9007199254740993.0.0', 'yoslock_6.3-signed_debug']
    let forwarded = 1
    for (const version_build of versions) {
      const response = await snippet.fetch(buildRequest('/updates', updatesBody({ device_id: OTHER_DEVICE_ID, version_build })))
      const answered = response.headers.get('X-Capgo-Edge') === 'answer'
      if (!answered)
        forwarded++
      expect(fetchMock).toHaveBeenCalledTimes(forwarded)
      // Never answer a version the worker rejects with semver_error.
      if (answered)
        expect(workerParses(version_build), version_build).toBe(true)
    }
    // Build metadata (x.y.z+N) and pre-release native versions are answered.
    for (const version_build of versions.slice(0, 6)) {
      const response = await snippet.fetch(buildRequest('/updates', updatesBody({ device_id: OTHER_DEVICE_ID, version_build })))
      expect(response.headers.get('X-Capgo-Edge'), version_build).toBe('answer')
    }
  })

  it('answers /stats of an app it learned nothing about, outside the learning share', async () => {
    vi.setSystemTime(ANSWER_TIME)
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ status: 'ok' }), { status: 200 }))
    installFetch( fetchMock)

    const single = statsEvent({ action: 'app_launch_ready' })
    const answered = await snippet.fetch(buildRequest('/stats', single))
    expect(answered.status).toBe(200)
    expect(answered.headers.get('X-Capgo-Edge')).toBe('answer')
    expect(await answered.json()).toEqual({ status: 'ok' })
    expect(decodeSnippetEdgeStat(answered.headers.get('X-Capgo-Edge-Stat')!)).toEqual({ e: 'stats', b: JSON.stringify(single) })

    const batch = [statsEvent({ action: 'app_moved_to_background' }), statsEvent({ device_id: OTHER_DEVICE_ID })]
    const answeredBatch = await snippet.fetch(buildRequest('/stats', batch))
    expect(await answeredBatch.json()).toEqual({ status: 'ok', results: [{ status: 'ok', index: 0 }, { status: 'ok', index: 1 }] })
    expect(fetchMock).not.toHaveBeenCalled()
    // One lookup each, nothing stored.
    expect(cache.match).toHaveBeenCalledTimes(2)
    expect(cache.put).not.toHaveBeenCalled()

    // Not answerable: installs and failures, browsers, other app ids in a
    // batch, bad schema, empty batches.
    await snippet.fetch(buildRequest('/stats', statsEvent({ action: 'set' })))
    await snippet.fetch(buildRequest('/stats', statsEvent({ action: 'download_fail' })))
    await snippet.fetch(buildRequest('/stats', statsEvent(), { Origin: 'https://example.com' }))
    await snippet.fetch(buildRequest('/stats', [statsEvent(), statsEvent({ app_id: 'com.other.app' })]))
    await snippet.fetch(buildRequest('/stats', statsEvent({ device_id: 'not-a-uuid' })))
    await snippet.fetch(buildRequest('/stats', []))
    expect(fetchMock).toHaveBeenCalledTimes(6)
  })

  it('answers /stats from provider networks directly without 429 provider-block caching', async () => {
    vi.setSystemTime(ANSWER_TIME)
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ status: 'ok' }), { status: 200 }))
    installFetch(fetchMock)
    // /stats never blocks provider networks (only /updates blocks store
    // reviewers), so provider ASNs and unknown networks are answered at the edge.
    for (const [index, asn] of PROVIDER_INFRA_ASNS.entries()) {
      const response = await snippet.fetch(buildRequest('/stats', statsEvent(), { 'cf-connecting-ip': `198.51.100.${index + 1}` }, { asn }))
      expect(response.status).toBe(200)
      expect(response.headers.get('X-Capgo-Edge')).toBe('answer')
    }
    const unknownNetwork = new Request('https://plugin.capgo.app/stats', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(statsEvent()) })
    Object.defineProperty(unknownNetwork, 'cf', { value: { colo: 'CDG' } })
    const unknownResponse = await snippet.fetch(unknownNetwork)
    expect(unknownResponse.status).toBe(200)
    expect(unknownResponse.headers.get('X-Capgo-Edge')).toBe('answer')
    expect(fetchMock).not.toHaveBeenCalled()
    expect([...cache.store.keys()].some(key => key.includes('/edge-provider-block-v1/'))).toBe(false)
  })

  it('sends the learning share of /stats without a fill to the worker', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ status: 'ok' }), { status: 200 }))
    installFetch( fetchMock)
    await snippet.fetch(buildRequest('/stats', statsEvent()))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    // A batch follows its first event: answered when only a later device is sampled...
    vi.setSystemTime(minuteWhere(minute => !isLearnSample(DEVICE_ID, minute) && isLearnSample(OTHER_DEVICE_ID, minute)))
    const answered = await snippet.fetch(buildRequest('/stats', [statsEvent(), statsEvent({ device_id: OTHER_DEVICE_ID })]))
    expect(answered.headers.get('X-Capgo-Edge')).toBe('answer')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    // ...and sent to the worker when its first device is.
    await snippet.fetch(buildRequest('/stats', [statsEvent({ device_id: OTHER_DEVICE_ID }), statsEvent()]))
    expect(fetchMock).toHaveBeenCalledTimes(2)
    // About 1% of devices per minute.
    const sampled = Array.from({ length: 4000 }, (_, i) => isLearnSample(`00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, 29_700_000)).filter(Boolean).length
    expect(sampled).toBeGreaterThan(20)
    expect(sampled).toBeLessThan(80)
  })

  it('sends /stats to the worker when the app entry lookup fails', async () => {
    vi.setSystemTime(ANSWER_TIME)
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ status: 'ok' }), { status: 200 }))
    installFetch( fetchMock)
    cache.match.mockRejectedValueOnce(new Error('cache unavailable'))
    const response = await snippet.fetch(buildRequest('/stats', statsEvent()))
    expect(response.headers.get('X-Capgo-Edge')).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('keeps serving a learned on-prem /stats 429 instead of answering it', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: 'on_premise_app', message: 'On-premise app detected', isOnprem: true }), {
      status: 429,
      headers: { 'Content-Type': 'application/json', 'Retry-After': '600', 'Cache-Control': 'public, max-age=600' },
    }))
    installFetch( fetchMock)
    await snippet.fetch(buildRequest('/stats', statsEvent()))
    expect(fetchMock).toHaveBeenCalledTimes(1)

    vi.setSystemTime(ANSWER_TIME)
    const cached = await snippet.fetch(buildRequest('/stats', statsEvent()))
    expect(cached.status).toBe(429)
    expect(cached.headers.get('X-Capgo-Edge-Stat')).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('answers a single /stats event with the worker body', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ status: 'ok' }), {
      status: 200,
      headers: { 'X-Capgo-Edge-Fill': statsFill },
    }))
    installFetch( fetchMock)

    await snippet.fetch(buildRequest('/stats', statsEvent()))
    const answered = await snippet.fetch(buildRequest('/stats', statsEvent({ device_id: OTHER_DEVICE_ID })))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(await answered.json()).toEqual({ status: 'ok' })
  })

  it.each(['runtime', 'fallback'])('preserves exact unpadded Logpush bytes with the %s encoder', async (mode) => {
    vi.setSystemTime(ANSWER_TIME)
    const fetchMock = vi.fn(async () => new Response('worker'))
    installFetch(fetchMock)
    if (mode === 'fallback') {
      const encode = TextEncoder.prototype.encode
      vi.spyOn(TextEncoder.prototype, 'encode').mockImplementation(function (this: TextEncoder, text) {
        return Object.defineProperty(encode.call(this, text), 'toBase64', { value: undefined })
      })
    }

    // Three consecutive UTF-8 lengths exercise every padding case.
    for (const suffix of ['', 'a', 'ab']) {
      const event = statsEvent({ custom_id: `雪🚀?>${suffix}` })
      const stat = JSON.stringify({ e: 'stats', b: JSON.stringify(event) })
      const response = await snippet.fetch(buildRequest('/stats', event))
      expect(response.headers.get('X-Capgo-Edge-Stat')).toBe(Buffer.from(stat).toString('base64url'))
    }
    // 6000 UTF-8 bytes produce exactly 8000 header characters.
    const event = statsEvent({ version_os: '' })
    const empty = JSON.stringify({ e: 'stats', b: JSON.stringify(event) })
    const padding = 'x'.repeat(6000 - Buffer.byteLength(empty))
    const atLimit = { ...event, version_os: padding }
    const accepted = await snippet.fetch(buildRequest('/stats', atLimit))
    const expected = Buffer.from(JSON.stringify({ e: 'stats', b: JSON.stringify(atLimit) })).toString('base64url')
    expect(expected).toHaveLength(8000)
    expect(accepted.headers.get('X-Capgo-Edge-Stat')).toBe(expected)
    expect(fetchMock).not.toHaveBeenCalled()

    const overLimit = await snippet.fetch(buildRequest('/stats', { ...event, version_os: `${padding}x` }))
    expect(overLimit.headers.get('X-Capgo-Edge-Stat')).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('sends /stats to the worker when the stat header would be cut by Logpush', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const events = (input instanceof Request ? await input.clone().json() : JSON.parse(new TextDecoder().decode(init?.body as ArrayBuffer))) as unknown[]
      return new Response(JSON.stringify({ status: 'ok', results: events.map((_, index) => ({ status: 'ok', index })) }), {
        status: 200,
        headers: { 'X-Capgo-Edge-Fill': statsFill },
      })
    })
    installFetch( fetchMock)
    await snippet.fetch(buildRequest('/stats', [statsEvent()]))

    // Under the 6000 byte body cap, but JSON escaping plus base64 passes 8000.
    const batch = Array.from({ length: 28 }, () => statsEvent())
    expect(JSON.stringify(batch).length).toBeLessThan(6000)
    const response = await snippet.fetch(buildRequest('/stats', batch))
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(response.headers.get('X-Capgo-Edge-Stat')).toBeNull()
  })

  it('keeps every path within the 3 subrequest snippet budget and passes 5xx through', async () => {
    const fetch502 = vi.fn(async () => new Response('upstream error', { status: 502 }))
    installFetch(fetch502)

    const failed = await snippet.fetch(buildRequest('/updates', updatesBody()))
    expect(failed.status).toBe(502)
    expect(fetch502).toHaveBeenCalledTimes(1)
    expect(subrequests(cache, fetch502)).toBeLessThanOrEqual(3)
    expect([...cache.store.keys()].some(key => key.includes('/edge-v4/'))).toBe(false)

    const fetchOk = vi.fn(async () => new Response(JSON.stringify(NO_NEW_BODY), { status: 200, headers: { 'X-Capgo-Edge-Fill': updatesFill } }))
    installFetch(fetchOk)
    cache.match.mockClear()
    cache.put.mockClear()
    const ok = await snippet.fetch(buildRequest('/updates', updatesBody({ device_id: OTHER_DEVICE_ID })))
    expect(ok.status).toBe(200)
    expect(subrequests(cache, fetchOk)).toBeLessThanOrEqual(3)
  })

  it('never brings back an answer a purge removed when another channel refills', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = (input instanceof Request ? await input.clone().json() : JSON.parse(new TextDecoder().decode(init?.body as ArrayBuffer))) as { defaultChannel?: string }
      return noNewWithFill(body.defaultChannel === 'beta' ? fillHeader({ e: 'updates', n: '9.9.9', k: null, cs: true }) : updatesFill)
    })
    installFetch( fetchMock)
    await snippet.fetch(buildRequest('/updates', updatesBody()))
    // A channel change purges the app tags.
    cache.store.clear()
    await snippet.fetch(buildRequest('/updates', updatesBody({ defaultChannel: 'beta', version_name: '9.9.9' })))
    expect(fetchMock).toHaveBeenCalledTimes(2)

    await snippet.fetch(buildRequest('/updates', updatesBody({ device_id: OTHER_DEVICE_ID })))
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('replaces the answer of a channel with the newer fill', async () => {
    let served = '1.2.3'
    const fetchMock = vi.fn(async () => noNewWithFill(fillHeader({ e: 'updates', n: served, k: null, cs: true })))
    installFetch( fetchMock)
    await snippet.fetch(buildRequest('/updates', updatesBody()))
    served = '2.0.0'
    await snippet.fetch(buildRequest('/updates', updatesBody({ version_name: '2.0.0' })))
    expect(fetchMock).toHaveBeenCalledTimes(2)

    await snippet.fetch(buildRequest('/updates', updatesBody({ device_id: OTHER_DEVICE_ID, version_name: '2.0.0' })))
    expect(fetchMock).toHaveBeenCalledTimes(2)
    await snippet.fetch(buildRequest('/updates', updatesBody({ device_id: OTHER_DEVICE_ID })))
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('shares IP limits between the hosts of the same workers', async () => {
    const resetAt = Math.floor(Date.now() / 1000) + 600
    let limited = false
    const fetchMock = vi.fn(async () => limited
      ? new Response(JSON.stringify({ error: 'on_premise_app' }), { status: 429, headers: { 'Cache-Control': 'private, no-store', 'X-Capgo-Edge-Ip-Limit': String(resetAt) } })
      : noNewWithFill())
    installFetch( fetchMock)
    await snippet.fetch(buildRequest('/updates', updatesBody(), {}, { host: 'api.capgo.app' }))

    limited = true
    await snippet.fetch(buildRequest('/updates', updatesBody({ version_name: '0.0.1' })))
    const guess = await snippet.fetch(buildRequest('/updates', updatesBody(), {}, { host: 'api.capgo.app' }))
    expect(guess.status).toBe(429)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('calls the worker when the IP limit lookup fails', async () => {
    const fetchMock = vi.fn(async () => noNewWithFill())
    installFetch( fetchMock)
    await snippet.fetch(buildRequest('/updates', updatesBody()))
    const match = cache.match.getMockImplementation()!
    cache.match.mockImplementation(async (key) => {
      if (String(key instanceof Request ? key.url : key).includes('/edge-ip-limit-v1/'))
        throw new Error('cache unavailable')
      return match(key)
    })
    await snippet.fetch(buildRequest('/updates', updatesBody({ device_id: OTHER_DEVICE_ID })))
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('persists the IP-limit marker on slot #3 immediately and honors it across isolates', async () => {
    const resetAt = Math.floor(Date.now() / 1000) + 600
    let limited = false
    const fetchMock = vi.fn(async () => {
      if (!limited)
        return noNewWithFill()
      return new Response(JSON.stringify({ error: 'on_premise_app' }), { status: 429, headers: { 'Cache-Control': 'private, no-store', 'X-Capgo-Edge-Ip-Limit': String(resetAt) } })
    })
    installFetch(fetchMock)
    await snippet.fetch(buildRequest('/updates', updatesBody()))

    limited = true
    cache.match.mockClear()
    cache.put.mockClear()
    fetchMock.mockClear()
    const limitedRes = await snippet.fetch(buildRequest('/updates', updatesBody({ version_name: '0.0.1' })))
    expect(limitedRes.status).toBe(429)
    expect(subrequests(cache, fetchMock)).toBe(3)
    expect([...cache.store.keys()].some(key => key.includes('/edge-ip-limit-v1/'))).toBe(true)

    // A second isolate sharing cache.store (empty in-isolate WeakMap state) honors the persisted marker immediately.
    const keyOf = (key: RequestInfo | URL) => key instanceof Request ? key.url : new URL(String(key)).href
    const secondIsolateCache = {
      store: cache.store,
      match: vi.fn(async (key: RequestInfo | URL) => cache.store.get(keyOf(key))?.clone()),
      put: vi.fn(async (key: RequestInfo | URL, response: Response) => {
        cache.store.set(keyOf(key), response.clone())
      }),
      delete: vi.fn(async (key: RequestInfo | URL) => cache.store.delete(keyOf(key))),
    }
    vi.stubGlobal('caches', { default: secondIsolateCache })
    fetchMock.mockClear()
    const fromSecondIsolate = await snippet.fetch(buildRequest('/updates', updatesBody()))
    expect(fromSecondIsolate.status).toBe(429)
    expect(fromSecondIsolate.headers.get('X-Capgo-Edge')).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(subrequests(secondIsolateCache, fetchMock)).toBeLessThanOrEqual(3)
  })

  it('answers only the paths Logpush ships', async () => {
    const fetchMock = vi.fn(async () => noNewWithFill())
    installFetch( fetchMock)
    await snippet.fetch(buildRequest('/updates/', updatesBody()))
    await snippet.fetch(buildRequest('/updates/', updatesBody({ device_id: OTHER_DEVICE_ID })))
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('skips the edge entry for a default channel too long to key on', async () => {
    const fetchMock = vi.fn(async () => noNewWithFill())
    installFetch( fetchMock)
    const body = updatesBody({ defaultChannel: 'x'.repeat(200) })
    await snippet.fetch(buildRequest('/updates', body))
    await snippet.fetch(buildRequest('/updates', { ...body, device_id: OTHER_DEVICE_ID }))
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(cache.put).not.toHaveBeenCalled()
  })

  it('ignores fills of the previous format', async () => {
    const fetchMock = vi.fn(async () => noNewWithFill(encodeURIComponent(JSON.stringify({ v: 1, bps: 10000, ttl: 900, tags: 't', e: 'updates', n: '1.2.3', k: null, o: 'org-1', a: true, cs: true }))))
    installFetch( fetchMock)
    await snippet.fetch(buildRequest('/updates', updatesBody()))
    await snippet.fetch(buildRequest('/updates', updatesBody({ device_id: OTHER_DEVICE_ID })))
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  describe('already on builtin', () => {
    const BUILTIN_BODY = { error: 'already_on_builtin', message: 'Already on builtin' }
    const RULE = { prod: true, dev: false, device: true, emulator: false }
    const builtinFill = (fill: Record<string, unknown> = {}) => fillHeader({ v: 5, e: 'updates', n: 'builtin', k: null, cs: false, b: RULE, ...fill })
    const storeBinary = (overrides: Record<string, unknown> = {}) => updatesBody({ version_name: 'builtin', version_build: '3.1.0', plugin_version: '7.40.0', ...overrides })
    const builtinWorker = (fill = builtinFill()) => vi.fn(async () => new Response(JSON.stringify(BUILTIN_BODY), {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'X-Capgo-Edge-Fill': fill },
    }))

    it('answers devices on their store binary, with a stat that replays the MAU only', async () => {
      const fetchMock = builtinWorker()
      installFetch(fetchMock)
      await snippet.fetch(buildRequest('/updates', storeBinary()))
      expect(fetchMock).toHaveBeenCalledTimes(1)

      // plugin_parser turns version_name `builtin` into version_build: both forms are the store binary.
      for (const body of [storeBinary({ device_id: OTHER_DEVICE_ID }), storeBinary({ device_id: OTHER_DEVICE_ID, version_name: '3.1.0' }), storeBinary({ plugin_version: '6.25.0' })]) {
        const answer = await snippet.fetch(buildRequest('/updates', body))
        expect(answer.headers.get('X-Capgo-Edge')).toBe('answer')
        expect(await answer.json()).toEqual(BUILTIN_BODY)
        expect(decodeSnippetEdgeStat(answer.headers.get('X-Capgo-Edge-Stat')!)).toEqual({ e: 'updates', b: JSON.stringify(body), n: 'builtin' })
      }
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    it('sends every other device to the worker', async () => {
      const fetchMock = builtinWorker()
      installFetch(fetchMock)
      await snippet.fetch(buildRequest('/updates', storeBinary()))

      const forwarded = [
        // An OTA bundle: the worker answers the revert to builtin.
        storeBinary({ version_name: '1.2.3' }),
        // A version_build the parser reformats no longer equals the raw version_name.
        storeBinary({ version_name: '3.1', version_build: '3.1' }),
        storeBinary({ version_build: '3.1' }),
        // Below 6.2.0 the worker answers revert_to_builtin_plugin_version_too_old.
        storeBinary({ plugin_version: '5.40.0' }),
        // Channel switches: dev builds and emulators are not allowed here.
        storeBinary({ is_prod: false }),
        storeBinary({ is_emulator: true }),
        storeBinary({ is_prod: 'true' }),
      ]
      for (const body of forwarded)
        await snippet.fetch(buildRequest('/updates', body))
      expect(fetchMock).toHaveBeenCalledTimes(1 + forwarded.length)
    })

    it('applies the switches the worker checked', async () => {
      const fetchMock = builtinWorker(builtinFill({ b: { prod: false, dev: true, device: false, emulator: true } }))
      installFetch(fetchMock)
      await snippet.fetch(buildRequest('/updates', storeBinary({ is_prod: false, is_emulator: true })))
      const answered = await snippet.fetch(buildRequest('/updates', storeBinary({ device_id: OTHER_DEVICE_ID, is_prod: false, is_emulator: true })))
      expect(answered.headers.get('X-Capgo-Edge')).toBe('answer')
      await snippet.fetch(buildRequest('/updates', storeBinary({ device_id: OTHER_DEVICE_ID })))
      expect(fetchMock).toHaveBeenCalledTimes(2)
    })

    it('answers pre-release and build-tagged store builds the parser keeps as is', async () => {
      const fetchMock = builtinWorker()
      installFetch(fetchMock)
      await snippet.fetch(buildRequest('/updates', storeBinary({ version_name: '0.9.317-native.0.0.5', version_build: '0.9.317-native.0.0.5' })))
      const kept = ['0.9.317-native.0.0.5', '0.9.317-native.93170005', '1.0.0-rc.1', '3.14.0+328', '1.0.0-rc.1+exp.sha.5114f85', '1.0.0+build.01']
      for (const build of kept) {
        // plugin_parser: format(tryParse(fixSemver(build))) gives the same string back.
        expect(format(tryParse(fixSemver(build))!), build).toBe(build)
        const answer = await snippet.fetch(buildRequest('/updates', storeBinary({ device_id: OTHER_DEVICE_ID, version_name: build, version_build: build })))
        expect(answer.headers.get('X-Capgo-Edge'), build).toBe('answer')
        const viaBuiltin = await snippet.fetch(buildRequest('/updates', storeBinary({ device_id: OTHER_DEVICE_ID, version_build: build })))
        expect(viaBuiltin.headers.get('X-Capgo-Edge'), build).toBe('answer')
      }
      expect(fetchMock).toHaveBeenCalledTimes(1)
      // Builds the parser rewrites, or semver it cannot keep exactly, reach the worker.
      const rewritten = ['v1.0.0', '1.0.0-01', '1.0.0-rc..1', '1.0', '01.2.3', '1.0.0-1234567890123456', '1.0.0+', '1.0.0+a..b', '1.0.0+a+b']
      for (const build of rewritten)
        await snippet.fetch(buildRequest('/updates', storeBinary({ device_id: OTHER_DEVICE_ID, version_name: build, version_build: build })))
      expect(fetchMock).toHaveBeenCalledTimes(1 + rewritten.length)
    })

    it('leaves the listed overridden devices of a v6 fill to the worker', async () => {
      const overridden = '00000000-0000-4000-8000-0000000000AB'
      const fill = builtinFill({ v: 6, ttl: 60, xd: [snippetDeviceHash(APP_ID, overridden)] })
      const fetchMock = builtinWorker(fill)
      installFetch(fetchMock)
      await snippet.fetch(buildRequest('/updates', storeBinary()))
      const answered = await snippet.fetch(buildRequest('/updates', storeBinary({ device_id: OTHER_DEVICE_ID })))
      expect(answered.headers.get('X-Capgo-Edge')).toBe('answer')
      // Any case: the worker hashes lowercased device ids.
      await snippet.fetch(buildRequest('/updates', storeBinary({ device_id: overridden })))
      await snippet.fetch(buildRequest('/updates', storeBinary({ device_id: overridden.toLowerCase() })))
      expect(fetchMock).toHaveBeenCalledTimes(3)
    })

    it('applies the v6 list to up-to-date answers too', async () => {
      const fill = fillHeader({ v: 6, ttl: 60, e: 'updates', n: '1.2.3', k: null, cs: true, xd: [snippetDeviceHash(APP_ID, OTHER_DEVICE_ID)] })
      const fetchMock = vi.fn(async () => noNewWithFill(fill))
      installFetch(fetchMock)
      await snippet.fetch(buildRequest('/updates', updatesBody()))
      const answered = await snippet.fetch(buildRequest('/updates', updatesBody({ device_id: '00000000-0000-4000-8000-000000000003' })))
      expect(answered.headers.get('X-Capgo-Edge')).toBe('answer')
      await snippet.fetch(buildRequest('/updates', updatesBody({ device_id: OTHER_DEVICE_ID })))
      expect(fetchMock).toHaveBeenCalledTimes(2)
    })

    it('ignores malformed v6 fills', async () => {
      for (const fill of [
        builtinFill({ v: 6 }),
        builtinFill({ v: 6, xd: 'abcd1234' }),
        builtinFill({ v: 6, xd: ['ABCD1234'] }),
        builtinFill({ v: 6, xd: Array.from({ length: 65 }, () => 'abcd1234') }),
        builtinFill({ v: 6, xd: [], kv: true }),
        builtinFill({ xd: [] }),
        fillHeader({ v: 2, e: 'updates', n: '1.2.3', k: null, cs: true, xd: [] }),
      ]) {
        cache = buildCache()
        vi.stubGlobal('caches', { default: cache })
        const fetchMock = builtinWorker(fill)
        installFetch(fetchMock)
        await snippet.fetch(buildRequest('/updates', storeBinary()))
        await snippet.fetch(buildRequest('/updates', storeBinary({ device_id: OTHER_DEVICE_ID })))
        expect(fetchMock).toHaveBeenCalledTimes(2)
      }
    })

    it('ignores malformed builtin fills', async () => {
      for (const fill of [
        builtinFill({ n: '1.2.3' }),
        builtinFill({ b: undefined }),
        builtinFill({ b: { prod: true, dev: 'no', device: true, emulator: false } }),
        builtinFill({ kv: true }),
        fillHeader({ v: 2, e: 'updates', n: 'builtin', k: null, cs: false, b: RULE }),
      ]) {
        cache = buildCache()
        vi.stubGlobal('caches', { default: cache })
        const fetchMock = builtinWorker(fill)
        installFetch(fetchMock)
        await snippet.fetch(buildRequest('/updates', storeBinary()))
        await snippet.fetch(buildRequest('/updates', storeBinary({ device_id: OTHER_DEVICE_ID })))
        expect(fetchMock).toHaveBeenCalledTimes(2)
      }
    })
  })

  describe('auto-update strategy blocks', () => {
    const OLD_NATIVE = '0.9.317-native.0.0.5'
    const BLOCKED_BODY = { error: 'disable_auto_update_to_metadata', message: 'Cannot upgrade version, min update version > current version', major: true, version: '1.2.3', old: OLD_NATIVE, kind: 'blocked' }
    const RULE = { a: 'disableAutoUpdateMetadata', vb: OLD_NATIVE, pv: '7.40.0', ob: false }
    const blockedFill = (fill: Record<string, unknown> = {}) => fillHeader({ v: 7, e: 'updates', n: '1.2.3', k: null, cs: true, bl: RULE, ...fill })
    /** The channel's up-to-date answer, with its auto-update strategy flag. */
    const strategyFill = (fill: Record<string, unknown> = {}) => fillHeader({ e: 'updates', n: '1.2.3', k: null, cs: true, sb: true, ...fill })
    /** A device on an older bundle and store build than the channel's bundle requires. */
    const oldNative = (overrides: Record<string, unknown> = {}) => updatesBody({ version_name: '1.2.0', version_build: OLD_NATIVE, ...overrides })
    const sentBody = async (input: RequestInfo | URL, init: RequestInit | undefined) => (input instanceof Request ? await input.clone().json() : JSON.parse(new TextDecoder().decode(init?.body as ArrayBuffer))) as Record<string, any>
    /**
     * The worker: up to date (with its fill) on the channel's bundle 1.2.3,
     * else the metadata block, taught for the request's own values unless
     * `fill` gives another header.
     */
    const strategyWorker = (fill?: (body: Record<string, any>) => string, upToDateFill = strategyFill()) => vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = await sentBody(input, init)
      if (body.version_name === '1.2.3')
        return noNewWithFill(upToDateFill)
      const header = fill
        ? fill(body)
        : blockedFill({ bl: { ...RULE, vb: body.version_build, pv: body.plugin_version, ob: body.version_name === 'builtin' || body.version_name === body.version_build } })
      return new Response(JSON.stringify({ ...BLOCKED_BODY, old: body.version_build }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'X-Capgo-Edge-Fill': header },
      })
    })
    /** Up-to-date entry first (the channel's bundle is known here), then one blocked device teaches its entry. */
    async function learn(fetchMock: ReturnType<typeof strategyWorker>, body = oldNative()) {
      installFetch(fetchMock)
      await snippet.fetch(buildRequest('/updates', updatesBody({ device_id: '00000000-0000-4000-8000-000000000009' })))
      return snippet.fetch(buildRequest('/updates', body))
    }

    it('skips storing and reading v7 blocks under the 3-subrequest Business budget while serving up-to-date answers', async () => {
      const fetchMock = strategyWorker()
      const taught = await learn(fetchMock)
      expect(taught.headers.get('X-Capgo-Edge-Fill')).toBeNull()
      expect(await taught.json()).toEqual(BLOCKED_BODY)
      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect([...cache.store.keys()].filter(key => key.includes('/__internal__/edge-v4-blocked/'))).toEqual([])

      cache.match.mockClear()
      cache.put.mockClear()
      fetchMock.mockClear()
      const body = oldNative({ device_id: OTHER_DEVICE_ID })
      const answered = await snippet.fetch(buildRequest('/updates', body))
      expect(answered.headers.get('X-Capgo-Edge')).toBeNull()
      expect(await answered.json()).toEqual(BLOCKED_BODY)
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(cache.match).toHaveBeenCalledTimes(1)
      expect(cache.put).not.toHaveBeenCalled()
      expect(subrequests(cache, fetchMock)).toBeLessThanOrEqual(3)

      // The channel's up-to-date entry still serves directly within 3 subrequests.
      cache.match.mockClear()
      cache.put.mockClear()
      fetchMock.mockClear()
      const upToDate = await snippet.fetch(buildRequest('/updates', updatesBody({ device_id: OTHER_DEVICE_ID })))
      expect(upToDate.headers.get('X-Capgo-Edge')).toBe('answer')
      expect(await upToDate.json()).toEqual(NO_NEW_BODY)
      expect(fetchMock).not.toHaveBeenCalled()
      expect(cache.match).toHaveBeenCalledTimes(2)
    })

    it('stays within the 3-subrequest budget and skips blocked writes on Business', async () => {
      const fetchMock = strategyWorker()
      installFetch(fetchMock)
      await snippet.fetch(buildRequest('/updates', updatesBody({ device_id: '00000000-0000-4000-8000-000000000009' })))
      cache.match.mockClear()
      cache.put.mockClear()
      cache.delete.mockClear()
      fetchMock.mockClear()
      await snippet.fetch(buildRequest('/updates', oldNative()))
      // App entry (1) + worker fetch (2); blocked write skipped so Business never wastes a subrequest.
      expect(subrequests(cache, fetchMock)).toBeLessThanOrEqual(3)
      expect(cache.put).not.toHaveBeenCalled()
    })

    it('skips blocked reads for devices it would not answer under 3 subrequests', async () => {
      const blockedReads = () => cache.match.mock.calls.map(([key]) => String(key)).filter(key => key.includes('/__internal__/edge-v4-blocked/'))
      const sampledOut = (() => {
        for (let i = 100; ; i++) {
          const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
          if (updatesEdgeCacheBucket(APP_ID, id) >= 5000)
            return id
        }
      })()
      const providerAsn = PROVIDER_INFRA_ASNS[0]
      const cases: { upToDate: string, body: Record<string, unknown>, asn?: number }[] = [
        // No auto-update strategy on the channel: no v7 answer can exist.
        { upToDate: strategyFill({ sb: undefined }), body: oldNative({ device_id: OTHER_DEVICE_ID }) },
        // Outside the answered share.
        { upToDate: strategyFill({ bps: 5000 }), body: oldNative({ device_id: sampledOut }) },
        // A provider network the app blocks.
        { upToDate: strategyFill({ v: 3, pa: [providerAsn] }), body: oldNative({ device_id: OTHER_DEVICE_ID }), asn: providerAsn },
        // A plugin the legacy channel_self store keeps on the worker.
        { upToDate: strategyFill(), body: oldNative({ device_id: OTHER_DEVICE_ID, plugin_version: '5.8.12' }) },
        // Another encryption key: the worker answers key_id_mismatch first.
        { upToDate: strategyFill({ k: 'bundle-key' }), body: oldNative({ device_id: OTHER_DEVICE_ID, key_id: 'other-key' }) },
      ]
      for (const { upToDate, body, asn } of cases) {
        cache = buildCache()
        vi.stubGlobal('caches', { default: cache })
        const fetchMock = strategyWorker(undefined, upToDate)
        installFetch(fetchMock)
        await snippet.fetch(buildRequest('/updates', updatesBody({ device_id: '00000000-0000-4000-8000-000000000009' })))
        cache.match.mockClear()
        await snippet.fetch(buildRequest('/updates', body, {}, { asn }))
        expect(blockedReads(), JSON.stringify(body)).toEqual([])
        expect(fetchMock).toHaveBeenCalledTimes(2)
      }
    })

    it('ignores a malformed strategy flag', async () => {
      for (const upToDate of [strategyFill({ sb: 1 }), strategyFill({ sb: false })]) {
        cache = buildCache()
        vi.stubGlobal('caches', { default: cache })
        const fetchMock = strategyWorker(undefined, upToDate)
        installFetch(fetchMock)
        await snippet.fetch(buildRequest('/updates', updatesBody({ device_id: '00000000-0000-4000-8000-000000000009' })))
        await snippet.fetch(buildRequest('/updates', updatesBody({ device_id: OTHER_DEVICE_ID })))
        expect(fetchMock, upToDate).toHaveBeenCalledTimes(2)
      }
    })

    it('sends every other native version, plugin version and bundle to the worker', async () => {
      const fetchMock = strategyWorker()
      await learn(fetchMock)
      const forwarded = [
        oldNative({ version_build: '0.9.316-native.0.0.5' }),
        oldNative({ plugin_version: '7.41.0' }),
        // A store binary may get another bundle package (zip_from_builtin).
        oldNative({ version_name: OLD_NATIVE }),
        // Builds the parser reformats key nothing.
        oldNative({ version_build: '0.9' }),
        oldNative({ platform: 'android' }),
        oldNative({ defaultChannel: 'beta' }),
        oldNative({ is_prod: 'yes' }),
      ]
      for (const body of forwarded)
        await snippet.fetch(buildRequest('/updates', { ...body, device_id: OTHER_DEVICE_ID }))
      expect(fetchMock).toHaveBeenCalledTimes(2 + forwarded.length)
      // Browser callers keep the worker's CORS answer.
      await snippet.fetch(buildRequest('/updates', oldNative({ device_id: OTHER_DEVICE_ID }), { Origin: 'https://example.com' }))
      expect(fetchMock).toHaveBeenCalledTimes(3 + forwarded.length)
    })

    it('reads no block without the channel\'s up-to-date entry here', async () => {
      const fetchMock = strategyWorker()
      installFetch(fetchMock)
      await snippet.fetch(buildRequest('/updates', oldNative()))
      cache.match.mockClear()
      await snippet.fetch(buildRequest('/updates', oldNative({ device_id: OTHER_DEVICE_ID })))
      expect(fetchMock).toHaveBeenCalledTimes(2)
      // No blocked entry read for a device the snippet cannot place.
      expect(cache.match.mock.calls.map(([key]) => String(key)).filter(key => key.includes('/__internal__/edge-v4-blocked/'))).toEqual([])
    })

    it('stores a block only for the values it was taught for', async () => {
      // The worker saw another build (the parser reformatted it): nothing to key it on.
      const fetchMock = strategyWorker(() => blockedFill({ bl: { ...RULE, vb: '0.9.316-native.0.0.5' } }))
      await learn(fetchMock)
      await snippet.fetch(buildRequest('/updates', oldNative({ device_id: OTHER_DEVICE_ID })))
      expect(fetchMock).toHaveBeenCalledTimes(3)
      expect([...cache.store.keys()].some(key => key.includes('/__internal__/edge-v4-blocked/'))).toBe(false)
    })

    it('leaves the listed overridden devices to the worker and skips v7 storage under 3 subrequests', async () => {
      const overridden = '00000000-0000-4000-8000-0000000000AB'
      const fetchMock = strategyWorker(body => blockedFill({ ttl: 60, xd: [snippetDeviceHash(APP_ID, overridden)], bl: { ...RULE, vb: body.version_build } }))
      await learn(fetchMock)
      const answered = await snippet.fetch(buildRequest('/updates', oldNative({ device_id: OTHER_DEVICE_ID })))
      expect(answered.headers.get('X-Capgo-Edge')).toBeNull()
      await snippet.fetch(buildRequest('/updates', oldNative({ device_id: overridden })))
      expect(fetchMock).toHaveBeenCalledTimes(4)
      expect([...cache.store.keys()].filter(key => key.includes('/__internal__/edge-v4-blocked/'))).toEqual([])
    })

    it('ignores malformed v7 fills', async () => {
      for (const fill of [
        blockedFill({ bl: undefined }),
        blockedFill({ bl: { ...RULE, a: 'noNew' } }),
        blockedFill({ bl: { ...RULE, vb: '0.9' } }),
        blockedFill({ bl: { ...RULE, pv: '7.40.0-beta.1' } }),
        blockedFill({ bl: { ...RULE, ob: 'no' } }),
        blockedFill({ b: { prod: true, dev: true, device: true, emulator: true } }),
        blockedFill({ kv: true }),
        blockedFill({ n: 'builtin' }),
        blockedFill({ v: 6, xd: [] }),
        fillHeader({ v: 2, e: 'updates', n: '1.2.3', k: null, cs: true, bl: RULE }),
      ]) {
        cache = buildCache()
        vi.stubGlobal('caches', { default: cache })
        const fetchMock = strategyWorker(() => fill)
        await learn(fetchMock)
        await snippet.fetch(buildRequest('/updates', oldNative({ device_id: OTHER_DEVICE_ID })))
        expect(fetchMock, fill).toHaveBeenCalledTimes(3)
      }
    })
  })
})

describe('cloudflare snippet invalid native versions', () => {
  let cache: Cache
  const INVALID = 'yoslock_6.3_2025_09_19-1-signed_debug'
  const SEMVER_ERROR = { error: 'semver_error', message: `Native version: ${INVALID} doesn't follow semver convention`, moreInfo: { version_build: INVALID } }
  const TAGS = 'capgo-updates-com.edge.app,capgo-snippet-edge-answers'
  const hint = (value: Record<string, unknown> = {}) => encodeURIComponent(JSON.stringify({ v: 1, ttl: 3600, tags: TAGS, ...value }))
  const semverError = (headers: Record<string, string> = { 'X-Capgo-Edge-Invalid': hint() }) => vi.fn(async () => new Response(JSON.stringify(SEMVER_ERROR), {
    status: 400,
    headers: { 'Content-Type': 'application/json', 'X-Worker-Source': 'plugin-test', ...headers },
  }))
  const invalidBody = (overrides: Record<string, unknown> = {}) => updatesBody({ version_name: 'builtin', version_build: INVALID, plugin_version: '5.8.12', ...overrides })

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    cache = buildCache()
    vi.stubGlobal('caches', { default: cache })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('repeats the worker semver_error 400 to the app devices that send the same native version', async () => {
    const fetchMock = semverError()
    installFetch(fetchMock)
    const first = await snippet.fetch(buildRequest('/updates', invalidBody()))
    expect(first.status).toBe(400)
    expect(first.headers.get('X-Capgo-Edge-Invalid')).toBeNull()
    expect(await first.json()).toEqual(SEMVER_ERROR)
    expect(subrequests(cache, fetchMock)).toBeLessThanOrEqual(3)
    const stored = [...cache.store.entries()].find(([key]) => key.includes('/:invalid/'))!
    expect(stored[0]).toContain(`/edge-v4/com.edge.app/updates/POST/:invalid/v${encodeURIComponent(INVALID)}`)
    expect(stored[1].headers.get('Cache-Tag')).toBe(TAGS)
    expect(stored[1].headers.get('Cache-Control')).toBe('public, max-age=3600')

    cache.match.mockClear()
    cache.put.mockClear()
    // Any device, channel or platform of the app: the parser refuses before reading them.
    for (const body of [invalidBody({ device_id: OTHER_DEVICE_ID }), invalidBody({ device_id: OTHER_DEVICE_ID, platform: 'android', defaultChannel: 'x'.repeat(200) })]) {
      const repeated = await snippet.fetch(buildRequest('/updates', body))
      expect(repeated.status).toBe(400)
      expect(await repeated.json()).toEqual(SEMVER_ERROR)
      expect(repeated.headers.get('X-Worker-Source')).toBe('plugin-test')
      expect(repeated.headers.get('X-Edge-Kind')).toBeNull()
    }
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(cache.match).toHaveBeenCalledTimes(2)
    expect(cache.put).not.toHaveBeenCalled()

    // Another version, or another app, is the worker's.
    await snippet.fetch(buildRequest('/updates', invalidBody({ version_build: '1.0.0.32' })))
    await snippet.fetch(buildRequest('/updates', invalidBody({ app_id: 'com.other.app' })))
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('stores nothing without a valid worker hint', async () => {
    const withoutValidHint: Record<string, string>[] = [{}, { 'X-Capgo-Edge-Invalid': hint({ v: 2 }) }, { 'X-Capgo-Edge-Invalid': hint({ ttl: 0 }) }, { 'X-Capgo-Edge-Invalid': hint({ ttl: 7200 }) }, { 'X-Capgo-Edge-Invalid': hint({ tags: undefined }) }, { 'X-Capgo-Edge-Invalid': 'not-json' }]
    for (const headers of withoutValidHint) {
      cache = buildCache()
      vi.stubGlobal('caches', { default: cache })
      const fetchMock = semverError(headers)
      installFetch(fetchMock)
      const first = await snippet.fetch(buildRequest('/updates', invalidBody()))
      expect(first.headers.get('X-Capgo-Edge-Invalid')).toBeNull()
      await snippet.fetch(buildRequest('/updates', invalidBody({ device_id: OTHER_DEVICE_ID })))
      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(cache.put).not.toHaveBeenCalled()
    }
  })

  it('learns only the 400 at a native version key, and only for /updates with a device', async () => {
    // A version the snippet cannot vouch for but the worker accepts: its answer and fill are not kept.
    const accepted = vi.fn(async () => noNewWithFill())
    installFetch(accepted)
    await snippet.fetch(buildRequest('/updates', updatesBody({ version_build: ' 1.2.3' })))
    await snippet.fetch(buildRequest('/updates', updatesBody({ device_id: OTHER_DEVICE_ID, version_build: ' 1.2.3' })))
    expect(accepted).toHaveBeenCalledTimes(2)
    expect(cache.put).not.toHaveBeenCalled()

    const fetchMock = semverError()
    installFetch(fetchMock)
    // A 400 with a hint on another path, or without a device id (missing_device_id comes first).
    for (const [path, body] of [['/updates/', invalidBody()], ['/updates', invalidBody({ device_id: undefined })], ['/updates', invalidBody({ device_id: '' })]] as const) {
      await snippet.fetch(buildRequest(path, body))
      await snippet.fetch(buildRequest(path, body))
    }
    expect(fetchMock).toHaveBeenCalledTimes(6)
    expect([...cache.store.keys()].some(key => key.includes('/:invalid/'))).toBe(false)
  })

  it('keeps the native version key apart from platform and channel keys, and browser callers on the worker', async () => {
    const fetchMock = semverError()
    installFetch(fetchMock)
    await snippet.fetch(buildRequest('/updates', invalidBody({ version_build: 'x' })))
    // A platform/channel pair spelling the same path never reads the stored 400.
    const crafted = vi.fn(async () => noNewWithFill())
    installFetch(crafted)
    const answer = await snippet.fetch(buildRequest('/updates', updatesBody({ platform: 'invalid', defaultChannel: 'x' })))
    expect(answer.status).toBe(200)
    expect(crafted).toHaveBeenCalledTimes(1)
    // Origin: the worker's CORS answer, never the stored one.
    await snippet.fetch(buildRequest('/updates', invalidBody({ version_build: 'x', device_id: OTHER_DEVICE_ID }), { Origin: 'https://example.com' }))
    expect(crafted).toHaveBeenCalledTimes(2)
  })

  it('never lets a dot segment version or channel share another entry', async () => {
    const fetchMock = semverError()
    installFetch(fetchMock)
    for (const version_build of ['..', '.'])
      await snippet.fetch(buildRequest('/updates', invalidBody({ version_build })))
    const crafted = vi.fn(async () => noNewWithFill())
    installFetch(crafted)
    for (const defaultChannel of ['..', '.']) {
      const answer = await snippet.fetch(buildRequest('/updates', updatesBody({ defaultChannel })))
      expect(answer.status, defaultChannel).toBe(200)
    }
    // Nor does a `.` channel read the fill learned for the empty channel.
    await snippet.fetch(buildRequest('/updates', updatesBody({ defaultChannel: '' })))
    await snippet.fetch(buildRequest('/updates', updatesBody({ device_id: OTHER_DEVICE_ID, defaultChannel: '.' })))
    expect(crafted).toHaveBeenCalledTimes(4)
    // The 400s of `..` and `.` stay apart and are still repeated.
    installFetch(fetchMock)
    for (const version_build of ['..', '.']) {
      const repeated = await snippet.fetch(buildRequest('/updates', invalidBody({ version_build, device_id: OTHER_DEVICE_ID })))
      expect(repeated.status).toBe(400)
    }
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('leaves versions it cannot key on to the worker', async () => {
    const fetchMock = semverError()
    installFetch(fetchMock)
    for (const version_build of ['\ud800', 'a\udfff']) {
      const response = await snippet.fetch(buildRequest('/updates', invalidBody({ version_build })))
      expect(response.status).toBe(400)
    }
    // A lone surrogate in a keyed channel is no edge entry either.
    const response = await snippet.fetch(buildRequest('/updates', updatesBody({ defaultChannel: '\ud800' })))
    expect(response.status).toBe(400)
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(cache.put).not.toHaveBeenCalled()
  })

  it('passes upstream 5xx through without storing a 400 invalid-version hint', async () => {
    const failing = vi.fn(async () => new Response('upstream error', { status: 502 }))
    installFetch(failing)
    const response = await snippet.fetch(buildRequest('/updates', invalidBody()))
    expect(response.status).toBe(502)
    expect(subrequests(cache, failing)).toBeLessThanOrEqual(3)
    expect([...cache.store.keys()].some(key => key.includes('/:invalid/'))).toBe(false)
  })
})

function onPremRequest(body: Record<string, unknown>) {
  return buildRequest('/updates', body, {}, { host: 'api.capgo.app', colo: 'SFO' })
}

function onPremResponse(headers: Record<string, string> = { 'Cache-Control': 'public, max-age=60' }, body: Record<string, unknown> = {}) {
  return new Response(JSON.stringify({ error: 'on_premise_app', message: 'On-premise app detected', ...body }), { status: 429, headers })
}

function edgeCachePuts(cache: Cache) {
  return cache.put.mock.calls.map(([key]) => key instanceof Request ? key.url : String(key)).filter(key => key.includes('/__internal__/edge-v4/'))
}

describe('cloudflare snippet on-prem fallback', () => {
  let cache: Cache

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    cache = buildCache()
    vi.stubGlobal('caches', { default: cache })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('returns and caches on-prem from the single worker without a confirming fetch', async () => {
    const body = { app_id: 'com.external.app' }
    const fetchMock = vi.fn(async (input: string | URL | Request, _init?: RequestInit) => {
      const target = new URL(input instanceof Request ? input.url : String(input))
      if (target.origin === 'https://api.capgo.app')
        return onPremResponse()
      throw new Error(`Unexpected fetch target ${target.href}`)
    })
    installFetch(fetchMock)

    const response = await snippet.fetch(onPremRequest(body))

    expect(response.status).toBe(429)
    expect(response.headers.get('X-Onprem-Cached')).toBe('false')
    expect(response.headers.get('X-Onprem-App-Id')).toBe('com.external.app')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const forwarded = fetchMock.mock.calls[0][0] as Request
    expect(forwarded.url).toBe('https://api.capgo.app/updates')
    await expect(forwarded.clone().json()).resolves.toEqual(body)
    expect(edgeCachePuts(cache).length).toBeGreaterThan(0)
  })

  it.each([
    ['on-prem', { error: 'on_premise_app' }],
    ['plan-upgrade', { error: 'need_plan_upgrade' }],
    ['stats on-prem', { isOnprem: true }],
  ])('never learns a KV-sourced %s answer for the DB/control cohort', async (_kind, responseBody) => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(responseBody), {
      status: 429,
      headers: { 'X-Plugin-State': 'kv', 'Cache-Control': 'public, max-age=60' },
    }))
    installFetch( fetchMock)
    const body = { app_id: 'com.example.canary' }
    const first = await snippet.fetch(onPremRequest(body))
    expect(first.status).toBe(429)
    expect(await first.json()).toEqual(responseBody)
    expect(edgeCachePuts(cache)).toEqual([])
    const control = await snippet.fetch(onPremRequest(body))
    expect(await control.json()).toEqual(responseBody)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(edgeCachePuts(cache)).toEqual([])
  })

  it.each([
    ['on-prem', { error: 'on_premise_app' }, 'public, max-age=3600'],
    ['plan-upgrade', { error: 'need_plan_upgrade' }, 'public, max-age=60'],
  ])('learns a KV-sourced %s answer with its full Cache-Control TTL once the worker marks KV authoritative', async (_kind, responseBody, cacheControl) => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(responseBody), {
      status: 429,
      headers: { 'X-Plugin-State': 'kv', 'X-Plugin-State-Shared': '1', 'Cache-Control': cacheControl },
    }))
    installFetch(fetchMock)
    const first = await snippet.fetch(onPremRequest({ app_id: 'com.example.shared' }))
    expect(first.status).toBe(429)
    expect(edgeCachePuts(cache).length).toBeGreaterThan(0)
    // A snapshot publication purges the plugin-state tag initially and the :snippet companion on follow-ups.
    const tags = [...cache.store.values()].map(response => response.headers.get('Cache-Tag') ?? '')
    expect(tags.some(tag => tag.split(',').includes('capgo-plugin-state-com.example.shared'))).toBe(true)
    expect(tags.some(tag => tag.split(',').includes('capgo-plugin-state-com.example.shared:snippet'))).toBe(true)
    // Shared authoritative KV answers honor the worker's Cache-Control TTL rather than clamping to 30 s.
    const ttls = [...cache.store.values()].map(response => response.headers.get('Cache-Control') ?? '')
    expect(ttls).toContain(cacheControl)
  })

  it.each([
    ['on_premise_app', 'app-onprem-v2'],
    ['need_plan_upgrade', 'app-plan-v2'],
  ])('drops a late database-backed %s answer on the queued app re-purge', async (error, prefix) => {
    const appId = 'com.example.late'
    const purge = (tag: string) => {
      for (const [key, response] of cache.store) {
        if ((response.headers.get('Cache-Tag') ?? '').split(',').includes(tag))
          cache.store.delete(key)
      }
    }
    const fetchMock = vi.fn(async () => Response.json(NO_NEW_BODY))
    // The payment purge runs while a pre-payment answer is still in flight.
    fetchMock.mockImplementationOnce(async () => {
      purge(`${prefix}:${appId}`)
      return Response.json({ error }, { status: 429, headers: { 'Cache-Control': 'public, max-age=3600' } })
    })
    installFetch(fetchMock)
    expect((await snippet.fetch(onPremRequest({ app_id: appId }))).status).toBe(429)
    expect((await snippet.fetch(onPremRequest({ app_id: appId }))).status).toBe(429)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    purge(updatesCacheTagForScope(appId, 'app'))
    expect((await snippet.fetch(onPremRequest({ app_id: appId }))).status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('passes upstream 5xx through without caching', async () => {
    const fetchMock = vi.fn(async () => new Response('upstream error', { status: 502 }))
    installFetch(fetchMock)

    const response = await snippet.fetch(onPremRequest({ app_id: 'com.external.app' }))

    expect(response.status).toBe(502)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(edgeCachePuts(cache)).toEqual([])
  })

  it('passes cloud responses through after a single worker fetch', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ status: 'ok' }), { status: 200 }))
    installFetch( fetchMock)

    const response = await snippet.fetch(onPremRequest({ app_id: 'com.cloud.valid' }))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ status: 'ok' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(edgeCachePuts(cache)).toEqual([])
  })

  it('retains Retry-After on cached on-prem responses and skips the worker', async () => {
    const resetAt = Date.now() + 3_600_000
    const fetchMock = vi.fn(async () => onPremResponse({
      'Cache-Control': 'public, max-age=3600',
      'Retry-After': '3600',
      'X-RateLimit-Reset': String(Math.ceil(resetAt / 1000)),
    }, { moreInfo: { rateLimitResetAt: resetAt, retryAfterSeconds: 3600 } }))
    installFetch( fetchMock)

    const body = { app_id: 'com.external.app' }
    const first = await snippet.fetch(onPremRequest(body))
    expect(first.status).toBe(429)
    expect(first.headers.get('Retry-After')).toBe('3600')
    expect(first.headers.get('X-RateLimit-Reset')).toBe(String(Math.ceil(resetAt / 1000)))
    expect(edgeCachePuts(cache)).toHaveLength(1)

    const second = await snippet.fetch(onPremRequest(body))
    expect(second.status).toBe(429)
    const retryAfter = Number.parseInt(second.headers.get('Retry-After') || '0', 10)
    expect(retryAfter).toBeGreaterThan(3500)
    expect(second.headers.get('X-RateLimit-Reset')).toBe(String(Math.ceil(resetAt / 1000)))
    expect(second.headers.get('Cache-Control')).toBe(`public, max-age=${retryAfter}`)
    const secondBody = await second.json() as { moreInfo?: { retryAfterSeconds?: number } }
    expect(secondBody.moreInfo?.retryAfterSeconds).toBe(retryAfter)
    // Second request must be served from edge cache — no extra worker fetch.
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('keeps api.capgo.app entries under plugin.capgo.app, where the Cache API keeps them', async () => {
    const fetchMock = vi.fn(async () => onPremResponse({ 'Cache-Control': 'public, max-age=3600' }))
    installFetch(fetchMock)
    const body = { app_id: 'com.external.app', platform: 'android' }
    expect((await snippet.fetch(onPremRequest(body))).status).toBe(429)
    expect(edgeCachePuts(cache)).toEqual([`https://plugin.capgo.app/__internal__/edge-v4/com.external.app/updates/POST/android/`])
    // All hosts reach the same workers: the stored answer serves any of them.
    for (const host of ['api.capgo.app', 'plugin.capgo.app', 'plugin.eu.capgo.app', 'updater.capgo.com.cn', 'api.capgo.com.cn'])
      expect((await snippet.fetch(buildRequest('/updates', body, {}, { host, colo: 'SFO' }))).headers.get('X-Onprem-Cached')).toBe('true')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('stores China host (updater.capgo.com.cn / api.capgo.com.cn) entries under plugin.capgo.app and shares edge answers + IP limits', async () => {
    const fetchMock = vi.fn(async () => noNewWithFill())
    installFetch(fetchMock)

    const first = await snippet.fetch(buildRequest('/updates', updatesBody(), {}, { host: 'updater.capgo.com.cn', colo: 'HKG' }))
    expect(first.status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(edgeCachePuts(cache)).toEqual([
      `https://plugin.capgo.app/__internal__/edge-v4/${encodeURIComponent(APP_ID)}/updates/POST/ios/production`,
    ])

    for (const host of ['updater.capgo.com.cn', 'api.capgo.com.cn', 'plugin.capgo.app', 'api.capgo.app']) {
      const hit = await snippet.fetch(buildRequest('/updates', updatesBody({ device_id: OTHER_DEVICE_ID }), {}, { host, colo: 'HKG' }))
      expect(hit.status).toBe(200)
      expect(hit.headers.get('X-Capgo-Edge')).toBe('answer')
      expect(await hit.json()).toEqual(NO_NEW_BODY)
    }
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // IP limit learned on api.capgo.com.cn is shared with plugin.capgo.app and updater.capgo.com.cn.
    const resetAt = Math.floor(Date.now() / 1000) + 600
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ error: 'on_premise_app' }), {
      status: 429,
      headers: { 'Cache-Control': 'private, no-store', 'X-Capgo-Edge-Ip-Limit': String(resetAt) },
    }))
    await snippet.fetch(buildRequest('/updates', updatesBody({ version_name: '0.0.1' }), {}, { host: 'api.capgo.com.cn', colo: 'HKG' }))
    expect([...cache.store.keys()].some(key => key === 'https://plugin.capgo.app/__internal__/edge-ip-limit-v1/203.0.113.7')).toBe(true)

    const limitedOnCn = await snippet.fetch(buildRequest('/updates', updatesBody({ device_id: OTHER_DEVICE_ID }), {}, { host: 'updater.capgo.com.cn', colo: 'HKG' }))
    expect(limitedOnCn.status).toBe(429)
    expect(limitedOnCn.headers.get('X-Capgo-Edge')).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('learns an on-prem app from its batch /stats and answers both shapes from the edge', async () => {
    vi.setSystemTime(LEARN_TIME)
    const event = statsEvent({ app_id: 'com.external.app', action: 'set' })
    const batch = [event, { ...event, action: 'download_fail' }]
    const results = batch.map((_, index) => ({ status: 'error', error: 'on_premise_app', message: 'On-premise app detected', index }))
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ status: 'ok', results }), {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600' },
    }))
    installFetch(fetchMock)
    const first = await snippet.fetch(buildRequest('/stats', batch))
    expect(first.status).toBe(200)
    expect(await first.json()).toEqual({ status: 'ok', results })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(edgeCachePuts(cache)).toHaveLength(1)

    // Installs and failures too: the app's /stats never reach the worker again.
    const longer = [...batch, event]
    const repeated = await snippet.fetch(buildRequest('/stats', longer, {}, { host: 'api.capgo.app' }))
    expect(repeated.status).toBe(200)
    expect(repeated.headers.get('X-Onprem-Cached')).toBe('true')
    expect(repeated.headers.get('X-Onprem-App-Id')).toBe(event.app_id)
    expect(repeated.headers.get('X-Onprem-Count')).toBe(String(longer.length))
    expect(repeated.headers.get('Retry-After')).toBeNull()
    expect(await repeated.json()).toEqual({ status: 'ok', results: longer.map((_, index) => ({ status: 'error', error: 'on_premise_app', message: 'On-premise app detected', index })) })
    const single = await snippet.fetch(buildRequest('/stats', event))
    expect(single.status).toBe(429)
    expect(Number(single.headers.get('Retry-After'))).toBeGreaterThan(3500)
    expect(await single.json()).toMatchObject({ error: 'on_premise_app', moreInfo: { retryAfterSeconds: expect.any(Number) } })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['without a cache lifetime', {}, [{ status: 'error', error: 'on_premise_app', index: 0 }]],
    ['with an event that is not on-prem', { 'Cache-Control': 'public, max-age=3600' }, [{ status: 'error', error: 'on_premise_app', index: 0 }, { status: 'ok', index: 1 }]],
  ])('does not learn a batch /stats answer %s', async (_, headers, results) => {
    vi.setSystemTime(LEARN_TIME)
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ status: 'ok', results }), { status: 200, headers }))
    installFetch(fetchMock)
    const batch = [statsEvent({ action: 'set' }), statsEvent({ action: 'set' })]
    await snippet.fetch(buildRequest('/stats', batch))
    await snippet.fetch(buildRequest('/stats', batch))
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(edgeCachePuts(cache)).toEqual([])
  })
})

describe('cloudflare snippet on a regional worker host', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.stubGlobal('caches', { default: buildCache() })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('forwards once to the request host and marks the forward so the rule skips it', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => noNewWithFill())
    installFetch(fetchMock)
    const response = await snippet.fetch(buildRequest('/updates', updatesBody(), {}, { host: 'plugin.eu.capgo.app', colo: 'SFO' }))
    expect(response.status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const forwarded = fetchMock.mock.calls[0]![0] as Request
    expect(new URL(forwarded.url).origin).toBe('https://plugin.eu.capgo.app')
    expect(forwarded.headers.get('x-capgo-snippet-forward')).toBe('1')
  })

  it('marks non-cacheable and cacheable pass-through requests with the forward header', async () => {
    const seen: Request[] = []
    vi.stubGlobal('fetch', async (input: string | URL | Request) => {
      seen.push(input as Request)
      return new Response('origin', { status: 200 })
    })
    const nonCacheable = new Request('https://plugin.eu.capgo.app/ok', { method: 'GET' })
    Object.defineProperty(nonCacheable, 'cf', { value: { colo: 'CDG', asn: 3215 } })
    expect(await (await snippet.fetch(nonCacheable)).text()).toBe('origin')
    expect(seen).toHaveLength(1)
    expect(seen[0].url).toBe(nonCacheable.url)
    expect(seen[0].headers.get('x-capgo-snippet-forward')).toBe('1')

    const cacheable = new Request('https://plugin.eu.capgo.app/channel_self?app_id=com.edge.app&device_id=x', { method: 'GET' })
    Object.defineProperty(cacheable, 'cf', { value: { colo: 'CDG', asn: 3215 } })
    expect(await (await snippet.fetch(cacheable)).text()).toBe('origin')
    expect(seen).toHaveLength(2)
    expect(seen[1].url).toBe(cacheable.url)
    expect(seen[1].headers.get('x-capgo-snippet-forward')).toBe('1')
  })
})

describe('cloudflare snippet /files on hosts without a files worker route', () => {
  const FILE_PATH = '/files/read/attachments/orgs/org-1/apps/com.edge.app/1.0.0/www%2Fmain.js?key=abc&device_id=dev-1&sg=grant%3D1'
  let cache: Cache
  let fetchMock: ReturnType<typeof vi.fn<(...args: any[]) => Promise<Response>>>

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    cache = buildCache()
    vi.stubGlobal('caches', { default: cache })
    fetchMock = vi.fn(async () => new Response('file', { status: 200 }))
    installFetch(fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  const sent = () => fetchMock.mock.calls[0][0] as Request

  it.each(['updates.example.com', 'updater.example.net', 'custom.example.org', 'capgo.app.example.org', 'notcapgo.app', 'updater.capgo.com.cn'])('sends %s file reads to a files-routed host unchanged', async (host) => {
    const response = await snippet.fetch(new Request(`https://${host}${FILE_PATH}`, { headers: { 'Range': 'bytes=0-9', 'Origin': 'https://localhost', 'cf-connecting-ip': '203.0.113.7' } }))
    expect(response.status).toBe(200)
    expect(sent().url).toBe(`https://plugin.eu.capgo.app${FILE_PATH}`)
    expect(sent().method).toBe('GET')
    expect(sent().headers.get('range')).toBe('bytes=0-9')
    expect(sent().headers.get('origin')).toBe('https://localhost')
    expect(sent().headers.get('x-capgo-snippet-forward')).toBe('1')
    expect(subrequests(cache, fetchMock)).toBe(1)
  })

  it('returns the files worker refusal as is', async () => {
    fetchMock.mockResolvedValue(new Response('{"error":"forbidden"}', { status: 403 }))
    const response = await snippet.fetch(new Request(`https://custom.example.org${FILE_PATH}`))
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: 'forbidden' })
  })

  it.each(['plugin.capgo.app', 'api.capgo.app', 'api.capgo.com.cn', 'plugin.na.capgo.app'])('keeps %s, which has its own files route', async (host) => {
    await snippet.fetch(new Request(`https://${host}${FILE_PATH}`))
    expect(sent().url).toBe(`https://${host}${FILE_PATH}`)
  })

  it.each(['/filesX', '/ok', '/latency', '/private/files/x'])('keeps the custom domain for %s', async (path) => {
    await snippet.fetch(new Request(`https://custom.example.org${path}`))
    expect(sent().url).toBe(`https://custom.example.org${path}`)
  })

  it.each(['custom.example.org', 'updater.capgo.com.cn', 'plugin.capgo.app'])('keeps %s for the plugin endpoints', async (host) => {
    vi.spyOn(Date, 'now').mockReturnValue(LEARN_TIME)
    for (const path of ['/updates', '/stats', '/channel_self', '/updates/manifest_size']) {
      fetchMock.mockClear()
      await snippet.fetch(buildRequest(path, path === '/stats' ? statsEvent() : updatesBody(), {}, { host }))
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(sent().url).toBe(`https://${host}${path}`)
    }
  })
})

describe('cloudflare snippet get channel answers', () => {
  let cache: Cache
  const channelSelfFill = fillHeader({ v: 8, e: 'channel_self', ks: 0 })

  function channelSelfBody(overrides: Record<string, unknown> = {}) {
    return { ...updatesBody(), version_os: '17.0', ...overrides }
  }

  function putRequest(body: unknown, method = 'PUT', options: { asn?: number } = {}) {
    const request = new Request('https://plugin.capgo.app/channel_self', {
      method,
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.7' },
      body: JSON.stringify(body),
    })
    Object.defineProperty(request, 'cf', { value: { colo: 'CDG', asn: options.asn ?? 3215 } })
    return request
  }

  function workerAnswer(body: Record<string, unknown>, fill: string | null = channelSelfFill) {
    const answer = body.channel
      ? { channel: body.channel, status: 'override', allowSet: true }
      : { channel: body.defaultChannel || 'production', status: 'default' }
    return new Response(JSON.stringify(answer), { status: 200, headers: { 'Content-Type': 'application/json', ...(fill ? { 'X-Capgo-Edge-Fill': fill } : {}) } })
  }

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    cache = buildCache()
    vi.stubGlobal('caches', { default: cache })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  async function learn(fill: string | null = channelSelfFill) {
    const fetchMock = vi.fn(async (input: Request | string, init?: RequestInit) => workerAnswer((input instanceof Request ? await input.clone().json() : JSON.parse(new TextDecoder().decode(init?.body as ArrayBuffer))) as Record<string, unknown>, fill))
    installFetch(fetchMock)
    const first = await snippet.fetch(putRequest(channelSelfBody()))
    expect(first.headers.get('X-Capgo-Edge-Fill')).toBeNull()
    expect(first.headers.get('X-Capgo-Edge-Stat')).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    return fetchMock
  }

  it('learns the v8 fill and answers every device the way the worker does, with its stat', async () => {
    const fetchMock = await learn()
    for (const body of [
      channelSelfBody({ device_id: OTHER_DEVICE_ID }),
      channelSelfBody({ device_id: OTHER_DEVICE_ID, channel: 'beta' }),
      channelSelfBody({ device_id: OTHER_DEVICE_ID, defaultChannel: undefined }),
      channelSelfBody({ device_id: OTHER_DEVICE_ID, defaultChannel: '', channel: '' }),
      channelSelfBody({ device_id: OTHER_DEVICE_ID, plugin_version: '5.34.0', version_build: '' }),
    ]) {
      cache.match.mockClear()
      const answer = await snippet.fetch(putRequest(body))
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(answer.headers.get('X-Capgo-Edge')).toBe('answer')
      expect(await answer.text()).toBe(await workerAnswer(body, null).text())
      expect(decodeSnippetEdgeStat(answer.headers.get('X-Capgo-Edge-Stat')!)).toEqual({ e: 'channel_self', b: JSON.stringify(body) })
      // One subrequest: the app entry.
      expect(cache.match).toHaveBeenCalledTimes(1)
    }
  })

  it('sends set, delete, older plugins and invalid bodies to the worker, and answers provider networks at the edge', async () => {
    const fetchMock = await learn(fillHeader({ v: 8, e: 'channel_self', ks: 0 }))
    const cases: Array<[Record<string, unknown>, string?, { asn?: number }?]> = [
      [channelSelfBody({ plugin_version: '7.33.9' })],
      [channelSelfBody({ plugin_version: '6.34.0-beta.1' })],
      [channelSelfBody({ plugin_version: '4.40.0' })],
      [channelSelfBody({ plugin_version: undefined })],
      [channelSelfBody({ version_build: 'not a version' })],
      [channelSelfBody({ platform: 'web' })],
      [channelSelfBody({ app_id: 'com.other.app' })],
      [channelSelfBody({ is_prod: 'yes' })],
      [channelSelfBody({ key_id: 'x'.repeat(21) })],
      [channelSelfBody(), 'POST'],
    ]
    for (const [body, method, options] of cases) {
      const before = fetchMock.mock.calls.length
      const response = await snippet.fetch(putRequest(body, method, options))
      expect(response.headers.get('X-Capgo-Edge')).toBeNull()
      expect(fetchMock.mock.calls.length).toBe(before + 1)
    }
    const beforeProvider = fetchMock.mock.calls.length
    const providerResponse = await snippet.fetch(putRequest(channelSelfBody(), 'PUT', { asn: 15169 }))
    expect(providerResponse.headers.get('X-Capgo-Edge')).toBe('answer')
    expect(fetchMock.mock.calls.length).toBe(beforeProvider)
  })

  it('never answers without a v8 fill: older fills and other endpoints are not stored', async () => {
    const fetchMock = await learn(fillHeader({ e: 'channel_self' }))
    await snippet.fetch(putRequest(channelSelfBody({ device_id: OTHER_DEVICE_ID })))
    expect(fetchMock).toHaveBeenCalledTimes(2)
    // A v8 fill on /updates is refused too.
    const updatesFetch = vi.fn(async () => noNewWithFill(fillHeader({ v: 8, e: 'updates', n: '1.2.3', k: null, cs: true })))
    installFetch(updatesFetch)
    await snippet.fetch(buildRequest('/updates', updatesBody()))
    await snippet.fetch(buildRequest('/updates', updatesBody({ device_id: OTHER_DEVICE_ID })))
    expect(updatesFetch).toHaveBeenCalledTimes(2)
  })
})

describe('cloudflare snippet response body buffering', () => {
  let cache: Cache

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(LEARN_TIME)
    cache = buildCache()
    vi.stubGlobal('caches', { default: cache })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  function spyResponseReads(response: Response) {
    const cloneSpy = vi.spyOn(response, 'clone')
    const jsonSpy = vi.spyOn(response, 'json')
    const textSpy = vi.spyOn(response, 'text')
    return { cloneSpy, jsonSpy, textSpy }
  }

  it('passes HTTP 200 /updates manifest responses through without cloning or parsing JSON', async () => {
    const manifestPayload = JSON.stringify({
      version: '2.0.0',
      url: 'https://files.capgo.app/bundle.zip',
      manifest: Array.from({ length: 5000 }, (_, i) => ({
        file_name: `assets/chunk-${i}.js`,
        file_hash: `hash-${String(i).padStart(6, '0')}`,
        download_url: `https://files.capgo.app/chunks/${i}.js`,
      })),
    })
    const upstream = new Response(manifestPayload, {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
    const { cloneSpy, jsonSpy, textSpy } = spyResponseReads(upstream)
    installFetch(vi.fn(async () => upstream))

    const response = await snippet.fetch(buildRequest('/updates', updatesBody()))
    expect(response).toBe(upstream)
    expect(cloneSpy).not.toHaveBeenCalled()
    expect(jsonSpy).not.toHaveBeenCalled()
    expect(textSpy).not.toHaveBeenCalled()
    expect(response.status).toBe(200)
    expect(await response.text()).toBe(manifestPayload)
  })

  it('buffers HTTP 200 /updates with X-Capgo-Edge-Fill at most once (and zero times on redundant fill)', async () => {
    const firstUpstream = noNewWithFill()
    const firstSpies = spyResponseReads(firstUpstream)
    const fetchMock = vi.fn(async () => firstUpstream)
    installFetch(fetchMock)

    const first = await snippet.fetch(buildRequest('/updates', updatesBody()))
    expect(first.headers.get('X-Capgo-Edge-Fill')).toBeNull()
    expect(firstSpies.cloneSpy).not.toHaveBeenCalled()
    expect(firstSpies.jsonSpy).not.toHaveBeenCalled()
    expect(firstSpies.textSpy).toHaveBeenCalledTimes(1)
    expect(await first.json()).toEqual(NO_NEW_BODY)

    // Follow-up from a device that hits the worker (different version_name) with the same fresh fill skips text() too.
    const secondUpstream = noNewWithFill()
    const secondSpies = spyResponseReads(secondUpstream)
    fetchMock.mockResolvedValueOnce(secondUpstream)

    const second = await snippet.fetch(buildRequest('/updates', updatesBody({ version_name: '1.2.2' })))
    expect(second.headers.get('X-Capgo-Edge-Fill')).toBeNull()
    expect(secondSpies.cloneSpy).not.toHaveBeenCalled()
    expect(secondSpies.jsonSpy).not.toHaveBeenCalled()
    expect(secondSpies.textSpy).not.toHaveBeenCalled()
    expect(await second.json()).toEqual(NO_NEW_BODY)
  })

  it('passes HTTP 200 /channel_self responses through without cloning, JSON parsing, or text buffering', async () => {
    const getUpstream = new Response(JSON.stringify([{ id: 1, name: 'production', public: true, allow_self_set: false }]), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
    const getSpies = spyResponseReads(getUpstream)
    installFetch(vi.fn(async () => getUpstream))

    const getReq = new Request(`https://plugin.capgo.app/channel_self?app_id=${APP_ID}&device_id=${DEVICE_ID}`, { method: 'GET' })
    Object.defineProperty(getReq, 'cf', { value: { colo: 'CDG', asn: 3215 } })
    const getRes = await snippet.fetch(getReq)
    expect(getRes).toBe(getUpstream)
    expect(getSpies.cloneSpy).not.toHaveBeenCalled()
    expect(getSpies.jsonSpy).not.toHaveBeenCalled()
    expect(getSpies.textSpy).not.toHaveBeenCalled()

    // PUT /channel_self with v8 X-Capgo-Edge-Fill learns the fill without cloning or buffering the body.
    const putBody = { ...updatesBody(), version_os: '17.0' }
    const putUpstream = new Response(JSON.stringify({ channel: 'production', status: 'default' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'X-Capgo-Edge-Fill': fillHeader({ v: 8, e: 'channel_self', ks: 0 }) },
    })
    const putSpies = spyResponseReads(putUpstream)
    const putFetch = vi.fn(async () => putUpstream)
    installFetch(putFetch)

    const makePutReq = (deviceId: string) => {
      const req = new Request('https://plugin.capgo.app/channel_self', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.7' },
        body: JSON.stringify({ ...putBody, device_id: deviceId }),
      })
      Object.defineProperty(req, 'cf', { value: { colo: 'CDG', asn: 3215 } })
      return req
    }

    const putRes = await snippet.fetch(makePutReq(DEVICE_ID))
    expect(putRes.headers.get('X-Capgo-Edge-Fill')).toBeNull()
    expect(putSpies.cloneSpy).not.toHaveBeenCalled()
    expect(putSpies.jsonSpy).not.toHaveBeenCalled()
    expect(putSpies.textSpy).not.toHaveBeenCalled()
    expect(await putRes.json()).toEqual({ channel: 'production', status: 'default' })

    const edgeRes = await snippet.fetch(makePutReq(OTHER_DEVICE_ID))
    expect(edgeRes.headers.get('X-Capgo-Edge')).toBe('answer')
    expect(putFetch).toHaveBeenCalledTimes(1)
  })

  it('still caches HTTP 429 on-prem/plan-upgrade and HTTP 200 /stats on-prem (single and batch)', async () => {
    // 1) HTTP 429 on-prem on /updates
    const onPremFetch = vi.fn(async () => new Response(JSON.stringify({ error: 'on_premise_app', message: 'On-premise app detected' }), {
      status: 429,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=300', 'Retry-After': '300' },
    }))
    installFetch(onPremFetch)
    const updatesReq = () => buildRequest('/updates', updatesBody({ app_id: 'com.onprem.updates' }))
    const firstOnPrem = await snippet.fetch(updatesReq())
    expect(firstOnPrem.status).toBe(429)
    expect(firstOnPrem.headers.get('X-Onprem-Cached')).toBe('false')
    const secondOnPrem = await snippet.fetch(updatesReq())
    expect(secondOnPrem.status).toBe(429)
    expect(secondOnPrem.headers.get('X-Onprem-Cached')).toBe('true')
    expect(onPremFetch).toHaveBeenCalledTimes(1)

    // 2) HTTP 429 plan-upgrade on /channel_self
    const planFetch = vi.fn(async () => new Response(JSON.stringify({ error: 'need_plan_upgrade', message: 'Upgrade required' }), {
      status: 429,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=180', 'Retry-After': '180' },
    }))
    installFetch(planFetch)
    const channelReq = () => buildRequest('/channel_self', { ...updatesBody({ app_id: 'com.plan.app' }), channel: 'beta' })
    const firstPlan = await snippet.fetch(channelReq())
    expect(firstPlan.status).toBe(429)
    expect(firstPlan.headers.get('X-Plan-Upgrade-Cached')).toBe('false')
    const secondPlan = await snippet.fetch(channelReq())
    expect(secondPlan.status).toBe(429)
    expect(secondPlan.headers.get('X-Plan-Upgrade-Cached')).toBe('true')
    expect(planFetch).toHaveBeenCalledTimes(1)

    // 3) HTTP 200 single-event /stats { isOnprem: true }
    const singleOnPremFetch = vi.fn(async () => new Response(JSON.stringify({ isOnprem: true, message: 'On-premise app detected' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=300', 'Retry-After': '300' },
    }))
    installFetch(singleOnPremFetch)
    const singleEvent = statsEvent({ app_id: 'com.single.onprem', action: 'set' })
    const firstSingle = await snippet.fetch(buildRequest('/stats', singleEvent))
    expect(firstSingle.status).toBe(200)
    expect(firstSingle.headers.get('X-Onprem-Cached')).toBe('false')
    const secondSingle = await snippet.fetch(buildRequest('/stats', singleEvent))
    expect(secondSingle.status).toBe(200)
    expect(secondSingle.headers.get('X-Onprem-Cached')).toBe('true')
    expect(await secondSingle.json()).toMatchObject({ isOnprem: true })
    expect(singleOnPremFetch).toHaveBeenCalledTimes(1)

    // 4) HTTP 200 batch /stats all on_premise_app
    const batchEvent = statsEvent({ app_id: 'com.batch.onprem', action: 'set' })
    const batch = [batchEvent, { ...batchEvent, action: 'download_fail' }]
    const batchOnPremFetch = vi.fn(async () => new Response(JSON.stringify({
      status: 'ok',
      results: batch.map((_, index) => ({ status: 'error', error: 'on_premise_app', message: 'On-premise app detected', index })),
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600' },
    }))
    installFetch(batchOnPremFetch)
    const firstBatch = await snippet.fetch(buildRequest('/stats', batch))
    expect(firstBatch.status).toBe(200)
    const secondBatch = await snippet.fetch(buildRequest('/stats', batch))
    expect(secondBatch.status).toBe(200)
    expect(secondBatch.headers.get('X-Onprem-Cached')).toBe('true')
    expect(batchOnPremFetch).toHaveBeenCalledTimes(1)
  })
})

describe('cloudflare snippet v9 positive-update offer & rollout caching', () => {
  let cache: Cache

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    cache = buildCache()
    vi.stubGlobal('caches', { default: cache })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  function offerFill(overrides: Record<string, unknown> = {}, ofOverrides: Record<string, unknown> = {}) {
    return fillHeader({
      v: 9,
      e: 'updates',
      n: '2.0.0',
      k: null,
      cs: true,
      ...overrides,
      of: {
        ver: '2.0.0',
        pkg: 'zip',
        key: null,
        prod: true,
        dev: false,
        device: true,
        emulator: false,
        chId: 9,
        chName: 'production',
        bps: 10000,
        ...ofOverrides,
      },
    })
  }

  function offerWorker(bodyPayload: Record<string, unknown> = { version: '2.0.0', url: 'https://cdn.example.com/2.0.0.zip', session_key: '', checksum: 'sum200' }, fill = offerFill(), headers: Record<string, string> = {}) {
    return vi.fn(async () => new Response(JSON.stringify(bodyPayload), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'X-Capgo-Edge-Fill': fill,
        ...headers,
      },
    }))
  }

  it('skips caching v9 positive offers under the 3-subrequest Business budget without reading upstream body, and still serves cached up-to-date entries', async () => {
    const upstreamPayload = {
      version: '2.0.0',
      url: 'https://cdn.example.com/2.0.0.zip',
      session_key: '',
      checksum: 'sum200',
      manifest: [{ file_name: 'index.html', file_hash: 'h1', download_url: 'https://cdn.example.com/files/h1' }],
    }
    const upstreamResponse = new Response(JSON.stringify(upstreamPayload), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Encoding': 'identity',
        'X-Capgo-Edge-Fill': offerFill(),
      },
    })
    const jsonSpy = vi.spyOn(upstreamResponse, 'json')
    const textSpy = vi.spyOn(upstreamResponse, 'text')
    const fetchMock = vi.fn(async () => upstreamResponse)
    installFetch(fetchMock)

    const outdatedReq = updatesBody({ version_name: '1.0.0', is_prod: true, is_emulator: false })
    const first = await snippet.fetch(buildRequest('/updates', outdatedReq))
    expect(first.status).toBe(200)
    expect(first.headers.get('X-Capgo-Edge-Fill')).toBeNull()
    expect(jsonSpy).not.toHaveBeenCalled()
    expect(textSpy).not.toHaveBeenCalled()
    expect(await first.json()).toEqual(upstreamPayload)
    expect(subrequests(cache, fetchMock)).toBeLessThanOrEqual(3)
    expect(cache.put).not.toHaveBeenCalled()

    // Offer requests pass through to the worker cleanly within 3 subrequests.
    const nextOfferFetch = offerWorker(upstreamPayload)
    installFetch(nextOfferFetch)
    cache.match.mockClear()
    cache.put.mockClear()
    const offerMiss = await snippet.fetch(buildRequest('/updates', { ...outdatedReq, device_id: OTHER_DEVICE_ID }))
    expect(offerMiss.status).toBe(200)
    expect(offerMiss.headers.get('X-Capgo-Edge')).toBeNull()
    expect(nextOfferFetch).toHaveBeenCalledTimes(1)
    expect(cache.put).not.toHaveBeenCalled()
    expect(subrequests(cache, nextOfferFetch)).toBeLessThanOrEqual(3)

    // Pre-existing v9 edgeKey entry still answers up-to-date requests within 3 subrequests
    // and safely bypasses offer reads without attempting a single-put offer self-heal.
    const edgeKey = `https://plugin.capgo.app/__internal__/edge-v4/${encodeURIComponent(APP_ID)}/updates/POST/ios/production`
    const preseededFill = JSON.parse(decodeURIComponent(offerFill()))
    await cache.put(edgeKey, new Response(JSON.stringify({ fill: { ...preseededFill, exp: Date.now() + 60_000 } }), {
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=60', 'X-Edge-Kind': 'answers' },
    }))
    cache.match.mockClear()
    cache.put.mockClear()
    nextOfferFetch.mockClear()
    const upToDateHit = await snippet.fetch(buildRequest('/updates', updatesBody({ device_id: OTHER_DEVICE_ID, version_name: '2.0.0' })))
    expect(upToDateHit.status).toBe(200)
    expect(upToDateHit.headers.get('X-Capgo-Edge')).toBe('answer')
    expect(await upToDateHit.json()).toEqual(NO_NEW_BODY)
    expect(decodeSnippetEdgeStat(upToDateHit.headers.get('X-Capgo-Edge-Stat')!)).toMatchObject({ e: 'updates', n: '2.0.0' })
    expect(nextOfferFetch).not.toHaveBeenCalled()
    expect(subrequests(cache, nextOfferFetch)).toBeLessThanOrEqual(3)

    cache.match.mockClear()
    cache.put.mockClear()
    const offerBypass = await snippet.fetch(buildRequest('/updates', { ...outdatedReq, device_id: OTHER_DEVICE_ID }))
    expect(offerBypass.status).toBe(200)
    expect(offerBypass.headers.get('X-Capgo-Edge')).toBeNull()
    expect(nextOfferFetch).toHaveBeenCalledTimes(1)
    expect(cache.put).not.toHaveBeenCalled()
    expect(subrequests(cache, nextOfferFetch)).toBeLessThanOrEqual(3)
  })

  it('keeps pre-existing v9 entries safe under the 3-subrequest Business budget for offer and up-to-date requests', async () => {
    const edgeKey = `https://plugin.capgo.app/__internal__/edge-v4/${encodeURIComponent(APP_ID)}/updates/POST/ios/production`
    const preseededFill = JSON.parse(decodeURIComponent(offerFill(
      { v: 9, pa: [...PROVIDER_INFRA_ASNS], k: 'k1', xd: [snippetDeviceHash(APP_ID, '00000000-0000-4000-8000-0000000000AB')] },
      { key: 'k1', prod: true, dev: false, device: true, emulator: false },
    )))
    await cache.put(edgeKey, new Response(JSON.stringify({ fill: { ...preseededFill, exp: Date.now() + 60_000 } }), {
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=60', 'X-Edge-Kind': 'answers' },
    }))
    const fetchMock = offerWorker()
    installFetch(fetchMock)

    // Matching offer bypasses edge safely within 3 subrequests (needs 4 to read offer body).
    const matching = updatesBody({ version_name: '1.0.0', version_build: '1.0.0', is_prod: true, is_emulator: false, key_id: 'k1' })
    const offerRes = await snippet.fetch(buildRequest('/updates', matching))
    expect(offerRes.headers.get('X-Capgo-Edge')).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(subrequests(cache, fetchMock)).toBeLessThanOrEqual(3)

    // Up-to-date device on the same pre-existing v9 entry still hits cleanly.
    const upToDateRes = await snippet.fetch(buildRequest('/updates', updatesBody({ device_id: OTHER_DEVICE_ID, version_name: '2.0.0', key_id: 'k1' })))
    expect(upToDateRes.headers.get('X-Capgo-Edge')).toBe('answer')
    expect(await upToDateRes.json()).toEqual(NO_NEW_BODY)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // Excluded / ASN / key_id mismatch / IP-limited up-to-date requests fall through to worker.
    const cases: Array<[string, Record<string, unknown>, { asn?: number }?]> = [
      ['key_id mismatch', updatesBody({ device_id: OTHER_DEVICE_ID, version_name: '2.0.0', key_id: 'other-key' })],
      ['excluded override device', updatesBody({ device_id: '00000000-0000-4000-8000-0000000000AB', version_name: '2.0.0', key_id: 'k1' })],
      ['provider infrastructure ASN', updatesBody({ device_id: OTHER_DEVICE_ID, version_name: '2.0.0', key_id: 'k1' }), { asn: 15169 }],
    ]
    let expectedCalls = 1
    for (const [label, payload, reqOpts] of cases) {
      const res = await snippet.fetch(buildRequest('/updates', payload, {}, reqOpts))
      expectedCalls++
      expect(res.headers.get('X-Capgo-Edge'), label).toBeNull()
      expect(fetchMock, label).toHaveBeenCalledTimes(expectedCalls)
    }

    await cache.put(`https://plugin.capgo.app/__internal__/edge-ip-limit-v1/${encodeURIComponent('203.0.113.7')}`, new Response('1', { headers: { 'Cache-Control': 'public, max-age=60' } }))
    const limited = await snippet.fetch(buildRequest('/updates', updatesBody({ device_id: OTHER_DEVICE_ID, version_name: '2.0.0', key_id: 'k1' })))
    expect(limited.headers.get('X-Capgo-Edge')).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(expectedCalls + 1)
  })

  it('rejects legacy of.ro/of.ob fills and never writes v9 offer entries under 3 subrequests', async () => {
    const edgeKey = `https://plugin.capgo.app/__internal__/edge-v4/${encodeURIComponent(APP_ID)}/updates/POST/ios/production`

    // Control: valid pre-seeded v9 fill passes isOfferRule and answers up-to-date requests at the edge.
    const validFill = JSON.parse(decodeURIComponent(offerFill()))
    cache = buildCache()
    vi.stubGlobal('caches', { default: cache })
    await cache.put(edgeKey, new Response(JSON.stringify({ fill: { ...validFill, exp: Date.now() + 60_000 } }), {
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=60', 'X-Edge-Kind': 'answers' },
    }))
    const controlWorker = offerWorker()
    installFetch(controlWorker)
    const control = await snippet.fetch(buildRequest('/updates', updatesBody({ version_name: '2.0.0' })))
    expect(control.headers.get('X-Capgo-Edge')).toBe('answer')
    expect(controlWorker).not.toHaveBeenCalled()

    // Legacy of.ro and of.ob fields must be rejected by isOfferRule even when pre-seeded at edgeKey.
    for (const badOf of [
      { ro: { rid: 'rollout-1', rvid: 201, rver: '2.1.0', pct: 5000, sel: false } },
      { ob: true },
    ]) {
      cache = buildCache()
      vi.stubGlobal('caches', { default: cache })
      const legacyFill = JSON.parse(decodeURIComponent(offerFill({}, badOf)))
      await cache.put(edgeKey, new Response(JSON.stringify({ fill: { ...legacyFill, exp: Date.now() + 60_000 } }), {
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=60', 'X-Edge-Kind': 'answers' },
      }))
      cache.put.mockClear()
      const legacyWorker = offerWorker(
        { version: '2.0.0', url: 'https://cdn.example.com/2.0.0.zip', session_key: '', checksum: 'sum200' },
        offerFill({}, badOf),
      )
      installFetch(legacyWorker)
      const first = await snippet.fetch(buildRequest('/updates', updatesBody({ version_name: '2.0.0' })))
      expect(first.headers.get('X-Capgo-Edge')).toBeNull()
      expect(legacyWorker).toHaveBeenCalledTimes(1)
      expect(cache.put).not.toHaveBeenCalled()

      const second = await snippet.fetch(buildRequest('/updates', updatesBody({ device_id: OTHER_DEVICE_ID, version_name: '1.0.0', version_build: '1.0.0' })))
      expect(second.headers.get('X-Capgo-Edge')).toBeNull()
      expect(legacyWorker).toHaveBeenCalledTimes(2)
      expect(cache.put).not.toHaveBeenCalled()
    }
  })

  it('returns 503 with Retry-After when upstream fetch rejects', async () => {
    const failingWorker = vi.fn(async () => {
      throw new TypeError('network error')
    })
    installFetch(failingWorker)
    const res = await snippet.fetch(buildRequest('/updates', updatesBody()))
    expect(res.status).toBe(503)
    expect(res.headers.get('Retry-After')).toBe('30')
    expect(await res.json()).toEqual({ error: 'service_unavailable', message: 'Service temporarily unavailable' })
    expect(subrequests(cache, failingWorker)).toBeLessThanOrEqual(2)
  })

  it('returns 503 with Retry-After when reading an edge-fill response body stream fails', async () => {
    const brokenBody = new ReadableStream({
      start(controller) {
        controller.error(new Error('stream broken'))
      },
    })
    const failingBodyWorker = vi.fn(async () => new Response(brokenBody, {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'X-Capgo-Edge-Fill': updatesFill },
    }))
    installFetch(failingBodyWorker)
    const res = await snippet.fetch(buildRequest('/updates', updatesBody()))
    expect(res.status).toBe(503)
    expect(res.headers.get('Retry-After')).toBe('30')
    expect(await res.json()).toEqual({ error: 'service_unavailable', message: 'Service temporarily unavailable' })
    expect(failingBodyWorker).toHaveBeenCalledTimes(1)
  })

  it('returns 503 on aborted/errored /stats 200 body while passing invalid JSON through', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(LEARN_TIME)
    try {
      const abortError = new DOMException('body timed out', 'AbortError')
      const abortedStats = vi.fn(async () => new Response(new ReadableStream({
        start(controller) {
          controller.error(abortError)
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
      installFetch(abortedStats)
      const abortedRes = await snippet.fetch(buildRequest('/stats', statsEvent()))
      expect(abortedStats).toHaveBeenCalledTimes(1)
      expect(abortedRes.status).toBe(503)
      expect(abortedRes.headers.get('Retry-After')).toBe('30')
      expect(await abortedRes.json()).toEqual({ error: 'service_unavailable', message: 'Service temporarily unavailable' })

      const invalidJsonStats = vi.fn(async () => new Response('not json', { status: 200, headers: { 'Content-Type': 'text/plain' } }))
      installFetch(invalidJsonStats)
      const invalidRes = await snippet.fetch(buildRequest('/stats', statsEvent()))
      expect(invalidJsonStats).toHaveBeenCalledTimes(1)
      expect(invalidRes.status).toBe(200)
      expect(await invalidRes.text()).toBe('not json')
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('strips internal X-Capgo-Edge-* headers on /plugin/* aliases and 5xx responses', async () => {
    const hintHeaders = {
      'Content-Type': 'application/json',
      'X-Capgo-Edge-Fill': updatesFill,
      'X-Capgo-Edge-Ip-Limit': '1800000000',
      'X-Capgo-Edge-Invalid': '1',
    }
    const aliasWorker = vi.fn(async () => new Response(JSON.stringify(NO_NEW_BODY), { status: 200, headers: hintHeaders }))
    installFetch(aliasWorker)
    const aliasRes = await snippet.fetch(buildRequest('/plugin/updates', updatesBody()))
    expect(aliasRes.status).toBe(200)
    expect(aliasRes.headers.get('X-Capgo-Edge-Fill')).toBeNull()
    expect(aliasRes.headers.get('X-Capgo-Edge-Ip-Limit')).toBeNull()
    expect(aliasRes.headers.get('X-Capgo-Edge-Invalid')).toBeNull()

    const errorWorker = vi.fn(async () => new Response(JSON.stringify({ error: 'internal' }), { status: 500, headers: hintHeaders }))
    installFetch(errorWorker)
    const errorRes = await snippet.fetch(buildRequest('/updates', updatesBody()))
    expect(errorRes.status).toBe(500)
    expect(errorRes.headers.get('X-Capgo-Edge-Fill')).toBeNull()
    expect(errorRes.headers.get('X-Capgo-Edge-Ip-Limit')).toBeNull()
    expect(errorRes.headers.get('X-Capgo-Edge-Invalid')).toBeNull()
  })

  it('passes 10,000-file (~2 MB) /updates/manifest_size and /plugin/updates/manifest_size straight through without cloning or JSON.parse', async () => {
    const manifest = Array.from({ length: 10_000 }, (_, i) => ({
      file_name: `assets/chunk-${String(i).padStart(5, '0')}.js`,
      file_hash: `${String(i).padStart(8, '0')}abcdef0123456789abcdef0123456789abcdef0123456789abcdef01`,
      download_url: `https://plugin.eu.capgo.app/files/read/attachments/orgs/org-1/apps/com.edge.app/delta/file-${i}.js?key=42`,
    }))
    const payload = JSON.stringify({
      ...updatesBody(),
      manifest,
    })
    expect(Buffer.byteLength(payload, 'utf8')).toBeGreaterThan(2 * 1024 * 1024)

    for (const path of ['/updates/manifest_size', '/plugin/updates/manifest_size']) {
      let receivedText = ''
      let receivedForwardHeader: string | null = null
      let receivedIngressHeader: string | null = null
      const upstream = vi.fn(async (input: Request) => {
        receivedForwardHeader = input.headers.get('x-capgo-snippet-forward')
        receivedIngressHeader = input.headers.get('x-capgo-serving-ingress')
        receivedText = await input.text()
        return new Response(JSON.stringify({ totalSize: 42, knownFiles: 10_000, unknownFiles: 0 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'X-Capgo-Edge-Fill': updatesFill },
        })
      })
      installFetch(upstream)

      const req = new Request(`https://plugin.capgo.app${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'cf-connecting-ip': '203.0.113.7',
          'x-capgo-serving-ingress': 'spoofed',
        },
        body: payload,
      })
      Object.defineProperty(req, 'cf', { value: { colo: 'CDG', asn: 3215 } })
      const cloneSpy = vi.spyOn(req, 'clone')
      const parseSpy = vi.spyOn(JSON, 'parse')
      cache.match.mockClear()

      const res = await snippet.fetch(req)
      expect(res.status).toBe(200)
      expect(res.headers.get('X-Capgo-Edge-Fill')).toBeNull()
      expect(cloneSpy).not.toHaveBeenCalled()
      expect(parseSpy).not.toHaveBeenCalled()
      expect(cache.match).not.toHaveBeenCalled()
      expect(upstream).toHaveBeenCalledTimes(1)
      expect(receivedForwardHeader).toBe('1')
      expect(receivedIngressHeader).toBeNull()
      expect(receivedText).toBe(payload)
      parseSpy.mockRestore()
    }
  })

  it('does not abort slow /updates/manifest_size uploads after 3 s while keeping the JSON 503 fallback on fetch failure', async () => {
    vi.useFakeTimers()
    try {
      for (const path of ['/updates/manifest_size', '/plugin/updates/manifest_size']) {
        let aborted = false
        const capturedSignals: AbortSignal[] = []
        let resolveSlowUpload: ((res: Response) => void) | null = null
        const slowUpstream = vi.fn((input: Request) => new Promise<Response>((resolve, reject) => {
          capturedSignals.push(input.signal)
          input.signal.addEventListener('abort', () => {
            aborted = true
            reject(new DOMException('Aborted', 'AbortError'))
          }, { once: true })
          resolveSlowUpload = resolve
        }))
        installFetch(slowUpstream)

        const req = new Request(`https://plugin.capgo.app${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.7' },
          body: JSON.stringify({ ...updatesBody(), manifest: [{ file_name: 'a.js', file_hash: 'h', download_url: 'https://plugin.eu.capgo.app/f' }] }),
        })
        Object.defineProperty(req, 'cf', { value: { colo: 'CDG', asn: 3215 } })
        const cloneSpy = vi.spyOn(req, 'clone')
        const parseSpy = vi.spyOn(JSON, 'parse')
        cache.match.mockClear()

        let settled = false
        const pending = snippet.fetch(req).then((r) => {
          settled = true
          return r
        })

        // Simulate a slow mobile upload lasting 16 s (past the 15 s non-manifest timeout).
        await vi.advanceTimersByTimeAsync(16000)
        expect(aborted).toBe(false)
        expect(capturedSignals).toHaveLength(1)
        expect(capturedSignals[0]?.aborted).toBe(false)
        expect(settled).toBe(false)

        resolveSlowUpload!(new Response(JSON.stringify({ totalSize: 271_000, knownFiles: 1, unknownFiles: 0 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }))
        const res = await pending

        expect(aborted).toBe(false)
        expect(res.status).toBe(200)
        expect(cloneSpy).not.toHaveBeenCalled()
        expect(parseSpy).not.toHaveBeenCalled()
        expect(cache.match).not.toHaveBeenCalled()
        expect(slowUpstream).toHaveBeenCalledTimes(1)
        parseSpy.mockRestore()
        expect(await res.json()).toEqual({ totalSize: 271_000, knownFiles: 1, unknownFiles: 0 })

        // A rejected upstream fetch is still caught and converted to JSON 503 + Retry-After: 30.
        const failingUpstream = vi.fn(async () => {
          throw new TypeError('network error')
        })
        installFetch(failingUpstream)
        const failReq = new Request(`https://plugin.capgo.app${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.7' },
          body: JSON.stringify({ ...updatesBody(), manifest: [] }),
        })
        Object.defineProperty(failReq, 'cf', { value: { colo: 'CDG', asn: 3215 } })
        const failRes = await snippet.fetch(failReq)
        expect(failRes.status).toBe(503)
        expect(failRes.headers.get('Content-Type')).toBe('application/json')
        expect(failRes.headers.get('Retry-After')).toBe('30')
        expect(await failRes.json()).toEqual({ error: 'service_unavailable', message: 'Service temporarily unavailable' })
      }

      // Slow cross-continent /updates survives past 3 s / 4.5 s and succeeds.
      let slowUpdatesAborted = false
      let resolveSlowUpdates: ((res: Response) => void) | null = null
      const slowUpdates = vi.fn((input: Request) => new Promise<Response>((resolve, reject) => {
        input.signal.addEventListener('abort', () => {
          slowUpdatesAborted = true
          reject(new DOMException('Aborted', 'AbortError'))
        }, { once: true })
        resolveSlowUpdates = resolve
      }))
      installFetch(slowUpdates)
      const slowUpdatesPending = snippet.fetch(buildRequest('/updates', updatesBody()))
      await vi.advanceTimersByTimeAsync(4500)
      expect(slowUpdatesAborted).toBe(false)
      resolveSlowUpdates!(new Response(JSON.stringify(NO_NEW_BODY), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }))
      const slowUpdatesRes = await slowUpdatesPending
      expect(slowUpdatesAborted).toBe(false)
      expect(slowUpdatesRes.status).toBe(200)

      // Non-manifest_size routes still enforce the 15 s abort timeout.
      let updatesAborted = false
      const hangingUpdates = vi.fn((input: Request) => new Promise<Response>((_resolve, reject) => {
        input.signal.addEventListener('abort', () => {
          updatesAborted = true
          reject(new DOMException('Aborted', 'AbortError'))
        }, { once: true })
      }))
      installFetch(hangingUpdates)
      const updatesPending = snippet.fetch(buildRequest('/updates', updatesBody()))
      await vi.advanceTimersByTimeAsync(14999)
      expect(updatesAborted).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      const updatesRes = await updatesPending
      expect(updatesAborted).toBe(true)
      expect(updatesRes.status).toBe(503)
      expect(updatesRes.headers.get('Retry-After')).toBe('30')
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('decodes request body once per edge-answered /updates, /stats, and PUT /channel_self with identical output and headers', async () => {
    const decodeSpy = vi.spyOn(TextDecoder.prototype, 'decode')
    const decodedCountFor = (expectedText: string) =>
      decodeSpy.mock.results.filter(r => r.type === 'return' && r.value === expectedText).length

    // 1) /updates
    const updatesFetch = vi.fn(async () => noNewWithFill())
    installFetch(updatesFetch)
    await snippet.fetch(buildRequest('/updates', updatesBody()))
    decodeSpy.mockClear()
    const updatesPayload = updatesBody({ device_id: OTHER_DEVICE_ID })
    const updatesPayloadJson = JSON.stringify(updatesPayload)
    const updatesRes = await snippet.fetch(buildRequest('/updates', updatesPayload))
    expect(updatesRes.status).toBe(200)
    expect(updatesRes.headers.get('Content-Type')).toBe('application/json')
    expect(updatesRes.headers.get('X-Capgo-Edge')).toBe('answer')
    expect(decodedCountFor(updatesPayloadJson)).toBe(1)
    expect(await updatesRes.json()).toEqual(NO_NEW_BODY)
    expect(decodeSnippetEdgeStat(updatesRes.headers.get('X-Capgo-Edge-Stat')!)).toEqual({
      e: 'updates',
      b: updatesPayloadJson,
      n: '1.2.3',
    })

    // 2) /stats (cache-miss fill-free edge answer)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(ANSWER_TIME)
    try {
      const statsPayload = statsEvent({ app_id: 'com.single.decode.stats', action: 'app_launch_ready' })
      const statsPayloadJson = JSON.stringify(statsPayload)
      decodeSpy.mockClear()
      const statsRes = await snippet.fetch(buildRequest('/stats', statsPayload))
      expect(statsRes.status).toBe(200)
      expect(statsRes.headers.get('Content-Type')).toBe('application/json')
      expect(statsRes.headers.get('X-Capgo-Edge')).toBe('answer')
      expect(decodedCountFor(statsPayloadJson)).toBe(1)
      expect(decodeSpy).toHaveBeenCalledTimes(1)
      expect(await statsRes.json()).toEqual({ status: 'ok' })
      expect(decodeSnippetEdgeStat(statsRes.headers.get('X-Capgo-Edge-Stat')!)).toEqual({
        e: 'stats',
        b: statsPayloadJson,
      })
    }
    finally {
      vi.useRealTimers()
    }

    // 3) PUT /channel_self
    const channelSelfFill = fillHeader({ v: 8, e: 'channel_self', ks: 0 })
    const csFetch = vi.fn(async () => new Response(JSON.stringify({ channel: 'production', status: 'default' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'X-Capgo-Edge-Fill': channelSelfFill },
    }))
    installFetch(csFetch)
    const makePut = (payload: Record<string, unknown>) => {
      const req = new Request('https://plugin.capgo.app/channel_self', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.7' },
        body: JSON.stringify(payload),
      })
      Object.defineProperty(req, 'cf', { value: { colo: 'CDG', asn: 3215 } })
      return req
    }
    const csPayload = { ...updatesBody(), version_os: '17.0' }
    await snippet.fetch(makePut(csPayload))
    decodeSpy.mockClear()
    const csHitPayload = { ...csPayload, device_id: OTHER_DEVICE_ID }
    const csHitPayloadJson = JSON.stringify(csHitPayload)
    const csRes = await snippet.fetch(makePut(csHitPayload))
    expect(csRes.status).toBe(200)
    expect(csRes.headers.get('Content-Type')).toBe('application/json')
    expect(csRes.headers.get('X-Capgo-Edge')).toBe('answer')
    expect(decodedCountFor(csHitPayloadJson)).toBe(1)
    expect(await csRes.json()).toEqual({ channel: 'production', status: 'default' })
    expect(decodeSnippetEdgeStat(csRes.headers.get('X-Capgo-Edge-Stat')!)).toEqual({
      e: 'channel_self',
      b: csHitPayloadJson,
    })
  })
})
