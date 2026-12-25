import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import { Hono } from 'hono/tiny'
import { quickError } from '../utils/hono.ts'
import { closeClient, getPgClient, withPgTransaction } from '../utils/pg.ts'
import { throwDatabaseLookupError } from '../utils/pg_auth_lookup.ts'
import { getEnv } from '../utils/utils.ts'
import { checkEmailChangeTokens } from './auth_queries.generated.ts'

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
  /^sso\/saml\/(?:acs|metadata)$/,
  /^factors$/,
  /^factors\/[\w-]+$/,
  /^factors\/[\w-]+\/(?:challenge|verify)$/,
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

// Everything GoTrue reads on /verify. The request is rebuilt from these names only,
// so the check below and GoTrue always see the same type and token.
const VERIFY_QUERY_PARAMS = ['type', 'token', 'token_hash', 'redirect_to'] as const
const VERIFY_BODY_FIELDS = ['type', 'token', 'token_hash', 'email', 'phone', 'redirect_to', 'gotrue_meta_security'] as const
const NEW_ADDRESS_FIRST_MESSAGE = 'Please open the link sent to your new email address to confirm this change.'
const LINK_EXPIRED_MESSAGE = 'Email link is invalid or has expired'

function verifySearch(requestUrl: string): string {
  const received = new URL(requestUrl).searchParams
  const params = new URLSearchParams()
  for (const [name, value] of received) {
    if (VERIFY_QUERY_PARAMS.some(known => known === name) && !params.has(name))
      params.set(name, value)
  }
  const search = params.toString()
  return search ? `?${search}` : ''
}

function verifyBody(body: ArrayBuffer | undefined): Record<string, unknown> | null {
  try {
    const received: unknown = JSON.parse(new TextDecoder().decode(body))
    if (typeof received !== 'object' || received === null || Array.isArray(received))
      return null
    return Object.fromEntries(VERIFY_BODY_FIELDS
      .filter(name => Object.hasOwn(received, name))
      .map(name => [name, (received as Record<string, unknown>)[name]]))
  }
  catch {
    return null
  }
}

type EmailChangeLink = 'confirmable' | 'awaits_new_address' | 'unknown'

// With auto-confirmed mailboxes GoTrue completes an email change on either of its
// two links. The link of the current address says nothing about the new mailbox,
// so it only counts once the new address is confirmed. Only a link known to be
// confirmable is relayed: a token that is not found is refused, and so is any token
// when the lookup fails.
async function readEmailChangeLink(c: Context<MiddlewareKeyVariables>, tokenHashes: string[]): Promise<EmailChangeLink> {
  let pgClient: Awaited<ReturnType<typeof getPgClient>> | undefined
  try {
    pgClient = await getPgClient(c)
    // In a transaction so Hyperdrive never answers it from its query cache.
    const { awaits_new_address, confirmable_tokens } = await withPgTransaction(pgClient, tx => checkEmailChangeTokens.run(tx, { tokenHashes }))
    if (awaits_new_address)
      return 'awaits_new_address'
    return tokenHashes.length > 0 && confirmable_tokens === tokenHashes.length ? 'confirmable' : 'unknown'
  }
  catch (error) {
    return throwDatabaseLookupError(c, 'email_change_verify', error)
  }
  finally {
    if (pgClient)
      await closeClient(c, pgClient)
  }
}

// Same shape as GoTrue's own redirects: the login page shows the message.
function loginRedirect(c: Context<MiddlewareKeyVariables>, fragment: Record<string, string>) {
  const location = `${trimTrailingSlashes(getEnv(c, 'WEBAPP_URL'))}/login#${new URLSearchParams(fragment)}`
  return new Response(null, { status: 303, headers: { location, 'cache-control': 'no-store' } })
}

function refuseEmailChangeLink(c: Context<MiddlewareKeyVariables>, link: Exclude<EmailChangeLink, 'confirmable'>) {
  if (link === 'awaits_new_address') {
    return c.req.method === 'POST'
      ? quickError(409, 'email_change_new_address_first', NEW_ADDRESS_FIRST_MESSAGE)
      : loginRedirect(c, { message: NEW_ADDRESS_FIRST_MESSAGE })
  }
  return c.req.method === 'POST'
    ? quickError(403, 'otp_expired', LINK_EXPIRED_MESSAGE)
    : loginRedirect(c, { error: 'access_denied', error_code: 'otp_expired', error_description: LINK_EXPIRED_MESSAGE })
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
  const upstream = new URL(`https://gotrue/${path}`)
  upstream.search = path === 'verify' ? verifySearch(c.req.url) : new URL(c.req.url).search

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

  if (path === 'verify') {
    let fields: Record<string, unknown> = Object.fromEntries(upstream.searchParams)
    if (c.req.method === 'POST') {
      const posted = verifyBody(body)
      if (!posted)
        return quickError(400, 'invalid_body', 'Invalid verify request')
      // Codes are not sent for an email change: only the links are.
      if (posted.type === 'email_change' && (typeof posted.token_hash !== 'string' || posted.token !== undefined))
        return quickError(400, 'email_change_link_required', 'Confirm an email change with the link sent by email')
      fields = posted
      body = new TextEncoder().encode(JSON.stringify(posted)).buffer
      headers.set('content-type', 'application/json')
    }
    if (fields.type === 'email_change') {
      const tokenHashes = [...new Set([fields.token, fields.token_hash].filter((token): token is string => typeof token === 'string' && token.length > 0))]
      const link = await readEmailChangeLink(c, tokenHashes)
      if (link !== 'confirmable')
        return refuseEmailChangeLink(c, link)
    }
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
