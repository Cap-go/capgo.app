import { getAgentByName } from './lib/agent_routing.ts'
import { TERMINAL_DEFAULT_SESSION_MINUTES, TERMINAL_IDLE_MS, TERMINAL_INTERNAL_BODY_MAX_BYTES, TERMINAL_MAX_CONCURRENCY_PER_ORG, TERMINAL_MAX_SESSION_MINUTES } from './lib/constants.ts'
import { allowedTerminalCorsOrigin, terminalPreflightResponse, withTerminalCors } from './lib/cors.ts'
import { authErrorResponse } from './lib/errors.ts'
import {
  extractApiKey,
  normalizeTerminalPath,
  parseSessionRoute,
  readBodyTextWithinLimit,
  readSessionJsonBody,
} from './lib/http.ts'
import {
  buildSessionKey,
  terminalDurableObjectName,
  terminalMcpSessionHeaderId,
} from './lib/security.ts'
import { mcpRequestIncludesInitialize } from './lib/mcp_rpc.ts'
import { handleTerminalMcpRequest, precheckTerminalMcpGet, validateTerminalMcpPostBody, type TerminalMcpPrecheckedPost } from './lib/mcp_serve.ts'
import {
  activeTerminalSession,
  consumeTerminalWsToken,
  finishTerminalSession,
  reserveTerminalSession,
  setTerminalWsToken,
  sha256Hex,
  validateApiKeyForApp,
} from './lib/apikey.ts'
import { stripClientMcpHeaders, wsConnectAuth } from './lib/ws.ts'
import { TerminalSession, type TerminalEnv } from './terminal_session.ts'

const WS_TOKEN_TTL_SECONDS = 300
function parseSessionKeyParts(sessionKey: string): { orgId: string, appId: string } | null {
  const parsed = parseMcpSessionKey(sessionKey)
  if (!parsed)
    return null
  return { orgId: parsed.orgId, appId: parsed.appId }
}

function parseMcpSessionKey(sessionKey: string): { orgId: string, appId: string, sessionKey: string } | null {
  const trimmed = sessionKey.trim()
  const parts = trimmed.split(':')
  if (parts.length < 3)
    return null
  const orgId = parts[0]?.trim()
  const appId = parts[1]?.trim()
  const sessionId = parts.slice(2).join(':').trim()
  if (!orgId || !appId || !sessionId || sessionId.length > 128)
    return null
  // Keys are issued with the lowercase org UUID; any other spelling is not a key we issued.
  const canonical = buildSessionKey(orgId.toLowerCase(), appId, sessionId)
  if (canonical !== trimmed)
    return null
  return { orgId, appId, sessionKey: canonical }
}

function parseStartSessionBody(
  raw: unknown,
): { orgId: string, appId: string, sessionId: string } | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    return null
  const body = raw as Record<string, unknown>
  const orgId = body.org_id
  const appId = body.app_id
  const sessionId = body.session_id
  if (typeof orgId !== 'string' || !orgId.trim())
    return null
  if (typeof appId !== 'string' || !appId.trim())
    return null
  if (typeof sessionId !== 'string' || !sessionId.trim())
    return null
  const trimmedSessionId = sessionId.trim()
  if (trimmedSessionId.length > 128 || trimmedSessionId.includes(':'))
    return null
  // One spelling per org: PostgreSQL returns UUIDs in lowercase, and the session key (and so
  // the Durable Object and concurrency row) must not differ between two spellings of one org.
  return { orgId: orgId.trim().toLowerCase(), appId: appId.trim(), sessionId: trimmedSessionId }
}

function parseEndSessionBody(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    return null
  const sessionKey = (raw as Record<string, unknown>).session_key
  if (typeof sessionKey !== 'string' || !sessionKey.trim())
    return null
  return sessionKey.trim()
}

function reserveStatus(error: string | undefined): number {
  if (error === 'concurrency_limit')
    return 429
  // The plan's included terminal minutes are used and the org has no usage credits.
  if (error === 'terminal_time_exceeded')
    return 402
  if (error === 'session_ended')
    return 410
  return 403
}

