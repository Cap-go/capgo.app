import type { PluginStateAppDoc, PluginStateChannelRow, PluginStateManifestDoc } from '../backend/functions/_backend/plugin_runtime/utils/pluginStateFormat.ts'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CacheHelper } from '../backend/functions/_backend/plugin_runtime/utils/cache.ts'
import { getManifestDownloadSize } from '../backend/functions/_backend/plugin_runtime/utils/manifest_size.ts'
import { getAppVersionsByAppIdPg } from '../backend/functions/_backend/plugin_runtime/utils/pg.ts'
import { abandonPluginStateRequest, createPluginStateDatabase, PluginStateMiss, PluginStateSession, resetPluginStateMemory, shouldUsePluginState, startPluginStateRequest, syncPrewarmedAppToRegionDo } from '../backend/functions/_backend/plugin_runtime/utils/pluginState.ts'
import { evalAppVersion, evalChannelById, evalChannelDevice, evalCompatibleChannels, evalDefaultChannel, evalManifestSizeLookup, evalManifestVersionSizes, evalPlanValid } from '../backend/functions/_backend/plugin_runtime/utils/pluginStateEval.ts'
import { isPluginStateGeneration, pluginStateAppKey, pluginStateDeviceKey, pluginStateDeviceKeyPrefix, pluginStateImmutableKey, pluginStateManifestKey, pluginStateVersionKey, pluginStateVersionKeyPrefix } from '../backend/functions/_backend/plugin_runtime/utils/pluginStateFormat.ts'
import { PLUGIN_STATE_REGION_DO_TTL_MS } from '../backend/functions/_backend/plugin_runtime/utils/pluginStateRegionDo.ts'
import { putCachedPointer } from '../backend/functions/_backend/plugin_runtime/utils/pluginStateStore.ts'
import { parsePluginStateShareBps, pluginStateBucket } from '../backend/functions/_backend/plugin_runtime/utils/pluginStateSwitch.ts'
import { parsePluginStateApp, parsePluginStateManifest } from '../backend/functions/_backend/plugin_runtime/utils/pluginStateValidation.ts'
import { pluginStateAppCacheTag } from '../backend/functions/_backend/plugin_runtime/utils/updatesCacheTag.ts'

const publishedGenerationState = {
  current: null as string | null,
  onReadGeneration: null as (() => string | null) | null,
}

vi.mock('../backend/functions/_backend/plugin_runtime/utils/pluginStateStore.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../backend/functions/_backend/plugin_runtime/utils/pluginStateStore.ts')>()
  return {
    ...actual,
    // Pointer re-check after a cache write: controlled per-test via publishedGenerationState.
    readPublishedGeneration: async () => (
      publishedGenerationState.onReadGeneration
        ? publishedGenerationState.onReadGeneration()
        : publishedGenerationState.current
    ),
    readPublishedPluginState: async (
      context: any,
      store: { get: (key: string, options: object) => unknown },
      key: string,
      _onLate?: unknown,
      options?: {
        cacheTags?: readonly string[]
        onPointer?: (info: { source: 'cache' | 'r2', pointer: { f: 1, generation: string, kvKey: string } | null }) => void
        readRegionalCache?: (pointer: { f: 1, generation: string, kvKey: string }) => Promise<{ hit: true, value: unknown } | { hit: false }>
      },
    ) => {
      const generation = publishedGenerationState.current
      if (generation !== null) {
        const kvKey = await pluginStateImmutableKey(key, generation)
        const pointer = { f: 1 as const, generation, kvKey }
        const tags = options?.cacheTags?.length ? options.cacheTags : undefined
        const cached = tags ? await actual.matchCachedPointer(new CacheHelper(context), key, tags) : { hit: false as const }
        options?.onPointer?.({ source: cached.hit ? 'cache' : 'r2', pointer })
        if (options?.readRegionalCache) {
          const regional = await options.readRegionalCache(pointer).catch(() => ({ hit: false as const }))
          if (regional.hit)
            return { value: regional.value, revision: generation }
        }
      }
      return {
        value: await store.get(key, { type: 'json', cacheTtl: 30 }),
        revision: generation,
      }
    },
  }
})

const APP_ID = 'com.example.pluginstate'
const ORG_ID = '00000000-0000-4000-8000-000000000001'
const NOW = Date.UTC(2026, 10, 6, 23, 59)

function channel(overrides: Record<string, unknown> = {}): PluginStateChannelRow {
  return {
    channels: {
      id: 1,
      name: 'production',
      app_id: APP_ID,
      public: true,
      ios: true,
      android: true,
      electron: true,
      allow_device_self_set: true,
      allow_emulator: false,
      allow_device: true,
      allow_dev: false,
      allow_prod: true,
      ...overrides,
    },
    version_ref: 11,
    version: { id: 11, name: '1.0.0', comment: 'release notes', link: 'https://example.com/release' },
    rolloutVersion: { id: null },
    owner_org: ORG_ID,
  }
}

function appDoc(channels: PluginStateChannelRow[] = [channel()]): PluginStateAppDoc {
  return {
    f: 1,
    app_id: APP_ID,
    built_at: NOW,
    exists: true,
    owner: { owner_org: ORG_ID, block_provider_infra_requests: false },
    plan: { has_credits: false, customer_id: null, stripe: null },
    channels,
    overrides: {},
  }
}

function manifest(overrides: Partial<PluginStateManifestDoc> = {}): PluginStateManifestDoc {
  return { f: 1, built_at: NOW, version_id: 11, app_id: APP_ID, deleted: false, entries: [], sizes: [['shared', '100'], ['shared', '200'], ['unknown', null]], ...overrides }
}

beforeEach(() => {
  vi.stubEnv('PLUGIN_STATE_KV', 'on')
  vi.stubEnv('PLUGIN_STATE_KV_AUTHORITATIVE', 'true')
  vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
})

