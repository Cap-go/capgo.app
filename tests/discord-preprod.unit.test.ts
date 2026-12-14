import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { sendDiscordAlert as sendPluginDiscordAlert, sendDiscordAlert500 as sendPluginDiscordAlert500 } from '../supabase/functions/_backend/plugin_runtime/utils/discord.ts'
import { sendDiscordAlert, sendDiscordAlert500 } from '../supabase/functions/_backend/utils/discord.ts'

const WEBHOOK_URL = 'https://discord.test/webhook'

describe('assistant credential privacy in alerts', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it.each([sendDiscordAlert500, sendPluginDiscordAlert500])('masks API key aliases in alert headers and JSON bodies', async (send) => {
    vi.stubEnv('DISCORD_ALERT', WEBHOOK_URL)
    vi.stubEnv('ENV_NAME', 'capgo_api-prod')
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', fetchMock)
    const key = 'fake-api-key-for-alert-test-1234'
    const app = new Hono()
    app.get('/', async (c) => {
      await send(c, 'api', JSON.stringify({ capgkey: key, 'x-api-key': key }), new Error('failure'))
      return c.json({ status: 'ok' })
    })
    await app.request('/', { headers: { capgkey: key, 'x-api-key': key, authorization: key } })
    expect(fetchMock).toHaveBeenCalledOnce()
    const payload = String(fetchMock.mock.calls[0][1].body)
    expect(payload).not.toContain(key)
    expect(payload).toContain('fake...1234')
  })

  it('removes the entire ChatGPT token header', async () => {
    vi.stubEnv('DISCORD_ALERT', WEBHOOK_URL)
    vi.stubEnv('ENV_NAME', 'capgo_api-prod')
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', fetchMock)
    const app = new Hono()
    app.get('/', async (c) => {
      await sendDiscordAlert500(c, 'private', '[redacted]', new Error('Upstream failure'))
      return c.json({ status: 'ok' })
    })
    await app.request('/', { headers: { 'x-chatgpt-token': 'T9x2-chatgpt-token-W8q0' } })
    expect(fetchMock).toHaveBeenCalledOnce()
    const alertBody = String(fetchMock.mock.calls[0][1].body)
    expect(alertBody).not.toContain('x-chatgpt-token')
    expect(alertBody).not.toContain('T9x2')
    expect(alertBody).not.toContain('W8q0')
  })
})

function requestAlert(send: typeof sendDiscordAlert, envName: string) {
  const app = new Hono()
  app.get('/', async (c) => {
    await send(c, { content: 'alert' })
    return c.text('ok')
  })
  // getEnv reads process.env under Node, not the request bindings.
  vi.stubEnv('DISCORD_ALERT', WEBHOOK_URL)
  vi.stubEnv('ENV_NAME', envName)
  return app.request('/')
}

