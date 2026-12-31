import type { Context } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHono as createPluginHono, getAllowedCorsOrigin as getPluginAllowedCorsOrigin, useCors as usePluginCors } from '../backend/functions/_backend/plugin_runtime/utils/hono.ts'
import { createHono, getAllowedCorsOrigin, useCors } from '../backend/functions/_backend/utils/hono.ts'

const METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'] as const

// [label, Origin header, answer without extra origins, answer with them]
const ORIGINS: [string, string | undefined, string | null, string | null][] = [
  ['missing', undefined, null, null],
  ['empty', '', null, null],
  ['blank', '   ', null, null],
  ['"null"', 'null', null, null],
  ['malformed', 'not a url', null, null],
  ['scheme only', 'https://', null, null],
  ['refused', 'https://evil.example', null, null],
  ['refused lookalike', 'https://capgo.app.evil.example', null, null],
  ['console', 'https://console.capgo.app', 'https://console.capgo.app', 'https://console.capgo.app'],
  ['capacitor', 'capacitor://localhost', 'capacitor://localhost', 'capacitor://localhost'],
  ['ionic', 'ionic://localhost', 'ionic://localhost', 'ionic://localhost'],
  ['native scheme, other host', 'capacitor://evil.example', null, null],
  ['http localhost', 'http://localhost', 'http://localhost', 'http://localhost'],
  ['http localhost with port', 'http://localhost:5173', 'http://localhost:5173', 'http://localhost:5173'],
  ['extra https', 'https://extra.example', null, 'https://extra.example'],
  ['extra custom scheme', 'myapp://localhost', null, 'myapp://localhost'],
]

const pluginApp = createPluginHono('plugin', 'test')
pluginApp.use('/cors-test', usePluginCors)
pluginApp.all('/cors-test', c => c.json({ status: 'ok' }))

const apiApp = createHono('api', 'test')
apiApp.use('/cors-test', useCors)
apiApp.all('/cors-test', c => c.json({ status: 'ok' }))

const WORKERS = [
  { name: 'plugin', fetch: (request: Request) => pluginApp.fetch(request), allowed: getPluginAllowedCorsOrigin, expose: null },
  { name: 'api', fetch: (request: Request) => apiApp.fetch(request), allowed: getAllowedCorsOrigin, expose: 'RateLimit,RateLimit-Policy,Retry-After' },
]

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe.each(WORKERS)('CORS answers of the $name worker', ({ fetch, allowed, expose }) => {
  describe.each([
    ['default origins', '', 2],
    ['extra configured origins', 'https://extra.example, myapp://localhost', 3],
  ] as const)('with %s', (_config, configured, expectedIndex) => {
    beforeEach(() => {
      vi.stubEnv('CORS_ALLOWED_ORIGINS', configured)
    })

    it.each(ORIGINS)('%s origin', async (...row) => {
      const origin = row[1]
      const expected = row[expectedIndex] ?? null

      for (const method of METHODS) {
        const headers = new Headers({ 'access-control-request-method': 'POST' })
        if (origin !== undefined)
          headers.set('origin', origin)
        const response = await fetch(new Request('https://worker.example/cors-test', { method, headers }))
        const preflight = method === 'OPTIONS'

        expect(response.status, method).toBe(preflight ? 204 : 200)
        expect(await response.text(), method).toBe(preflight ? '' : '{"status":"ok"}')
        expect(response.headers.get('access-control-allow-origin'), method).toBe(expected)
        expect(response.headers.get('access-control-allow-credentials'), method).toBeNull()
        expect(response.headers.get('access-control-expose-headers'), method).toBe(expose)
        expect(response.headers.get('access-control-allow-methods'), method).toBe(preflight ? 'POST,GET,PUT,PATCH,DELETE,OPTIONS' : null)
        // Vary stays on answers without an Origin too, or a cache could serve them to a browser.
        expect(response.headers.get('vary')?.split(/,\s*/)[0], method).toBe('Origin')
      }
    })
  })

  it('parses no URL when a request has no Origin', () => {
    const parsed: string[] = []
    vi.stubGlobal('URL', class extends URL {
      constructor(url: string) {
        parsed.push(url)
        super(url)
      }
    })

    expect(allowed('', {} as Context)).toBeNull()
    expect(parsed).toEqual([])
    expect(allowed('https://evil.example', {} as Context)).toBeNull()
    expect(parsed).toContain('https://evil.example')
  })
})

describe('API default CORS origins on a self-hosted console', () => {
  beforeEach(() => {
    vi.stubEnv('WEBAPP_URL', 'https://dashboard.example/app')
    vi.stubEnv('CORS_ALLOWED_ORIGINS', 'https://extra.example, myapp://localhost')
  })

  it('accepts every exact default without parsing URLs', () => {
    const parse = vi.fn()
    vi.stubGlobal('URL', class extends URL {
      constructor(url: string) {
        parse(url)
        super(url)
      }
    })

    for (const domain of ['capgo.app', 'preprod.capgo.app', 'development.capgo.app']) {
      for (const origin of [`https://${domain}`, `https://console.${domain}`])
        expect(getAllowedCorsOrigin(origin, {} as Context)).toBe(origin)
    }
    expect(parse).not.toHaveBeenCalled()
  })

  it.each([
    ['https://CONSOLE.capgo.app:443/', 'https://console.capgo.app'],
    ['https://dashboard.example', 'https://dashboard.example'],
    ['https://extra.example', 'https://extra.example'],
    ['myapp://localhost', 'myapp://localhost'],
    ['https://console.capgo.com.cn', null],
    ['https://console.capgo.app:8443', null],
    ['http://console.capgo.app', null],
    ['https://console.capgo.app.example', null],
  ] as const)('keeps the existing policy for %s', (origin, expected) => {
    expect(getAllowedCorsOrigin(origin, {} as Context)).toBe(expected)
  })
})