afterEach(() => {
  publishedGenerationState.current = null
  publishedGenerationState.onReadGeneration = null
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('serving policy payload compatibility', () => {
  it('accepts f:1 owner documents with absent legacy fields and validates supplied fields', () => {
    const legacy = appDoc()
    expect(() => parsePluginStateApp(legacy)).not.toThrow()
    if (!legacy.owner)
      throw new Error('Owner fixture missing')
    legacy.owner.serving_regions = ['NA']
    legacy.owner.serving_region_mode = 'block'
    expect(() => parsePluginStateApp(legacy)).not.toThrow()
    legacy.owner.serving_regions = ['EU', 'EU']
    expect(() => parsePluginStateApp(legacy)).toThrow()
    legacy.owner.serving_regions = null
    expect(() => parsePluginStateApp(legacy)).toThrow()
  })
})

describe('plugin state rollout', () => {
  it.each([
    ['off', 0], ['invalid', 0], ['-1', 0], ['', 0], ['on', 10_000],
    ['0.5%', 50], ['1', 100], ['25%', 2500], ['100', 10_000], ['120%', 10_000],
  ])('parses %s safely', (value, expected) => expect(parsePluginStateShareBps(value)).toBe(expected))

  it('uses stable nested device cohorts as the rollout grows', () => {
    const buckets = Array.from({ length: 1000 }, (_, index) => pluginStateBucket(APP_ID, `device-${index}`))
    expect(buckets.every(bucket => bucket >= 0 && bucket < 10_000)).toBe(true)
    expect(buckets).toEqual(Array.from({ length: 1000 }, (_, index) => pluginStateBucket(APP_ID, `device-${index}`)))
    expect(buckets.filter(bucket => bucket < 100).every(bucket => bucket < 1000)).toBe(true)
    expect(new Set(buckets).size).toBeGreaterThan(900)
  })

  it('keeps requests without a device id out of percentage canaries', async () => {
    const app = new Hono()
    app.get('/', c => c.json({ selected: shouldUsePluginState(c, APP_ID, '') }))
    for (const percentage of ['0.1%', '1%', '99.99%']) {
      vi.stubEnv('PLUGIN_STATE_KV', percentage)
      expect(await (await app.request('/', undefined, { PLUGIN_STATE: {} })).json()).toEqual({ selected: false })
    }
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    expect(await (await app.request('/', undefined, { PLUGIN_STATE: {} })).json()).toEqual({ selected: true })
  })

  it('ignores per-request forced modes outside local workers', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'off')
    vi.stubEnv('ENV_NAME', 'capgo-prod')
    const app = new Hono()
    app.get('/', c => c.json({ enabled: shouldUsePluginState(c, APP_ID, 'device') }))
    const response = await app.request('/', { headers: { 'x-capgo-plugin-state': 'kv' } }, { ENV_NAME: 'capgo-prod', PLUGIN_STATE_KV: 'off', PLUGIN_STATE: {} })
    expect(await response.json()).toEqual({ enabled: false })
  })
})

