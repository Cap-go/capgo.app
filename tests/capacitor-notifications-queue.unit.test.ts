import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CapgoNotificationsPlugin } from '../packages/capacitor-notifications/src/definitions.ts'

const native = vi.hoisted(() => ({
  listeners: new Map<string, (payload: unknown) => void>(),
  setBadge: vi.fn(async () => {}),
}))

vi.mock('@capacitor/core', () => ({
  Capacitor: { getPlatform: () => 'ios' },
  registerPlugin: () => ({
    addListener: async (name: string, handler: (payload: unknown) => void) => {
      native.listeners.set(name, handler)
      return { remove: async () => {} }
    },
    getBadge: async () => ({ count: 0 }),
    setBadge: native.setBadge,
    getNativeInstallId: async () => ({ nativeInstallId: 'install' }),
    getAppInfo: async () => ({ version: '1' }),
    checkPermissions: async () => ({ receive: 'granted' }),
  }),
}))

const config = { appId: 'com.example.a', serverUrl: 'https://a.example.test' }
const registration = { recipientKey: 'recipient', deviceKey: 'device', eventProof: 'proof', externalId: 'external', platform: 'ios' as const }
const storage = new Map<string, string>()
const calls: string[] = []
const misrouted: string[] = []
let plugin: CapgoNotificationsPlugin
let respond: (id: string) => Response | Promise<Response>
const ok = () => Response.json({})
function offline(): never {
  throw new TypeError('Failed to fetch')
}

function event(eventId: string, appId = config.appId) {
  return { ...registration, appId, event: 'opened', eventId, campaignId: 'campaign', notificationId: eventId, nativeInstallId: 'install', occurredAt: '2026-01-01T00:00:00Z', attempts: 0 }
}

function seed(count: number, appId = config.appId, attempts = 0) {
  storage.set(`capgo.notifications.registration.v1.${appId}`, JSON.stringify({ ...registration, appId }))
  const events = Array.from({ length: count }, (_, i) => ({ ...event(String(i), appId), attempts }))
  storage.set(`capgo.notifications.events.v1.${appId}`, JSON.stringify(events))
}

function pending(appId = config.appId) {
  return JSON.parse(storage.get(`capgo.notifications.events.v1.${appId}`)!) as ReturnType<typeof event>[]
}

beforeEach(async () => {
  vi.resetModules()
  native.listeners.clear()
  native.setBadge.mockClear()
  calls.length = 0
  misrouted.length = 0
  storage.clear()
  respond = ok
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  })
  vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body))
    const id = body.eventId ?? url.split('/').pop()
    calls.push(id)
    if (new URL(url).hostname !== `${body.appId.split('.').pop()}.example.test`)
      misrouted.push(id)
    return respond(id)
  })
  plugin = (await import('../packages/capacitor-notifications/src/index.ts')).CapgoNotifications
})

afterEach(() => {
  vi.unstubAllGlobals()
  expect(misrouted).toEqual([])
})

