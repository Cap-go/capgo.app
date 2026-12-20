import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import { Hono } from 'hono/tiny'
import { quickError } from '../utils/hono.ts'
import { getEnv } from '../utils/utils.ts'

// The console never talks to GoTrue directly: its auth client sends the same
// GoTrue requests here and this route relays them through the GOTRUE binding.
// Only the user-facing endpoints are reachable; admin and generate-link endpoints
// are not, so this is never more than what the browser could already do.
const ALLOWED_PATHS = [
  /^token$/,
  /^signup$/,
  /^logout$/,
  /^user$/,
  /^otp$/,
  /^verify$/,
  /^resend$/,
  /^recover$/,
  /^reauthenticate$/,
  /^sso$/,
  /^authorize$/,
  /^callback$/,
  /^sso\/saml\/(?:acs|metadata)$/,
  /^factors$/,
  /^factors\/[\w-]+$/,
  /^factors\/[\w-]+\/(?:challenge|verify)$/,
  /^settings$/,
  /^passkeys$/,
  /^passkeys\/(?:authentication|registration)\/(?:options|verify)$/,
  /^passkeys\/[\w-]+$/,
  /^\.well-known\/jwks\.json$/,
  /^health$/,
]

const MAX_BODY_BYTES = 64 * 1024
// IdP assertions carry signatures and certificates, well beyond a JSON auth body.
const SAML_ACS_MAX_BODY_BYTES = 512 * 1024
// A signed session or anon token; anything else is not relayed.
const JWT_BEARER = /^Bearer [\w-]+\.[\w-]+\.[\w-]+$/
const MOUNT = '/console/auth/'

// Browser headers worth relaying; everything else (cookies, host, origin) stays here.
const RELAYED_REQUEST_HEADERS = ['accept', 'accept-language', 'content-type', 'user-agent', 'x-client-info', 'x-supabase-api-version']
const RELAYED_RESPONSE_HEADERS = ['content-type', 'location', 'x-sb-error-code', 'retry-after']

function trimTrailingSlashes(value: string) {
  let end = value.length
  while (end > 0 && value[end - 1] === '/')
    end--
  return value.slice(0, end)
}

export function consoleAuthPath(requestPath: string): string | null {
  const index = requestPath.indexOf(MOUNT)
  if (index < 0)
    return null
  const path = trimTrailingSlashes(requestPath.slice(index + MOUNT.length))
  return ALLOWED_PATHS.some(pattern => pattern.test(path)) ? path : null
}

// GoTrue is only reachable through this relay, so it trusts the address set here
// (GOTRUE_RATE_LIMIT_HEADER) and checks the CAPTCHA itself. Only a user session is
// relayed: no API key, so no admin identity ever reaches a public route.
function relayHeaders(c: Context<MiddlewareKeyVariables>): Record<string, string> {
  const session = c.req.header('authorization') ?? ''
  // Only Cloudflare's own header: it cannot be set by the client, x-forwarded-for can.
  const cfClientIp = c.req.header('cf-connecting-ip')
  return {
    ...(JWT_BEARER.test(session) ? { authorization: session } : {}),
    ...(cfClientIp ? { 'x-forwarded-for': cfClientIp } : {}),
  }
}

async function readAuthBody(c: Context, maxBytes: number): Promise<ArrayBuffer | undefined> {
  const declared = Number(c.req.header('content-length') ?? 0)
  if (declared > maxBytes)
    return undefined
  const stream = c.req.raw.body
  if (!stream)
    return undefined
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done)
      break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => {})
      return undefined
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes.buffer
}

// Mounted under the console data app, which already applies CORS.
export const app = new Hono<MiddlewareKeyVariables>()

app.all('/*', async (c) => {
  const goTrue = c.env?.GOTRUE
  if (!goTrue)
    return quickError(503, 'gotrue_unavailable', 'GOTRUE binding missing', { envName: getEnv(c, 'ENV_NAME') })
  const path = consoleAuthPath(c.req.path)
  if (!path)
    return quickError(404, 'unsupported_auth_endpoint', 'Unsupported auth endpoint')
  const requestSearch = new URL(c.req.url).searchParams
  // Only GitHub OAuth is enabled for social sign-in/sign-up.
  if (path === 'authorize') {
    if (c.req.method !== 'GET')
      return quickError(405, 'method_not_allowed', 'Method not allowed')
    if ((requestSearch.get('provider') ?? '').toLowerCase() !== 'github')
      return quickError(400, 'unsupported_oauth_provider', 'Only GitHub OAuth is supported')
  }
  if (path === 'callback' && c.req.method !== 'GET')
    return quickError(405, 'method_not_allowed', 'Method not allowed')
  const upstream = new URL(`https://gotrue/${path}`)
  upstream.search = new URL(c.req.url).search

  const headers = new Headers()
  for (const name of RELAYED_REQUEST_HEADERS) {
    const value = c.req.header(name)
    if (value)
      headers.set(name, value)
  }
  for (const [name, value] of Object.entries(relayHeaders(c)))
    headers.set(name, value)

  let body: ArrayBuffer | undefined
  if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
    body = await readAuthBody(c, path === 'sso/saml/acs' ? SAML_ACS_MAX_BODY_BYTES : MAX_BODY_BYTES)
    if (body === undefined && c.req.raw.body)
      return quickError(413, 'auth_request_too_large', 'Auth request too large')
  }

  const response = await goTrue.fetch(upstream, { method: c.req.method, headers, body, redirect: 'manual' })
  const responseHeaders = new Headers()
  for (const name of RELAYED_RESPONSE_HEADERS) {
    const value = response.headers.get(name)
    if (value)
      responseHeaders.set(name, value)
  }
  responseHeaders.set('cache-control', 'no-store')
  return new Response(response.body, { status: response.status, headers: responseHeaders })
})
