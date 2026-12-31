import { afterEach, describe, expect, it, vi } from 'vitest'
import apiWorker from '../cloudflare_workers/api/index.ts'

const CONSOLE_ROUTE = '/private/console/query'
const EXTRA_ORIGINS = 'https://extra.example, myapp://localhost'

function call(method: string, origin: string | undefined, path = CONSOLE_ROUTE) {
  const headers = new Headers({
    'access-control-request-method': 'POST',
    'access-control-request-headers': 'authorization,content-type',
  })
  if (origin !== undefined)
    headers.set('origin', origin)
  return apiWorker.fetch(new Request(`https://api.capgo.app${path}`, { method, headers }))
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('cached CORS preflights', () => {
  it.each([
    ['console', 'https://console.capgo.app'],
    ['iOS app', 'capacitor://localhost'],
    ['Ionic app', 'ionic://localhost'],
    ['Android app', 'http://localhost'],
    ['local dev', 'http://localhost:5173'],
    ['extra https', 'https://extra.example'],
    ['extra custom scheme', 'myapp://localhost'],
  ])('lets browsers keep the answer for an allowed origin: %s', async (_label, origin) => {
    vi.stubEnv('CORS_ALLOWED_ORIGINS', EXTRA_ORIGINS)
    const response = await call('OPTIONS', origin)

    expect(response.status).toBe(204)
    expect(response.headers.get('access-control-allow-origin')).toBe(origin)
    expect(response.headers.get('access-control-max-age')).toBe('7200')
    // The answer names one origin: a shared cache must never reuse it for another.
    expect(response.headers.get('vary')?.split(/,\s*/)).toContain('Origin')
  })

  it.each([
    ['no Origin', undefined],
    ['opaque', 'null'],
    ['refused', 'https://evil.example'],
    ['lookalike', 'https://console.capgo.app.evil.example'],
    ['native scheme, other host', 'capacitor://evil.example'],
    ['extra origin that is not configured', 'https://extra.example'],
  ])('adds nothing to a refused preflight: %s', async (_label, origin) => {
    const response = await call('OPTIONS', origin)

    expect(response.status).toBe(204)
    expect(response.headers.get('access-control-allow-origin')).toBeNull()
    expect(response.headers.get('access-control-max-age')).toBeNull()
    expect(response.headers.get('vary')?.split(/,\s*/)).toContain('Origin')
  })

  it.each(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])('adds nothing to a %s answer', async (method) => {
    const response = await call(method, 'https://console.capgo.app', '/missing-route')

    expect(response.status).toBe(404)
    expect(response.headers.get('access-control-allow-origin')).toBe('https://console.capgo.app')
    expect(response.headers.get('access-control-max-age')).toBeNull()
  })
})