describe('notification event replay', () => {
  it('keeps unsent attempts intact and retries immediately on the next explicit sync', async () => {
    seed(10)
    respond = offline
    await plugin.configure(config)
    expect(calls).toEqual(['0', 'sync'])
    expect(pending().map(e => e.attempts)).toEqual([...Array.from({ length: 9 }, () => 0), 1])
    respond = ok
    expect(await plugin.sync()).toMatchObject({ pendingEvents: 0 })
    expect(calls.slice(2)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', 'sync'])
  })

  it('also bounds registration and leaves explicit sync errors observable', async () => {
    await plugin.configure(config)
    native.listeners.get('registration')!({ value: 'token' })
    seed(3)
    respond = id => id === 'register' ? Response.json(registration) : offline()
    await plugin.register({ ...config, externalId: 'external', identityProof: 'identity' })
    expect(calls).toEqual(['register', '0', 'sync'])
    await expect(plugin.sync()).rejects.toThrow('Failed to fetch')
    expect(calls.slice(3)).toEqual(['1', '2', '0', 'sync'])
  })

  it('uses a successful badge sync to resume after a single dropped request', async () => {
    seed(3)
    respond = id => calls.length === 1 ? offline() : id === 'sync' ? Response.json({ badge: 3, badgeRevision: 7 }) : ok()
    await plugin.configure(config)
    expect(calls).toEqual(['0', 'sync', '1', '2', '0', 'badge:badge_applied:com.example.a:device:7:3'])
    expect(native.setBadge).toHaveBeenCalledWith({ count: 3 })
    expect(pending()).toEqual([])
  })

  it('does not strand the rest of the queue behind a persistently failing event', async () => {
    seed(3)
    respond = id => id === '0' || id === 'sync' ? offline() : ok()
    await plugin.configure(config)
    await plugin.configure(config)
    expect(calls).toEqual(['0', 'sync', '1', '2', '0', 'sync'])
    expect(pending()).toMatchObject([{ eventId: '0', attempts: 2 }])
  })

  it('keeps HTTP and parsing failures local and records only attempted retries', async () => {
    seed(5)
    respond = (id) => {
      if (id === '0')
        return new Response('', { status: 401 })
      if (id === '1')
        return new Response('', { status: 503 })
      if (id === '2')
        return new Response('invalid json')
      return offline()
    }
    await plugin.configure(config)
    expect(calls).toEqual(['0', '1', '2', '3', 'sync'])
    expect(pending().map(e => [e.eventId, e.attempts])).toEqual([['1', 1], ['2', 1], ['4', 0], ['3', 1]])
  })

  it('retires the fifth failure and skips exhausted legacy entries', async () => {
    seed(1, config.appId, 4)
    respond = offline
    await plugin.configure(config)
    expect(pending()).toEqual([])
    seed(1, config.appId, 8)
    await plugin.configure(config)
    seed(1)
    respond = ok
    await plugin.configure(config)
    expect(calls).toEqual(['0', 'sync', 'sync', '0', 'sync'])
    expect(pending()).toEqual([])
  })

  it('drains three bounded batches on a healthy startup', async () => {
    seed(512)
    await plugin.configure(config)
    expect(calls.indexOf('sync')).toBe(100)
    expect(new Set(calls).size).toBe(151)
    expect(pending()).toHaveLength(362)
    expect(pending()[0].eventId).toBe('150')
  })

  it('sends concurrent new IDs once and coalesces an in-flight duplicate', async () => {
    await plugin.configure(config)
    const gate = Promise.withResolvers<Response>()
    respond = id => id === 'a' ? gate.promise : ok()
    const first = plugin.trackOpened(event('a'))
    await vi.waitFor(() => expect(calls).toEqual(['a']))
    const others = ['b', 'c', 'a', 'c'].map(id => plugin.trackOpened(event(id)))
    gate.resolve(ok())
    await Promise.all([first, ...others])
    expect(calls).toEqual(['a', 'b', 'c'])
    expect(pending()).toEqual([])
  })

  it('keeps concurrent payload changes and new events after a dropped request', async () => {
    seed(1, config.appId, 2)
    const gate = Promise.withResolvers<Response>()
    respond = id => id === '0' ? gate.promise : offline()
    const configuring = plugin.configure(config)
    await vi.waitFor(() => expect(calls).toEqual(['0']))
    const added = ['a', '0', 'b'].map(id => plugin.trackOpened({ ...event(id), eventProof: 'new' }))
    gate.reject(new TypeError('offline'))
    await Promise.all([configuring, ...added])
    expect(calls).toEqual(['0', 'sync'])
    expect(pending()).toMatchObject([{ eventId: 'a', attempts: 0 }, { eventId: 'b', attempts: 0 }, { eventId: '0', attempts: 3, eventProof: 'new' }])
  })

  it('lets an explicit sync retry even when it joined a failing startup pass', async () => {
    seed(2)
    const gate = Promise.withResolvers<Response>()
    respond = () => calls.length === 1 ? gate.promise : ok()
    const startup = plugin.configure(config)
    await vi.waitFor(() => expect(calls).toEqual(['0']))
    const sync = plugin.sync()
    await Promise.resolve()
    await Promise.resolve()
    gate.reject(new TypeError('offline'))
    await startup
    expect(await sync).toMatchObject({ pendingEvents: 0 })
    expect(calls.filter(id => id !== 'sync')).toEqual(['0', '1', '0'])
    expect(calls.filter(id => id === 'sync')).toHaveLength(2)
  })

  it('keeps new IDs beyond a full in-flight batch for the next pass', async () => {
    seed(50)
    storage.delete(`capgo.notifications.registration.v1.${config.appId}`)
    const gate = Promise.withResolvers<Response>()
    respond = () => calls.length === 1 ? gate.promise : ok()
    const startup = plugin.configure(config)
    await vi.waitFor(() => expect(calls).toEqual(['0']))
    const added = ['a', 'b'].map(id => plugin.trackOpened(event(id)))
    gate.resolve(ok())
    await Promise.all([startup, ...added])
    expect(calls).toHaveLength(50)
    expect(pending().map(e => e.eventId)).toEqual(['a', 'b'])
    await plugin.configure(config)
    expect(calls.slice(50)).toEqual(['a', 'b'])
    expect(pending()).toEqual([])
  })

  it('keeps overlapping apps independent even when their event IDs match', async () => {
    const other = { appId: 'com.example.b', serverUrl: 'https://b.example.test' }
    seed(2)
    seed(1, other.appId)
    const gate = Promise.withResolvers<Response>()
    respond = () => calls.length === 1 ? gate.promise : ok()
    const first = plugin.configure(config)
    await vi.waitFor(() => expect(calls).toEqual(['0']))
    await plugin.configure(other)
    expect(calls).toEqual(['0', '0', 'sync'])
    gate.resolve(ok())
    await first
    expect(calls).toEqual(['0', '0', 'sync', '1'])
    expect(pending()).toEqual([])
    expect(pending(other.appId)).toEqual([])
  })
})
