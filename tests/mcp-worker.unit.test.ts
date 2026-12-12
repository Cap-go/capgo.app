import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../supabase/functions/_backend/utils/hono.ts'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { unstable_readConfig } from 'wrangler'
import apiWorker from '../cloudflare_workers/api/index.ts'
import mcpWorker, { dispatchToApi } from '../cloudflare_workers/mcp/index.ts'

const MCP_ORIGIN = 'https://mcp.capgo.app'
const RESOURCE = `${MCP_ORIGIN}/mcp`
const configPath = fileURLToPath(new URL('../cloudflare_workers/mcp/wrangler.jsonc', import.meta.url))
const prodConfig = unstable_readConfig({ config: configPath, env: 'prod' })
const prodVars = prodConfig.vars as Record<string, string>

const initialize = { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }
const mcp = (path: string, init?: RequestInit) => mcpWorker.fetch(new Request(`${MCP_ORIGIN}${path}`, init), {})

function stubEnv(vars: Record<string, string>) {
  for (const [key, value] of Object.entries(vars))
    vi.stubEnv(key, value)
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('dedicated MCP worker config', () => {
  it('routes mcp.capgo.app as a custom domain so the deploy creates DNS', () => {
    expect(prodConfig.name).toBe('capgo_mcp-prod')
    expect(prodConfig.routes).toEqual([{ pattern: 'mcp.capgo.app', custom_domain: true }])
  })

  it('makes mcp.capgo.app the canonical resource and issuer host', () => {
    expect(prodVars).toMatchObject({
      MCP_OAUTH_ISSUER: MCP_ORIGIN,
      MCP_OAUTH_API_ORIGIN: MCP_ORIGIN,
      MCP_API_DISPATCH_ORIGIN: 'https://api.capgo.app',
    })
  })

  it('replays tool calls on the production API worker and reuses its database binding', () => {
    expect(prodConfig.services).toEqual([{ binding: 'API', service: 'capgo_api-prod' }])
    const apiProd = unstable_readConfig({ config: fileURLToPath(new URL('../cloudflare_workers/api/wrangler.jsonc', import.meta.url)), env: 'prod' })
    const direct = (bindings: { binding: string, id?: string }[]) => bindings.find(binding => binding.binding === 'HYPERDRIVE_CAPGO_DIRECT_EU')?.id
    expect(direct(prodConfig.hyperdrive)).toBeTruthy()
    expect(direct(prodConfig.hyperdrive)).toBe(direct(apiProd.hyperdrive))
  })
})

describe('hosted MCP on mcp.capgo.app', () => {
  beforeEach(() => stubEnv(prodVars))

  it.each(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'])('serves protected resource metadata for the new host at %s', async (path) => {
    const response = await mcp(path)
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      resource: RESOURCE,
      authorization_servers: [MCP_ORIGIN],
      scopes_supported: ['capgo'],
    })
  })

  it.each(['/.well-known/oauth-authorization-server', '/.well-known/oauth-authorization-server/mcp'])('serves authorization server metadata at the issuer well-known URL %s', async (path) => {
    const response = await mcp(path)
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      issuer: MCP_ORIGIN,
      authorization_endpoint: `${MCP_ORIGIN}/mcp/oauth/authorize`,
      token_endpoint: `${MCP_ORIGIN}/mcp/oauth/token`,
      registration_endpoint: `${MCP_ORIGIN}/mcp/oauth/register`,
      revocation_endpoint: `${MCP_ORIGIN}/mcp/oauth/revoke`,
    })
  })

  it('challenges unauthenticated MCP calls with the new host resource metadata', async () => {
    const response = await mcp('/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'accept': 'application/json, text/event-stream' },
      body: JSON.stringify(initialize),
    })
    expect(response.status).toBe(401)
    expect(response.headers.get('www-authenticate')).toContain(`resource_metadata="${MCP_ORIGIN}/.well-known/oauth-protected-resource/mcp"`)
  })

  it('advertises the new resource URL in discovery documents', async () => {
    for (const path of ['/.well-known/mcp.json', '/mcp.json']) {
      const response = await mcp(path)
      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toMatchObject({ remotes: [{ type: 'streamable-http', url: RESOURCE }] })
    }
    const card = await mcp('/mcp/server-card')
    await expect(card.json()).resolves.toMatchObject({ remotes: [{ type: 'streamable-http', url: RESOURCE }] })
    const catalog = await mcp('/.well-known/ai-catalog.json')
    await expect(catalog.json()).resolves.toMatchObject({ entries: [{ url: `${RESOURCE}/server-card` }] })
  })

  it('names the new resource URL in the setup page and the GET hint', async () => {
    const page = await mcp('/mcp', { headers: { accept: 'text/html' } })
    expect(page.status).toBe(200)
    expect(await page.text()).toContain(`<code>${RESOURCE}</code>`)
    const hint = await mcp('/mcp', { headers: { accept: 'application/json' } })
    expect(hint.status).toBe(405)
    const body = await hint.json() as { error: { message: string } }
    expect(body.error.message).toContain(`URL ${RESOURCE} `)
  })

  it('sends the bare host to the MCP setup page', async () => {
    const response = await mcp('/')
    expect(response.status).toBe(302)
    expect(new URL(response.headers.get('location') ?? '', MCP_ORIGIN).pathname).toBe('/mcp')
  })

  it.each(['/ok', '/apikey', '/app', '/private/mcp_oauth/request', '/triggers/cron_email'])('does not expose API route %s on the MCP host', async (path) => {
    const response = await mcp(path)
    expect(response.status).toBe(404)
  })

  it.each(['/ok', '/ko'])('does not register the POST %s probe on the MCP host', async (path) => {
    const response = await mcp(path, { method: 'POST' })
    expect(response.status).toBe(404)
  })
})