describe('plugin state storage and selection boundaries', () => {
  it('bounds long app prefixes and long names without changing their listing scope', async () => {
    const appId = `com.${'a'.repeat(506)}`
    const otherApp = `${appId.slice(0, -1)}b`
    const versionPrefix = await pluginStateVersionKeyPrefix(appId)
    const devicePrefix = await pluginStateDeviceKeyPrefix(appId)
    const keys = [await pluginStateVersionKey(appId, '界'.repeat(1000)), await pluginStateDeviceKey(appId, 'x'.repeat(1000))]
    expect(keys[0].startsWith(versionPrefix)).toBe(true)
    expect(keys[1].startsWith(devicePrefix)).toBe(true)
    expect(keys.every(key => new TextEncoder().encode(key).length <= 512)).toBe(true)
    expect(await pluginStateVersionKeyPrefix(otherApp)).not.toBe(versionPrefix)
  })

  it('honors local DB forcing while KV is enabled', async () => {
    vi.stubEnv('ENV_NAME', 'capgo_plugin-local')
    const get = vi.fn(() => appDoc())
    const app = new Hono()
    app.get('/', async c => c.json({ source: await startPluginStateRequest(c, APP_ID, 'device') ? 'kv' : 'db' }))
    const env = { PLUGIN_STATE: { get } }
    const db = await app.request('/', { headers: { 'x-capgo-plugin-state': 'db' } }, env)
    expect(await db.json()).toEqual({ source: 'db' })
    expect(get).not.toHaveBeenCalled()
    expect(await (await app.request('/', undefined, env)).json()).toEqual({ source: 'kv' })
  })

  it('selects nested percentage cohorts through the request selector', async () => {
    const devices = Array.from({ length: 1000 }, (_, i) => `selected-${i}`)
    const app = new Hono()
    app.get('/', c => c.json({ selected: shouldUsePluginState(c, APP_ID, c.req.query('device') ?? '') }))
    const select = async (percentage: string) => {
      vi.stubEnv('PLUGIN_STATE_KV', percentage)
      return Promise.all(devices.map(async (device) => {
        const result = await app.request(`/?device=${device}`, undefined, { PLUGIN_STATE: {} })
        const body = await result.json<{ selected: boolean }>()
        return body.selected
      }))
    }
    const low = await select('1%')
    const high = await select('10%')
    expect(low.some(Boolean)).toBe(true)
    expect(low.some(value => !value)).toBe(true)
    expect(low.every((selected, i) => !selected || high[i])).toBe(true)
    devices.forEach((device, i) => expect(low[i]).toBe(pluginStateBucket(APP_ID, device) < 100))
  })

  it('rejects a missing provider-block flag instead of accepting malformed app state', () => {
    expect(() => parsePluginStateApp({ ...appDoc(), owner: { owner_org: ORG_ID } })).toThrow()
  })

  it('rejects a missing bundle key even in authoritative app mode', async () => {
    const appKey = await pluginStateAppKey(APP_ID)
    const app = new Hono()
    app.get('/', async (c) => {
      const session = await startPluginStateRequest(c, APP_ID, 'device')
      await expect(session?.versionByName('not-yet-propagated')).rejects.toBeInstanceOf(PluginStateMiss)
      return c.json({ done: true })
    })
    expect((await app.request('/', undefined, { PLUGIN_STATE: { get: (key: string) => key === appKey ? appDoc() : null } })).status).toBe(200)
  })

  it('lists inline overridden devices for snippet fills, never per-device ones', async () => {
    const appKey = await pluginStateAppKey(APP_ID)
    const inline = { 'device-a': 1, 'device-b': 1 }
    for (const [overrides, limit, expected] of [
      [inline, 64, ['device-a', 'device-b']],
      [inline, 1, null],
      [{}, 64, []],
      [null, 64, null],
    ] as const) {
      const app = new Hono()
      app.get('/', async (c) => {
        const session = await startPluginStateRequest(c, APP_ID, 'device')
        expect(await session?.overriddenDeviceIds(limit)).toEqual(expected)
        return c.json({ done: true })
      })
      const response = await app.request('/', undefined, { PLUGIN_STATE: { get: (key: string) => key === appKey ? { ...appDoc(), overrides } : null } })
      expect(response.status).toBe(200)
    }
  })

  it('distinguishes an unsynced device override from an explicit no-override tombstone', async () => {
    const appKey = await pluginStateAppKey(APP_ID)
    for (const known of [false, true]) {
      const app = new Hono()
      app.get('/', async (c) => {
        const session = await startPluginStateRequest(c, APP_ID, 'device')
        if (known)
          expect(await session?.overrideChannelId('device')).toBeNull()
        else
          await expect(session?.overrideChannelId('device')).rejects.toBeInstanceOf(PluginStateMiss)
        return c.json({ done: true })
      })
      const response = await app.request('/', undefined, { PLUGIN_STATE: { get: (key: string) => key === appKey ? { ...appDoc(), overrides: null } : known ? { channel_id: null } : null } })
      expect(response.status).toBe(200)
    }
  })

  it.each([null, 1, 999])('requires a per-device override channel to exist in the app snapshot (%s)', async (channelId) => {
    const appKey = await pluginStateAppKey(APP_ID)
    const app = new Hono()
    app.get('/', async (c) => {
      const session = await startPluginStateRequest(c, APP_ID, 'device')
      if (channelId === 999)
        await expect(session?.overrideChannelId('device')).rejects.toBeInstanceOf(PluginStateMiss)
      else
        expect(await session?.overrideChannelId('device')).toBe(channelId)
      return c.json({ done: true })
    })
    const response = await app.request('/', undefined, {
      PLUGIN_STATE: { get: (key: string) => key === appKey ? { ...appDoc(), overrides: null } : { channel_id: channelId } },
    })
    expect(response.status).toBe(200)
  })

  it('does not load an unused fallback manifest when all requested files are version scoped', async () => {
    const appKey = await pluginStateAppKey(APP_ID)
    const read = vi.fn((key: string) => key === appKey ? appDoc() : key === pluginStateManifestKey(11) ? manifest({ sizes: [['a', '10']] }) : key === pluginStateManifestKey(12) ? manifest({ version_id: 12, sizes: [['b', '20']] }) : null)
    const app = new Hono()
    app.get('/', async c => c.json(await getManifestDownloadSize(c, APP_ID, 'unused', 99, [
      { file_name: 'a.js', file_hash: 'a', download_url: 'https://example.com/read?key=11' },
      { file_name: 'b.js', file_hash: 'b', download_url: 'https://example.com/read?key=12' },
    ], 'device')))
    const response = await app.request('/', undefined, { PLUGIN_STATE: { get: read } })
    expect(await response.json()).toMatchObject({ totalSize: 30, knownFiles: 2 })
    expect(read.mock.calls.some(([key]) => key === pluginStateManifestKey(99))).toBe(false)
  })

  it('excludes a deleted manifest even when its bundle-name record is stale', () => {
    const version = { id: 11, owner_org: ORG_ID, deleted: false }
    expect(evalManifestSizeLookup(APP_ID, [{ file_hash: 'shared', version_id: null }], { versionName: '1.0.0', version }, new Map([[11, manifest({ deleted: true })]]))).toEqual([])
  })

  it.each(['kv_value_limit', 'worker_memory_limit'])('falls back intentionally for a %s manifest marker', async (reason) => {
    const appKey = await pluginStateAppKey(APP_ID)
    const app = new Hono()
    app.get('/', async (c) => {
      const session = await startPluginStateRequest(c, APP_ID, 'device')
      await expect(session?.manifest(11)).rejects.toBeInstanceOf(PluginStateMiss)
      return c.json({ done: true })
    })
    expect((await app.request('/', undefined, { PLUGIN_STATE: { get: (key: string) => key === appKey ? appDoc() : { f: 1, built_at: NOW, version_id: 11, app_id: APP_ID, fallback: 'replica', reason } } })).status).toBe(200)
  })
})

