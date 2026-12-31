import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../backend/functions/_backend/utils/hono.ts'
import { resolve } from 'node:path'
import { build as esbuild } from 'esbuild'
import { Miniflare } from 'miniflare'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import apiWorker from '../cloudflare_workers/api/index.ts'
import mcpWorker, { dispatchToApi } from '../cloudflare_workers/mcp/index.ts'
import { COMPATIBILITY_DATE } from '../cloudflare_workers/shared/cloudflare-config.ts'
import { readWorkerConfig, type WranglerConfig } from '../scripts/lib/cloudflare-config.ts'

const MCP_ORIGIN = 'https://mcp.capgo.app'
const RESOURCE = `${MCP_ORIGIN}/mcp`

let prodConfig: WranglerConfig
let apiProd: WranglerConfig
let prodVars: Record<string, string>

beforeAll(async () => {
  prodConfig = await readWorkerConfig('mcp', 'prod')
  apiProd = await readWorkerConfig('api', 'prod')
  prodVars = prodConfig.vars as Record<string, string>
})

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
    expect(prodConfig.services).toEqual([{ binding: 'API', service: 'capgo_api-prod' }, { binding: 'GOTRUE', service: 'capgo_gotrue-prod' }])
    const direct = (bindings: { binding: string, id?: string }[] | undefined) => bindings?.find(binding => binding.binding === 'HYPERDRIVE_CAPGO_DIRECT_EU')?.id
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

  it('streams POST, PUT, and DELETE bodies directly without buffering into text before api.fetch', async () => {
    for (const method of ['POST', 'PUT', 'DELETE'] as const) {
      let pulled = false
      const payload = new TextEncoder().encode(JSON.stringify({ method, emoji: '🚀 café 日本語' }))
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          pulled = true
          controller.enqueue(payload)
          controller.close()
        },
      })
      const request = new Request(`${MCP_ORIGIN}/build/terminal/tool?kind=${method}`, {
        method,
        headers: { 'capgkey': 'key-stream', 'content-type': 'application/json', 'x-custom': 'preserved' },
        body: stream,
        duplex: 'half',
      } as RequestInit)

      let pulledBeforeFetch = true
      let receivedBytes = new Uint8Array(0)
      let receivedUrl = ''
      let receivedMethod = ''
      let receivedHeader: string | null = null
      const API = {
        fetch: async (forwarded: Request) => {
          pulledBeforeFetch = pulled
          receivedUrl = forwarded.url
          receivedMethod = forwarded.method
          receivedHeader = forwarded.headers.get('x-custom')
          receivedBytes = new Uint8Array(await forwarded.arrayBuffer())
          return new Response('{"ok":true}', { status: 200 })
        },
      }

      const response = await dispatchToApi(request, context({ API }))
      expect(response.status).toBe(200)
      expect(pulledBeforeFetch).toBe(false)
      expect(pulled).toBe(true)
      expect(receivedUrl).toBe(`https://api.capgo.app/build/terminal/tool?kind=${method}`)
      expect(receivedMethod).toBe(method)
      expect(receivedHeader).toBe('preserved')
      expect(receivedBytes).toEqual(payload)
    }
  })

  it('preserves raw non-UTF-8 binary payloads byte-for-byte without text decoding corruption', async () => {
    const binary = new Uint8Array([0x00, 0x01, 0xFF, 0xFE, 0x80, 0xC0, 0xF5, 0x7F])
    let received: Uint8Array | null = null
    const API = {
      fetch: async (forwarded: Request) => {
        received = new Uint8Array(await forwarded.arrayBuffer())
        return new Response('ok', { status: 200 })
      },
    }
    const request = new Request(`${MCP_ORIGIN}/upload/raw?part=1`, {
      method: 'PUT',
      headers: { 'content-type': 'application/octet-stream', 'x-part': '1' },
      body: binary,
    })
    const response = await dispatchToApi(request, context({ API }))
    expect(response.status).toBe(200)
    expect(received).toEqual(binary)
  })

  it('forwards GET, HEAD, and bodyless DELETE/POST requests without a body while preserving query and headers', async () => {
    vi.stubEnv('MCP_API_DISPATCH_ORIGIN', 'https://preprod.api.capgo.app/')
    for (const method of ['GET', 'HEAD', 'DELETE', 'POST'] as const) {
      let forwarded: Request | null = null
      const API = {
        fetch: async (req: Request) => {
          forwarded = req
          return new Response(method === 'HEAD' ? null : '{"ok":true}', { status: 200 })
        },
      }
      const request = new Request(`${MCP_ORIGIN}/app/list?page=3&filter=ios%20prod`, {
        method,
        headers: { 'capgkey': 'key-1', 'x-trace': 'trace-9' },
      })
      const response = await dispatchToApi(request, context({ API, MCP_API_DISPATCH_ORIGIN: 'https://preprod.api.capgo.app/' }))
      expect(response.status).toBe(200)
      expect(forwarded).not.toBeNull()
      expect(forwarded!.url).toBe('https://preprod.api.capgo.app/app/list?page=3&filter=ios%20prod')
      expect(forwarded!.method).toBe(method)
      expect(forwarded!.headers.get('capgkey')).toBe('key-1')
      expect(forwarded!.headers.get('x-trace')).toBe('trace-9')
      expect(forwarded!.body).toBeNull()
    }
  })
})

