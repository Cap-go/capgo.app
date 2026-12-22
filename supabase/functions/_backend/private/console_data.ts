import type { Context } from 'hono'
import type { DurableObjectNamespace } from '@cloudflare/workers-types'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import { Hono } from 'hono/tiny'
import { decodeJwt } from 'jose'
import { z } from 'zod'
import { CONSOLE_RPCS, CONSOLE_TABLES } from '../utils/console_query_allowlist.ts'
import { parseBody, quickError, useCors } from '../utils/hono.ts'
import { getClaimsFromJWT, middlewareAuth } from '../utils/hono_jwt.ts'
import { canAccessImagePath } from '../utils/image_access.ts'
import { createImageToken, downloadImage, imageExists, removeImages, uploadImage, verifyImageToken } from '../utils/image_storage.ts'
import { cloudlogErr } from '../utils/logging.ts'
import { consoleQueryBillingDenial } from './console_query_billing.ts'
import { runConsoleQuery } from './console_query_run.ts'
import { getStorageAllowedOrigins, normalizeImagePath } from '../utils/storage.ts'
import { defaultUserCountry } from '../utils/user_country.ts'
import { app as consoleAuthProxy } from './console_auth_proxy.ts'
import { app as consoleCaptchaFallback } from './console_captcha_fallback.ts'

// The console records PostgREST builder calls and runs them here as the caller's
// Postgres role, so the browser never talks to Supabase for table or RPC data.
// Only these builder methods are accepted; grants and RLS still decide record access.
const operations = z.enum(['select', 'insert', 'update', 'upsert', 'delete', 'eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'like', 'ilike', 'is', 'in', 'contains', 'containedBy', 'overlaps', 'not', 'or', 'filter', 'match', 'order', 'limit', 'range', 'single', 'maybeSingle', 'throwOnError'])
const querySchema = z.object({
  kind: z.enum(['table', 'rpc']),
  name: z.string().min(1).max(100),
  args: z.array(z.unknown()).max(2),
  operations: z.array(z.object({ method: operations, args: z.array(z.unknown()).max(3) })).max(64),
})
// Same ceiling the storage bucket applied before uploads went through the API.
const MAX_IMAGE_BYTES = 50 * 1024 * 1024
// Raster formats only: never store caller-chosen types such as SVG or HTML as images.
const ALLOWED_IMAGE_CONTENT_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif'])
const imagePathSchema = z.string().min(1).max(1024).refine(path => path.split('/').every(segment => segment !== '.' && segment !== '..'))

/** A bearer user session (role authenticated with a subject); the anon or service key never qualifies. */
export function isUserSessionToken(authorization: string): boolean {
  if (!authorization.startsWith('Bearer '))
    return false
  try {
    const claims = decodeJwt(authorization.slice(7))
    return claims.role === 'authenticated' && typeof claims.sub === 'string' && claims.sub.length > 0
  }
  catch {
    return false
  }
}

export const app = new Hono<MiddlewareKeyVariables>()
app.use('*', useCors)
app.route('/auth', consoleAuthProxy)
app.route('/captcha_fallback', consoleCaptchaFallback)

app.post('/query', async (c) => {
  const parsed = querySchema.safeParse(await parseBody(c))
  if (!parsed.success)
    return quickError(400, 'invalid_query', 'Invalid console query')
  const request = parsed.data
  if (!(request.kind === 'table' ? CONSOLE_TABLES : CONSOLE_RPCS).has(request.name))
    return quickError(403, 'unsupported_query', 'Unsupported console query')

  const authorization = c.req.header('authorization')
  if (authorization) {
    // Reject a token that is not even a user session before asking auth to verify it.
    if (!isUserSessionToken(authorization))
      return quickError(401, 'invalid_jwt', 'Invalid JWT')
  }
  else if (!(request.kind === 'rpc' && request.name === 'is_not_deleted')) {
    // Only the pre-login deleted-account probe may run as anon.
    return quickError(401, 'not_authenticated', 'Not authenticated')
  }

  // Verify the signature before any claim is written into a Postgres GUC.
  // A forged token still answers in the PostgREST body so the console sees data: null.
  if (authorization) {
    const claims = await getClaimsFromJWT(c, authorization)
    if (!claims?.sub || claims.role !== 'authenticated') {
      return c.json({ data: null, error: { message: 'Invalid JWT', code: 'PGRST301', details: null }, count: null, status: 401 })
    }
    // Paywall (no-op without Stripe). Answers in the PostgREST body like the errors above.
    const billingDenial = await consoleQueryBillingDenial(c, request, { userId: claims.sub, jwt: authorization.slice(7), claims })
    if (billingDenial)
      return c.json(billingDenial)
    return c.json(await runConsoleQuery(c, defaultUserCountry(c, request), { role: 'authenticated', claims }))
  }
  return c.json(await runConsoleQuery(c, request, { role: 'anon' }))
})

// Images live in R2. The storage bucket RLS that used to guard them is
// enforced by canAccessImagePath; responses keep the supabase-js storage shape.
function storageError(message: string, statusCode: string) {
  return { data: null, error: { message, statusCode, error: message } }
}

app.post('/images/upload', middlewareAuth, async (c) => {
  const parsedPath = imagePathSchema.safeParse(c.req.header('x-image-path'))
  if (!parsedPath.success)
    return quickError(400, 'invalid_path', 'Invalid image path')
  const path = parsedPath.data
  // Refuse declared oversize uploads before buffering; the byte check below covers undeclared ones.
  if (Number(c.req.header('content-length') ?? 0) > MAX_IMAGE_BYTES)
    return quickError(413, 'image_too_large', 'Image must be smaller than 50 MB')
  const contentType = c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase() ?? ''
  if (!ALLOWED_IMAGE_CONTENT_TYPES.has(contentType))
    return quickError(415, 'invalid_image_content_type', 'Image must be a PNG, JPEG, WebP, GIF or AVIF file')
  if (!await canAccessImagePath(c, path, 'write'))
    return c.json(storageError('new row violates row-level security policy', '403'))
  const file = await c.req.arrayBuffer()
  // Same ceiling the storage bucket applied before uploads went through the API.
  if (file.byteLength > MAX_IMAGE_BYTES)
    return quickError(413, 'image_too_large', 'Image must be smaller than 50 MB')
  try {
    const result = await uploadImage(c, path, new Uint8Array(file), {
      contentType,
      upsert: c.req.header('x-image-upsert') === 'true',
    })
    if (result === 'conflict')
      return c.json(storageError('The resource already exists', '409'))
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'console image upload failed', path, error })
    return c.json(storageError('Image upload failed', '500'))
  }
  return c.json({ data: { path, fullPath: `images/${path}` }, error: null })
})

