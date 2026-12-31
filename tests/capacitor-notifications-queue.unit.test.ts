import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CapgoNotificationsPlugin } from '../packages/capacitor-notifications/src/definitions.ts'

const native = vi.hoisted(() => ({
  listeners: new Map<string, (payload: unknown) => void>(),
  registrationListeners: new Set<(payload: unknown) => void>(),
  unregisterPush: vi.fn(async () => {}),
  registerPush: vi.fn(async () => {}),
  requestPermissions: vi.fn(async () => ({ receive: 'denied' })),
  getNativeInstallId: vi.fn(async () => ({ nativeInstallId: 'install' })),
  getBadge: vi.fn(async () => ({ count: 0 })),
  setBadge: vi.fn(async () => {}),
}))

vi.mock('@capacitor/core', () => ({
  Capacitor: { getPlatform: () => 'ios' },
  registerPlugin: () => ({
    addListener: async (name: string, handler: (payload: unknown) => void) => {
      native.listeners.set(name, handler)
      if (name === 'registration')
        native.registrationListeners.add(handler)
      return { remove: async () => { native.registrationListeners.delete(handler) } }
    },
    getBadge: native.getBadge,
    setBadge: native.setBadge,
    clearBadge: native.setBadge,
    getNativeInstallId: native.getNativeInstallId,
    getAppInfo: async () => ({ version: '1' }),
    checkPermissions: async () => ({ receive: 'granted' }),
    requestPermissions: native.requestPermissions,
    unregisterPush: native.unregisterPush,
    registerPush: native.registerPush,
  }),
}))

const config = { appId: 'com.example.a', serverUrl: 'https://a.example.test' }
const registration = { recipientKey: 'recipient', deviceKey: 'device', eventProof: 'proof', externalId: 'external', platform: 'ios' as const }
const storage = new Map<string, string>()
const session = new Map<string, string>()
const calls: string[] = []
const requests: Record<string, unknown>[] = []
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

async function reloadPlugin() {
  vi.resetModules()
  plugin = (await import('../packages/capacitor-notifications/src/index.ts')).CapgoNotifications
}

function blockQueueGrowth() {
  const key = `capgo.notifications.events.v1.${config.appId}`
  const limit = storage.get(key)!.length
  const original = localStorage.setItem
  return vi.spyOn(localStorage, 'setItem').mockImplementation((name, value) => {
    if (name === key && value.length > limit)
      throw new Error('quota')
    original(name, value)
  })
}

beforeEach(async () => {
  vi.resetModules()
  native.listeners.clear()
  native.registrationListeners.clear()
  native.registerPush.mockClear()
  native.unregisterPush.mockClear()
  native.requestPermissions.mockReset()
  native.setBadge.mockClear()
  native.getBadge.mockResolvedValue({ count: 0 })
  requests.length = 0
  calls.length = 0
  misrouted.length = 0
  storage.clear()
  session.clear()
  respond = ok
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    removeItem: (key: string) => storage.delete(key),
    setItem: (key: string, value: string) => storage.set(key, value),
  })
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => session.get(key) ?? null,
    removeItem: (key: string) => session.delete(key),
    setItem: (key: string, value: string) => session.set(key, value),
  })
  vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body))
    const id = body.eventId ?? url.split('/').pop()
    calls.push(id)
    requests.push(body)
    const host = id === 'other' ? 'other' : body.appId.split('.').pop()
    if (new URL(url).hostname !== `${host}.example.test`)
      misrouted.push(id)
    return respond(id)
  })
  plugin = (await import('../packages/capacitor-notifications/src/index.ts')).CapgoNotifications
})

