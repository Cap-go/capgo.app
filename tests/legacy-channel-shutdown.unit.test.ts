import { beforeEach, describe, expect, it, vi } from 'vitest'

const { sendNotifToOrgMembersCachedMock } = vi.hoisted(() => ({
  sendNotifToOrgMembersCachedMock: vi.fn(() => Promise.resolve(true)),
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/org_email_notifications.ts', () => ({
  sendNotifToOrgMembersCached: sendNotifToOrgMembersCachedMock,
}))

import {
  buildLegacyChannelShutdownEventData,
  LEGACY_CHANNEL_SHUTDOWN_DATE,
  LEGACY_CHANNEL_SHUTDOWN_DATE_DISPLAY,
  LEGACY_CHANNEL_UPGRADE_COMMAND,
  LEGACY_CHANNEL_UPGRADE_EVENT,
  notifyLegacyChannelShutdown,
  resolveLegacyChannelShutdownStage,
  shouldSkipLegacyChannelShutdownForOverride,
} from '../backend/functions/_backend/plugin_runtime/utils/legacy_channel_shutdown.ts'
import { bindPluginStateQueries, PluginStateMiss } from '../backend/functions/_backend/plugin_runtime/utils/pluginStateRegistry.ts'
import { getChannelDeviceOverridePg } from '../backend/functions/_backend/plugin_runtime/utils/pg.ts'
import { pgExecutor } from '../backend/functions/_backend/plugin_runtime/utils/pg_executor.ts'

describe('legacy channel shutdown schedule', () => {
  beforeEach(() => {
    vi.clearAllMocks()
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
      `legacy-channel-shutdown:${LEGACY_CHANNEL_SHUTDOWN_DATE}:90d`,
      '0 0 * * *',
      pgDb,
    )
  })
})

describe('shouldSkipLegacyChannelShutdownForOverride', () => {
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