// Image elements cannot send the session bearer header, so the console asks
// once for an image token (a JWT-like credential that can only read images) and
// puts it in every image URL: `/images/read?path=<object path>&t=<token>`.
app.post('/images/token', middlewareAuth, async (c) => {
  const issued = await createImageToken(c, c.get('auth')!.userId)
  if (!issued)
    return quickError(502, 'image_token_failed', 'Unable to issue an image token')
  return c.json({ data: issued, error: null })
})

function imageReadUrl(c: Context, path: string, token: string) {
  const url = new URL(c.req.url)
  url.pathname = url.pathname.replace(/\/images\/[a-z]+\/?$/, '/images/read')
  url.search = ''
  url.searchParams.set('path', path)
  url.searchParams.set('t', token)
  return url.href
}

// Kept for legacy values stored as full storage URLs (only this server knows the
// storage origin) and for consoles loaded before image tokens existed.
app.post('/images/sign', middlewareAuth, async (c) => {
  const body = z.object({ path: imagePathSchema, expiresIn: z.number().int().min(1).max(604800) }).safeParse(await parseBody(c))
  if (!body.success)
    return quickError(400, 'invalid_body', 'Invalid image request')
  let path = body.data.path
  if (path.includes('://')) {
    const key = imagePathSchema.safeParse(normalizeImagePath(path, { allowedOrigins: getStorageAllowedOrigins(c) }))
    if (!key.success)
      return quickError(400, 'invalid_path', 'Image URL is not from Capgo storage')
    path = key.data
  }
  if (!await canAccessImagePath(c, path, 'read'))
    return c.json(storageError('Object not found', '404'))
  // Storage refused to sign missing objects; callers rely on that to show a placeholder.
  let exists: boolean
  try {
    exists = await imageExists(c, path)
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'console image sign lookup failed', path, error })
    return quickError(502, 'image_sign_failed', 'Unable to sign image')
  }
  if (!exists)
    return c.json(storageError('Object not found', '404'))
  const issued = await createImageToken(c, c.get('auth')!.userId, body.data.expiresIn)
  if (!issued)
    return quickError(502, 'image_sign_failed', 'Unable to sign image')
  return c.json({ data: { signedUrl: imageReadUrl(c, path, issued.token), path }, error: null })
})

