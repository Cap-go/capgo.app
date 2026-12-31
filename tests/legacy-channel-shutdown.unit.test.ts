import { beforeEach, describe, expect, it, vi } from 'vitest'

const { sendNotifToOrgMembersCachedMock, runQueryToCFAMock } = vi.hoisted(() => ({
  sendNotifToOrgMembersCachedMock: vi.fn(() => Promise.resolve(true)),
  runQueryToCFAMock: vi.fn(),
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/org_email_notifications.ts', () => ({
  sendNotifToOrgMembersCached: sendNotifToOrgMembersCachedMock,
}))

vi.mock('../backend/functions/_backend/utils/cloudflare.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../backend/functions/_backend/utils/cloudflare.ts')>()
  return {
    ...actual,
    runQueryToCFA: runQueryToCFAMock,
  }
})

import {
  buildLegacyChannelShutdownEventData,
  buildLegacyChannelShutdownQueueUniqId,
  extractLegacyChannelShutdownOrgClaimUniqId,
  LEGACY_CHANNEL_SHUTDOWN_DATE,
  LEGACY_CHANNEL_SHUTDOWN_DATE_DISPLAY,
  LEGACY_CHANNEL_UPGRADE_COMMAND,
  LEGACY_CHANNEL_UPGRADE_EVENT,
  notifyLegacyChannelShutdown,
  notifyLegacyChannelShutdownForPassiveOverride,
  PASSIVE_OVERRIDE_SKIP_CACHE_TTL_MS,
  resetLegacyChannelShutdownSkipCacheForTests,
  resolveLegacyChannelShutdownStage,
  shouldSkipLegacyChannelShutdownForOverride,
} from '../backend/functions/_backend/plugin_runtime/utils/legacy_channel_shutdown.ts'
import { toAnalyticsEngineIndex } from '../backend/functions/_backend/plugin_runtime/utils/analyticsEngineWrite.ts'
import { lintAnalyticsEngineSql } from '../backend/functions/_backend/utils/analyticsEngineSqlLint.ts'
import {
  buildLegacyChannelAppDeviceVersionsAeQuery,
  checkLegacyChannelShutdownEligibility,
  evaluateLegacyChannelFleetShare,
} from '../backend/functions/_backend/utils/legacy_channel_shutdown_gate.ts'
import { bindPluginStateQueries, PluginStateMiss } from '../backend/functions/_backend/plugin_runtime/utils/pluginStateRegistry.ts'
import {
  buildPluginNotificationThrottleKey,
  PLUGIN_NOTIFICATION_QUEUE_PREFIX,
  resetPluginNotificationQueueMemoryForTests,
} from '../backend/functions/_backend/plugin_runtime/utils/plugin_notification_queue.ts'
import { getChannelDeviceOverridePg } from '../backend/functions/_backend/plugin_runtime/utils/pg.ts'
import { pgExecutor } from '../backend/functions/_backend/plugin_runtime/utils/pg_executor.ts'