describe('plugin state query parity', () => {
  it('keeps subscription limits, null flags, credits and UTC trial boundaries', () => {
    const plan = { has_credits: false, customer_id: 'example-customer', stripe: { status: 'succeeded', trial_at: null, trial_date: null, mau_exceeded: false, bandwidth_exceeded: false, storage_exceeded: true } }
    expect(evalPlanValid(plan, ['mau'], NOW)).toBe(true)
    // Bandwidth is unlimited: a stale bandwidth_exceeded flag never blocks.
    expect(evalPlanValid({ ...plan, stripe: { ...plan.stripe, bandwidth_exceeded: true } }, ['mau'], NOW)).toBe(true)
    expect(evalPlanValid(plan, ['storage'], NOW)).toBe(false)
    expect(evalPlanValid({ ...plan, stripe: { ...plan.stripe, mau_exceeded: null } }, ['mau'], NOW)).toBe(false)
    expect(evalPlanValid({ ...plan, has_credits: true }, ['storage'], NOW)).toBe(true)
    const trial = { ...plan, stripe: { ...plan.stripe, status: null, trial_date: '2026-11-07' } }
    expect(evalPlanValid(trial, ['mau'], NOW)).toBe(true)
    // A trial is limited to its plan: an exceeded flag blocks it like a subscription.
    expect(evalPlanValid(trial, ['storage'], NOW)).toBe(false)
    expect(evalPlanValid({ ...trial, stripe: { ...trial.stripe, trial_date: '2026-11-06' } }, ['mau'], NOW)).toBe(false)
  })

  it('preserves built-in left joins and rejects deleted channel bundle joins', () => {
    const builtin = { ...channel(), version_ref: null, version: { id: null, name: 'builtin' } }
    const deleted = { ...channel({ id: 2 }), version_ref: 12, version: { id: null, name: null } }
    expect(evalDefaultChannel(appDoc([builtin]), 'ios', null, false)?.version.name).toBe('builtin')
    expect(evalChannelById(appDoc([builtin]), 1, false)).toBeUndefined()
    expect(evalDefaultChannel(appDoc([deleted]), 'ios', null, false)).toBeUndefined()
    expect(evalChannelDevice(appDoc([deleted]), APP_ID, 'device', 2, false)).toBeUndefined()
  })

  it('keeps private override channels and removes optional metadata', () => {
    const doc = appDoc([channel({ public: false, allow_device_self_set: false })])
    expect(evalDefaultChannel(doc, 'ios', null, false)).toBeUndefined()
    expect(evalChannelDevice(doc, APP_ID, 'device', 1, false)?.version).toEqual({ id: 11, name: '1.0.0' })
    expect(evalChannelDevice(doc, APP_ID, 'device', 1, true)?.version.comment).toBe('release notes')
    expect(evalCompatibleChannels(doc, 'ios', false, true)).toEqual([])
  })

  it('applies every channel compatibility dimension', () => {
    const doc = appDoc([channel()])
    expect(evalCompatibleChannels(doc, 'ios', false, true)).toHaveLength(1)
    expect(evalCompatibleChannels(doc, 'ios', true, true)).toEqual([])
    expect(evalCompatibleChannels(doc, 'ios', false, false)).toEqual([])
    expect(evalCompatibleChannels(appDoc([channel({ android: false })]), 'android', false, true)).toEqual([])
  })

  it('preserves source channel list order independently of channel selection order', () => {
    const doc = appDoc([channel({ id: 2, name: 'beta' }), channel({ id: 1, name: 'production' })])
    doc.channel_list_ids = [1, 2]
    expect(evalCompatibleChannels(doc, 'ios', false, true).map(row => row.name)).toEqual(['production', 'beta'])
    expect(evalDefaultChannel(doc, 'ios', null, false)?.channels.name).toBe('beta')
  })

  it('resolves deleted versions for stats while respecting explicit deleted filters', () => {
    const version = { id: 11, owner_org: ORG_ID, deleted: true }
    expect(evalAppVersion(version, undefined)).toEqual({ id: 11, owner_org: ORG_ID })
    expect(evalAppVersion(version, false)).toBeNull()
    expect(evalAppVersion(null, undefined)).toBeNull()
  })

  it('scopes manifest sizes to the app and live bundle and takes bigint MAX per hash', () => {
    const docs = new Map([[11, manifest()], [12, manifest({ version_id: 12, deleted: true })], [13, manifest({ version_id: 13, app_id: 'com.example.other' })]])
    expect(evalManifestVersionSizes(APP_ID, [11, 12, 13], docs)).toEqual([
      { file_hash: 'shared', version_id: '11', file_size: '200' },
      { file_hash: 'unknown', version_id: '11', file_size: null },
    ])
    expect(evalManifestSizeLookup(APP_ID, [{ file_hash: 'shared', version_id: null }], { versionId: 11 }, docs)).toEqual([{ file_hash: 'shared', version_id: '11', file_size: '200' }])
    expect(evalManifestVersionSizes(APP_ID, [11], new Map([[11, manifest({ sizes: [['big', '9007199254740993'], ['big', '9007199254740992']] })]]))[0].file_size).toBe('9007199254740993')
  })
})

