import { Buffer } from 'node:buffer'
import { HTTPException } from 'hono/http-exception'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { lintAnalyticsEngineSql } from '../backend/functions/_backend/utils/analyticsEngineSqlLint.ts'
import {
  buildNotificationBadgeStateQuery,
  buildNotificationRegistryLookupQuery,
  buildNotificationStatsQuery,
  CF_QUEUE_SEND_BATCH_MAX,
  CF_QUEUE_SEND_BATCH_MAX_BYTES,
  createNotificationDeliveryEventProof,
  createNotificationDeliveryEventProofSync,
  createNotificationEventProof,
  createNotificationIdentityProof,
  decryptNotificationCiphertextSync,
  decryptNotificationToken,
  deriveNotificationAesKeyBuffer,
  deriveNotificationHmacKeyBuffer,
  encryptNotificationToken,
  enqueueNativeNotificationFanout,
  enqueueNativeNotificationMessages,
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
import { clearNativeNotificationIsolateCaches, createConcurrencyLimiter, NATIVE_NOTIFICATION_SEND_CONCURRENCY, processNativeNotificationQueueBatch, processNativeNotificationQueueMessage } from '../backend/functions/_backend/utils/nativeNotificationSender'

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

  it.concurrent('chunks 256 fanout buckets into 3 sendBatch calls (100/100/56) when sendBatch is available', async () => {
    const batches: Array<Array<{ body: any }>> = []
    const sendSpy = vi.fn()
    const sendBatchSpy = vi.fn((batch: Array<{ body: any }>) => {
      batches.push(batch)
      return Promise.resolve()
    })

    const allBuckets = getAllNotificationBuckets()
    const queued = await enqueueNativeNotificationFanout({
      env: {
        NOTIFICATION_QUEUE: {
          send: sendSpy,
          sendBatch: sendBatchSpy,
        },
      },
    } as any, {
      kind: 'send',
      appId: 'com.demo.app',
      campaignId: 'campaign-broadcast',
      payload: { title: 'Broadcast' },
      target: { broadcast: true },
    }, allBuckets)

    expect(queued).toBe(true)
    expect(sendSpy).not.toHaveBeenCalled()
    expect(sendBatchSpy).toHaveBeenCalledTimes(3)
    expect(batches.map(batch => batch.length)).toEqual([100, 100, 56])
    const flattenedBuckets = batches.flatMap(batch => batch.map(item => item.body.buckets[0]))
    expect(flattenedBuckets).toEqual(allBuckets)
    expect(batches[0]?.[0]?.body.devices).toBeUndefined()
  })

  it.concurrent('splits 256-bucket fanout with realistic ~2.7 KB encrypted FCM config strictly under 256 KB per sendBatch without duplicates', async () => {
    const keyPair = await crypto.subtle.generateKey(
      { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
      true,
      ['sign', 'verify'],
    )
    const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', keyPair.privateKey))
    let binary = ''
    for (const byte of pkcs8)
      binary += String.fromCodePoint(byte)
    const realisticServiceAccount = JSON.stringify({
      type: 'service_account',
      project_id: 'demo-production-project',
      private_key_id: 'a'.repeat(40),
      private_key: `-----BEGIN PRIVATE KEY-----\n${btoa(binary)}\n-----END PRIVATE KEY-----\n`,
      client_email: 'firebase-adminsdk-prod@demo-production-project.iam.gserviceaccount.com',
      client_id: '123456789012345678901',
      auth_uri: 'https://accounts.google.com/o/oauth2/auth',
      token_uri: 'https://oauth2.googleapis.com/token',
      auth_provider_x509_cert_url: 'https://www.googleapis.com/oauth2/v1/certs',
      client_x509_cert_url: 'https://www.googleapis.com/robot/v1/metadata/x509/firebase-adminsdk-prod%40demo-production-project.iam.gserviceaccount.com',
    })
    const secretCiphertext = await encryptToken('realistic-fanout-secret', realisticServiceAccount)

    const batches: Array<Array<{ body: any }>> = []
    const sendBatchSpy = vi.fn((batch: Array<{ body: any }>) => {
      batches.push(batch)
      return Promise.resolve()
    })

    const allBuckets = getAllNotificationBuckets()
    const queued = await enqueueNativeNotificationFanout({
      env: {
        NOTIFICATION_QUEUE: {
          sendBatch: sendBatchSpy,
        },
      },
    } as any, {
      kind: 'send',
      appId: 'com.demo.large-fanout',
      campaignId: 'campaign-large-broadcast',
      payload: { title: 'Broadcast 🚀', body: 'Hello from a realistic production notification payload.' },
      target: { broadcast: true },
      providerConfigs: [{
        provider: 'fcm',
        status: 'configured',
        secretCiphertext,
        config: {
          projectId: 'demo-production-project',
          serviceAccountEmail: 'firebase-adminsdk-prod@demo-production-project.iam.gserviceaccount.com',
        },
      }],
    }, allBuckets)

    expect(queued).toBe(true)
    const sampleBytes = Buffer.byteLength(JSON.stringify(batches[0]![0]!.body), 'utf8')
    expect(sampleBytes).toBeGreaterThan(2_500)
    // Byte-bounded batching requires more than 3 batches because 100 * ~2.7 KB exceeds 256 KB.
    expect(sendBatchSpy.mock.calls.length).toBeGreaterThan(3)
    for (const batch of batches) {
      expect(batch.length).toBeGreaterThan(0)
      expect(batch.length).toBeLessThanOrEqual(CF_QUEUE_SEND_BATCH_MAX)
      const batchBytes = Buffer.byteLength(JSON.stringify(batch), 'utf8')
      expect(batchBytes).toBeLessThan(256 * 1024)
      expect(batchBytes).toBeLessThanOrEqual(CF_QUEUE_SEND_BATCH_MAX_BYTES)
    }

    const flattenedBuckets = batches.flatMap(batch => batch.map(item => item.body.buckets[0]))
    expect(flattenedBuckets).toEqual(allBuckets)
    expect(new Set(flattenedBuckets).size).toBe(256)
  })

  it.concurrent('sends a single oversized message in an isolated 1-item sendBatch without looping', async () => {
    const batches: Array<Array<{ body: any }>> = []
    const sendBatchSpy = vi.fn((batch: Array<{ body: any }>) => {
      batches.push(batch)
      return Promise.resolve()
    })

    const makeMessage = (campaignId: string, bodyText: string) => ({
      kind: 'send' as const,
      appId: 'com.demo.oversize',
      campaignId,
      payload: { body: bodyText },
    })

    await enqueueNativeNotificationMessages({ sendBatch: sendBatchSpy }, [
      makeMessage('before', 'small-1'),
      makeMessage('oversize', 'x'.repeat(CF_QUEUE_SEND_BATCH_MAX_BYTES + 1024)),
      makeMessage('after', 'small-2'),
    ])

    expect(sendBatchSpy).toHaveBeenCalledTimes(3)
    expect(batches.map(batch => batch.map(item => item.body.campaignId))).toEqual([
      ['before'],
      ['oversize'],
      ['after'],
    ])
  })

  it.concurrent('falls back to queue.send for fanout when sendBatch is absent', async () => {
    const sent: any[] = []
    const queued = await enqueueNativeNotificationFanout({
      env: {
        NOTIFICATION_QUEUE: {
          send: (message: any) => {
            sent.push(message)
            return Promise.resolve()
          },
        },
      },
    } as any, {
      kind: 'send',
      appId: 'com.demo.app',
      campaignId: 'campaign-fallback',
      payload: { title: 'Fallback' },
      target: { broadcast: true },
    }, ['00', '01', '02'])

    expect(queued).toBe(true)
    expect(sent).toHaveLength(3)
    expect(sent.map(message => message.buckets)).toEqual([['00'], ['01'], ['02']])
  })

  it('matches WebCrypto byte-for-byte for delivery HMAC proofs and AES-256-GCM token encryption/decryption', async () => {
    const secret = 'parity-secret-key-with-unicode-🔑'
    const hmacRefKey = await crypto.subtle.importKey(
      'raw',
      textEncoder.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    )
    const webCryptoHmacHex = async (value: string) => {
      const sig = await crypto.subtle.sign('HMAC', hmacRefKey, textEncoder.encode(value))
      return [...new Uint8Array(sig)].map(byte => byte.toString(16).padStart(2, '0')).join('')
    }

    const hmacKeyBuf = deriveNotificationHmacKeyBuffer(secret)
    for (const event of ['received', 'opened', 'background_started', 'background_finished'] as const) {
      const params = {
        appId: 'com.demo.parity',
        recipientKey: 'rcpt-key-1',
        deviceKey: 'dev-key-1',
        campaignId: 'camp-parity',
        notificationId: 'notif-123',
        event,
      }
      const syncProof = createNotificationDeliveryEventProofSync(hmacKeyBuf, params)
      const webCryptoProof = await webCryptoHmacHex(
        `delivery-event-proof:v1:${params.appId}:${params.recipientKey}:${params.deviceKey}:${params.campaignId}:${params.notificationId}:${params.event}`,
      )
      expect(syncProof).toBe(webCryptoProof)
    }

    // AES-256-GCM bidirectional wire parity: WebCrypto -> node:crypto AND node:crypto -> WebCrypto
    const aesKeyBuf = deriveNotificationAesKeyBuffer(secret)
    const webCryptoAesDigest = await crypto.subtle.digest('SHA-256', textEncoder.encode(secret))
    const webCryptoAesKey = await crypto.subtle.importKey('raw', webCryptoAesDigest, { name: 'AES-GCM' }, false, ['decrypt'])
    const previousTokenSecret = process.env.NOTIFICATIONS_TOKEN_SECRET
    process.env.NOTIFICATIONS_TOKEN_SECRET = secret
    const context = { env: { NOTIFICATIONS_TOKEN_SECRET: secret } } as any

    try {
      for (const plaintext of ['', 'simple-push-token-1234', 'token:with:colons/and+chars=🚀日本語']) {
        const webEncrypted = await encryptToken(secret, plaintext)
        expect(decryptNotificationCiphertextSync(aesKeyBuf, webEncrypted)).toBe(plaintext)
        expect(await decryptNotificationToken(context, webEncrypted)).toBe(plaintext)

        const nodeEncrypted = await encryptNotificationToken(context, plaintext)
        expect(nodeEncrypted.startsWith('v1:')).toBe(true)
        const [, ivB64, cipherB64] = nodeEncrypted.split(':')
        const fromB64Url = (val: string) => {
          const padded = val.replaceAll('-', '+').replaceAll('_', '/').padEnd(Math.ceil(val.length / 4) * 4, '=')
          const bin = atob(padded)
          const bytes = new Uint8Array(bin.length)
          for (let i = 0; i < bin.length; i++)
            bytes[i] = bin.codePointAt(i) ?? 0
          return bytes
        }
        const webDecrypted = await crypto.subtle.decrypt(
          { name: 'AES-GCM', iv: fromB64Url(ivB64!) },
          webCryptoAesKey,
          fromB64Url(cipherB64!),
        )
        expect(new TextDecoder().decode(webDecrypted)).toBe(plaintext)
      }
    }
    finally {
      if (previousTokenSecret === undefined)
        delete process.env.NOTIFICATIONS_TOKEN_SECRET
      else
        process.env.NOTIFICATIONS_TOKEN_SECRET = previousTokenSecret
    }

    // Rejects wrong key, truncated auth tag, and invalid format
    const validCipher = await encryptToken(secret, 'valid-token')
    expect(() => decryptNotificationCiphertextSync(deriveNotificationAesKeyBuffer('other-secret'), validCipher)).toThrow()
    expect(() => decryptNotificationCiphertextSync(aesKeyBuf, 'v1:short:ab')).toThrow()
    expect(() => decryptNotificationCiphertextSync(aesKeyBuf, 'v2:abc:def')).toThrow()
    expect(() => decryptNotificationCiphertextSync(aesKeyBuf, `${validCipher}:extra`)).toThrow()
  })
})
describe('native notification queue sender', () => {
  beforeEach(() => {
    clearNativeNotificationIsolateCaches()
    fetchRequests.clear()
    analyticsRowsByApp.clear()
    installFetchMock()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    clearNativeNotificationIsolateCaches()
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

  it('uses sync node:crypto for per-device AES-GCM decryption and HMAC proofs with zero WebCrypto per-device calls', async () => {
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
    const signSpy = vi.spyOn(crypto.subtle, 'sign')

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
    expect(importKeySpy).not.toHaveBeenCalled()
    expect(decryptSpy).not.toHaveBeenCalled()
    expect(signSpy).not.toHaveBeenCalled()

    // Verify sync HMAC proofs match WebCrypto reference and verifyNotificationDeliveryEventProof.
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
    expect(importKeySpy).not.toHaveBeenCalled()
    expect(decryptSpy).not.toHaveBeenCalled()
  })

  it('chunks remaining-device continuation enqueue via sendBatch (100/100/56) and falls back to send', async () => {
    const devices = await Promise.all(Array.from({ length: 257 }, async (_, index) => ({
      ...fcmDevice(await encryptToken('secret', `push-token-cont-${index}`)),
      device_key: `device-cont-${index}`,
    })))

    const batches: Array<Array<{ body: any }>> = []
    const sendSpy = vi.fn()
    const sendBatchSpy = vi.fn((batch: Array<{ body: any }>) => {
      batches.push(batch)
      return Promise.resolve()
    })
    const ack = vi.fn()

    await processNativeNotificationQueueBatch({
      messages: [{
        body: {
          kind: 'send',
          appId: 'com.demo.cont',
          campaignId: 'campaign-cont',
          payload: { title: 'Continuation' },
          sendBatchSize: 1,
          providerConfigs: [{
            provider: 'fcm',
            status: 'configured',
            secretRef: 'FCM_SECRET',
            config: { projectId: 'demo-project' },
          }],
          devices,
        },
        ack,
        retry: vi.fn(),
      }],
    } as any, {
      API_SECRET: 'secret',
      FCM_SECRET: JSON.stringify({ access_token: 'token', project_id: 'demo-project' }),
      NOTIFICATION_EVENTS: { writeDataPoint: () => undefined },
      NOTIFICATION_QUEUE: { send: sendSpy, sendBatch: sendBatchSpy },
    })

    expect(ack).toHaveBeenCalledOnce()
    expect(sendSpy).not.toHaveBeenCalled()
    expect(sendBatchSpy).toHaveBeenCalledTimes(3)
    expect(batches.map(batch => batch.length)).toEqual([100, 100, 56])
    expect(batches.flat().map(item => item.body.devices[0].device_key)).toEqual(
      devices.slice(1).map(device => device.device_key),
    )

    // Fallback when sendBatch is absent
    const fallbackSent: any[] = []
    const fallbackAck = vi.fn()
    await processNativeNotificationQueueBatch({
      messages: [{
        body: {
          kind: 'send',
          appId: 'com.demo.cont',
          campaignId: 'campaign-cont-fallback',
          payload: { title: 'Fallback' },
          sendBatchSize: 1,
          providerConfigs: [{
            provider: 'fcm',
            status: 'configured',
            secretRef: 'FCM_SECRET',
            config: { projectId: 'demo-project' },
          }],
          devices: devices.slice(0, 4),
        },
        ack: fallbackAck,
        retry: vi.fn(),
      }],
    } as any, {
      API_SECRET: 'secret',
      FCM_SECRET: JSON.stringify({ access_token: 'token', project_id: 'demo-project' }),
      NOTIFICATION_EVENTS: { writeDataPoint: () => undefined },
      NOTIFICATION_QUEUE: {
        send: (msg: any) => {
          fallbackSent.push(msg)
          return Promise.resolve()
        },
      },
    })

    expect(fallbackAck).toHaveBeenCalledOnce()
    expect(fallbackSent).toHaveLength(3)
  })

  it('splits large continuation sendBatch calls under 256 KB without duplicates', async () => {
    const secret = 'continuation-byte-limit-secret'
    const realisticConfig = await encryptToken(secret, JSON.stringify({
      access_token: 'cont-token',
      project_id: 'demo-project',
      padding: 'k'.repeat(2_200),
    }))
    const devices = await Promise.all(Array.from({ length: 140 }, async (_, index) => ({
      ...fcmDevice(await encryptToken(secret, `push-token-cont-large-${index}`)),
      device_key: `device-cont-large-${index}`,
    })))

    const batches: Array<Array<{ body: any }>> = []
    const sendBatchSpy = vi.fn((batch: Array<{ body: any }>) => {
      batches.push(batch)
      return Promise.resolve()
    })
    const ack = vi.fn()

    await processNativeNotificationQueueBatch({
      messages: [{
        body: {
          kind: 'send',
          appId: 'com.demo.cont.large',
          campaignId: 'campaign-cont-large',
          payload: { title: 'Large Continuation' },
          sendBatchSize: 1,
          providerConfigs: [{
            provider: 'fcm',
            status: 'configured',
            secretCiphertext: realisticConfig,
            config: { projectId: 'demo-project' },
          }],
          devices,
        },
        ack,
        retry: vi.fn(),
      }],
    } as any, {
      API_SECRET: secret,
      NOTIFICATION_EVENTS: { writeDataPoint: () => undefined },
      NOTIFICATION_QUEUE: { sendBatch: sendBatchSpy },
    })

    expect(ack).toHaveBeenCalledOnce()
    expect(sendBatchSpy.mock.calls.length).toBeGreaterThanOrEqual(3)
    for (const batch of batches) {
      expect(batch.length).toBeGreaterThan(0)
      expect(batch.length).toBeLessThanOrEqual(CF_QUEUE_SEND_BATCH_MAX)
      expect(Buffer.byteLength(JSON.stringify(batch), 'utf8')).toBeLessThan(256 * 1024)
    }
    const enqueuedKeys = batches.flat().map(item => item.body.devices[0].device_key)
    expect(enqueuedKeys).toEqual(devices.slice(1).map(device => device.device_key))
    expect(new Set(enqueuedKeys).size).toBe(devices.length - 1)
  })

  it('reuses isolate-cached FCM OAuth2 token across separate batches, misses on credential rotation, and evicts immediately on HTTP 401', async () => {
    const makeRsaPem = async () => {
      const keyPair = await crypto.subtle.generateKey(
        { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
        true,
        ['sign', 'verify'],
      )
      const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', keyPair.privateKey))
      let binary = ''
      for (const byte of pkcs8)
        binary += String.fromCodePoint(byte)
      return `-----BEGIN PRIVATE KEY-----\n${btoa(binary)}\n-----END PRIVATE KEY-----`
    }

    const secret = 'fcm-isolate-secret'
    const pem1 = await makeRsaPem()
    const pem2 = await makeRsaPem()
    const cipher1 = await encryptToken(secret, JSON.stringify({
      client_email: 'fcm-1@demo.iam.gserviceaccount.com',
      private_key: pem1,
      project_id: 'demo-project',
    }))
    const cipher2 = await encryptToken(secret, JSON.stringify({
      client_email: 'fcm-2@demo.iam.gserviceaccount.com',
      private_key: pem2,
      project_id: 'demo-project',
    }))
    const device = fcmDevice(await encryptToken(secret, 'push-token-fcm-isolate'))

    let oauthCalls = 0
    let failFirstSendWith401 = false
    const seenAuthHeaders: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.includes('oauth2.googleapis.com/token')) {
        oauthCalls += 1
        return new Response(JSON.stringify({ access_token: `oauth-tok-${oauthCalls}`, expires_in: 3600 }), { status: 200 })
      }
      const auth = new Headers(init?.headers).get('Authorization') ?? ''
      seenAuthHeaders.push(auth)
      if (failFirstSendWith401 && auth === 'Bearer oauth-tok-1') {
        failFirstSendWith401 = false
        return new Response(JSON.stringify({ error: { status: 'UNAUTHENTICATED', message: 'Invalid token' } }), { status: 401 })
      }
      return new Response(JSON.stringify({ name: 'projects/demo/messages/ok' }), { status: 200 })
    })

    const runBatch = async (secretCiphertext: string, email: string) => {
      const ack = vi.fn()
      await processNativeNotificationQueueBatch({
        messages: [{
          body: {
            kind: 'send',
            appId: 'com.demo.fcm-cache',
            campaignId: 'campaign-fcm-cache',
            payload: { title: 'FCM Cache' },
            providerConfigs: [{
              provider: 'fcm',
              status: 'configured',
              secretCiphertext,
              config: { projectId: 'demo-project', serviceAccountEmail: email },
            }],
            devices: [device],
          },
          ack,
          retry: vi.fn(),
        }],
      } as any, {
        API_SECRET: secret,
        NOTIFICATION_EVENTS: { writeDataPoint: () => undefined },
      })
      expect(ack).toHaveBeenCalledOnce()
    }

    // Batch 1 & Batch 2 share the isolate-cached OAuth2 token -> 1 OAuth call total.
    await runBatch(cipher1, 'fcm-1@demo.iam.gserviceaccount.com')
    await runBatch(cipher1, 'fcm-1@demo.iam.gserviceaccount.com')
    expect(oauthCalls).toBe(1)
    expect(seenAuthHeaders).toEqual(['Bearer oauth-tok-1', 'Bearer oauth-tok-1'])

    // HTTP 401 on cached token -> evicts immediately, fetches oauth-tok-2, and retries cleanly!
    failFirstSendWith401 = true
    await runBatch(cipher1, 'fcm-1@demo.iam.gserviceaccount.com')
    expect(oauthCalls).toBe(2)
    expect(seenAuthHeaders.slice(-2)).toEqual(['Bearer oauth-tok-1', 'Bearer oauth-tok-2'])

    // Subsequent batch reuses oauth-tok-2 without another OAuth call.
    await runBatch(cipher1, 'fcm-1@demo.iam.gserviceaccount.com')
    expect(oauthCalls).toBe(2)
    expect(seenAuthHeaders.at(-1)).toBe('Bearer oauth-tok-2')

    // Credential rotation (new secretCiphertext) misses cache and fetches oauth-tok-3.
    await runBatch(cipher2, 'fcm-2@demo.iam.gserviceaccount.com')
    expect(oauthCalls).toBe(3)
    expect(seenAuthHeaders.at(-1)).toBe('Bearer oauth-tok-3')
  })

  it('reuses isolate-cached APNs ES256 JWT across separate batches, misses on rotation, and evicts immediately on ExpiredProviderToken', async () => {
    const makeEcPem = async () => {
      const keyPair = await crypto.subtle.generateKey(
        { name: 'ECDSA', namedCurve: 'P-256' },
        true,
        ['sign', 'verify'],
      )
      const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', keyPair.privateKey))
      let binary = ''
      for (const byte of pkcs8)
        binary += String.fromCodePoint(byte)
      return `-----BEGIN PRIVATE KEY-----\n${btoa(binary)}\n-----END PRIVATE KEY-----`
    }

    const secret = 'apns-isolate-secret'
    const pem1 = await makeEcPem()
    const pem2 = await makeEcPem()
    const cipher1 = await encryptToken(secret, JSON.stringify({ private_key: pem1 }))
    const cipher2 = await encryptToken(secret, JSON.stringify({ private_key: pem2 }))
    const apnsDevice = {
      ...fcmDevice(await encryptToken(secret, 'apns-device-token-1')),
      provider: 'apns' as const,
      platform: 'ios' as const,
    }

    const signSpy = vi.spyOn(crypto.subtle, 'sign')
    let rejectWithExpiredOnce = false
    let rejectWithInvalidOnce = false
    const seenAuthHeaders: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const auth = new Headers(init?.headers).get('Authorization') ?? ''
      seenAuthHeaders.push(auth)
      if (rejectWithExpiredOnce) {
        rejectWithExpiredOnce = false
        return new Response(JSON.stringify({ reason: 'ExpiredProviderToken' }), { status: 403 })
      }
      if (rejectWithInvalidOnce) {
        rejectWithInvalidOnce = false
        return new Response(JSON.stringify({ reason: 'InvalidProviderToken' }), { status: 403 })
      }
      return new Response('', { status: 200, headers: { 'apns-id': 'apns-ok-1' } })
    })

    const runBatch = async (secretCiphertext: string, keyId = 'KEY1234567') => {
      const ack = vi.fn()
      await processNativeNotificationQueueBatch({
        messages: [{
          body: {
            kind: 'send',
            appId: 'com.demo.apns-cache',
            campaignId: 'campaign-apns-cache',
            payload: { title: 'APNs Cache' },
            providerConfigs: [{
              provider: 'apns',
              status: 'configured',
              secretCiphertext,
              config: { teamId: 'TEAM123456', keyId, bundleId: 'com.demo.apns-cache' },
            }],
            devices: [apnsDevice],
          },
          ack,
          retry: vi.fn(),
        }],
      } as any, {
        API_SECRET: secret,
        NOTIFICATION_EVENTS: { writeDataPoint: () => undefined },
      })
      expect(ack).toHaveBeenCalledOnce()
    }

    // Batch 1 & Batch 2 reuse the exact same ES256 JWT (only 1 sign call).
    await runBatch(cipher1)
    await runBatch(cipher1)
    expect(signSpy).toHaveBeenCalledTimes(1)
    expect(seenAuthHeaders[0]).toBe(seenAuthHeaders[1])
    const jwt1 = seenAuthHeaders[0]!

    // ExpiredProviderToken evicts jwt1 immediately, mints jwt2, and retries cleanly.
    rejectWithExpiredOnce = true
    await runBatch(cipher1)
    expect(signSpy).toHaveBeenCalledTimes(2)
    expect(seenAuthHeaders[2]).toBe(jwt1)
    const jwt2 = seenAuthHeaders[3]!
    expect(jwt2).not.toBe(jwt1)

    // InvalidProviderToken evicts jwt2 immediately, mints jwt3, and retries cleanly.
    rejectWithInvalidOnce = true
    await runBatch(cipher1)
    expect(signSpy).toHaveBeenCalledTimes(3)
    expect(seenAuthHeaders[4]).toBe(jwt2)
    const jwt3 = seenAuthHeaders[5]!
    expect(jwt3).not.toBe(jwt2)

    // Credential rotation misses cache and signs a fresh JWT.
    await runBatch(cipher2, 'KEY9999999')
    expect(signSpy).toHaveBeenCalledTimes(4)
    expect(seenAuthHeaders[6]).not.toBe(jwt3)
  })

  it('respects FCM expires_in safety margin and APNs 45m TTL, isolates APNs key rotation under same secretRef/keyId, and coalesces concurrent 401 refreshes', async () => {
    const makeRsaPem = async () => {
      const keyPair = await crypto.subtle.generateKey(
        { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
        true,
        ['sign', 'verify'],
      )
      const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', keyPair.privateKey))
      let binary = ''
      for (const byte of pkcs8)
        binary += String.fromCodePoint(byte)
      return `-----BEGIN PRIVATE KEY-----\n${btoa(binary)}\n-----END PRIVATE KEY-----`
    }
    const makeEcPem = async () => {
      const keyPair = await crypto.subtle.generateKey(
        { name: 'ECDSA', namedCurve: 'P-256' },
        true,
        ['sign', 'verify'],
      )
      const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', keyPair.privateKey))
      let binary = ''
      for (const byte of pkcs8)
        binary += String.fromCodePoint(byte)
      return `-----BEGIN PRIVATE KEY-----\n${btoa(binary)}\n-----END PRIVATE KEY-----`
    }

    const secret = 'ttl-coalesce-secret'
    const pem = await makeRsaPem()
    const ecPem1 = await makeEcPem()
    const ecPem2 = await makeEcPem()
    const cipher = await encryptToken(secret, JSON.stringify({
      client_email: 'ttl@demo.iam.gserviceaccount.com',
      private_key: pem,
      project_id: 'demo-project',
    }))
    const devices = await Promise.all(Array.from({ length: 6 }, async (_, idx) => ({
      ...fcmDevice(await encryptToken(secret, `push-token-ttl-${idx}`)),
      device_key: `device-ttl-${idx}`,
    })))
    const apnsDevice = {
      ...fcmDevice(await encryptToken(secret, 'apns-device-token-ttl')),
      device_key: 'apns-device-ttl',
      provider: 'apns' as const,
      platform: 'ios' as const,
    }

    const baseNow = 1_800_000_000_000
    let fakeNow = baseNow
    vi.spyOn(Date, 'now').mockImplementation(() => fakeNow)

    let oauthCalls = 0
    let revokeToken1 = false
    const seenApnsHeaders: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      const host = new URL(url).hostname
      if (host === 'oauth2.googleapis.com') {
        oauthCalls += 1
        // 600s expires_in -> 600 - 120 = 480s (8 min) effective TTL
        return new Response(JSON.stringify({ access_token: `tok-${oauthCalls}`, expires_in: 600 }), { status: 200 })
      }
      if (host === 'api.push.apple.com' || host === 'api.sandbox.push.apple.com') {
        seenApnsHeaders.push(new Headers(init?.headers).get('Authorization') ?? '')
        return new Response('', { status: 200, headers: { 'apns-id': 'apns-ttl-ok' } })
      }
      const auth = new Headers(init?.headers).get('Authorization') ?? ''
      if (revokeToken1 && auth === 'Bearer tok-1')
        return new Response(JSON.stringify({ error: { status: 'UNAUTHENTICATED' } }), { status: 401 })
      return new Response(JSON.stringify({ name: 'projects/demo/messages/ok' }), { status: 200 })
    })

    const runFcm = async (batchDevices: typeof devices) => {
      const ack = vi.fn()
      await processNativeNotificationQueueBatch({
        messages: [{
          body: {
            kind: 'send',
            appId: 'com.demo.ttl',
            campaignId: 'camp-ttl',
            payload: { title: 'TTL' },
            providerConfigs: [{
              provider: 'fcm',
              status: 'configured',
              secretCiphertext: cipher,
              config: { projectId: 'demo-project', serviceAccountEmail: 'ttl@demo.iam.gserviceaccount.com' },
            }],
            devices: batchDevices,
          },
          ack,
          retry: vi.fn(),
        }],
      } as any, {
        API_SECRET: secret,
        NOTIFICATION_EVENTS: { writeDataPoint: () => undefined },
      })
      expect(ack).toHaveBeenCalledOnce()
    }

    // Batch 1 warms tok-1
    await runFcm(devices.slice(0, 1))
    expect(oauthCalls).toBe(1)

    // 7 min later (< 8 min TTL): still cached
    fakeNow = baseNow + 7 * 60 * 1000
    await runFcm(devices.slice(0, 1))
    expect(oauthCalls).toBe(1)

    // Revoke tok-1 across 6 concurrent devices: all 6 hit 401, coalesce onto ONE refresh (oauthCalls -> 2)
    revokeToken1 = true
    await runFcm(devices)
    expect(oauthCalls).toBe(2)

    // 9 min after tok-2 was minted (> 8 min TTL): expires and refreshes (oauthCalls -> 3)
    fakeNow += 9 * 60 * 1000
    await runFcm(devices.slice(0, 1))
    expect(oauthCalls).toBe(3)

    // APNs 45-minute TTL + key rotation under the exact same secretRef, teamId, and keyId.
    const signSpy = vi.spyOn(crypto.subtle, 'sign')
    const runApns = async (apnsPrivateKey: string) => {
      const ack = vi.fn()
      await processNativeNotificationQueueBatch({
        messages: [{
          body: {
            kind: 'send',
            appId: 'com.demo.ttl',
            campaignId: 'camp-apns-ttl',
            payload: { title: 'APNs TTL' },
            providerConfigs: [{
              provider: 'apns',
              status: 'configured',
              secretRef: 'APNS_KEY_SECRET',
              config: { teamId: 'TEAM123456', keyId: 'KEY1234567', bundleId: 'com.demo.ttl' },
            }],
            devices: [apnsDevice],
          },
          ack,
          retry: vi.fn(),
        }],
      } as any, {
        API_SECRET: secret,
        APNS_KEY_SECRET: JSON.stringify({ private_key: apnsPrivateKey }),
        NOTIFICATION_EVENTS: { writeDataPoint: () => undefined },
      })
      expect(ack).toHaveBeenCalledOnce()
    }

    const apnsStart = fakeNow
    await runApns(ecPem1)
    expect(signSpy).toHaveBeenCalledTimes(1)
    const apnsJwt1 = seenApnsHeaders.at(-1)!

    // 44m later (< 45m TTL): reuses exact cached JWT without re-signing.
    fakeNow = apnsStart + 44 * 60 * 1000
    await runApns(ecPem1)
    expect(signSpy).toHaveBeenCalledTimes(1)
    expect(seenApnsHeaders.at(-1)).toBe(apnsJwt1)

    // At 45m boundary (expiresAt <= now): re-signs a fresh JWT.
    fakeNow = apnsStart + 45 * 60 * 1000
    await runApns(ecPem1)
    expect(signSpy).toHaveBeenCalledTimes(2)
    const apnsJwt2 = seenApnsHeaders.at(-1)!
    expect(apnsJwt2).not.toBe(apnsJwt1)

    // Key rotation under the SAME secretRef, teamId, and keyId (1m later, well within 45m TTL) misses cache and re-signs.
    fakeNow = apnsStart + 46 * 60 * 1000
    await runApns(ecPem2)
    expect(signSpy).toHaveBeenCalledTimes(3)
    const apnsJwt3 = seenApnsHeaders.at(-1)!
    expect(apnsJwt3).not.toBe(apnsJwt2)

    // Subsequent batch with the rotated key reuses apnsJwt3 without re-signing.
    fakeNow = apnsStart + 47 * 60 * 1000
    await runApns(ecPem2)
    expect(signSpy).toHaveBeenCalledTimes(3)
    expect(seenApnsHeaders.at(-1)).toBe(apnsJwt3)
  })

  it('recovers cold FCM send on one-time 401 via single refresh retry and skips refresh for static direct access tokens', async () => {
    const keyPair = await crypto.subtle.generateKey(
      { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
      true,
      ['sign', 'verify'],
    )
    const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', keyPair.privateKey))
    let binary = ''
    for (const byte of pkcs8)
      binary += String.fromCodePoint(byte)
    const rsaPem = `-----BEGIN PRIVATE KEY-----\n${btoa(binary)}\n-----END PRIVATE KEY-----`

    const secret = 'cold-401-secret'
    const cipher = await encryptToken(secret, JSON.stringify({
      client_email: 'cold@demo.iam.gserviceaccount.com',
      private_key: rsaPem,
      project_id: 'demo-project',
    }))
    const device = fcmDevice(await encryptToken(secret, 'push-token-cold-401'))

    let oauthCalls = 0
    let fcmPosts = 0
    const seenAuth: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.includes('oauth2.googleapis.com/token')) {
        oauthCalls += 1
        return new Response(JSON.stringify({ access_token: `cold-tok-${oauthCalls}`, expires_in: 3600 }), { status: 200 })
      }
      fcmPosts += 1
      const auth = new Headers(init?.headers).get('Authorization') ?? ''
      seenAuth.push(auth)
      if (auth === 'Bearer cold-tok-1')
        return new Response(JSON.stringify({ error: { status: 'UNAUTHENTICATED', message: 'Revoked on cold send' } }), { status: 401 })
      if (auth === 'Bearer static-direct-token')
        return new Response(JSON.stringify({ error: { status: 'UNAUTHENTICATED', message: 'Bad static token' } }), { status: 401 })
      return new Response(JSON.stringify({ name: 'projects/demo/messages/cold-ok' }), { status: 200 })
    })

    // Cold service-account send hits one-time 401 -> refreshes once -> succeeds!
    const events: any[] = []
    const coldResult = await processNativeNotificationQueueMessage({
      kind: 'send',
      appId: 'com.demo.cold',
      campaignId: 'camp-cold',
      payload: { title: 'Cold 401' },
      providerConfigs: [{
        provider: 'fcm',
        status: 'configured',
        secretCiphertext: cipher,
        config: { projectId: 'demo-project', serviceAccountEmail: 'cold@demo.iam.gserviceaccount.com' },
      }],
      devices: [device],
    }, {
      API_SECRET: secret,
      NOTIFICATION_EVENTS: { writeDataPoint: (point: any) => events.push(point) },
    })

    expect(coldResult.retryDevices).toHaveLength(0)
    expect(oauthCalls).toBe(2)
    expect(fcmPosts).toBe(2)
    expect(seenAuth).toEqual(['Bearer cold-tok-1', 'Bearer cold-tok-2'])
    expect(events.some(point => point.blobs[0] === 'sent')).toBe(true)
    expect(events.some(point => point.blobs[0] === 'failed')).toBe(false)

    // Subsequent batch reuses cold-tok-2 from isolate cache without another OAuth call.
    await processNativeNotificationQueueMessage({
      kind: 'send',
      appId: 'com.demo.cold',
      campaignId: 'camp-cold-2',
      payload: { title: 'Warm Reuse' },
      providerConfigs: [{
        provider: 'fcm',
        status: 'configured',
        secretCiphertext: cipher,
        config: { projectId: 'demo-project', serviceAccountEmail: 'cold@demo.iam.gserviceaccount.com' },
      }],
      devices: [device],
    }, {
      API_SECRET: secret,
      NOTIFICATION_EVENTS: { writeDataPoint: () => undefined },
    })
    expect(oauthCalls).toBe(2)

    // Direct access_token (non-refreshable) hitting 401 does NOT refresh or retry.
    const directEvents: any[] = []
    const postsBeforeDirect = fcmPosts
    await processNativeNotificationQueueMessage({
      kind: 'send',
      appId: 'com.demo.direct',
      campaignId: 'camp-direct',
      payload: { title: 'Direct Token' },
      providerConfigs: [{
        provider: 'fcm',
        status: 'configured',
        secretRef: 'DIRECT_FCM_SECRET',
        config: { projectId: 'demo-project' },
      }],
      devices: [device],
    }, {
      API_SECRET: secret,
      DIRECT_FCM_SECRET: JSON.stringify({ access_token: 'static-direct-token', project_id: 'demo-project' }),
      NOTIFICATION_EVENTS: { writeDataPoint: (point: any) => directEvents.push(point) },
    })
    expect(oauthCalls).toBe(2)
    expect(fcmPosts - postsBeforeDirect).toBe(1)
    expect(directEvents.filter(point => point.blobs[0] === 'failed')).toHaveLength(1)
  })

  it('bounds persistent FCM 401 and APNs ExpiredProviderToken refreshes to at most 1 per credential per batch across 10 devices', async () => {
    const makeRsaPem = async () => {
      const keyPair = await crypto.subtle.generateKey(
        { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
        true,
        ['sign', 'verify'],
      )
      const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', keyPair.privateKey))
      let binary = ''
      for (const byte of pkcs8)
        binary += String.fromCodePoint(byte)
      return `-----BEGIN PRIVATE KEY-----\n${btoa(binary)}\n-----END PRIVATE KEY-----`
    }
    const makeEcPem = async () => {
      const keyPair = await crypto.subtle.generateKey(
        { name: 'ECDSA', namedCurve: 'P-256' },
        true,
        ['sign', 'verify'],
      )
      const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', keyPair.privateKey))
      let binary = ''
      for (const byte of pkcs8)
        binary += String.fromCodePoint(byte)
      return `-----BEGIN PRIVATE KEY-----\n${btoa(binary)}\n-----END PRIVATE KEY-----`
    }

    const secret = 'persistent-auth-reject-secret'
    const rsaPem = await makeRsaPem()
    const ecPem = await makeEcPem()
    const fcmCipher = await encryptToken(secret, JSON.stringify({
      client_email: 'persist@demo.iam.gserviceaccount.com',
      private_key: rsaPem,
      project_id: 'demo-project',
    }))
    const apnsCipher = await encryptToken(secret, JSON.stringify({ private_key: ecPem }))
    const fcmDevices = await Promise.all(Array.from({ length: 10 }, async (_, idx) => ({
      ...fcmDevice(await encryptToken(secret, `push-token-persist-fcm-${idx}`)),
      device_key: `device-persist-fcm-${idx}`,
    })))
    const apnsDevices = await Promise.all(Array.from({ length: 10 }, async (_, idx) => ({
      ...fcmDevice(await encryptToken(secret, `push-token-persist-apns-${idx}`)),
      device_key: `device-persist-apns-${idx}`,
      provider: 'apns' as const,
      platform: 'ios' as const,
    })))

    let oauthCalls = 0
    let fcmPosts = 0
    let apnsPosts = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      const host = new URL(url).hostname
      if (host === 'oauth2.googleapis.com') {
        oauthCalls += 1
        return new Response(JSON.stringify({ access_token: `persist-tok-${oauthCalls}`, expires_in: 3600 }), { status: 200 })
      }
      if (host === 'api.push.apple.com' || host === 'api.sandbox.push.apple.com') {
        apnsPosts += 1
        return new Response(JSON.stringify({ reason: 'ExpiredProviderToken' }), { status: 403 })
      }
      fcmPosts += 1
      return new Response(JSON.stringify({ error: { status: 'UNAUTHENTICATED', message: 'Always rejected' } }), { status: 401 })
    })

    // 1. Cold FCM batch with concurrency=1 across 10 devices -> 1 initial + 1 refresh = 2 OAuth calls (not 10!), terminal failure retained for remaining devices.
    const fcmEvents: any[] = []
    await processNativeNotificationQueueMessage({
      kind: 'send',
      appId: 'com.demo.persist',
      campaignId: 'camp-persist-fcm',
      payload: { title: 'Persist FCM' },
      providerConfigs: [{
        provider: 'fcm',
        status: 'configured',
        secretCiphertext: fcmCipher,
        config: { projectId: 'demo-project', serviceAccountEmail: 'persist@demo.iam.gserviceaccount.com' },
      }],
      devices: fcmDevices,
    }, {
      API_SECRET: secret,
      NOTIFICATION_SEND_CONCURRENCY: '1',
      NOTIFICATION_EVENTS: { writeDataPoint: (point: any) => fcmEvents.push(point) },
    })

    expect(oauthCalls).toBe(2)
    expect(fcmPosts).toBe(2)
    expect(fcmEvents.filter(point => point.blobs[0] === 'failed')).toHaveLength(10)

    // 2. Cold APNs batch with concurrency=1 across 10 devices -> 1 initial + 1 refresh = 2 ES256 signs (not 10!), terminal failure retained.
    const signSpy = vi.spyOn(crypto.subtle, 'sign')
    const apnsEvents: any[] = []
    await processNativeNotificationQueueMessage({
      kind: 'send',
      appId: 'com.demo.persist',
      campaignId: 'camp-persist-apns',
      payload: { title: 'Persist APNs' },
      providerConfigs: [{
        provider: 'apns',
        status: 'configured',
        secretCiphertext: apnsCipher,
        config: { teamId: 'TEAM123456', keyId: 'KEY1234567', bundleId: 'com.demo.persist' },
      }],
      devices: apnsDevices,
    }, {
      API_SECRET: secret,
      NOTIFICATION_SEND_CONCURRENCY: '1',
      NOTIFICATION_EVENTS: { writeDataPoint: (point: any) => apnsEvents.push(point) },
    })

    expect(signSpy).toHaveBeenCalledTimes(2)
    expect(apnsPosts).toBe(2)
    expect(apnsEvents.filter(point => point.blobs[0] === 'failed')).toHaveLength(10)

    // 3. Concurrent cold APNs batch (concurrency=6) with persistent ExpiredProviderToken across 10 devices -> still at most 1 refresh (2 signs total).
    signSpy.mockClear()
    const apnsConcurrentEvents: any[] = []
    await processNativeNotificationQueueMessage({
      kind: 'send',
      appId: 'com.demo.persist',
      campaignId: 'camp-persist-apns-concurrent',
      payload: { title: 'Persist APNs Concurrent' },
      providerConfigs: [{
        provider: 'apns',
        status: 'configured',
        secretCiphertext: apnsCipher,
        config: { teamId: 'TEAM123456', keyId: 'KEY1234567', bundleId: 'com.demo.persist' },
      }],
      devices: apnsDevices,
    }, {
      API_SECRET: secret,
      NOTIFICATION_SEND_CONCURRENCY: '6',
      NOTIFICATION_EVENTS: { writeDataPoint: (point: any) => apnsConcurrentEvents.push(point) },
    })

    expect(signSpy).toHaveBeenCalledTimes(2)
    expect(apnsConcurrentEvents.filter(point => point.blobs[0] === 'failed')).toHaveLength(10)
  })

  it('retries all concurrent generation-0 401s even when OAuth or APNs refresh returns the identical token string', async () => {
    const makeRsaPem = async () => {
      const keyPair = await crypto.subtle.generateKey(
        { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
        true,
        ['sign', 'verify'],
      )
      const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', keyPair.privateKey))
      let binary = ''
      for (const byte of pkcs8)
        binary += String.fromCodePoint(byte)
      return `-----BEGIN PRIVATE KEY-----\n${btoa(binary)}\n-----END PRIVATE KEY-----`
    }
    const makeEcPem = async () => {
      const keyPair = await crypto.subtle.generateKey(
        { name: 'ECDSA', namedCurve: 'P-256' },
        true,
        ['sign', 'verify'],
      )
      const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', keyPair.privateKey))
      let binary = ''
      for (const byte of pkcs8)
        binary += String.fromCodePoint(byte)
      return `-----BEGIN PRIVATE KEY-----\n${btoa(binary)}\n-----END PRIVATE KEY-----`
    }

    const secret = 'same-token-refresh-secret'
    const rsaPem = await makeRsaPem()
    const ecPem = await makeEcPem()
    const fcmCipher = await encryptToken(secret, JSON.stringify({
      client_email: 'same-tok@demo.iam.gserviceaccount.com',
      private_key: rsaPem,
      project_id: 'demo-project',
    }))
    const apnsCipher = await encryptToken(secret, JSON.stringify({ private_key: ecPem }))
    const fcmDevices = await Promise.all(Array.from({ length: 10 }, async (_, idx) => ({
      ...fcmDevice(await encryptToken(secret, `push-token-same-fcm-${idx}`)),
      device_key: `device-same-fcm-${idx}`,
    })))
    const apnsDevices = await Promise.all(Array.from({ length: 10 }, async (_, idx) => ({
      ...fcmDevice(await encryptToken(secret, `push-token-same-apns-${idx}`)),
      device_key: `device-same-apns-${idx}`,
      provider: 'apns' as const,
      platform: 'ios' as const,
    })))

    let oauthCalls = 0
    let fcmPosts = 0
    let apnsPosts = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const host = new URL(String(input)).hostname
      if (host === 'oauth2.googleapis.com') {
        oauthCalls += 1
        return new Response(JSON.stringify({ access_token: 'identical-oauth-token', expires_in: 3600 }), { status: 200 })
      }
      if (host === 'api.push.apple.com' || host === 'api.sandbox.push.apple.com') {
        apnsPosts += 1
        if (apnsPosts <= 6)
          return new Response(JSON.stringify({ reason: 'ExpiredProviderToken' }), { status: 403 })
        return new Response('', { status: 200, headers: { 'apns-id': `apns-ok-${apnsPosts}` } })
      }
      fcmPosts += 1
      if (fcmPosts <= 6)
        return new Response(JSON.stringify({ error: { status: 'UNAUTHENTICATED', message: 'Transient rejection' } }), { status: 401 })
      return new Response(JSON.stringify({ name: `projects/demo/messages/ok-${fcmPosts}` }), { status: 200 })
    })

    // 1. FCM: 10 devices at concurrency 6, first 6 posts return 401, OAuth returns the SAME token string on refresh.
    const fcmEvents: any[] = []
    const fcmResult = await processNativeNotificationQueueMessage({
      kind: 'send',
      appId: 'com.demo.sametok',
      campaignId: 'camp-same-tok-fcm',
      payload: { title: 'Same Token FCM' },
      providerConfigs: [{
        provider: 'fcm',
        status: 'configured',
        secretCiphertext: fcmCipher,
        config: { projectId: 'demo-project', serviceAccountEmail: 'same-tok@demo.iam.gserviceaccount.com' },
      }],
      devices: fcmDevices,
    }, {
      API_SECRET: secret,
      NOTIFICATION_SEND_CONCURRENCY: '6',
      NOTIFICATION_EVENTS: { writeDataPoint: (point: any) => fcmEvents.push(point) },
    })

    expect(fcmResult.retryDevices).toHaveLength(0)
    expect(oauthCalls).toBe(2)
    expect(fcmPosts).toBe(16)
    const sentFcmEvents = fcmEvents.filter(point => point.blobs[0] === 'sent')
    const failedFcmEvents = fcmEvents.filter(point => point.blobs[0] === 'failed')
    expect(sentFcmEvents).toHaveLength(10)
    expect(failedFcmEvents).toHaveLength(0)
    expect(sentFcmEvents.map(point => point.blobs[3]).sort()).toEqual(fcmDevices.map(device => device.device_key).sort())

    // 2. APNs: 10 devices at concurrency 6, first 6 posts return ExpiredProviderToken, refresh produces identical JWT string.
    vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000)
    const fixedSignature = new Uint8Array(64).fill(7).buffer
    const signSpy = vi.spyOn(crypto.subtle, 'sign').mockResolvedValue(fixedSignature)
    const apnsEvents: any[] = []
    const apnsResult = await processNativeNotificationQueueMessage({
      kind: 'send',
      appId: 'com.demo.sametok',
      campaignId: 'camp-same-tok-apns',
      payload: { title: 'Same Token APNs' },
      providerConfigs: [{
        provider: 'apns',
        status: 'configured',
        secretCiphertext: apnsCipher,
        config: { teamId: 'TEAM123456', keyId: 'KEY1234567', bundleId: 'com.demo.sametok' },
      }],
      devices: apnsDevices,
    }, {
      API_SECRET: secret,
      NOTIFICATION_SEND_CONCURRENCY: '6',
      NOTIFICATION_EVENTS: { writeDataPoint: (point: any) => apnsEvents.push(point) },
    })

    expect(apnsResult.retryDevices).toHaveLength(0)
    expect(signSpy).toHaveBeenCalledTimes(2)
    expect(apnsPosts).toBe(16)
    const sentApnsEvents = apnsEvents.filter(point => point.blobs[0] === 'sent')
    const failedApnsEvents = apnsEvents.filter(point => point.blobs[0] === 'failed')
    expect(sentApnsEvents).toHaveLength(10)
    expect(failedApnsEvents).toHaveLength(0)
    expect(sentApnsEvents.map(point => point.blobs[3]).sort()).toEqual(apnsDevices.map(device => device.device_key).sort())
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