describe('legacy channel shutdown schedule', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetPluginNotificationQueueMemoryForTests()
    resetLegacyChannelShutdownSkipCacheForTests()
  })

  it.each([
    ['2026-12-29T12:00:00Z', '90d', 'Action required', 93],
    ['2027-01-28T23:59:59Z', '90d', 'Action required', 63],
    ['2027-01-30T23:59:59Z', '90d', 'Action required', 61],
    ['2027-01-31T00:00:00Z', '60d', '60 days left', 60],
    ['2027-03-01T00:00:00Z', '60d', '31 days left', 31],
    ['2027-03-02T00:00:00Z', '30d', '30 days left', 30],
    ['2027-03-17T00:00:00Z', '30d', '15 days left', 15],
    ['2027-03-18T00:00:00Z', '14d', '14 days left', 14],
    ['2027-03-25T00:00:00Z', '7d', 'Final week', 7],
    ['2027-03-30T00:00:00Z', '2d', 'Final notice', 2],
    ['2027-03-31T23:59:59Z', '2d', 'Final day', 1],
    ['2027-04-01T00:00:00Z', 'past', 'Urgent', 0],
  ])('maps %s to stage %s', (iso, expectedId, expectedPrefix, expectedDays) => {
    const stage = resolveLegacyChannelShutdownStage(Date.parse(iso))
    expect(stage).toEqual({
      id: expectedId,
      urgencyPrefix: expectedPrefix,
      daysRemaining: expectedDays,
      uniqId: `legacy-channel-shutdown:${LEGACY_CHANNEL_SHUTDOWN_DATE}:${expectedId}`,
    })
  })

  it('builds complete event payload and queues one-time org notification per stage', async () => {
    const pending: Promise<unknown>[] = []
    const c = {
      executionCtx: {
        waitUntil: (promise: Promise<unknown>) => pending.push(promise),
      },
      env: {},
    } as any
    const pgDb = {} as any
    const nowMs = Date.parse('2026-12-29T12:00:00Z')
    const expectedStage = resolveLegacyChannelShutdownStage(nowMs)

    expect(buildLegacyChannelShutdownEventData({
      appId: 'com.example.app',
      channel: 'beta',
      pluginVersion: '7.33.0',
      source: 'channel_self_set',
    }, expectedStage)).toEqual({
      app_id: 'com.example.app',
      channel: 'beta',
      plugin_version: '7.33.0',
      cutoff_date: LEGACY_CHANNEL_SHUTDOWN_DATE,
      cutoff_date_display: LEGACY_CHANNEL_SHUTDOWN_DATE_DISPLAY,
      stage: '90d',
      days_remaining: expectedStage.daysRemaining,
      urgency_prefix: 'Action required',
      upgrade_command: LEGACY_CHANNEL_UPGRADE_COMMAND,
      source: 'channel_self_set',
    })

    notifyLegacyChannelShutdown(c, pgDb, {
      orgId: 'org-1',
      appId: 'com.example.app',
      channel: null,
      pluginVersion: undefined,
      source: 'updates_override',
    }, nowMs)
    await Promise.all(pending)

    expect(sendNotifToOrgMembersCachedMock).toHaveBeenCalledWith(
      c,
      LEGACY_CHANNEL_UPGRADE_EVENT,
      'channel_self_rejected',
      expect.objectContaining({
        app_id: 'com.example.app',
        channel: '',
        plugin_version: '',
        cutoff_date: LEGACY_CHANNEL_SHUTDOWN_DATE,
        cutoff_date_display: LEGACY_CHANNEL_SHUTDOWN_DATE_DISPLAY,
        stage: '90d',
        days_remaining: expectedStage.daysRemaining,
        urgency_prefix: 'Action required',
        upgrade_command: LEGACY_CHANNEL_UPGRADE_COMMAND,
        source: 'updates_override',
      }),
      'org-1',
      `legacy-channel-shutdown:${LEGACY_CHANNEL_SHUTDOWN_DATE}:90d:com.example.app`,
      '0 0 * * *',
      pgDb,
    )
  })

  it('scopes queue keys per app while extracting the shared per-org stage claim key', () => {
    const stageKey = `legacy-channel-shutdown:${LEGACY_CHANNEL_SHUTDOWN_DATE}:90d`
    expect(buildLegacyChannelShutdownQueueUniqId(stageKey, 'com.example.app')).toBe(`${stageKey}:com.example.app`)
    expect(buildLegacyChannelShutdownQueueUniqId(stageKey, '   ')).toBe(stageKey)
    expect(extractLegacyChannelShutdownOrgClaimUniqId(`${stageKey}:com.example.app`)).toBe(stageKey)
    expect(extractLegacyChannelShutdownOrgClaimUniqId(`${stageKey}:app:with:colons`)).toBe(stageKey)
    expect(extractLegacyChannelShutdownOrgClaimUniqId(stageKey)).toBe(stageKey)
    expect(extractLegacyChannelShutdownOrgClaimUniqId('custom-key')).toBe('custom-key')
  })
})

