import { parseCronExpression } from '../backend/functions/_backend/utils/cron.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { queuePluginOrgMembersNotification as queueRuntimePluginOrgMembersNotification, queuePluginOrgNotification as queueRuntimePluginOrgNotification } from '../backend/functions/_backend/plugin_runtime/utils/plugin_notification_queue.ts'
import { flushQueuedPluginNotifications, PLUGIN_NOTIFICATION_KV_CONCURRENCY, PLUGIN_NOTIFICATION_TRIGGER_TIMEOUT_MS } from '../backend/functions/_backend/utils/plugin_notification_flush.ts'
import { buildPluginNotificationThrottleKey, PLUGIN_NOTIFICATION_QUEUE_PREFIX, PLUGIN_NOTIFICATION_THROTTLE_PREFIX, queuePluginOrgMembersNotification, queuePluginOrgNotification } from '../backend/functions/_backend/utils/plugin_notification_queue.ts'

const deliverMock = vi.hoisted(() => vi.fn())
vi.mock('../backend/functions/_backend/triggers/plugin_notifications.ts', () => ({
  deliverQueuedPluginNotifications: (...args: unknown[]) => deliverMock(...args),
}))

const originalApiSecret = process.env.API_SECRET
const originalCloudflareFunctionUrl = process.env.CLOUDFLARE_FUNCTION_URL

function createStore(seed: Record<string, string>) {
  const values = new Map(Object.entries(seed))
  const puts: Array<{ key: string, options?: { expirationTtl?: number }, value: string }> = []
  const deletes: string[] = []
  return {
    values,
    puts,
    deletes,
    async get(key: string) {
      return values.get(key) ?? null
    },
    async put(key: string, value: string, options?: { expirationTtl?: number }) {
      puts.push({ key, value, options })
      values.set(key, value)
    },
    async delete(key: string) {
      deletes.push(key)
      values.delete(key)
    },
    async list({ prefix, limit }: { prefix: string, limit: number }) {
      return {
        keys: Array.from(values.keys())
          .filter(key => key.startsWith(prefix))
          .slice(0, limit)
          .map(name => ({ name })),
        list_complete: true,
      }
    },
  }
}


function createContext(env: Record<string, unknown>, inProcess = false) {
  return {
    env,
    get: (key: string) => {
      if (key === 'deliverPluginNotificationsInProcess')
        return inProcess
      return 'request-id'
    },
  } as any
}

function queueItem(eventName: string) {
  return JSON.stringify({
    type: 'org',
    eventName,
    eventData: { app_id: 'com.test.app' },
    orgId: 'org-1',
    uniqId: `uniq-${eventName}`,
    cron: '0 0 * * 1',
    managementEmail: 'owner@example.com',
    enqueuedAt: new Date().toISOString(),
  })
}

function orgMembersQueueItem(eventName: string) {
  return JSON.stringify({
    type: 'org_members',
    eventName,
    preferenceKey: 'device_error',
    eventData: { app_id: 'com.test.app' },
    orgId: 'org-1',
    uniqId: `uniq-${eventName}`,
    cron: '0 0 * * 0',
    audience: 'admins',
    enqueuedAt: new Date().toISOString(),
  })
}

