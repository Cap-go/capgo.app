import type { QueueHealthThresholds, QueueMetrics } from '../backend/functions/_backend/public/queue_health.ts'
import { createHmac } from 'node:crypto'
import { Hono } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ARCHIVE_RECENT_WINDOW_SECONDS,
  ARCHIVE_STALE_SECONDS,
  buildQueueHealthCriteria,
  buildQueueIntervalMap,
  cronTaskIntervalSeconds,
  DEFAULT_ARCHIVE_RECENT_THRESHOLD,
  DEFAULT_NEVER_READ_STALE_SECONDS,
  DEFAULT_QUEUE_DEPTH_THRESHOLD,
  evaluateQueueHealth,
  isSafeQueueName,
  MIN_NEVER_READ_STALE_SECONDS,
  NEVER_READ_INTERVAL_MULTIPLIER,
  parseCronQueueTargets,
  resolveNeverReadStaleSeconds,
  STUCK_READ_CT_THRESHOLD,
} from '../backend/functions/_backend/public/queue_health.ts'
import {
  buildQueueHealthDeliveryId,
  buildQueueHealthErrorWebhookPayload,
  buildQueueUnhealthyWebhookPayload,
  dispatchQueueHealthWebhook,
  QUEUE_HEALTH_HUB_EVENT_TYPE,
  QUEUE_HEALTH_HUB_SUBSCRIBER_NAME,
  sendQueueHealthAlertWebhook,
} from '../backend/functions/_backend/public/queue_health_webhook.ts'

const thresholds: QueueHealthThresholds = {
  stuck_read_ct: STUCK_READ_CT_THRESHOLD,
  archive_stale_seconds: ARCHIVE_STALE_SECONDS,
  archive_recent_window_seconds: ARCHIVE_RECENT_WINDOW_SECONDS,
  archive_recent_threshold: DEFAULT_ARCHIVE_RECENT_THRESHOLD,
  queue_depth_threshold: DEFAULT_QUEUE_DEPTH_THRESHOLD,
  default_never_read_stale_seconds: DEFAULT_NEVER_READ_STALE_SECONDS,
  min_never_read_stale_seconds: MIN_NEVER_READ_STALE_SECONDS,
  never_read_interval_multiplier: NEVER_READ_INTERVAL_MULTIPLIER,
}

function createMetrics(overrides: Partial<QueueMetrics> = {}): QueueMetrics {
  return {
    queue_name: 'on_version_update',
    queue_table_exists: true,
    archive_table_exists: true,
    queue_count: 0,
    never_read_count: 0,
    never_read_stale_count: 0,
    stuck_count: 0,
    max_read_ct: null,
    oldest_message_age_seconds: null,
    archive_count: 0,
    archive_stale_count: 0,
    archive_recent_count: 0,
    oldest_archive_age_seconds: null,
    expected_interval_seconds: 10,
    never_read_stale_seconds: 300,
    ...overrides,
  }
}

describe('queue_health helpers', () => {
  it.concurrent('accepts only safe pgmq queue names', () => {
    expect(isSafeQueueName('on_version_update')).toBe(true)
    expect(isSafeQueueName('q;drop table')).toBe(false)
    expect(isSafeQueueName('a-b')).toBe(false)
  })

  it.concurrent('parses cron queue targets from arrays and json strings', () => {
    expect(parseCronQueueTargets(['webhook_delivery', 'bad-name', 1])).toEqual(['webhook_delivery'])
    expect(parseCronQueueTargets('["on_app_create","on_app_delete"]')).toEqual(['on_app_create', 'on_app_delete'])
    expect(parseCronQueueTargets('cron_email')).toEqual(['cron_email'])
  })

  it.concurrent('derives cron intervals and picks the fastest schedule per queue', () => {
    expect(cronTaskIntervalSeconds({ second_interval: 10 })).toBe(10)
    expect(cronTaskIntervalSeconds({ minute_interval: 5 })).toBe(300)
    expect(cronTaskIntervalSeconds({ hour_interval: 2 })).toBe(7200)
    expect(cronTaskIntervalSeconds({ run_at_hour: 3 })).toBe(86400)
    expect(cronTaskIntervalSeconds({ run_at_hour: 12, run_on_dow: 6 })).toBe(7 * 24 * 60 * 60)
    expect(cronTaskIntervalSeconds({ run_at_hour: 12, run_on_day: 1 })).toBe(31 * 24 * 60 * 60)

    const intervals = buildQueueIntervalMap([
      {
        task_type: 'function_queue',
        target: '["on_version_update"]',
        second_interval: 10,
      },
      {
        task_type: 'function_queue',
        target: ['on_version_update', 'cron_email'],
        hour_interval: 2,
      },
      {
        task_type: 'function',
        target: '["ignored"]',
        second_interval: 10,
      },
    ])

    expect(intervals.get('on_version_update')).toBe(10)
    expect(intervals.get('cron_email')).toBe(7200)
    expect(intervals.has('ignored')).toBe(false)
  })

  it.concurrent('allows paced email batches to drain but still bounds unread time', () => {
    const drainSeconds = Math.ceil(500 / 4) * 10
    const staleSeconds = resolveNeverReadStaleSeconds(10, thresholds, 'cron_email')
    expect(staleSeconds).toBeGreaterThan(drainSeconds)
    expect(staleSeconds).toBe(3600)
    expect(resolveNeverReadStaleSeconds(10, thresholds, 'cron_stat_app')).toBe(300)
    expect(resolveNeverReadStaleSeconds(7200, thresholds, 'cron_email')).toBe(21600)
  })

  it.concurrent('resolves never-read stale threshold from cron interval with a floor', () => {
    expect(resolveNeverReadStaleSeconds(null, thresholds)).toBe(DEFAULT_NEVER_READ_STALE_SECONDS)
    expect(resolveNeverReadStaleSeconds(10, thresholds)).toBe(MIN_NEVER_READ_STALE_SECONDS)
    expect(resolveNeverReadStaleSeconds(7200, thresholds)).toBe(21600)
  })
})