describe('shouldSkipLegacyChannelShutdownForOverride', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetPluginNotificationQueueMemoryForTests()
    resetLegacyChannelShutdownSkipCacheForTests()
  })

  it('short-circuits on explicit origin markers without invoking lookups', async () => {
    const lookup = vi.fn(() => Promise.resolve({ channelId: 42 }))
    const pgDb = {} as any

    expect(await shouldSkipLegacyChannelShutdownForOverride({
      pgDb,
      appId: 'com.example.app',
      deviceId: 'device-1',
      channelId: 42,
      isDeviceSelfSet: false,
      lookupChannelDeviceOverride: lookup,
    })).toBe(true)

    expect(await shouldSkipLegacyChannelShutdownForOverride({
      pgDb,
      appId: 'com.example.app',
      deviceId: 'device-1',
      channelId: 42,
      isDeviceSelfSet: true,
      lookupChannelDeviceOverride: lookup,
    })).toBe(false)

    expect(lookup).not.toHaveBeenCalled()
  })

  it('uses bound PluginStateQueries when present and defers reminder on PluginStateMiss', async () => {
    const lookup = vi.fn(() => Promise.resolve({ channelId: 42 }))
    const channelDeviceOverride = vi.fn()
    const pgDb = {} as any
    bindPluginStateQueries(pgDb, {
      appId: 'com.example.app',
      channelDeviceOverride,
    } as any)

    channelDeviceOverride.mockResolvedValueOnce({
      app_id: 'com.example.app',
      device_id: 'device-1',
      channel_id: { id: 42, allow_device_self_set: true, name: 'beta' },
    })
    expect(await shouldSkipLegacyChannelShutdownForOverride({
      pgDb,
      appId: 'com.example.app',
      deviceId: 'device-1',
      channelId: 42,
      lookupChannelDeviceOverride: lookup,
    })).toBe(true)

    channelDeviceOverride.mockResolvedValueOnce({
      app_id: 'com.example.app',
      device_id: 'device-1',
      channel_id: { id: 99, allow_device_self_set: true, name: 'other' },
    })
    expect(await shouldSkipLegacyChannelShutdownForOverride({
      pgDb,
      appId: 'com.example.app',
      deviceId: 'device-1',
      channelId: 42,
      lookupChannelDeviceOverride: lookup,
    })).toBe(false)

    channelDeviceOverride.mockResolvedValueOnce(null)
    expect(await shouldSkipLegacyChannelShutdownForOverride({
      pgDb,
      appId: 'com.example.app',
      deviceId: 'device-1',
      channelId: 42,
      lookupChannelDeviceOverride: lookup,
    })).toBe(false)

    channelDeviceOverride.mockRejectedValueOnce(new PluginStateMiss('device override not synced'))
    expect(await shouldSkipLegacyChannelShutdownForOverride({
      pgDb,
      appId: 'com.example.app',
      deviceId: 'device-1',
      channelId: 42,
      lookupChannelDeviceOverride: lookup,
    })).toBe(true)

    expect(lookup).not.toHaveBeenCalled()
  })

  it('uses fallback lookup when no PluginStateQueries are bound and defers reminder when origin is unverified', async () => {
    const pgDb = {} as any

    expect(await shouldSkipLegacyChannelShutdownForOverride({
      pgDb,
      appId: 'com.example.app',
      deviceId: 'device-1',
      channelId: 42,
    })).toBe(true)

    expect(await shouldSkipLegacyChannelShutdownForOverride({
      pgDb,
      appId: 'com.example.app',
      deviceId: 'device-1',
      channelId: 42,
      lookupChannelDeviceOverride: () => Promise.resolve({ channelId: 42 }),
    })).toBe(true)

    expect(await shouldSkipLegacyChannelShutdownForOverride({
      pgDb,
      appId: 'com.example.app',
      deviceId: 'device-1',
      channelId: 42,
      lookupChannelDeviceOverride: () => Promise.resolve({ channelId: 99 }),
    })).toBe(false)

    expect(await shouldSkipLegacyChannelShutdownForOverride({
      pgDb,
      appId: 'com.example.app',
      deviceId: 'device-1',
      channelId: 42,
      lookupChannelDeviceOverride: () => Promise.resolve(null),
    })).toBe(false)

    expect(await shouldSkipLegacyChannelShutdownForOverride({
      pgDb,
      appId: 'com.example.app',
      deviceId: 'device-1',
      channelId: 42,
      lookupChannelDeviceOverride: () => Promise.reject(new Error('replica down')),
    })).toBe(true)
  })

  it('runs notifyLegacyChannelShutdownForPassiveOverride synchronously for explicit flags and off-path for unmarked entries', async () => {
    const pending: Promise<unknown>[] = []
    const c = {
      executionCtx: { waitUntil: (promise: Promise<unknown>) => pending.push(promise) },
      env: {},
    } as any
    const pgDb = {} as any
    const input = {
      orgId: 'org-1',
      appId: 'com.example.app',
      channel: 'beta',
      pluginVersion: '7.33.0',
      source: 'updates_override' as const,
    }
    const lookup = vi.fn(() => Promise.resolve(null))

    notifyLegacyChannelShutdownForPassiveOverride(c, pgDb, input, {
      deviceId: 'device-1',
      channelId: 42,
      isDeviceSelfSet: false,
      lookupChannelDeviceOverride: lookup,
    })
    expect(lookup).not.toHaveBeenCalled()
    expect(sendNotifToOrgMembersCachedMock).not.toHaveBeenCalled()

    notifyLegacyChannelShutdownForPassiveOverride(c, pgDb, input, {
      deviceId: 'device-1',
      channelId: 42,
      isDeviceSelfSet: true,
      lookupChannelDeviceOverride: lookup,
    })
    await Promise.all(pending)
    expect(lookup).not.toHaveBeenCalled()
    expect(sendNotifToOrgMembersCachedMock).toHaveBeenCalledOnce()

    pending.length = 0
    sendNotifToOrgMembersCachedMock.mockClear()
    let resolveLookup!: (value: null) => void
    const deferredLookup = vi.fn(() => new Promise<null>((resolve) => {
      resolveLookup = resolve
    }))
    notifyLegacyChannelShutdownForPassiveOverride(c, pgDb, input, {
      deviceId: 'device-1',
      channelId: 42,
      lookupChannelDeviceOverride: deferredLookup,
    })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(deferredLookup).toHaveBeenCalledOnce()
    expect(sendNotifToOrgMembersCachedMock).not.toHaveBeenCalled()
    resolveLookup(null)
    await new Promise(resolve => setTimeout(resolve, 0))
    await Promise.all(pending)
    expect(sendNotifToOrgMembersCachedMock).toHaveBeenCalledOnce()
  })

  it('skips unmarked origin lookups when the reminder is already queued or throttled', async () => {
    resetPluginNotificationQueueMemoryForTests()
    const nowMs = Date.parse('2026-12-29T12:00:00Z')
    const stage = resolveLegacyChannelShutdownStage(nowMs)
    const queueUniqId = buildLegacyChannelShutdownQueueUniqId(stage.uniqId, 'com.example.app')
    const uniqHash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(queueUniqId))))
      .map(byte => byte.toString(16).padStart(2, '0'))
      .join('')
    const queueKey = `${PLUGIN_NOTIFICATION_QUEUE_PREFIX}org_members:org-1:${encodeURIComponent(LEGACY_CHANNEL_UPGRADE_EVENT)}:${uniqHash}`
    const throttleKey = buildPluginNotificationThrottleKey(queueKey)
    const input = {
      orgId: 'org-1',
      appId: 'com.example.app',
      channel: 'beta',
      pluginVersion: '7.33.0',
      source: 'updates_override' as const,
    }

    for (const seededKey of [throttleKey, queueKey]) {
      resetPluginNotificationQueueMemoryForTests()
      sendNotifToOrgMembersCachedMock.mockClear()
      const kv = new Map<string, string>([[seededKey, '1']])
      const store = { get: vi.fn(async (key: string) => kv.get(key) ?? null) }
      const pending: Promise<unknown>[] = []
      const lookup = vi.fn(() => Promise.resolve(null))
      const c = {
        env: { PLUGIN_NOTIFICATION_QUEUE: store },
        req: { url: 'https://api.capgo.test/updates' },
        get: () => 'req-1',
        executionCtx: { waitUntil: (promise: Promise<unknown>) => pending.push(promise) },
      } as any

      notifyLegacyChannelShutdownForPassiveOverride(c, {} as any, input, {
        deviceId: 'device-1',
        channelId: 42,
        lookupChannelDeviceOverride: lookup,
      }, nowMs)
      await new Promise(resolve => setTimeout(resolve, 10))
      await Promise.all(pending)
      expect(lookup).not.toHaveBeenCalled()
      expect(sendNotifToOrgMembersCachedMock).not.toHaveBeenCalled()
      const readsAfterFirst = store.get.mock.calls.length
      expect(readsAfterFirst).toBeGreaterThan(0)

      // Second call hits the in-isolate dedup cache with zero extra KV reads.
      pending.length = 0
      notifyLegacyChannelShutdownForPassiveOverride(c, {} as any, input, {
        deviceId: 'device-1',
        channelId: 42,
        lookupChannelDeviceOverride: lookup,
      }, nowMs)
      await new Promise(resolve => setTimeout(resolve, 10))
      await Promise.all(pending)
      expect(store.get).toHaveBeenCalledTimes(readsAfterFirst)
      expect(lookup).not.toHaveBeenCalled()
      expect(sendNotifToOrgMembersCachedMock).not.toHaveBeenCalled()
    }
  })

  it('briefly caches skipped unmarked passive override checks until TTL expiry', async () => {
    const startMs = Date.parse('2026-12-29T12:00:00Z')
    const store = { get: vi.fn(async () => null) }
    const lookup = vi.fn(async () => ({ channelId: 42 }))
    const c = {
      env: { PLUGIN_NOTIFICATION_QUEUE: store },
      req: { url: 'https://api.capgo.test/updates' },
      get: () => 'req-1',
    } as any
    const input = {
      orgId: 'org-1',
      appId: 'com.example.app',
      channel: 'beta',
      pluginVersion: '7.33.0',
      source: 'updates_override' as const,
    }

    for (let i = 0; i < 5; i++) {
      notifyLegacyChannelShutdownForPassiveOverride(c, {} as any, input, {
        deviceId: 'device-1',
        channelId: 42,
        lookupChannelDeviceOverride: lookup,
      }, startMs + i * 1_000)
      await new Promise(resolve => setTimeout(resolve, 10))
    }

    expect(lookup).toHaveBeenCalledTimes(1)
    expect(store.get).toHaveBeenCalledTimes(2)
    expect(sendNotifToOrgMembersCachedMock).not.toHaveBeenCalled()

    // Once TTL expires, the skip cache entry is cleared and the check runs again.
    notifyLegacyChannelShutdownForPassiveOverride(c, {} as any, input, {
      deviceId: 'device-1',
      channelId: 42,
      lookupChannelDeviceOverride: lookup,
    }, startMs + PASSIVE_OVERRIDE_SKIP_CACHE_TTL_MS)
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(lookup).toHaveBeenCalledTimes(2)
    expect(store.get).toHaveBeenCalledTimes(4)
  })
})