async function ensureReserved(
  hyperdrive: TerminalEnv['HYPERDRIVE_CAPGO_DIRECT_EU'],
  input: Parameters<typeof reserveTerminalSession>[1],
): Promise<Response | { reused: boolean, created: boolean, startedAtMs?: number, maxDurationMinutes?: number, reservedKeyId?: string }> {
  const reserved = await reserveTerminalSession(hyperdrive, input)
  if (!reserved.ok)
    return Response.json({ error: reserved.error ?? 'reserve_failed' }, { status: reserveStatus(reserved.error) })
  return {
    reused: reserved.reused === true,
    created: reserved.created === true,
    startedAtMs: reserved.startedAtMs,
    maxDurationMinutes: reserved.maxDurationMinutes,
    reservedKeyId: reserved.reservedKeyId,
  }
}

/**
 * Whether a start may record its key as the session's creator: the request that created the
 * reservation, or a retry by the key the reservation was made with (its first arm was lost).
 */
function mayCreateSession(reserved: { created: boolean, reservedKeyId?: string }, keyId: string): boolean {
  return reserved.created || reserved.reservedKeyId === keyId
}

function mintWsConnectToken(): string {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Id of the API key making an internal call (the API worker sends it on every call). */
function callerKeyId(raw: Record<string, unknown>): string | undefined {
  const id = Number(raw.apikey_id)
  return Number.isSafeInteger(id) && id > 0 ? String(id) : undefined
}

/** `apikey_id` and `capgo_apikey` the API worker sends with a start (the caller's own key). */
export function parseSessionCreator(raw: Record<string, unknown>): SessionCreator | undefined {
  const keyId = callerKeyId(raw)
  if (!keyId)
    return undefined
  // The key id alone still binds the session; without the key the CLI is just not logged in.
  const capgoApikey = typeof raw.capgo_apikey === 'string' ? raw.capgo_apikey.trim() : ''
  return capgoApikey && capgoApikey.length <= 512 ? { keyId, capgoApikey } : { keyId }
}

type InternalSessionBody = { orgId: string, appId: string, sessionId: string, raw: Record<string, unknown> }

async function readInternalBody(request: Request): Promise<InternalSessionBody | Response> {
  const text = await readBodyTextWithinLimit(request, TERMINAL_INTERNAL_BODY_MAX_BYTES)
  if (text === null)
    return Response.json({ error: 'body_too_large', limit_bytes: TERMINAL_INTERNAL_BODY_MAX_BYTES }, { status: 413 })
  let raw: unknown
  try {
    raw = JSON.parse(text)
  }
  catch {
    return Response.json({ error: 'invalid_json' }, { status: 400 })
  }
  const parsed = parseStartSessionBody(raw)
  if (!parsed || !SESSION_ID_RE.test(parsed.sessionId))
    return Response.json({ error: 'missing_fields' }, { status: 400 })
  return { ...parsed, raw: raw as Record<string, unknown> }
}

function sessionTimes(startedAtMs: number | undefined, maxDurationMinutes: number | undefined) {
  const started = startedAtMs ?? Date.now()
  const minutes = maxDurationMinutes ?? TERMINAL_DEFAULT_SESSION_MINUTES
  return {
    started_at: new Date(started).toISOString(),
    expires_at: new Date(started + minutes * 60_000).toISOString(),
    max_duration_minutes: minutes,
    idle_timeout_minutes: TERMINAL_IDLE_MS / 60_000,
  }
}

/**
 * Wakes the session Durable Object right after a start reserves it, so its idle and
 * max-duration alarm runs even when the client never connects. It does not start the
 * container. Returns false when the wake throws or answers non-2xx.
 */
type ArmProps = { sessionKey: string, orgId: string, appId: string, startedAtMs?: number, maxDurationMinutes?: number }

/**
 * The starting caller's API key (id and value), given to the session once so its sandbox
 * commands act as that key. The session then only serves calls made with that same key.
 */
export type SessionCreator = { keyId: string, capgoApikey?: string }

/** `forbidden`: the session was started with another API key and refuses this one. */
type ArmResult = 'ok' | 'forbidden' | 'failed'

async function armSessionAlarm(env: TerminalEnv, props: ArmProps, creator?: SessionCreator, options: { reuse?: boolean } = {}): Promise<ArmResult> {
  try {
    const agent = await getAgentByName(env.TERMINAL_SESSION, await terminalDurableObjectName(props.sessionKey), { props })
    // The key travels only in this request body; it is never part of the stored props.
    const body = {
      ...props,
      ...(creator ? { creatorKeyId: creator.keyId, ...(creator.capgoApikey ? { capgoApikey: creator.capgoApikey } : {}) } : {}),
      ...(options.reuse ? { reuse: true } : {}),
    }
    const response = await agent.fetch(new Request('https://do/terminal/arm', { method: 'POST', body: JSON.stringify(body) }))
    await response.body?.cancel()
    if (response.ok)
      return 'ok'
    if (response.status === 403)
      return 'forbidden'
    console.error(JSON.stringify({ event: 'terminal_arm_failed', session_key: props.sessionKey, status: response.status }))
    return 'failed'
  }
  catch (error) {
    console.error(JSON.stringify({
      event: 'terminal_arm_failed',
      session_key: props.sessionKey,
      message: error instanceof Error ? error.message : String(error),
    }))
    return 'failed'
  }
}

async function releaseRefusedMcpSession(env: TerminalEnv, sessionKey: string) {
  try {
    await finishTerminalSession(env.HYPERDRIVE_CAPGO_DIRECT_EU, sessionKey, 'ws_token_failed')
  }
  catch (error) {
    console.error(JSON.stringify({
      event: 'terminal_mcp_refused_release_failed',
      session_key: sessionKey,
      message: error instanceof Error ? error.message : String(error),
    }))
  }
}

const ARM_ATTEMPTS = 2

/** Asks the session whether this key created it. Any failure counts as no. */
async function isSessionOwner(env: TerminalEnv, props: ArmProps, keyId: string): Promise<boolean> {
  try {
    const agent = await getAgentByName(env.TERMINAL_SESSION, await terminalDurableObjectName(props.sessionKey), { props })
    const response = await agent.fetch(new Request('https://do/terminal/owner', { method: 'POST', body: JSON.stringify({ caller_key_id: keyId }) }))
    await response.body?.cancel()
    return response.ok
  }
  catch {
    return false
  }
}

/** Arms a reused session with the caller's key and answers null only on an explicit ok. */
async function confirmSessionOwner(env: TerminalEnv, props: ArmProps, creator: SessionCreator, mayCreate: boolean): Promise<Response | null> {
  for (let attempt = 1; attempt <= ARM_ATTEMPTS; attempt++) {
    const armed = await armSessionAlarm(env, props, creator, { reuse: !mayCreate })
    if (armed === 'ok')
      return null
    if (armed === 'forbidden')
      return Response.json({ error: 'session_forbidden' }, { status: 403 })
  }
  return Response.json({ error: 'terminal_unavailable' }, { status: 503 })
}
const ARM_RELEASE_ATTEMPTS = 3

/**
 * Arms a session after a start. When the arm fails for a session this request created, the
 * reservation is finished unbilled (the same zero-bill reason as a failed connect token) and
 * the start fails, so an unarmed session never holds a concurrency slot. A reused session is
 * refused (503) unless it confirms the caller is its creator; it is never released here.
 */
async function armOrReleaseNewSession(
  env: TerminalEnv,
  props: ArmProps,
  created: boolean,
  creator?: SessionCreator,
  mayCreate: boolean = created,
): Promise<Response | null> {
  // The wake is idempotent, so a transient failure gets one more try.
  for (let attempt = 1; attempt <= ARM_ATTEMPTS; attempt++) {
    // A reused reservation may only confirm the creator, unless this is the reserving key
    // retrying after its first arm was lost.
    const armed = await armSessionAlarm(env, props, creator, { reuse: !mayCreate })
    if (armed === 'ok')
      return null
    // Only a reused session has a recorded creator, so there is nothing to release here.
    if (armed === 'forbidden')
      return Response.json({ error: 'session_forbidden' }, { status: 403 })
  }
  // A reused session that could not confirm its owner is not handed out either.
  if (!created)
    return Response.json({ error: 'terminal_unavailable' }, { status: 503 })
  // If every release fails, the row stops counting against the org limit at its max duration.
  // A session whose wake did arm its alarm (only the answer was lost) is then finished by that
  // alarm and billed for its idle time, like any session that was started and not used.
  for (let attempt = 1; attempt <= ARM_RELEASE_ATTEMPTS; attempt++) {
    try {
      await finishTerminalSession(env.HYPERDRIVE_CAPGO_DIRECT_EU, props.sessionKey, 'ws_token_failed')
      break
    }
    catch (error) {
      console.error(JSON.stringify({
        event: 'terminal_arm_release_failed',
        session_key: props.sessionKey,
        attempt,
        message: error instanceof Error ? error.message : String(error),
      }))
    }
  }
  return Response.json({ error: 'terminal_unavailable' }, { status: 503 })
}

/**
 * Service-binding entrypoint for the Capgo API worker (public API and hosted MCP). It is not
 * routed from the internet: the API worker authenticates the caller and checks app.build_native
 * on the app before calling it, and derives org_id from the app itself.
 */
export async function handleTerminalInternalFetch(request: Request, env: TerminalEnv): Promise<Response> {
  if (request.method !== 'POST')
    return Response.json({ error: 'method_not_allowed' }, { status: 405 })
  const path = new URL(request.url).pathname
  const body = await readInternalBody(request)
  if (body instanceof Response)
    return body
  const { orgId, appId, sessionId } = body
  const sessionKey = buildSessionKey(orgId, appId, sessionId)
  const props = { sessionKey, orgId, appId }

  try {
    if (path === '/internal/sessions') {
      const apikeyId = Number(body.raw.apikey_id)
      if (!Number.isSafeInteger(apikeyId) || apikeyId <= 0)
        return Response.json({ error: 'missing_fields' }, { status: 400 })
      const reserved = await ensureReserved(env.HYPERDRIVE_CAPGO_DIRECT_EU, {
        sessionKey,
        orgId,
        appId,
        apikeyId,
        maxDurationMinutes: TERMINAL_MAX_SESSION_MINUTES,
        maxConcurrency: TERMINAL_MAX_CONCURRENCY_PER_ORG,
      })
      if (reserved instanceof Response)
        return reserved
      const creator = parseSessionCreator(body.raw)
      const armFailed = await armOrReleaseNewSession(env, { ...props, startedAtMs: reserved.startedAtMs, maxDurationMinutes: reserved.maxDurationMinutes }, reserved.created, creator, creator ? mayCreateSession(reserved, creator.keyId) : reserved.created)
      if (armFailed)
        return armFailed
      return Response.json({ session_id: sessionId, status: 'active', ...sessionTimes(reserved.startedAtMs, reserved.maxDurationMinutes) })
    }

    if (path === '/internal/tool') {
      const active = await activeTerminalSession(env.HYPERDRIVE_CAPGO_DIRECT_EU, sessionKey)
      if (active === null)
        return Response.json({ error: 'session_ended' }, { status: 410 })
      const agent = await getAgentByName(env.TERMINAL_SESSION, await terminalDurableObjectName(sessionKey), {
        props: { ...props, ...active },
      })
      return await agent.fetch(new Request('https://do/terminal/tool', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tool: body.raw.tool, arguments: body.raw.arguments, caller_key_id: callerKeyId(body.raw) }),
      }))
    }

    if (path === '/internal/git') {
      const active = await activeTerminalSession(env.HYPERDRIVE_CAPGO_DIRECT_EU, sessionKey)
      if (active === null)
        return Response.json({ error: 'session_ended' }, { status: 410 })
      const agent = await getAgentByName(env.TERMINAL_SESSION, await terminalDurableObjectName(sessionKey), {
        props: { ...props, ...active },
      })
      const { org_id: _org, app_id: _app, session_id: _session, apikey_id: _key, ...git } = body.raw
      return await agent.fetch(new Request('https://do/terminal/git', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...git, caller_key_id: callerKeyId(body.raw) }),
      }))
    }

    if (path === '/internal/end') {
      const agent = await getAgentByName(env.TERMINAL_SESSION, await terminalDurableObjectName(sessionKey), { props })
      const ended = await agent.fetch(new Request('https://do/terminal/end', { method: 'POST', body: JSON.stringify({ caller_key_id: callerKeyId(body.raw) }) }))
      if (!ended.ok)
        return ended
      return Response.json({ session_id: sessionId, status: 'ended' })
    }
  }
  catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (message === 'session_ended')
      return Response.json({ error: 'session_ended' }, { status: 410 })
    console.error(JSON.stringify({ event: 'terminal_internal_failed', path, session_key: sessionKey, message }))
    return Response.json({ error: 'internal_error' }, { status: 500 })
  }

  return Response.json({ error: 'not_found' }, { status: 404 })
}