afterEach(() => {
  vi.restoreAllMocks()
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
    expect(calls.slice(2)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', 'sync', '0'])
  })

  it('also bounds registration and leaves explicit sync errors observable', async () => {
    await plugin.configure(config)
    native.listeners.get('registration')!({ value: 'token' })
    seed(3)
    respond = id => id === 'register' ? Response.json(registration) : offline()
    await plugin.register({ ...config, externalId: 'external', identityProof: 'identity' })
    expect(calls).toEqual(['register', '0', 'sync'])
    await expect(plugin.sync()).rejects.toThrow('Failed to fetch')
    expect(calls.slice(3)).toEqual(['1', '2', 'sync'])
    expect(pending().map(e => e.attempts)).toEqual([1, 1, 1])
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
    expect(calls).toEqual(['0', 'sync', '1', '2', 'sync'])
    expect(pending()).toMatchObject([{ eventId: '0', attempts: 1 }])
    await expect(plugin.sync()).rejects.toThrow('Failed to fetch')
    expect(pending()).toMatchObject([{ eventId: '0', attempts: 1 }])
    expect(calls.slice(5)).toEqual(['sync'])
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
    respond = ok
    expect(await plugin.sync()).toMatchObject({ pendingEvents: 0 })
    expect(calls.slice(2)).toEqual(['a', 'b', 'sync', '0'])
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
    storage.set(`capgo.notifications.events.v1.${config.appId}`, JSON.stringify(pending().map(e => ({ ...e, externalId: undefined, nativeInstallId: undefined }))))
    storage.set(`capgo.notifications.badge.v1.${config.appId}`, JSON.stringify({ appId: config.appId, badge: 1, badgeRevision: 10 }))
    native.getBadge.mockResolvedValue({ count: 1 })
    const gate = Promise.withResolvers<Response>()
    respond = () => calls.length === 1 ? gate.promise : ok()
    const first = plugin.configure(config)
    await vi.waitFor(() => expect(calls).toEqual(['0']))
    native.getBadge.mockResolvedValue({ count: 2 })
    await plugin.configure(other)
    expect(calls).toEqual(['0', '0', 'sync'])
    gate.resolve(ok())
    await first
    expect(calls).toEqual(['0', '0', 'sync', '1'])
    expect(pending()).toEqual([])
    expect(pending(other.appId)).toEqual([])
    expect(requests.at(-1)).toMatchObject({ externalId: 'external', badge: 1, badgeRevision: 10 })
  })

  it('charges only one attempt during a slow 503 outage across configure and register', async () => {
    await plugin.configure(config)
    native.listeners.get('registration')!({ value: 'token' })
    seed(3)
    let now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    respond = (id) => {
      if (id === 'register')
        return Response.json(registration)
      if (id === 'sync')
        return ok()
      now += 10_000
      return new Response('unavailable', { status: 503 })
    }
    await plugin.configure(config)
    await plugin.register({ ...config, externalId: 'external', identityProof: 'identity' })
    expect(calls).toEqual(['0', '1', '2', 'sync', 'register', 'sync'])
    expect(pending().map(e => e.attempts)).toEqual([1, 1, 1])
    respond = ok
    expect(await plugin.sync()).toMatchObject({ pendingEvents: 0 })
    expect(calls.slice(-4)).toEqual(['sync', '0', '1', '2'])
  })

  it('does not spend older retries on new offline opens, including duplicate IDs', async () => {
    await plugin.configure(config)
    respond = offline
    for (const id of ['a', 'b', 'c', 'd', 'e', 'a'])
      await plugin.trackOpened(event(id))
    expect(calls).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(pending().map(e => e.attempts)).toEqual([1, 1, 1, 1, 1])
    respond = ok
    await plugin.trackOpened(event('online'))
    expect(calls.slice(5)).toEqual(['online'])
    expect(pending()).toHaveLength(5)
  })

  it('retires only the fifth failed delivery and can recover the other two immediately', async () => {
    seed(3)
    let now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    respond = offline
    for (let i = 0; i < 13; i++) {
      await plugin.configure(config)
      expect(calls.slice(i * 2)).toEqual([String(i % 3), 'sync'])
      now += 30_001
    }
    expect(pending()).toMatchObject([{ eventId: '1', attempts: 4 }, { eventId: '2', attempts: 4 }])
    respond = ok
    expect(await plugin.sync()).toMatchObject({ pendingEvents: 0 })
    expect(calls.slice(26)).toEqual(['sync', '1', '2'])
  })

  it('keeps new events on the new server and resumes legacy storage only on the original server', async () => {
    seed(1)
    const gate = Promise.withResolvers<Response>()
    respond = () => calls.length === 1 ? gate.promise : ok()
    const first = plugin.configure(config)
    await vi.waitFor(() => expect(calls).toEqual(['0']))
    await plugin.configure({ ...config, serverUrl: 'https://other.example.test' })
    await plugin.trackOpened({ ...event('other'), externalId: 'other', recipientKey: 'other' })
    gate.reject(new TypeError('offline'))
    await first
    expect(calls).toEqual(['0', 'other'])
    expect(pending()).toMatchObject([{ eventId: '0', attempts: 1 }])
    await plugin.configure(config)
    await plugin.sync()
    expect(calls).toEqual(['0', 'other', 'sync', 'sync', '0'])
    expect(pending()).toEqual([])
  })

  it('ignores a stale sync response after changing the server for the same app', async () => {
    seed(0)
    await plugin.configure(config)
    const gate = Promise.withResolvers<Response>()
    respond = () => gate.promise
    const old = plugin.sync()
    await vi.waitFor(() => expect(calls).toHaveLength(2))
    await plugin.configure({ ...config, serverUrl: 'https://other.example.test' })
    gate.resolve(Response.json({ badge: 99, badgeRevision: 990 }))
    await old
    expect(native.setBadge).not.toHaveBeenCalled()
    expect(calls).toEqual(['sync', 'sync'])
  })

  it('ignores a delayed native badge read after another app starts', async () => {
    seed(0)
    const other = { appId: 'com.example.b', serverUrl: 'https://b.example.test' }
    seed(0, other.appId)
    const gate = Promise.withResolvers<{ count: number }>()
    native.getBadge.mockReturnValueOnce(gate.promise).mockResolvedValue({ count: 2 })
    const first = plugin.configure(config)
    await plugin.configure(other)
    gate.resolve({ count: 99 })
    await first
    await plugin.trackOpened(event('second', other.appId))
    expect(calls).toEqual(['sync', 'second'])
    expect(requests.at(-1)).toMatchObject({ badge: 2, appId: other.appId })
  })

  it('sends a new ID behind a delayed 503 without retrying the failed ID', async () => {
    seed(1)
    const gate = Promise.withResolvers<Response>()
    respond = id => id === '0' ? gate.promise : ok()
    const startup = plugin.configure(config)
    await vi.waitFor(() => expect(calls).toEqual(['0']))
    const added = plugin.trackOpened(event('fresh'))
    gate.resolve(new Response('unavailable', { status: 503 }))
    await Promise.all([startup, added])
    expect(calls).toEqual(['0', 'fresh', 'sync'])
    expect(pending()).toMatchObject([{ eventId: '0', attempts: 1 }])
  })

  it('ignores a late registration and preserves the new app identity and badge', async () => {
    await plugin.configure(config)
    native.listeners.get('registration')!({ value: 'token' })
    const gate = Promise.withResolvers<Response>()
    respond = id => id === 'register' ? gate.promise : ok()
    const old = plugin.register({ ...config, externalId: 'first', identityProof: 'first-proof' })
    await vi.waitFor(() => expect(calls).toEqual(['register']))
    const other = { appId: 'com.example.b', serverUrl: 'https://b.example.test' }
    seed(0, other.appId)
    storage.set(`capgo.notifications.registration.v1.${other.appId}`, JSON.stringify({ ...registration, appId: other.appId, externalId: 'second', recipientKey: 'second' }))
    storage.set(`capgo.notifications.badge.v1.${other.appId}`, JSON.stringify({ appId: other.appId, badge: 2, badgeRevision: 20 }))
    native.getBadge.mockResolvedValue({ count: 2 })
    await plugin.configure(other)
    gate.resolve(Response.json({ ...registration, badgeRevision: 990 }))
    await old
    await plugin.sync()
    await plugin.trackOpened({ ...event('b', other.appId), externalId: undefined, recipientKey: undefined })
    expect(requests.slice(1)).toMatchObject([
      { badge: 2, badgeRevision: 20, recipientKey: 'second' },
      { badge: 2, badgeRevision: 20, recipientKey: 'second' },
      { badge: 2, badgeRevision: 20, recipientKey: 'second', externalId: 'second' },
    ])
  })

  it.each([false, true])('holds events until their own app selects a server (other active: %s)', async (otherActive) => {
    if (otherActive)
      await plugin.configure({ appId: 'com.example.b', serverUrl: 'https://b.example.test' })
    seed(2)
    respond = () => new Response('unavailable', { status: 503 })
    await plugin.trackOpened(event('early'))
    expect(calls).toEqual([])
    expect(storage.has(`capgo.notifications.origin.v1.${config.appId}`)).toBe(false)
    respond = ok
    await plugin.configure(config)
    expect(calls).toEqual(['0', '1', 'early', 'sync'])
    expect(pending()).toEqual([])
  })

  it('does not burn retries on repeated offline syncs and recovers after the badge probe', async () => {
    seed(3)
    respond = offline
    await plugin.configure(config)
    for (let i = 0; i < 6; i++)
      await expect(plugin.sync()).rejects.toThrow('Failed to fetch')
    expect(pending().map(e => e.attempts)).toEqual([1, 1, 1])
    respond = ok
    expect(await plugin.sync()).toMatchObject({ pendingEvents: 0 })
    expect(calls.slice(-4)).toEqual(['sync', '1', '2', '0'])
  })

  it('allows one fast recovery check during an events-only outage, then waits for eligibility', async () => {
    seed(2)
    let now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    respond = id => id === 'sync' ? ok() : new Response('unavailable', { status: 503 })
    await plugin.configure(config)
    for (let i = 0; i < 6; i++)
      await plugin.sync()
    expect(pending().map(e => e.attempts)).toEqual([2, 2])
    now += 30_001
    respond = ok
    expect(await plugin.sync()).toMatchObject({ pendingEvents: 0 })
  })

  it('retires all exhausted legacy records without sending a sixth request', async () => {
    seed(7)
    storage.set(`capgo.notifications.events.v1.${config.appId}`, JSON.stringify(pending().map((e, i) => ({ ...e, attempts: i + 5 }))))
    await plugin.configure(config)
    expect(calls).toEqual(['sync'])
    expect(pending()).toEqual([])
  })

  describe.each(['setBadge', 'clearBadge'])('%s on cold start', (method) => {
    it.each([true, false])('uses a saved registration after token denial only for the selected user (matches: %s)', async (matches) => {
      seed(0)
      const externalId = matches ? registration.externalId : 'other'
      await expect(plugin.register({ ...config, externalId, identityProof: 'identity' })).rejects.toThrow('permission was not granted')
      if (method === 'setBadge')
        await plugin.setBadge(4)
      else
        await plugin.clearBadge()
      expect(requests).toMatchObject(matches
        ? [{ ...registration, event: 'badge_applied', badge: method === 'setBadge' ? 4 : 0 }]
        : [])
      expect(pending()).toEqual([])
    })

    it.each([0, 60_000])('ignores a native read started before a write at an unchanged revision (clock offset %i)', async (offset) => {
      seed(0)
      const now = Date.now()
      vi.spyOn(Date, 'now').mockReturnValue(now)
      const badgeRevision = now + offset
      const key = `capgo.notifications.badge.v1.${config.appId}`
      storage.set(key, JSON.stringify({ appId: config.appId, badge: 9, badgeRevision }))
      native.getBadge.mockResolvedValue({ count: 9 })
      await plugin.configure(config)
      const read = Promise.withResolvers<{ count: number }>()
      native.getBadge.mockReturnValueOnce(read.promise)
      const syncing = plugin.sync()
      const badge = method === 'setBadge' ? 2 : 0
      if (method === 'setBadge')
        await plugin.setBadge(badge)
      else
        await plugin.clearBadge()
      read.resolve({ count: 9 })
      await syncing
      expect(requests.at(-1)).toMatchObject({ badge, badgeRevision })
      expect(JSON.parse(storage.get(key)!)).toMatchObject({ badge, badgeRevision })
      expect(requests.filter(r => r.event)).toMatchObject([{ event: 'badge_applied', badge, badgeRevision }])
    })
  })

  it('keeps a pending clear when reconfiguring with the same stored revision', async () => {
    seed(0)
    const badgeRevision = Date.now() + 60_000
    storage.set(`capgo.notifications.badge.v1.${config.appId}`, JSON.stringify({ appId: config.appId, badge: 9, badgeRevision }))
    native.getBadge.mockResolvedValue({ count: 9 })
    await plugin.configure(config)
    const gate = Promise.withResolvers<void>()
    native.setBadge.mockReturnValueOnce(gate.promise)
    const clearing = plugin.clearBadge()
    await plugin.configure(config)
    gate.resolve()
    await clearing
    expect(requests.slice(1)).toMatchObject([{ badge: 0, badgeRevision }, { event: 'badge_applied', badge: 0, badgeRevision }])
  })

  it.each([false, true])('keeps zero during a pending native clear with token: %s', async (token) => {
    seed(0)
    native.getBadge.mockResolvedValue({ count: 9 })
    await plugin.configure(config)
    if (token) {
      native.listeners.get('registration')!({ value: 'token' })
      respond = id => id === 'register' ? Response.json(registration) : ok()
      await plugin.register({ ...config, externalId: registration.externalId, identityProof: 'identity' })
    }
    requests.length = 0
    const gate = Promise.withResolvers<void>()
    native.setBadge.mockReturnValueOnce(gate.promise)
    const clearing = plugin.clearBadge()
    expect(native.setBadge).toHaveBeenCalledWith()
    await plugin.sync()
    native.getBadge.mockResolvedValue({ count: 0 })
    gate.resolve()
    await clearing
    const stored = JSON.parse(storage.get(`capgo.notifications.badge.v1.${config.appId}`)!)
    expect(stored.badge).toBe(0)
    expect(requests[0]).toMatchObject({ badge: 0, badgeRevision: stored.badgeRevision })
    expect(requests.filter(request => request.event === 'badge_applied')).toMatchObject([
      { badge: 0, badgeRevision: stored.badgeRevision, eventProof: registration.eventProof },
    ])
    native.getBadge.mockResolvedValue({ count: 7 })
    await plugin.sync()
    expect(requests.at(-1)?.badge).toBe(7)
  })

  it('resumes native reads after a failed clear without acknowledging it', async () => {
    seed(0)
    await plugin.configure(config)
    native.setBadge.mockRejectedValueOnce(new Error('clear failed'))
    await expect(plugin.clearBadge()).rejects.toThrow('clear failed')
    native.getBadge.mockResolvedValue({ count: 7 })
    await plugin.sync()
    expect(requests.at(-1)?.badge).toBe(7)
    expect(calls).toEqual(['sync', 'sync'])
  })

  it('keeps a pending badge revision across registration on the same target', async () => {
    seed(0)
    storage.set(`capgo.notifications.badge.v1.${config.appId}`, JSON.stringify({ appId: config.appId, badge: 1, badgeRevision: 10 }))
    await plugin.configure(config)
    native.listeners.get('registration')!({ value: 'token' })
    const gate = Promise.withResolvers<void>()
    native.setBadge.mockReturnValueOnce(gate.promise)
    const revision = Date.now()
    const badge = plugin.setBadge(5)
    native.getBadge.mockResolvedValue({ count: 5 })
    respond = id => id === 'register' ? Response.json(registration) : ok()
    const registering = plugin.register({ ...config, externalId: 'external', identityProof: 'identity' })
    gate.resolve()
    await Promise.all([badge, registering])
    const sent = requests.filter(r => r.pushToken)
    expect(sent.length).toBeGreaterThan(0)
    for (const request of sent) {
      expect(request.badge).toBe(5)
      expect(request.badgeRevision).toBeGreaterThanOrEqual(revision)
    }
    expect(JSON.parse(storage.get(`capgo.notifications.badge.v1.${config.appId}`)!).badgeRevision).toBeGreaterThanOrEqual(revision)
  })

  it('replays a cooldown invalidated by a backwards clock correction', async () => {
    seed(1)
    let now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    respond = offline
    await plugin.configure(config)
    now -= 365 * 86_400_000
    respond = ok
    await plugin.configure(config)
    expect(calls).toEqual(['0', 'sync', '0', 'sync'])
    expect(pending()).toEqual([])
  })

  it('does not confuse slow responses with clock rollback', async () => {
    seed(2)
    let now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    respond = (id) => {
      now += 60_000
      return id === 'sync' ? ok() : new Response('unavailable', { status: 503 })
    }
    await plugin.configure(config)
    expect(calls).toEqual(['0', '1', 'sync'])
    expect(pending().map(e => e.attempts)).toEqual([1, 1])
  })

  it('keeps readable legacy storage bound to its first origin while writes fail and recover', async () => {
    seed(1)
    const original = localStorage.setItem
    const blocked = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('quota') })
    await plugin.configure(config)
    expect(calls).toEqual(['0', 'sync'])
    respond = offline
    await plugin.trackOpened(event('blocked'))
    await plugin.configure({ ...config, serverUrl: 'https://other.example.test' })
    blocked.mockImplementation(original)
    await plugin.configure({ ...config, serverUrl: 'https://other.example.test' })
    expect(storage.get(`capgo.notifications.origin.v1.${config.appId}`)).toBe(config.serverUrl)
    expect(calls).toEqual(['0', 'sync', 'blocked'])
    respond = ok
    await plugin.configure(config)
    await plugin.sync()
    expect(calls.filter(id => id === '0')).toHaveLength(1)
    expect(calls.filter(id => id === 'blocked')).toHaveLength(2)
    expect(pending()).toEqual([])
  })

  describe('origin marker recovery', () => {
    const marker = `capgo.notifications.origin.v1.${config.appId}`
    const other = { ...config, serverUrl: 'https://other.example.test' }

    function blockStorage() {
      const reads = vi.spyOn(localStorage, 'getItem').mockImplementation(() => { throw new Error('unavailable') })
      const writes = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('unavailable') })
      return () => {
        reads.mockRestore()
        writes.mockRestore()
      }
    }

    it.each([false, true])('merges with the legacy queue without bypassing the retry delay (marker present: %s)', async (saved) => {
      seed(1)
      if (saved)
        storage.set(marker, config.serverUrl)
      const now = vi.spyOn(Date, 'now').mockReturnValue(100_000)
      const recover = blockStorage()
      await plugin.configure(config)
      respond = offline
      await plugin.trackOpened(event('provisional'))
      recover()
      respond = ok
      await plugin.configure(config)
      expect(calls).toEqual(['provisional', '0', 'sync'])
      expect(pending()).toMatchObject([{ eventId: 'provisional', attempts: 1, retryAfter: 130_000 }])
      now.mockReturnValue(130_001)
      await plugin.configure(config)
      expect(calls).toEqual(['provisional', '0', 'sync', 'provisional', 'sync'])
      expect(pending()).toEqual([])
      await reloadPlugin()
      await plugin.configure(config)
      expect(calls.at(-1)).toBe('sync')
      expect(calls.filter(id => id === 'provisional')).toHaveLength(2)
    })

    it('never sends a provisional queue on a different origin', async () => {
      seed(1)
      storage.set(marker, config.serverUrl)
      const now = vi.spyOn(Date, 'now').mockReturnValue(100_000)
      const recover = blockStorage()
      await plugin.configure(other)
      respond = offline
      await plugin.trackOpened(event('other'))
      recover()
      now.mockReturnValue(130_001)
      respond = ok
      await plugin.configure(config)
      expect(calls).toEqual(['other', '0', 'sync'])
      await plugin.configure(other)
      expect(calls).toEqual(['other', '0', 'sync', 'other'])
    })

    it.each(['success', 'failure'])('keeps one in-flight request across recovery and %s', async (outcome) => {
      seed(1)
      const recover = blockStorage()
      await plugin.configure(config)
      const gate = Promise.withResolvers<Response>()
      respond = () => gate.promise
      const writing = plugin.trackOpened(event('held'))
      await vi.waitFor(() => expect(calls).toEqual(['held']))
      recover()
      respond = ok
      const configuring = plugin.configure(config)
      const same = plugin.trackOpened(event('held'))
      const another = plugin.trackReceived(event('another'))
      if (outcome === 'failure')
        gate.reject(new Error('offline'))
      else
        gate.resolve(ok())
      await Promise.all([configuring, writing, same, another])
      expect(calls.filter(id => id === 'held')).toHaveLength(1)
      expect(calls.filter(id => id === 'another')).toHaveLength(1)
      expect(calls.filter(id => id === '0')).toHaveLength(1)
      expect(pending()).toMatchObject(outcome === 'failure' ? [{ eventId: 'held', attempts: 1 }] : [])
    })

    it('does not replace legacy events if the marker recovers before the queue', async () => {
      seed(1)
      const now = vi.spyOn(Date, 'now').mockReturnValue(100_000)
      const recover = blockStorage()
      await plugin.configure(config)
      respond = offline
      await plugin.trackOpened(event('provisional'))
      recover()
      const read = localStorage.getItem
      const delay = vi.spyOn(localStorage, 'getItem').mockImplementation((key) => {
        if (key === `capgo.notifications.events.v1.${config.appId}`)
          throw new Error('unavailable')
        return read(key)
      })
      await plugin.configure(config)
      expect(pending()).toMatchObject([{ eventId: '0' }])
      delay.mockRestore()
      now.mockReturnValue(130_001)
      respond = ok
      await plugin.configure(config)
      expect(calls.filter(id => id !== 'sync')).toEqual(['provisional', '0', 'provisional'])
      expect(pending()).toEqual([])
    })

    it('finishes an enqueue that was waiting for the native install ID during recovery', async () => {
      const recover = blockStorage()
      await plugin.configure(config)
      const gate = Promise.withResolvers<{ nativeInstallId: string }>()
      native.getNativeInstallId.mockReturnValueOnce(gate.promise)
      const writing = plugin.trackOpened({ ...event('deferred'), nativeInstallId: undefined })
      recover()
      await plugin.configure(config)
      respond = offline
      gate.resolve({ nativeInstallId: 'install' })
      await writing
      expect(pending()).toMatchObject([{ eventId: 'deferred', attempts: 1 }])
    })

    it('counts an in-flight failure against the recovered retry budget', async () => {
      seed(1, config.appId, 4)
      const recover = blockStorage()
      await plugin.configure(config)
      const gate = Promise.withResolvers<Response>()
      respond = () => gate.promise
      const writing = plugin.trackOpened(event('0'))
      await vi.waitFor(() => expect(calls).toEqual(['0']))
      recover()
      respond = offline
      const configuring = plugin.configure(config)
      gate.reject(new Error('offline'))
      await Promise.all([configuring, writing])
      expect(calls).toEqual(['0', 'sync'])
      expect(pending()).toEqual([])
    })

    it('drains a full legacy queue and a provisional event without eviction', async () => {
      seed(512)
      const now = vi.spyOn(Date, 'now').mockReturnValue(100_000)
      const recover = blockStorage()
      await plugin.configure(config)
      respond = offline
      await plugin.trackOpened(event('extra'))
      recover()
      calls.length = 0
      now.mockReturnValue(130_001)
      respond = ok
      await plugin.configure(config)
      expect(pending().length).toBeLessThanOrEqual(512)
      await reloadPlugin()
      for (let i = 0; i < 4; i++)
        await plugin.configure(config)
      const ids = calls.filter(id => id !== 'sync')
      expect(new Set(ids)).toEqual(new Set([...Array.from({ length: 512 }, (_, index) => String(index)), 'extra']))
      expect(ids).toHaveLength(513)
      expect(pending()).toEqual([])
    })

    it.each([2, 4])('counts the provisional failure alongside %i previous attempts for the same ID', async (attempts) => {
      seed(1, config.appId, attempts)
      const now = vi.spyOn(Date, 'now').mockReturnValue(100_000)
      const recover = blockStorage()
      await plugin.configure(config)
      respond = offline
      await plugin.trackOpened(event('0'))
      recover()
      await plugin.configure(config)
      expect(calls).toEqual(['0', 'sync'])
      if (attempts === 2)
        expect(pending()).toMatchObject([{ attempts: 3, retryAfter: 130_000 }])
      now.mockReturnValue(130_001)
      await plugin.configure(config)
      if (attempts === 4) {
        expect(calls).toEqual(['0', 'sync', 'sync'])
        expect(pending()).toEqual([])
      }
      else {
        expect(calls).toEqual(['0', 'sync', '0', 'sync'])
        expect(pending()).toMatchObject([{ attempts: 4 }])
      }
    })
  })

  describe('cached identity for early events', () => {
    const other = { externalId: 'next', recipientKey: 'next-recipient', deviceKey: 'next-device', eventProof: 'next-registration-proof' }
    const input = { appId: config.appId, campaignId: 'campaign', notificationId: 'early', eventProof: 'delivery-proof' }
    const registrationKey = `capgo.notifications.registration.v1.${config.appId}`

    beforeEach(async () => {
      seed(0)
      await plugin.addListener('registrationChanged', () => {})
      native.listeners.get('registration')!({ value: 'token' })
      respond = id => id === 'register' ? Response.json(other) : ok()
    })

    async function replace() {
      await plugin.register({ ...config, externalId: other.externalId, identityProof: 'identity' })
    }

    describe.each(['trackOpened', 'trackReceived'] as const)('%s', (method) => {
      const name = method === 'trackOpened' ? 'opened' : 'received'
      it.each(['none', 'deviceKey', 'recipientKey', 'externalId'] as const)('uses compatible cached keys with supplied %s', async (field) => {
        await plugin[method]({ ...input, ...(field === 'none' ? {} : { [field]: registration[field] }) })
        await replace()
        expect(requests.filter(r => r.event)).toMatchObject([{
          ...input, deviceKey: registration.deviceKey, recipientKey: registration.recipientKey, externalId: registration.externalId,
          eventId: `notification:${name}:${config.appId}:campaign:early:device`,
        }])
      })

      it.each(['deviceKey', 'recipientKey', 'externalId'] as const)('waits for registration on conflicting %s', async (field) => {
        await plugin[method]({ ...input, [field]: other[field] })
        await plugin.configure(config)
        expect(requests.filter(r => r.event)).toEqual([])
        await replace()
        expect(requests.filter(r => r.event)).toMatchObject([{
          ...input, deviceKey: other.deviceKey, recipientKey: other.recipientKey, externalId: other.externalId,
          eventId: `notification:${name}:${config.appId}:campaign:early:next-device`,
        }])
      })
    })

    it('uses the cached account when its registration becomes readable during registration', async () => {
      await plugin.trackOpened({ ...input, eventId: 'explicit' })
      const read = localStorage.getItem
      const blocked = vi.spyOn(localStorage, 'getItem').mockImplementation((key) => {
        if (key === registrationKey)
          throw new Error('unavailable')
        return read(key)
      })
      const gate = Promise.withResolvers<Response>()
      respond = id => id === 'register' ? gate.promise : ok()
      const registering = replace()
      await vi.waitFor(() => expect(calls).toEqual(['register']))
      blocked.mockRestore()
      gate.resolve(Response.json(other))
      await registering
      expect(requests.filter(r => r.event)).toMatchObject([{
        ...input, eventId: 'explicit', recipientKey: registration.recipientKey, deviceKey: registration.deviceKey,
      }])
    })

    it('does not use a cached registration from another origin', async () => {
      storage.set(`capgo.notifications.origin.v1.${config.appId}`, 'https://other.example.test')
      await plugin.trackReceived(input)
      await replace()
      expect(requests.filter(r => r.event)).toMatchObject([{ ...input, recipientKey: other.recipientKey, deviceKey: other.deviceKey }])
    })
  })

  it('hydrates an early event only after registering its app on the selected server', async () => {
    await plugin.configure({ appId: 'com.example.b', serverUrl: 'https://b.example.test' })
    native.listeners.get('registration')!({ value: 'token' })
    await plugin.trackOpened({ ...event('deferred'), recipientKey: undefined, deviceKey: undefined })
    expect(calls).toEqual([])
    respond = id => id === 'register' ? Response.json(registration) : ok()
    await plugin.register({ ...config, externalId: 'external', identityProof: 'identity' })
    expect(calls).toEqual(['register', 'deferred', 'sync'])
    expect(requests[1]).toMatchObject({ deviceKey: 'device', recipientKey: 'recipient' })
  })

  it('preserves a pending badge value when native getBadge still returns the previous count', async () => {
    await plugin.configure(config)
    native.listeners.get('registration')!({ value: 'token' })
    const gate = Promise.withResolvers<void>()
    native.setBadge.mockReturnValueOnce(gate.promise)
    const badge = plugin.setBadge(5)
    native.getBadge.mockResolvedValue({ count: 1 })
    respond = id => id === 'register' ? Response.json(registration) : ok()
    await plugin.register({ ...config, externalId: 'external', identityProof: 'identity' })
    native.getBadge.mockResolvedValue({ count: 5 })
    gate.resolve()
    await badge
    expect(requests[0].badge).toBe(5)
    expect(requests.filter(request => request.event === 'badge_applied')).toMatchObject([
      { badge: 5, recipientKey: 'recipient', deviceKey: 'device', eventProof: 'proof' },
    ])
  })

  describe('registration while waiting for the first push token', () => {
    const options = { ...config, externalId: registration.externalId, identityProof: 'current' }

    async function deliverToken(waiters: number) {
      await vi.waitFor(() => expect(native.registerPush).toHaveBeenCalledTimes(waiters))
      // The permanent bridge listener and all token waiters see the same event.
      const token = { value: 'shared-token' }
      for (const receive of native.registrationListeners)
        receive(token)
    }

    beforeEach(() => {
      native.requestPermissions.mockResolvedValue({ receive: 'granted' })
      respond = id => id === 'register' ? Response.json(registration) : ok()
    })

    it('resolves both identical calls from one token event', async () => {
      const both = Promise.all([plugin.register(options), plugin.register(options)])
      await deliverToken(2)
      const expected = { token: 'shared-token', eventProof: registration.eventProof }
      await expect(both).resolves.toMatchObject([expected, expected])
      expect(native.registrationListeners.size).toBe(1)
    })

    it.each(['older', 'newer'])('only saves the newer credentials when the %s request finishes first', async (first) => {
      const older = Promise.withResolvers<Response>()
      const newer = Promise.withResolvers<Response>()
      respond = (id) => {
        if (id !== 'register')
          return ok()
        const request = requests.at(-1)!
        if (request.appVersion === '1')
          return Response.json(registration)
        return request.identityProof === 'previous' ? older.promise : newer.promise
      }
      const oldCall = plugin.register({ ...options, appVersion: '2', identityProof: 'previous' })
      const newCall = plugin.register({ ...options, appVersion: '2' })
      const results = Promise.allSettled([oldCall, newCall])
      await deliverToken(2)
      await vi.waitFor(() => expect(calls).toContain('sync'))
      const oldResult = { ...registration, eventProof: 'old-proof', badgeRevision: 990 }
      const newResult = { ...registration, eventProof: 'new-proof', badgeRevision: 20 }
      const key = `capgo.notifications.registration.v1.${config.appId}`
      if (first === 'older') {
        older.resolve(Response.json(oldResult))
        await oldCall
        expect(JSON.parse(storage.get(key)!)).toMatchObject({ eventProof: registration.eventProof })
      }
      newer.resolve(Response.json(newResult))
      await newCall
      if (first === 'newer')
        older.resolve(Response.json(oldResult))
      expect(await results).toMatchObject([
        { status: 'fulfilled', value: { token: 'shared-token', eventProof: oldResult.eventProof } },
        { status: 'fulfilled', value: { token: 'shared-token', eventProof: newResult.eventProof } },
      ])
      expect(JSON.parse(storage.get(key)!)).toMatchObject({ identityProof: 'current', eventProof: newResult.eventProof })
      expect(calls.filter(id => id === 'sync')).toHaveLength(2)
      await plugin.sync()
      expect(requests.at(-1)).toMatchObject({ eventProof: newResult.eventProof, badgeRevision: 20 })
    })

    it.each(['deviceKey', 'recipientKey'])('keeps a token waiter when the bridge rotates the same account’s %s', async (key) => {
      seed(0)
      await plugin.configure(config)
      const rotated = { ...registration, [key]: 'rotated', eventProof: 'rotated-proof' }
      respond = id => id === 'register' ? Response.json(rotated) : ok()
      const first = plugin.register(options)
      await vi.waitFor(() => expect(native.registerPush).toHaveBeenCalledOnce())
      const permission = Promise.withResolvers<{ receive: string }>()
      native.requestPermissions.mockReturnValueOnce(permission.promise)
      const second = plugin.register(options)
      await vi.waitFor(() => expect(native.requestPermissions).toHaveBeenCalledTimes(2))
      await deliverToken(1)
      await expect(first).resolves.toMatchObject({ [key]: 'rotated' })
      await vi.waitFor(() => expect(requests.at(-1)).toMatchObject({ [key]: 'rotated', eventProof: rotated.eventProof }))
      permission.resolve({ receive: 'granted' })
      await deliverToken(2)
      await expect(second).resolves.toMatchObject({ [key]: 'rotated' })
      await plugin.sync()
      expect(requests.at(-1)).toMatchObject({ [key]: 'rotated', eventProof: rotated.eventProof })
    })

    describe.each([false, true])('restore original selection: %s', (restore) => {
      it.each(['account', 'app', 'origin', 'logout'])('rejects the original waiter after %s', async (change) => {
        const waiting = plugin.register({ ...options, identityProof: 'previous' })
        await vi.waitFor(() => expect(native.registerPush).toHaveBeenCalledOnce())
        if (change === 'account')
          await plugin.setExternalId('other', 'other-proof')
        else if (change === 'logout')
          await plugin.unregister()
        else if (change === 'app')
          await plugin.configure({ appId: 'com.example.b', serverUrl: 'https://b.example.test' })
        else
          await plugin.configure({ ...config, serverUrl: 'https://other.example.test' })
        if (restore) {
          await plugin.configure(config)
          await plugin.setExternalId(options.externalId, options.identityProof)
        }
        await deliverToken(1)
        await expect(waiting).rejects.toThrow('Notification configuration changed during registration')
        if (restore || change === 'account')
          await vi.waitFor(() => expect(calls).toContain('sync'))
        expect(requests.some(r => r.identityProof === 'previous')).toBe(false)
      })
    })
  })

  it.each(['register', 'setExternalId'])('ignores obsolete credentials after %s for the same app, server and external ID', async (method) => {
    await plugin.configure(config)
    native.listeners.get('registration')!({ value: 'token' })
    const gate = Promise.withResolvers<Response>()
    respond = id => calls.length === 1 ? gate.promise : id === 'register' ? Response.json({ ...registration, recipientKey: 'latest' }) : ok()
    const old = plugin.register({ ...config, externalId: 'external', identityProof: 'previous' })
    await vi.waitFor(() => expect(calls).toEqual(['register']))
    if (method === 'register')
      await plugin.register({ ...config, externalId: 'external', identityProof: 'current' })
    else
      await plugin.setExternalId('external', 'current')
    gate.resolve(Response.json({ ...registration, recipientKey: 'obsolete', badgeRevision: 990 }))
    await old
    await plugin.sync()
    expect(requests.at(-1)).toMatchObject({ recipientKey: 'latest', badgeRevision: 0 })
  })

  it('retains the retry budget when quota and network failures overlap', async () => {
    seed(1, config.appId, 3)
    const blocked = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('quota') })
    respond = offline
    await plugin.configure(config)
    for (let i = 0; i < 6; i++)
      await expect(plugin.sync()).rejects.toThrow('Failed to fetch')
    expect(calls.filter(id => id === '0')).toHaveLength(1)
    blocked.mockRestore()
    respond = ok
    expect(await plugin.sync()).toMatchObject({ pendingEvents: 0 })
    expect(calls.filter(id => id === '0')).toHaveLength(2)
    expect(pending()).toEqual([])
  })

  it.each([false, true])('commits registration across same-target configure (previous user: %s)', async (previous) => {
    await plugin.configure(config)
    native.listeners.get('registration')!({ value: 'token' })
    if (previous)
      seed(0)
    const gate = Promise.withResolvers<Response>()
    respond = id => id === 'register' ? gate.promise : ok()
    const registering = plugin.register({ ...config, externalId: 'new', identityProof: 'new-proof' })
    await vi.waitFor(() => expect(calls).toEqual(['register']))
    await plugin.configure(config)
    gate.resolve(Response.json({ ...registration, recipientKey: 'new-recipient' }))
    await registering
    const saved = storage.get(`capgo.notifications.registration.v1.${config.appId}`)
    expect(JSON.parse(saved ?? 'null')).toMatchObject({ externalId: 'new', recipientKey: 'new-recipient' })
    await plugin.sync()
    await plugin.trackOpened({ ...event('after'), recipientKey: undefined, externalId: undefined })
    expect(requests.slice(-2)).toMatchObject([{ recipientKey: 'new-recipient' }, { recipientKey: 'new-recipient', externalId: 'new' }])
  })

  it('rejects stale registration after switching away and back to the same user', async () => {
    await plugin.configure(config)
    native.listeners.get('registration')!({ value: 'token' })
    seed(0)
    const gate = Promise.withResolvers<Response>()
    respond = id => id === 'register' ? gate.promise : ok()
    const registering = plugin.register({ ...config, externalId: 'external', identityProof: 'old-proof' })
    await vi.waitFor(() => expect(calls).toEqual(['register']))
    await plugin.configure({ ...config, serverUrl: 'https://other.example.test' })
    await plugin.configure(config)
    gate.resolve(Response.json({ ...registration, recipientKey: 'obsolete', badgeRevision: 990 }))
    await registering
    await plugin.sync()
    expect(requests.at(-1)).toMatchObject({ recipientKey: 'recipient', badgeRevision: 0 })
  })

  it.each([false, true])('keeps early events on their selected origin when only queue growth fails (reload: %s)', async (reload) => {
    seed(1)
    await plugin.trackOpened(event('early'))
    const blocked = blockQueueGrowth()
    respond = offline
    await plugin.configure(config)
    expect(calls).toEqual(['0', 'sync'])
    blocked.mockRestore()
    if (reload)
      await reloadPlugin()
    respond = ok
    await plugin.configure({ ...config, serverUrl: 'https://other.example.test' })
    expect(calls).toEqual(['0', 'sync'])
    await plugin.configure(config)
    await plugin.sync()
    expect(calls.filter(id => id === 'early')).toHaveLength(1)
    expect(pending()).toEqual([])
  })

  it('uses the hydrated device for generated IDs and keeps the original retry budget', async () => {
    seed(0)
    const input = { ...event('early'), eventId: undefined, recipientKey: undefined, deviceKey: undefined }
    respond = offline
    await plugin.trackOpened(input)
    await plugin.configure(config)
    await plugin.trackOpened(input)
    const eventId = `notification:opened:${config.appId}:campaign:early:device`
    expect(calls).toEqual([eventId, 'sync'])
    expect(pending()).toMatchObject([{ eventId, attempts: 1 }])
  })

  it.each([4, 5])('coalesces a generated ID with legacy attempt count %i before replay', async (attempts) => {
    seed(0)
    const eventId = `notification:opened:${config.appId}:campaign:early:device`
    storage.set(`capgo.notifications.events.v1.${config.appId}`, JSON.stringify([{ ...event('early'), eventId, attempts }]))
    await plugin.trackOpened({ ...event('early'), eventId: undefined, recipientKey: undefined, deviceKey: undefined })
    respond = offline
    await plugin.configure(config)
    expect(calls).toEqual(attempts === 4 ? [eventId, 'sync'] : ['sync'])
    expect(pending()).toEqual([])
  })

  it('keeps explicit IDs intact even when they resemble an unbound generated ID', async () => {
    seed(0)
    const eventId = `notification:opened:${config.appId}:campaign:early:`
    await plugin.trackOpened({ ...event('early'), eventId, recipientKey: undefined, deviceKey: undefined })
    await plugin.trackOpened({ ...event('early'), eventId: undefined, recipientKey: undefined, deviceKey: undefined })
    await plugin.configure(config)
    expect(calls).toEqual([eventId, `${eventId}device`, 'sync'])
  })

  it('hydrates a generated ID with the new registration when replacing an older device', async () => {
    await plugin.configure({ appId: 'com.example.b', serverUrl: 'https://b.example.test' })
    native.listeners.get('registration')!({ value: 'token' })
    seed(0)
    await plugin.trackOpened({ ...event('early'), externalId: 'new', eventId: undefined, recipientKey: undefined, deviceKey: undefined })
    respond = id => id === 'register' ? Response.json({ ...registration, deviceKey: 'next', recipientKey: 'updated' }) : ok()
    await plugin.register({ ...config, externalId: 'new', identityProof: 'new-proof' })
    expect(calls).toEqual(['register', `notification:opened:${config.appId}:campaign:early:next`, 'sync'])
    expect(requests[1]).toMatchObject({ deviceKey: 'next', recipientKey: 'updated' })
  })

  it.each(['absent', 'read-only'])('delivers early events in memory when local storage is %s', async (mode) => {
    if (mode === 'absent')
      vi.stubGlobal('localStorage', undefined)
    else
      vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('quota') })
    await plugin.trackOpened(event('early'))
    await plugin.configure(config)
    await plugin.configure(config)
    expect(calls).toEqual(['early'])
  })

  it('keeps the stored copy and retry count when an early ID is tracked again under quota', async () => {
    seed(1)
    await plugin.trackOpened(event('early'))
    const blocked = blockQueueGrowth()
    respond = offline
    await plugin.configure(config)
    await plugin.trackOpened(event('early'))
    await plugin.configure(config)
    expect(calls.filter(id => id === 'early')).toHaveLength(1)
    expect(pending(`pending:${config.appId}`)).toMatchObject([{ eventId: 'early', attempts: 1 }])
    blocked.mockRestore()
    respond = ok
    await reloadPlugin()
    await plugin.configure({ ...config, serverUrl: 'https://other.example.test' })
    expect(calls.filter(id => id === 'early')).toHaveLength(1)
    await plugin.configure(config)
    await plugin.sync()
    await reloadPlugin()
    await plugin.configure(config)
    expect(calls.filter(id => id === 'early')).toHaveLength(2)
    expect(pending()).toEqual([])
    expect(pending(`pending:${config.appId}`)).toEqual([])
  })

  it('delivers once while storage stays full across repeated configure, sync and restart', async () => {
    seed(0)
    await plugin.trackOpened({ ...event('early'), eventId: undefined, deviceKey: undefined, recipientKey: undefined })
    blockQueueGrowth()
    for (let i = 0; i < 3; i++) {
      await plugin.configure(config)
      expect(await plugin.sync()).toMatchObject({ pendingEvents: 0 })
      await reloadPlugin()
    }
    expect(calls.filter(id => id !== 'sync')).toEqual([`notification:opened:${config.appId}:campaign:early:device`])
    expect(requests[0]).toMatchObject({ deviceKey: 'device', recipientKey: 'recipient' })
    expect(pending(`pending:${config.appId}`)).toEqual([])
  })

  it('retires early failures on the fifth attempt across restarts without replaying acknowledged events', async () => {
    seed(1)
    await plugin.trackOpened(event('retry'))
    await plugin.trackOpened(event('permanent'))
    blockQueueGrowth()
    let now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    respond = id => id === 'retry' ? new Response('', { status: 503 }) : id === 'permanent' ? new Response('', { status: 401 }) : ok()
    for (let i = 0; i < 6; i++) {
      await plugin.configure(config)
      expect(pending()).toEqual([])
      if (i < 4)
        expect(pending(`pending:${config.appId}`)).toMatchObject([{ eventId: 'retry', attempts: i + 1 }])
      now += 30_001
      await reloadPlugin()
    }
    expect(calls.filter(id => id === '0')).toHaveLength(1)
    expect(calls.filter(id => id === 'permanent')).toHaveLength(1)
    expect(calls.filter(id => id === 'retry')).toHaveLength(5)
    expect(pending(`pending:${config.appId}`)).toEqual([])
  })

  it('coalesces concurrent enqueues while replaying an early event from full storage', async () => {
    seed(0)
    await plugin.trackOpened(event('early'))
    blockQueueGrowth()
    const gate = Promise.withResolvers<Response>()
    respond = id => id === 'early' ? gate.promise : ok()
    const startup = plugin.configure(config)
    await vi.waitFor(() => expect(calls).toEqual(['early']))
    const added = ['early', 'new', 'new'].map(id => plugin.trackOpened(event(id)))
    gate.resolve(ok())
    await Promise.all([startup, ...added])
    await reloadPlugin()
    await plugin.configure(config)
    expect(calls.filter(id => id !== 'sync')).toEqual(['early', 'new'])
  })

  it('respects the batch limit and persists only outstanding early events under quota', async () => {
    seed(0)
    storage.delete(`capgo.notifications.registration.v1.${config.appId}`)
    for (let i = 0; i < 52; i++)
      await plugin.trackOpened(event(String(i)))
    blockQueueGrowth()
    await plugin.configure(config)
    expect(calls).toHaveLength(50)
    expect(pending(`pending:${config.appId}`).map(e => e.eventId)).toEqual(['50', '51'])
    await reloadPlugin()
    await plugin.configure(config)
    expect(calls).toEqual(Array.from({ length: 52 }, (_, i) => String(i)))
  })

  it('keeps an unresolved generated ID when its temporary ID matches an acknowledged explicit ID', async () => {
    seed(0)
    storage.delete(`capgo.notifications.registration.v1.${config.appId}`)
    const eventId = `notification:opened:${config.appId}:campaign:early:`
    await plugin.trackOpened({ ...event('early'), eventId })
    await plugin.trackOpened({ ...event('early'), eventId: undefined, recipientKey: undefined, deviceKey: undefined })
    blockQueueGrowth()
    await plugin.configure(config)
    expect(calls).toEqual([eventId])
    await reloadPlugin()
    storage.set(`capgo.notifications.registration.v1.${config.appId}`, JSON.stringify({ ...registration, appId: config.appId }))
    await plugin.configure(config)
    expect(calls).toEqual([eventId, `${eventId}device`, 'sync'])
  })

  it('finishes configure replay when concurrent registration is denied on the same target', async () => {
    seed(2)
    const startup = plugin.configure(config)
    const registering = plugin.register({ ...config, externalId: 'external', identityProof: 'identity' })
    await expect(registering).rejects.toThrow('Push notification permission was not granted')
    await startup
    expect(calls).toEqual(['0', '1', 'sync'])
    expect(pending()).toEqual([])
  })

  it('applies the explicit sync response when a concurrent same-origin configure goes offline', async () => {
    seed(0)
    await plugin.configure(config)
    const gate = Promise.withResolvers<Response>()
    respond = id => id !== 'sync' ? ok() : calls.length === 2 ? gate.promise : offline()
    const syncing = plugin.sync()
    await vi.waitFor(() => expect(calls).toHaveLength(2))
    await plugin.configure({ ...config, serverUrl: `${config.serverUrl}/` })
    gate.resolve(Response.json({ badge: 4, badgeRevision: 20 }))
    expect(await syncing).toMatchObject({ appliedBadge: true, badge: 4, badgeRevision: 20 })
    expect(native.setBadge).toHaveBeenCalledWith({ count: 4 })
    expect(calls).toEqual(['sync', 'sync', 'sync', `badge:badge_applied:${config.appId}:device:20:4`])
  })

  it.each(['configure', 'switch back', 'new recipient'])('handles %s during a pushed native badge write', async (overlap) => {
    seed(0)
    await plugin.configure(config)
    const gate = Promise.withResolvers<void>()
    native.setBadge.mockReturnValueOnce(gate.promise)
    native.listeners.get('notificationReceived')!({ badge: 4, data: { capgoBadgeRevision: 20 } })
    expect(native.setBadge).toHaveBeenCalledWith({ count: 4 })
    if (overlap === 'new recipient') {
      native.listeners.get('registration')!({ value: 'token' })
      respond = id => id === 'register' ? Response.json({ ...registration, recipientKey: 'next', eventProof: 'next-proof' }) : ok()
      await plugin.register({ ...config, externalId: 'next', identityProof: 'identity' })
    }
    else {
      if (overlap === 'switch back')
        await plugin.configure({ ...config, serverUrl: 'https://other.example.test' })
      await plugin.configure(config)
    }
    gate.resolve()
    // The native listener returns void. Let its pending promise chain drain.
    await new Promise(resolve => setTimeout(resolve, 0))
    const events = requests.filter(request => request.event === 'badge_applied')
    if (overlap === 'configure')
      expect(events).toMatchObject([{ badge: 4, badgeRevision: 20, recipientKey: 'recipient', eventProof: 'proof' }])
    else
      expect(events).toEqual([])
    expect(pending()).toEqual([])
  })

  it('discards an old explicit sync after switching away and back to the same origin', async () => {
    seed(0)
    await plugin.configure(config)
    const gate = Promise.withResolvers<Response>()
    respond = () => calls.length === 2 ? gate.promise : ok()
    const syncing = plugin.sync()
    await vi.waitFor(() => expect(calls).toHaveLength(2))
    await plugin.configure({ ...config, serverUrl: 'https://other.example.test' })
    await plugin.configure(config)
    gate.resolve(Response.json({ badge: 99, badgeRevision: 990 }))
    expect(await syncing).toEqual({ pendingEvents: 0 })
    expect(native.setBadge).not.toHaveBeenCalled()
  })

  it('does not send an old sync badge to a new recipient during the native write', async () => {
    seed(0)
    await plugin.configure(config)
    native.listeners.get('registration')!({ value: 'token' })
    const gate = Promise.withResolvers<void>()
    native.setBadge.mockReturnValueOnce(gate.promise)
    respond = () => Response.json({ badge: 4, badgeRevision: 20 })
    const syncing = plugin.sync()
    await vi.waitFor(() => expect(native.setBadge).toHaveBeenCalledWith({ count: 4 }))
    respond = id => id === 'register' ? Response.json({ ...registration, recipientKey: 'next', eventProof: 'next-proof' }) : ok()
    await plugin.register({ ...config, externalId: 'next', identityProof: 'identity' })
    gate.resolve()
    await syncing
    expect(requests.filter(request => request.event === 'badge_applied')).toEqual([])
  })

  it.each([
    ['setBadge', 'configure'],
    ['clearBadge', 'configure'],
    ['setBadge', 'new recipient'],
    ['clearBadge', 'new recipient'],
  ])('checks the recipient of %s after %s during the native write', async (method, overlap) => {
    seed(0)
    await plugin.configure(config)
    native.listeners.get('registration')!({ value: 'token' })
    respond = id => id === 'register' ? Response.json(registration) : ok()
    await plugin.register({ ...config, externalId: 'external', identityProof: 'identity' })
    const gate = Promise.withResolvers<void>()
    native.setBadge.mockReturnValueOnce(gate.promise)
    const applying = method === 'setBadge' ? plugin.setBadge(4) : plugin.clearBadge()
    if (overlap === 'new recipient') {
      respond = id => id === 'register' ? Response.json({ ...registration, recipientKey: 'next', eventProof: 'next-proof' }) : ok()
      await plugin.register({ ...config, externalId: 'next', identityProof: 'identity' })
    }
    else
      await plugin.configure(config)
    gate.resolve()
    await applying
    const events = requests.filter(request => request.event === 'badge_applied')
    if (overlap === 'configure')
      expect(events).toMatchObject([{ recipientKey: 'recipient', eventProof: 'proof' }])
    else
      expect(events).toEqual([])
  })

  describe('badge ownership during registration refresh', () => {
    const options = { ...config, externalId: 'external', identityProof: 'identity' }
    const refreshed = { ...registration, eventProof: 'rotated' }

    beforeEach(async () => {
      await plugin.configure(config)
      native.listeners.get('registration')!({ value: 'token' })
      respond = id => id === 'register' ? Response.json(registration) : ok()
      await plugin.register(options)
      respond = id => id === 'register' ? Response.json(refreshed) : ok()
    })

    async function refresh(method: string) {
      if (method === 'register')
        await plugin.register(options)
      else if (method === 'setTags')
        await plugin.setTags(['new'])
      else {
        const count = calls.length
        native.listeners.get('registration')!({ value: 'refreshed-token' })
        await vi.waitFor(() => expect(calls.slice(count)).toEqual(['register', 'sync']))
      }
    }

    describe.each(['register', 'setTags', 'token refresh'])('%s for the same recipient', (method) => {
      it.each(['push', 'setBadge', 'clearBadge'])('acknowledges a pending %s once with the current proof', async (source) => {
        const gate = Promise.withResolvers<void>()
        native.setBadge.mockReturnValueOnce(gate.promise)
        const badge = source === 'clearBadge' ? 0 : 4
        const write = source === 'push'
          ? native.listeners.get('notificationReceived')!({ badge, data: { capgoBadgeRevision: 20 } })
          : source === 'setBadge' ? plugin.setBadge(badge) : plugin.clearBadge()
        expect(native.setBadge).toHaveBeenCalledOnce()
        await refresh(method)
        native.getBadge.mockResolvedValue({ count: badge })
        gate.resolve()
        await write
        // The pushed badge listener returns void.
        await new Promise(resolve => setTimeout(resolve, 0))
        expect(requests.filter(request => request.event === 'badge_applied')).toMatchObject([
          { badge, recipientKey: 'recipient', deviceKey: 'device', eventProof: 'rotated' },
        ])
      })

      it('keeps an explicit sync response and acknowledges it with the current proof', async () => {
        const gate = Promise.withResolvers<Response>()
        respond = () => gate.promise
        const syncing = plugin.sync()
        await vi.waitFor(() => expect(calls).toEqual(['register', 'sync', 'sync']))
        respond = id => id === 'register' ? Response.json(refreshed) : ok()
        await refresh(method)
        gate.resolve(Response.json({ badge: 4, badgeRevision: 20 }))
        expect(await syncing).toMatchObject({ appliedBadge: true, badge: 4, badgeRevision: 20 })
        expect(requests.filter(request => request.event === 'badge_applied')).toMatchObject([
          { badge: 4, recipientKey: 'recipient', deviceKey: 'device', eventProof: 'rotated' },
        ])
      })
    })

    it('sends the refreshed proof when the native read delays an explicit sync', async () => {
      const gate = Promise.withResolvers<{ count: number }>()
      native.getBadge.mockReturnValueOnce(gate.promise)
      const syncing = plugin.sync()
      await refresh('setTags')
      gate.resolve({ count: 0 })
      await syncing
      expect(calls.slice(-3)).toEqual(['register', 'sync', 'sync'])
      expect(requests.at(-1)).toMatchObject({ eventProof: 'rotated' })
    })

    it('refreshes the proof while applying an explicit sync badge natively', async () => {
      const gate = Promise.withResolvers<void>()
      native.setBadge.mockReturnValueOnce(gate.promise)
      respond = () => Response.json({ badge: 4, badgeRevision: 20 })
      const syncing = plugin.sync()
      await vi.waitFor(() => expect(native.setBadge).toHaveBeenCalledOnce())
      respond = id => id === 'register' ? Response.json(refreshed) : ok()
      await refresh('setTags')
      gate.resolve()
      expect(await syncing).toMatchObject({ appliedBadge: true })
      expect(requests.filter(request => request.event === 'badge_applied')).toMatchObject([
        { badge: 4, eventProof: 'rotated' },
      ])
    })

    it.each(['recipientKey', 'deviceKey'])('rejects a changed %s returned during manual badge reporting', async (key) => {
      respond = id => id === 'register' ? Response.json({ ...refreshed, [key]: 'other' }) : ok()
      await plugin.setBadge(4)
      expect(requests.filter(request => request.event === 'badge_applied')).toEqual([])
    })

    it.each(['recipientKey', 'deviceKey', 'externalId', 'unregister'])('invalidates an old sync across %s changes and restoration', async (change) => {
      const gate = Promise.withResolvers<Response>()
      respond = () => gate.promise
      const syncing = plugin.sync()
      await vi.waitFor(() => expect(calls).toEqual(['register', 'sync', 'sync']))
      if (change === 'unregister') {
        respond = ok
        await plugin.unregister()
        native.listeners.get('registration')!({ value: 'next' })
      }
      else {
        respond = id => id === 'register' ? Response.json({ ...registration, [change]: 'other' }) : ok()
        await plugin.register({ ...options, externalId: change === 'externalId' ? 'other' : options.externalId })
      }
      respond = id => id === 'register' ? Response.json(registration) : ok()
      await plugin.register(options)
      gate.resolve(Response.json({ badge: 99, badgeRevision: 990 }))
      expect(await syncing).toEqual({ pendingEvents: 0 })
      expect(native.setBadge).not.toHaveBeenCalled()
    })
  })

  describe('first target selection during a native badge write', () => {
    const key = `capgo.notifications.badge.v1.${config.appId}`
    const saved = { appId: config.appId, badge: 9, badgeRevision: 10 }
    const options = { ...config, externalId: registration.externalId, identityProof: 'identity' }

    async function startWrite(source: string, data: Record<string, string> = {}) {
      native.getBadge.mockResolvedValue({ count: 9 })
      await plugin.addListener('notificationReceived', () => {})
      const gate = Promise.withResolvers<void>()
      native.setBadge.mockReturnValueOnce(gate.promise)
      const badge = source === 'clear' ? 0 : 4
      const badgeRevision = source === 'push' ? 20 : Date.now()
      vi.spyOn(Date, 'now').mockReturnValue(badgeRevision)
      const writing = source === 'push'
        ? native.listeners.get('notificationReceived')!({ badge, data: { capgoBadgeRevision: badgeRevision, ...data } })
        : source === 'clear' ? plugin.clearBadge() : plugin.setBadge(badge)
      expect(native.setBadge).toHaveBeenCalledOnce()
      return {
        badge,
        badgeRevision,
        async finish() {
          gate.resolve()
          await writing
          // The native push callback itself returns void.
          await new Promise(resolve => setTimeout(resolve, 0))
        },
      }
    }

    beforeEach(() => {
      seed(0)
      storage.set(key, JSON.stringify(saved))
    })

    describe.each(['configure', 'denied register'])('first selection via %s', (method) => {
      async function select() {
        if (method === 'configure')
          await plugin.configure(config)
        else
          await expect(plugin.register(options)).rejects.toThrow('permission was not granted')
      }

      it.each(['set', 'clear', 'push'])('persists and reports %s exactly once with the selected credentials', async (source) => {
        const { badge, badgeRevision, finish } = await startWrite(source, {
          capgoRecipientKey: registration.recipientKey,
          capgoDeviceKey: registration.deviceKey,
        })
        await select()
        await finish()
        expect(requests.filter(r => r.event)).toMatchObject([
          { ...registration, event: 'badge_applied', badge, badgeRevision },
        ])
        if (method === 'configure')
          expect(requests[0]).toMatchObject({ badge, badgeRevision })
        expect(JSON.parse(storage.get(key)!)).toEqual({ appId: config.appId, badge, badgeRevision })
        expect(pending()).toEqual([])
      })

      it.each(['capgoDeviceKey', 'capgoRecipientKey'])('isolates a pushed badge with a mismatched %s', async (field) => {
        const { finish } = await startWrite('push', {
          capgoRecipientKey: registration.recipientKey,
          capgoDeviceKey: registration.deviceKey,
          capgoEventProof: 'other-proof',
          [field]: 'other',
        })
        await select()
        await finish()
        expect(requests.filter(r => r.event)).toEqual([])
        if (method === 'configure')
          expect(requests[0]).toMatchObject(saved)
        expect(JSON.parse(storage.get(key)!)).toEqual(saved)
        expect(pending()).toEqual([])
      })
    })

    it('keeps a newer saved revision when the first target receives an older push', async () => {
      const newer = { ...saved, badgeRevision: 21 }
      storage.set(key, JSON.stringify(newer))
      const { finish } = await startWrite('push')
      await plugin.configure(config)
      await finish()
      expect(requests).toMatchObject([newer])
      expect(JSON.parse(storage.get(key)!)).toEqual(newer)
      expect(pending()).toEqual([])
    })

    it.each(['set', 'clear', 'push'])('does not use a previous account for %s if registration is denied', async (source) => {
      const { finish } = await startWrite(source)
      await expect(plugin.register({ ...options, externalId: 'other' })).rejects.toThrow('permission was not granted')
      await finish()
      expect(requests).toEqual([])
      expect(JSON.parse(storage.get(key)!)).toEqual(saved)
      expect(pending()).toEqual([])
    })

    describe.each(['set', 'clear'])('first register for another account during %s', (source) => {
      const next = { ...options, externalId: 'next' }
      const keys = { recipientKey: 'next-recipient', deviceKey: 'next-device', eventProof: 'next-proof' }

      async function startRegistration() {
        const write = await startWrite(source)
        native.listeners.get('registration')!({ value: 'token' })
        const gate = Promise.withResolvers<Response>()
        respond = id => id === 'register' ? gate.promise : ok()
        const registering = plugin.register(next)
        await vi.waitFor(() => expect(calls).toEqual(['register']))
        return { ...write, gate, registering }
      }

      it.each([
        ['registration', 'empty'],
        ['registration', 'older'],
        ['write', 'empty'],
        ['write', 'older'],
      ])('reports once when %s finishes first and sync is %s', async (first, server) => {
        const { gate, registering, finish, badge, badgeRevision } = await startRegistration()
        const current = { badge, badgeRevision }
        const registrationBody = { ...current, externalId: next.externalId }
        respond = id => id === 'register' ? Response.json(keys) : id === 'sync' && server === 'older' ? Response.json({ badge: 3, badgeRevision: 50 }) : ok()
        if (first === 'write') {
          native.getBadge.mockResolvedValue({ count: badge })
          await finish()
          expect(JSON.parse(storage.get(key)!)).toEqual(saved)
          expect(calls).toEqual(['register'])
        }
        gate.resolve(Response.json(keys))
        await registering
        if (first === 'registration') {
          native.getBadge.mockResolvedValue({ count: badge })
          await finish()
        }
        expect(requests.filter(r => r.event)).toMatchObject([{ ...registrationBody, ...keys, event: 'badge_applied' }])
        expect(requests.filter(r => r.pushToken)).toMatchObject([registrationBody])
        expect(requests.filter(r => !r.pushToken && !r.event)).toMatchObject([{ ...current, ...keys }])
        expect(native.setBadge).toHaveBeenCalledOnce()
        expect(JSON.parse(storage.get(key)!)).toEqual({ appId: config.appId, ...current })
        expect(pending()).toEqual([])
      })

      it('keeps the write until the first token arrives', async () => {
        const { finish, badge, badgeRevision } = await startWrite(source)
        native.requestPermissions.mockResolvedValue({ receive: 'granted' })
        respond = id => id === 'register' ? Response.json(keys) : ok()
        const registering = plugin.register(next)
        await vi.waitFor(() => expect(native.registerPush).toHaveBeenCalledOnce())
        native.getBadge.mockResolvedValue({ count: badge })
        await finish()
        expect(JSON.parse(storage.get(key)!)).toEqual(saved)
        expect(requests).toEqual([])
        for (const receive of native.registrationListeners)
          receive({ value: 'token' })
        await registering
        await vi.waitFor(() => expect(requests.filter(r => r.event)).toMatchObject([
          { ...keys, badge, badgeRevision, event: 'badge_applied' },
        ]))
        expect(requests.filter(r => r.pushToken).every(r => r.badge === badge && r.badgeRevision === badgeRevision)).toBe(true)
        expect(JSON.parse(storage.get(key)!)).toEqual({ appId: config.appId, badge, badgeRevision })
      })

      it.each(['app', 'server', 'recipient', 'logout'])('discards the manual write after a later %s switch', async (change) => {
        const { gate, registering, finish, badgeRevision } = await startRegistration()
        respond = id => id === 'register' ? Response.json(registration) : ok()
        const logout = change === 'logout' ? plugin.unregister() : undefined
        const recipient = change === 'recipient' ? plugin.setExternalId(registration.externalId, 'other-proof') : undefined
        if (change === 'app')
          await plugin.configure({ appId: 'com.example.b', serverUrl: 'https://b.example.test' })
        else if (change === 'server')
          await plugin.configure({ ...config, serverUrl: 'https://other.example.test' })
        if (recipient) {
          await new Promise(resolve => setTimeout(resolve, 0))
          expect(calls).toEqual(['register'])
        }
        await plugin.configure(config)
        gate.resolve(Response.json(keys))
        await Promise.all([registering, logout, recipient])
        if (logout)
          expect(requests.at(-1)).toMatchObject({ active: false, externalId: next.externalId })
        await finish()
        expect(requests.filter(r => r.event)).toEqual([])
        expect(requests.slice(1).some(r => r.badgeRevision === badgeRevision)).toBe(false)
        expect(pending()).toEqual([])
      })

      describe('manual revision across cold-start registration', () => {
        const older = { badge: 3, badgeRevision: 60 }
        const online = (id: string) => id === 'register' ? Response.json(keys) : id === 'sync' ? Response.json(older) : ok()

        function expectCurrent(badge: number, badgeRevision: number) {
          expect(native.setBadge).toHaveBeenCalledOnce()
          expect(requests.filter(r => r.pushToken)).toMatchObject([
            { externalId: next.externalId, badge, badgeRevision },
            { externalId: next.externalId, badge, badgeRevision },
          ])
          expect(requests.filter(r => r.event)).toMatchObject([
            { ...keys, event: 'badge_applied', externalId: next.externalId, badge, badgeRevision },
          ])
          expect(JSON.parse(storage.get(key)!)).toEqual({ appId: config.appId, badge, badgeRevision })
          expect(pending()).toEqual([])
        }

        it.each(['write', 'push'])('ignores a retained notificationOpened while waiting for permission with %s first', async (first) => {
          const { finish, badge, badgeRevision } = await startWrite(source)
          const permission = Promise.withResolvers<{ receive: string }>()
          native.requestPermissions.mockReturnValueOnce(permission.promise)
          respond = online
          const registering = plugin.register(next)
          await vi.waitFor(() => expect(native.requestPermissions).toHaveBeenCalledOnce())
          if (first === 'write') {
            native.getBadge.mockResolvedValue({ count: badge })
            await finish()
          }
          native.listeners.get('notificationOpened')!({
            notification: { id: 'old', badge: 3, data: { capgoBadgeRevision: 60, capgoRecipientKey: registration.recipientKey, capgoDeviceKey: registration.deviceKey } },
          })
          if (first === 'push') {
            native.getBadge.mockResolvedValue({ count: badge })
            await finish()
          }
          await new Promise(resolve => setTimeout(resolve, 0))
          const beforeToken = storage.get(key)
          permission.resolve({ receive: 'granted' })
          await vi.waitFor(() => expect(native.registerPush).toHaveBeenCalledOnce())
          for (const receive of native.registrationListeners)
            receive({ value: 'token' })
          await registering
          expect(JSON.parse(beforeToken!)).toEqual(saved)
          expectCurrent(badge, badgeRevision)
        })

        async function failRegistration(first: string) {
          const { gate, registering, finish, badge, badgeRevision } = await startRegistration()
          respond = online
          if (first === 'write') {
            native.getBadge.mockResolvedValue({ count: badge })
            await finish()
          }
          gate.reject(new Error('offline'))
          await expect(registering).rejects.toThrow('offline')
          if (first === 'registration') {
            native.getBadge.mockResolvedValue({ count: badge })
            await finish()
          }
          return { badge, badgeRevision }
        }

        it.each(['registration', 'write'])('retains the revision on retry after failure with %s first', async (first) => {
          const { badge, badgeRevision } = await failRegistration(first)
          await plugin.register(next)
          expectCurrent(badge, badgeRevision)
        })

        it.each(['registration', 'write'])('isolates cached sync before retry with %s first', async (first) => {
          const { badge, badgeRevision } = await failRegistration(first)
          await plugin.sync()
          expect(requests.at(-1)).toMatchObject({ ...saved, recipientKey: registration.recipientKey, eventProof: registration.eventProof })
          expect(JSON.parse(storage.get(key)!)).toEqual(saved)
          await plugin.register(next)
          expectCurrent(badge, badgeRevision)
        })

        it('replaces the staged count and revision with a newer manual write', async () => {
          const { badgeRevision } = await failRegistration('write')
          const newer = { badge: 8, badgeRevision: badgeRevision + 1 }
          vi.mocked(Date.now).mockReturnValue(newer.badgeRevision)
          native.getBadge.mockResolvedValue({ count: newer.badge })
          respond = offline
          await expect(plugin.setBadge(newer.badge)).rejects.toThrow('Failed to fetch')
          expect(JSON.parse(storage.get(key)!)).toEqual(saved)
          respond = online
          await plugin.register(next)
          expect(requests.filter(r => r.pushToken).slice(1)).toMatchObject([newer, newer])
          expect(requests.filter(r => r.event)).toEqual([])
          expect(JSON.parse(storage.get(key)!)).toMatchObject(newer)
        })

        it('reports once if the retry succeeds before the native write completes', async () => {
          const { gate, registering, finish, badge, badgeRevision } = await startRegistration()
          gate.reject(new Error('offline'))
          await expect(registering).rejects.toThrow('offline')
          respond = online
          await plugin.register(next)
          expect(requests.filter(r => r.event)).toEqual([])
          native.getBadge.mockResolvedValue({ count: badge })
          await finish()
          expectCurrent(badge, badgeRevision)
        })

        it('accepts a newer push after the selected account registers', async () => {
          const { badgeRevision } = await failRegistration('write')
          await plugin.register(next)
          const newer = { badge: 8, badgeRevision: badgeRevision + 1 }
          native.listeners.get('notificationReceived')!({
            badge: newer.badge,
            data: { capgoBadgeRevision: newer.badgeRevision, capgoRecipientKey: keys.recipientKey, capgoDeviceKey: keys.deviceKey },
          })
          await vi.waitFor(() => expect(requests.filter(r => r.event).at(-1)).toMatchObject({ ...keys, ...newer }))
          expect(JSON.parse(storage.get(key)!)).toMatchObject(newer)
        })

        it('keeps the previous write if its replacement fails natively', async () => {
          const { badge, badgeRevision } = await failRegistration('write')
          native.setBadge.mockRejectedValueOnce(new Error('native failure'))
          await expect(plugin.setBadge(6)).rejects.toThrow('native failure')
          await plugin.register(next)
          expect(requests.filter(r => r.pushToken).at(-1)).toMatchObject({ badge, badgeRevision })
          expect(requests.filter(r => r.event)).toMatchObject([{ ...keys, badge, badgeRevision }])
          expect(JSON.parse(storage.get(key)!)).toMatchObject({ badge, badgeRevision })
        })

        it('accepts a genuinely newer server badge after retry', async () => {
          const { badgeRevision } = await failRegistration('registration')
          const newer = { badge: 8, badgeRevision: badgeRevision + 1 }
          respond = id => id === 'sync' ? Response.json(newer) : online(id)
          await plugin.register(next)
          expect(native.setBadge).toHaveBeenLastCalledWith({ count: newer.badge })
          expect(JSON.parse(storage.get(key)!)).toMatchObject(newer)
          expect(requests.filter(r => r.event).at(-1)).toMatchObject({ ...keys, ...newer })
        })

        it.each(['account', 'app', 'server', 'logout'])('discards the revision after failure and a subsequent %s change', async (change) => {
          const { badgeRevision } = await failRegistration('write')
          native.getBadge.mockResolvedValue({ count: 9 })
          if (change === 'app')
            await plugin.configure({ appId: 'com.example.b', serverUrl: 'https://b.example.test' })
          else if (change === 'server')
            await plugin.configure({ ...config, serverUrl: 'https://other.example.test' })
          else if (change === 'account')
            await plugin.setExternalId(registration.externalId, 'previous')
          else {
            await plugin.unregister()
            native.listeners.get('registration')!({ value: 'new-token' })
          }
          await plugin.register(next)
          expect(requests.slice(1).some(r => r.badgeRevision === badgeRevision)).toBe(false)
        })
      })

      it.each(['registration', 'write'])('preserves the cached account after failure with %s first', async (first) => {
        const { gate, registering, finish, badge } = await startRegistration()
        respond = ok
        if (first === 'write') {
          native.getBadge.mockResolvedValue({ count: badge })
          await finish()
        }
        gate.reject(new Error('offline'))
        await expect(registering).rejects.toThrow('offline')
        if (first === 'registration')
          await finish()
        expect(calls).toEqual(['register'])
        expect(JSON.parse(storage.get(key)!)).toEqual(saved)
        expect(JSON.parse(storage.get(`capgo.notifications.registration.v1.${config.appId}`)!)).toMatchObject(registration)
        expect(pending()).toEqual([])
      })
    })

    it.each(['app', 'server', 'recipient', 'logout'])('rejects a pending write after a real %s switch and return', async (change) => {
      const { finish } = await startWrite('push')
      await plugin.configure(config)
      if (change === 'app')
        await plugin.configure({ appId: 'com.example.b', serverUrl: 'https://b.example.test' })
      else if (change === 'server')
        await plugin.configure({ ...config, serverUrl: 'https://other.example.test' })
      else if (change === 'recipient')
        await plugin.setExternalId('other', 'other-proof')
      else
        await plugin.unregister()
      await plugin.configure(config)
      await plugin.setExternalId(options.externalId, options.identityProof)
      await finish()
      expect(requests.filter(r => r.event)).toEqual([])
      expect(pending()).toEqual([])
    })
  })

  describe('first registration during a badge write', () => {
    const options = { ...config, externalId: 'selected', identityProof: 'identity' }
    const selected = { ...registration, externalId: 'selected', recipientKey: 'selected-recipient', deviceKey: 'selected-device', eventProof: 'selected-proof' }
    const online = (id: string) => id === 'register' ? Response.json(selected) : ok()

    async function prepare(cached: boolean) {
      if (cached)
        seed(0)
      await plugin.configure(config)
      native.listeners.get('registration')!({ value: 'token' })
    }

    describe.each([false, true])('overlapping registrations with previous user cached: %s', (cached) => {
      it.each([
        ['older', 'offline'],
        ['newer', 'offline'],
        ['older', '503'],
        ['newer', '503'],
        ['older', 'success'],
        ['newer', 'success'],
      ])('uses the latest success when %s finishes first and the newer result is %s', async (first, outcome) => {
        await prepare(cached)
        requests.length = 0
        calls.length = 0
        const older = Promise.withResolvers<Response>()
        const newer = Promise.withResolvers<Response>()
        respond = id => id === 'register' ? older.promise : ok()
        const oldCall = plugin.register(options)
        await vi.waitFor(() => expect(calls).toEqual(['register']))
        respond = id => id === 'register' ? newer.promise : ok()
        const newCall = plugin.register({ ...options, identityProof: 'newer' })
        await vi.waitFor(() => expect(calls).toEqual(['register', 'register']))
        const prior = { ...selected, badgeRevision: 990 }
        const next = { ...selected, eventProof: 'newer-proof', badgeRevision: 20 }
        const key = `capgo.notifications.registration.v1.${config.appId}`
        if (first === 'older') {
          older.resolve(Response.json(prior))
          await oldCall
          expect(JSON.parse(storage.get(key) ?? 'null')).toMatchObject({ ...prior, identityProof: options.identityProof })
        }
        if (outcome === 'success') {
          newer.resolve(Response.json(next))
          await newCall
        }
        else {
          if (outcome === 'offline')
            newer.reject(new TypeError('offline'))
          else
            newer.resolve(new Response('503', { status: 503 }))
          await expect(newCall).rejects.toThrow(outcome)
        }
        if (first === 'newer') {
          older.resolve(Response.json(prior))
          await oldCall
        }
        const winner = outcome === 'success' ? next : prior
        const identityProof = outcome === 'success' ? 'newer' : options.identityProof
        expect(JSON.parse(storage.get(key) ?? 'null')).toMatchObject({ ...winner, identityProof })
        await vi.waitFor(() => expect(calls).toEqual(['register', 'register', 'sync']))
        const sync = { eventProof: winner.eventProof, recipientKey: selected.recipientKey, deviceKey: selected.deviceKey, badgeRevision: winner.badgeRevision }
        const opened = { externalId: selected.externalId, recipientKey: selected.recipientKey, deviceKey: selected.deviceKey, event: 'opened' }
        await plugin.sync()
        await plugin.trackOpened({ eventId: 'live', campaignId: 'campaign', notificationId: 'live', eventProof: 'open' })
        await reloadPlugin()
        await plugin.configure(config)
        await plugin.trackOpened({ eventId: 'reload', campaignId: 'campaign', notificationId: 'reload', eventProof: 'open' })
        expect(calls.slice(2)).toEqual(['sync', 'sync', 'live', 'sync', 'reload'])
        expect(requests.slice(2)).toMatchObject([sync, sync, opened, sync, opened])
      })
    })

    it('keeps the middle success when the newest fails and the oldest returns late', async () => {
      await prepare(false)
      const older = Promise.withResolvers<Response>()
      const middle = Promise.withResolvers<Response>()
      const latest = Promise.withResolvers<Response>()
      respond = id => id === 'register' ? older.promise : ok()
      const first = plugin.register({ ...options, identityProof: 'first' })
      await vi.waitFor(() => expect(calls).toHaveLength(1))
      respond = id => id === 'register' ? middle.promise : ok()
      const second = plugin.register(options)
      await vi.waitFor(() => expect(calls).toHaveLength(2))
      respond = id => id === 'register' ? latest.promise : ok()
      const third = plugin.register({ ...options, identityProof: 'third' })
      await vi.waitFor(() => expect(calls).toHaveLength(3))
      middle.resolve(Response.json({ ...selected, badgeRevision: 10 }))
      await second
      latest.reject(new Error('offline'))
      await expect(third).rejects.toThrow('offline')
      await vi.waitFor(() => expect(calls).toContain('sync'))
      older.resolve(Response.json({ ...selected, eventProof: 'obsolete', badgeRevision: 990 }))
      await first
      expect(calls).toEqual(['register', 'register', 'register', 'sync'])
      expect(requests.at(-1)).toMatchObject({ eventProof: selected.eventProof, badgeRevision: 10 })
      respond = online
      await plugin.setTags(['check'])
      expect(requests.at(-2)).toMatchObject({ identityProof: options.identityProof, badgeRevision: 10 })
    })

    it('drops the deferred sync if the account changes before the newer failure', async () => {
      await prepare(false)
      const older = Promise.withResolvers<Response>()
      const newer = Promise.withResolvers<Response>()
      respond = id => id === 'register' ? older.promise : ok()
      const first = plugin.register(options)
      await vi.waitFor(() => expect(calls).toHaveLength(1))
      respond = id => id === 'register' ? newer.promise : ok()
      const second = plugin.register({ ...options, identityProof: 'newer' })
      await vi.waitFor(() => expect(calls).toHaveLength(2))
      older.resolve(Response.json({ ...selected, badgeRevision: 990 }))
      await first
      respond = id => id === 'register' ? Response.json(registration) : ok()
      const changing = plugin.register({ ...options, externalId: registration.externalId })
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(calls).toEqual(['register', 'register'])
      newer.reject(new Error('offline'))
      await expect(second).rejects.toThrow('offline')
      await changing
      expect(calls).toEqual(['register', 'register', 'register', 'sync'])
      expect(requests.at(-1)).toMatchObject({ recipientKey: registration.recipientKey, badgeRevision: 0 })
    })

    function expectAcknowledgement(badge: number, eventProof = selected.eventProof) {
      expect(requests.filter(request => request.event === 'badge_applied')).toMatchObject([
        { badge, externalId: selected.externalId, recipientKey: selected.recipientKey, deviceKey: selected.deviceKey, eventProof },
      ])
    }

    describe.each([false, true])('previous user cached: %s', (cached) => {
      it.each(['setBadge', 'clearBadge'])('acknowledges %s when it completes a failed registration', async (method) => {
        await prepare(cached)
        respond = offline
        await expect(plugin.register(options)).rejects.toThrow('Failed to fetch')
        respond = online
        const badge = method === 'setBadge' ? 4 : 0
        native.getBadge.mockResolvedValue({ count: badge })
        if (method === 'setBadge')
          await plugin.setBadge(badge)
        else
          await plugin.clearBadge()
        expectAcknowledgement(badge)
      })
    })

    async function startManualRegistration(cached: boolean, method: string) {
      await prepare(cached)
      respond = offline
      await expect(plugin.register(options)).rejects.toThrow('Failed to fetch')
      const badge = method === 'setBadge' ? 4 : 0
      native.getBadge.mockResolvedValue({ count: badge })
      const manual = Promise.withResolvers<Response>()
      respond = () => manual.promise
      const writing = method === 'setBadge' ? plugin.setBadge(badge) : plugin.clearBadge()
      await vi.waitFor(() => expect(calls.filter(id => id === 'register')).toHaveLength(2))
      return { manual, writing, badge }
    }

    describe.each([false, true])('concurrent registration with previous user cached: %s', (cached) => {
      it.each([
        ['setBadge', 'manual', 'success', 'register'],
        ['setBadge', 'retry', 'success', 'register'],
        ['clearBadge', 'manual', 'success', 'register'],
        ['clearBadge', 'retry', 'success', 'register'],
        ['setBadge', 'manual', 'failure', 'register'],
        ['setBadge', 'retry', 'failure', 'register'],
        ['clearBadge', 'manual', 'failure', 'register'],
        ['clearBadge', 'retry', 'failure', 'register'],
        ['setBadge', 'manual', 'failure', 'setTags'],
        ['setBadge', 'retry', 'failure', 'setTags'],
        ['clearBadge', 'manual', 'failure', 'setTags'],
        ['clearBadge', 'retry', 'failure', 'setTags'],
      ])('acknowledges %s once when %s settles first with manual %s during %s', async (method, first, outcome, overlap) => {
        const { manual, writing, badge } = await startManualRegistration(cached, method)
        const revision = requests.at(-1)?.badgeRevision
        const key = `capgo.notifications.registration.v1.${config.appId}`
        const previous = storage.get(key)
        const retry = Promise.withResolvers<Response>()
        respond = id => id === 'register' ? retry.promise : ok()
        const identityProof = overlap === 'register' ? 'newer' : options.identityProof
        const registering = overlap === 'register' ? plugin.register({ ...options, identityProof }) : plugin.setTags(['new'])
        await vi.waitFor(() => expect(calls.filter(id => id === 'register')).toHaveLength(3))
        const newer = { ...selected, eventProof: 'new-proof' }
        if (first === 'retry') {
          retry.resolve(Response.json(newer))
          await registering
        }
        if (outcome === 'failure') {
          const failure = new Error('manual registration failed')
          manual.reject(failure)
          await expect(writing).rejects.toBe(failure)
        }
        else {
          manual.resolve(Response.json(selected))
          await writing
        }
        if (first === 'manual') {
          if (outcome === 'failure') {
            expect(storage.get(key)).toBe(previous)
            expect(requests.some(r => r.event)).toBe(false)
          }
          else {
            expect(JSON.parse(storage.get(key)!)).toMatchObject({ ...selected, identityProof: options.identityProof, badgeRevision: revision })
            expectAcknowledgement(badge)
          }
          retry.resolve(Response.json(newer))
          await registering
        }
        const proof = first === 'manual' && outcome === 'success' ? selected.eventProof : newer.eventProof
        await vi.waitFor(() => expectAcknowledgement(badge, proof))
        expect(requests.find(r => r.event)?.badgeRevision).toBe(revision)
        expect(calls.filter(id => id === 'register')).toHaveLength(3)
        expect(JSON.parse(storage.get(key)!)).toMatchObject({ externalId: selected.externalId, identityProof, eventProof: newer.eventProof })
      })
    })

    it.each(['first', 'second', 'neither'])('reports at most once across two tag updates, first success: %s', async (winner) => {
      const { manual, writing, badge } = await startManualRegistration(true, 'setBadge')
      const first = Promise.withResolvers<Response>()
      const second = Promise.withResolvers<Response>()
      respond = id => id === 'register' ? first.promise : ok()
      const one = plugin.setTags(['one'])
      await vi.waitFor(() => expect(calls.filter(id => id === 'register')).toHaveLength(3))
      respond = id => id === 'register' ? second.promise : ok()
      const two = plugin.setTags(['two'])
      await vi.waitFor(() => expect(calls.filter(id => id === 'register')).toHaveLength(4))
      manual.reject(new Error('manual failure'))
      await expect(writing).rejects.toThrow('manual failure')
      if (winner === 'first') {
        first.resolve(Response.json(selected))
        await one
      }
      else {
        first.reject(new Error('first failed'))
        await expect(one).rejects.toThrow('first failed')
      }
      if (winner === 'neither') {
        second.reject(new Error('second failed'))
        await expect(two).rejects.toThrow('second failed')
        respond = online
        await plugin.setTags(['later'])
        expect(requests.filter(r => r.event)).toEqual([])
      }
      else {
        second.resolve(Response.json({ ...selected, eventProof: 'second-proof' }))
        await two
        expectAcknowledgement(badge, winner === 'first' ? selected.eventProof : 'second-proof')
        expect(calls.filter(id => id === 'register')).toHaveLength(4)
      }
    })

    it('reports the original write once while the successful registration is still syncing', async () => {
      const { manual, writing, badge } = await startManualRegistration(false, 'setBadge')
      const revision = requests.at(-1)?.badgeRevision
      const retry = Promise.withResolvers<Response>()
      const sync = Promise.withResolvers<Response>()
      respond = id => id === 'register' ? retry.promise : id === 'sync' ? sync.promise : offline()
      const registering = plugin.register(options)
      await vi.waitFor(() => expect(calls.filter(id => id === 'register')).toHaveLength(3))
      manual.reject(new Error('manual failure'))
      await expect(writing).rejects.toThrow('manual failure')
      retry.resolve(Response.json({ ...selected, badgeRevision: Number(revision) + 10 }))
      await vi.waitFor(() => expectAcknowledgement(badge))
      sync.resolve(ok())
      await registering
      expectAcknowledgement(badge)
      expect(pending()).toMatchObject([{ attempts: 1, badge, badgeRevision: revision, eventProof: selected.eventProof }])
    })

    it('does not use a cached registration for the same account after a failed manual request', async () => {
      await prepare(false)
      respond = online
      await plugin.register(options)
      respond = offline
      await expect(plugin.setBadge(4)).rejects.toThrow('Failed to fetch')
      respond = online
      await plugin.register(options)
      expect(requests.filter(r => r.event)).toEqual([])
    })

    it.each(['none', 'failed', 'account', 'origin', 'logout'])('does not recover a failed manual request after %s overlap', async (change) => {
      const { manual, writing } = await startManualRegistration(true, 'setBadge')
      const retry = Promise.withResolvers<Response>()
      respond = () => retry.promise
      const registering = change === 'none' ? undefined : plugin.register(options)
      if (registering)
        await vi.waitFor(() => expect(calls.filter(id => id === 'register')).toHaveLength(3))
      manual.reject(new Error('manual failure'))
      await expect(writing).rejects.toThrow('manual failure')
      respond = online
      if (change === 'failed') {
        retry.reject(new Error('retry failure'))
        await expect(registering).rejects.toThrow('retry failure')
      }
      else if (registering) {
        const changing = change === 'account' ? plugin.register({ ...options, externalId: 'other' }) : undefined
        if (change === 'origin')
          await plugin.configure({ ...config, serverUrl: 'https://other.example.test' })
        else if (change === 'logout') {
          const logout = plugin.unregister()
          native.listeners.get('registration')!({ value: 'next' })
          const successor = plugin.register(options)
          retry.resolve(Response.json(selected))
          await Promise.all([registering, logout, successor])
          expect(requests.filter(r => r.pushToken).slice(-2)).toMatchObject([
            { active: false, externalId: options.externalId },
            { active: true, pushToken: 'next' },
          ])
        }
        if (change !== 'logout') {
          const invalidated = changing && expect(changing).rejects.toThrow('configuration changed')
          await plugin.register(options)
          retry.resolve(Response.json(selected))
          await registering
          await invalidated
        }
      }
      await plugin.register(options)
      expect(requests.filter(r => r.event)).toEqual([])
    })

    it('never fills an empty proof in the manual response from the previous account', async () => {
      const { manual, writing } = await startManualRegistration(true, 'setBadge')
      const retry = Promise.withResolvers<Response>()
      respond = id => id === 'register' ? retry.promise : ok()
      const registering = plugin.register(options)
      await vi.waitFor(() => expect(calls.filter(id => id === 'register')).toHaveLength(3))
      manual.resolve(Response.json({ ...selected, eventProof: '' }))
      await writing
      retry.resolve(Response.json(selected))
      await registering
      expect(requests.filter(request => request.event === 'badge_applied')).toEqual([])
    })

    it.each(['account', 'origin', 'logout'])('rejects a late manual response after switching away and back via %s', async (change) => {
      const { manual, writing } = await startManualRegistration(false, 'setBadge')
      respond = online
      if (change === 'logout') {
        // Start the successor before the old response arrives. The logout
        // now has to wait for that write, and the successor for logout.
        const logout = plugin.unregister()
        native.listeners.get('registration')!({ value: 'next' })
        const successor = plugin.register(options)
        await new Promise(resolve => setTimeout(resolve, 0))
        expect(requests.map(r => r.active)).toEqual([true, true])
        manual.resolve(Response.json(selected))
        await Promise.all([logout, successor])
        expect(requests.filter(r => r.pushToken).map(r => r.active)).toEqual([true, true, false, true])
        expect(requests.at(-2)).toMatchObject({ pushToken: 'next', active: true })
      }
      else {
        const changing = change === 'account' ? plugin.register({ ...options, externalId: 'other' }) : undefined
        if (change === 'origin')
          await plugin.configure({ ...config, serverUrl: 'https://other.example.test' })
        const invalidated = changing && expect(changing).rejects.toThrow('configuration changed')
        await plugin.register(options)
        manual.resolve(Response.json(selected))
        await invalidated
      }
      await writing
      expect(requests.filter(request => request.event === 'badge_applied')).toEqual([])
    })

    it.each(['setBadge', 'clearBadge', 'push'])('keeps %s when the first registration completes during the native write', async (source) => {
      await prepare(false)
      const register = Promise.withResolvers<Response>()
      respond = () => register.promise
      const registering = plugin.register(options)
      await vi.waitFor(() => expect(calls).toEqual(['register']))
      const gate = Promise.withResolvers<void>()
      native.setBadge.mockReturnValueOnce(gate.promise)
      const badge = source === 'clearBadge' ? 0 : 4
      const write = source === 'push'
        ? native.listeners.get('notificationReceived')!({ badge, data: { capgoBadgeRevision: 20 } })
        : source === 'setBadge' ? plugin.setBadge(badge) : plugin.clearBadge()
      expect(native.setBadge).toHaveBeenCalledOnce()
      respond = online
      register.resolve(Response.json(selected))
      await registering
      native.getBadge.mockResolvedValue({ count: badge })
      gate.resolve()
      await write
      await new Promise(resolve => setTimeout(resolve, 0))
      expectAcknowledgement(badge)
    })

    it.each(['capgoRecipientKey', 'capgoDeviceKey'])('never mixes a pushed %s with another first registration', async (field) => {
      await prepare(false)
      const gate = Promise.withResolvers<void>()
      native.setBadge.mockReturnValueOnce(gate.promise)
      native.listeners.get('notificationReceived')!({ badge: 4, data: { capgoBadgeRevision: 20, [field]: 'other' } })
      expect(native.setBadge).toHaveBeenCalledOnce()
      respond = online
      await plugin.register(options)
      gate.resolve()
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(requests.filter(request => request.event === 'badge_applied')).toEqual([])
    })

    it('discards a sync started for the cached user after the next registration failed', async () => {
      await prepare(true)
      respond = offline
      await expect(plugin.register(options)).rejects.toThrow('Failed to fetch')
      const gate = Promise.withResolvers<Response>()
      respond = () => gate.promise
      const syncing = plugin.sync()
      await vi.waitFor(() => expect(calls).toEqual(['sync', 'register', 'sync']))
      expect(requests.at(-1)).toMatchObject({ recipientKey: registration.recipientKey })
      respond = online
      native.getBadge.mockResolvedValue({ count: 4 })
      await plugin.setBadge(4)
      gate.resolve(Response.json({ badge: 99, badgeRevision: Date.now() + 100_000 }))
      expect(await syncing).toEqual({ pendingEvents: 0 })
      expect(native.setBadge).not.toHaveBeenCalledWith({ count: 99 })
      expectAcknowledgement(4)
    })
  })

  describe('registration during origin recovery', () => {
    const marker = `capgo.notifications.origin.v1.${config.appId}`
    const key = `capgo.notifications.registration.v1.${config.appId}`
    const badgeKey = `capgo.notifications.badge.v1.${config.appId}`
    const options = { externalId: 'new', identityProof: 'new-identity' }
    const keys = { recipientKey: 'new-recipient', deviceKey: 'new-device' }
    const next = { ...keys, eventProof: 'new-proof' }
    const opened = { campaignId: 'campaign', notificationId: 'opened', eventProof: 'delivery' }

    async function prepare(cached = true) {
      if (cached) {
        seed(0)
        storage.set(marker, config.serverUrl)
        storage.set(badgeKey, JSON.stringify({ appId: config.appId, badge: 9, badgeRevision: Date.now() + 100_000 }))
      }
      const read = localStorage.getItem
      const blocked = vi.spyOn(localStorage, 'getItem').mockImplementation((name) => {
        if (name === marker)
          throw new Error('marker unavailable')
        return read(name)
      })
      await plugin.configure(config)
      native.listeners.get('registration')!({ value: 'token' })
      respond = id => id === 'register' ? Response.json(next) : ok()
      return () => blocked.mockRestore()
    }

    async function expectCurrent() {
      requests.length = 0
      await plugin.sync()
      await plugin.trackOpened(opened)
      expect(requests).toMatchObject([
        next,
        { ...opened, ...keys, externalId: options.externalId },
      ])
      expect(JSON.parse(storage.get(key) ?? 'null')).toMatchObject({ ...next, ...options })
      expect(storage.has(`${key}:${config.serverUrl}`)).toBe(false)
    }

    describe.each([false, true])('cached user: %s', (cached) => {
      it.each([false, true])('retains the saved identity and manual badge (reload: %s)', async (reload) => {
        const recover = await prepare(cached)
        await plugin.register(options)
        native.getBadge.mockResolvedValue({ count: 4 })
        await plugin.setBadge(4)
        const revision = requests.at(-1)!.badgeRevision
        recover()
        if (reload)
          await reloadPlugin()
        requests.length = 0
        await plugin.configure(config)
        expect(requests).toMatchObject([{ ...next, badge: 4, badgeRevision: revision }])
        await expectCurrent()
        expect(storage.has(`${badgeKey}:${config.serverUrl}`)).toBe(false)
        if (!reload) {
          await plugin.setTags(['new-tag'])
          expect(requests.at(-2)).toMatchObject({ ...options, tags: ['new-tag'] })
        }
        await plugin.unregister()
        await reloadPlugin()
        requests.length = 0
        await plugin.configure(config)
        await plugin.trackOpened(opened)
        expect(requests).toEqual([])
      })

      it('accepts a registration already in flight and persists it across reload', async () => {
        const recover = await prepare(cached)
        const gate = Promise.withResolvers<Response>()
        respond = id => id === 'register' ? gate.promise : ok()
        const registering = plugin.register(options)
        await vi.waitFor(() => expect(calls).toEqual(['register']))
        recover()
        await plugin.configure(config)
        gate.resolve(Response.json(next))
        await registering
        await expectCurrent()
        await reloadPlugin()
        await plugin.configure(config)
        await expectCurrent()
      })
    })

    it.each([false, true])('does not restore a cached account after provisional logout (reload: %s)', async (reload) => {
      const recover = await prepare()
      await plugin.register(options)
      await plugin.unregister()
      recover()
      if (reload)
        await reloadPlugin()
      requests.length = 0
      await plugin.configure(config)
      await plugin.trackOpened(opened)
      await reloadPlugin()
      await plugin.configure(config)
      expect(requests).toEqual([])
      expect(storage.has(key)).toBe(false)
      expect(storage.has(`${key}:${config.serverUrl}`)).toBe(false)
    })

    it('never restores the hidden user when logout follows a failed cache migration', async () => {
      const recover = await prepare()
      await plugin.register(options)
      recover()
      await reloadPlugin()
      const write = localStorage.setItem
      const quota = vi.spyOn(localStorage, 'setItem').mockImplementation((name, value) => {
        if (name === key)
          throw new Error('quota')
        write(name, value)
      })
      await plugin.configure(config)
      expect(requests.at(-1)).toMatchObject(next)
      await plugin.unregister()
      quota.mockRestore()
      await reloadPlugin()
      requests.length = 0
      await plugin.configure(config)
      await plugin.trackOpened(opened)
      expect(requests).toEqual([])
      expect(storage.has(key)).toBe(false)
      expect(storage.has(`${key}:${config.serverUrl}`)).toBe(false)
    })

    it('persists the in-memory registration when the original writes were blocked', async () => {
      const recover = await prepare()
      const blocked = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('quota') })
      await plugin.register(options)
      blocked.mockRestore()
      recover()
      await plugin.configure(config)
      await reloadPlugin()
      await plugin.configure(config)
      await expectCurrent()
    })

    it('keeps an explicit sync and its badge acknowledgement across recovery', async () => {
      const recover = await prepare()
      await plugin.register(options)
      const gate = Promise.withResolvers<Response>()
      respond = () => gate.promise
      calls.length = 0
      const syncing = plugin.sync()
      await vi.waitFor(() => expect(calls).toEqual(['sync']))
      recover()
      respond = ok
      await plugin.configure(config)
      gate.resolve(Response.json({ badge: 5, badgeRevision: 42 }))
      expect(await syncing).toMatchObject({ appliedBadge: true, badge: 5, badgeRevision: 42 })
      expect(requests.filter(r => r.event)).toMatchObject([{ ...next, event: 'badge_applied', badge: 5, badgeRevision: 42 }])
    })

    it('keeps an outstanding native badge write and reports it once with the recovered identity', async () => {
      const recover = await prepare()
      await plugin.register(options)
      const gate = Promise.withResolvers<void>()
      native.setBadge.mockReturnValueOnce(gate.promise)
      const writing = plugin.setBadge(6)
      recover()
      await plugin.configure(config)
      expect(requests.at(-1)).toMatchObject({ ...next, badge: 6 })
      native.getBadge.mockResolvedValue({ count: 6 })
      gate.resolve()
      await writing
      expect(requests.filter(r => r.event)).toMatchObject([{ ...next, event: 'badge_applied', badge: 6 }])
      await expectCurrent()
    })

    it('does not reapply a migrated registration while event storage is still unreadable', async () => {
      const recover = await prepare()
      await plugin.register(options)
      recover()
      const read = localStorage.getItem
      const blocked = vi.spyOn(localStorage, 'getItem').mockImplementation((name) => {
        if (name === `capgo.notifications.events.v1.${config.appId}`)
          throw new Error('queue unavailable')
        return read(name)
      })
      await plugin.configure(config)
      await expectCurrent()
      await plugin.unregister()
      await plugin.configure({ appId: 'com.example.b', serverUrl: 'https://b.example.test' })
      blocked.mockRestore()
      requests.length = 0
      await plugin.configure(config)
      await plugin.trackOpened(opened)
      expect(requests).toEqual([])
      expect(storage.has(key)).toBe(false)
    })

    it('keeps alternate origin credentials separate at recovery and logout', async () => {
      const recover = await prepare()
      const other = 'https://other.example.test'
      storage.set(marker, other)
      const original = storage.get(key)
      await plugin.register(options)
      recover()
      await plugin.configure(config)
      expect(requests.at(-1)).toMatchObject(next)
      await plugin.unregister()
      expect(storage.get(key)).toBe(original)
      await reloadPlugin()
      requests.length = 0
      await plugin.configure(config)
      expect(requests).toEqual([])
    })

    it.each([{ ...config, serverUrl: 'https://other.example.test' }, { appId: 'com.example.b', serverUrl: 'https://b.example.test' }])('invalidates in-flight credentials when switching to $serverUrl', async (other) => {
      const recover = await prepare()
      const gate = Promise.withResolvers<Response>()
      respond = id => id === 'register' ? gate.promise : ok()
      const registering = plugin.register(options)
      await vi.waitFor(() => expect(calls).toEqual(['register']))
      recover()
      await plugin.configure(other)
      await plugin.configure(config)
      gate.resolve(Response.json(next))
      await registering
      await plugin.sync()
      expect(requests.at(-1)).toMatchObject({ recipientKey: registration.recipientKey })
      expect(requests.some(r => r.recipientKey === keys.recipientKey)).toBe(false)
    })
  })

  describe('logout and origin compatibility', () => {
    const options = { externalId: registration.externalId, identityProof: 'identity' }
    const key = `capgo.notifications.registration.v1.${config.appId}`

    function refresh(value = 'refresh') {
      native.listeners.get('registration')!({ value })
    }

    async function prepare() {
      await plugin.configure(config)
      refresh('first')
      respond = id => id === 'register' ? Response.json(registration) : ok()
      await plugin.register(options)
      requests.length = 0
      calls.length = 0
    }

    it('cancels a native refresh before send without waiting for its badge read', async () => {
      await prepare()
      const read = Promise.withResolvers<{ count: number }>()
      native.getBadge.mockClear().mockReturnValueOnce(read.promise)
      refresh()
      await vi.waitFor(() => expect(native.getBadge).toHaveBeenCalledOnce())
      await plugin.unregister()
      read.resolve({ count: 0 })
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(requests).toMatchObject([{ ...options, active: false, pushToken: 'refresh' }])
      expect(storage.has(key)).toBe(false)
    })

    it.each(['success', 'failure'])('deactivates after both outstanding refreshes finish with %s', async (outcome) => {
      await prepare()
      const first = Promise.withResolvers<Response>()
      const second = Promise.withResolvers<Response>()
      respond = () => first.promise
      refresh()
      await vi.waitFor(() => expect(calls).toEqual(['register']))
      respond = () => second.promise
      refresh('latest')
      await vi.waitFor(() => expect(calls).toHaveLength(2))
      respond = ok
      const logout = plugin.unregister()
      second.resolve(Response.json(registration))
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(requests.map(r => r.active)).toEqual([true, true])
      first.resolve(outcome === 'success' ? Response.json(registration) : new Response('unavailable', { status: 503 }))
      await logout
      expect(requests.map(r => r.active)).toEqual([true, true, false])
      expect(requests.at(-1)).toMatchObject({ ...options, pushToken: 'latest', consent: false })
      expect(storage.has(key)).toBe(false)
      refresh()
      await plugin.sync()
      expect(calls).toHaveLength(3)
    })

    it.each([false, true])('orders a successor after a pending deactivation (logout fails: %s)', async (failed) => {
      await prepare()
      const gate = Promise.withResolvers<Response>()
      respond = () => gate.promise
      const logout = plugin.unregister({ dropToken: true })
      await vi.waitFor(() => expect(calls).toEqual(['register']))
      respond = id => id === 'register' ? Response.json(registration) : ok()
      refresh('next')
      const successor = plugin.register({ ...options, identityProof: 'new' })
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(requests).toMatchObject([{ ...options, active: false }])
      gate.resolve(failed ? new Response('unavailable', { status: 503 }) : ok())
      if (failed)
        await expect(logout).rejects.toThrow('unavailable')
      else
        await logout
      await successor
      expect(requests.filter(r => r.pushToken)).toMatchObject([
        { active: false, pushToken: 'first' },
        { active: true, pushToken: 'next', identityProof: 'new' },
      ])
      expect(native.unregisterPush).not.toHaveBeenCalled()
      expect(JSON.parse(storage.get(key)!)).toMatchObject({ identityProof: 'new', token: 'next' })
    })

    it('deactivates the refreshing account even when a different account is cached', async () => {
      await prepare()
      respond = offline
      await expect(plugin.register({ externalId: 'other', identityProof: 'other-proof' })).rejects.toThrow('Failed to fetch')
      requests.length = 0
      const gate = Promise.withResolvers<Response>()
      respond = () => gate.promise
      refresh()
      await vi.waitFor(() => expect(requests).toMatchObject([{ active: true, externalId: 'other' }]))
      respond = ok
      const logout = plugin.unregister()
      gate.resolve(Response.json({ ...registration, recipientKey: 'other-recipient' }))
      await logout
      expect(requests.filter(r => r.active === false)).toEqual(expect.arrayContaining([
        expect.objectContaining(options),
        expect.objectContaining({ externalId: 'other', identityProof: 'other-proof' }),
      ]))
      expect(storage.has(key)).toBe(false)
    })

    it('does not wait for badge sync after the registration write', async () => {
      await prepare()
      const gate = Promise.withResolvers<Response>()
      respond = id => id === 'sync' ? gate.promise : Response.json(registration)
      refresh()
      await vi.waitFor(() => expect(calls).toEqual(['register', 'sync']))
      await plugin.unregister()
      expect(requests.at(-1)).toMatchObject({ active: false })
      gate.resolve(ok())
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(storage.has(key)).toBe(false)
    })

    it('keeps another app independent while the old server has an outstanding refresh', async () => {
      await prepare()
      const gate = Promise.withResolvers<Response>()
      respond = () => gate.promise
      refresh()
      await vi.waitFor(() => expect(calls).toEqual(['register']))
      respond = id => id === 'register' ? Response.json(registration) : ok()
      const logout = plugin.unregister()
      const other = { appId: 'com.example.b', serverUrl: 'https://b.example.test' }
      await plugin.configure(other)
      refresh('next')
      await plugin.register(options)
      expect(requests.at(-1)).toMatchObject({ appId: other.appId, recipientKey: registration.recipientKey })
      gate.resolve(Response.json(registration))
      await logout
      expect(requests.at(-1)).toMatchObject({ appId: config.appId, active: false })
    })

    it('inherits the configured private server for an app that has never been selected', async () => {
      const other = { appId: 'com.example.b', serverUrl: 'https://b.example.test' }
      await plugin.configure({ ...config, serverUrl: other.serverUrl })
      refresh()
      respond = id => id === 'register' ? Response.json(registration) : ok()
      await plugin.register({ ...options, appId: other.appId })
      expect(requests.filter(r => r.active)).toMatchObject([{ appId: other.appId }])
    })

    it('retains the selected server when returning to a previously configured app', async () => {
      const other = { appId: 'com.example.b', serverUrl: 'https://b.example.test' }
      await plugin.configure(other)
      await plugin.configure(config)
      refresh()
      respond = id => id === 'register' ? Response.json(registration) : ok()
      await plugin.register({ ...options, appId: other.appId })
      expect(requests.filter(r => r.active)).toMatchObject([{ appId: other.appId }])
    })

    it('deactivates an alternate server before returning to the legacy registration and downgrading', async () => {
      const alternate = { ...config, serverUrl: 'https://alternate.example.test' }
      const writes: unknown[] = []
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
        const body = JSON.parse(String(init?.body))
        const origin = new URL(String(url)).origin
        if (body.pushToken)
          writes.push({ origin, ...body })
        return Response.json({ ...registration, recipientKey: origin })
      })
      await plugin.configure(config)
      refresh('first')
      await plugin.register(options)
      const legacy = storage.get(key)
      await plugin.register({ ...alternate, ...options, identityProof: 'alternate' })
      await reloadPlugin()
      await plugin.configure(alternate)
      await plugin.unregister()
      await plugin.configure(config)
      expect(writes).toMatchObject([
        { origin: config.serverUrl, identityProof: 'identity', active: true },
        { origin: alternate.serverUrl, identityProof: 'alternate', active: true },
        { origin: alternate.serverUrl, identityProof: 'alternate', active: false, consent: false },
      ])
      expect(storage.has(`${key}:${alternate.serverUrl}`)).toBe(false)
      expect(storage.get(key)).toBe(legacy)
      expect(JSON.parse(legacy!)).toMatchObject({ ...options, recipientKey: config.serverUrl })
    })

    it('keeps a full queue with an early duplicate of its oldest ID and a new ID across reload', async () => {
      seed(512)
      const now = vi.spyOn(Date, 'now').mockReturnValue(100_000)
      await plugin.trackOpened(event('0'))
      await plugin.trackOpened(event('extra'))
      respond = offline
      await plugin.configure(config)
      expect(calls).toEqual(['0', 'sync'])
      expect(pending()).toHaveLength(512)
      expect(pending().filter(e => e.eventId === '0')).toMatchObject([{ attempts: 1 }])
      expect(pending(`pending:${config.appId}`)).toMatchObject([{ eventId: 'extra', attempts: 0 }])
      await reloadPlugin()
      calls.length = 0
      now.mockReturnValue(130_001)
      respond = ok
      for (let i = 0; i < 4; i++)
        await plugin.configure(config)
      const ids = calls.filter(id => id !== 'sync')
      expect(new Set(ids)).toEqual(new Set([...Array.from({ length: 512 }, (_, index) => String(index)), 'extra']))
      expect(ids).toHaveLength(513)
      expect(pending()).toEqual([])
      expect(pending(`pending:${config.appId}`)).toEqual([])
    })

    describe.each([false, true])('writes recover on the second configure: %s', (recovered) => {
      it.each(['logout', 'register'])('retains an unsaved %s when queue recovery finishes first', async (action) => {
        const marker = `capgo.notifications.origin.v1.${config.appId}`
        storage.set(marker, config.serverUrl)
        storage.set(key, JSON.stringify({ ...registration, ...config, ...options, token: 'old' }))
        const read = localStorage.getItem
        const reads = vi.spyOn(localStorage, 'getItem').mockImplementation((name) => {
          if (name === marker)
            throw new Error('marker unavailable')
          return read(name)
        })
        const writes = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('quota') })
        const removes = vi.spyOn(localStorage, 'removeItem').mockImplementation(() => { throw new Error('blocked') })
        const next = { ...registration, externalId: 'new', recipientKey: 'new-recipient' }
        respond = id => id === 'register' ? Response.json(next) : ok()
        await plugin.configure(config)
        if (action === 'logout')
          await plugin.unregister()
        else {
          refresh()
          await plugin.register({ externalId: next.externalId, identityProof: 'new-proof' })
        }
        reads.mockRestore()
        await plugin.configure(config)
        if (recovered) {
          writes.mockRestore()
          removes.mockRestore()
        }
        await plugin.configure(config)
        refresh('later')
        await new Promise(resolve => setTimeout(resolve, 0))
        if (!recovered) {
          writes.mockRestore()
          removes.mockRestore()
        }
        await plugin.configure(config)
        await reloadPlugin()
        await plugin.configure(config)
        if (action === 'logout') {
          expect(requests).toEqual([])
          expect(storage.has(key)).toBe(false)
        }
        else {
          expect(requests.filter(r => r.active)).toMatchObject([
            { externalId: 'new', identityProof: 'new-proof' },
            { externalId: 'new', identityProof: 'new-proof', pushToken: 'later' },
          ])
          expect(requests.filter(r => r.recipientKey).every(r => r.recipientKey === next.recipientKey)).toBe(true)
          expect(JSON.parse(storage.get(key)!)).toMatchObject({ ...next, token: 'later' })
        }
      })
    })
  })

  describe('device write ordering and token ownership', () => {
    const first = { externalId: registration.externalId, identityProof: 'first-proof' }
    const next = { externalId: 'second', identityProof: 'second-proof' }
    const key = `capgo.notifications.registration.v1.${config.appId}`
    const online = () => Response.json(registration)
    const tick = () => new Promise(resolve => setTimeout(resolve, 0))

    function refresh(value = 'refresh') {
      native.listeners.get('registration')!({ value })
    }

    beforeEach(async () => {
      await plugin.configure(config)
      refresh('first')
      respond = online
      await plugin.register(first)
      requests.length = 0
      calls.length = 0
    })

    async function holdRefresh() {
      const gate = Promise.withResolvers<Response>()
      respond = () => gate.promise
      refresh()
      await vi.waitFor(() => expect(calls).toEqual(['register']))
      respond = online
      return gate
    }

    it.each(['direct', 'logout', 'failed refresh'])('orders an account switch after a dispatched refresh via %s', async (mode) => {
      const gate = await holdRefresh()
      const logout = mode === 'logout' ? plugin.unregister() : undefined
      if (logout)
        refresh('next')
      const successor = plugin.register(next)
      await tick()
      expect(requests).toMatchObject([{ ...first, active: true }])
      gate.resolve(mode === 'failed refresh' ? new Response('unavailable', { status: 503 }) : online())
      await Promise.all([logout, successor])
      expect(requests.filter(r => r.pushToken)).toMatchObject([
        { ...first, active: true },
        ...(logout ? [{ ...first, active: false }] : []),
        { ...next, active: true },
      ])
      expect(JSON.parse(storage.get(key)!)).toMatchObject(next)
    })

    it('does not send an invalidated account after its predecessor finishes', async () => {
      const gate = await holdRefresh()
      const waiting = plugin.register(next)
      await tick()
      const latest = plugin.register({ externalId: 'third', identityProof: 'third-proof' })
      await tick()
      gate.resolve(online())
      await expect(waiting).rejects.toThrow('configuration changed')
      await latest
      expect(requests.filter(r => r.active).map(r => r.externalId)).toEqual([first.externalId, 'third'])
    })

    it('allows same-account overlap while an invalidated account waits', async () => {
      const gate = await holdRefresh()
      const waiting = plugin.register(next)
      await tick()
      await plugin.register(first)
      gate.resolve(online())
      await expect(waiting).rejects.toThrow('configuration changed')
      expect(requests.filter(r => r.active)).toMatchObject([{ ...first }, { ...first }])
    })

    it('cancels a waiting successor on another logout without blocking the next account', async () => {
      const gate = await holdRefresh()
      const logout = plugin.unregister()
      refresh('next')
      const waiting = plugin.register(next)
      await tick()
      const again = plugin.unregister()
      refresh('final')
      const latest = plugin.register({ externalId: 'third', identityProof: 'third-proof' })
      await tick()
      gate.resolve(online())
      await expect(waiting).rejects.toThrow('configuration changed')
      await Promise.all([logout, again, latest])
      expect(requests.filter(r => r.active).map(r => r.externalId)).toEqual([first.externalId, 'third'])
      expect(requests.filter(r => r.pushToken).at(-1)).toMatchObject({ active: true, externalId: 'third' })
    })

    it('does not block a different origin on the same app', async () => {
      const gate = await holdRefresh()
      const other = 'https://other.example.test'
      const remote = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => online())
      await plugin.register({ ...next, serverUrl: other })
      expect(remote.mock.calls.map(([url]) => new URL(String(url)).origin)).toEqual([other, other])
      gate.resolve(online())
      await tick()
    })

    it.each(['configure', 'cached app', 'origin', 'logout', 'registration'])('respects token ownership after %s overlaps dropToken', async (change) => {
      const gate = Promise.withResolvers<Response>()
      respond = () => gate.promise
      const logout = plugin.unregister({ dropToken: true })
      await vi.waitFor(() => expect(calls).toEqual(['register']))
      respond = online
      const other = { appId: 'com.example.b', serverUrl: 'https://b.example.test' }
      if (change === 'cached app')
        seed(0, other.appId)
      if (change === 'logout')
        await plugin.unregister()
      else if (change === 'origin')
        await plugin.configure({ ...config, serverUrl: 'https://other.example.test' })
      else
        await plugin.configure(other)
      if (change === 'registration') {
        refresh('next')
        await plugin.register(next)
      }
      gate.resolve(ok())
      await logout
      expect(native.unregisterPush).toHaveBeenCalledTimes(change === 'registration' ? 0 : 1)
    })
  })

  describe('unreadable event storage', () => {
    const early = `pending:${config.appId}`
    const other = { ...config, serverUrl: 'https://other.example.test' }

    function hide(...keys: string[]) {
      const read = localStorage.getItem
      const blocked = vi.spyOn(localStorage, 'getItem').mockImplementation((name) => {
        if (keys.some(key => name === `capgo.notifications.events.v1.${key}`))
          throw new Error('unreadable')
        return read(name)
      })
      return () => blocked.mockRestore()
    }

    it.each([false, true])('merges hidden events before delivery (configured: %s)', async (configured) => {
      if (configured)
        await plugin.configure(config)
      respond = offline
      await plugin.trackOpened(event('saved'))
      const key = configured ? config.appId : early
      const saved = pending(key)
      const restore = hide(key)
      await Promise.all(['new', 'new', 'second'].map(id => plugin.trackOpened(event(id))))
      expect(pending(key)).toEqual(saved)
      restore()
      calls.length = 0
      respond = ok
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31_000)
      await plugin.configure(config)
      await reloadPlugin()
      await plugin.configure(config)
      expect(calls.sort()).toEqual(['new', 'saved', 'second'])
    })

    it.each(['pending', 'destination', 'both'])('binds unreadable %s events to their first origin and retries on sync', async (mode) => {
      seed(1)
      await plugin.trackOpened(event('early'))
      const restore = hide(...(mode === 'both' ? [config.appId, early] : [mode === 'pending' ? early : config.appId]))
      await plugin.configure(config)
      restore()
      await plugin.configure(other)
      await plugin.configure(config)
      await plugin.sync()
      expect(calls.filter(id => id !== 'sync').sort()).toEqual(['0', 'early'])
      expect(pending()).toEqual([])
      expect(pending(early)).toEqual([])
    })

    it('recovers the first origin and cached account on explicit sync after a user change', async () => {
      seed(0)
      await plugin.trackOpened({ ...event('partial'), deviceKey: undefined, recipientKey: undefined, externalId: undefined })
      const restore = hide(early)
      await plugin.configure(config)
      native.listeners.get('registration')!({ value: 'token' })
      respond = id => id === 'register' ? Response.json({ ...registration, recipientKey: 'replacement' }) : ok()
      await plugin.register({ externalId: 'next', identityProof: 'next-proof' })
      restore()
      await plugin.sync()
      expect(requests.filter(r => r.event)).toMatchObject([{ eventId: 'partial', recipientKey: registration.recipientKey, externalId: registration.externalId }])
    })

    it('keeps attempt counts and retry deadlines when an unread ID is enqueued again', async () => {
      seed(1, config.appId, 4)
      const now = vi.spyOn(Date, 'now').mockReturnValue(100_000)
      storage.set(`capgo.notifications.events.v1.${config.appId}`, JSON.stringify([{ ...pending()[0], retryAfter: 130_000 }]))
      await plugin.configure(config)
      const restore = hide(config.appId)
      respond = offline
      await plugin.trackOpened(event('0'))
      restore()
      await plugin.configure(config)
      expect(calls.filter(id => id === '0')).toEqual([])
      now.mockReturnValue(130_001)
      await plugin.configure(config)
      expect(calls.filter(id => id === '0')).toHaveLength(1)
      expect(pending()).toEqual([])
    })

    it('keeps an active batch intact while reads throw and more events arrive', async () => {
      seed(2)
      const gate = Promise.withResolvers<Response>()
      respond = id => id === '0' ? gate.promise : ok()
      const startup = plugin.configure(config)
      await vi.waitFor(() => expect(calls).toEqual(['0']))
      const restore = hide(config.appId)
      const added = plugin.trackOpened(event('new'))
      gate.resolve(new Response('unavailable', { status: 503 }))
      await Promise.all([startup, added])
      restore()
      expect(pending()).toMatchObject([{ eventId: '0', attempts: 1 }])
      expect(calls).toEqual(['0', '1', 'new', 'sync'])
    })

    it.each(['before', 'during'])('retains the acknowledgement when a pending backup becomes unreadable %s replay', async (when) => {
      seed(0)
      const now = vi.spyOn(Date, 'now').mockReturnValue(100_000)
      await plugin.trackOpened(event('backed-up'))
      blockQueueGrowth()
      respond = offline
      await plugin.configure(config)
      expect(pending(early)).toMatchObject([{ attempts: 1 }])
      now.mockReturnValue(130_001)
      const gate = Promise.withResolvers<Response>()
      respond = id => id === 'backed-up' ? gate.promise : ok()
      calls.length = 0
      const restore = when === 'before' ? hide(early) : undefined
      const startup = plugin.configure(config)
      await vi.waitFor(() => expect(calls).toContain('backed-up'))
      const recover = restore ?? hide(early)
      gate.resolve(ok())
      await startup
      recover()
      await plugin.configure(config)
      await reloadPlugin()
      await plugin.configure(config)
      expect(calls.filter(id => id === 'backed-up')).toHaveLength(1)
      expect(pending(early)).toEqual([])
    })

    it('never overwrites the saved queue when access to localStorage itself throws', async () => {
      seed(1)
      const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')!
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: () => { throw new Error('unavailable') } })
      try {
        await plugin.configure(config)
        respond = offline
        await plugin.trackOpened(event('later'))
      }
      finally {
        Object.defineProperty(globalThis, 'localStorage', original)
      }
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31_000)
      calls.length = 0
      respond = ok
      await plugin.configure(config)
      expect(calls.filter(id => id !== 'sync').sort()).toEqual(['0', 'later'])
    })

    it('bounds new entries while preserving a full hidden destination until replay frees slots', async () => {
      seed(512)
      const restore = hide(config.appId)
      await plugin.configure(config)
      for (let i = 0; i < 515; i++)
        await plugin.trackOpened(event(`new-${i}`))
      expect(pending()).toHaveLength(512)
      restore()
      for (let i = 0; i < 8; i++)
        await plugin.configure(config)
      const ids = calls.filter(id => id !== 'sync')
      expect(ids).toHaveLength(1024)
      expect(new Set(ids)).toEqual(new Set([...Array.from({ length: 512 }, (_, i) => String(i)), ...Array.from({ length: 512 }, (_, i) => `new-${i + 3}`)]))
    })
  })

  describe('corrupt queues and registration predecessors', () => {
    it.each(['main', 'pending'])('repairs malformed JSON in the %s queue across a restart', async (queue) => {
      const storageId = queue === 'main' ? config.appId : `pending:${config.appId}`
      storage.set(`capgo.notifications.events.v1.${storageId}`, '[{"eventId":')
      if (queue === 'main')
        await plugin.configure(config)
      await plugin.trackOpened(event('first'))
      if (queue === 'pending')
        await plugin.configure(config)
      expect(pending(storageId)).toEqual([])
      await plugin.trackReceived(event('second'))
      await reloadPlugin()
      await plugin.configure(config)
      await plugin.trackOpened(event('third'))
      expect(calls).toEqual(['first', 'second', 'third'])
      expect(pending()).toEqual([])
    })

    const first = { externalId: 'first', identityProof: 'first-identity' }
    const next = { externalId: 'next', identityProof: 'next-identity' }
    const keys = { recipientKey: 'first-recipient', deviceKey: 'first-device', eventProof: 'first-proof' }
    const replacement = { recipientKey: 'next-recipient', deviceKey: 'next-device', eventProof: 'next-proof' }
    const previous = { previousRecipientKey: keys.recipientKey, previousDeviceKey: keys.deviceKey, previousEventProof: keys.eventProof }
    const saved = `capgo.notifications.registration.v1.${config.appId}`

    async function holdFirst() {
      await plugin.configure(config)
      native.listeners.get('registration')!({ value: 'token' })
      const gate = Promise.withResolvers<Response>()
      respond = () => gate.promise
      const registering = plugin.register(first)
      await vi.waitFor(() => expect(requests.at(-1)).toMatchObject({ ...first, active: true }))
      native.getBadge.mockClear()
      respond = id => id === 'register' ? Response.json(replacement) : ok()
      return { gate, registering }
    }

    it.each(['network wait', 'native preflight'])('hands off the first successful identity during the next account’s %s', async (phase) => {
      const { gate, registering } = await holdFirst()
      const read = Promise.withResolvers<{ count: number }>()
      if (phase === 'native preflight')
        native.getBadge.mockReturnValueOnce(read.promise)
      const second = Promise.withResolvers<Response>()
      respond = id => id === 'register' ? second.promise : ok()
      const changing = plugin.register(next)
      await vi.waitFor(() => expect(native.getBadge).toHaveBeenCalledOnce())
      expect(calls).toEqual(['register'])
      gate.resolve(Response.json(keys))
      await registering
      expect(storage.has(saved)).toBe(false)
      read.resolve({ count: 0 })
      await vi.waitFor(() => expect(calls).toEqual(['register', 'register']))
      expect(requests[1]).toMatchObject({ ...next, ...previous, active: true })
      await plugin.sync()
      expect(calls).toEqual(['register', 'register'])
      second.resolve(Response.json(replacement))
      await changing
      expect(JSON.parse(storage.get(saved)!)).toMatchObject({ ...next, ...replacement })
      expect(requests.at(-1)).toMatchObject(replacement)
    })

    it('passes the superseded identity to deactivation when logout cancels the waiting account', async () => {
      const { gate, registering } = await holdFirst()
      const changing = plugin.register(next)
      const cancelled = expect(changing).rejects.toThrow('configuration changed')
      await vi.waitFor(() => expect(native.getBadge).toHaveBeenCalledOnce())
      const logout = plugin.unregister()
      gate.resolve(Response.json(keys))
      await Promise.all([registering, cancelled, logout])
      expect(requests).toMatchObject([{ ...first, active: true }, { ...next, ...previous, active: false }])
      expect(storage.has(saved)).toBe(false)
      native.listeners.get('registration')!({ value: 'new-token' })
      await plugin.register({ externalId: 'third', identityProof: 'third-identity' })
      expect(requests.at(-2)).not.toHaveProperty('previousRecipientKey')
    })

    it.each([false, true])('ignores a failed predecessor (cached registration: %s)', async (cached) => {
      if (cached)
        seed(0)
      const { gate, registering } = await holdFirst()
      const changing = plugin.register(next)
      await vi.waitFor(() => expect(native.getBadge).toHaveBeenCalledOnce())
      gate.resolve(new Response('unavailable', { status: 503 }))
      await expect(registering).rejects.toThrow('unavailable')
      await changing
      const sent = requests.find(r => r.externalId === next.externalId)!
      expect(sent).toMatchObject(next)
      if (cached) {
        expect(sent).toMatchObject({
          previousRecipientKey: registration.recipientKey,
          previousDeviceKey: registration.deviceKey,
          previousEventProof: registration.eventProof,
        })
      }
      else {
        expect(sent).not.toHaveProperty('previousRecipientKey')
      }
    })

    it('uses the last completed success when overlapping first registrations finish in reverse order', async () => {
      const { gate, registering } = await holdFirst()
      const refresh = Promise.withResolvers<Response>()
      respond = () => refresh.promise
      const retry = plugin.register(first)
      await vi.waitFor(() => expect(calls).toHaveLength(2))
      respond = id => id === 'register' ? Response.json(replacement) : ok()
      const changing = plugin.register(next)
      refresh.resolve(Response.json({ ...keys, eventProof: 'earlier-success' }))
      await retry
      gate.resolve(Response.json(keys))
      await Promise.all([registering, changing])
      expect(requests.filter(r => r.active)).toMatchObject([first, first, { ...next, ...previous }])
      expect(JSON.parse(storage.get(saved)!)).toMatchObject({ ...next, ...replacement })
    })

    it.each([{ ...config, serverUrl: 'https://other.example.test' }, { appId: 'com.example.b', serverUrl: 'https://b.example.test' }])('keeps predecessor keys isolated from $serverUrl', async (other) => {
      const { gate, registering } = await holdFirst()
      const remote = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(replacement))
      await plugin.configure(other)
      gate.resolve(Response.json(keys))
      await registering
      await plugin.register(next)
      const [url, init] = remote.mock.calls[0]
      expect(new URL(String(url)).origin).toBe(other.serverUrl)
      expect(JSON.parse(String(init?.body))).not.toHaveProperty('previousRecipientKey')
      remote.mockRestore()
      await plugin.register({ ...config, ...next })
      expect(requests.at(-2)).toMatchObject({ ...next, ...previous })
    })
  })

  describe('badge recovery without a scoped registration', () => {
    const marker = `capgo.notifications.origin.v1.${config.appId}`
    const key = `capgo.notifications.badge.v1.${config.appId}`
    const scoped = `${key}:${config.serverUrl}`
    const credentials = `capgo.notifications.registration.v1.${config.appId}`

    async function blockMarker(revision = 50) {
      seed(0)
      storage.set(marker, config.serverUrl)
      storage.set(key, JSON.stringify({ appId: config.appId, badge: 9, badgeRevision: revision }))
      const read = localStorage.getItem
      const blocked = vi.spyOn(localStorage, 'getItem').mockImplementation((name) => {
        if (name === marker)
          throw new Error('marker unavailable')
        return read(name)
      })
      await plugin.configure(config)
      return () => blocked.mockRestore()
    }

    it.each([false, true])('keeps a saved clear over an older server response (restart: %s)', async (restart) => {
      const restore = await blockMarker()
      const original = storage.get(credentials)
      vi.spyOn(Date, 'now').mockReturnValue(1000)
      await plugin.clearBadge()
      expect(JSON.parse(storage.get(scoped)!)).toMatchObject({ badge: 0, badgeRevision: 1000 })
      expect(storage.has(`${credentials}:${config.serverUrl}`)).toBe(false)
      restore()
      if (restart)
        await reloadPlugin()
      respond = id => id === 'sync' ? Response.json({ badge: 9, badgeRevision: 60 }) : ok()
      await plugin.configure(config)
      expect(requests).toMatchObject([{ recipientKey: registration.recipientKey, badge: 0, badgeRevision: 1000 }])
      expect(storage.get(credentials)).toBe(original)
      expect(JSON.parse(storage.get(key)!)).toMatchObject({ badge: 0, badgeRevision: 1000 })
      expect(storage.has(scoped)).toBe(false)
      expect(native.setBadge).toHaveBeenCalledOnce()
    })

    it.each(['newer', 'missing', 'default', 'other origin'])('preserves the destination badge when the scenario is %s', async (scenario) => {
      if (scenario === 'missing')
        native.getBadge.mockRejectedValue(new Error('unavailable'))
      const restore = await blockMarker(2000)
      if (scenario === 'other origin')
        storage.set(`${key}:https://other.example.test`, JSON.stringify({ appId: config.appId, badge: 7, badgeRevision: 3000 }))
      if (scenario === 'newer') {
        vi.spyOn(Date, 'now').mockReturnValue(1000)
        await plugin.clearBadge()
      }
      restore()
      await reloadPlugin()
      native.getBadge.mockRejectedValue(new Error('unavailable'))
      await plugin.configure(config)
      expect(requests).toMatchObject([{ recipientKey: registration.recipientKey, badge: 9, badgeRevision: 2000 }])
      expect(JSON.parse(storage.get(key)!)).toMatchObject({ badge: 9, badgeRevision: 2000 })
      expect(storage.has(scoped)).toBe(false)
      if (scenario === 'other origin')
        expect(storage.has(`${key}:https://other.example.test`)).toBe(true)
    })
  })

  describe('native failure after badge adoption', () => {
    const key = `capgo.notifications.badge.v1.${config.appId}`
    const next = { ...config, externalId: 'next', identityProof: 'next-identity' }
    const keys = { recipientKey: 'next-recipient', deviceKey: 'next-device', eventProof: 'next-proof' }
    const online = (id: string) => id === 'register' ? Response.json(keys) : ok()

    async function adopt(clear = false, sync?: Promise<Response>) {
      seed(0)
      storage.set(key, JSON.stringify({ appId: config.appId, badge: 9, badgeRevision: 50 }))
      native.getBadge.mockResolvedValue({ count: 9 })
      vi.spyOn(Date, 'now').mockReturnValue(1000)
      await plugin.addListener('notificationReceived', () => {})
      const gate = Promise.withResolvers<void>()
      native.setBadge.mockReturnValueOnce(gate.promise)
      const rejected = expect(clear ? plugin.clearBadge() : plugin.setBadge(4)).rejects.toThrow('native failure')
      native.listeners.get('registration')!({ value: 'token' })
      respond = id => id === 'sync' && sync ? sync : online(id)
      const registering = plugin.register(next)
      await vi.waitFor(() => expect(calls).toEqual(['register', 'sync']))
      expect(requests[1]).toMatchObject({ ...keys, badge: clear ? 0 : 4 })
      native.getBadge.mockClear()
      return { gate, rejected, registering }
    }

    it.each([false, true])('reconciles persisted and runtime count without acknowledging the failed write (clear: %s)', async (clear) => {
      const { gate, rejected, registering } = await adopt(clear)
      await registering
      gate.reject(new Error('native failure'))
      await rejected
      expect(JSON.parse(storage.get(key)!)).toMatchObject({ badge: 9 })
      await plugin.trackOpened(event('after'))
      expect(requests.at(-1)).toMatchObject({ badge: 9 })
      expect(requests.some(r => r.event === 'badge_applied')).toBe(false)
      await plugin.sync()
      expect(requests.at(-1)).toMatchObject({ ...keys, badge: 9 })
    })

    it('ignores a delayed response for the rejected value but accepts a fresh sync', async () => {
      const sync = Promise.withResolvers<Response>()
      const { gate, rejected, registering } = await adopt(false, sync.promise)
      gate.reject(new Error('native failure'))
      await rejected
      sync.resolve(Response.json({ badge: 4, badgeRevision: 1100 }))
      await registering
      expect(native.setBadge).toHaveBeenCalledOnce()
      expect(JSON.parse(storage.get(key)!)).toMatchObject({ badge: 9 })
      respond = id => id === 'sync' ? Response.json({ badge: 6, badgeRevision: 1200 }) : ok()
      await plugin.sync()
      expect(JSON.parse(storage.get(key)!)).toMatchObject({ badge: 6, badgeRevision: 1200 })
    })

    it.each(['set', 'clear'])('keeps a newer %s when the first write and its sync finish late', async (change) => {
      const sync = Promise.withResolvers<Response>()
      const { gate, rejected, registering } = await adopt(false, sync.promise)
      respond = online
      const badge = change === 'clear' ? 0 : 8
      native.getBadge.mockResolvedValue({ count: badge })
      if (change === 'clear')
        await plugin.clearBadge()
      else
        await plugin.setBadge(badge)
      native.getBadge.mockClear()
      gate.reject(new Error('native failure'))
      await rejected
      sync.resolve(Response.json({ badge: 4, badgeRevision: 1100 }))
      await registering
      expect(native.getBadge).not.toHaveBeenCalled()
      expect(JSON.parse(storage.get(key)!)).toMatchObject({ badge })
      expect(requests.filter(r => r.event)).toMatchObject([{ ...keys, badge, event: 'badge_applied' }])
    })

    it.each(['set', 'clear', 'account', 'app', 'origin', 'logout'])('discards a delayed reconciliation after a newer %s', async (change) => {
      const { gate, rejected, registering } = await adopt()
      await registering
      const read = Promise.withResolvers<{ count: number }>()
      native.getBadge.mockReturnValueOnce(read.promise)
      gate.reject(new Error('native failure'))
      await new Promise(resolve => setTimeout(resolve, 0))
      native.getBadge.mockReset().mockResolvedValue({ count: change === 'clear' ? 0 : 8 })
      if (change === 'set')
        await plugin.setBadge(8)
      else if (change === 'clear')
        await plugin.clearBadge()
      else if (change === 'account')
        await plugin.register({ externalId: 'third', identityProof: 'third-proof' })
      else if (change === 'app')
        await plugin.configure({ appId: 'com.example.b', serverUrl: 'https://b.example.test' })
      else if (change === 'origin')
        await plugin.configure({ ...config, serverUrl: 'https://other.example.test' })
      else
        await plugin.unregister()
      const before = new Map(storage)
      read.resolve({ count: 9 })
      await rejected
      expect(storage).toEqual(before)
      if (change === 'set' || change === 'clear' || change === 'account')
        expect(JSON.parse(storage.get(key)!)).toMatchObject({ badge: change === 'clear' ? 0 : 8 })
    })
  })

  describe('badge migration storage failures', () => {
    const marker = `capgo.notifications.origin.v1.${config.appId}`
    const credentials = `capgo.notifications.registration.v1.${config.appId}`
    const key = `capgo.notifications.badge.v1.${config.appId}`
    const scoped = `${key}:${config.serverUrl}`
    const saved = { ...registration, appId: config.appId, identityProof: 'first-identity', token: 'first-token' }
    const cleared = { badge: 0, badgeRevision: 1000 }

    async function stageClear() {
      storage.set(credentials, JSON.stringify(saved))
      storage.set(marker, config.serverUrl)
      const read = localStorage.getItem
      const blocked = vi.spyOn(localStorage, 'getItem').mockImplementation((name) => {
        if (name === marker)
          throw new Error('marker unavailable')
        return read(name)
      })
      await plugin.configure(config)
      vi.spyOn(Date, 'now').mockReturnValue(1000)
      await plugin.clearBadge()
      blocked.mockRestore()
      expect(JSON.parse(storage.get(scoped)!)).toMatchObject(cleared)
      expect(storage.has(key)).toBe(false)
      expect(storage.has(`${credentials}:${config.serverUrl}`)).toBe(false)
      await reloadPlugin()
    }

    function blockMigration(failure: string) {
      const { getItem, setItem, removeItem } = localStorage
      if (failure === 'quota') {
        return vi.spyOn(localStorage, 'setItem').mockImplementation((name, value) => {
          if (value.length > (storage.get(name)?.length ?? 0))
            throw new Error('quota')
          setItem(name, value)
        })
      }
      if (failure === 'remove') {
        return vi.spyOn(localStorage, 'removeItem').mockImplementation((name) => {
          if (name === scoped)
            throw new Error('remove failed')
          removeItem(name)
        })
      }
      return vi.spyOn(localStorage, 'getItem').mockImplementation((name) => {
        if (name === (failure === 'source read' ? scoped : key))
          throw new Error('read failed')
        return getItem(name)
      })
    }

    describe.each(['quota', 'source read', 'destination read', 'remove'])('%s', (failure) => {
      beforeEach(stageClear)

      it('keeps startup sync and the clear across a failed migration, then retries', async () => {
        const blocked = blockMigration(failure)
        respond = id => id === 'sync' ? Response.json({ badge: 9, badgeRevision: 60 }) : ok()
        await plugin.configure(config)
        expect(requests).toMatchObject([{ recipientKey: saved.recipientKey, eventProof: saved.eventProof }])
        if (failure !== 'source read')
          expect(requests[0]).toMatchObject(cleared)
        expect(native.setBadge).toHaveBeenCalledOnce()
        expect(JSON.parse(storage.get(scoped)!)).toMatchObject(cleared)
        expect(JSON.parse(storage.get(credentials)!)).toEqual(saved)
        blocked.mockRestore()
        await plugin.configure(config)
        expect(requests.at(-1)).toMatchObject({ ...cleared, recipientKey: saved.recipientKey })
        expect(JSON.parse(storage.get(key)!)).toMatchObject(cleared)
        expect(storage.has(scoped)).toBe(false)
      })

      it('deactivates the saved account on logout and leaves it signed out', async () => {
        const blocked = blockMigration(failure)
        await plugin.configure(config)
        await plugin.unregister()
        expect(requests.filter(r => r.pushToken)).toMatchObject([{
          externalId: saved.externalId, identityProof: saved.identityProof, pushToken: saved.token, active: false, consent: false,
        }])
        expect(storage.has(credentials)).toBe(false)
        blocked.mockRestore()
        await reloadPlugin()
        calls.length = 0
        await plugin.configure(config)
        expect(calls).toEqual([])
        expect(JSON.parse(storage.get(key)!)).toMatchObject(cleared)
      })

      it('passes the saved keys when switching accounts', async () => {
        blockMigration(failure)
        await plugin.configure(config)
        native.listeners.get('registration')!({ value: 'token' })
        respond = id => id === 'register' ? Response.json({ recipientKey: 'second', deviceKey: 'new-device', eventProof: 'new-proof' }) : ok()
        await plugin.register({ externalId: 'second', identityProof: 'second-identity' })
        expect(requests.find(r => r.externalId === 'second')).toMatchObject({
          previousRecipientKey: saved.recipientKey, previousDeviceKey: saved.deviceKey, previousEventProof: saved.eventProof,
        })
      })
    })

    it.each(['source read', 'destination read'])('retries a failed %s on sync without replacing a newer destination', async (failure) => {
      await stageClear()
      storage.set(key, JSON.stringify({ appId: config.appId, badge: 7, badgeRevision: 2000 }))
      const blocked = blockMigration(failure)
      await plugin.configure(config)
      expect(JSON.parse(storage.get(key)!)).toMatchObject({ badge: 7, badgeRevision: 2000 })
      blocked.mockRestore()
      native.getBadge.mockResolvedValue({ count: 7 })
      await plugin.sync()
      expect(requests.at(-1)).toMatchObject({ recipientKey: saved.recipientKey, badge: 7, badgeRevision: 2000 })
      expect(storage.has(scoped)).toBe(false)
    })

    it('never sends the saved account or migrates its badge on another origin', async () => {
      await stageClear()
      const blocked = blockMigration('quota')
      await plugin.configure(config)
      calls.length = 0
      await plugin.configure({ ...config, serverUrl: 'https://other.example.test' })
      await plugin.unregister()
      expect(calls).toEqual([])
      expect(JSON.parse(storage.get(credentials)!)).toEqual(saved)
      expect(JSON.parse(storage.get(scoped)!)).toMatchObject(cleared)
      blocked.mockRestore()
      await reloadPlugin()
      await plugin.configure(config)
      expect(requests.at(-1)).toMatchObject({ ...cleared, recipientKey: saved.recipientKey })
    })
  })

  describe('sync before a rejected manual write', () => {
    const key = `capgo.notifications.badge.v1.${config.appId}`
    const initial = { badge: 9, badgeRevision: 50 }
    const server = { badge: 6, badgeRevision: 2000 }

    async function holdSync() {
      seed(0)
      vi.spyOn(Date, 'now').mockReturnValue(1000)
      storage.set(key, JSON.stringify({ ...initial, appId: config.appId }))
      native.getBadge.mockResolvedValue({ count: 9 })
      await plugin.configure(config)
      const gate = Promise.withResolvers<Response>()
      respond = id => id === 'sync' ? gate.promise : ok()
      const syncing = plugin.sync()
      await vi.waitFor(() => expect(calls).toEqual(['sync', 'sync']))
      respond = ok
      return { gate, syncing }
    }

    it.each(['set', 'clear'])('applies the valid response after a failed %s', async (method) => {
      const { gate, syncing } = await holdSync()
      native.setBadge.mockRejectedValueOnce(new Error('native failure'))
      await expect(method === 'set' ? plugin.setBadge(4) : plugin.clearBadge()).rejects.toThrow('native failure')
      gate.resolve(Response.json(server))
      expect(await syncing).toMatchObject({ ...server, appliedBadge: true })
      expect(native.setBadge).toHaveBeenLastCalledWith({ count: 6 })
      expect(JSON.parse(storage.get(key)!)).toMatchObject(server)
      expect(requests.filter(r => r.event)).toMatchObject([{ ...server, event: 'badge_applied' }])
    })

    it.each(['set', 'clear'])('applies a sync that starts during a %s that then rejects', async (method) => {
      seed(0)
      vi.spyOn(Date, 'now').mockReturnValue(1000)
      storage.set(key, JSON.stringify({ ...initial, appId: config.appId }))
      native.getBadge.mockResolvedValue({ count: 9 })
      await plugin.configure(config)
      const write = Promise.withResolvers<void>()
      native.setBadge.mockReturnValueOnce(write.promise)
      const writing = method === 'set' ? plugin.setBadge(4) : plugin.clearBadge()
      const gate = Promise.withResolvers<Response>()
      respond = id => id === 'sync' ? gate.promise : ok()
      const syncing = plugin.sync()
      await vi.waitFor(() => expect(calls).toEqual(['sync', 'sync']))
      write.reject(new Error('native failure'))
      await expect(writing).rejects.toThrow('native failure')
      gate.resolve(Response.json(server))
      expect(await syncing).toMatchObject({ ...server, appliedBadge: true })
      expect(native.setBadge).toHaveBeenLastCalledWith({ count: 6 })
      expect(JSON.parse(storage.get(key)!)).toMatchObject(server)
      expect(requests.filter(r => r.event)).toMatchObject([{ ...server, event: 'badge_applied' }])
    })

    it.each(['set', 'clear'])('ignores an echoed rejected %s from a sync that started during the write', async (method) => {
      seed(0)
      vi.spyOn(Date, 'now').mockReturnValue(1000)
      storage.set(key, JSON.stringify({ ...initial, appId: config.appId }))
      native.getBadge.mockResolvedValue({ count: 9 })
      await plugin.configure(config)
      const write = Promise.withResolvers<void>()
      native.setBadge.mockReturnValueOnce(write.promise)
      const writing = method === 'set' ? plugin.setBadge(4) : plugin.clearBadge()
      const gate = Promise.withResolvers<Response>()
      respond = id => id === 'sync' ? gate.promise : ok()
      const syncing = plugin.sync()
      await vi.waitFor(() => expect(calls).toEqual(['sync', 'sync']))
      write.reject(new Error('native failure'))
      await expect(writing).rejects.toThrow('native failure')
      const echoed = { badge: method === 'set' ? 4 : 0, badgeRevision: 1100 }
      gate.resolve(Response.json(echoed))
      expect(await syncing).toMatchObject({ appliedBadge: false, badge: 9, badgeRevision: 50 })
      expect(JSON.parse(storage.get(key)!)).toMatchObject(initial)
      respond = id => id === 'sync' ? Response.json(server) : ok()
      expect(await plugin.sync()).toMatchObject({ ...server, appliedBadge: true })
    })

    it('does not report a rejected count or suppress a revision between the saved and rejected values', async () => {
      const { gate, syncing } = await holdSync()
      native.setBadge.mockRejectedValueOnce(new Error('native failure'))
      await expect(plugin.setBadge(4)).rejects.toThrow('native failure')
      await plugin.trackOpened(event('after'))
      expect(requests.at(-1)).toMatchObject(initial)
      gate.resolve(Response.json({ badge: 6, badgeRevision: 60 }))
      expect(await syncing).toMatchObject({ appliedBadge: true, badge: 6, badgeRevision: 60 })
    })

    it.each(['set', 'clear'])('preserves a successful %s when a sync starts during a later rejected write', async (method) => {
      seed(0)
      vi.spyOn(Date, 'now').mockReturnValue(1000)
      storage.set(key, JSON.stringify({ ...initial, appId: config.appId }))
      native.getBadge.mockResolvedValue({ count: 9 })
      await plugin.configure(config)
      if (method === 'set')
        await plugin.setBadge(8)
      else
        await plugin.clearBadge()
      const badge = method === 'set' ? 8 : 0
      const write = Promise.withResolvers<void>()
      native.setBadge.mockReturnValueOnce(write.promise)
      const writing = plugin.setBadge(4)
      const gate = Promise.withResolvers<Response>()
      respond = id => id === 'sync' ? gate.promise : ok()
      const syncing = plugin.sync()
      await vi.waitFor(() => expect(calls.filter(id => id === 'sync').length).toBeGreaterThan(1))
      write.reject(new Error('native failure'))
      await expect(writing).rejects.toThrow('native failure')
      gate.resolve(Response.json(server))
      expect(await syncing).toMatchObject({ appliedBadge: false, badge })
      expect(JSON.parse(storage.get(key)!)).toMatchObject({ badge })
    })

    it.each(['set', 'clear'])('preserves a successful %s when a subsequent write fails', async (method) => {
      const { gate, syncing } = await holdSync()
      const badge = method === 'set' ? 8 : 0
      if (method === 'set')
        await plugin.setBadge(8)
      else
        await plugin.clearBadge()
      native.setBadge.mockRejectedValueOnce(new Error('native failure'))
      await expect(plugin.setBadge(4)).rejects.toThrow('native failure')
      gate.resolve(Response.json(server))
      expect(await syncing).toMatchObject({ appliedBadge: false, badge, badgeRevision: 1000 })
      expect(JSON.parse(storage.get(key)!)).toMatchObject({ badge })
    })

    it.each(['app', 'origin', 'logout'])('abandons rejection and response after a change of %s', async (change) => {
      const { gate, syncing } = await holdSync()
      const failing = Promise.withResolvers<void>()
      native.setBadge.mockReturnValueOnce(failing.promise)
      const rejected = expect(plugin.setBadge(4)).rejects.toThrow('native failure')
      if (change === 'app')
        await plugin.configure({ appId: 'com.example.b', serverUrl: 'https://b.example.test' })
      else if (change === 'origin')
        await plugin.configure({ ...config, serverUrl: 'https://other.example.test' })
      else
        await plugin.unregister()
      const before = new Map(storage)
      failing.reject(new Error('native failure'))
      await rejected
      gate.resolve(Response.json(server))
      await syncing
      expect(native.setBadge).toHaveBeenCalledOnce()
      expect(storage).toEqual(before)
    })

    it('does not invalidate the next app’s startup sync when the old write rejects', async () => {
      seed(0)
      await plugin.configure(config)
      const failing = Promise.withResolvers<void>()
      native.setBadge.mockReturnValueOnce(failing.promise)
      const rejected = expect(plugin.setBadge(4)).rejects.toThrow('native failure')
      const other = { appId: 'com.example.b', serverUrl: 'https://b.example.test' }
      seed(0, other.appId)
      const gate = Promise.withResolvers<Response>()
      respond = id => id === 'sync' ? gate.promise : ok()
      const configuring = plugin.configure(other)
      await vi.waitFor(() => expect(calls).toEqual(['sync', 'sync']))
      failing.reject(new Error('native failure'))
      await rejected
      gate.resolve(Response.json(server))
      await configuring
      expect(requests.at(-1)).toMatchObject({ ...server, appId: other.appId, event: 'badge_applied' })
    })

    it.each(['older', 'newer'])('restores the original revision after two native rejections with %s first', async (first) => {
      const { gate, syncing } = await holdSync()
      const older = Promise.withResolvers<void>()
      const newer = Promise.withResolvers<void>()
      native.setBadge.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise)
      const set = expect(plugin.setBadge(4)).rejects.toThrow('failed')
      const clear = expect(plugin.clearBadge()).rejects.toThrow('failed')
      const order = first === 'older' ? [older, newer] : [newer, older]
      for (const write of order) {
        write.reject(new Error('failed'))
        await (write === older ? set : clear)
      }
      expect(JSON.parse(storage.get(key)!)).toMatchObject(initial)
      gate.resolve(Response.json({ badge: 6, badgeRevision: 60 }))
      expect(await syncing).toMatchObject({ appliedBadge: true, badge: 6, badgeRevision: 60 })
    })

    it.each(['set', 'clear'])('ignores a stale sync after a newer %s settles before the rejection', async (method) => {
      const { gate, syncing } = await holdSync()
      const failing = Promise.withResolvers<void>()
      native.setBadge.mockReturnValueOnce(failing.promise)
      const rejected = expect(plugin.setBadge(4)).rejects.toThrow('native failure')
      const badge = method === 'set' ? 8 : 0
      if (method === 'set')
        await plugin.setBadge(8)
      else
        await plugin.clearBadge()
      failing.reject(new Error('native failure'))
      await rejected
      gate.resolve(Response.json(server))
      expect(await syncing).toMatchObject({ appliedBadge: false, badge, badgeRevision: 1000 })
      expect(JSON.parse(storage.get(key)!)).toMatchObject({ badge })
      expect(requests.filter(r => r.event)).toMatchObject([{ badge, event: 'badge_applied' }])
    })
  })

  describe('overlapping staged badge writes', () => {
    const next = { externalId: 'second', identityProof: 'second-identity' }
    const keys = { recipientKey: 'second-recipient', deviceKey: 'second-device', eventProof: 'second-proof' }
    const online = (id: string) => id === 'register' ? Response.json(keys) : ok()

    beforeEach(async () => {
      seed(0)
      vi.spyOn(Date, 'now').mockReturnValue(1000)
      native.getBadge.mockResolvedValue({ count: 9 })
      await plugin.configure(config)
      native.listeners.get('registration')!({ value: 'token' })
      respond = offline
      await expect(plugin.register(next)).rejects.toThrow('Failed to fetch')
    })

    async function rejectBoth(first: string, clear = false) {
      const older = Promise.withResolvers<void>()
      const newer = Promise.withResolvers<void>()
      native.setBadge.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise)
      const set = expect(plugin.setBadge(4)).rejects.toThrow('native failure')
      const replace = expect(clear ? plugin.clearBadge() : plugin.setBadge(7)).rejects.toThrow('native failure')
      const order = first === 'older' ? [older, newer] : [newer, older]
      for (const write of order) {
        write.reject(new Error('native failure'))
        await (write === older ? set : replace)
      }
      native.setBadge.mockClear()
      requests.length = 0
      respond = online
    }

    describe.each(['older', 'newer'])('%s rejection first', (first) => {
      it('accepts a push and retries with the native count', async () => {
        await rejectBoth(first)
        native.listeners.get('notificationReceived')!({ badge: 5, data: { capgoBadgeRevision: 2000 } })
        await new Promise(resolve => setTimeout(resolve, 0))
        await plugin.register(next)
        expect(requests.find(r => r.pushToken)).toMatchObject({ ...next, badge: 9 })
        expect(native.setBadge).toHaveBeenCalledWith({ count: 5 })
        expect(requests.filter(r => r.event === 'badge_applied')).toMatchObject([{ badge: 5 }])
      })

      it.each(['set', 'clear'])('keeps the previous successful native %s and its revision', async (method) => {
        const badge = method === 'set' ? 8 : 0
        await expect(method === 'set' ? plugin.setBadge(8) : plugin.clearBadge()).rejects.toThrow('Failed to fetch')
        vi.mocked(Date.now).mockReturnValue(1500)
        await rejectBoth(first, true)
        native.getBadge.mockResolvedValue({ count: badge })
        await plugin.register(next)
        expect(requests.filter(r => r.pushToken)).toMatchObject([{ ...next, badge, badgeRevision: 1000 }])
        expect(requests.some(r => r.event === 'badge_applied')).toBe(false)
      })
    })
  })

  describe('sync response during a manual badge write', () => {
    const key = `capgo.notifications.badge.v1.${config.appId}`
    const initial = { badge: 9, badgeRevision: 50 }
    const server = { badge: 6, badgeRevision: 2000 }

    beforeEach(async () => {
      seed(0)
      storage.set(key, JSON.stringify({ ...initial, appId: config.appId }))
      vi.spyOn(Date, 'now').mockReturnValue(1000)
      native.getBadge.mockResolvedValue({ count: 9 })
      await plugin.configure(config)
    })

    it.each(['set', 'clear'])('finishes sync before the native %s settles and recovers on the next sync after failure', async (method) => {
      const response = Promise.withResolvers<Response>()
      respond = id => id === 'sync' ? response.promise : ok()
      const syncing = plugin.sync()
      await vi.waitFor(() => expect(calls).toEqual(['sync', 'sync']))
      const gate = Promise.withResolvers<void>()
      native.setBadge.mockReturnValueOnce(gate.promise)
      const writing = method === 'set' ? plugin.setBadge(4) : plugin.clearBadge()
      response.resolve(Response.json(server))
      const early = await syncing
      gate.reject(new Error('native failure'))
      await expect(writing).rejects.toThrow('native failure')
      expect(early).toMatchObject({ appliedBadge: false, badge: method === 'set' ? 4 : 0 })
      expect(JSON.parse(storage.get(key)!)).toMatchObject(initial)
      respond = id => id === 'sync' ? Response.json(server) : ok()
      expect(await plugin.sync()).toMatchObject({ ...server, appliedBadge: true })
      expect(JSON.parse(storage.get(key)!)).toMatchObject(server)
      expect(requests.filter(r => r.event)).toMatchObject([{ ...server, event: 'badge_applied' }])
    })

    it.each(['configure', 'register'])('lets %s and replay finish while a successful native write is pending', async (method) => {
      const response = Promise.withResolvers<Response>()
      respond = id => id === 'sync' ? response.promise : ok()
      const syncing = plugin.sync()
      await vi.waitFor(() => expect(calls).toEqual(['sync', 'sync']))
      const gate = Promise.withResolvers<void>()
      native.setBadge.mockReturnValueOnce(gate.promise)
      const writing = plugin.setBadge(4)
      respond = id => id === 'register' ? Response.json(registration) : ok()
      response.resolve(Response.json(server))
      expect(await syncing).toMatchObject({ appliedBadge: false })
      await plugin.trackOpened(event('during'))
      if (method === 'register') {
        native.listeners.get('registration')!({ value: 'token' })
        await plugin.register({ externalId: registration.externalId, identityProof: 'identity' })
      }
      else {
        await plugin.configure(config)
      }
      expect(calls.filter(id => id === 'during')).toHaveLength(1)
      expect(calls.at(-1)).toBe('sync')
      native.getBadge.mockResolvedValue({ count: 4 })
      gate.resolve()
      await writing
      expect(native.setBadge).toHaveBeenCalledOnce()
      expect(JSON.parse(storage.get(key)!)).toMatchObject({ badge: 4, badgeRevision: 1000 })
      expect(requests.filter(r => r.event === 'badge_applied')).toMatchObject([{ badge: 4 }])
    })
  })

  describe('stalled registration and durable event backups', () => {
    const first = { externalId: registration.externalId, identityProof: 'first-proof' }
    const next = { externalId: 'second', identityProof: 'second-proof' }
    const backupKey = `capgo.notifications.events.backup.v1.${config.appId}`

    async function holdFirst() {
      await plugin.configure(config)
      native.listeners.get('registration')!({ value: 'token' })
      const gate = Promise.withResolvers<Response>()
      respond = () => gate.promise
      const registering = plugin.register(first)
      await vi.waitFor(() => expect(requests.at(-1)).toMatchObject({ ...first, active: true }))
      return { gate, registering }
    }

    it.each(['account switch', 'sign-out'])('releases a stalled registration before %s', async (action) => {
      const { gate, registering } = await holdFirst()
      vi.useFakeTimers()
      try {
        respond = id => id === 'register' ? Response.json({ ...registration, externalId: next.externalId, recipientKey: 'next-recipient' }) : ok()
        const following = action === 'sign-out' ? plugin.unregister() : plugin.register(next)
        if (action === 'account switch')
          await vi.waitFor(() => expect(native.getBadge).toHaveBeenCalled())
        else
          await Promise.resolve()
        expect(requests).toHaveLength(1)
        await vi.advanceTimersByTimeAsync(15_000)
        await following
        expect(requests.length).toBeGreaterThan(1)
        if (action === 'sign-out')
          expect(requests.some(r => r.active === false && r.externalId === first.externalId)).toBe(true)
        else
          expect(requests.some(r => r.active === true && r.externalId === next.externalId)).toBe(true)
        vi.useRealTimers()
        gate.resolve(Response.json(registration))
        await registering.catch(() => undefined)
        await vi.waitFor(() => expect(requests.some(r => r.active === false && r.externalId === first.externalId)).toBe(true))
      }
      finally {
        vi.useRealTimers()
      }
    })

    it('recovers an unsaved event after a JavaScript restart when the primary write is blocked', async () => {
      seed(1)
      const blocked = blockQueueGrowth()
      respond = offline
      await plugin.configure(config)
      await plugin.trackOpened(event('unsaved'))
      expect(storage.get(backupKey) || session.get(backupKey)).toBeTruthy()
      await reloadPlugin()
      blocked.mockRestore()
      calls.length = 0
      respond = ok
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31_000)
      await plugin.configure(config)
      expect(calls.filter(id => id === 'unsaved')).toHaveLength(1)
      expect(pending()).toEqual([])
    })

    it('recovers an unsaved event from session storage after a restart', async () => {
      seed(0)
      await plugin.configure(config)
      const blocked = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('quota') })
      respond = offline
      await plugin.trackOpened(event('session-only'))
      expect(session.get(backupKey)).toBeTruthy()
      await reloadPlugin()
      blocked.mockRestore()
      calls.length = 0
      respond = ok
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31_000)
      await plugin.configure(config)
      expect(calls.filter(id => id === 'session-only')).toHaveLength(1)
      expect(pending()).toEqual([])
    })
  })
})
