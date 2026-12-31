import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { closeClientMock, hasNotifOrgClaimMock, sendNotifOrgMock, sendNotifToOrgMembersOnceMock, checkLegacyChannelShutdownEligibilityMock } = vi.hoisted(() => ({
  closeClientMock: vi.fn(),
  hasNotifOrgClaimMock: vi.fn(),
  sendNotifOrgMock: vi.fn(),
  sendNotifToOrgMembersOnceMock: vi.fn(),
  checkLegacyChannelShutdownEligibilityMock: vi.fn(),
}))

vi.mock('../backend/functions/_backend/utils/logging.ts', () => ({
  cloudlog: vi.fn(),
  cloudlogErr: vi.fn(),
  serializeError: vi.fn(error => error),
}))

vi.mock('../backend/functions/_backend/utils/notifications.ts', () => ({
  hasNotifOrgClaim: hasNotifOrgClaimMock,
  sendNotifOrgWithResult: sendNotifOrgMock,
}))

vi.mock('../backend/functions/_backend/utils/legacy_channel_shutdown_gate.ts', () => ({
  checkLegacyChannelShutdownEligibility: checkLegacyChannelShutdownEligibilityMock,
}))

vi.mock('../backend/functions/_backend/utils/org_email_notifications.ts', () => ({
  sendNotifToOrgMembersOnceWithResult: sendNotifToOrgMembersOnceMock,
}))

vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({
  closeClient: closeClientMock,
  getPgExecutor: vi.fn(pgClient => ({ pgClient })),
  getPgClient: vi.fn(() => ({ id: 'pg-client' })),
}))

const API_SECRET = 'testsecret'
const originalApiSecret = process.env.API_SECRET

function orgQueueItem() {
  return {
    type: 'org' as const,
    eventName: 'org:missing_payment',
    eventData: { app_id: 'com.test.app' },
    orgId: 'org-1',
    uniqId: 'com.test.app',
    cron: '0 0 * * 1',
    managementEmail: 'owner@example.com',
    enqueuedAt: new Date().toISOString(),
  }
}

function orgMembersQueueItem() {
  return {
    type: 'org_members' as const,
    eventName: 'device:channel_self_set_rejected',
    preferenceKey: 'channel_self_rejected' as const,
    eventData: { app_id: 'com.test.app' },
    orgId: 'org-1',
    uniqId: 'com.test.app',
    cron: '0 0 * * 0',
    audience: 'admins' as const,
    enqueuedAt: new Date().toISOString(),
  }
}

function legacyChannelShutdownQueueItem(appId = 'com.test.app') {
  return {
    type: 'org_members' as const,
    eventName: 'plugin:legacy_channel_upgrade',
    preferenceKey: 'channel_self_rejected' as const,
    eventData: { app_id: appId, channel: 'beta', plugin_version: '7.33.0', stage: '90d' },
    orgId: 'org-1',
    uniqId: `legacy-channel-shutdown:2027-03-31:90d:${appId}`,
    cron: '0 0 * * *',
    audience: 'admins' as const,
    enqueuedAt: new Date().toISOString(),
  }
}

async function requestPluginNotifications(items: unknown[]) {
  const { app } = await import('../backend/functions/_backend/triggers/plugin_notifications.ts')
  return await app.request('http://local/', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'apisecret': API_SECRET,
    },
    body: JSON.stringify({ items }),
  })
}