async function handleTerminalFetch(request: Request, env: TerminalEnv, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url)
  const path = normalizeTerminalPath(url.pathname)

  if (path === '/terminal/sessions' && request.method === 'POST') {
    const apiKey = extractApiKey(request)
    if (!apiKey)
      return Response.json({ error: 'missing_apikey' }, { status: 401 })

    const body = await readSessionJsonBody(request)
    if (body instanceof Response)
      return body
    const raw = body.raw
    const parsed = parseStartSessionBody(raw)
    if (!parsed)
      return Response.json({ error: 'missing_fields' }, { status: 400 })

    const { orgId, appId, sessionId } = parsed
    const sessionKey = buildSessionKey(orgId, appId, sessionId)
    try {
      const key = await validateApiKeyForApp(env.HYPERDRIVE_CAPGO_DIRECT_EU, apiKey, orgId, appId)
      const reserved = await ensureReserved(env.HYPERDRIVE_CAPGO_DIRECT_EU, {
        sessionKey,
        orgId,
        appId,
        apikeyId: key.apikeyId,
        maxDurationMinutes: TERMINAL_MAX_SESSION_MINUTES,
        maxConcurrency: TERMINAL_MAX_CONCURRENCY_PER_ORG,
      })
      if (reserved instanceof Response)
        return reserved
      const sessionOwnedThisRequest = reserved.created

      const creator: SessionCreator = { keyId: String(key.apikeyId), capgoApikey: apiKey }
      const armProps = { sessionKey, orgId, appId, startedAtMs: reserved.startedAtMs, maxDurationMinutes: reserved.maxDurationMinutes }
      // A reused session must confirm it belongs to this key before it gets an output stream
      // token; when that cannot be confirmed, no token is issued.
      if (!sessionOwnedThisRequest) {
        const refused = await confirmSessionOwner(env, armProps, creator, mayCreateSession(reserved, creator.keyId))
        if (refused)
          return refused
      }

      const wsToken = mintWsConnectToken()
      const wsTokenHash = await sha256Hex(wsToken)
      let tokenStored = false
      // false from the DB means the session ended or expired; a thrown error is a DB failure.
      let tokenRefused = false
      try {
        tokenStored = await setTerminalWsToken(
          env.HYPERDRIVE_CAPGO_DIRECT_EU,
          sessionKey,
          wsTokenHash,
          WS_TOKEN_TTL_SECONDS,
        )
        tokenRefused = !tokenStored
      }
      catch (error) {
        console.error(JSON.stringify({
          event: 'terminal_ws_token_set_failed',
          session_key: sessionKey,
          message: error instanceof Error ? error.message : String(error),
        }))
        tokenStored = false
      }
      if (!tokenStored) {
        if (sessionOwnedThisRequest)
          await finishTerminalSession(env.HYPERDRIVE_CAPGO_DIRECT_EU, sessionKey, 'ws_token_failed')
        if (tokenRefused)
          return Response.json({ error: 'session_ended' }, { status: 410 })
        return Response.json({ error: 'ws_token_failed' }, { status: 500 })
      }

      if (sessionOwnedThisRequest) {
        const armFailed = await armOrReleaseNewSession(env, armProps, true, creator)
        if (armFailed)
          return armFailed
      }
      const mcpQuery = `session_key=${encodeURIComponent(sessionKey)}`
      const wsQuery = `ws_token=${encodeURIComponent(wsToken)}`
      return Response.json({
        session_key: sessionKey,
        mcp_url: `${url.origin}/terminal/mcp?${mcpQuery}`,
        websocket_url: `${url.origin}/terminal/ws/${encodeURIComponent(sessionKey)}?${wsQuery}`,
        ws_connect_token: wsToken,
      })
    }
    catch (error) {
      return authErrorResponse(error)
    }
  }

  if (path === '/terminal/sessions/end' && request.method === 'POST') {
    const apiKey = extractApiKey(request)
    if (!apiKey)
      return Response.json({ error: 'missing_apikey' }, { status: 401 })
    const body = await readSessionJsonBody(request)
    if (body instanceof Response)
      return body
    const raw = body.raw
    const sessionKey = parseEndSessionBody(raw)
    if (!sessionKey)
      return Response.json({ error: 'missing_session_key' }, { status: 400 })
    const parts = parseSessionKeyParts(sessionKey)
    if (!parts)
      return Response.json({ error: 'invalid_session_key' }, { status: 400 })
    let endKeyId: string
    try {
      endKeyId = String((await validateApiKeyForApp(env.HYPERDRIVE_CAPGO_DIRECT_EU, apiKey, parts.orgId, parts.appId)).apikeyId)
    }
    catch (error) {
      return authErrorResponse(error)
    }
    const agentName = await terminalDurableObjectName(sessionKey)
    try {
      const agent = await getAgentByName(env.TERMINAL_SESSION, agentName, {
        props: { sessionKey, orgId: parts.orgId, appId: parts.appId },
      })
      return await agent.fetch(new Request('https://do/terminal/end', { method: 'POST', body: JSON.stringify({ caller_key_id: endKeyId }) }))
    }
    catch (error) {
      // An evicted Durable Object of an ended session refuses to start (its tombstone throws
      // session_ended). Stopping it again is the same success a warm object returns.
      if (error instanceof Error && error.message === 'session_ended')
        return Response.json({ status: 'ok' })
      throw error
    }
  }

  if (path.startsWith('/terminal/ws/')) {
    const sessionKey = parseSessionRoute(path, '/terminal/ws/')
    if (!sessionKey)
      return new Response('not_found', { status: 404 })
    const parts = parseSessionKeyParts(sessionKey)
    if (!parts)
      return new Response('not_found', { status: 404 })

    const wsAuth = wsConnectAuth(request, url)
    if (wsAuth.kind === 'reject_apikey')
      return new Response('forbidden', { status: 403 })
    if (wsAuth.kind === 'unauthorized')
      return new Response('unauthorized', { status: 401 })

    const tokenHash = await sha256Hex(wsAuth.wsToken)
    // The consume write only succeeds on a live session and returns its started_at, so no
    // separate (cacheable, possibly stale) status read can refuse a token already spent.
    const startedAtMs = await consumeTerminalWsToken(env.HYPERDRIVE_CAPGO_DIRECT_EU, sessionKey, tokenHash)
    if (startedAtMs === null)
      return new Response('unauthorized', { status: 401 })

    const agent = await getAgentByName(env.TERMINAL_SESSION, await terminalDurableObjectName(sessionKey), {
      props: { sessionKey, orgId: parts.orgId, appId: parts.appId, startedAtMs },
    })
    return agent.fetch(stripClientMcpHeaders(request))
  }

  if (path === '/terminal/mcp') {
    const origin = request.headers.get('origin')
    if (origin !== null && (!origin || allowedTerminalCorsOrigin(origin) !== origin))
      return Response.json({ error: 'invalid_origin' }, { status: 403 })
    // Streamable HTTP uses only these methods; anything else must not reserve a session.
    if (!['POST', 'GET', 'DELETE'].includes(request.method))
      return new Response('method_not_allowed', { status: 405, headers: { Allow: 'GET, POST, DELETE, OPTIONS' } })
    const apiKey = extractApiKey(request)
    if (!apiKey)
      return Response.json({ error: 'missing_apikey' }, { status: 401 })
    const rawSessionKey = url.searchParams.get('session_key')
      || request.headers.get('X-Capgo-Terminal-Session')
    if (!rawSessionKey)
      return Response.json({ error: 'missing_session_key' }, { status: 400 })
    const parsedKey = parseMcpSessionKey(rawSessionKey)
    if (!parsedKey)
      return Response.json({ error: 'invalid_session_key' }, { status: 400 })
    const { sessionKey, orgId, appId } = parsedKey
    let precheckedPost: TerminalMcpPrecheckedPost | undefined
    let sessionOwnedThisRequest = false
    try {
      const key = await validateApiKeyForApp(env.HYPERDRIVE_CAPGO_DIRECT_EU, apiKey, orgId, appId)
      if (request.method === 'POST') {
        const checked = await validateTerminalMcpPostBody(request)
        if (checked instanceof Response)
          return checked
        precheckedPost = checked
      }
      else if (request.method === 'GET') {
        const rejected = precheckTerminalMcpGet(request)
        if (rejected)
          return rejected
      }

      // Only an initialize creates (or rejoins) a session. GET, DELETE and every other POST
      // need an existing live session and never create or end one, so a request the MCP
      // layer would refuse cannot leave a reservation behind.
      if (!precheckedPost || !mcpRequestIncludesInitialize(precheckedPost.rawBody)) {
        // A request can wake the Durable Object before the start's arm did, so it carries the
        // reserved length too; otherwise the object would fall back to the default length.
        const clientId = request.headers.get('mcp-session-id')
        if (clientId !== null && clientId !== await terminalMcpSessionHeaderId(sessionKey))
          return Response.json({ error: 'session_not_found' }, { status: 404 })
        const active = await activeTerminalSession(env.HYPERDRIVE_CAPGO_DIRECT_EU, sessionKey)
        if (active === null)
          return Response.json({ error: 'session_not_found' }, { status: 404 })
        // Ending a session is for its creating key only, like every tool call.
        if (request.method === 'DELETE' && !await isSessionOwner(env, { sessionKey, orgId, appId, ...active }, String(key.apikeyId)))
          return Response.json({ error: 'session_forbidden' }, { status: 403 })
        return await handleTerminalMcpRequest(request, env, { sessionKey, orgId, appId, callerKeyId: String(key.apikeyId), ...active }, ctx, precheckedPost)
      }

      const reserved = await ensureReserved(env.HYPERDRIVE_CAPGO_DIRECT_EU, {
        sessionKey,
        orgId,
        appId,
        apikeyId: key.apikeyId,
        maxDurationMinutes: TERMINAL_MAX_SESSION_MINUTES,
        maxConcurrency: TERMINAL_MAX_CONCURRENCY_PER_ORG,
      })
      if (reserved instanceof Response)
        return reserved
      sessionOwnedThisRequest = reserved.created
      const mcpCreator: SessionCreator = { keyId: String(key.apikeyId), capgoApikey: apiKey }
      const mcpArmProps = { sessionKey, orgId, appId, startedAtMs: reserved.startedAtMs, maxDurationMinutes: reserved.maxDurationMinutes }
      // A new session records its creator and credential before the first tool call can run.
      if (sessionOwnedThisRequest && await armSessionAlarm(env, mcpArmProps, mcpCreator) !== 'ok') {
        sessionOwnedThisRequest = false
        await releaseRefusedMcpSession(env, sessionKey)
        return Response.json({ error: 'terminal_unavailable' }, { status: 503 })
      }
      // The reserving key retrying after its first initialize lost the arm: let it record
      // itself now. The reservation is not this request's, so it is never released here.
      if (!sessionOwnedThisRequest && mayCreateSession(reserved, mcpCreator.keyId)) {
        const refused = await confirmSessionOwner(env, mcpArmProps, mcpCreator, true)
        if (refused)
          return refused
      }
      // The reservation is a write, so it already proves the session is live; no cached
      // status read runs here.
      const response = await handleTerminalMcpRequest(request, env, {
        sessionKey,
        orgId,
        appId,
        callerKeyId: String(key.apikeyId),
        startedAtMs: reserved.startedAtMs,
        maxDurationMinutes: reserved.maxDurationMinutes,
      }, ctx, precheckedPost)
      // A session this request created and the MCP layer then refused never reached the
      // Durable Object's alarm, so release it unbilled instead of holding a slot.
      if (sessionOwnedThisRequest && !response.ok) {
        sessionOwnedThisRequest = false
        await releaseRefusedMcpSession(env, sessionKey)
      }
      return response
    }
    catch (error) {
      if (sessionOwnedThisRequest)
        await releaseRefusedMcpSession(env, sessionKey)
      if (error instanceof Error && error.message === 'session_ended')
        return Response.json({ error: 'session_not_found' }, { status: 404 })
      return authErrorResponse(error)
    }
  }

  if (path === '/terminal/health')
    return Response.json({ status: 'ok' })

  return new Response('not_found', { status: 404 })
}

export default {
  async fetch(request: Request, env: TerminalEnv, ctx: ExecutionContext): Promise<Response> {
    if (request.method === 'OPTIONS')
      return terminalPreflightResponse(request)
    let response: Response
    try {
      response = await handleTerminalFetch(request, env, ctx)
    }
    catch (error) {
      console.error(JSON.stringify({
        event: 'terminal_unhandled_error',
        message: error instanceof Error ? error.message : String(error),
      }))
      response = Response.json({ error: 'internal_error' }, { status: 500 })
    }
    return withTerminalCors(request, response)
  },
} satisfies ExportedHandler<TerminalEnv>

export { TerminalSession }

export const TerminalInternal = {
  fetch: handleTerminalInternalFetch,
} satisfies ExportedHandler<TerminalEnv>
