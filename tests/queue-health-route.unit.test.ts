import { createHmac } from 'node:crypto'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const {
  validatePlatformAdminOrApiSecretMock,
  getPgClientMock,
  closeClientMock,
  listPgmqQueuesMock,
  listEnabledQueueCronTasksMock,
  checkPgmqTablesExistMock,
} = vi.hoisted(() => ({
  validatePlatformAdminOrApiSecretMock: vi.fn(),
  getPgClientMock: vi.fn(),
  closeClientMock: vi.fn(),
  listPgmqQueuesMock: vi.fn(),
  listEnabledQueueCronTasksMock: vi.fn(),
  checkPgmqTablesExistMock: vi.fn(),
}))

vi.mock('../backend/functions/_backend/utils/platform_admin_access.ts', () => ({
  validatePlatformAdminOrApiSecret: validatePlatformAdminOrApiSecretMock,
}))

vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({
  getPgClient: getPgClientMock,
  closeClient: closeClientMock,
  logPgError: vi.fn(),
}))

vi.mock('../backend/functions/_backend/public/queries.generated.ts', () => ({
  listPgmqQueues: { run: listPgmqQueuesMock },
  listEnabledQueueCronTasks: { run: listEnabledQueueCronTasksMock },
  checkPgmqTablesExist: { run: checkPgmqTablesExistMock },
}))

import { app as queueHealthApp } from '../backend/functions/_backend/public/queue_health.ts'

