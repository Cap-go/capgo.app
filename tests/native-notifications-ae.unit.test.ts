import { HTTPException } from 'hono/http-exception'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { lintAnalyticsEngineSql } from '../backend/functions/_backend/utils/analyticsEngineSqlLint.ts'
import {
  buildNotificationBadgeStateQuery,
  buildNotificationRegistryLookupQuery,
  buildNotificationStatsQuery,
  createNotificationDeliveryEventProof,
  createNotificationEventProof,
  createNotificationIdentityProof,
  enqueueNativeNotificationFanout,
  getAllNotificationBuckets,
  getNotificationBucket,
  getNotificationDeliveryEventId,
  getNotificationEventIndex,
  getNotificationIndex,
  normalizeNotificationTag,
  NOTIFICATION_STATS_EVENT_DEDUP_EXPR,
  shouldTrackNotificationPermissionChanged,
  tombstoneNotificationRegistrationCF,
  trackNotificationEventCF,
  trackNotificationRegistrationCF,
  verifyNotificationDeliveryEventProof,
  verifyNotificationEventProof,
  verifyNotificationIdentityProof,
} from '../backend/functions/_backend/utils/nativeNotifications'
import { toAnalyticsEngineIndex } from '../backend/functions/_backend/plugin_runtime/utils/analyticsEngineWrite.ts'
import { createConcurrencyLimiter, NATIVE_NOTIFICATION_SEND_CONCURRENCY, processNativeNotificationQueueBatch, processNativeNotificationQueueMessage } from '../backend/functions/_backend/utils/nativeNotificationSender'

const textEncoder = new TextEncoder()

function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  bytes.forEach((byte) => {
    binary += String.fromCodePoint(byte)
  })
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/g, '')
}

async function encryptToken(secret: string, token: string) {
  const digest = await crypto.subtle.digest('SHA-256', textEncoder.encode(secret))
  const key = await crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt'])
  const iv = new Uint8Array(12)
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, textEncoder.encode(token))
  return `v1:${toBase64Url(iv)}:${toBase64Url(new Uint8Array(encrypted))}`
}

function fcmDevice(encryptedToken: string) {
  return {
    device_key: 'device-key',
    recipient_key: 'aa-recipient',
    encrypted_token: encryptedToken,
    token_hash: 'hash',
    provider: 'fcm' as const,
    platform: 'android' as const,
    locale: '',
    timezone: '',
    app_version: '',
    plugin_version: '',
    tags: '',
    attributes: '',
    active: 1,
    badge: 0,
    permission: 2,
    consent: 1,
    updated_at: '',
  }
}

const fetchRequests = new Map<string, any[]>()
const analyticsRowsByApp = new Map<string, any[]>()

function installFetchMock() {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
    const url = String(_url)
    if (url.includes('/analytics_engine/sql')) {
      const query = String(init?.body || '')
      const appId = query.match(/index1 IN \('([^']+):[0-9a-f]{2}'/)?.[1] ?? ''
      return new Response(JSON.stringify({ data: analyticsRowsByApp.get(appId) ?? [] }), { status: 200 })
    }

    let requestBody: any = {}
    try {
      requestBody = JSON.parse(String(init?.body || '{}'))
    }
    catch {
      requestBody = {}
    }
    const token = typeof requestBody?.message?.token === 'string' ? requestBody.message.token : ''
    if (token) {
      const requests = fetchRequests.get(token) ?? []
      requests.push(requestBody)
      fetchRequests.set(token, requests)
    }

    if (token === 'push-token-invalid')
      return new Response(JSON.stringify({ error: { status: 'UNREGISTERED', message: 'Token is gone' } }), { status: 404 })
    if (token === 'push-token-invalid-payload') {
      return new Response(JSON.stringify({
        error: {
          status: 'INVALID_ARGUMENT',
          message: 'Invalid payload',
          details: [{
            '@type': 'type.googleapis.com/google.rpc.BadRequest',
            fieldViolations: [{ field: 'message.notification.title' }],
          }],
        },
      }), { status: 400 })
    }
    if (token === 'push-token-transient')
      return new Response(JSON.stringify({ error: { status: 'UNAVAILABLE', message: 'Try later' } }), { status: 503 })

    return new Response(JSON.stringify({ name: 'projects/demo/messages/1' }), { status: 200 })
  })
}

function requestsFor(token: string) {
  return fetchRequests.get(token) ?? []
}