describe('tool replay on capgo_api', () => {
  beforeEach(() => stubEnv(prodVars))

  function context(env: Record<string, unknown>) {
    return { env } as unknown as Context<MiddlewareKeyVariables>
  }

  it('forwards the API request through the API binding on the API origin', async () => {
    const seen: Request[] = []
    const API = { fetch: async (request: Request) => { seen.push(request); return new Response('{"ok":true}', { status: 201 }) } }
    const request = new Request(`${MCP_ORIGIN}/channel/?app_id=com.demo.app&page=2`, {
      method: 'POST',
      headers: { 'capgkey': 'key-123', 'content-type': 'application/json', 'x-cli-command': 'mcp' },
      body: JSON.stringify({ channel: 'production' }),
    })
    const response = await dispatchToApi(request, context({ API }))
    expect(response.status).toBe(201)
    expect(seen).toHaveLength(1)
    expect(seen[0].url).toBe('https://api.capgo.app/channel/?app_id=com.demo.app&page=2')
    expect(seen[0].method).toBe('POST')
    expect(seen[0].headers.get('capgkey')).toBe('key-123')
    expect(seen[0].headers.get('x-cli-command')).toBe('mcp')
    await expect(seen[0].json()).resolves.toEqual({ channel: 'production' })
  })

  it('fails closed with 503 when the API binding is missing', async () => {
    const response = await dispatchToApi(new Request(`${MCP_ORIGIN}/app/`), context({}))
    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toMatchObject({ error: 'api_unavailable' })
  })
})

describe('api.capgo.app/mcp alias', () => {
  beforeEach(() => stubEnv({ MCP_OAUTH_ISSUER: 'https://capgo.app', MCP_OAUTH_API_ORIGIN: 'https://api.capgo.app' }))

  it('keeps serving MCP with its own resource so existing clients still validate', async () => {
    const prm = await apiWorker.fetch(new Request('https://api.capgo.app/.well-known/oauth-protected-resource/mcp'))
    await expect(prm.json()).resolves.toMatchObject({ resource: 'https://api.capgo.app/mcp', authorization_servers: ['https://capgo.app'] })
    const challenge = await apiWorker.fetch(new Request('https://api.capgo.app/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'accept': 'application/json, text/event-stream' },
      body: JSON.stringify(initialize),
    }))
    expect(challenge.status).toBe(401)
    expect(challenge.headers.get('www-authenticate')).toContain('resource_metadata="https://api.capgo.app/.well-known/oauth-protected-resource/mcp"')
  })
})