describe('plugin notification trigger', () => {
  beforeEach(() => {
    process.env.API_SECRET = API_SECRET
    closeClientMock.mockResolvedValue(undefined)
    hasNotifOrgClaimMock.mockReset()
    sendNotifOrgMock.mockReset()
    sendNotifToOrgMembersOnceMock.mockReset()
    checkLegacyChannelShutdownEligibilityMock.mockReset()
  })

  afterEach(() => {
    vi.clearAllMocks()
    if (originalApiSecret === undefined)
      delete process.env.API_SECRET
    else
      process.env.API_SECRET = originalApiSecret
  })

  it('returns non-2xx when a queued org notification is not delivered', async () => {
    sendNotifOrgMock.mockResolvedValue({ sent: false })

    const response = await requestPluginNotifications([orgQueueItem()])
    const body = await response.text()

    expect(response.status).toBe(500)
    expect(body).toContain('Plugin notification batch failed')
    expect(sendNotifOrgMock).toHaveBeenCalledTimes(1)
    expect(closeClientMock).toHaveBeenCalledTimes(1)
  })

  it('settles a queued org notification that was dropped because the org has paid', async () => {
    sendNotifOrgMock.mockResolvedValue({ sent: false, skipped: 'plan_valid' })

    const response = await requestPluginNotifications([orgQueueItem()])
    const body = await response.json() as { failed: number, processed: number, results: Array<{ reason?: string, status: string }> }

    expect(response.status).toBe(200)
    expect(body).toMatchObject({ processed: 1, failed: 0 })
    expect(body.results).toEqual([{ status: 'settled', reason: 'plan_valid' }])
  })

  it('accepts queued org notifications that are already throttled by cron', async () => {
    const lastSendAt = new Date().toISOString()
    sendNotifOrgMock.mockResolvedValue({ sent: false, lastSendAt })

    const response = await requestPluginNotifications([orgQueueItem()])
    const body = await response.json() as { failed: number, processed: number, results: Array<{ lastSendAt?: string, status: string }>, throttled: number }

    expect(response.status).toBe(200)
    expect(body).toMatchObject({ processed: 1, failed: 0, throttled: 1 })
    expect(body.results).toEqual([{ status: 'throttled', lastSendAt }])
  })

  it('returns persisted claim lastSendAt when a queued org notification is delivered', async () => {
    const claimedAt = '2026-06-07T23:59:59.000Z'
    sendNotifOrgMock.mockResolvedValue({ sent: true, lastSendAt: claimedAt })

    const response = await requestPluginNotifications([orgQueueItem()])
    const body = await response.json() as { failed: number, processed: number, results: Array<{ lastSendAt?: string, status: string }>, throttled: number }

    expect(response.status).toBe(200)
    expect(body).toMatchObject({ processed: 1, failed: 0, throttled: 0 })
    expect(body.results).toEqual([{ status: 'delivered', lastSendAt: claimedAt }])
  })

  it('accepts delivered org member notifications after durable per-recipient delivery', async () => {
    sendNotifToOrgMembersOnceMock.mockResolvedValue('sent')

    const response = await requestPluginNotifications([orgMembersQueueItem()])
    const body = await response.json() as { failed: number, processed: number, results: Array<{ reason?: string, status: string }> }

    expect(response.status).toBe(200)
    expect(body).toMatchObject({ processed: 1, failed: 0 })
    expect(body.results).toEqual([{ status: 'delivered' }])
    expect(sendNotifToOrgMembersOnceMock).toHaveBeenCalledTimes(1)
    expect(sendNotifToOrgMembersOnceMock).toHaveBeenCalledWith(
      expect.anything(),
      'device:channel_self_set_rejected',
      'channel_self_rejected',
      { app_id: 'com.test.app' },
      'org-1',
      'com.test.app',
      expect.objectContaining({ pgClient: { id: 'pg-client' } }),
      'admins',
    )
  })

  it.each(['already_claimed', 'no_recipients', 'org_not_found'] as const)('settles org member notifications that can never be delivered (%s)', async (outcome) => {
    sendNotifToOrgMembersOnceMock.mockResolvedValue(outcome)

    const response = await requestPluginNotifications([orgMembersQueueItem()])
    const body = await response.json() as { failed: number, processed: number, results: Array<{ reason?: string, status: string }> }

    expect(response.status).toBe(200)
    expect(body).toMatchObject({ processed: 1, failed: 0 })
    expect(body.results).toEqual([{ status: 'settled', reason: outcome }])
  })

  it('keeps transient org member notification failures retryable', async () => {
    sendNotifToOrgMembersOnceMock.mockResolvedValue('failed')

    const response = await requestPluginNotifications([orgMembersQueueItem()])
    const body = await response.text()

    expect(response.status).toBe(500)
    expect(body).toContain('Plugin notification batch failed')
  })

  it('returns non-2xx when durable org member notification processing throws', async () => {
    sendNotifToOrgMembersOnceMock.mockRejectedValue(new Error('bento unavailable'))

    const response = await requestPluginNotifications([orgMembersQueueItem()])
    const body = await response.text()

    expect(response.status).toBe(500)
    expect(body).toContain('Plugin notification batch failed')
    expect(closeClientMock).toHaveBeenCalledTimes(1)
  })

  it('returns an ok no-op for empty batches', async () => {
    const response = await requestPluginNotifications([])
    const body = await response.json() as { processed: number, failed: number }

    expect(response.status).toBe(200)
    expect(body).toMatchObject({ processed: 0, failed: 0 })
    expect(sendNotifOrgMock).not.toHaveBeenCalled()
    expect(closeClientMock).not.toHaveBeenCalled()
  })

  it('filters invalid queued items without opening a database client', async () => {
    const response = await requestPluginNotifications([{ type: 'org', orgId: 'org-1' }])
    const body = await response.json() as { processed: number, failed: number, invalid: number }

    expect(response.status).toBe(200)
    expect(body).toMatchObject({ processed: 0, failed: 0, invalid: 1 })
    expect(sendNotifOrgMock).not.toHaveBeenCalled()
    expect(closeClientMock).not.toHaveBeenCalled()
  })

  it('rejects batches above the maximum size', async () => {
    const response = await requestPluginNotifications(Array.from({ length: 101 }, orgQueueItem))
    const body = await response.text()

    expect(response.status).toBe(400)
    expect(body).toContain('Too many plugin notification items')
    expect(sendNotifOrgMock).not.toHaveBeenCalled()
  })

  it('processes batch items concurrently up to PLUGIN_NOTIFICATION_DELIVERY_CONCURRENCY while preserving result order', async () => {
    const { PLUGIN_NOTIFICATION_DELIVERY_CONCURRENCY } = await import('../backend/functions/_backend/triggers/plugin_notifications.ts')
    let active = 0
    let maxActive = 0
    sendNotifOrgMock.mockImplementation(async (_c: unknown, eventName: string) => {
      active++
      maxActive = Math.max(maxActive, active)
      const index = Number(eventName.split('-')[1])
      // Finish higher indices sooner to prove results stay index-aligned.
      const delayMs = Math.max(1, 20 - index * 2)
      await new Promise(resolve => setTimeout(resolve, delayMs))
      active--
      if (index === 3)
        return { sent: false }
      return { sent: true, lastSendAt: `2026-06-07T00:00:0${index}.000Z` }
    })

    const items = Array.from({ length: 10 }, (_, index) => ({
      ...orgQueueItem(),
      eventName: `event-${index}`,
      uniqId: `uniq-${index}`,
    }))

    const { deliverQueuedPluginNotifications } = await import('../backend/functions/_backend/triggers/plugin_notifications.ts')
    const result = await deliverQueuedPluginNotifications({ get: () => 'req-1' } as any, items)

    expect(maxActive).toBeGreaterThan(1)
    expect(maxActive).toBeLessThanOrEqual(PLUGIN_NOTIFICATION_DELIVERY_CONCURRENCY)
    expect(result).toMatchObject({ processed: 9, failed: 1, throttled: 0, invalid: 0 })
    expect(result.results).toHaveLength(10)
    expect(result.results[3]).toEqual({ status: 'failed' })
    expect(result.results[0]).toEqual({ status: 'delivered', lastSendAt: '2026-06-07T00:00:00.000Z' })
    expect(result.results[9]).toEqual({ status: 'delivered', lastSendAt: '2026-06-07T00:00:09.000Z' })
    expect(closeClientMock).toHaveBeenCalledTimes(1)
  })

  it('settles legacy channel shutdown notification as already_claimed without querying Analytics Engine', async () => {
    hasNotifOrgClaimMock.mockResolvedValue(true)

    const response = await requestPluginNotifications([legacyChannelShutdownQueueItem()])
    const body = await response.json() as { processed: number, failed: number, results: Array<{ status: string, reason?: string }> }

    expect(response.status).toBe(200)
    expect(body).toMatchObject({ processed: 1, failed: 0 })
    expect(body.results).toEqual([{ status: 'settled', reason: 'already_claimed' }])
    expect(hasNotifOrgClaimMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ pgClient: { id: 'pg-client' } }),
      'plugin:legacy_channel_upgrade',
      'org-1',
      'legacy-channel-shutdown:2027-03-31:90d',
    )
    expect(checkLegacyChannelShutdownEligibilityMock).not.toHaveBeenCalled()
    expect(sendNotifToOrgMembersOnceMock).not.toHaveBeenCalled()
  })

  it('retries legacy channel shutdown notification when org claim lookup fails', async () => {
    hasNotifOrgClaimMock.mockResolvedValue(null)

    const response = await requestPluginNotifications([legacyChannelShutdownQueueItem()])
    expect(response.status).toBe(500)
    expect(checkLegacyChannelShutdownEligibilityMock).not.toHaveBeenCalled()
    expect(sendNotifToOrgMembersOnceMock).not.toHaveBeenCalled()
  })

  it.each([
    ['below_threshold', 'below_legacy_threshold'],
    ['analytics_unavailable', 'analytics_unavailable'],
  ] as const)('settles legacy channel shutdown notification when gate returns %s', async (gateStatus, expectedReason) => {
    hasNotifOrgClaimMock.mockResolvedValue(false)
    checkLegacyChannelShutdownEligibilityMock.mockResolvedValue(
      gateStatus === 'below_threshold'
        ? { status: 'below_threshold', eligible: false, legacyDevices: 20, totalDevices: 100, legacyShare: 0.2, legacySharePct: 20 }
        : { status: 'analytics_unavailable' },
    )

    const response = await requestPluginNotifications([legacyChannelShutdownQueueItem()])
    const body = await response.json() as { processed: number, failed: number, results: Array<{ status: string, reason?: string }> }

    expect(response.status).toBe(200)
    expect(body).toMatchObject({ processed: 1, failed: 0 })
    expect(body.results).toEqual([{ status: 'settled', reason: expectedReason }])
    expect(sendNotifToOrgMembersOnceMock).not.toHaveBeenCalled()
  })

  it('retries legacy channel shutdown notification when Analytics Engine check errors', async () => {
    hasNotifOrgClaimMock.mockResolvedValue(false)
    checkLegacyChannelShutdownEligibilityMock.mockResolvedValue({ status: 'error' })

    const response = await requestPluginNotifications([legacyChannelShutdownQueueItem()])
    expect(response.status).toBe(500)
    expect(sendNotifToOrgMembersOnceMock).not.toHaveBeenCalled()
  })

  it('delivers legacy channel shutdown notification under the per-org stage claim key with fleet stats when >=70% eligible', async () => {
    hasNotifOrgClaimMock.mockResolvedValue(false)
    checkLegacyChannelShutdownEligibilityMock.mockResolvedValue({
      status: 'eligible',
      eligible: true,
      legacyDevices: 85,
      totalDevices: 100,
      legacyShare: 0.85,
      legacySharePct: 85,
    })
    sendNotifToOrgMembersOnceMock.mockResolvedValue('sent')

    const response = await requestPluginNotifications([legacyChannelShutdownQueueItem('com.example.heavy')])
    const body = await response.json() as { processed: number, failed: number, results: Array<{ status: string }> }

    expect(response.status).toBe(200)
    expect(body).toMatchObject({ processed: 1, failed: 0 })
    expect(body.results).toEqual([{ status: 'delivered' }])
    expect(sendNotifToOrgMembersOnceMock).toHaveBeenCalledWith(
      expect.anything(),
      'plugin:legacy_channel_upgrade',
      'channel_self_rejected',
      {
        app_id: 'com.example.heavy',
        channel: 'beta',
        plugin_version: '7.33.0',
        stage: '90d',
        legacy_device_share_pct: 85,
        legacy_device_count: 85,
        total_device_count: 100,
      },
      'org-1',
      'legacy-channel-shutdown:2027-03-31:90d',
      expect.objectContaining({ pgClient: { id: 'pg-client' } }),
      'admins',
      { recordDelivery: true },
    )
  })
})