describe.each([
  ['backend', sendDiscordAlert],
  ['plugin runtime', sendPluginDiscordAlert],
])('%s sendDiscordAlert', (_name, send) => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it('does not post alerts from preprod workers', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    await requestAlert(send, 'capgo_plugin-eu-preprod')

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('posts alerts from prod workers', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', fetchMock)

    await requestAlert(send, 'capgo_plugin-eu-prod')

    expect(fetchMock).toHaveBeenCalledOnce()
    expect(fetchMock.mock.calls[0]?.[0]).toBe(WEBHOOK_URL)
  })

  it('fans out signed structured payloads to ALERT_AGENT_WEBHOOK_URL on prod and skips preprod', async () => {
    const agentUrl = 'https://t3-agent.test/webhook'
    const secret = 'test-signing-secret-1234'
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    vi.stubEnv('DISCORD_ALERT', WEBHOOK_URL)
    vi.stubEnv('ALERT_AGENT_WEBHOOK_URL', agentUrl)
    vi.stubEnv('ALERT_AGENT_WEBHOOK_SECRET', secret)
    vi.stubEnv('ENV_NAME', 'capgo_api-prod')

    const app = new Hono()
    app.get('/private/test/550e8400-e29b-41d4-a716-446655440000', async (c) => {
      await send(c, { content: 'alert', embeds: [{ title: 'Queue failed', description: 'failed job 123' }] })
      return c.text('ok')
    })

    await app.request('/private/test/550e8400-e29b-41d4-a716-446655440000')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const agentCall = fetchMock.mock.calls.find(call => call[0] === agentUrl)
    expect(agentCall).toBeDefined()
    const headers = agentCall![1].headers as Record<string, string>
    expect(headers['X-Capgo-Alert-Signature']).toMatch(/^sha256=[0-9a-f]{64}$/)
    expect(headers.Authorization).toBe(`Bearer ${secret}`)
    const parsed = JSON.parse(String(agentCall![1].body))
    expect(parsed).toMatchObject({
      source: 'capgo_alert',
      envName: 'capgo_api-prod',
      title: 'Queue failed',
    })

    // Skips agent webhook when notifyAgent: false
    fetchMock.mockClear()
    const infoApp = new Hono()
    infoApp.get('/', async (c) => {
      await send(c, { content: 'info only' }, { notifyAgent: false })
      return c.text('ok')
    })
    await infoApp.request('/')
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(fetchMock.mock.calls[0]?.[0]).toBe(WEBHOOK_URL)

    // Skips both on preprod
    fetchMock.mockClear()
    vi.stubEnv('ENV_NAME', 'capgo_api-preprod')
    await app.request('/private/test/550e8400-e29b-41d4-a716-446655440000')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('delivers signature without Bearer when secret is not a valid header value or URL is HTTP', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      // Construct a Request so invalid header values throw just like Node/Bun fetch.
      void new Request(input, init)
      return new Response(null, { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    vi.stubEnv('ENV_NAME', 'capgo_api-prod')

    const app = new Hono()
    app.get('/', async (c) => {
      await send(c, { content: 'alert' })
      return c.text('ok')
    })

    for (const testCase of [
      { url: 'https://t3-agent.test/webhook', secret: '€secret', expectedBearer: undefined },
      { url: 'https://t3-agent.test/webhook', secret: 'secret\r\ninjected', expectedBearer: undefined },
      { url: 'https://t3-agent.test/webhook', secret: 'secret\x7Fvalue', expectedBearer: undefined },
      { url: 'http://t3-agent.test/webhook', secret: 'test-signing-secret-1234', expectedBearer: undefined },
      { url: 'https://t3-agent.test/webhook', secret: 'test-signing-secret-1234', expectedBearer: 'Bearer test-signing-secret-1234' },
    ]) {
      fetchMock.mockClear()
      vi.stubEnv('ALERT_AGENT_WEBHOOK_URL', testCase.url)
      vi.stubEnv('ALERT_AGENT_WEBHOOK_SECRET', testCase.secret)

      await app.request('/')

      const agentCall = fetchMock.mock.calls.find(call => call[0] === testCase.url)
      expect(agentCall).toBeDefined()
      const headers = agentCall![1]!.headers as Record<string, string>
      expect(headers['X-Capgo-Alert-Signature']).toMatch(/^sha256=[0-9a-f]{64}$/)
      expect(headers.Authorization).toBe(testCase.expectedBearer)
    }
  })
})

describe.each([
  ['backend', sendDiscordAlert500],
  ['plugin runtime', sendPluginDiscordAlert500],
])('%s sendDiscordAlert500 environment and agent webhook', (_name, send500) => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it('uses ENV_NAME in footer instead of unknown and sends normalized fingerprint to agent webhook', async () => {
    const agentUrl = 'https://t3-agent.test/webhook'
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', fetchMock)
    vi.stubEnv('DISCORD_ALERT', WEBHOOK_URL)
    vi.stubEnv('ALERT_AGENT_WEBHOOK_URL', agentUrl)
    vi.stubEnv('ENV_NAME', 'capgo_api-prod')

    const app = new Hono()
    app.get('/private/orgs/:id/items', async (c) => {
      await send500(c, 'api', 'N/A', new Error('boom on 550e8400-e29b-41d4-a716-446655440000'))
      return c.text('ok')
    })

    await app.request('/private/orgs/550e8400-e29b-41d4-a716-446655440000/items')
    await app.request('/private/orgs/11111111-2222-3333-4444-555555555555/items')

    const discordCall = fetchMock.mock.calls.find(call => call[0] === WEBHOOK_URL)
    expect(String(discordCall?.[1]?.body)).toContain('Environment: capgo_api-prod')
    expect(String(discordCall?.[1]?.body)).not.toContain('Environment: unknown')

    const agentCalls = fetchMock.mock.calls.filter(call => call[0] === agentUrl)
    expect(agentCalls).toHaveLength(2)
    const first = JSON.parse(String(agentCalls[0][1].body))
    const second = JSON.parse(String(agentCalls[1][1].body))
    expect(first.kind).toBe('http_5xx')
    expect(first.envName).toBe('capgo_api-prod')
    expect(first.fields).toBeUndefined()
    expect(first.fingerprint).toBe(second.fingerprint)
    expect(first.fingerprint).toContain('/private/orgs/:uuid/items')
  })

  it('normalizes Cloudflare internal error reference IDs in alert fingerprints', async () => {
    const agentUrl = 'https://t3-agent.test/webhook'
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', fetchMock)
    vi.stubEnv('DISCORD_ALERT', WEBHOOK_URL)
    vi.stubEnv('ALERT_AGENT_WEBHOOK_URL', agentUrl)
    vi.stubEnv('ENV_NAME', 'capgo_api-prod')

    const app = new Hono()
    app.get('/private/demo', async (c) => {
      const ref = c.req.query('ref') ?? 'ref1'
      await send500(c, 'api', 'N/A', new Error(`internal error; reference = ${ref}`))
      return c.text('ok')
    })

    await app.request('/private/demo?ref=abc123def456ghi789jkl012')
    await app.request('/private/demo?ref=zzz999yyy888xxx777www666')

    const agentCalls = fetchMock.mock.calls.filter(call => call[0] === agentUrl)
    expect(agentCalls).toHaveLength(2)
    const first = JSON.parse(String(agentCalls[0][1].body))
    const second = JSON.parse(String(agentCalls[1][1].body))
    expect(first.fingerprint).toBe(second.fingerprint)
    expect(first.fingerprint).toContain('internal error; reference')
    expect(first.fingerprint).not.toContain('abc123def456ghi789jkl012')
  })

  it('redacts secret URL path segments and query tokens before sending Discord and agent alerts', async () => {
    const agentUrl = 'https://t3-agent.test/webhook'
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', fetchMock)
    vi.stubEnv('DISCORD_ALERT', WEBHOOK_URL)
    vi.stubEnv('ALERT_AGENT_WEBHOOK_URL', agentUrl)
    vi.stubEnv('ENV_NAME', 'capgo_plugin-eu-prod')

    const app = new Hono()
    app.put('/build/credentials/upload/:token', async (c) => {
      await send500(c, 'plugin', 'N/A', new Error('upload failed'))
      return c.text('ok')
    })

    await app.request('https://api.capgo.app/build/credentials/upload/secret-cap-token-999?token=query-secret-888&app=com.example.app', { method: 'PUT' })

    for (const [, init] of fetchMock.mock.calls) {
      const body = String(init?.body)
      expect(body).not.toContain('secret-cap-token-999')
      expect(body).not.toContain('query-secret-888')
      expect(body).toContain('com.example.app')
    }
  })
})

describe('generic alert field sanitization for agent webhook', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it('sanitizes authorization tokens and secrets inside embed fields before truncation', async () => {
    const agentUrl = 'https://t3-agent.test/webhook'
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    vi.stubEnv('DISCORD_ALERT', WEBHOOK_URL)
    vi.stubEnv('ALERT_AGENT_WEBHOOK_URL', agentUrl)
    vi.stubEnv('ENV_NAME', 'capgo_api-prod')

    const app = new Hono()
    app.get('/', async (c) => {
      await sendDiscordAlert(c, {
        content: 'Queue Processing Failures - on_version_update',
        embeds: [{
          title: '1 Messages Failed Processing',
          fields: [{
            name: '🔍 Detailed Failures',
            value: 'fn=sync | Status: 500 | Authorization: Bearer secret-bearer-xyz123 | {"apikey":"super-secret-api-key-999"} | url=https://api.capgo.app/build/credentials/upload/cap-tok-777',
          }],
        }],
      })
      return c.text('ok')
    })

    await app.request('/')
    const agentCall = fetchMock.mock.calls.find(call => call[0] === agentUrl)
    expect(agentCall).toBeDefined()
    const rawBody = String(agentCall![1].body)
    expect(rawBody).not.toContain('secret-bearer-xyz123')
    expect(rawBody).not.toContain('super-secret-api-key-999')
    expect(rawBody).not.toContain('cap-tok-777')
    expect(rawBody).toContain('Status: 500')
    expect(rawBody).toContain('[redacted]')
  })

  it('redacts credentials in explicit 5xx fingerprints and keeps different queues distinct', async () => {
    const agentUrl = 'https://t3-agent.test/webhook'
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    vi.stubEnv('DISCORD_ALERT', WEBHOOK_URL)
    vi.stubEnv('ALERT_AGENT_WEBHOOK_URL', agentUrl)
    vi.stubEnv('ENV_NAME', 'capgo_api-prod')

    const app = new Hono()
    app.get('/fail', async (c) => {
      await sendDiscordAlert500(c, 'api', 'N/A', new Error('Upstream rejected Authorization: Bearer fake-bearer-secret-4321'))
      return c.text('ok')
    })
    app.get('/queue/:name', async (c) => {
      const name = c.req.param('name')
      await sendDiscordAlert(c, {
        content: `🚨 **Queue Processing Failures** - ${name}`,
        embeds: [{ title: '❌ 1 Messages Failed Processing' }],
      })
      return c.text('ok')
    })

    await app.request('/fail')
    await app.request('/queue/on_channel_update')
    await app.request('/queue/webhook_dispatcher')

    const agentPayloads = fetchMock.mock.calls
      .filter(call => call[0] === agentUrl)
      .map(call => JSON.parse(String(call[1].body)))

    expect(agentPayloads).toHaveLength(3)
    expect(agentPayloads[0].errorMessage).not.toContain('fake-bearer-secret-4321')
    expect(agentPayloads[0].fingerprint).not.toContain('fake-bearer-secret-4321')
    expect(agentPayloads[0].fingerprint).toContain('[redacted]')
    expect(agentPayloads[1].fingerprint).not.toBe(agentPayloads[2].fingerprint)
    expect(agentPayloads[1].fingerprint).toContain('on_channel_update')
    expect(agentPayloads[2].fingerprint).toContain('webhook_dispatcher')
  })

  it.each([
    { name: 'backend discord', send500: sendDiscordAlert500 },
    { name: 'plugin runtime discord', send500: sendPluginDiscordAlert500 },
  ])('$name redacts Drizzle query params and appends Postgres cause details on 500 alerts', async ({ send500 }) => {
    const agentUrl = 'https://t3-agent.test/webhook'
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    vi.stubEnv('DISCORD_ALERT', WEBHOOK_URL)
    vi.stubEnv('ALERT_AGENT_WEBHOOK_URL', agentUrl)
    vi.stubEnv('ENV_NAME', 'capgo_api-prod')

    const pgCause = Object.assign(new Error('cannot execute UPDATE in a read-only transaction'), {
      code: '25006',
    })
    const drizzleErr = Object.assign(
      new Error('Failed query: UPDATE public.stripe_info SET is_above_plan = $1 WHERE customer_id = $2\nparams: false,cus_fake_example_123,prod_fake_example_456'),
      {
        name: 'DrizzleQueryError',
        query: 'UPDATE public.stripe_info SET is_above_plan = $1 WHERE customer_id = $2',
        params: [false, 'cus_fake_example_123', 'prod_fake_example_456'],
        cause: pgCause,
        stack: 'DrizzleQueryError: Failed query: UPDATE public.stripe_info SET is_above_plan = $1 WHERE customer_id = $2\nparams: false,cus_fake_example_123,prod_fake_example_456\n    at updatePlanStatus (index.js:10:5)',
      },
    )

    const app = new Hono()
    app.post('/triggers/cron_stat_org', async (c) => {
      await send500(c, 'api', '{"orgId":"org-fake"}', drizzleErr)
      return c.text('ok')
    })

    await app.request('https://api.capgo.app/triggers/cron_stat_org', { method: 'POST' })

    expect(fetchMock).toHaveBeenCalledTimes(2)
    for (const [, init] of fetchMock.mock.calls) {
      const rawBody = String(init?.body)
      expect(rawBody).not.toContain('cus_fake_example_123')
      expect(rawBody).not.toContain('prod_fake_example_456')
      expect(rawBody).toContain('params: [redacted]')
      expect(rawBody).toContain('[pg:25006] cannot execute UPDATE in a read-only transaction')
    }

    const agentCall = fetchMock.mock.calls.find(call => call[0] === agentUrl)
    const agentPayload = JSON.parse(String(agentCall![1].body))
    expect(agentPayload.errorMessage).toContain('Cause: [pg:25006] cannot execute UPDATE in a read-only transaction')
    expect(agentPayload.stack).toContain('at updatePlanStatus')
    expect(agentPayload.fingerprint).toContain('stripe_info:pg:25006')
    expect(agentPayload.fingerprint).toContain('cannot execute UPDATE in a read-only transaction')
  })

  it('includes quickError originalCause details on non-transient 500 alerts', async () => {
    const agentUrl = 'https://t3-agent.test/webhook'
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    vi.stubEnv('DISCORD_ALERT', WEBHOOK_URL)
    vi.stubEnv('ALERT_AGENT_WEBHOOK_URL', agentUrl)
    vi.stubEnv('ENV_NAME', 'capgo_api-prod')

    const pgCause = Object.assign(new Error('permission denied for table apps'), { code: '42501' })
    const wrappedErr = new HTTPException(500, {
      message: 'Cannot get app statistics',
      cause: {
        error: 'cannot_get_app_statistics',
        message: 'Cannot get app statistics',
        moreInfo: {},
        originalCause: pgCause,
        suppressDiscordAlert: false,
      },
    })

    const app = new Hono()
    app.get('/statistics/app/com.demo.app/bundle_usage', async (c) => {
      await sendDiscordAlert500(c, 'api', 'N/A', wrappedErr)
      return c.text('ok')
    })

    await app.request('https://api.capgo.app/statistics/app/com.demo.app/bundle_usage')

    const agentCall = fetchMock.mock.calls.find(call => call[0] === agentUrl)
    const agentPayload = JSON.parse(String(agentCall![1].body))
    expect(agentPayload.errorMessage).toContain('Cannot get app statistics')
    expect(agentPayload.errorMessage).toContain('Cause: [pg:42501] permission denied for table apps')
  })
})