describe('evaluateQueueHealth', () => {
  it.concurrent('marks a clean queue healthy', () => {
    const result = evaluateQueueHealth(createMetrics(), thresholds)
    expect(result.status).toBe('ok')
    expect(result.reasons).toEqual([])
  })

  it.concurrent('fails when unread messages sit too long', () => {
    const result = evaluateQueueHealth(createMetrics({
      never_read_stale_count: 3,
      never_read_count: 3,
      oldest_message_age_seconds: 900,
    }), thresholds)

    expect(result.status).toBe('ko')
    expect(result.reasons).toContain('never_read_stale')
    expect(result.reason_details.never_read_stale).toContain('read_ct=0')
  })

  it.concurrent('fails when messages are stuck with high read_ct', () => {
    const result = evaluateQueueHealth(createMetrics({
      stuck_count: 2,
      max_read_ct: 12,
    }), thresholds)

    expect(result.status).toBe('ko')
    expect(result.reasons).toContain('stuck_high_read_ct')
    expect(result.reason_details.stuck_high_read_ct).toContain('read_ct > 5')
  })

  it.concurrent('fails when archive cleanup is lagging or archive is ramping', () => {
    const stale = evaluateQueueHealth(createMetrics({
      archive_stale_count: 10,
      archive_count: 10,
    }), thresholds)
    expect(stale.reasons).toContain('archive_stale')

    const ramp = evaluateQueueHealth(createMetrics({
      archive_recent_count: DEFAULT_ARCHIVE_RECENT_THRESHOLD + 1,
    }), thresholds)
    expect(ramp.reasons).toContain('archive_ramping')
    expect(ramp.reason_details.archive_ramping).toContain('archived in the last')
  })

  it.concurrent('fails when queue or archive tables are missing', () => {
    const result = evaluateQueueHealth(createMetrics({
      queue_table_exists: false,
      archive_table_exists: false,
    }), thresholds)

    expect(result.status).toBe('ko')
    expect(result.reasons).toEqual(expect.arrayContaining([
      'missing_queue_table',
      'missing_archive_table',
    ]))
  })

  it.concurrent('fails when queue depth exceeds the threshold', () => {
    const result = evaluateQueueHealth(createMetrics({
      queue_count: DEFAULT_QUEUE_DEPTH_THRESHOLD + 1,
    }), thresholds)

    expect(result.status).toBe('ko')
    expect(result.reasons).toContain('queue_depth_exceeded')
    expect(result.reason_details.queue_depth_exceeded).toContain(String(DEFAULT_QUEUE_DEPTH_THRESHOLD))
  })

  it.concurrent('documents healthy and unhealthy criteria', () => {
    const criteria = buildQueueHealthCriteria(thresholds)
    expect(criteria.never_read_stale.healthy_when).toContain('measured from vt')
    expect(criteria.never_read_stale.healthy_when).toContain('read_ct=0')
    expect(criteria.archive_stale.unhealthy_when).toContain('ramping')
    expect(criteria.stuck_high_read_ct.threshold).toBe(STUCK_READ_CT_THRESHOLD)
    expect(criteria.stuck_high_read_ct.healthy_when).toContain('hard max retries = 5')
  })
})