describe('state read failures and boundaries', () => {
  it.each(['true', 'false'])('falls back for an unsynced manifest with authoritative apps %s', async (authoritative) => {
    vi.stubEnv('PLUGIN_STATE_KV_AUTHORITATIVE', authoritative)
    const appKey = await pluginStateAppKey(APP_ID)
    const app = new Hono()
    app.get('/', async (c) => {
      const session = await startPluginStateRequest(c, APP_ID, 'device')
      expect(session).toBeInstanceOf(PluginStateSession)
      await expect(session?.manifest(11)).rejects.toBeInstanceOf(PluginStateMiss)
      return c.json({ done: true })
    })
    const response = await app.request('/', undefined, {
      PLUGIN_STATE_KV: 'on',
      PLUGIN_STATE_KV_AUTHORITATIVE: authoritative,
      PLUGIN_STATE: { get: (key: string) => key === appKey ? appDoc() : null },
    })
    expect(response.status).toBe(200)
  })

  it('serves a warm KV size map without reading KV and bounds its cached lifetime', async () => {
    const entries = new Map<string, Response>()
    const cache = {
      match: async (request: Request) => entries.get(request.url)?.clone(),
      put: async (request: Request, response: Response) => { entries.set(request.url, response.clone()) },
    }
    vi.stubGlobal('caches', { open: async () => cache })
    const appKey = await pluginStateAppKey(APP_ID)
    const get = vi.fn((key: string) => {
      if (key === appKey)
        return appDoc()
      if (key === pluginStateManifestKey(11))
        return manifest({ sizes: [['shared', '200']] })
      throw new Error('Unexpected KV read')
    })
    const app = new Hono()
    app.get('/', async c => c.json(await getManifestDownloadSize(c, APP_ID, '1.0.0', 11, [
      { file_name: 'index.js', file_hash: 'shared', download_url: 'https://example.com/files/read?key=11' },
    ], 'device')))
    const env = { PLUGIN_STATE: { get } }
    const cold = await app.request('/', undefined, env)
    expect(await cold.json()).toMatchObject({ totalSize: 200, knownFiles: 1, unknownFiles: 0 })
    expect(get).toHaveBeenCalledTimes(2)
    const sizeEntry = [...entries].find(([url]) => url.includes('/.plugin-state-manifest-sizes-v1?'))?.[1]
    expect(sizeEntry?.headers.get('Cache-Control')).toBe('public, s-maxage=30')
    expect(sizeEntry?.headers.get('Cache-Tag')).toBe(`capgo-plugin-state-${APP_ID}`)
    get.mockImplementation(() => { throw new Error('KV unavailable') })
    const warm = await app.request('/', undefined, env)
    expect(await warm.json()).toMatchObject({ totalSize: 200, knownFiles: 1, unknownFiles: 0 })
    expect(warm.headers.get('X-Plugin-State')).toBe('kv')
    expect(get).toHaveBeenCalledTimes(2)
  })

  it.each([
    () => { throw new Error('KV unavailable') },
    () => ({ f: 2, app_id: APP_ID, exists: true }),
    () => ({ ...appDoc(), app_id: 'com.example.other' }),
    () => ({ ...appDoc(), plan: undefined }),
  ])('falls back on unavailable or invalid app state even in authoritative mode', async (get) => {
    const app = new Hono()
    app.get('/', async (c) => {
      const session = await startPluginStateRequest(c, APP_ID, 'device')
      return c.json({ served: session !== null })
    })
    const response = await app.request('/', undefined, { PLUGIN_STATE: { get }, PLUGIN_STATE_KV: 'on', PLUGIN_STATE_KV_AUTHORITATIVE: 'true' })
    expect(await response.json()).toEqual({ served: false })
    expect(response.headers.get('X-Plugin-State')).toBe('error')
  })

  it('uses tombstones for known deleted apps and a replica for unsynced apps', async () => {
    vi.stubEnv('PLUGIN_STATE_KV_AUTHORITATIVE', 'false')
    const app = new Hono()
    app.get('/', async (c) => {
      const session = await startPluginStateRequest(c, APP_ID, 'device')
      return c.json({ exists: session?.exists ?? null })
    })
    const env = { PLUGIN_STATE: { get: () => null }, PLUGIN_STATE_KV: 'on' }
    expect(await (await app.request('/', undefined, env)).json()).toEqual({ exists: null })
    expect(await (await app.request('/', undefined, { ...env, PLUGIN_STATE: { get: () => ({ f: 1, app_id: APP_ID, built_at: NOW, exists: false }) } })).json()).toEqual({ exists: false })
  })

  it('surfaces dependent-read failures and clears the request before fallback', async () => {
    const app = new Hono()
    app.get('/', async (c) => {
      const session = await startPluginStateRequest(c, APP_ID, 'device')
      expect(session).toBeInstanceOf(PluginStateSession)
      await expect(session?.versionByName('1.0.0')).rejects.toBeInstanceOf(PluginStateMiss)
      abandonPluginStateRequest(c)
      expect(await startPluginStateRequest(c, APP_ID, 'device')).toBeNull()
      return c.json({ done: true })
    })
    const key = await pluginStateAppKey(APP_ID)
    const response = await app.request('/', undefined, { PLUGIN_STATE: { get: (lookup: string) => { if (lookup === key) return appDoc(); throw new Error('read failed') } }, PLUGIN_STATE_KV: 'on', PLUGIN_STATE_KV_AUTHORITATIVE: 'true' })
    expect(await response.json()).toEqual({ done: true })
    expect(response.headers.get('X-Plugin-State')).toBe('fallback')
  })

  it('validates complete app and manifest documents at the storage boundary', () => {
    expect(parsePluginStateApp(appDoc())).toEqual(appDoc())
    expect(() => parsePluginStateApp({ ...appDoc(), channels: [{}] })).toThrow()
    expect(() => parsePluginStateManifest({ ...manifest(), sizes: [['hash', 'not-a-bigint']] })).toThrow()
    expect(parsePluginStateManifest(manifest())).toEqual(manifest())
  })

  it('makes an uncovered query fail strict mode before opening Postgres', async () => {
    vi.stubEnv('PLUGIN_STATE_KV_STRICT', 'true')
    const app = new Hono()
    app.get('/', async (c) => {
      const session = await startPluginStateRequest(c, APP_ID, 'device')
      if (!session)
        throw new Error('Expected state session')
      const { pgSession, lazy } = createPluginStateDatabase(c, session)
      // This helper deliberately has no state implementation. Its legacy
      // catch must not turn a prohibited connection into an empty success.
      await expect(getAppVersionsByAppIdPg(c, APP_ID, '1.0.0', pgSession, ['mau'])).rejects.toBeInstanceOf(PluginStateMiss)
      expect(lazy.isConnected()).toBe(false)
      await lazy.close()
      return c.json({ done: true })
    })
    const response = await app.request('/', undefined, { PLUGIN_STATE: { get: () => appDoc() } })
    expect(await response.json()).toEqual({ done: true })
  })

  it('keeps app, device and bundle keys distinct and within the KV limit', async () => {
    const long = 'é'.repeat(1000)
    const keys = await Promise.all([pluginStateAppKey(long), pluginStateDeviceKey(APP_ID, long), pluginStateVersionKey(APP_ID, long)])
    expect(keys.every(key => new TextEncoder().encode(key).length <= 512)).toBe(true)
    expect(new Set(keys).size).toBe(3)
  })
})

