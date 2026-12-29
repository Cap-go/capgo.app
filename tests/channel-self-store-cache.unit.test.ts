import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'
import {
  deleteChannelSelfOverride,
  getChannelSelfOverride,
  setChannelSelfOverride,
} from '../backend/functions/_backend/plugin_runtime/utils/channelSelfStore.ts'
import { getEffectiveDeviceChannelNamePostgres } from '../backend/functions/_backend/plugin_runtime/utils/pg.ts'
import { isPluginStateAuthoritative, isPluginStateShared } from '../backend/functions/_backend/plugin_runtime/utils/pluginStateSwitch.ts'
import {
  getChannelSelfOverride as getBackendChannelSelfOverride,
} from '../backend/functions/_backend/utils/channelSelfStore.ts'

function createMemoryCache() {
  const store = new Map<string, Response>()
  const keyOf = (key: RequestInfo | URL) => key instanceof Request ? key.url : String(key)
  return {
    store,
    match: vi.fn(async (key: RequestInfo | URL) => store.get(keyOf(key))?.clone()),
    put: vi.fn(async (key: RequestInfo | URL, response: Response) => {
      store.set(keyOf(key), response.clone())
    }),
    delete: vi.fn(async (key: RequestInfo | URL) => store.delete(keyOf(key))),
  }
}

function createFakeKv() {
  const values = new Map<string, string>()
  return {
    values,
    get: vi.fn(async (key: string) => {
      const raw = values.get(key)
      return raw ? JSON.parse(raw) : null
    }),
    put: vi.fn(async (key: string, value: string) => {
      values.set(key, value)
    }),
    delete: vi.fn(async (key: string) => {
      values.delete(key)
    }),
  }
}

