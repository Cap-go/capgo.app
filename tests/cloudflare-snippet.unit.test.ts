import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import snippet from '../cloudflare_workers/snippet/index.js'
import { pluginStateBucket } from '../backend/functions/_backend/plugin_runtime/utils/pluginStateSwitch.ts'
import { decodeSnippetEdgeStat } from '../backend/functions/_backend/plugin_runtime/utils/snippetEdgeReplay.ts'
import { updatesEdgeCacheBucket } from '../backend/functions/_backend/plugin_runtime/utils/updatesEdgeCache.ts'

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
  const dbFill = fillHeader({ ks: 5000, e: 'updates', n: '1.2.3', k: null, cs: true })
  const KV_DEVICE = deviceInKvCohort(true)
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

  describe('already on builtin', () => {
    const BUILTIN_BODY = { error: 'already_on_builtin', message: 'Already on builtin' }
    const RULE = { prod: true, dev: false, device: true, emulator: false }
    const builtinFill = (fill: Record<string, unknown> = {}) => fillHeader({ v: 5, e: 'updates', n: 'builtin', k: null, cs: false, b: RULE, ...fill })
    const storeBinary = (overrides: Record<string, unknown> = {}) => updatesBody({ version_name: 'builtin', version_build: '3.1.0', plugin_version: '7.40.0', ...overrides })
    const builtinWorker = (fill = builtinFill()) => vi.fn(async () => new Response(JSON.stringify(BUILTIN_BODY), {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'X-Capgo-Edge-Fill': fill },
    }))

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
})