app.get('/images/read', async (c) => {
  const query = z.object({ path: imagePathSchema, t: z.string().min(1).max(512) }).safeParse(c.req.query())
  if (!query.success)
    return quickError(400, 'invalid_image', 'Invalid image request')
  const userId = await verifyImageToken(c, query.data.t)
  if (!userId)
    return quickError(401, 'invalid_image_token', 'Image token is invalid or expired')
  // Run the same per-path check as any signed-in request, as the token's user.
  c.set('auth', { userId, authType: 'jwt', apikey: null, jwt: null })
  if (!await canAccessImagePath(c, query.data.path, 'read'))
    return quickError(404, 'image_unavailable', 'Image is unavailable')
  let response: Response | null
  try {
    response = await downloadImage(c, query.data.path)
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'console image read failed', path: query.data.path, error })
    return quickError(502, 'image_unavailable', 'Image is unavailable')
  }
  if (!response)
    return quickError(404, 'image_unavailable', 'Image is unavailable')
  // The browser keeps the image and revalidates: icons are replaced in place
  // (`.../icon`), so a max-age would show a stale one after an upload.
  const headers = new Headers({
    'Cache-Control': 'private, no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': 'sandbox; default-src \'none\'',
  })
  const etag = response.headers.get('etag')
  if (etag)
    headers.set('ETag', etag)
  if (etag && c.req.header('if-none-match') === etag) {
    await response.body?.cancel()
    return new Response(null, { status: 304, headers })
  }
  headers.set('Content-Type', response.headers.get('content-type') ?? 'application/octet-stream')
  return new Response(response.body as unknown as ReadableStream, { headers })
})

app.post('/images/remove', middlewareAuth, async (c) => {
  const body = z.object({ paths: z.array(imagePathSchema).min(1).max(20) }).safeParse(await parseBody(c))
  if (!body.success)
    return quickError(400, 'invalid_body', 'Invalid image request')
  // Like storage RLS, paths the caller may not delete are skipped, not reported.
  const allowed = await Promise.all(body.data.paths.map(path => canAccessImagePath(c, path, 'delete')))
  const removable = body.data.paths.filter((_, index) => allowed[index])
  try {
    await removeImages(c, removable)
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'console image remove failed', paths: removable, error })
    return c.json(storageError('Image delete failed', '500'))
  }
  return c.json({ data: removable.map(name => ({ name })), error: null })
})

// Org-scoped CLI activity over a hibernatable WebSocket, replacing the Supabase
// realtime websocket. Backed by the ConsoleEvents durable object on Cloudflare only.
// Browsers cannot set headers on a WebSocket, so the session token may also arrive
// as a `bearer.<jwt>` subprotocol next to CONSOLE_EVENTS_PROTOCOL. The object closes
// each socket after a few minutes, and every reconnect re-checks the session and
// org access here. Requests without an upgrade (pre-WebSocket consoles) get 503,
// which those clients treat as "no events backend" and stop retrying.
const CONSOLE_EVENTS_PROTOCOL = 'capgo-console-events'
const BEARER_PROTOCOL_PREFIX = 'bearer.'

export function consoleEventsAuthorization(authorization: string | undefined, protocols: string | undefined): string | undefined {
  if (authorization)
    return authorization
  const token = protocols?.split(',').map(protocol => protocol.trim()).find(protocol => protocol.startsWith(BEARER_PROTOCOL_PREFIX))
  return token ? `Bearer ${token.slice(BEARER_PROTOCOL_PREFIX.length)}` : undefined
}