describe('channelSelfStore negative cache and plugin-version gating', () => {
  let cache: ReturnType<typeof createMemoryCache>
  let kv: ReturnType<typeof createFakeKv>

  beforeEach(() => {
    cache = createMemoryCache()
    kv = createFakeKv()
    vi.stubGlobal('caches', { open: async () => cache })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('caches null KV misses in Cache API and updates cleanly on set/delete (plugin_runtime)', async () => {
    const app = new Hono()
    app.get('/', async (c) => {
      const first = await getChannelSelfOverride(c as any, 'com.example.app', 'device-1')
      const second = await getChannelSelfOverride(c as any, 'com.example.app', 'device-1')
      expect(first).toBeNull()
      expect(second).toBeNull()
      expect(kv.get).toHaveBeenCalledTimes(1)

      // Setting an override overwrites the negative Cache API entry immediately.
      await setChannelSelfOverride(c as any, 'com.example.app', 'device-1', {
        app_id: 'com.example.app',
        device_id: 'device-1',
        channel_id: { id: 42 },
      })
      const afterSet = await getChannelSelfOverride(c as any, 'com.example.app', 'device-1')
      expect(afterSet?.channel_id.id).toBe(42)
      expect(afterSet?.is_device_self_set).toBeUndefined()
      expect(JSON.parse(kv.values.get('channel_self:v1:com.example.app:device-1')!)).not.toHaveProperty('is_device_self_set')
      expect(kv.get).toHaveBeenCalledTimes(1)

      // Mirrored console/API overrides carry is_device_self_set: false through KV and cache.
      await setChannelSelfOverride(c as any, 'com.example.app', 'device-1', {
        app_id: 'com.example.app',
        device_id: 'device-1',
        channel_id: { id: 42 },
        is_device_self_set: false,
      })
      const afterForcedSet = await getChannelSelfOverride(c as any, 'com.example.app', 'device-1')
      expect(afterForcedSet?.is_device_self_set).toBe(false)
      expect(JSON.parse(kv.values.get('channel_self:v1:com.example.app:device-1')!).is_device_self_set).toBe(false)

      // New device self-set writes carry is_device_self_set: true through KV and cache.
      await setChannelSelfOverride(c as any, 'com.example.app', 'device-1', {
        app_id: 'com.example.app',
        device_id: 'device-1',
        channel_id: { id: 42 },
        is_device_self_set: true,
      })
      const afterSelfSet = await getChannelSelfOverride(c as any, 'com.example.app', 'device-1')
      expect(afterSelfSet?.is_device_self_set).toBe(true)
      expect(JSON.parse(kv.values.get('channel_self:v1:com.example.app:device-1')!).is_device_self_set).toBe(true)

      // Deleting removes the Cache API entry; next read hits KV once and caches the miss again.
      await deleteChannelSelfOverride(c as any, 'com.example.app', 'device-1')
      const afterDelete1 = await getChannelSelfOverride(c as any, 'com.example.app', 'device-1')
      const afterDelete2 = await getChannelSelfOverride(c as any, 'com.example.app', 'device-1')
      expect(afterDelete1).toBeNull()
      expect(afterDelete2).toBeNull()
      expect(kv.get).toHaveBeenCalledTimes(2)
      return c.json({ ok: true })
    })

    const res = await app.request('https://plugin.eu.capgo.app/', undefined, { CHANNEL_SELF_STORE: kv })
    expect(res.status).toBe(200)
  })

  it('does not cache negative misses when KV throws an error', async () => {
    kv.get.mockRejectedValueOnce(new Error('kv blip'))
    const app = new Hono()
    app.get('/', async (c) => {
      expect(await getChannelSelfOverride(c as any, 'com.example.app', 'device-err')).toBeNull()
      expect(await getChannelSelfOverride(c as any, 'com.example.app', 'device-err')).toBeNull()
      expect(kv.get).toHaveBeenCalledTimes(2)
      return c.json({ ok: true })
    })
    const res = await app.request('https://plugin.eu.capgo.app/', undefined, { CHANNEL_SELF_STORE: kv })
    expect(res.status).toBe(200)
  })

  it('caches null KV misses in backend utils channelSelfStore too', async () => {
    const app = new Hono()
    app.get('/', async (c) => {
      expect(await getBackendChannelSelfOverride(c as any, 'com.example.app', 'device-2')).toBeNull()
      expect(await getBackendChannelSelfOverride(c as any, 'com.example.app', 'device-2')).toBeNull()
      expect(kv.get).toHaveBeenCalledTimes(1)
      return c.json({ ok: true })
    })
    const res = await app.request('https://api.capgo.app/', undefined, { CHANNEL_SELF_STORE: kv })
    expect(res.status).toBe(200)
  })

  it('skips CHANNEL_SELF_STORE KV in getEffectiveDeviceChannelNamePostgres for modern plugins (>= x.34.0)', async () => {
    const fakePgSession = mockPgClient(async () => ({ rows: [{ id: 1, name: 'production' }] })) as any

    const app = new Hono()
    app.get('/', async (c) => {
      // Modern plugins store channel overrides locally and never write to CHANNEL_SELF_STORE.
      await getEffectiveDeviceChannelNamePostgres(c, 'com.example.app', 'device-mod', 'production', 'ios', false, fakePgSession, { pluginVersion: '7.40.0' })
      await getEffectiveDeviceChannelNamePostgres(c, 'com.example.app', 'device-mod', 'production', 'ios', false, fakePgSession, { pluginVersion: '8.0.0' })
      await getEffectiveDeviceChannelNamePostgres(c, 'com.example.app', 'device-mod', 'production', 'ios', false, fakePgSession, { pluginVersion: '6.34.0' })
      expect(kv.get).not.toHaveBeenCalled()

      // Legacy plugins (< x.34.0) or missing pluginVersion still consult CHANNEL_SELF_STORE.
      await getEffectiveDeviceChannelNamePostgres(c, 'com.example.app', 'device-legacy', 'production', 'ios', false, fakePgSession, { pluginVersion: '7.33.9' })
      expect(kv.get).toHaveBeenCalledTimes(1)

      await getEffectiveDeviceChannelNamePostgres(c, 'com.example.app', 'device-unknown', 'production', 'ios', false, fakePgSession)
      expect(kv.get).toHaveBeenCalledTimes(2)

      await getEffectiveDeviceChannelNamePostgres(c, 'com.example.app', 'device-unparseable', 'production', 'ios', false, fakePgSession, { pluginVersion: 'not-semver' })
      expect(kv.get).toHaveBeenCalledTimes(3)
      return c.json({ ok: true })
    })

    const res = await app.request('https://plugin.eu.capgo.app/', undefined, { CHANNEL_SELF_STORE: kv })
    expect(res.status).toBe(200)
  })
})

describe('PLUGIN_STATE_KV_AUTHORITATIVE default', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('defaults to authoritative (true) when unset, shares at 100% KV, and supports false opt-out', async () => {
    const app = new Hono()
    app.get('/', c => c.json({
      authoritative: isPluginStateAuthoritative(c),
      shared: isPluginStateShared(c),
    }))

    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    const fullDefault = await (await app.request('/', undefined, { PLUGIN_STATE: {} })).json()
    expect(fullDefault).toEqual({ authoritative: true, shared: true })

    vi.stubEnv('PLUGIN_STATE_KV', '25%')
    const partialCanary = await (await app.request('/', undefined, { PLUGIN_STATE: {} })).json()
    expect(partialCanary).toEqual({ authoritative: true, shared: false })

    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('PLUGIN_STATE_KV_AUTHORITATIVE', 'false')
    const optOut = await (await app.request('/', undefined, { PLUGIN_STATE: {} })).json()
    expect(optOut).toEqual({ authoritative: false, shared: false })
  })
})