describe('GET /queue_health alert webhook dispatch', () => {
  const webhookUrl = 'https://relay.example.test/queue-health'
  const webhookSecret = 'route-test-signing-secret-1234'

  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('ENV_NAME', 'capgo_api-prod')
    vi.stubEnv('QUEUE_HEALTH_ALERT_WEBHOOK_URL', webhookUrl)
    vi.stubEnv('QUEUE_HEALTH_ALERT_WEBHOOK_SECRET', webhookSecret)
    validatePlatformAdminOrApiSecretMock.mockResolvedValue(undefined)
    closeClientMock.mockResolvedValue(undefined)
    listEnabledQueueCronTasksMock.mockResolvedValue([
      { task_type: 'function_queue', target: ['cron_stat_app'], minute_interval: 1 },
    ])
    checkPgmqTablesExistMock.mockResolvedValue({
      queue_table_exists: true,
      archive_table_exists: true,
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it('dispatches signed queue_health_error webhook, rethrows to onError, and skips closeClient when getPgClient fails', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 202 }))
    vi.stubGlobal('fetch', fetchMock)
    const connError = new Error('ECONNREFUSED')
    getPgClientMock.mockRejectedValue(connError)
    const onErrorSpy = vi.fn()
    const wrapper = new Hono()
    wrapper.onError((err, c) => {
      onErrorSpy(err)
      return c.json({ error: 'delegated' }, 503)
    })
    wrapper.route('/queue_health', queueHealthApp)

    const response = await wrapper.request('/queue_health')
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: 'delegated' })
    expect(onErrorSpy).toHaveBeenCalledOnce()
    expect(onErrorSpy).toHaveBeenCalledWith(connError)
    expect(closeClientMock).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledOnce()

    const [calledUrl, init] = fetchMock.mock.calls[0]!
    expect(calledUrl).toBe(webhookUrl)
    const body = String(init!.body)
    const expectedSig = `sha256=${createHmac('sha256', webhookSecret).update(body).digest('hex')}`
    const headers = init!.headers as Record<string, string>
    expect(headers['X-Capgo-Queue-Health-Signature']).toBe(expectedSig)
    expect(headers.Authorization).toBe(`Bearer ${webhookSecret}`)
    expect(JSON.parse(body)).toMatchObject({
      source: 'capgo_queue_health',
      kind: 'queue_health_error',
      status: 500,
      envName: 'capgo_api-prod',
      errorMessage: 'ECONNREFUSED',
    })
  })

  it('dispatches queue_health_error webhook with status 503 for transient getPgClient failures', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 202 }))
    vi.stubGlobal('fetch', fetchMock)
    const transientError = new Error('Connection terminated unexpectedly')
    getPgClientMock.mockRejectedValue(transientError)
    const onErrorSpy = vi.fn()
    const wrapper = new Hono()
    wrapper.onError((err, c) => {
      onErrorSpy(err)
      return c.json({ error: 'upstream_unavailable' }, 503)
    })
    wrapper.route('/queue_health', queueHealthApp)

    const response = await wrapper.request('/queue_health')
    expect(response.status).toBe(503)
    expect(onErrorSpy).toHaveBeenCalledOnce()
    expect(onErrorSpy).toHaveBeenCalledWith(transientError)
    expect(closeClientMock).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]!.body))).toMatchObject({
      source: 'capgo_queue_health',
      kind: 'queue_health_error',
      status: 503,
      envName: 'capgo_api-prod',
      errorMessage: 'Connection terminated unexpectedly',
    })
  })

  it('does not call getPgClient or dispatch a webhook when auth fails', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    validatePlatformAdminOrApiSecretMock.mockRejectedValue(new HTTPException(401, { message: 'unauthorized' }))

    const response = await queueHealthApp.request('/')
    expect(response.status).toBe(401)
    expect(getPgClientMock).not.toHaveBeenCalled()
    expect(closeClientMock).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('dispatches queue_health_error webhook and closes client when a query throws', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 202 }))
    vi.stubGlobal('fetch', fetchMock)
    const fakeClient = { query: vi.fn() }
    getPgClientMock.mockResolvedValue(fakeClient)
    listPgmqQueuesMock.mockRejectedValue(new Error('statement timeout'))

    const response = await queueHealthApp.request('/')
    expect(response.status).toBe(500)
    expect(closeClientMock).toHaveBeenCalledOnce()
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]!.body))).toMatchObject({
      source: 'capgo_queue_health',
      kind: 'queue_health_error',
      status: 500,
      errorMessage: 'statement timeout',
    })
  })

  it('dispatches signed queue_unhealthy webhook and closes client when a queue is unhealthy', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 202 }))
    vi.stubGlobal('fetch', fetchMock)
    const fakeClient = {
      query: vi.fn()
        .mockResolvedValueOnce({
          rows: [{
            queue_name: 'cron_stat_app',
            queue_count: '4',
            never_read_count: '3',
            never_read_stale_count: '2',
            stuck_count: '0',
            max_read_ct: '0',
            oldest_message_age_seconds: '480',
          }],
        })
        .mockResolvedValueOnce({
          rows: [{
            queue_name: 'cron_stat_app',
            archive_count: '0',
            archive_stale_count: '0',
            archive_recent_count: '0',
            oldest_archive_age_seconds: null,
          }],
        }),
    }
    getPgClientMock.mockResolvedValue(fakeClient)
    listPgmqQueuesMock.mockResolvedValue([{ queue_name: 'cron_stat_app', queue_table_exists: true, archive_table_exists: true }])

    const response = await queueHealthApp.request('/')
    expect(response.status).toBe(503)
    expect(closeClientMock).toHaveBeenCalledOnce()
    expect(fetchMock).toHaveBeenCalledOnce()
    const payload = JSON.parse(String(fetchMock.mock.calls[0]![1]!.body))
    expect(payload).toMatchObject({
      source: 'capgo_queue_health',
      kind: 'queue_unhealthy',
      status: 503,
      unhealthyCount: 1,
      queueCount: 1,
      totalNeverReadStaleCount: 2,
      fingerprint: 'queue_health|capgo_api-prod|cron_stat_app:never_read_stale',
    })
    expect(payload.summary).toContain('cron_stat_app [never_read_stale]')
  })

  it('returns 200 without calling fetch when all queues are healthy', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const fakeClient = {
      query: vi.fn()
        .mockResolvedValueOnce({
          rows: [{
            queue_name: 'cron_stat_app',
            queue_count: '0',
            never_read_count: '0',
            never_read_stale_count: '0',
            stuck_count: '0',
            max_read_ct: null,
            oldest_message_age_seconds: null,
          }],
        })
        .mockResolvedValueOnce({
          rows: [{
            queue_name: 'cron_stat_app',
            archive_count: '0',
            archive_stale_count: '0',
            archive_recent_count: '0',
            oldest_archive_age_seconds: null,
          }],
        }),
    }
    getPgClientMock.mockResolvedValue(fakeClient)
    listPgmqQueuesMock.mockResolvedValue([{ queue_name: 'cron_stat_app', queue_table_exists: true, archive_table_exists: true }])

    const response = await queueHealthApp.request('/')
    expect(response.status).toBe(200)
    expect(closeClientMock).toHaveBeenCalledOnce()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('routes unhealthy queue alerts through bot-hub and falls back to direct only when t3-queue-health is not queued', async () => {
    const hubUrl = 'https://bot-hub.example.test/in/generic/'
    const hubSecret = 'route-hub-secret-1234'
    vi.stubEnv('BOT_HUB_INGEST_URL', hubUrl)
    vi.stubEnv('BOT_HUB_INGEST_SECRET', hubSecret)

    const makeClient = () => ({
      query: vi.fn()
        .mockResolvedValueOnce({
          rows: [{
            queue_name: 'cron_stat_app',
            queue_count: '4',
            never_read_count: '3',
            never_read_stale_count: '2',
            stuck_count: '0',
            max_read_ct: '0',
            oldest_message_age_seconds: '480',
          }],
        })
        .mockResolvedValueOnce({
          rows: [{
            queue_name: 'cron_stat_app',
            archive_count: '0',
            archive_stale_count: '0',
            archive_recent_count: '0',
            oldest_archive_age_seconds: null,
          }],
        }),
    })

    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      ok: true,
      queued_subscribers: ['t3-queue-health'],
    }), { status: 202 }))
    vi.stubGlobal('fetch', fetchMock)
    getPgClientMock.mockResolvedValue(makeClient())
    listPgmqQueuesMock.mockResolvedValue([{ queue_name: 'cron_stat_app', queue_table_exists: true, archive_table_exists: true }])

    const hubOnlyRes = await queueHealthApp.request('/')
    expect(hubOnlyRes.status).toBe(503)
    expect(fetchMock.mock.calls.map(call => call[0])).toEqual([hubUrl])

    fetchMock.mockReset()
    fetchMock.mockImplementation(async (input: string | URL | Request) =>
      new Response(input === hubUrl ? JSON.stringify({ ok: true, queued_subscribers: [] }) : null, { status: 202 }))
    getPgClientMock.mockResolvedValue(makeClient())

    const fallbackRes = await queueHealthApp.request('/')
    expect(fallbackRes.status).toBe(503)
    expect(fetchMock.mock.calls.map(call => call[0])).toEqual([hubUrl, webhookUrl])
  })
})
