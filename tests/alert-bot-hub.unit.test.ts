import { createHmac } from 'node:crypto'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildAlertFingerprint, fanOutDiscordAndAgentAlert } from '../backend/functions/_backend/plugin_runtime/utils/alert_webhook.ts'

const hub = 'https://bot-hub.capgo.app/in/generic/'
const direct = 'https://agent.example.com/webhook'
const accepted = { ok: true, queued_subscribers: ['t3-capgo-alerts'] }
const send = vi.fn<typeof fetch>()

function alert(notifyAgent = true, fingerprint = 'test-alert', requestId = 'req-1') {
  const app = new Hono()
  app.get('/', async (c) => {
    await fanOutDiscordAndAgentAlert(c, { content: 'token=private-value' }, {
      notifyAgent, agentContext: { requestId, fingerprint },
    })
    return c.text('ok')
  })
  return app.request('/')
}

describe('Bot Hub alert routing', () => {
  beforeEach(() => {
    vi.stubEnv('DISCORD_ALERT', '')
    vi.stubEnv('ALERT_AGENT_WEBHOOK_URL', direct)
    vi.stubEnv('ALERT_AGENT_WEBHOOK_SECRET', 'direct-test')
    vi.stubEnv('BOT_HUB_INGEST_SECRET', 'hub-test')
    vi.stubEnv('BOT_HUB_ALERT_PRIMARY', 'true')
    send.mockReset().mockImplementation(async () => Response.json(accepted))
    vi.stubGlobal('fetch', send)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('signs the sanitized body independently and preserves direct delivery during rollout', async () => {
    vi.stubEnv('BOT_HUB_ALERT_PRIMARY', '')
    await alert()
    expect(send).toHaveBeenCalledTimes(2)
    const options = send.mock.calls.find(([url]) => url === hub)![1]!
    const body = String(options.body)
    expect(body).not.toContain('private-value')
    expect(JSON.parse(body).source).toBe('capgo_alert')
    expect(options.redirect).toBe('error')
    expect(options.headers).toEqual({
      'Content-Type': 'application/json',
      'X-Event-Type': 'capgo.alert',
      'X-Delivery-Id': 'capgo-alert:req-1:test-alert',
      'X-Hub-Signature-256': `sha256=${createHmac('sha256', 'hub-test').update(body).digest('hex')}`,
    })
    const fallback = send.mock.calls.find(([url]) => url === direct)![1]!
    expect(fallback.body).toBe(body)
    expect(fallback.headers).toMatchObject({ Authorization: 'Bearer direct-test' })
  })

  it('delivers truncated Unicode to the hub without changing the signed payload', async () => {
    vi.stubEnv('ALERT_AGENT_WEBHOOK_URL', '')
    const prefix = 'x'.repeat(119)
    const fingerprint = buildAlertFingerprint([prefix + '🚨'])
    expect(fingerprint).toBe(prefix + '\uD83D')
    await alert(true, fingerprint)
    expect(send).toHaveBeenCalledOnce()
    const options = send.mock.calls[0][1]!
    expect(options.headers).toMatchObject({ 'X-Delivery-Id': `capgo-alert:req-1:${prefix}%EF%BF%BD` })
    expect(JSON.parse(String(options.body)).fingerprint).toBe(fingerprint)
  })

  it('preserves complete emoji and replaces an isolated low surrogate in the request ID', async () => {
    await alert(true, '🚨', 'req-\uDC00')
    expect(send.mock.calls.map(([url]) => url)).toEqual([hub])
    expect(send.mock.calls[0][1]!.headers).toMatchObject({ 'X-Delivery-Id': 'capgo-alert:req-%EF%BF%BD:%F0%9F%9A%A8' })
  })

  it.each([accepted, { ...accepted, duplicate: true }])('accepts a named durable acknowledgment %o', async (ack) => {
    send.mockResolvedValueOnce(Response.json(ack))
    await alert()
    expect(send.mock.calls.map(([url]) => url)).toEqual([hub])
  })

  it.each([Response.json({ ok: true }), Response.json({ ...accepted, ok: false }), Response.json({ ok: true, queued_subscribers: ['other'] }), new Response('invalid'), new Response(null, { status: 503 })])('falls back on unconfirmed delivery %#', async (response) => {
    send.mockResolvedValueOnce(response)
    await alert()
    expect(send.mock.calls.map(([url]) => url)).toEqual([hub, direct])
  })

  it('falls back if the hub times out', async () => {
    vi.useFakeTimers()
    send.mockImplementationOnce((_, options) => new Promise((_resolve, reject) => {
      options!.signal!.addEventListener('abort', () => reject(new Error('timeout')))
    }))
    const pending = alert()
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
    await vi.advanceTimersByTimeAsync(5000)
    await pending
    expect(send.mock.calls.map(([url]) => url)).toEqual([hub, direct])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('respects disabled agent notifications and supports hub-only installations', async () => {
    vi.stubEnv('ALERT_AGENT_WEBHOOK_URL', '')
    await alert(false)
    expect(send).not.toHaveBeenCalled()
    await alert()
    expect(send.mock.calls.map(([url]) => url)).toEqual([hub])
  })
})
