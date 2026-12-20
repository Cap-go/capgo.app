/**
 * CORS for browser terminal clients. `/terminal/*` is routed to this standalone worker, so the
 * main API's `useCors` middleware does not apply. Origins mirror the main API defaults
 * (Capgo console and site domains) plus local development hosts.
 */
const ALLOWED_ORIGINS = new Set([
  ...['capgo.app', 'preprod.capgo.app', 'development.capgo.app'].map(domain => `https://console.${domain}`),
  'https://capgo.app',
  'https://preprod.capgo.app',
  'https://development.capgo.app',
])

const ALLOW_HEADERS = 'Content-Type, Authorization, capgkey, x-api-key, X-Capgo-Terminal-Session, mcp-session-id, mcp-protocol-version, Last-Event-ID'
const EXPOSE_HEADERS = 'mcp-session-id'
const ALLOW_METHODS = 'GET, POST, DELETE, OPTIONS'

export function allowedTerminalCorsOrigin(origin: string | null): string | null {
  if (!origin)
    return null
  let parsed: URL
  try {
    parsed = new URL(origin)
  }
  catch {
    return null
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')
    return null
  if (ALLOWED_ORIGINS.has(parsed.origin))
    return parsed.origin
  if (['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname))
    return parsed.origin
  return null
}

/** Answers a CORS preflight; disallowed origins get no CORS headers, so the browser blocks them. */
export function terminalPreflightResponse(request: Request): Response {
  const origin = allowedTerminalCorsOrigin(request.headers.get('origin'))
  const headers = new Headers({ Vary: 'Origin' })
  if (origin) {
    headers.set('Access-Control-Allow-Origin', origin)
    headers.set('Access-Control-Allow-Methods', ALLOW_METHODS)
    headers.set('Access-Control-Allow-Headers', ALLOW_HEADERS)
    headers.set('Access-Control-Max-Age', '600')
  }
  return new Response(null, { status: 204, headers })
}

/** Adds CORS headers to a response for an allowed origin. WebSocket upgrades are returned unchanged. */
export function withTerminalCors(request: Request, response: Response): Response {
  const origin = allowedTerminalCorsOrigin(request.headers.get('origin'))
  if (!origin || response.status === 101)
    return response
  const wrapped = new Response(response.body, response)
  wrapped.headers.set('Access-Control-Allow-Origin', origin)
  wrapped.headers.set('Access-Control-Expose-Headers', EXPOSE_HEADERS)
  wrapped.headers.append('Vary', 'Origin')
  return wrapped
}
