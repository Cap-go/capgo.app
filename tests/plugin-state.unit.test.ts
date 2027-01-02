import type { PluginStateAppDoc, PluginStateChannelRow, PluginStateManifestDoc } from '../backend/functions/_backend/plugin_runtime/utils/pluginStateFormat.ts'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CacheHelper } from '../backend/functions/_backend/plugin_runtime/utils/cache.ts'
import { getAppVersionsByAppIdPg } from '../backend/functions/_backend/plugin_runtime/utils/pg.ts'
import { createPluginStateDatabase, PluginStateMiss, shouldUsePluginState, startPluginStateRequest } from '../backend/functions/_backend/plugin_runtime/utils/pluginState.ts'
import { evalAppVersion, evalChannelById, evalChannelDevice, evalCompatibleChannels, evalDefaultChannel, evalManifestSizeLookup, evalPlanValid } from '../backend/functions/_backend/plugin_runtime/utils/pluginStateEval.ts'
import { pluginStateAppKey, pluginStateDeviceKey, pluginStateImmutableKey, pluginStateVersionKey } from '../backend/functions/_backend/plugin_runtime/utils/pluginStateFormat.ts'
import { parsePluginStateApp } from '../backend/functions/_backend/plugin_runtime/utils/pluginStateValidation.ts'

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

  it('excludes a deleted manifest even when its bundle-name record is stale', () => {
    const version = { id: 11, owner_org: ORG_ID, deleted: false }
    expect(evalManifestSizeLookup(APP_ID, [{ file_hash: 'shared', version_id: null }], { versionName: '1.0.0', version }, new Map([[11, manifest({ deleted: true })]]))).toEqual([])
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

  it('resolves deleted versions for stats while respecting explicit deleted filters', () => {
    const version = { id: 11, owner_org: ORG_ID, deleted: true }
    expect(evalAppVersion(version, undefined)).toEqual({ id: 11, owner_org: ORG_ID })
    expect(evalAppVersion(version, false)).toBeNull()
    expect(evalAppVersion(null, undefined)).toBeNull()
  })
})

describe('state read failures and boundaries', () => {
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
