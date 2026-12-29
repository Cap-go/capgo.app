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
} from '../backend/functions/_backend/plugin_runtime/utils/legacy_channel_shutdown.ts'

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