const TRANSIENT_CONSOLE_EVENTS_ERROR_FRAGMENTS = [
  'network connection lost',
  'moved to a different machine',
  'storage operation exceeded timeout',
  'caused object to be reset',
  // Cloudflare raises a generic "internal error; reference = <id>" with no
  // retryable flag when a Worker-to-Durable-Object call fails at the infra layer.
  'internal error; reference',
]

export function isTransientConsoleEventsError(error: unknown): boolean {
  if (!error || typeof error !== 'object')
    return false
  const candidate = error as { retryable?: unknown, durableObjectReset?: unknown, overloaded?: unknown, message?: unknown }
  if (candidate.retryable === true || candidate.durableObjectReset === true || candidate.overloaded === true)
    return true
  if (typeof candidate.message !== 'string')
    return false
  const normalized = candidate.message.toLowerCase()
  if (normalized.includes('durable object') && normalized.includes('reset'))
    return true
  return TRANSIENT_CONSOLE_EVENTS_ERROR_FRAGMENTS.some(fragment => normalized.includes(fragment))
}

export async function fetchConsoleEventsSubscription(
  events: DurableObjectNamespace,
  orgId: string,
  headers: Record<string, string>,
) {
  const subscribe = () => events.get(events.idFromName(orgId)).fetch('https://console-events/subscribe', { headers })
  try {
    return await subscribe()
  }
  catch (error) {
    if (!isTransientConsoleEventsError(error))
      throw error
    // Re-acquire a fresh stub once so a transient DO reset/placement error recovers inline.
    return await subscribe()
  }
}

app.get('/events', async (c) => {
  const events = (c.env as { CONSOLE_EVENTS?: DurableObjectNamespace } | undefined)?.CONSOLE_EVENTS
  if (!events || c.req.header('upgrade')?.toLowerCase() !== 'websocket')
    return quickError(503, 'events_unavailable', 'Console events are unavailable', {}, undefined, { alert: false })
  const orgId = z.uuid().safeParse(c.req.query('org_id'))
  if (!orgId.success)
    return quickError(400, 'invalid_org', 'Invalid organization')
  const authorization = consoleEventsAuthorization(c.req.header('authorization'), c.req.header('sec-websocket-protocol'))
  const claims = authorization ? await getClaimsFromJWT(c, authorization) : null
  if (!claims?.sub || claims.role !== 'authenticated')
    return quickError(401, 'invalid_jwt', 'Invalid JWT')
  const visible = await runConsoleQuery(c, {
    kind: 'table',
    name: 'orgs',
    args: [],
    operations: [{ method: 'select', args: ['id'] }, { method: 'eq', args: ['id', orgId.data] }, { method: 'maybeSingle', args: [] }],
  }, { role: 'authenticated', claims })
  if (visible.error || !visible.data)
    return quickError(403, 'not_authorized', 'Not authorized')
  const headers: Record<string, string> = { Upgrade: 'websocket' }
  if (typeof claims.exp === 'number')
    headers['x-session-expires-at'] = String(claims.exp * 1000)
  let response: Awaited<ReturnType<ReturnType<DurableObjectNamespace['get']>['fetch']>>
  try {
    response = await fetchConsoleEventsSubscription(events, orgId.data, headers)
  }
  catch (error) {
    if (isTransientConsoleEventsError(error))
      return quickError(503, 'events_retryable', 'Console events temporarily unavailable', { retryAfterSeconds: 1 }, error, { alert: false })
    throw error
  }
  const webSocket = (response as unknown as { webSocket?: WebSocket | null }).webSocket
  if (response.status !== 101 || !webSocket)
    return new Response(response.body as unknown as ReadableStream, { headers: Array.from(response.headers.entries()), status: response.status })
  // A fresh Response keeps the headers mutable for the CORS middleware.
  return new Response(null, { status: 101, webSocket, headers: { 'Sec-WebSocket-Protocol': CONSOLE_EVENTS_PROTOCOL } } as ResponseInit)
})