describe('plugin notification flush', () => {
  afterEach(() => {
    deliverMock.mockReset()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    if (originalApiSecret === undefined)
      delete process.env.API_SECRET
    else
      process.env.API_SECRET = originalApiSecret
    if (originalCloudflareFunctionUrl === undefined)
      delete process.env.CLOUDFLARE_FUNCTION_URL
    else
      process.env.CLOUDFLARE_FUNCTION_URL = originalCloudflareFunctionUrl
  })

  it('fails when the KV queue binding is missing', async () => {
    await expect(flushQueuedPluginNotifications(createContext({}))).rejects.toThrow('Plugin notification KV queue missing')
  })

  it('deletes delivered queue items and keeps failed items for retry', async () => {
    const successKey = `${PLUGIN_NOTIFICATION_QUEUE_PREFIX}org:org-1:success:hash`
    const failedKey = `${PLUGIN_NOTIFICATION_QUEUE_PREFIX}org:org-1:failed:hash`
    const store = createStore({
      [successKey]: queueItem('success'),
      [failedKey]: queueItem('failed'),
    })
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { items: Array<{ eventName: string }> }
      const results = body.items.map(item => item.eventName === 'success'
        ? { status: 'delivered' }
        : { status: 'failed' })
      return new Response(JSON.stringify({
        error: 'plugin_notification_batch_failed',
        message: 'Plugin notification batch failed',
        moreInfo: {
          processed: 1,
          failed: 1,
          throttled: 0,
          invalid: 0,
          results,
        },
      }), { status: 500, statusText: 'failed' })
    })
    vi.stubGlobal('fetch', fetchMock)
    process.env.API_SECRET = 'secret'
    process.env.CLOUDFLARE_FUNCTION_URL = 'https://api.capgo.test'

    const result = await flushQueuedPluginNotifications(createContext({
      PLUGIN_NOTIFICATION_QUEUE: store,
    }))

    expect(result).toMatchObject({ scanned: 2, transferred: 1, deleted: 1, failed: 1 })
    expect(store.values.has(successKey)).toBe(false)
    expect(store.values.has(failedKey)).toBe(true)
    // Failed item lock is released for retry; delivered item lock is left to expire via TTL (no paid delete).
    expect(Array.from(store.values.keys()).filter(key => key.startsWith('plugin:notif:processing:v1:'))).toEqual(['plugin:notif:processing:v1:org:org-1:success:hash'])
    expect(store.deletes).toEqual([successKey, 'plugin:notif:processing:v1:org:org-1:failed:hash'])
    const lockPut = store.puts.find(({ key }) => key === 'plugin:notif:processing:v1:org:org-1:success:hash')
    expect(lockPut?.options?.expirationTtl).toBe(120)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('does not double-deliver a delivered item on a second flush and adds no extra KV writes', async () => {
    const successKey = `${PLUGIN_NOTIFICATION_QUEUE_PREFIX}org:org-1:success:hash`
    const store = createStore({ [successKey]: queueItem('success') })
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    process.env.API_SECRET = 'secret'
    process.env.CLOUDFLARE_FUNCTION_URL = 'https://api.capgo.test'
    const c = createContext({ PLUGIN_NOTIFICATION_QUEUE: store })

    await flushQueuedPluginNotifications(c)
    const second = await flushQueuedPluginNotifications(c)

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(second).toMatchObject({ scanned: 0, transferred: 0, deleted: 0, failed: 0 })
    // One lock put + one item delete per delivered item (was put + 2 deletes).
    expect(store.puts).toHaveLength(1)
    expect(store.deletes).toEqual([successKey])
  })

  it('deletes throttled queue items and writes a throttle marker', async () => {
    const throttledKey = `${PLUGIN_NOTIFICATION_QUEUE_PREFIX}org:org-1:throttled:hash`
    const store = createStore({
      [throttledKey]: queueItem('throttled'),
    })
    const lastSendAt = new Date().toISOString()
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      failed: 0,
      processed: 1,
      results: [{ status: 'throttled', lastSendAt }],
      throttled: 1,
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    process.env.API_SECRET = 'secret'
    process.env.CLOUDFLARE_FUNCTION_URL = 'https://api.capgo.test'

    const result = await flushQueuedPluginNotifications(createContext({
      PLUGIN_NOTIFICATION_QUEUE: store,
    }))

    expect(result).toMatchObject({ scanned: 1, transferred: 1, deleted: 1, failed: 0 })
    expect(store.values.has(throttledKey)).toBe(false)
    const throttlePut = store.puts.find(({ key }) => key.startsWith('plugin:notif:throttle:v1:'))
    expect(throttlePut?.options?.expirationTtl).toBeGreaterThanOrEqual(60)
    expect(store.deletes).toEqual([throttledKey])
  })

  it('delivers in-process when the scheduled flush flag is set', async () => {
    const successKey = `${PLUGIN_NOTIFICATION_QUEUE_PREFIX}org:org-1:success:hash`
    const store = createStore({
      [successKey]: queueItem('success'),
    })
    deliverMock.mockResolvedValue({
      processed: 1,
      failed: 0,
      throttled: 0,
      invalid: 0,
      results: [{ status: 'delivered', lastSendAt: new Date().toISOString() }],
    })
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const result = await flushQueuedPluginNotifications(createContext({
      PLUGIN_NOTIFICATION_QUEUE: store,
    }, true))

    expect(result).toMatchObject({ scanned: 1, transferred: 1, deleted: 1, failed: 0 })
    expect(store.values.has(successKey)).toBe(false)
    const throttlePut = store.puts.find(({ key }) => key === buildPluginNotificationThrottleKey(successKey))
    expect(throttlePut?.options?.expirationTtl).toBeGreaterThanOrEqual(60)
    expect(throttlePut?.options?.expirationTtl).toBeLessThanOrEqual(7 * 24 * 60 * 60)
    expect(deliverMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('suppresses delivered org notifications using the persisted claim timestamp', async () => {
    vi.useFakeTimers()
    const claimedAt = new Date('2026-06-03T11:59:55.000Z')
    const completedAt = new Date('2026-06-03T12:00:00.000Z')
    vi.setSystemTime(completedAt)
    const expectedTtl = Math.ceil((parseCronExpression('0 0 * * 1').getNextDate(claimedAt).getTime() - completedAt.getTime()) / 1000)

    const key = `${PLUGIN_NOTIFICATION_QUEUE_PREFIX}org:org-1:org%3Amissing_payment:hash`
    const store = createStore({ [key]: queueItem('org:missing_payment') })
    deliverMock.mockResolvedValue({
      processed: 1,
      failed: 0,
      throttled: 0,
      invalid: 0,
      results: [{ status: 'delivered', lastSendAt: claimedAt.toISOString() }],
    })

    const result = await flushQueuedPluginNotifications(createContext({
      PLUGIN_NOTIFICATION_QUEUE: store,
    }, true))

    expect(result).toMatchObject({ scanned: 1, transferred: 1, deleted: 1, failed: 0 })
    expect(store.values.has(key)).toBe(false)
    const throttlePut = store.puts.find(({ key: putKey }) => putKey === buildPluginNotificationThrottleKey(key))
    expect(throttlePut?.options?.expirationTtl).toBe(expectedTtl)
  })

  it('does not skip the next cron window when an org delivery straddles a cron boundary', async () => {
    vi.useFakeTimers()
    // Claimed 1s before the Monday 00:00 cron boundary, finished 1s after.
    const boundary = parseCronExpression('0 0 * * 1').getNextDate(new Date('2026-06-03T12:00:00.000Z'))
    const claimedAt = new Date(boundary.getTime() - 1000)
    const completedAt = new Date(boundary.getTime() + 1000)
    vi.setSystemTime(completedAt)

    const key = `${PLUGIN_NOTIFICATION_QUEUE_PREFIX}org:org-1:org%3Amissing_payment:hash`
    const store = createStore({ [key]: queueItem('org:missing_payment') })
    deliverMock.mockResolvedValue({
      processed: 1,
      failed: 0,
      throttled: 0,
      invalid: 0,
      results: [{ status: 'delivered', lastSendAt: claimedAt.toISOString() }],
    })

    const result = await flushQueuedPluginNotifications(createContext({
      PLUGIN_NOTIFICATION_QUEUE: store,
    }, true))

    expect(result).toMatchObject({ scanned: 1, transferred: 1, deleted: 1, failed: 0 })
    expect(store.values.has(key)).toBe(false)
    expect(store.puts.filter(({ key: putKey }) => putKey.startsWith(PLUGIN_NOTIFICATION_THROTTLE_PREFIX))).toEqual([])
  })

  it.each([
    { label: 'delivered (sent)', itemResult: { status: 'delivered' as const }, expectedTtl: 7 * 24 * 60 * 60 },
    { label: 'settled already_claimed', itemResult: { status: 'settled' as const, reason: 'already_claimed' as const }, expectedTtl: 7 * 24 * 60 * 60 },
    { label: 'settled org_not_found', itemResult: { status: 'settled' as const, reason: 'org_not_found' as const }, expectedTtl: 7 * 24 * 60 * 60 },
    { label: 'settled no_recipients', itemResult: { status: 'settled' as const, reason: 'no_recipients' as const }, expectedTtl: 24 * 60 * 60 },
  ])('suppresses org_members in-process outcome: $label', async ({ itemResult, expectedTtl }) => {
    const key = `${PLUGIN_NOTIFICATION_QUEUE_PREFIX}org_members:org-1:device%3Aupgrade_blocked:hash`
    const store = createStore({ [key]: orgMembersQueueItem('device:upgrade_blocked') })
    deliverMock.mockResolvedValue({
      processed: 1,
      failed: 0,
      throttled: 0,
      invalid: 0,
      results: [itemResult],
    })

    const result = await flushQueuedPluginNotifications(createContext({
      PLUGIN_NOTIFICATION_QUEUE: store,
    }, true))

    expect(result).toMatchObject({ scanned: 1, transferred: 1, deleted: 1, failed: 0 })
    expect(store.values.has(key)).toBe(false)
    const throttlePut = store.puts.find(({ key: putKey }) => putKey === buildPluginNotificationThrottleKey(key))
    expect(throttlePut?.options?.expirationTtl).toBe(expectedTtl)
    expect(store.deletes).toEqual([key])
  })

  it.each([
    { label: 'delivered', responseResult: { status: 'delivered' }, expectedTtl: 7 * 24 * 60 * 60 },
    { label: 'settled already_claimed', responseResult: { status: 'settled', reason: 'already_claimed' }, expectedTtl: 7 * 24 * 60 * 60 },
    { label: 'settled org_not_found', responseResult: { status: 'settled', reason: 'org_not_found' }, expectedTtl: 7 * 24 * 60 * 60 },
    { label: 'settled no_recipients', responseResult: { status: 'settled', reason: 'no_recipients' }, expectedTtl: 24 * 60 * 60 },
    { label: 'settled without reason (legacy trigger)', responseResult: { status: 'settled' }, expectedTtl: 24 * 60 * 60 },
  ])('suppresses org_members HTTP trigger outcome: $label', async ({ responseResult, expectedTtl }) => {
    const key = `${PLUGIN_NOTIFICATION_QUEUE_PREFIX}org_members:org-1:device%3Adowngrade_blocked:hash`
    const store = createStore({ [key]: orgMembersQueueItem('device:downgrade_blocked') })
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      failed: 0,
      processed: 1,
      results: [responseResult],
      throttled: 0,
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    process.env.API_SECRET = 'secret'
    process.env.CLOUDFLARE_FUNCTION_URL = 'https://api.capgo.test'

    const result = await flushQueuedPluginNotifications(createContext({
      PLUGIN_NOTIFICATION_QUEUE: store,
    }))

    expect(result).toMatchObject({ scanned: 1, transferred: 1, deleted: 1, failed: 0 })
    expect(store.values.has(key)).toBe(false)
    const throttlePut = store.puts.find(({ key: putKey }) => putKey === buildPluginNotificationThrottleKey(key))
    expect(throttlePut?.options?.expirationTtl).toBe(expectedTtl)
    expect(store.deletes).toEqual([key])
  })

  it('does not suppress retryable org_members failures (in-process failed or thrown)', async () => {
    const failedKey = `${PLUGIN_NOTIFICATION_QUEUE_PREFIX}org_members:org-1:failed:hash`
    const failedStore = createStore({
      [failedKey]: orgMembersQueueItem('failed'),
    })
    deliverMock.mockResolvedValueOnce({
      processed: 0,
      failed: 1,
      throttled: 0,
      invalid: 0,
      results: [{ status: 'failed' }],
    })

    const failedResult = await flushQueuedPluginNotifications(createContext({
      PLUGIN_NOTIFICATION_QUEUE: failedStore,
    }, true))

    expect(failedResult).toMatchObject({ scanned: 1, transferred: 0, deleted: 0, failed: 1 })
    expect(failedStore.values.has(failedKey)).toBe(true)
    expect(failedStore.puts.filter(({ key }) => key.startsWith(PLUGIN_NOTIFICATION_THROTTLE_PREFIX))).toEqual([])
    expect(failedStore.deletes).toEqual([
      'plugin:notif:processing:v1:org_members:org-1:failed:hash',
    ])

    const thrownKey = `${PLUGIN_NOTIFICATION_QUEUE_PREFIX}org_members:org-1:thrown:hash`
    const thrownStore = createStore({
      [thrownKey]: orgMembersQueueItem('thrown'),
    })
    deliverMock.mockRejectedValueOnce(new Error('transient db outage'))

    const thrownResult = await flushQueuedPluginNotifications(createContext({
      PLUGIN_NOTIFICATION_QUEUE: thrownStore,
    }, true))

    expect(thrownResult).toMatchObject({ scanned: 1, transferred: 0, deleted: 0, failed: 1 })
    expect(thrownStore.values.has(thrownKey)).toBe(true)
    expect(thrownStore.puts.filter(({ key }) => key.startsWith(PLUGIN_NOTIFICATION_THROTTLE_PREFIX))).toEqual([])
    expect(thrownStore.deletes).toEqual([
      'plugin:notif:processing:v1:org_members:org-1:thrown:hash',
    ])
    expect(deliverMock).toHaveBeenCalledTimes(2)
  })

  it('caches queued and throttled lookups for 3600s in both backend and plugin_runtime queue helpers', async () => {
    const cases = [
      {
        name: 'backend org',
        enqueue: (c: any) => queuePluginOrgNotification(c, 'org:missing_payment', { app_id: 'com.test.app' }, 'org-1', 'com.test.app', '0 0 * * 1', 'owner@example.com'),
      },
      {
        name: 'backend org_members',
        enqueue: (c: any) => queuePluginOrgMembersNotification(c, {
          eventName: 'device:upgrade_blocked',
          preferenceKey: 'device_error',
          eventData: { app_id: 'com.test.app' },
          orgId: 'org-1',
          uniqId: 'com.test.app',
          cron: '0 0 * * 0',
          audience: 'admins',
        }),
      },
      {
        name: 'plugin_runtime org',
        enqueue: (c: any) => queueRuntimePluginOrgNotification(c, 'org:missing_payment', { app_id: 'com.test.app' }, 'org-1', 'com.test.app', '0 0 * * 1', 'owner@example.com'),
      },
      {
        name: 'plugin_runtime org_members',
        enqueue: (c: any) => queueRuntimePluginOrgMembersNotification(c, {
          eventName: 'device:upgrade_blocked',
          preferenceKey: 'device_error',
          eventData: { app_id: 'com.test.app' },
          orgId: 'org-1',
          uniqId: 'com.test.app',
          cron: '0 0 * * 0',
          audience: 'admins',
        }),
      },
    ]

    for (const testCase of cases) {
      const cacheEntries = new Map<string, Response>()
      const cachePutHeaders: string[] = []
      const fakeCache = {
        async match(req: Request) {
          return cacheEntries.get(req.url)?.clone()
        },
        async put(req: Request, res: Response) {
          cachePutHeaders.push(res.headers.get('Cache-Control') ?? '')
          cacheEntries.set(req.url, res.clone())
        },
        async delete(req: Request) {
          return cacheEntries.delete(req.url)
        },
      }
      vi.stubGlobal('caches', { open: vi.fn(async () => fakeCache) })

      const kvGet = vi.fn(async (key: string) => key.startsWith(PLUGIN_NOTIFICATION_THROTTLE_PREFIX) ? '2026-06-03T00:00:00.000Z' : null)
      const kvPut = vi.fn(async () => undefined)
      const c = {
        env: { PLUGIN_NOTIFICATION_QUEUE: { get: kvGet, put: kvPut } },
        get: () => 'request-id',
        req: { url: 'https://plugin.capgo.test/updates', raw: { cf: {}, headers: new Headers() } },
      }

      // First call misses edge cache, sees throttle key in KV, and populates edge cache with 3600s TTL.
      await expect(testCase.enqueue(c)).resolves.toBe(true)
      expect(kvGet, testCase.name).toHaveBeenCalledTimes(1)
      expect(kvPut, testCase.name).not.toHaveBeenCalled()
      expect(cachePutHeaders, testCase.name).toEqual(['public, s-maxage=3600'])

      // Second call hits edge cache and makes zero KV reads or writes.
      await expect(testCase.enqueue(c)).resolves.toBe(true)
      expect(kvGet, testCase.name).toHaveBeenCalledTimes(1)
      expect(kvPut, testCase.name).not.toHaveBeenCalled()
    }
  })

  it('aborts a pending trigger HTTP transfer at PLUGIN_NOTIFICATION_TRIGGER_TIMEOUT_MS', async () => {
    vi.useFakeTimers()
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const controller = new AbortController()
      setTimeout(() => {
        controller.abort(new DOMException('TimeoutError', 'TimeoutError'))
      }, ms)
      return controller.signal
    })
    const queueKey = `${PLUGIN_NOTIFICATION_QUEUE_PREFIX}org:org-1:pending:hash`
    const store = createStore({
      [queueKey]: queueItem('pending'),
    })
    let abortObserved = false
    const fetchMock = vi.fn((_url: string, init: RequestInit) => {
      const signal = init.signal
      if (!signal) {
        return Promise.reject(new Error('missing AbortSignal'))
      }
      return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          abortObserved = true
          reject(signal.reason ?? new Error('aborted'))
        }, { once: true })
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    process.env.API_SECRET = 'secret'
    process.env.CLOUDFLARE_FUNCTION_URL = 'https://api.capgo.test'

    const flushPromise = flushQueuedPluginNotifications(createContext({
      PLUGIN_NOTIFICATION_QUEUE: store,
    }))

    await vi.advanceTimersByTimeAsync(PLUGIN_NOTIFICATION_TRIGGER_TIMEOUT_MS)
    const result = await flushPromise

    expect(timeoutSpy).toHaveBeenCalledWith(PLUGIN_NOTIFICATION_TRIGGER_TIMEOUT_MS)
    expect(abortObserved).toBe(true)
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(result).toMatchObject({ scanned: 1, transferred: 0, deleted: 0, failed: 1 })
    expect(store.values.has(queueKey)).toBe(true)
    expect(store.deletes).not.toContain(queueKey)
    timeoutSpy.mockRestore()
  })

  it('logs the trigger URL when HTTP transfer fails', async () => {
    const failedKey = `${PLUGIN_NOTIFICATION_QUEUE_PREFIX}org:org-1:failed:hash`
    const store = createStore({
      [failedKey]: queueItem('failed'),
    })
    const fetchMock = vi.fn(async () => new Response('error code: 522', { status: 522, statusText: '' }))
    vi.stubGlobal('fetch', fetchMock)
    process.env.API_SECRET = 'secret'
    process.env.CLOUDFLARE_FUNCTION_URL = 'https://broken.example'

    const result = await flushQueuedPluginNotifications(createContext({
      PLUGIN_NOTIFICATION_QUEUE: store,
    }))

    expect(result).toMatchObject({ scanned: 1, transferred: 0, deleted: 0, failed: 1 })
    expect(fetchMock).toHaveBeenCalledWith(
      'https://broken.example/triggers/plugin_notifications',
      expect.objectContaining({ method: 'POST' }),
    )
  })

  it('sends 60 queued items in 1 batch call and bounds concurrent KV ops to PLUGIN_NOTIFICATION_KV_CONCURRENCY', async () => {
    const itemCount = 60
    const seed: Record<string, string> = {}
    for (let i = 0; i < itemCount; i++) {
      seed[`${PLUGIN_NOTIFICATION_QUEUE_PREFIX}org:org-1:event-${i}:hash-${i}`] = queueItem(`event-${i}`)
    }

    const baseStore = createStore(seed)
    let activeKvOps = 0
    let maxConcurrentKvOps = 0
    let maxConcurrentScanOps = 0
    let maxConcurrentCleanupOps = 0
    let delivered = false

    const trackOp = async <T>(op: () => Promise<T>): Promise<T> => {
      activeKvOps++
      maxConcurrentKvOps = Math.max(maxConcurrentKvOps, activeKvOps)
      if (!delivered)
        maxConcurrentScanOps = Math.max(maxConcurrentScanOps, activeKvOps)
      else
        maxConcurrentCleanupOps = Math.max(maxConcurrentCleanupOps, activeKvOps)
      try {
        await new Promise(resolve => setTimeout(resolve, 2))
        return await op()
      }
      finally {
        activeKvOps--
      }
    }

    const instrumentedStore = {
      ...baseStore,
      get: (key: string) => trackOp(() => baseStore.get(key)),
      put: (key: string, value: string, options?: { expirationTtl?: number }) => trackOp(() => baseStore.put(key, value, options)),
      delete: (key: string) => trackOp(() => baseStore.delete(key)),
      list: (options: { prefix: string, limit: number }) => baseStore.list(options),
    }

    const claimedAt = new Date().toISOString()
    deliverMock.mockImplementation(async (_c: unknown, items: unknown[]) => {
      delivered = true
      return {
        processed: items.length,
        failed: 0,
        throttled: 0,
        invalid: 0,
        results: items.map(() => ({ status: 'delivered', lastSendAt: claimedAt })),
      }
    })

    const result = await flushQueuedPluginNotifications(createContext({
      PLUGIN_NOTIFICATION_QUEUE: instrumentedStore,
    }, true))

    expect(result).toMatchObject({ scanned: itemCount, transferred: itemCount, deleted: itemCount, failed: 0 })
    expect(deliverMock).toHaveBeenCalledTimes(1)
    expect(deliverMock.mock.calls[0]?.[1]).toHaveLength(itemCount)
    expect(maxConcurrentScanOps).toBeGreaterThan(1)
    expect(maxConcurrentCleanupOps).toBeGreaterThan(1)
    expect(maxConcurrentKvOps).toBeLessThanOrEqual(PLUGIN_NOTIFICATION_KV_CONCURRENCY)
    expect(Array.from(baseStore.values.keys()).filter(key => key.startsWith(PLUGIN_NOTIFICATION_QUEUE_PREFIX))).toEqual([])
  })

  it('handles partial in-process batch failures by deleting/suppressing only succeeded items and releasing only failed locks', async () => {
    const deliveredKey = `${PLUGIN_NOTIFICATION_QUEUE_PREFIX}org:org-1:delivered:hash`
    const throttledKey = `${PLUGIN_NOTIFICATION_QUEUE_PREFIX}org:org-1:throttled:hash`
    const settledKey = `${PLUGIN_NOTIFICATION_QUEUE_PREFIX}org_members:org-1:settled:hash`
    const failedKey = `${PLUGIN_NOTIFICATION_QUEUE_PREFIX}org_members:org-1:failed:hash`
    const store = createStore({
      [deliveredKey]: queueItem('delivered'),
      [throttledKey]: queueItem('throttled'),
      [settledKey]: orgMembersQueueItem('settled'),
      [failedKey]: orgMembersQueueItem('failed'),
    })

    const nowIso = new Date().toISOString()
    deliverMock.mockResolvedValueOnce({
      processed: 3,
      failed: 1,
      throttled: 1,
      invalid: 0,
      results: [
        { status: 'delivered', lastSendAt: nowIso },
        { status: 'throttled', lastSendAt: nowIso },
        { status: 'settled', reason: 'no_recipients' },
        { status: 'failed' },
      ],
    })

    const result = await flushQueuedPluginNotifications(createContext({
      PLUGIN_NOTIFICATION_QUEUE: store,
    }, true))

    expect(result).toMatchObject({ scanned: 4, transferred: 3, deleted: 3, failed: 1 })
    expect(deliverMock).toHaveBeenCalledTimes(1)
    expect(deliverMock.mock.calls[0]?.[1]).toHaveLength(4)

    expect(store.values.has(deliveredKey)).toBe(false)
    expect(store.values.has(throttledKey)).toBe(false)
    expect(store.values.has(settledKey)).toBe(false)
    expect(store.values.has(failedKey)).toBe(true)

    // Succeeded items get throttle markers; failed item does not.
    expect(store.values.has(buildPluginNotificationThrottleKey(deliveredKey))).toBe(true)
    expect(store.values.has(buildPluginNotificationThrottleKey(throttledKey))).toBe(true)
    expect(store.values.has(buildPluginNotificationThrottleKey(settledKey))).toBe(true)
    expect(store.values.has(buildPluginNotificationThrottleKey(failedKey))).toBe(false)

    // Only the failed item's processing lock is deleted; succeeded locks stay to expire via TTL.
    expect(store.values.has('plugin:notif:processing:v1:org_members:org-1:failed:hash')).toBe(false)
    expect(store.values.has('plugin:notif:processing:v1:org:org-1:delivered:hash')).toBe(true)
    expect(store.values.has('plugin:notif:processing:v1:org:org-1:throttled:hash')).toBe(true)
    expect(store.values.has('plugin:notif:processing:v1:org_members:org-1:settled:hash')).toBe(true)
  })

  it('handles corrupt/empty KV entries and already-locked entries identically to sequential scan', async () => {
    const emptyKey = `${PLUGIN_NOTIFICATION_QUEUE_PREFIX}org:org-1:empty:hash`
    const corruptJsonKey = `${PLUGIN_NOTIFICATION_QUEUE_PREFIX}org:org-1:corrupt:hash`
    const missingEventDataKey = `${PLUGIN_NOTIFICATION_QUEUE_PREFIX}org:org-1:missing-data:hash`
    const lockedKey = `${PLUGIN_NOTIFICATION_QUEUE_PREFIX}org:org-1:locked:hash`
    const lockedProcessingKey = 'plugin:notif:processing:v1:org:org-1:locked:hash'
    const validKey = `${PLUGIN_NOTIFICATION_QUEUE_PREFIX}org:org-1:valid:hash`

    const store = createStore({
      [emptyKey]: '',
      [corruptJsonKey]: '{not-valid-json',
      [missingEventDataKey]: JSON.stringify({
        type: 'org',
        eventName: 'missing-data',
        orgId: 'org-1',
        uniqId: 'uniq-missing',
        cron: '0 0 * * 1',
        managementEmail: 'owner@example.com',
      }),
      [lockedKey]: queueItem('locked'),
      [lockedProcessingKey]: new Date().toISOString(),
      [validKey]: queueItem('valid'),
    })

    deliverMock.mockResolvedValueOnce({
      processed: 1,
      failed: 0,
      throttled: 0,
      invalid: 0,
      results: [{ status: 'delivered', lastSendAt: new Date().toISOString() }],
    })

    const result = await flushQueuedPluginNotifications(createContext({
      PLUGIN_NOTIFICATION_QUEUE: store,
    }, true))

    expect(result).toMatchObject({ scanned: 5, transferred: 1, deleted: 4, failed: 0 })
    expect(deliverMock).toHaveBeenCalledTimes(1)
    expect(deliverMock.mock.calls[0]?.[1]).toEqual([expect.objectContaining({ eventName: 'valid' })])
    expect(store.values.has(emptyKey)).toBe(false)
    expect(store.values.has(corruptJsonKey)).toBe(false)
    expect(store.values.has(missingEventDataKey)).toBe(false)
    expect(store.values.has(validKey)).toBe(false)
    // Already-locked item and its pre-existing lock remain untouched.
    expect(store.values.has(lockedKey)).toBe(true)
    expect(store.values.has(lockedProcessingKey)).toBe(true)
  })

  it('releases already-acquired processing locks in finally when scan fails midway', async () => {
    const okKey = `${PLUGIN_NOTIFICATION_QUEUE_PREFIX}org:org-1:ok:hash`
    const failingKey = `${PLUGIN_NOTIFICATION_QUEUE_PREFIX}org:org-1:boom:hash`
    const baseStore = createStore({
      [okKey]: queueItem('ok'),
      [failingKey]: queueItem('boom'),
    })

    const store = {
      ...baseStore,
      async get(key: string) {
        if (key === failingKey) {
          await new Promise(resolve => setTimeout(resolve, 10))
          throw new Error('kv read exploded')
        }
        return baseStore.get(key)
      },
    }

    await expect(flushQueuedPluginNotifications(createContext({
      PLUGIN_NOTIFICATION_QUEUE: store,
    }, true))).rejects.toThrow('kv read exploded')

    expect(deliverMock).not.toHaveBeenCalled()
    expect(baseStore.values.has(okKey)).toBe(true)
    expect(baseStore.values.has('plugin:notif:processing:v1:org:org-1:ok:hash')).toBe(false)
  })

  it('throttles below_legacy_threshold and analytics_unavailable for 24h while already_claimed uses 7d', async () => {
    const belowKey = `${PLUGIN_NOTIFICATION_QUEUE_PREFIX}org_members:org-1:plugin%3Alegacy_channel_upgrade:hash-below`
    const unavailKey = `${PLUGIN_NOTIFICATION_QUEUE_PREFIX}org_members:org-1:plugin%3Alegacy_channel_upgrade:hash-unavail`
    const claimedKey = `${PLUGIN_NOTIFICATION_QUEUE_PREFIX}org_members:org-1:plugin%3Alegacy_channel_upgrade:hash-claimed`
    const store = createStore({
      [belowKey]: orgMembersQueueItem('plugin:legacy_channel_upgrade'),
      [unavailKey]: orgMembersQueueItem('plugin:legacy_channel_upgrade'),
      [claimedKey]: orgMembersQueueItem('plugin:legacy_channel_upgrade'),
    })
    deliverMock.mockResolvedValue({
      processed: 3,
      failed: 0,
      throttled: 0,
      invalid: 0,
      results: [
        { status: 'settled', reason: 'below_legacy_threshold' },
        { status: 'settled', reason: 'analytics_unavailable' },
        { status: 'settled', reason: 'already_claimed' },
      ],
    })

    const result = await flushQueuedPluginNotifications(createContext({
      PLUGIN_NOTIFICATION_QUEUE: store,
    }, true))

    expect(result).toMatchObject({ scanned: 3, transferred: 3, deleted: 3, failed: 0 })
    expect(store.values.has(belowKey)).toBe(false)
    expect(store.values.has(unavailKey)).toBe(false)
    expect(store.values.has(claimedKey)).toBe(false)
    expect(store.puts.find(({ key }) => key === buildPluginNotificationThrottleKey(belowKey))?.options?.expirationTtl).toBe(24 * 60 * 60)
    expect(store.puts.find(({ key }) => key === buildPluginNotificationThrottleKey(unavailKey))?.options?.expirationTtl).toBe(24 * 60 * 60)
    expect(store.puts.find(({ key }) => key === buildPluginNotificationThrottleKey(claimedKey))?.options?.expirationTtl).toBe(7 * 24 * 60 * 60)
  })

  it('uses distinct queue keys per app in the same org so a <70% app cannot suppress a >=70% app', async () => {
    const store = createStore({})
    const ctx = {
      env: { PLUGIN_NOTIFICATION_QUEUE: store },
      req: { url: 'https://plugin.eu.capgo.app/channel_self' },
      get: () => 'req-1',
    } as any

    await queueRuntimePluginOrgMembersNotification(ctx, {
      eventName: 'plugin:legacy_channel_upgrade',
      preferenceKey: 'channel_self_rejected',
      eventData: { app_id: 'com.example.low' },
      orgId: 'org-1',
      uniqId: 'legacy-channel-shutdown:2027-03-31:90d:com.example.low',
      cron: '0 0 * * *',
      audience: 'admins',
    })
    const lowKey = Array.from(store.values.keys()).find(key => key.startsWith(PLUGIN_NOTIFICATION_QUEUE_PREFIX))!
    // Simulate 24h suppression after the low-share app settled as below_legacy_threshold.
    await store.put(buildPluginNotificationThrottleKey(lowKey), new Date().toISOString(), { expirationTtl: 24 * 60 * 60 })

    await queueRuntimePluginOrgMembersNotification(ctx, {
      eventName: 'plugin:legacy_channel_upgrade',
      preferenceKey: 'channel_self_rejected',
      eventData: { app_id: 'com.example.high' },
      orgId: 'org-1',
      uniqId: 'legacy-channel-shutdown:2027-03-31:90d:com.example.high',
      cron: '0 0 * * *',
      audience: 'admins',
    })

    const queuedKeys = Array.from(store.values.keys()).filter(key => key.startsWith(PLUGIN_NOTIFICATION_QUEUE_PREFIX))
    expect(queuedKeys).toHaveLength(2)
    expect(new Set(queuedKeys).size).toBe(2)
  })
})