describe('regional DO integration in pluginState', () => {
  function createStubCaches() {
    const entries = new Map<string, Response>()
    const cache = {
      match: vi.fn(async (request: Request) => entries.get(request.url)?.clone()),
      put: vi.fn(async (request: Request, response: Response) => { entries.set(request.url, response.clone()) }),
      delete: vi.fn(async (request: Request) => entries.delete(request.url)),
    }
    vi.stubGlobal('caches', { open: async () => cache })
    return { entries, cache }
  }

  async function seedPointerCache(kvKey: string, generation: string | null) {
    const helper = new CacheHelper({
      req: { url: 'https://plugin.eu.capgo.app/' },
      env: { ENV_NAME: 'capgo_plugin-eu-prod' },
    } as any)
    await putCachedPointer(
      helper,
      kvKey,
      [pluginStateAppCacheTag(APP_ID)],
      generation === null
        ? null
        : { f: 1, generation, kvKey: await pluginStateImmutableKey(kvKey, generation) },
    )
  }

  it('reads from the regional DO after pointer verification (cold R2 pointer miss and warm pointer hit), caps warmed TTL, and skips KV', async () => {
    for (const seedPointer of [false, true] as const) {
      resetPluginStateMemory()
      const { entries } = createStubCaches()
      const appKey = await pluginStateAppKey(APP_ID)
      publishedGenerationState.current = '42'
      if (seedPointer)
        await seedPointerCache(appKey, '42')

      const doStore = new Map<string, { revision: string | null, body: string, updatedAt: number }>()
      const almostExpiredUpdatedAt = Date.now() - (PLUGIN_STATE_REGION_DO_TTL_MS - 120_000)
      doStore.set(appKey, { revision: '42', body: JSON.stringify({ v: appDoc() }), updatedAt: almostExpiredUpdatedAt })

      const doPaths: string[] = []
      const doStubFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input))
        doPaths.push(url.pathname)
        const payload = JSON.parse(String(init?.body ?? '{}')) as { cacheKey?: string, docs?: Array<{ cacheKey: string, revision: string | null, body: string }> }
        if (url.pathname === '/get') {
          const hit = payload.cacheKey ? doStore.get(payload.cacheKey) : undefined
          return Response.json(hit ? { hit: true, doc: { cacheKey: payload.cacheKey, revision: hit.revision, body: hit.body, updatedAt: hit.updatedAt } } : { hit: false, doc: null })
        }
        if (url.pathname === '/put') {
          for (const doc of payload.docs ?? [])
            doStore.set(doc.cacheKey, { revision: doc.revision, body: doc.body, updatedAt: Date.now() })
          return Response.json({ stored: payload.docs?.length ?? 0, skippedStale: 0, skippedOversize: 0 })
        }
        return Response.json({ deleted: 0 })
      })
      const ns = { idFromName: (name: string) => name, get: () => ({ fetch: doStubFetch }) }
      const kvGet = vi.fn(() => { throw new Error('KV should not be called on DO hit') })

      const app = new Hono()
      app.get('/', async (c) => {
        const session = await startPluginStateRequest(c, APP_ID, 'device-1')
        return c.json({ served: Boolean(session), appId: session?.appId ?? null })
      })
      const res = await app.request('https://plugin.eu.capgo.app/', undefined, {
        ENV_NAME: 'capgo_plugin-eu-prod',
        PLUGIN_STATE: { get: kvGet },
        PLUGIN_STATE_REGION_DO: ns,
      })
      expect(await res.json()).toEqual({ served: true, appId: APP_ID })
      expect(kvGet).not.toHaveBeenCalled()
      expect(doPaths).toEqual(['/get'])
      const warmedEntry = [...entries.entries()].find(([url]) => url.includes('/.plugin-state-app-v2'))?.[1]
      expect(warmedEntry).toBeTruthy()
      const sMaxAgeMatch = warmedEntry?.headers.get('Cache-Control')?.match(/s-maxage=(\d+)/)
      expect(sMaxAgeMatch).not.toBeNull()
      expect(Number(sMaxAgeMatch?.[1])).toBeGreaterThan(0)
      expect(Number(sMaxAgeMatch?.[1])).toBeLessThanOrEqual(120)
    }
  })

  it('deletes stale DO entries on pointer generation mismatch and backfills current revision from KV', async () => {
    resetPluginStateMemory()
    createStubCaches()
    const appKey = await pluginStateAppKey(APP_ID)
    const doCalls: string[] = []
    const doDeletes: string[][] = []
    const doPuts: Array<{ cacheKey: string, revision: string | null }> = []
    const ns = {
      idFromName: (name: string) => name,
      get: () => ({
        fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = new URL(String(input))
          doCalls.push(url.pathname)
          const payload = JSON.parse(String(init?.body ?? '{}')) as { cacheKey?: string, cacheKeys?: string[], docs?: Array<{ cacheKey: string, revision: string | null }> }
          if (url.pathname === '/get')
            return Response.json({ hit: true, doc: { cacheKey: payload.cacheKey, revision: '42', body: JSON.stringify({ v: appDoc() }), updatedAt: Date.now() } })
          if (url.pathname === '/delete') {
            doDeletes.push(payload.cacheKeys ?? [])
            return Response.json({ deleted: payload.cacheKeys?.length ?? 0 })
          }
          doPuts.push(...(payload.docs ?? []))
          return Response.json({ stored: payload.docs?.length ?? 0, skippedStale: 0, skippedOversize: 0 })
        },
      }),
    }
    const kvGet = vi.fn(() => appDoc())
    const app = new Hono()
    app.get('/', async (c) => {
      const session = await startPluginStateRequest(c, APP_ID, 'device-1')
      return c.json({ served: Boolean(session) })
    })

    // Cold pointer ('50') vs stale DO revision ('42'): deletes stale DO entry, reads KV, and backfills DO '50'.
    publishedGenerationState.current = '50'
    const staleRes = await app.request('https://plugin.eu.capgo.app/', undefined, {
      ENV_NAME: 'capgo_plugin-eu-prod',
      PLUGIN_STATE: { get: kvGet },
      PLUGIN_STATE_REGION_DO: ns,
    })
    expect(await staleRes.json()).toEqual({ served: true })
    expect(doCalls).toContain('/get')
    expect(doDeletes).toContainEqual([appKey])
    expect(kvGet).toHaveBeenCalledTimes(1)
    expect(doPuts).toContainEqual(expect.objectContaining({ cacheKey: appKey, revision: '50' }))
  })

  it('evicts DO when reconcileDocument sees superseded generation and skips DO put when cache write fails', async () => {
    resetPluginStateMemory()
    createStubCaches()
    const appKey = await pluginStateAppKey(APP_ID)
    const doPaths: string[] = []
    const ns = {
      idFromName: (name: string) => name,
      get: () => ({
        fetch: async (input: RequestInfo | URL) => {
          const path = new URL(String(input)).pathname
          doPaths.push(path)
          if (path === '/get')
            return Response.json({ hit: false, doc: null })
          if (path === '/delete')
            return Response.json({ deleted: 1 })
          return Response.json({ stored: 1, skippedStale: 0, skippedOversize: 0 })
        },
      }),
    }
    const kvGet = vi.fn(() => appDoc())
    const app = new Hono()
    app.get('/', async (c) => {
      const session = await startPluginStateRequest(c, APP_ID, 'device-1')
      return c.json({ served: Boolean(session) })
    })

    // Read generation '42', then reconcile sees newer '99' -> superseded -> deletes DO instead of putting.
    publishedGenerationState.current = '42'
    publishedGenerationState.onReadGeneration = () => '99'
    const supRes = await app.request('https://plugin.eu.capgo.app/', undefined, {
      ENV_NAME: 'capgo_plugin-eu-prod',
      PLUGIN_STATE: { get: kvGet },
      PLUGIN_STATE_REGION_DO: ns,
    })
    expect(await supRes.json()).toEqual({ served: true })
    expect(doPaths).toContain('/delete')
    expect(doPaths).not.toContain('/put')

    // Local cache put throws -> (!docStored && !pointerStored) returns 'not_cached' without putting to DO.
    resetPluginStateMemory()
    const { cache } = createStubCaches()
    cache.put.mockImplementation(async () => { throw new Error('cache write disabled') })
    doPaths.length = 0
    publishedGenerationState.current = '42'
    publishedGenerationState.onReadGeneration = null
    const noCacheRes = await app.request('https://plugin.eu.capgo.app/', undefined, {
      ENV_NAME: 'capgo_plugin-eu-prod',
      PLUGIN_STATE: { get: kvGet },
      PLUGIN_STATE_REGION_DO: ns,
    })
    expect(await noCacheRes.json()).toEqual({ served: true })
    expect(doPaths).not.toContain('/put')
    expect(appKey).toBeTruthy()
  })

  it('syncs prewarmed app state to DO without a cached pointer and skips when a newer pointer is already live', async () => {
    resetPluginStateMemory()
    const { cache } = createStubCaches()
    const appKey = await pluginStateAppKey(APP_ID)
    const calls: Array<{ path: string, body: unknown }> = []
    const ns = {
      idFromName: (name: string) => name,
      get: () => ({
        fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
          const path = new URL(String(input)).pathname
          const body = JSON.parse(String(init?.body ?? '{}'))
          calls.push({ path, body })
          if (path === '/delete_app')
            return Response.json({ deleted: 2 })
          return Response.json({ stored: 1, skippedStale: 0, skippedOversize: 0 })
        },
      }),
    }

    const helper = new CacheHelper({
      req: { url: 'https://plugin.eu.capgo.app/' },
      env: { ENV_NAME: 'capgo_plugin-eu-prod' },
    } as any)
    await helper.putSerializedJson(
      helper.buildRequest('/.plugin-state-app-v2', { app_id: APP_ID }),
      JSON.stringify({ v: appDoc() }),
      3600,
      { tags: [pluginStateAppCacheTag(APP_ID)], headers: { 'X-Plugin-State-Revision': '50' } },
    )
    expect(cache.put).toHaveBeenCalled()

    const c = {
      req: { url: 'https://plugin.eu.capgo.app/plugin_state/prewarm' },
      env: { ENV_NAME: 'capgo_plugin-eu-prod', PLUGIN_STATE_REGION_DO: ns },
    } as any
    await syncPrewarmedAppToRegionDo(c, APP_ID, '50')
    expect(calls.map(entry => entry.path)).toEqual(['/delete_app', '/put'])
    expect(calls[1]!.body).toMatchObject({
      docs: [{ appId: APP_ID, cacheKey: appKey, revision: '50' }],
    })

    // Newer pointer already live ('60') -> skip prewarm DO sync completely.
    calls.length = 0
    await seedPointerCache(appKey, '60')
    await syncPrewarmedAppToRegionDo(c, APP_ID, '50')
    expect(calls).toEqual([])
  })

  it('fails open to R2/KV when regional DO misses, errors, or times out, and backfills DO', async () => {
    for (const mode of ['miss', 'error', 'timeout'] as const) {
      resetPluginStateMemory()
      createStubCaches()
      const appKey = await pluginStateAppKey(APP_ID)
      await seedPointerCache(appKey, '42')
      publishedGenerationState.current = '42'

      const doPuts: Array<{ cacheKey: string, revision: string | null, body: string }> = []
      const ns = {
        idFromName: (name: string) => name,
        get: () => ({
          fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = new URL(String(input))
            if (url.pathname === '/get') {
              if (mode === 'error')
                throw new Error('DO down')
              if (mode === 'timeout') {
                return await new Promise<Response>((_resolve, reject) => {
                  init?.signal?.addEventListener('abort', () => reject(new Error('timeout')))
                })
              }
              return Response.json({ hit: false, doc: null })
            }
            if (url.pathname === '/put') {
              const payload = JSON.parse(String(init?.body ?? '{}')) as { docs?: Array<{ cacheKey: string, revision: string | null, body: string }> }
              doPuts.push(...(payload.docs ?? []))
              return Response.json({ stored: payload.docs?.length ?? 0, skippedStale: 0, skippedOversize: 0 })
            }
            return Response.json({ deleted: 0 })
          },
        }),
      }
      const kvGet = vi.fn(() => appDoc())
      const app = new Hono()
      app.get('/', async (c) => {
        const session = await startPluginStateRequest(c, APP_ID, 'device-1')
        return c.json({ served: Boolean(session) })
      })
      const res = await app.request('https://plugin.eu.capgo.app/', undefined, {
        ENV_NAME: 'capgo_plugin-eu-prod',
        PLUGIN_STATE: { get: kvGet },
        PLUGIN_STATE_REGION_DO: ns,
      })
      expect(await res.json(), mode).toEqual({ served: true })
      expect(kvGet).toHaveBeenCalledTimes(1)
      expect(doPuts.length, mode).toBeGreaterThanOrEqual(1)
      expect(doPuts[0]!.cacheKey).toBe(appKey)
    }
  })

  it('bypasses regional DO reads and writes when PLUGIN_STATE_REGION_DO_ENABLED or PLUGIN_STATE_REGION_DO is off', async () => {
    for (const [envProp, stubKey] of [
      [{ PLUGIN_STATE_REGION_DO_ENABLED: 'off' }, null],
      [{}, 'PLUGIN_STATE_REGION_DO'],
      [{ PLUGIN_STATE_REGION_DO: 'off' }, null],
    ] as const) {
      resetPluginStateMemory()
      if (stubKey)
        vi.stubEnv(stubKey, 'off')
      createStubCaches()

      const doStubFetch = vi.fn()
      const ns = { idFromName: (name: string) => name, get: () => ({ fetch: doStubFetch }) }
      const kvGet = vi.fn(() => appDoc())
      const app = new Hono()
      app.get('/', async (c) => {
        const session = await startPluginStateRequest(c, APP_ID, 'device-1')
        return c.json({ served: Boolean(session) })
      })
      const res = await app.request('https://plugin.eu.capgo.app/', undefined, {
        PLUGIN_STATE: { get: kvGet },
        PLUGIN_STATE_REGION_DO: ns,
        ...envProp,
      })
      expect(await res.json()).toEqual({ served: true })
      expect(doStubFetch).not.toHaveBeenCalled()
      expect(kvGet).toHaveBeenCalledTimes(1)
      if (stubKey)
        vi.unstubAllEnvs()
      vi.stubEnv('PLUGIN_STATE_KV', 'on')
      vi.stubEnv('PLUGIN_STATE_KV_AUTHORITATIVE', 'true')
      vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    }
  })
})