function createUnhealthyResult(queueName: string, reasons: string[], count = 2) {
  return {
    queue_name: queueName,
    reasons,
    reason_details: Object.fromEntries(reasons.map(reason => [reason, `${count} issues for ${reason}`])),
    queue_count: count,
    never_read_count: count,
    never_read_stale_count: count,
    stuck_count: 0,
    max_read_ct: 0,
    oldest_message_age_seconds: 400,
    archive_count: 0,
    archive_stale_count: 0,
    archive_recent_count: 0,
    expected_interval_seconds: 60,
    never_read_stale_seconds: 300,
  }
}

describe('queue_health_webhook', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it('builds a deterministic unhealthy fingerprint independent of order and counts', () => {
    const first = buildQueueUnhealthyWebhookPayload({
      envName: 'capgo_api-prod',
      checkedAt: '2026-12-29T18:00:00.000Z',
      requestId: 'req-1',
      queueCount: 35,
      maxQueueDepth: 10,
      maxArchiveRecentCount: 0,
      totalStuckCount: 1,
      totalNeverReadStaleCount: 2,
      totalArchiveStaleCount: 0,
      unhealthy: [
        createUnhealthyResult('cron_stat_app', ['stuck_high_read_ct', 'never_read_stale'], 2),
        createUnhealthyResult('cron_bandwidth_zone', ['never_read_stale'], 3),
      ],
    })

    const second = buildQueueUnhealthyWebhookPayload({
      envName: 'capgo_api-prod',
      checkedAt: '2026-12-29T18:00:30.000Z',
      requestId: 'req-2',
      queueCount: 35,
      maxQueueDepth: 99,
      maxArchiveRecentCount: 0,
      totalStuckCount: 8,
      totalNeverReadStaleCount: 40,
      totalArchiveStaleCount: 0,
      unhealthy: [
        createUnhealthyResult('cron_bandwidth_zone', ['never_read_stale'], 12),
        createUnhealthyResult('cron_stat_app', ['never_read_stale', 'stuck_high_read_ct'], 28),
      ],
    })

    expect(first.source).toBe('capgo_queue_health')
    expect(first.kind).toBe('queue_unhealthy')
    expect(first.status).toBe(503)
    expect(first.fingerprint).toBe(second.fingerprint)
    expect(first.unhealthyQueues.map(queue => queue.queue_name)).toEqual(['cron_bandwidth_zone', 'cron_stat_app'])
    expect(first.unhealthyQueues[1]?.reasons).toEqual(['never_read_stale', 'stuck_high_read_ct'])
    expect(first.summary).toContain('cron_bandwidth_zone [never_read_stale]')
    expect(first.summary).toContain('cron_stat_app [never_read_stale, stuck_high_read_ct]')
  })

  it('caps fingerprint, summary, and queue list when many queues fail', () => {
    const makeQueues = (count: number) => Array.from({ length: count }, (_, i) =>
      createUnhealthyResult(`queue_${String(i).padStart(2, '0')}`, ['never_read_stale'], 1))
    const baseInput = {
      envName: 'capgo_api-prod',
      checkedAt: '2026-12-29T18:00:00.000Z',
      requestId: 'req-many',
      queueCount: 35,
      maxQueueDepth: 25,
      maxArchiveRecentCount: 0,
      totalStuckCount: 0,
      totalNeverReadStaleCount: 25,
      totalArchiveStaleCount: 0,
    }
    const payload = buildQueueUnhealthyWebhookPayload({
      ...baseInput,
      unhealthy: makeQueues(25),
    })
    const fewerOverflowPayload = buildQueueUnhealthyWebhookPayload({
      ...baseInput,
      unhealthy: makeQueues(15),
    })

    expect(payload.unhealthyCount).toBe(25)
    expect(payload.unhealthyQueues).toHaveLength(20)
    expect(payload.fingerprint.endsWith('|+more')).toBe(true)
    expect(payload.fingerprint).toBe(fewerOverflowPayload.fingerprint)
    expect(payload.summary).toContain('...and 15 more')
  })

  it('sanitizes secrets and Drizzle params in queue_health_error payloads', () => {
    const err = new Error('Failed query: select * from pgmq.meta\nparams: secret-token-value-12345')
    const payload = buildQueueHealthErrorWebhookPayload({
      envName: 'capgo_api-prod',
      checkedAt: '2026-12-29T18:00:00.000Z',
      requestId: 'req-err',
      error: err,
    })

    expect(payload.source).toBe('capgo_queue_health')
    expect(payload.kind).toBe('queue_health_error')
    expect(payload.status).toBe(500)
    expect(payload.errorMessage).not.toContain('secret-token-value-12345')
    expect(payload.errorMessage).toContain('params: [redacted]')
    expect(payload.summary).not.toContain('secret-token-value-12345')
    expect(payload.fingerprint).toContain('queue_health_error|capgo_api-prod|Error')
    expect(payload.unhealthyQueues).toEqual([])
  })

  it('posts signed JSON with Bearer on HTTPS and omits Bearer on HTTP', async () => {
    const secret = 'test-queue-health-secret-abc123'
    const fetchMock = vi.fn().mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
      void new Request(input, init)
      return new Response(null, { status: 202 })
    })
    vi.stubGlobal('fetch', fetchMock)
    vi.stubEnv('ENV_NAME', 'capgo_api-prod')
    vi.stubEnv('QUEUE_HEALTH_ALERT_WEBHOOK_SECRET', secret)

    const payload = buildQueueUnhealthyWebhookPayload({
      envName: 'capgo_api-prod',
      checkedAt: '2026-12-29T18:00:00.000Z',
      requestId: 'req-sign',
      queueCount: 35,
      maxQueueDepth: 5,
      maxArchiveRecentCount: 0,
      totalStuckCount: 0,
      totalNeverReadStaleCount: 1,
      totalArchiveStaleCount: 0,
      unhealthy: [createUnhealthyResult('cron_stat_app', ['never_read_stale'], 1)],
    })

    const app = new Hono()
    app.get('/queue_health', async (c) => {
      const sent = await sendQueueHealthAlertWebhook(c, payload)
      return c.json({ sent })
    })

    vi.stubEnv('QUEUE_HEALTH_ALERT_WEBHOOK_URL', 'https://relay.example.test/hook')
    const httpsRes = await app.request('/queue_health')
    expect(await httpsRes.json()).toEqual({ sent: true })
    const httpsCall = fetchMock.mock.calls[0]!
    const httpsBody = String(httpsCall[1]!.body)
    const expectedSig = `sha256=${createHmac('sha256', secret).update(httpsBody).digest('hex')}`
    const httpsHeaders = httpsCall[1]!.headers as Record<string, string>
    expect(httpsCall[1]!.redirect).toBe('manual')
    expect(httpsHeaders['X-Capgo-Queue-Health-Signature']).toBe(expectedSig)
    expect(httpsHeaders.Authorization).toBe(`Bearer ${secret}`)

    fetchMock.mockClear()
    vi.stubEnv('QUEUE_HEALTH_ALERT_WEBHOOK_URL', 'http://relay.example.test/hook')
    await app.request('/queue_health')
    const httpCall = fetchMock.mock.calls[0]!
    const httpHeaders = httpCall[1]!.headers as Record<string, string>
    expect(httpCall[1]!.redirect).toBe('manual')
    expect(httpHeaders['X-Capgo-Queue-Health-Signature']).toBe(expectedSig)
    expect(httpHeaders.Authorization).toBeUndefined()

    fetchMock.mockClear()
    vi.stubEnv('QUEUE_HEALTH_ALERT_WEBHOOK_URL', 'https://relay.example.test/hook')
    vi.stubEnv('QUEUE_HEALTH_ALERT_WEBHOOK_SECRET', '€invalid-header')
    await app.request('/queue_health')
    const badHeaderSecretHeaders = fetchMock.mock.calls[0]![1]!.headers as Record<string, string>
    expect(badHeaderSecretHeaders['X-Capgo-Queue-Health-Signature']).toMatch(/^sha256=[0-9a-f]{64}$/)
    expect(badHeaderSecretHeaders.Authorization).toBeUndefined()
  })

  it('skips webhook when unset, partially configured, preprod, notify=false, HEAD, or invalid URL', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const payload = buildQueueUnhealthyWebhookPayload({
      envName: 'capgo_api-prod',
      checkedAt: '2026-12-29T18:00:00.000Z',
      requestId: 'req-skip',
      queueCount: 1,
      maxQueueDepth: 1,
      maxArchiveRecentCount: 0,
      totalStuckCount: 0,
      totalNeverReadStaleCount: 1,
      totalArchiveStaleCount: 0,
      unhealthy: [createUnhealthyResult('cron_stat_app', ['never_read_stale'], 1)],
    })

    const app = new Hono()
    app.all('/queue_health', async (c) => {
      const sent = await sendQueueHealthAlertWebhook(c, payload)
      return c.json({ sent })
    })

    vi.stubEnv('ENV_NAME', 'capgo_api-prod')
    vi.stubEnv('QUEUE_HEALTH_ALERT_WEBHOOK_URL', '')
    vi.stubEnv('QUEUE_HEALTH_ALERT_WEBHOOK_SECRET', '')
    expect(await (await app.request('/queue_health')).json()).toEqual({ sent: false })

    // Partial direct config (URL without secret, or secret without URL) must not send unsigned requests.
    vi.stubEnv('QUEUE_HEALTH_ALERT_WEBHOOK_URL', 'https://relay.example.test/hook')
    vi.stubEnv('QUEUE_HEALTH_ALERT_WEBHOOK_SECRET', '')
    expect(await (await app.request('/queue_health')).json()).toEqual({ sent: false })

    vi.stubEnv('QUEUE_HEALTH_ALERT_WEBHOOK_URL', '')
    vi.stubEnv('QUEUE_HEALTH_ALERT_WEBHOOK_SECRET', 'direct-secret-1234')
    expect(await (await app.request('/queue_health')).json()).toEqual({ sent: false })

    vi.stubEnv('QUEUE_HEALTH_ALERT_WEBHOOK_URL', 'https://relay.example.test/hook')
    vi.stubEnv('ENV_NAME', 'capgo_api-preprod')
    expect(await (await app.request('/queue_health')).json()).toEqual({ sent: false })

    vi.stubEnv('ENV_NAME', 'capgo_api-prod')
    expect(await (await app.request('/queue_health?notify=false')).json()).toEqual({ sent: false })
    expect((await app.request('/queue_health', { method: 'HEAD' })).status).toBe(200)

    vi.stubEnv('QUEUE_HEALTH_ALERT_WEBHOOK_URL', 'ftp://relay.example.test/hook')
    expect(await (await app.request('/queue_health')).json()).toEqual({ sent: false })

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('handles non-2xx responses, redirects, and network errors without throwing', async () => {
    vi.stubEnv('ENV_NAME', 'capgo_api-prod')
    vi.stubEnv('QUEUE_HEALTH_ALERT_WEBHOOK_URL', 'https://relay.example.test/hook')
    vi.stubEnv('QUEUE_HEALTH_ALERT_WEBHOOK_SECRET', 'direct-secret-1234')

    const payload = buildQueueUnhealthyWebhookPayload({
      envName: 'capgo_api-prod',
      checkedAt: '2026-12-29T18:00:00.000Z',
      requestId: 'req-fail',
      queueCount: 1,
      maxQueueDepth: 1,
      maxArchiveRecentCount: 0,
      totalStuckCount: 0,
      totalNeverReadStaleCount: 1,
      totalArchiveStaleCount: 0,
      unhealthy: [createUnhealthyResult('cron_stat_app', ['never_read_stale'], 1)],
    })

    const app = new Hono()
    app.get('/queue_health', async (c) => {
      const sent = await sendQueueHealthAlertWebhook(c, payload)
      return c.json({ sent })
    })

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('bad gateway', { status: 502 })))
    expect(await (await app.request('/queue_health')).json()).toEqual({ sent: false })

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, {
      status: 302,
      headers: { Location: 'https://other.example.test/hook' },
    })))
    expect(await (await app.request('/queue_health')).json()).toEqual({ sent: false })

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')))
    expect(await (await app.request('/queue_health')).json()).toEqual({ sent: false })
  })

  it('aborts a hanging webhook request after 5 seconds and returns false', async () => {
    vi.useFakeTimers()
    try {
      vi.stubEnv('ENV_NAME', 'capgo_api-prod')
      vi.stubEnv('QUEUE_HEALTH_ALERT_WEBHOOK_URL', 'https://relay.example.test/hook')
      vi.stubEnv('QUEUE_HEALTH_ALERT_WEBHOOK_SECRET', 'direct-secret-1234')

      let aborted = false
      let resolveDirectStarted!: () => void
      const directStarted = new Promise<void>((resolve) => {
        resolveDirectStarted = resolve
      })
      vi.stubGlobal('fetch', vi.fn((_input: string | URL | Request, init?: RequestInit) => {
        resolveDirectStarted()
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            aborted = true
            reject(new DOMException('Aborted', 'AbortError'))
          })
        })
      }))

      const payload = buildQueueUnhealthyWebhookPayload({
        envName: 'capgo_api-prod',
        checkedAt: '2026-12-29T18:00:00.000Z',
        requestId: 'req-timeout',
        queueCount: 1,
        maxQueueDepth: 1,
        maxArchiveRecentCount: 0,
        totalStuckCount: 0,
        totalNeverReadStaleCount: 1,
        totalArchiveStaleCount: 0,
        unhealthy: [createUnhealthyResult('cron_stat_app', ['never_read_stale'], 1)],
      })

      const app = new Hono()
      app.get('/queue_health', async (c) => {
        const sent = await sendQueueHealthAlertWebhook(c, payload)
        return c.json({ sent })
      })

      const requestPromise = app.request('/queue_health')
      await directStarted
      await vi.advanceTimersByTimeAsync(5000)
      const response = await requestPromise

      expect(aborted).toBe(true)
      expect(await response.json()).toEqual({ sent: false })
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('dispatches via executionCtx.waitUntil when available and awaits otherwise', async () => {
    vi.stubEnv('ENV_NAME', 'capgo_api-prod')
    vi.stubEnv('QUEUE_HEALTH_ALERT_WEBHOOK_URL', 'https://relay.example.test/hook')
    vi.stubEnv('QUEUE_HEALTH_ALERT_WEBHOOK_SECRET', 'direct-secret-1234')
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 202 }))
    vi.stubGlobal('fetch', fetchMock)

    const payload = buildQueueUnhealthyWebhookPayload({
      envName: 'capgo_api-prod',
      checkedAt: '2026-12-29T18:00:00.000Z',
      requestId: 'req-ctx',
      queueCount: 1,
      maxQueueDepth: 1,
      maxArchiveRecentCount: 0,
      totalStuckCount: 0,
      totalNeverReadStaleCount: 1,
      totalArchiveStaleCount: 0,
      unhealthy: [createUnhealthyResult('cron_stat_app', ['never_read_stale'], 1)],
    })

    const waitUntil = vi.fn()
    const app = new Hono()
    app.get('/queue_health', async (c) => {
      await dispatchQueueHealthWebhook(c, payload)
      return c.json({ ok: true })
    })

    await app.request('/queue_health', {}, {}, {
      waitUntil,
      passThroughOnException: () => {},
      props: {},
    } as never)
    expect(waitUntil).toHaveBeenCalledOnce()
    await waitUntil.mock.calls[0]![0]
    expect(fetchMock).toHaveBeenCalledOnce()

    fetchMock.mockClear()
    await app.request('/queue_health')
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('builds stable 30-minute delivery IDs and compacts long or non-ASCII fingerprints', async () => {
    const windowStart = await buildQueueHealthDeliveryId({
      checkedAt: '2026-12-29T18:01:00.000Z',
      fingerprint: 'queue_health|capgo_api-prod|cron_stat_app:never_read_stale',
    })
    const sameWindow = await buildQueueHealthDeliveryId({
      checkedAt: '2026-12-29T18:29:59.000Z',
      fingerprint: 'queue_health|capgo_api-prod|cron_stat_app:never_read_stale',
    })
    const nextWindow = await buildQueueHealthDeliveryId({
      checkedAt: '2026-12-29T18:30:00.000Z',
      fingerprint: 'queue_health|capgo_api-prod|cron_stat_app:never_read_stale',
    })

    expect(windowStart).toBe(sameWindow)
    expect(nextWindow).not.toBe(windowStart)
    expect(windowStart.startsWith('capgo-queue-health:queue_health|capgo_api-prod|cron_stat_app:never_read_stale:')).toBe(true)

    const longA = await buildQueueHealthDeliveryId({
      checkedAt: '2026-12-29T18:01:00.000Z',
      fingerprint: `${'a'.repeat(180)}_one`,
    })
    const longB = await buildQueueHealthDeliveryId({
      checkedAt: '2026-12-29T18:01:00.000Z',
      fingerprint: `${'a'.repeat(180)}_two`,
    })
    expect(longA).not.toBe(longB)
    expect(longA).toMatch(/^[\x21-\x7E]+$/)

    const nonAscii = await buildQueueHealthDeliveryId({
      checkedAt: '2026-12-29T18:01:00.000Z',
      fingerprint: 'queue_health|prod|bad € value\r\nheader',
    })
    expect(nonAscii).toMatch(/^[\x21-\x7E]+$/)
  })

  it('forwards signed events to bot-hub and skips direct fallback only when t3-queue-health is queued', async () => {
    const hubUrl = 'https://bot-hub.example.test/in/generic/'
    const hubSecret = 'hub-ingest-secret-1234'
    const directUrl = 'https://relay.example.test/hook'
    vi.stubEnv('ENV_NAME', 'capgo_api-prod')
    vi.stubEnv('BOT_HUB_INGEST_URL', hubUrl)
    vi.stubEnv('BOT_HUB_INGEST_SECRET', hubSecret)
    vi.stubEnv('QUEUE_HEALTH_ALERT_WEBHOOK_URL', directUrl)
    vi.stubEnv('QUEUE_HEALTH_ALERT_WEBHOOK_SECRET', 'direct-secret-1234')

    const payload = buildQueueUnhealthyWebhookPayload({
      envName: 'capgo_api-prod',
      checkedAt: '2026-12-29T18:05:00.000Z',
      requestId: 'req-hub',
      queueCount: 35,
      maxQueueDepth: 2,
      maxArchiveRecentCount: 0,
      totalStuckCount: 0,
      totalNeverReadStaleCount: 2,
      totalArchiveStaleCount: 0,
      unhealthy: [createUnhealthyResult('cron_stat_app', ['never_read_stale'], 2)],
    })

    const app = new Hono()
    app.get('/queue_health', async (c) => {
      const sent = await sendQueueHealthAlertWebhook(c, payload)
      return c.json({ sent })
    })

    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      ok: true,
      queued_subscribers: [QUEUE_HEALTH_HUB_SUBSCRIBER_NAME],
    }), { status: 202 }))
    vi.stubGlobal('fetch', fetchMock)

    expect(await (await app.request('/queue_health')).json()).toEqual({ sent: true })
    expect(fetchMock).toHaveBeenCalledOnce()
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe(hubUrl)
    expect(init!.redirect).toBe('manual')
    const body = String(init!.body)
    const expectedSig = `sha256=${createHmac('sha256', hubSecret).update(body).digest('hex')}`
    const headers = init!.headers as Record<string, string>
    expect(headers['X-Event-Type']).toBe(QUEUE_HEALTH_HUB_EVENT_TYPE)
    expect(headers['X-Hub-Signature-256']).toBe(expectedSig)
    expect(headers['X-Delivery-Id']).toBe(await buildQueueHealthDeliveryId(payload))

    // Also skips direct fallback on duplicate 200 when t3-queue-health is confirmed.
    fetchMock.mockReset()
    fetchMock.mockResolvedValue(new Response(JSON.stringify({
      ok: true,
      duplicate: true,
      queued_subscribers: [QUEUE_HEALTH_HUB_SUBSCRIBER_NAME],
    }), { status: 200 }))
    expect(await (await app.request('/queue_health')).json()).toEqual({ sent: true })
    expect(fetchMock).toHaveBeenCalledOnce()

    // Fires direct fallback when hub accepts without queueing t3-queue-health.
    for (const hubBody of [
      { ok: true, queued_subscribers: [] },
      { ok: true },
      { ok: true, queued_subscribers: ['other-subscriber'] },
    ]) {
      fetchMock.mockReset()
      fetchMock.mockImplementation(async (input: string | URL | Request) => {
        if (input === hubUrl)
          return new Response(JSON.stringify(hubBody), { status: 202 })
        return new Response(null, { status: 202 })
      })
      expect(await (await app.request('/queue_health')).json()).toEqual({ sent: true })
      expect(fetchMock.mock.calls.map(call => call[0])).toEqual([hubUrl, directUrl])
    }

    // Returns true when only bot-hub is configured (no direct fallback URL or secret).
    vi.stubEnv('QUEUE_HEALTH_ALERT_WEBHOOK_URL', '')
    vi.stubEnv('QUEUE_HEALTH_ALERT_WEBHOOK_SECRET', '')
    fetchMock.mockReset()
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: true, queued_subscribers: [] }), { status: 202 }))
    expect(await (await app.request('/queue_health')).json()).toEqual({ sent: true })
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('falls back to direct webhook when bot-hub fails, redirects, aborts, is non-HTTPS, invalid, or partially configured', async () => {
    const hubUrl = 'https://bot-hub.example.test/in/generic/'
    const hubSecret = 'hub-ingest-secret-1234'
    const directUrl = 'https://relay.example.test/hook'
    vi.stubEnv('ENV_NAME', 'capgo_api-prod')
    vi.stubEnv('QUEUE_HEALTH_ALERT_WEBHOOK_URL', directUrl)
    vi.stubEnv('QUEUE_HEALTH_ALERT_WEBHOOK_SECRET', 'direct-secret-1234')

    const payload = buildQueueUnhealthyWebhookPayload({
      envName: 'capgo_api-prod',
      checkedAt: '2026-12-29T18:05:00.000Z',
      requestId: 'req-hub-fallback',
      queueCount: 1,
      maxQueueDepth: 1,
      maxArchiveRecentCount: 0,
      totalStuckCount: 0,
      totalNeverReadStaleCount: 1,
      totalArchiveStaleCount: 0,
      unhealthy: [createUnhealthyResult('cron_stat_app', ['never_read_stale'], 1)],
    })

    const app = new Hono()
    app.all('/queue_health', async (c) => {
      const sent = await sendQueueHealthAlertWebhook(c, payload)
      return c.json({ sent })
    })

    // Partial config skips hub and uses direct.
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 202 }))
    vi.stubGlobal('fetch', fetchMock)
    vi.stubEnv('BOT_HUB_INGEST_URL', hubUrl)
    vi.stubEnv('BOT_HUB_INGEST_SECRET', '')
    expect(await (await app.request('/queue_health')).json()).toEqual({ sent: true })
    expect(fetchMock.mock.calls.map(call => call[0])).toEqual([directUrl])

    // Invalid and non-HTTPS hub URLs skip hub and use direct.
    vi.stubEnv('BOT_HUB_INGEST_SECRET', hubSecret)
    for (const badHubUrl of ['ftp://bot-hub.example.test/in/generic/', 'http://bot-hub.example.test/in/generic/']) {
      fetchMock.mockClear()
      vi.stubEnv('BOT_HUB_INGEST_URL', badHubUrl)
      expect(await (await app.request('/queue_health')).json()).toEqual({ sent: true })
      expect(fetchMock.mock.calls.map(call => call[0])).toEqual([directUrl])
    }

    // Hub redirect is not followed and falls back to direct.
    vi.stubEnv('BOT_HUB_INGEST_URL', hubUrl)
    fetchMock.mockReset()
    fetchMock.mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
      if (input === hubUrl) {
        expect(init?.redirect).toBe('manual')
        return new Response(JSON.stringify({ queued_subscribers: [QUEUE_HEALTH_HUB_SUBSCRIBER_NAME] }), {
          status: 302,
          headers: { Location: 'https://other.example.test/in/generic/' },
        })
      }
      return new Response(null, { status: 202 })
    })
    expect(await (await app.request('/queue_health')).json()).toEqual({ sent: true })
    expect(fetchMock.mock.calls.map(call => call[0])).toEqual([hubUrl, directUrl])

    // Hub 500 and 401 fall back to direct.
    vi.stubEnv('BOT_HUB_INGEST_URL', hubUrl)
    for (const status of [500, 401]) {
      fetchMock.mockReset()
      fetchMock.mockImplementation(async (input: string | URL | Request) =>
        new Response(null, { status: input === hubUrl ? status : 202 }))
      expect(await (await app.request('/queue_health')).json()).toEqual({ sent: true })
      expect(fetchMock.mock.calls.map(call => call[0])).toEqual([hubUrl, directUrl])
    }

    // Hub network error falls back to direct.
    fetchMock.mockReset()
    fetchMock.mockImplementation(async (input: string | URL | Request) => {
      if (input === hubUrl)
        throw new Error('hub unreachable')
      return new Response(null, { status: 202 })
    })
    expect(await (await app.request('/queue_health')).json()).toEqual({ sent: true })
    expect(fetchMock.mock.calls.map(call => call[0])).toEqual([hubUrl, directUrl])

    // Hub 5s abort falls back to direct.
    vi.useFakeTimers()
    try {
      let resolveHubStarted!: () => void
      const hubStarted = new Promise<void>((resolve) => {
        resolveHubStarted = resolve
      })
      fetchMock.mockReset()
      fetchMock.mockImplementation((input: string | URL | Request, init?: RequestInit) => {
        if (input === hubUrl) {
          resolveHubStarted()
          return new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
          })
        }
        return Promise.resolve(new Response(null, { status: 202 }))
      })
      const reqPromise = app.request('/queue_health')
      await hubStarted
      await vi.advanceTimersByTimeAsync(5000)
      expect(await (await reqPromise).json()).toEqual({ sent: true })
      expect(fetchMock.mock.calls.map(call => call[0])).toEqual([hubUrl, directUrl])
    }
    finally {
      vi.useRealTimers()
    }

    // Skips both hub and direct on preprod, notify=false, and HEAD.
    fetchMock.mockReset()
    vi.stubEnv('ENV_NAME', 'capgo_api-preprod')
    expect(await (await app.request('/queue_health')).json()).toEqual({ sent: false })
    vi.stubEnv('ENV_NAME', 'capgo_api-prod')
    expect(await (await app.request('/queue_health?notify=false')).json()).toEqual({ sent: false })
    expect((await app.request('/queue_health', { method: 'HEAD' })).status).toBe(200)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
