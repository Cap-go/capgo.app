import { describe, expect, it } from 'vitest'
import { allowedTerminalCorsOrigin, terminalPreflightResponse, withTerminalCors } from '../cloudflare_workers/terminal/lib/cors.ts'

function req(method: string, origin?: string) {
  return new Request('https://api.capgo.app/terminal/sessions', { method, headers: origin ? { origin } : {} })
}

describe('terminal CORS', () => {
  it('allows Capgo console and local origins only', () => {
    expect(allowedTerminalCorsOrigin('https://console.capgo.app')).toBe('https://console.capgo.app')
    expect(allowedTerminalCorsOrigin('http://localhost:5173')).toBe('http://localhost:5173')
    expect(allowedTerminalCorsOrigin('https://evil.example')).toBeNull()
    expect(allowedTerminalCorsOrigin('https://console.capgo.app.evil.example')).toBeNull()
    expect(allowedTerminalCorsOrigin(null)).toBeNull()
  })

  it('answers a preflight from the console with the API key and JSON headers allowed', () => {
    const res = terminalPreflightResponse(req('OPTIONS', 'https://console.capgo.app'))
    expect(res.status).toBe(204)
    expect(res.headers.get('access-control-allow-origin')).toBe('https://console.capgo.app')
    const allowHeaders = res.headers.get('access-control-allow-headers')!.toLowerCase()
    for (const header of ['content-type', 'authorization', 'capgkey', 'mcp-session-id'])
      expect(allowHeaders).toContain(header)
    expect(res.headers.get('access-control-allow-methods')).toContain('POST')
  })

  it('gives a preflight from an unknown origin no CORS headers', () => {
    const res = terminalPreflightResponse(req('OPTIONS', 'https://evil.example'))
    expect(res.headers.get('access-control-allow-origin')).toBeNull()
  })

  it('adds the allowed origin to responses and keeps status and body', async () => {
    const res = withTerminalCors(req('POST', 'https://console.capgo.app'), Response.json({ ok: true }, { status: 201 }))
    expect(res.status).toBe(201)
    expect(res.headers.get('access-control-allow-origin')).toBe('https://console.capgo.app')
    expect(res.headers.get('access-control-expose-headers')).toContain('mcp-session-id')
    expect(await res.json()).toEqual({ ok: true })
    const plain = Response.json({ ok: true })
    expect(withTerminalCors(req('POST', 'https://evil.example'), plain)).toBe(plain)
  })
})