describe('native notification AE registry', () => {
  it.concurrent('uses deterministic app bucket indexes and argMax latest-device lookup', () => {
    expect(getNotificationBucket('ff00')).toBe('ff')
    expect(getNotificationBucket('not-hex')).toBe('e0')
    expect(getAllNotificationBuckets()).toHaveLength(256)
    expect(getNotificationIndex('com.demo.app', '0a')).toBe('com.demo.app:0a')

    const query = buildNotificationRegistryLookupQuery({
      dataset: 'notification_registry',
      appId: 'com.demo.app',
      buckets: ['0a'],
      recipientKey: 'recipient-key',
      now: new Date('2026-05-06T00:00:00Z'),
    })

    expect(query).toContain('FROM notification_registry')
    expect(query).toContain("index1 IN ('com.demo.app:0a')")
    expect(query).toContain('argMax(blob3, timestamp) AS encrypted_token')
    expect(query).toContain('GROUP BY blob1')
    expect(query).toContain('active = 1')
    expect(query).toContain('consent = 1')
    expect(query).toContain("recipient_key = 'recipient-key'")
  })

  it.concurrent('searches every registry bucket for device-key-only lookups', () => {
    const query = buildNotificationRegistryLookupQuery({
      dataset: 'notification_registry',
      appId: 'com.demo.app',
      deviceKey: 'device-key',
      now: new Date('2026-05-06T00:00:00Z'),
    })

    const groupByIndex = query.indexOf('GROUP BY blob1')
    expect(query).toContain("index1 IN ('com.demo.app:00'")
    expect(query).toContain("'com.demo.app:ff'")
    expect(query.indexOf("blob1 = 'device-key'")).toBeGreaterThan(-1)
    expect(query.indexOf("blob1 = 'device-key'")).toBeLessThan(groupByIndex)
    expect(query.indexOf("device_key = 'device-key'")).toBeGreaterThan(groupByIndex)
  })

  it.concurrent('builds deterministic cursor pages for queue fanout lookups', () => {
    const query = buildNotificationRegistryLookupQuery({
      dataset: 'notification_registry',
      appId: 'com.demo.app',
      buckets: ['0a'],
      deviceKeyAfter: 'device-1',
      orderByDeviceKey: true,
      limit: 51,
      now: new Date('2026-05-06T00:00:00Z'),
    })

    expect(query).toContain("blob1 > 'device-1'")
    expect(query).toContain("device_key > 'device-1'")
    expect(query).toContain('ORDER BY device_key ASC')
    expect(query).toContain('LIMIT 51')
  })

  it.concurrent('uses registration tag normalization for registry lookup filters', () => {
    const query = buildNotificationRegistryLookupQuery({
      dataset: 'notification_registry',
      appId: 'com.demo.app',
      tag: 'Beta Users',
      now: new Date('2026-05-06T00:00:00Z'),
    })

    expect(normalizeNotificationTag('Beta Users')).toBe('beta_users')
    expect(query).toContain("position('|beta_users|' IN tags) > 0")
  })

  it.concurrent('builds notification event stats from AE only', () => {
    const query = buildNotificationStatsQuery({
      dataset: 'notification_events',
      appId: 'com.demo.app',
      campaignId: 'campaign-1',
      days: 7,
      now: new Date('2026-05-06T00:00:00Z'),
    })

    expect(query).toContain('FROM notification_events')
    expect(query).toContain("index1 = 'com.demo.app:campaign-1'")
    expect(query).toContain("blob2 = 'campaign-1'")
    expect(query).toContain(`COUNT(DISTINCT ${NOTIFICATION_STATS_EVENT_DEDUP_EXPR})`)
    expect(query).toContain("format('{}:{}:{}:{}', timestamp, blob1, blob3, blob4)")
    expect(query).not.toContain('concat(')
    expect(query).not.toContain('toString(')
    expect(lintAnalyticsEngineSql(query)).toEqual([])
    expect(query).toContain('GROUP BY blob1')
  })

  it.concurrent('builds org notification stats query across multiple app indexes', () => {
    const query = buildNotificationStatsQuery({
      dataset: 'notification_events',
      appIds: ['com.demo.app', 'com.demo.app2'],
      days: 7,
      now: new Date('2026-05-06T00:00:00Z'),
    })

    expect(query).toContain('FROM notification_events')
    expect(query).toContain("(index1 = 'com.demo.app' OR startsWith(index1, 'com.demo.app:'))")
    expect(query).toContain("(index1 = 'com.demo.app2' OR startsWith(index1, 'com.demo.app2:'))")
    expect(query).toContain("format('{}:{}:{}:{}', timestamp, blob1, blob3, blob4)")
    expect(query).not.toContain('concat(')
    expect(query).not.toContain('toString(')
    expect(lintAnalyticsEngineSql(query)).toEqual([])
    expect(query).toContain('GROUP BY blob1')
  })

  it.concurrent('rejects stats query without any app id', () => {
    expect(() => buildNotificationStatsQuery({ dataset: 'notification_events' })).toThrow()
  })

  it.concurrent('rejects campaign stats spanning multiple apps', () => {
    expect(() => buildNotificationStatsQuery({
      dataset: 'notification_events',
      appIds: ['com.demo.app', 'com.demo.app2'],
      campaignId: 'campaign-1',
    })).toThrow()
  })

  it.concurrent('falls back to 30 days when days is not finite', () => {
    const query = buildNotificationStatsQuery({
      dataset: 'notification_events',
      appId: 'com.demo.app',
      days: Number.NaN,
      now: new Date('2026-05-06T00:00:00Z'),
    })
    expect(query).toContain("timestamp >= toDateTime('2026-04-06")
  })

  it.concurrent('builds latest desired badge lookup from AE event rows', () => {
    const query = buildNotificationBadgeStateQuery({
      dataset: 'notification_events',
      appId: 'com.demo.app',
      recipientKey: 'recipient-key',
      deviceKey: 'device-key',
      now: new Date('2026-05-06T00:00:00Z'),
    })

    expect(query).toContain('FROM notification_events')
    expect(query).toContain("blob1 = 'badge_set'")
    expect(query).toContain("blob4 = 'device-key'")
    expect(query).toContain("blob5 = 'recipient-key'")
    expect(query).toContain('argMax(double1, timestamp) AS badge')
    expect(query).toContain('argMax(double2, timestamp) AS badge_revision')
  })

  it.concurrent('tracks permission_changed only when permission state changes or old plugins omit previous state', () => {
    expect(shouldTrackNotificationPermissionChanged(undefined, 'granted')).toBe(true)
    expect(shouldTrackNotificationPermissionChanged('prompt', 'granted')).toBe(true)
    expect(shouldTrackNotificationPermissionChanged('granted', 'granted')).toBe(false)
    expect(shouldTrackNotificationPermissionChanged('denied', 'denied')).toBe(false)
  })

  it.concurrent('rejects registration when the AE registry binding is missing', async () => {
    await expect(trackNotificationRegistrationCF({
      env: {},
      get: () => 'test-request',
    } as any, {
      appId: 'com.demo.app',
      externalId: 'user-1',
      nativeInstallId: 'install-1',
      pushToken: 'push-token',
      provider: 'fcm',
      platform: 'android',
    })).rejects.toThrow('Notification registry is not configured')
  })

  it('returns 503 when registry write fails for valid registration input', async () => {
    const previousHmacSecret = process.env.NOTIFICATIONS_HMAC_SECRET
    const previousTokenSecret = process.env.NOTIFICATIONS_TOKEN_SECRET
    process.env.NOTIFICATIONS_HMAC_SECRET = 'registry-hmac-secret'
    process.env.NOTIFICATIONS_TOKEN_SECRET = 'registry-write-secret-32-chars!!'
    const context = {
      env: {
        NOTIFICATION_REGISTRY: {
          writeDataPoint: () => {
            throw new Error('analytics engine unavailable')
          },
        },
      },
      get: () => 'test-request',
    } as any

    try {
      await expect(trackNotificationRegistrationCF(context, {
        appId: 'com.demo.app',
        externalId: 'user-1',
        nativeInstallId: 'install-1',
        pushToken: 'push-token',
        provider: 'fcm',
        platform: 'android',
      })).rejects.toSatisfy((error: unknown) => error instanceof HTTPException && error.status === 503)
    }
    finally {
      if (previousHmacSecret === undefined)
        delete process.env.NOTIFICATIONS_HMAC_SECRET
      else
        process.env.NOTIFICATIONS_HMAC_SECRET = previousHmacSecret
      if (previousTokenSecret === undefined)
        delete process.env.NOTIFICATIONS_TOKEN_SECRET
      else
        process.env.NOTIFICATIONS_TOKEN_SECRET = previousTokenSecret
    }
  })

  it('registers app ids over the Analytics Engine limit under a mapped bucket index', async () => {
    const previousHmacSecret = process.env.NOTIFICATIONS_HMAC_SECRET
    const previousTokenSecret = process.env.NOTIFICATIONS_TOKEN_SECRET
    process.env.NOTIFICATIONS_HMAC_SECRET = 'oversize-hmac-secret'
    process.env.NOTIFICATIONS_TOKEN_SECRET = 'oversize-app-id-secret-32chars!'
    const appId = `com.${'a'.repeat(90)}.app`
    const context = {
      env: {
        NOTIFICATION_REGISTRY: { writeDataPoint: vi.fn() },
      },
      get: () => 'test-request',
    } as any

    try {
      const identity = await trackNotificationRegistrationCF(context, {
        appId,
        externalId: 'user-1',
        nativeInstallId: 'install-1',
        pushToken: 'push-token',
        provider: 'fcm',
        platform: 'android',
      })
      const expectedIndex = toAnalyticsEngineIndex(`${appId}:${identity.bucket}`)
      expect(identity.index).toBe(expectedIndex)
      expect(textEncoder.encode(expectedIndex).length).toBeLessThanOrEqual(96)
      expect(context.env.NOTIFICATION_REGISTRY.writeDataPoint).toHaveBeenCalledOnce()
      expect(context.env.NOTIFICATION_REGISTRY.writeDataPoint.mock.calls[0][0].indexes).toEqual([expectedIndex])

      const query = buildNotificationRegistryLookupQuery({
        dataset: 'notification_registry',
        appId,
        recipientKey: identity.recipientKey,
        now: new Date('2026-05-06T00:00:00Z'),
      })
      expect(query).toContain(`index1 IN ('${expectedIndex}')`)
      expect(lintAnalyticsEngineSql(query)).toEqual([])
    }
    finally {
      if (previousHmacSecret === undefined)
        delete process.env.NOTIFICATIONS_HMAC_SECRET
      else
        process.env.NOTIFICATIONS_HMAC_SECRET = previousHmacSecret
      if (previousTokenSecret === undefined)
        delete process.env.NOTIFICATIONS_TOKEN_SECRET
      else
        process.env.NOTIFICATIONS_TOKEN_SECRET = previousTokenSecret
    }
  })

  it('tombstones app ids over the Analytics Engine limit under the mapped bucket index', () => {
    const appId = `com.${'a'.repeat(90)}.app`
    const context = {
      env: {
        NOTIFICATION_REGISTRY: { writeDataPoint: vi.fn() },
      },
      get: () => 'test-request',
    } as any

    expect(() => tombstoneNotificationRegistrationCF(context, {
      appId,
      recipientKey: 'old-recipient',
      deviceKey: 'old-device',
      provider: 'fcm',
      platform: 'android',
    })).not.toThrow()
    expect(context.env.NOTIFICATION_REGISTRY.writeDataPoint).toHaveBeenCalledOnce()
    expect(context.env.NOTIFICATION_REGISTRY.writeDataPoint.mock.calls[0][0].indexes).toEqual([
      toAnalyticsEngineIndex(`${appId}:${getNotificationBucket('old-recipient')}`),
    ])
  })

  it('returns 503 when identity-switch tombstone write fails', () => {
    const registryWrites: string[] = []
    const context = {
      env: {
        NOTIFICATION_REGISTRY: {
          writeDataPoint: (row: { blobs: string[] }) => {
            registryWrites.push(row.blobs[2] === '' ? 'tombstone' : 'register')
            throw new Error('analytics engine unavailable')
          },
        },
      },
      get: () => 'test-request',
    } as any

    let thrown: unknown
    try {
      tombstoneNotificationRegistrationCF(context, {
        appId: 'com.demo.app',
        recipientKey: 'old-recipient',
        deviceKey: 'old-device',
        provider: 'fcm',
        platform: 'android',
      })
    }
    catch (error) {
      thrown = error
    }
    expect(thrown).toSatisfy((error: unknown) => error instanceof HTTPException && error.status === 503)
    expect(registryWrites).toEqual(['tombstone'])
  })

  it('records notification events for app ids over the analytics byte budget under the mapped app index', async () => {
    const appId = `com.${'a'.repeat(90)}.app`
    const context = {
      env: {
        NOTIFICATION_EVENTS: { writeDataPoint: vi.fn() },
      },
      get: () => 'test-request',
    } as any

    await expect(trackNotificationEventCF(context, {
      appId,
      event: 'permission_changed',
      recipientKey: 'recipient-key',
      deviceKey: 'device-key',
      platform: 'android',
    })).resolves.toBeUndefined()
    expect(context.env.NOTIFICATION_EVENTS.writeDataPoint).toHaveBeenCalledOnce()
    expect(context.env.NOTIFICATION_EVENTS.writeDataPoint.mock.calls[0][0].indexes).toEqual([toAnalyticsEngineIndex(appId)])
  })

  it('returns 503 when notification event write fails', async () => {
    const context = {
      env: {
        NOTIFICATION_EVENTS: {
          writeDataPoint: () => {
            throw new Error('analytics engine unavailable')
          },
        },
      },
      get: () => 'test-request',
    } as any

    await expect(trackNotificationEventCF(context, {
      appId: 'com.demo.app',
      event: 'permission_changed',
      recipientKey: 'recipient-key',
      deviceKey: 'device-key',
      platform: 'android',
    })).rejects.toSatisfy((error: unknown) => error instanceof HTTPException && error.status === 503)
  })

  it.concurrent('keeps the cut campaign index for app ids that fit the index limit', () => {
    const appId = 'com.demo.app'
    const campaignId = 'campaign-'.concat('b'.repeat(120))
    const expectedIndex = `${appId}:${campaignId}`.slice(0, 96)
    const query = buildNotificationStatsQuery({
      dataset: 'notification_events',
      appId,
      campaignId,
      days: 7,
      now: new Date('2026-05-06T00:00:00Z'),
    })

    expect(getNotificationEventIndex(appId, campaignId)).toBe(expectedIndex)
    expect(query).toContain(`index1 = '${expectedIndex}'`)
    expect(query).toContain(`blob2 = '${campaignId}'`)
  })

  it.concurrent('indexes long app id events under the mapped app index, campaign or not', () => {
    const appId = 'com.demo.'.concat('a'.repeat(120))
    const campaignId = 'campaign-'.concat('b'.repeat(120))
    const appIndex = toAnalyticsEngineIndex(appId)
    expect(appIndex).not.toBe(appId)
    expect(getNotificationEventIndex(appId)).toBe(appIndex)
    expect(getNotificationEventIndex(appId, campaignId)).toBe(appIndex)

    const campaignQuery = buildNotificationStatsQuery({
      dataset: 'notification_events',
      appId,
      campaignId,
      days: 7,
      now: new Date('2026-05-06T00:00:00Z'),
    })
    expect(campaignQuery).toContain(`index1 = '${appIndex}'`)
    expect(campaignQuery).toContain(`blob2 = '${campaignId}'`)

    const appQuery = buildNotificationStatsQuery({
      dataset: 'notification_events',
      appId,
      days: 7,
      now: new Date('2026-05-06T00:00:00Z'),
    })
    expect(appQuery).toContain(`index1 = '${appIndex}'`)
    expect(appQuery).not.toContain(appId)
  })

  it.concurrent('keeps device events out of campaign-scoped stats', async () => {
    const rows: any[] = []
    const context = {
      env: {
        NOTIFICATION_EVENTS: {
          writeDataPoint: (row: any) => rows.push(row),
        },
      },
    } as any

    await trackNotificationEventCF(context, {
      appId: 'com.demo.app',
      event: 'permission_changed',
      campaignId: 'campaign-spoof',
      notificationId: 'notification-spoof',
      recipientKey: 'recipient-key',
      deviceKey: 'device-key',
      platform: 'android',
    })

    expect(rows).toHaveLength(1)
    expect(rows[0].indexes).toEqual(['com.demo.app'])
    expect(rows[0].blobs[1]).toBe('')
    expect(rows[0].blobs[2]).toBe('')
  })

  it.concurrent('verifies server-minted identity and event proofs', async () => {
    const previousSecret = process.env.NOTIFICATIONS_HMAC_SECRET
    process.env.NOTIFICATIONS_HMAC_SECRET = 'secret'
    try {
      const context = {} as any
      const identityProof = await createNotificationIdentityProof(context, 'com.demo.app', 'user-1')
      const eventProof = await createNotificationEventProof(context, 'com.demo.app', 'recipient-key', 'device-key')
      const deliveryProof = await createNotificationDeliveryEventProof(context, {
        appId: 'com.demo.app',
        recipientKey: 'recipient-key',
        deviceKey: 'device-key',
        campaignId: 'campaign-1',
        notificationId: 'notification-1',
        event: 'received',
      })

      expect(await verifyNotificationIdentityProof(context, 'com.demo.app', 'user-1', identityProof)).toBe(true)
      expect(await verifyNotificationIdentityProof(context, 'com.demo.app', 'user-2', identityProof)).toBe(false)
      expect(await verifyNotificationEventProof(context, 'com.demo.app', 'recipient-key', 'device-key', eventProof)).toBe(true)
      expect(await verifyNotificationEventProof(context, 'com.demo.app', 'recipient-key', 'other-device', eventProof)).toBe(false)
      expect(await verifyNotificationDeliveryEventProof(context, {
        appId: 'com.demo.app',
        recipientKey: 'recipient-key',
        deviceKey: 'device-key',
        campaignId: 'campaign-1',
        notificationId: 'notification-1',
        event: 'received',
        proof: deliveryProof,
      })).toBe(true)
      expect(await verifyNotificationDeliveryEventProof(context, {
        appId: 'com.demo.app',
        recipientKey: 'recipient-key',
        deviceKey: 'device-key',
        campaignId: 'campaign-2',
        notificationId: 'notification-1',
        event: 'received',
        proof: deliveryProof,
      })).toBe(false)
      expect(await verifyNotificationDeliveryEventProof(context, {
        appId: 'com.demo.app',
        recipientKey: 'recipient-key',
        deviceKey: 'device-key',
        campaignId: 'campaign-1',
        notificationId: 'notification-1',
        event: 'opened',
        proof: deliveryProof,
      })).toBe(false)
      expect(getNotificationDeliveryEventId({
        appId: 'com.demo.app',
        event: 'received',
        campaignId: 'campaign-1',
        notificationId: 'notification-1',
        deviceKey: 'device-key',
      })).toBe('received:com.demo.app:campaign-1:notification-1:device-key')
    }
    finally {
      if (previousSecret === undefined)
        delete process.env.NOTIFICATIONS_HMAC_SECRET
      else
        process.env.NOTIFICATIONS_HMAC_SECRET = previousSecret
    }
  })

  it.concurrent('keeps limited fanout in one queue job so the limit stays global', async () => {
    const messages: any[] = []
    const queued = await enqueueNativeNotificationFanout({
      env: {
        NOTIFICATION_QUEUE: {
          send: (message: any) => {
            messages.push(message)
            return Promise.resolve()
          },
        },
      },
    } as any, {
      kind: 'send',
      appId: 'com.demo.app',
      campaignId: 'campaign-limit',
      payload: {},
      target: { broadcast: true },
      limit: 1,
    }, ['00', '01'])

    expect(queued).toBe(true)
    expect(messages).toHaveLength(1)
    expect(messages[0].buckets).toEqual(['00', '01'])
    expect(messages[0].devices).toBeUndefined()
  })
})
describe('native notification queue sender', () => {
  beforeEach(() => {
    fetchRequests.clear()
    analyticsRowsByApp.clear()
    installFetchMock()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    fetchRequests.clear()
    analyticsRowsByApp.clear()
  })

  it('resolves bucket fanout devices from AE inside the worker', async () => {
    const token = 'push-token-ae'
    const encryptedToken = await encryptToken('secret', token)
    const device = {
      ...fcmDevice(encryptedToken),
      recipient_key: 'bb-recipient',
    }
    analyticsRowsByApp.set('com.demo.ae', [device])
    const events: any[] = []

    const result = await processNativeNotificationQueueMessage({
      kind: 'send',
      appId: 'com.demo.ae',
      campaignId: 'campaign-ae',
      payload: { title: 'Hello', body: 'AE' },
      target: { recipientKey: 'bb-recipient' },
      buckets: ['bb'],
      providerConfigs: [{
        provider: 'fcm',
        status: 'configured',
        secretRef: 'FCM_SECRET',
        config: { projectId: 'demo-project' },
      }],
    }, {
      API_SECRET: 'secret',
      CF_ANALYTICS_TOKEN: 'cf-token',
      CF_ACCOUNT_ANALYTICS_ID: 'cf-account',
      FCM_SECRET: JSON.stringify({ access_token: 'token', project_id: 'demo-project' }),
      NOTIFICATION_EVENTS: { writeDataPoint: (point: any) => events.push(point) },
    })

    expect(result.retryDevices).toHaveLength(0)
    expect(result.remainingDevices).toHaveLength(0)
    expect(requestsFor(token)).toHaveLength(1)
    expect(events.some(point => point.blobs[0] === 'queued')).toBe(true)
    expect(events.some(point => point.blobs[0] === 'sent')).toBe(true)
  })

  it('returns a small AE cursor continuation instead of queueing remaining device rows', async () => {
    const firstToken = 'push-token-ae-page-1'
    const secondToken = 'push-token-ae-page-2'
    const firstDevice = {
      ...fcmDevice(await encryptToken('secret', firstToken)),
      device_key: 'device-1',
    }
    const secondDevice = {
      ...fcmDevice(await encryptToken('secret', secondToken)),
      device_key: 'device-2',
    }
    analyticsRowsByApp.set('com.demo.page', [firstDevice, secondDevice])

    const result = await processNativeNotificationQueueMessage({
      kind: 'send',
      appId: 'com.demo.page',
      campaignId: 'campaign-page',
      payload: { title: 'Hello' },
      target: { broadcast: true },
      buckets: ['aa'],
      sendBatchSize: 1,
      providerConfigs: [{
        provider: 'fcm',
        status: 'configured',
        secretRef: 'FCM_SECRET',
        config: { projectId: 'demo-project' },
      }],
    }, {
      API_SECRET: 'secret',
      CF_ANALYTICS_TOKEN: 'cf-token',
      CF_ACCOUNT_ANALYTICS_ID: 'cf-account',
      FCM_SECRET: JSON.stringify({ access_token: 'token', project_id: 'demo-project' }),
      NOTIFICATION_EVENTS: { writeDataPoint: () => undefined },
    })

    expect(requestsFor(firstToken)).toHaveLength(1)
    expect(requestsFor(secondToken)).toHaveLength(0)
    expect(result.remainingDevices).toHaveLength(0)
    expect(result.continuationMessage?.registryCursorDeviceKey).toBe('device-1')
    expect(result.continuationMessage?.devices).toBeUndefined()
  })

  it('builds silent update-check payloads for Capgo updater', async () => {
    const token = 'push-token-update'
    const encryptedToken = await encryptToken('secret', token)
    const result = await processNativeNotificationQueueMessage({
      kind: 'update_check',
      appId: 'com.demo.app',
      campaignId: 'campaign-update',
      payload: { silent: true, background: true, installMode: 'next', data: {} },
      providerConfigs: [{
        provider: 'fcm',
        status: 'configured',
        secretRef: 'FCM_SECRET',
        config: { projectId: 'demo-project' },
      }],
      devices: [fcmDevice(encryptedToken)],
    }, {
      API_SECRET: 'secret',
      FCM_SECRET: JSON.stringify({ access_token: 'token', project_id: 'demo-project' }),
      NOTIFICATION_EVENTS: { writeDataPoint: () => undefined },
    })

    expect(result.retryDevices).toHaveLength(0)
    expect(result.remainingDevices).toHaveLength(0)
    const requests = requestsFor(token)
    expect(requests[0].message.notification).toBeUndefined()
    expect(requests[0].message.data.capgoAction).toBe('update_check')
    expect(requests[0].message.data.capgoCampaignId).toBe('campaign-update')
    expect(requests[0].message.data.capgoNotificationId).toEqual(expect.any(String))
    expect(requests[0].message.data.capgoReceivedEventProof).toEqual(expect.any(String))
    expect(requests[0].message.data.capgoOpenedEventProof).toEqual(expect.any(String))
    expect(requests[0].message.data.capgoBackgroundStartedEventProof).toEqual(expect.any(String))
    expect(requests[0].message.data.capgoBackgroundFinishedEventProof).toEqual(expect.any(String))
    expect(requests[0].message.data.capgoUpdateInstallMode).toBe('next')
    expect(requests[0].message.android.priority).toBe('high')
    expect(requests[0].message.apns.payload.aps['content-available']).toBe(1)
  })

  it('tombstones invalid FCM tokens in AE without a DB write', async () => {
    const events: any[] = []
    const registry: any[] = []

    const encryptedToken = await encryptToken('secret', 'push-token-invalid')
    const result = await processNativeNotificationQueueMessage({
      kind: 'send',
      appId: 'com.demo.app',
      campaignId: 'campaign-1',
      payload: { title: 'Hello', body: 'World' },
      providerConfigs: [{
        provider: 'fcm',
        status: 'configured',
        secretRef: 'FCM_SECRET',
        config: { projectId: 'demo-project' },
      }],
      devices: [fcmDevice(encryptedToken)],
    }, {
      API_SECRET: 'secret',
      FCM_SECRET: JSON.stringify({ access_token: 'token', project_id: 'demo-project' }),
      NOTIFICATION_EVENTS: { writeDataPoint: (point: any) => events.push(point) },
      NOTIFICATION_REGISTRY: { writeDataPoint: (point: any) => registry.push(point) },
    })

    expect(result.retryDevices).toHaveLength(0)
    expect(result.remainingDevices).toHaveLength(0)
    expect(events.some(point => point.blobs[0] === 'failed')).toBe(true)
    expect(registry).toHaveLength(1)
    expect(registry[0].doubles[0]).toBe(0)
    expect(registry[0].indexes[0]).toBe('com.demo.app:aa')
  })

  it('does not tombstone non-token FCM invalid argument errors', async () => {
    const registry: any[] = []

    const encryptedToken = await encryptToken('secret', 'push-token-invalid-payload')
    const result = await processNativeNotificationQueueMessage({
      kind: 'send',
      appId: 'com.demo.app',
      campaignId: 'campaign-1',
      payload: { title: 'Hello', body: 'World' },
      providerConfigs: [{
        provider: 'fcm',
        status: 'configured',
        secretRef: 'FCM_SECRET',
        config: { projectId: 'demo-project' },
      }],
      devices: [fcmDevice(encryptedToken)],
    }, {
      API_SECRET: 'secret',
      FCM_SECRET: JSON.stringify({ access_token: 'token', project_id: 'demo-project' }),
      NOTIFICATION_EVENTS: { writeDataPoint: () => undefined },
      NOTIFICATION_REGISTRY: { writeDataPoint: (point: any) => registry.push(point) },
    })

    expect(result.retryDevices).toHaveLength(0)
    expect(result.remainingDevices).toHaveLength(0)
    expect(registry).toHaveLength(0)
  })

  it('does not retry permanent or exhausted notification send failures', async () => {
    const encryptedToken = await encryptToken('wrong-secret', 'push-token-permanent')
    const permanentResult = await processNativeNotificationQueueMessage({
      kind: 'send',
      appId: 'com.demo.app',
      campaignId: 'campaign-1',
      payload: { title: 'Hello', body: 'World' },
      providerConfigs: [{
        provider: 'fcm',
        status: 'configured',
        secretRef: 'FCM_SECRET',
        config: { projectId: 'demo-project' },
      }],
      devices: [fcmDevice(encryptedToken)],
    }, {
      API_SECRET: 'secret',
      FCM_SECRET: JSON.stringify({ access_token: 'token', project_id: 'demo-project' }),
      NOTIFICATION_EVENTS: { writeDataPoint: () => undefined },
    })

    const exhaustedResult = await processNativeNotificationQueueMessage({
      kind: 'send',
      appId: 'com.demo.app',
      campaignId: 'campaign-1',
      attempt: 3,
      payload: { title: 'Hello', body: 'World' },
      providerConfigs: [{
        provider: 'fcm',
        status: 'configured',
        secretRef: 'FCM_SECRET',
        config: { projectId: 'demo-project' },
      }],
      devices: [await encryptToken('secret', 'push-token-transient').then(fcmDevice)],
    }, {
      API_SECRET: 'secret',
      FCM_SECRET: JSON.stringify({ access_token: 'token', project_id: 'demo-project' }),
      NOTIFICATION_EVENTS: { writeDataPoint: () => undefined },
    })

    expect(permanentResult.retryDevices).toHaveLength(0)
    expect(permanentResult.remainingDevices).toHaveLength(0)
    expect(exhaustedResult.retryDevices).toHaveLength(0)
    expect(exhaustedResult.remainingDevices).toHaveLength(0)
  })

  it('writes desired badge state before sending badge notifications', async () => {
    const events: any[] = []
    const encryptedToken = await encryptToken('secret', 'push-token-badge')
    const result = await processNativeNotificationQueueMessage({
      kind: 'badge',
      appId: 'com.demo.app',
      campaignId: 'campaign-badge',
      payload: {},
      badge: 7,
      badgeRevision: 12345,
      providerConfigs: [{
        provider: 'fcm',
        status: 'configured',
        secretRef: 'FCM_SECRET',
        config: { projectId: 'demo-project' },
      }],
      devices: [fcmDevice(encryptedToken)],
    }, {
      API_SECRET: 'secret',
      FCM_SECRET: JSON.stringify({ access_token: 'token', project_id: 'demo-project' }),
      NOTIFICATION_EVENTS: { writeDataPoint: (point: any) => events.push(point) },
    })

    expect(result.retryDevices).toHaveLength(0)
    expect(events.some(point => point.blobs[0] === 'badge_set' && point.doubles[0] === 7 && point.doubles[1] === 12345)).toBe(true)
    const request = requestsFor('push-token-badge')[0]
    expect(request.message.data.capgoBadge).toBe('7')
    expect(request.message.data.capgoBadgeRevision).toBe('12345')
  })

  it('processes notification sends in bounded chunks and exposes remaining devices', async () => {
    const firstToken = 'push-token-batch-1'
    const secondToken = 'push-token-batch-2'
    const result = await processNativeNotificationQueueMessage({
      kind: 'send',
      appId: 'com.demo.app',
      campaignId: 'campaign-batch',
      payload: { title: 'Batch' },
      sendBatchSize: 1,
      providerConfigs: [{
        provider: 'fcm',
        status: 'configured',
        secretRef: 'FCM_SECRET',
        config: { projectId: 'demo-project' },
      }],
      devices: [
        fcmDevice(await encryptToken('secret', firstToken)),
        fcmDevice(await encryptToken('secret', secondToken)),
      ],
    }, {
      API_SECRET: 'secret',
      FCM_SECRET: JSON.stringify({ access_token: 'token', project_id: 'demo-project' }),
      NOTIFICATION_EVENTS: { writeDataPoint: () => undefined },
    })

    expect(requestsFor(firstToken)).toHaveLength(1)
    expect(requestsFor(secondToken)).toHaveLength(0)
    expect(result.retryDevices).toHaveLength(0)
    expect(result.remainingDevices).toHaveLength(1)
  })

  it('retries the original queue message when continuation enqueue fails after sending the current page', async () => {
    const firstToken = 'push-token-continuation-1'
    const secondToken = 'push-token-continuation-2'
    const ack = vi.fn()
    const retry = vi.fn()
    const queueSend = vi.fn().mockRejectedValue(new Error('queue unavailable'))

    await processNativeNotificationQueueBatch({
      messages: [{
        body: {
          kind: 'send',
          appId: 'com.demo.app',
          campaignId: 'campaign-continuation',
          payload: { title: 'Batch' },
          sendBatchSize: 1,
          providerConfigs: [{
            provider: 'fcm',
            status: 'configured',
            secretRef: 'FCM_SECRET',
            config: { projectId: 'demo-project' },
          }],
          devices: [
            fcmDevice(await encryptToken('secret', firstToken)),
            fcmDevice(await encryptToken('secret', secondToken)),
          ],
        },
        ack,
        retry,
      }],
    } as any, {
      API_SECRET: 'secret',
      FCM_SECRET: JSON.stringify({ access_token: 'token', project_id: 'demo-project' }),
      NOTIFICATION_EVENTS: { writeDataPoint: () => undefined },
      NOTIFICATION_QUEUE: { send: queueSend },
    })

    expect(queueSend).toHaveBeenCalledTimes(1)
    expect(requestsFor(firstToken)).toHaveLength(1)
    expect(requestsFor(secondToken)).toHaveLength(0)
    expect(ack).not.toHaveBeenCalled()
    expect(retry).toHaveBeenCalledWith({ delaySeconds: 30 })
  })

  it('sends devices concurrently up to the configured concurrency cap instead of sequentially', async () => {
    const devices = await Promise.all(Array.from({ length: 18 }, async (_, index) => ({
      ...fcmDevice(await encryptToken('secret', `push-token-concurrent-${index}`)),
      device_key: `device-concurrent-${index}`,
    })))

    let inFlight = 0
    let maxInFlight = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise(resolve => setTimeout(resolve, 15))
      inFlight -= 1
      return new Response(JSON.stringify({ name: 'projects/demo/messages/ok' }), { status: 200 })
    })

    const result = await processNativeNotificationQueueMessage({
      kind: 'send',
      appId: 'com.demo.concurrent',
      campaignId: 'campaign-concurrent',
      payload: { title: 'Concurrent' },
      providerConfigs: [{
        provider: 'fcm',
        status: 'configured',
        secretRef: 'FCM_SECRET',
        config: { projectId: 'demo-project' },
      }],
      devices,
    }, {
      API_SECRET: 'secret',
      FCM_SECRET: JSON.stringify({ access_token: 'token', project_id: 'demo-project' }),
      NOTIFICATION_EVENTS: { writeDataPoint: () => undefined },
    })

    expect(result.retryDevices).toHaveLength(0)
    expect(maxInFlight).toBe(NATIVE_NOTIFICATION_SEND_CONCURRENCY)

    // Verify NOTIFICATION_SEND_CONCURRENCY env override is respected.
    maxInFlight = 0
    await processNativeNotificationQueueMessage({
      kind: 'send',
      appId: 'com.demo.concurrent',
      campaignId: 'campaign-concurrent-override',
      payload: { title: 'Concurrent Override' },
      providerConfigs: [{
        provider: 'fcm',
        status: 'configured',
        secretRef: 'FCM_SECRET',
        config: { projectId: 'demo-project' },
      }],
      devices: devices.slice(0, 9),
    }, {
      API_SECRET: 'secret',
      NOTIFICATION_SEND_CONCURRENCY: '3',
      FCM_SECRET: JSON.stringify({ access_token: 'token', project_id: 'demo-project' }),
      NOTIFICATION_EVENTS: { writeDataPoint: () => undefined },
    })

    expect(maxInFlight).toBe(3)
  })

  it('caches decrypted provider secrets and AES/HMAC CryptoKeys once per batch', async () => {
    const secret = 'batch-cache-secret'
    const encryptedProviderSecret = await encryptToken(
      secret,
      JSON.stringify({ access_token: 'cached-fcm-token', project_id: 'demo-project' }),
    )
    const devices = await Promise.all(Array.from({ length: 20 }, async (_, index) => ({
      ...fcmDevice(await encryptToken(secret, `push-token-cache-${index}`)),
      device_key: `device-cache-${index}`,
    })))

    const importKeySpy = vi.spyOn(crypto.subtle, 'importKey')
    const decryptSpy = vi.spyOn(crypto.subtle, 'decrypt')

    const result = await processNativeNotificationQueueMessage({
      kind: 'send',
      appId: 'com.demo.cache',
      campaignId: 'campaign-cache',
      payload: { title: 'Cached Crypto' },
      providerConfigs: [{
        provider: 'fcm',
        status: 'configured',
        secretCiphertext: encryptedProviderSecret,
        config: { projectId: 'demo-project' },
      }],
      devices,
    }, {
      API_SECRET: secret,
      NOTIFICATION_EVENTS: { writeDataPoint: () => undefined },
    })

    expect(result.retryDevices).toHaveLength(0)
    const importedAlgorithms = importKeySpy.mock.calls.map(call =>
      typeof call[2] === 'string' ? call[2] : (call[2] as { name?: string })?.name,
    )
    expect(importedAlgorithms.filter(name => name === 'AES-GCM')).toHaveLength(1)
    expect(importedAlgorithms.filter(name => name === 'HMAC')).toHaveLength(1)
    // 20 device tokens + 1 provider secret decryption (cached across all 20 sends).
    expect(decryptSpy).toHaveBeenCalledTimes(21)

    // Verify cached HMAC key produces valid proofs matching verifyNotificationDeliveryEventProof.
    const sampleRequest = requestsFor('push-token-cache-0')[0]
    expect(sampleRequest).toBeDefined()
    const previousSecret = process.env.NOTIFICATIONS_HMAC_SECRET
    process.env.NOTIFICATIONS_HMAC_SECRET = secret
    try {
      expect(await verifyNotificationDeliveryEventProof({} as any, {
        appId: 'com.demo.cache',
        recipientKey: 'aa-recipient',
        deviceKey: 'device-cache-0',
        campaignId: 'campaign-cache',
        notificationId: sampleRequest.message.data.capgoNotificationId,
        event: 'received',
        proof: sampleRequest.message.data.capgoReceivedEventProof,
      })).toBe(true)
    }
    finally {
      if (previousSecret === undefined)
        delete process.env.NOTIFICATIONS_HMAC_SECRET
      else
        process.env.NOTIFICATIONS_HMAC_SECRET = previousSecret
    }
  })

  it('shares credential cache and caps total concurrency across queue batch messages', async () => {
    const secret = 'batch-shared-secret'
    const encryptedProviderSecret = await encryptToken(
      secret,
      JSON.stringify({ access_token: 'shared-batch-token', project_id: 'demo-project' }),
    )
    const makeDevices = (prefix: string) => Promise.all(Array.from({ length: 6 }, async (_, index) => ({
      ...fcmDevice(await encryptToken(secret, `push-token-${prefix}-${index}`)),
      device_key: `device-${prefix}-${index}`,
    })))
    const [batchDevicesA, batchDevicesB] = await Promise.all([makeDevices('a'), makeDevices('b')])

    let inFlight = 0
    let maxInFlight = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise(resolve => setTimeout(resolve, 15))
      inFlight -= 1
      return new Response(JSON.stringify({ name: 'projects/demo/messages/ok' }), { status: 200 })
    })

    const importKeySpy = vi.spyOn(crypto.subtle, 'importKey')
    const decryptSpy = vi.spyOn(crypto.subtle, 'decrypt')
    const ackA = vi.fn()
    const ackB = vi.fn()

    await processNativeNotificationQueueBatch({
      messages: [
        {
          body: {
            kind: 'send',
            appId: 'com.demo.shared',
            campaignId: 'campaign-shared',
            payload: { title: 'Batch A' },
            providerConfigs: [{
              provider: 'fcm',
              status: 'configured',
              secretCiphertext: encryptedProviderSecret,
              config: { projectId: 'demo-project' },
            }],
            devices: batchDevicesA,
          },
          ack: ackA,
          retry: vi.fn(),
        },
        {
          body: {
            kind: 'send',
            appId: 'com.demo.shared',
            campaignId: 'campaign-shared',
            payload: { title: 'Batch B' },
            providerConfigs: [{
              provider: 'fcm',
              status: 'configured',
              secretCiphertext: encryptedProviderSecret,
              config: { projectId: 'demo-project' },
            }],
            devices: batchDevicesB,
          },
          ack: ackB,
          retry: vi.fn(),
        },
      ],
    } as any, {
      API_SECRET: secret,
      NOTIFICATION_SEND_CONCURRENCY: '4',
      NOTIFICATION_EVENTS: { writeDataPoint: () => undefined },
    })

    expect(ackA).toHaveBeenCalledOnce()
    expect(ackB).toHaveBeenCalledOnce()
    expect(maxInFlight).toBe(4)
    expect(importKeySpy).toHaveBeenCalledTimes(2) // 1 AES-GCM + 1 HMAC across both messages
    expect(decryptSpy).toHaveBeenCalledTimes(13) // 12 device tokens + 1 shared provider secret
  })

  it('preserves exact mixed success, retry, tombstone, and error outcomes under concurrency', async () => {
    const events: any[] = []
    const registry: any[] = []
    const devices = [
      { ...fcmDevice(await encryptToken('secret', 'push-token-transient-slow')), device_key: 'device-retry-1' },
      { ...fcmDevice(await encryptToken('secret', 'push-token-ok-1')), device_key: 'device-ok-1' },
      { ...fcmDevice(await encryptToken('secret', 'push-token-invalid')), device_key: 'device-invalid' },
      { ...fcmDevice(await encryptToken('secret', 'push-token-transient-fast')), device_key: 'device-retry-2' },
      { ...fcmDevice(await encryptToken('wrong-secret', 'push-token-bad-cipher')), device_key: 'device-bad-cipher' },
      { ...fcmDevice(await encryptToken('secret', 'push-token-invalid-payload')), device_key: 'device-bad-payload' },
      { ...fcmDevice(await encryptToken('secret', 'push-token-ok-2')), device_key: 'device-ok-2' },
    ]

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const requestBody = JSON.parse(String(init?.body || '{}')) as { message?: { token?: string } }
      const token = requestBody.message?.token ?? ''
      if (token === 'push-token-transient-slow') {
        await new Promise(resolve => setTimeout(resolve, 25))
        return new Response(JSON.stringify({ error: { status: 'UNAVAILABLE' } }), { status: 503 })
      }
      if (token === 'push-token-transient-fast') {
        await new Promise(resolve => setTimeout(resolve, 5))
        return new Response(JSON.stringify({ error: { status: 'UNAVAILABLE' } }), { status: 503 })
      }
      if (token === 'push-token-invalid')
        return new Response(JSON.stringify({ error: { status: 'UNREGISTERED' } }), { status: 404 })
      if (token === 'push-token-invalid-payload') {
        return new Response(JSON.stringify({
          error: {
            status: 'INVALID_ARGUMENT',
            details: [{ fieldViolations: [{ field: 'message.notification.title' }] }],
          },
        }), { status: 400 })
      }
      return new Response(JSON.stringify({ name: 'projects/demo/messages/ok' }), { status: 200 })
    })

    const result = await processNativeNotificationQueueMessage({
      kind: 'send',
      appId: 'com.demo.mixed',
      campaignId: 'campaign-mixed',
      payload: { title: 'Mixed Outcomes' },
      providerConfigs: [{
        provider: 'fcm',
        status: 'configured',
        secretRef: 'FCM_SECRET',
        config: { projectId: 'demo-project' },
      }],
      devices,
    }, {
      API_SECRET: 'secret',
      FCM_SECRET: JSON.stringify({ access_token: 'token', project_id: 'demo-project' }),
      NOTIFICATION_EVENTS: { writeDataPoint: (point: any) => events.push(point) },
      NOTIFICATION_REGISTRY: { writeDataPoint: (point: any) => registry.push(point) },
    })

    // Deterministic input ordering preserved even though device-retry-2 finished before device-retry-1.
    expect(result.retryDevices.map(device => device.device_key)).toEqual(['device-retry-1', 'device-retry-2'])
    expect(result.remainingDevices).toHaveLength(0)

    const countEvents = (name: string) => events.filter(point => point.blobs[0] === name).length
    expect(countEvents('queued')).toBe(7)
    expect(countEvents('sent')).toBe(2)
    expect(countEvents('provider_accepted')).toBe(2)
    expect(countEvents('failed')).toBe(5)

    // Only the UNREGISTERED device is tombstoned.
    expect(registry).toHaveLength(1)
    expect(registry[0].blobs[0]).toBe('device-invalid')
    expect(registry[0].doubles[0]).toBe(0)
  })

  it('caches permanent FCM OAuth 400 failures and caps transient 503 token re-exchanges', async () => {
    const keyPair = await crypto.subtle.generateKey(
      { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
      true,
      ['sign', 'verify'],
    )
    const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', keyPair.privateKey))
    let binary = ''
    for (const byte of pkcs8)
      binary += String.fromCodePoint(byte)
    const privateKeyPem = `-----BEGIN PRIVATE KEY-----\n${btoa(binary)}\n-----END PRIVATE KEY-----`
    const serviceAccountSecret = JSON.stringify({
      client_email: 'fcm@demo.iam.gserviceaccount.com',
      private_key: privateKeyPem,
      project_id: 'demo-project',
    })
    const devices = await Promise.all(Array.from({ length: 18 }, async (_, index) => ({
      ...fcmDevice(await encryptToken('secret', `push-token-oauth-${index}`)),
      device_key: `device-oauth-${index}`,
    })))

    // Permanent 400 invalid_grant must NOT be evicted — only 1 OAuth exchange across all 18 devices.
    let permanentCalls = 0
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input).includes('oauth2.googleapis.com/token')) {
        permanentCalls += 1
        return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 })
      }
      return new Response(JSON.stringify({ name: 'projects/demo/messages/ok' }), { status: 200 })
    })

    await processNativeNotificationQueueMessage({
      kind: 'send',
      appId: 'com.demo.oauth',
      campaignId: 'campaign-oauth-perm',
      payload: { title: 'OAuth Perm' },
      providerConfigs: [{
        provider: 'fcm',
        status: 'configured',
        secretRef: 'FCM_SA_SECRET',
        config: { projectId: 'demo-project', serviceAccountEmail: 'fcm@demo.iam.gserviceaccount.com' },
      }],
      devices,
    }, {
      API_SECRET: 'secret',
      FCM_SA_SECRET: serviceAccountSecret,
      NOTIFICATION_EVENTS: { writeDataPoint: () => undefined },
    })
    expect(permanentCalls).toBe(1)

    // Transient 503 failures may retry, but capped at 1 initial + 2 retries = 3 exchanges total.
    let transientCalls = 0
    fetchSpy.mockImplementation(async (input) => {
      if (String(input).includes('oauth2.googleapis.com/token')) {
        transientCalls += 1
        return new Response(JSON.stringify({ error: 'temporarily_unavailable' }), { status: 503 })
      }
      return new Response(JSON.stringify({ name: 'projects/demo/messages/ok' }), { status: 200 })
    })

    await processNativeNotificationQueueMessage({
      kind: 'send',
      appId: 'com.demo.oauth',
      campaignId: 'campaign-oauth-transient',
      payload: { title: 'OAuth Transient' },
      providerConfigs: [{
        provider: 'fcm',
        status: 'configured',
        secretRef: 'FCM_SA_SECRET',
        config: { projectId: 'demo-project', serviceAccountEmail: 'fcm@demo.iam.gserviceaccount.com' },
      }],
      devices,
    }, {
      API_SECRET: 'secret',
      FCM_SA_SECRET: serviceAccountSecret,
      NOTIFICATION_EVENTS: { writeDataPoint: () => undefined },
    })
    expect(transientCalls).toBe(3)
  })

  it('stops pulling new devices and settles in-flight sends when a worker throws unexpectedly', async () => {
    const devices = await Promise.all(Array.from({ length: 24 }, async (_, index) => ({
      ...fcmDevice(await encryptToken('secret', `push-token-abort-${index}`)),
      device_key: `device-abort-${index}`,
    })))
    let completedFetches = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      await new Promise(resolve => setTimeout(resolve, 10))
      completedFetches += 1
      return new Response(JSON.stringify({ name: 'projects/demo/messages/ok' }), { status: 200 })
    })
    let eventCalls = 0
    const retry = vi.fn()
    await processNativeNotificationQueueBatch({
      messages: [{
        body: {
          kind: 'send',
          appId: 'com.demo.abort',
          campaignId: 'campaign-abort',
          payload: { title: 'Abort' },
          providerConfigs: [{
            provider: 'fcm',
            status: 'configured',
            secretRef: 'FCM_SECRET',
            config: { projectId: 'demo-project' },
          }],
          devices,
        },
        ack: vi.fn(),
        retry,
      }],
    } as any, {
      API_SECRET: 'secret',
      FCM_SECRET: JSON.stringify({ access_token: 'token', project_id: 'demo-project' }),
      NOTIFICATION_SEND_CONCURRENCY: '4',
      NOTIFICATION_EVENTS: {
        writeDataPoint: () => {
          eventCalls += 1
          if (eventCalls === 2)
            throw new Error('analytics binding down')
        },
      },
    })

    expect(retry).toHaveBeenCalledOnce()
    const completedAtReturn = completedFetches
    expect(completedAtReturn).toBeLessThanOrEqual(4)
    await new Promise(resolve => setTimeout(resolve, 30))
    // No floating sends continue after the batch handler returned.
    expect(completedFetches).toBe(completedAtReturn)
  })

  it('strictly enforces createConcurrencyLimiter under microtask-only bursts and interleaved arrivals', async () => {
    const limit = 6
    const limiter = createConcurrencyLimiter(limit)
    let active = 0
    let maxActive = 0

    const runTask = () => limiter.run(async () => {
      active += 1
      maxActive = Math.max(maxActive, active)
      await Promise.resolve()
      await Promise.resolve()
      active -= 1
    })

    const tasks: Array<Promise<void>> = []
    for (let i = 0; i < 40; i++)
      tasks.push(runTask())

    // Interleave fresh run() arrivals on microtasks while slots are being handed off.
    for (let wave = 0; wave < 5; wave++) {
      await Promise.resolve()
      for (let j = 0; j < 12; j++)
        tasks.push(runTask())
    }

    await Promise.all(tasks)
    expect(active).toBe(0)
    expect(maxActive).toBe(limit)
  })
})