describe('plugin state format key and hash parity', () => {
  async function referenceSha256Hex(value: string): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
  }

  it('matches reference generation validation across int64 boundaries and invalid inputs', () => {
    const refIsGen = (value: unknown): boolean =>
      typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= 9223372036854775807n
    const samples: unknown[] = [
      '',
      '0',
      '01',
      '1',
      '42',
      '999999999999999999',
      '9223372036854775806',
      '9223372036854775807',
      '9223372036854775808',
      '9999999999999999999',
      '10000000000000000000',
      '-1',
      '+1',
      '1a',
      ' 1',
      1,
      null,
      undefined,
    ]
    for (const sample of samples)
      expect(isPluginStateGeneration(sample), String(sample)).toBe(refIsGen(sample))
  })

  it('matches reference encodeURIComponent and WebCrypto SHA-256 outputs across ASCII, UTF-8, and length boundaries', async () => {
    const encoder = new TextEncoder()
    async function refBoundKey(prefix: string, rest: string): Promise<string> {
      const key = `${prefix}${rest}`
      if (encoder.encode(key).length <= 512)
        return key
      return `${prefix}#${await referenceSha256Hex(rest)}`
    }

    // All 128 ASCII characters round-trip identically to encodeURIComponent.
    const allAscii = Array.from({ length: 128 }, (_, i) => String.fromCharCode(i)).join('')
    expect(await pluginStateAppKey(allAscii)).toBe(await refBoundKey('ps1:a:', encodeURIComponent(allAscii)))

    // Test around the 170-char fast-path guard, 160-char app prefix cap, and 512-byte KV cap.
    const appSamples = [
      'com.example.simple',
      'com.example.with space/and:colon?query=1&x=2',
      'com.example.café.😀',
      'a'.repeat(160),
      'a'.repeat(161),
      'a'.repeat(506), // ps1:a: (6) + 506 = 512 exact
      'a'.repeat(507), // ps1:a: (6) + 507 = 513 overflow
      'é'.repeat(85), // encoded 510 bytes -> total 516 overflow
      '界'.repeat(200),
    ]
    for (const appId of appSamples) {
      const expectedApp = await refBoundKey('ps1:a:', encodeURIComponent(appId))
      expect(await pluginStateAppKey(appId)).toBe(expectedApp)

      const encodedApp = encodeURIComponent(appId)
      const expectedPart = encodedApp.length <= 160 ? encodedApp : `#${await referenceSha256Hex(appId)}`
      expect(await pluginStateVersionKeyPrefix(appId)).toBe(`ps1:v:${expectedPart}:`)
      expect(await pluginStateDeviceKeyPrefix(appId)).toBe(`ps1:d:${expectedPart}:`)

      for (const name of ['1.0.0', '1.0.0+build/café😀', 'v'.repeat(400), '界'.repeat(100)]) {
        expect(await pluginStateVersionKey(appId, name)).toBe(await refBoundKey(`ps1:v:${expectedPart}:`, encodeURIComponent(name)))
        expect(await pluginStateDeviceKey(appId, name)).toBe(await refBoundKey(`ps1:d:${expectedPart}:`, encodeURIComponent(name)))
      }
    }

    // Immutable key parity including cold, repeated cache hits, and >1024-entry LRU rollover.
    for (const logicalKey of ['ps1:a:com.example.app', 'ps1:m:12345', 'ps1:a:café😀', 'x'.repeat(1200)]) {
      const expected = `ps1:i:00000000000000000042:${await referenceSha256Hex(logicalKey)}`
      expect(await pluginStateImmutableKey(logicalKey, '42')).toBe(expected)
      expect(await pluginStateImmutableKey(logicalKey, '42')).toBe(expected)
    }
    for (let i = 0; i < 1100; i++) {
      const logicalKey = `ps1:a:com.example.lru.${i}`
      const actual = await pluginStateImmutableKey(logicalKey, '1')
      if (i === 0 || i === 1099)
        expect(actual).toBe(`ps1:i:00000000000000000001:${await referenceSha256Hex(logicalKey)}`)
    }
    // Evicted key recomputes identically.
    expect(await pluginStateImmutableKey('ps1:a:com.example.lru.0', '1')).toBe(
      `ps1:i:00000000000000000001:${await referenceSha256Hex('ps1:a:com.example.lru.0')}`,
    )
  })
})