describe('getChannelDeviceOverridePg rethrowErrors option', () => {
  it('returns null by default on query failure and rethrows when rethrowErrors is true', async () => {
    const failingPgDb = pgExecutor({
      query: vi.fn().mockRejectedValue(new Error('replica down')),
    } as any)
    const c = {
      get: () => undefined,
      env: {},
      req: { raw: { cf: undefined }, method: 'GET', path: '/', header: () => undefined },
      res: { headers: new Headers() },
    } as any

    expect(await getChannelDeviceOverridePg(c, 'com.example.app', 'device-1', failingPgDb)).toBeNull()
    await expect(
      getChannelDeviceOverridePg(c, 'com.example.app', 'device-1', failingPgDb, { rethrowErrors: true }),
    ).rejects.toThrow('replica down')
  })
})

describe('legacy channel shutdown >=70% fleet gate', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('builds a lint-clean Analytics Engine query with escaped index hashing', () => {
    const start = new Date('2026-11-30T00:00:00Z')
    const end = new Date('2026-12-30T00:00:00Z')
    const quotedQuery = buildLegacyChannelAppDeviceVersionsAeQuery("com.example.o'reilly", start, end)
    expect(lintAnalyticsEngineSql(quotedQuery)).toEqual([])
    expect(quotedQuery).toContain("index1 = 'com.example.o''reilly'")
    expect(quotedQuery).toContain("timestamp >= toDateTime('2026-11-30 00:00:00')")
    expect(quotedQuery).toContain("timestamp < toDateTime('2026-12-30 00:00:00')")

    const longAppId = `com.example.${'a'.repeat(120)}`
    const hashedQuery = buildLegacyChannelAppDeviceVersionsAeQuery(longAppId, start, end)
    expect(lintAnalyticsEngineSql(hashedQuery)).toEqual([])
    expect(hashedQuery).toContain(`index1 = '${toAnalyticsEngineIndex(longAppId)}'`)
  })

  it('evaluates the exact 70% threshold across mixed plugin versions and sample weights', () => {
    expect(evaluateLegacyChannelFleetShare([])).toEqual({
      eligible: false,
      legacyDevices: 0,
      totalDevices: 0,
      legacyShare: 0,
      legacySharePct: 0,
    })

    expect(evaluateLegacyChannelFleetShare([
      { plugin_version: '7.33.0', device_count: 7 },
      { plugin_version: '7.34.0', device_count: 3 },
    ])).toEqual({
      eligible: true,
      legacyDevices: 7,
      totalDevices: 10,
      legacyShare: 0.7,
      legacySharePct: 70,
    })

    expect(evaluateLegacyChannelFleetShare([
      { plugin_version: '5.33.9', device_count: '69' },
      { plugin_version: '5.34.0', device_count: '31' },
    ])).toEqual({
      eligible: false,
      legacyDevices: 69,
      totalDevices: 100,
      legacyShare: 0.69,
      legacySharePct: 69,
    })

    expect(evaluateLegacyChannelFleetShare([
      { plugin_version: '0.0.0', device_count: 40.4 },
      { plugin_version: '6.33.2', device_count: 30.6 },
      { plugin_version: '8.0.0', device_count: 20 },
      { plugin_version: 'invalid-version', device_count: 9 },
      { plugin_version: '', device_count: 100 },
      { plugin_version: '7.33.0', device_count: 0 },
      { plugin_version: '7.33.0', device_count: -5 },
    ])).toEqual({
      eligible: true,
      legacyDevices: 71,
      totalDevices: 100,
      legacyShare: 0.71,
      legacySharePct: 71,
    })
  })

  it('fails closed on missing credentials and errors, and returns eligibility for valid AE rows', async () => {
    const origToken = process.env.CF_ANALYTICS_TOKEN
    const origAccountId = process.env.CF_ACCOUNT_ANALYTICS_ID
    try {
      delete process.env.CF_ANALYTICS_TOKEN
      delete process.env.CF_ACCOUNT_ANALYTICS_ID
      const emptyEnvCtx = { env: {}, get: () => 'req-1' } as any
      expect(await checkLegacyChannelShutdownEligibility(emptyEnvCtx, 'com.example.app')).toEqual({
        status: 'analytics_unavailable',
      })
      expect(runQueryToCFAMock).not.toHaveBeenCalled()

      process.env.CF_ANALYTICS_TOKEN = 'tok'
      process.env.CF_ACCOUNT_ANALYTICS_ID = 'acct'
      const configuredCtx = {
        env: { CF_ANALYTICS_TOKEN: 'tok', CF_ACCOUNT_ANALYTICS_ID: 'acct' },
        get: () => 'req-1',
      } as any

      expect(await checkLegacyChannelShutdownEligibility(configuredCtx, '   ')).toEqual({
        status: 'below_threshold',
        eligible: false,
        legacyDevices: 0,
        totalDevices: 0,
        legacyShare: 0,
        legacySharePct: 0,
      })
      expect(runQueryToCFAMock).not.toHaveBeenCalled()

      runQueryToCFAMock.mockResolvedValueOnce([
        { plugin_version: '6.27.0', device_count: 80 },
        { plugin_version: '8.0.0', device_count: 20 },
      ])
      expect(await checkLegacyChannelShutdownEligibility(configuredCtx, 'com.example.app', new Date('2026-12-30T00:00:00Z'))).toEqual({
        status: 'eligible',
        eligible: true,
        legacyDevices: 80,
        totalDevices: 100,
        legacyShare: 0.8,
        legacySharePct: 80,
      })

      runQueryToCFAMock.mockResolvedValueOnce([
        { plugin_version: '6.27.0', device_count: 20 },
        { plugin_version: '8.0.0', device_count: 80 },
      ])
      expect(await checkLegacyChannelShutdownEligibility(configuredCtx, 'com.example.app', new Date('2026-12-30T00:00:00Z'))).toEqual({
        status: 'below_threshold',
        eligible: false,
        legacyDevices: 20,
        totalDevices: 100,
        legacyShare: 0.2,
        legacySharePct: 20,
      })

      runQueryToCFAMock.mockRejectedValueOnce(new Error('ae timeout'))
      expect(await checkLegacyChannelShutdownEligibility(configuredCtx, 'com.example.app', new Date('2026-12-30T00:00:00Z'))).toEqual({
        status: 'error',
      })
    }
    finally {
      if (origToken === undefined)
        delete process.env.CF_ANALYTICS_TOKEN
      else
        process.env.CF_ANALYTICS_TOKEN = origToken
      if (origAccountId === undefined)
        delete process.env.CF_ACCOUNT_ANALYTICS_ID
      else
        process.env.CF_ACCOUNT_ANALYTICS_ID = origAccountId
    }
  })
})