describe('dispatchToApi streaming across a real workerd (Miniflare) service binding', () => {
  let mf: Miniflare

  beforeAll(async () => {
    const repoRoot = resolve(import.meta.dirname, '..')
    const built = await esbuild({
      stdin: {
        contents: `
          import { dispatchToApi } from './cloudflare_workers/mcp/index.ts'
          export default {
            async fetch(request, env) {
              return dispatchToApi(request, { env })
            },
          }
        `,
        resolveDir: repoRoot,
        loader: 'ts',
      },
      bundle: true,
      format: 'esm',
      platform: 'browser',
      conditions: ['workerd', 'worker', 'browser'],
      target: 'es2022',
      write: false,
      external: ['node:*', 'cloudflare:*'],
    })
    const proxyBundle = built.outputFiles[0]!.text
    const upstreamScript = `
      export default {
        async fetch(request) {
          const url = new URL(request.url)
          const bytes = request.method === 'GET' || request.method === 'HEAD'
            ? new Uint8Array(0)
            : new Uint8Array(await request.arrayBuffer())
          let checksum = 0
          for (let i = 0; i < bytes.length; i++)
            checksum = (checksum * 31 + bytes[i]) >>> 0
          if (request.method === 'HEAD') {
            return new Response(null, {
              status: 200,
              headers: {
                'x-echo-method': request.method,
                'x-echo-url': request.url,
                'x-echo-header': request.headers.get('x-test') ?? '',
              },
            })
          }
          return Response.json({
            method: request.method,
            url: request.url,
            pathname: url.pathname,
            search: url.search,
            header: request.headers.get('x-test'),
            contentType: request.headers.get('content-type'),
            byteLength: bytes.byteLength,
            checksum,
            textPreview: bytes.byteLength <= 1024 ? new TextDecoder().decode(bytes) : undefined,
          })
        },
      }
    `
    mf = new Miniflare({
      workers: [
        {
          config: {
            name: 'mcp-proxy-test',
            compatibilityDate: COMPATIBILITY_DATE,
            compatibilityFlags: ['nodejs_compat', 'nodejs_compat_populate_process_env', 'enable_request_signal'],
            manifest: {
              mainModule: 'index.mjs',
              modules: { 'index.mjs': { type: 'esm', contents: proxyBundle } },
            },
            env: {
              MCP_API_DISPATCH_ORIGIN: { type: 'text', value: 'https://api.capgo.app' },
              API: { type: 'worker', worker: 'api-upstream-test' },
            },
          },
        },
        {
          config: {
            name: 'api-upstream-test',
            compatibilityDate: COMPATIBILITY_DATE,
            compatibilityFlags: ['nodejs_compat'],
            manifest: {
              mainModule: 'index.mjs',
              modules: { 'index.mjs': { type: 'esm', contents: upstreamScript } },
            },
          },
        },
      ],
    })
    await mf.ready
  }, 30_000)

  afterAll(async () => {
    await mf?.dispose()
  })

  function checksumOf(bytes: Uint8Array): number {
    let sum = 0
    for (let i = 0; i < bytes.length; i++)
      sum = (sum * 31 + bytes[i]!) >>> 0
    return sum
  }

  it('streams Unicode JSON, raw binary, and 1 MiB payloads across service binding and preserves GET/HEAD/DELETE', async () => {
    const getRes = await mf.dispatchFetch(`${MCP_ORIGIN}/channel/?app_id=com.demo.app&page=2`, {
      method: 'GET',
      headers: { 'x-test': 'get-ok' },
    })
    expect(getRes.status).toBe(200)
    await expect(getRes.json()).resolves.toMatchObject({
      method: 'GET',
      url: 'https://api.capgo.app/channel/?app_id=com.demo.app&page=2',
      header: 'get-ok',
      byteLength: 0,
    })

    const headRes = await mf.dispatchFetch(`${MCP_ORIGIN}/channel/?check=1`, {
      method: 'HEAD',
      headers: { 'x-test': 'head-ok' },
    })
    expect(headRes.status).toBe(200)
    expect(headRes.headers.get('x-echo-method')).toBe('HEAD')
    expect(headRes.headers.get('x-echo-url')).toBe('https://api.capgo.app/channel/?check=1')
    expect(headRes.headers.get('x-echo-header')).toBe('head-ok')

    const unicodePayload = JSON.stringify({ note: 'Café 🚀 日本語 — €100', ok: true })
    const unicodeBytes = new TextEncoder().encode(unicodePayload)
    const postRes = await mf.dispatchFetch(`${MCP_ORIGIN}/build/terminal/tool`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test': 'unicode' },
      body: unicodeBytes,
    })
    expect(postRes.status).toBe(200)
    await expect(postRes.json()).resolves.toMatchObject({
      method: 'POST',
      url: 'https://api.capgo.app/build/terminal/tool',
      header: 'unicode',
      contentType: 'application/json',
      byteLength: unicodeBytes.byteLength,
      checksum: checksumOf(unicodeBytes),
      textPreview: unicodePayload,
    })

    const binaryBytes = new Uint8Array([0x00, 0xFF, 0xFE, 0x80, 0xC0, 0x41, 0x42, 0xF0])
    const putRes = await mf.dispatchFetch(`${MCP_ORIGIN}/upload/bin?part=9`, {
      method: 'PUT',
      headers: { 'content-type': 'application/octet-stream', 'x-test': 'binary' },
      body: binaryBytes,
    })
    expect(putRes.status).toBe(200)
    await expect(putRes.json()).resolves.toMatchObject({
      method: 'PUT',
      url: 'https://api.capgo.app/upload/bin?part=9',
      header: 'binary',
      byteLength: binaryBytes.byteLength,
      checksum: checksumOf(binaryBytes),
    })

    const deleteBody = new TextEncoder().encode(JSON.stringify({ id: 'ch-1' }))
    const deleteRes = await mf.dispatchFetch(`${MCP_ORIGIN}/channel/`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json', 'x-test': 'del' },
      body: deleteBody,
    })
    expect(deleteRes.status).toBe(200)
    await expect(deleteRes.json()).resolves.toMatchObject({
      method: 'DELETE',
      byteLength: deleteBody.byteLength,
      checksum: checksumOf(deleteBody),
    })

    // 1 MiB payload with mixed ASCII and multi-byte UTF-8 streamed across the service binding
    const largeText = `${'{"chunk":"café🚀0123456789abcdef"}\n'.repeat(28_000)}`
    const largeBytes = new TextEncoder().encode(largeText)
    expect(largeBytes.byteLength).toBeGreaterThan(1024 * 1024)
    const largeRes = await mf.dispatchFetch(`${MCP_ORIGIN}/build/terminal/tool?large=1`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test': '1mib' },
      body: largeBytes,
    })
    expect(largeRes.status).toBe(200)
    await expect(largeRes.json()).resolves.toMatchObject({
      method: 'POST',
      url: 'https://api.capgo.app/build/terminal/tool?large=1',
      header: '1mib',
      byteLength: largeBytes.byteLength,
      checksum: checksumOf(largeBytes),
    })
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
