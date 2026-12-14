import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import type { JsonRpcResponse } from './protocol.ts'
import type { McpApiRequest, McpApiResponse, McpCaller, McpToolContext } from './tools.ts'
import { accepts } from 'hono/accepts'
import { cors } from 'hono/cors'
import { Hono } from 'hono/tiny'
import { markHostedMcpConnected } from '../utils/ai_onboarding_agent.ts'
import { CLI_CI_HEADER, readCliCiProvider } from '../utils/cicdDetection.ts'
import { setApiKeyAuthContext } from '../utils/hono_middleware.ts'
import { markInternalRequestVerified } from '../utils/internal_dispatch_auth.ts'
import { cloudlog } from '../utils/logging.ts'
import { trackPosthogEvent, trackPosthogEventBatch } from '../utils/posthog.ts'
import { isIPRateLimited, recordFailedAuth } from '../utils/rate_limit.ts'
import { checkKey } from '../utils/supabase.ts'
import type { Database } from '../utils/supabase.types.ts'
import { backgroundTask } from '../utils/utils.ts'
import { mcpToolCallEvent, newMcpSessionId } from './analytics.ts'
import { createMcpDiscoveryApp, mcpSetupPage } from './discovery.ts'
import { isModernRequest, modernErrorStatus, record, validateModernHttpRequest } from './modern_protocol.ts'
import { getProtectedResourceMetadataUrl, getResourceUrl, MCP_PATH, app as oauthApp } from './oauth.ts'
import { withPg } from './oauth_shared.ts'
import { handleJsonRpcMessage, JSON_RPC_ERRORS, jsonRpcError } from './protocol.ts'
import { TERMINAL_REQUEST_MAX_BYTES } from '../public/build/terminal.ts'
import { MCP_TOOLS_BY_NAME } from './tools.ts'

/**
 * Hosted Capgo MCP server (Streamable HTTP, stateless, JSON responses).
 *
 *   POST https://api.capgo.app/mcp            JSON-RPC endpoint
 *   GET  /.well-known/oauth-protected-resource  RFC 9728 discovery (→ OAuth 2.1 + PKCE login)
 *
 * Auth: `Authorization: Bearer <token>` where the token is a Capgo API key, either pasted by the
 * user (Lovable "API key" / header auth) or obtained through the OAuth flow in oauth.ts.
 */

export type McpDispatch = (request: Request, c: Context<MiddlewareKeyVariables>) => Response | Promise<Response>

// capgo_terminal_write_file accepts 1 MiB of UTF-8 content; JSON escaping can grow it up
// to 6x (\u00XX control characters), so the envelope uses the same budget as /build/terminal.
export const MAX_BODY_BYTES = TERMINAL_REQUEST_MAX_BYTES
// Batching was removed in MCP 2025-06-18; keep legacy batches small so one request cannot fan out.
const MAX_BATCH_MESSAGES = 20
// Messages of one batch run at most this many at a time, so a batch cannot open 20 DB connections at once.
export const MAX_BATCH_CONCURRENCY = 4
const STREAM_READ_TIMEOUT_MS = 8000
const STREAM_MAX_BYTES = 256 * 1024

const mcpCors = cors({
  origin: '*',
  allowMethods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Content-Type', 'Authorization', 'Accept', 'If-None-Match', 'Mcp-Session-Id', 'Mcp-Protocol-Version', 'Mcp-Method', 'Mcp-Name', 'Last-Event-ID', 'capgkey', 'x-api-key'],
  exposeHeaders: ['WWW-Authenticate', 'ETag', 'Mcp-Session-Id', 'Mcp-Protocol-Version'],
  maxAge: 86400,
})

export function extractToken(c: Context): string | null {
  const authorization = c.req.header('authorization')?.trim()
  if (authorization) {
    const match = /^Bearer\s+(\S.*)$/i.exec(authorization)
    return (match ? match[1] : authorization).trim() || null
  }
  return c.req.header('capgkey')?.trim() || c.req.header('x-api-key')?.trim() || null
}

function unauthorized(c: Context<MiddlewareKeyVariables>, description: string, invalidToken: boolean) {
  const params = [`resource_metadata="${getProtectedResourceMetadataUrl(c)}"`, 'scope="capgo"']
  if (invalidToken)
    params.unshift('error="invalid_token"', `error_description="${description}"`)
  c.header('WWW-Authenticate', `Bearer ${params.join(', ')}`)
  return c.json(transportError(c, -32001, description), 401)
}

/**
 * Reads a request body as UTF-8 text, or returns null once it passes maxBytes. A declared
 * Content-Length over the limit is refused without reading; otherwise every chunk is counted,
 * whatever the header says, and reading stops at the first byte past the limit.
 */
export async function readBodyWithinBytes(request: Request, maxBytes: number): Promise<string | null> {
  const declared = Number(request.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes)
    return null
  if (!request.body)
    return ''
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done)
      break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => {})
      return null
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(bytes)
}

function transportError(c: Context, code: number, message: string): JsonRpcResponse {
  const error = jsonRpcError(null, code, message)
  if (!isModernRequest(undefined, c.req.header('MCP-Protocol-Version')))
    return error
  const { id: _id, ...withoutId } = error
  return withoutId
}

async function readSseSnapshot(response: Response): Promise<string> {
  const reader = response.body?.getReader()
  if (!reader)
    return ''
  const decoder = new TextDecoder()
  let text = ''
  const deadline = Date.now() + STREAM_READ_TIMEOUT_MS
  try {
    while (text.length < STREAM_MAX_BYTES) {
      const remaining = deadline - Date.now()
      if (remaining <= 0)
        break
      const chunk = await Promise.race([
        reader.read(),
        new Promise<null>(resolve => setTimeout(resolve, remaining, null)),
      ])
      if (!chunk || chunk.done)
        break
      text += decoder.decode(chunk.value, { stream: true })
    }
  }
  finally {
    reader.cancel().catch(() => {})
  }
  // Keep only SSE payload lines; plain text bodies pass through unchanged.
  const dataLines = text.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart())
  return dataLines.length > 0 ? dataLines.join('\n') : text
}

/** Maps items with at most `limit` running at once; results keep the input order. */
export async function mapWithConcurrency<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = Array.from<R>({ length: items.length })
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await fn(items[index], index)
    }
  }
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, worker))
  return results
}

function createCaller(c: Context<MiddlewareKeyVariables>, dispatch: McpDispatch, token: string, apikey: Database['public']['Tables']['apikeys']['Row']) {
  const origin = new URL(c.req.url).origin
  const ciProvider = readCliCiProvider(c.req.header(CLI_CI_HEADER))
  return async (request: McpApiRequest): Promise<McpApiResponse> => {
    const url = new URL(request.path, origin)
    for (const [key, value] of Object.entries(request.query ?? {})) {
      if (value !== undefined && value !== null)
        url.searchParams.set(key, String(value))
    }
    const headers = new Headers({
      'capgkey': token,
      'accept': 'application/json',
      'user-agent': 'capgo-mcp',
      'x-cli-command': 'mcp',
    })
    if (ciProvider)
      headers.set(CLI_CI_HEADER, ciProvider)
    // Keep the caller's IP so per-IP rate limits and logs stay meaningful.
    for (const name of ['cf-connecting-ip', 'x-forwarded-for', 'cf-ipcountry', 'cf-ray']) {
      const value = c.req.header(name)
      if (value)
        headers.set(name, value)
    }
    let body: string | undefined
    if (request.body && request.method !== 'GET') {
      headers.set('content-type', 'application/json')
      body = JSON.stringify(request.body)
    }

    const internalRequest = new Request(url, { method: request.method, headers, body })
    // The key was verified at the MCP entry; let the API middleware reuse that row for this exact
    // Request object instead of looking the key up again. API key rate limits still apply there.
    markInternalRequestVerified(internalRequest, token, apikey)
    const response = await dispatch(internalRequest, c)
    if (request.stream && response.ok)
      return { ok: true, status: response.status, data: await readSseSnapshot(response) }

    const text = await response.text()
    let data: unknown = text
    try {
      data = text ? JSON.parse(text) : null
    }
    catch {}
    return { ok: response.ok, status: response.status, data, requestId: response.headers.get('x-request-id') ?? undefined }
  }
}

/**
 * PostHog event for one hosted MCP tool call, so hosted usage sits next to the CLI's
 * `MCP Tool Invoked`. Returns null when no tool ran: notifications get no response, and
 * requests rejected before dispatch (bad `jsonrpc` or `id`) get an error with `id: null`.
 * The caller adds `client` (see hostedMcpClient).
 */
export function hostedMcpToolEvent(message: unknown, response: JsonRpcResponse | null | undefined, userId: string) {
  const msg = message as { method?: unknown, params?: { name?: unknown } } | null
  if (msg?.method !== 'tools/call' || !response || response.id == null)
    return null
  const toolName = typeof msg.params?.name === 'string' ? msg.params.name.slice(0, 100) : 'unknown'
  const result = response.result as { isError?: unknown } | undefined
  return {
    channel: 'mcp-hosted',
    event: 'Hosted MCP Tool Invoked',
    user_id: userId,
    setPersonProperties: false,
    nonPersonTags: { tool_name: toolName, success: !response.error && !result?.isError },
  }
}

/** Client name from the OAuth request that minted the key; never the user-editable key name. */
async function hostedMcpClient(c: Context<MiddlewareKeyVariables>, apikeyId: number): Promise<string> {
  const { rows } = await withPg(c, pg => pg.query<{ client_name: string }>(
    'SELECT client_name FROM public.mcp_oauth_requests WHERE apikey_id = $1 ORDER BY created_at DESC LIMIT 1',
    [apikeyId],
  ))
  return rows[0]?.client_name ?? 'api_key'
}

interface McpExchange {
  message: unknown
  response: JsonRpcResponse | null
  startedAt: number
  durationMs: number
}

/**
 * Sends the PostHog events for every tool that ran in this HTTP request: one `Hosted MCP Tool Invoked`
 * per call (tagged with the OAuth client), plus PostHog MCP Analytics' `$mcp_tool_call` events in one
 * batch, so a slow analytics request cannot drop the established event.
 */
async function trackHostedMcpToolCalls(c: Context<MiddlewareKeyVariables>, caller: McpCaller, exchanges: McpExchange[]) {
  const toolCalls = exchanges.flatMap((exchange) => {
    const legacy = hostedMcpToolEvent(exchange.message, exchange.response, caller.userId)
    return legacy ? [{ ...exchange, legacy }] : []
  })
  if (toolCalls.length === 0)
    return
  const client = (await hostedMcpClient(c, caller.apikeyId).catch(() => 'unknown')).slice(0, 100)
  const headers = {
    userAgent: c.req.header('user-agent'),
    vendorClient: c.req.header('x-anthropic-client'),
    protocolVersion: c.req.header('MCP-Protocol-Version'),
  }
  const isKnownTool = (name: string) => MCP_TOOLS_BY_NAME.has(name)
  const sessionId = newMcpSessionId()
  const analytics = toolCalls
    .map(({ legacy: _legacy, ...exchange }) => mcpToolCallEvent({ ...exchange, userId: caller.userId, sessionId, oauthClient: client, isKnownTool, headers }))
    .filter(event => event !== null)
  await Promise.all([
    ...toolCalls.map(({ legacy }) => trackPosthogEvent(c, { ...legacy, nonPersonTags: { ...legacy.nonPersonTags, client } })),
    trackPosthogEventBatch(c, analytics),
    markHostedMcpConnected(c, caller.userId, c.get('apikey')?.rbac_id),
  ])
}

export function createMcpApp(dispatch: McpDispatch) {
  const app = new Hono<MiddlewareKeyVariables>()

  app.use('/.well-known/*', mcpCors)
  app.use('/mcp.json', mcpCors)
  app.use(`${MCP_PATH}`, mcpCors)
  app.use(`${MCP_PATH}/*`, mcpCors)
  app.route('/', oauthApp)
  app.route('/', createMcpDiscoveryApp())

  // Stateless server: no server-initiated SSE stream and no sessions to terminate.
  app.get(MCP_PATH, (c) => {
    c.header('Vary', 'Accept', { append: true })
    const representation = accepts(c, {
      header: 'Accept',
      supports: ['text/html', 'text/event-stream', 'application/json'],
      default: 'text/html',
      match: (accepted, config) => {
        const matches = config.supports.flatMap((type) => {
          // The most specific range sets the quality, including explicit q=0 exclusions.
          const ranges = [type, `${type.split('/')[0]}/*`, '*/*']
          for (const [specificity, range] of ranges.entries()) {
            const index = accepted.findIndex(accept => accept.type.toLowerCase() === range)
            if (index !== -1)
              return [{ type, q: accepted[index].q, specificity, index }]
          }
          return []
        })
        matches.sort((a, b) => b.q - a.q || a.specificity - b.specificity || a.index - b.index)
        const preferred = matches[0]
        if (!preferred)
          return config.default
        return preferred.q > 0 ? preferred.type : ''
      },
    })
    if (representation === 'text/html')
      return mcpSetupPage(c)
    c.header('Allow', 'POST, OPTIONS')
    return c.json(jsonRpcError(null, JSON_RPC_ERRORS.invalidRequest, `Use POST for MCP requests (Streamable HTTP, stateless). Configure your MCP client with the URL ${getResourceUrl(c)} and the HTTP transport.`), 405)
  })
  app.delete(MCP_PATH, (c) => {
    c.header('Allow', 'POST, OPTIONS')
    return c.json(jsonRpcError(null, JSON_RPC_ERRORS.invalidRequest, 'This server does not use sessions, so there is nothing to close. Keep sending POST requests.'), 405)
  })

  app.post(MCP_PATH, async (c) => {
    const ipLimit = await isIPRateLimited(c)
    if (ipLimit.limited)
      return c.json(transportError(c, isModernRequest(undefined, c.req.header('MCP-Protocol-Version')) ? -1 : -32002, 'Too many failed authentication attempts from this IP. Wait 15 minutes, then reconnect the Capgo MCP with a valid API key (create one at https://console.capgo.app/apikeys) or sign in again through OAuth.'), 429)

    const token = extractToken(c)
    if (!token)
      return unauthorized(c, 'Authentication required: sign in to the Capgo MCP through OAuth, or send Authorization: Bearer <Capgo API key> (create one at https://console.capgo.app/apikeys)', false)

    const apikey = await checkKey(c, token)
    if (!apikey) {
      await recordFailedAuth(c)
      return unauthorized(c, 'Invalid or expired Capgo API key: sign in to the Capgo MCP again through OAuth, or create a new key at https://console.capgo.app/apikeys and update the connection', true)
    }
    setApiKeyAuthContext(c, apikey, token)

    c.set('auth', {
      userId: apikey.user_id,
      authType: 'apikey',
      apikey,
      jwt: null,
    })
    c.set('apikey', apikey)
    c.set('parentApikey', apikey)
    c.set('capgkey', token)

    // Read only after authentication, counting UTF-8 bytes as they stream in.
    const raw = await readBodyWithinBytes(c.req.raw, MAX_BODY_BYTES)
    if (raw === null)
      return c.json(transportError(c, JSON_RPC_ERRORS.invalidRequest, 'Request body too large (max 6 MiB; capgo_terminal_write_file content is limited to 1 MiB). Send files through the signed upload URL tools (capgo_prepare_bundle_upload, capgo_request_build) instead of inline.'), 413)
    let payload: unknown
    try {
      payload = JSON.parse(raw)
    }
    catch {
      return c.json(transportError(c, JSON_RPC_ERRORS.parseError, 'Parse error: the body must be one JSON-RPC 2.0 message (or a small batch) in valid JSON.'), 400)
    }

    const modern = isModernRequest(payload, c.req.header('MCP-Protocol-Version'))
      || (Array.isArray(payload) && payload.some(message => isModernRequest(message)))
    if (modern) {
      const error = validateModernHttpRequest(payload, c.req.raw.headers)
      if (error) {
        const id = record(payload)?.id
        return c.json({ jsonrpc: '2.0', ...(typeof id === 'string' || (typeof id === 'number' && Number.isInteger(id)) ? { id } : {}), error }, modernErrorStatus(error.code))
      }
    }

    const caller: McpCaller = {
      userId: apikey.user_id,
      apikeyId: Number(apikey.id),
      apikeyName: apikey.name,
      apikeyExpiresAt: apikey.expires_at,
    }
    const ctx: McpToolContext = {
      call: createCaller(c, dispatch, token, apikey),
      caller,
      hono: c,
      apikeyRow: apikey,
    }

    if (Array.isArray(payload) && (payload.length === 0 || payload.length > MAX_BATCH_MESSAGES))
      return c.json(jsonRpcError(null, JSON_RPC_ERRORS.invalidRequest, `Batches must contain 1 to ${MAX_BATCH_MESSAGES} messages`), 400)
    const messages = Array.isArray(payload) ? payload : [payload]
    const exchanges = await mapWithConcurrency(messages, MAX_BATCH_CONCURRENCY, async (message) => {
      const method = (message as { method?: unknown } | null)?.method
      if (method === 'tools/call')
        cloudlog({ requestId: c.get('requestId'), message: 'mcp_tool_call', tool: (message as { params?: { name?: unknown } }).params?.name, apikeyId: caller.apikeyId })
      const startedAt = Date.now()
      const response = await handleJsonRpcMessage(message, ctx, c)
      return { message, response, startedAt, durationMs: Date.now() - startedAt } satisfies McpExchange
    })
    const responses = exchanges.map(({ response }) => response).filter((response): response is JsonRpcResponse => response !== null)
    await backgroundTask(c, trackHostedMcpToolCalls(c, caller, exchanges))

    if (responses.length === 0) {
      // Notifications / responses only: the Streamable HTTP transport mandates 202 with no body.
      return c.body(null, 202)
    }
    const response = Array.isArray(payload) ? responses : responses[0]
    const error = modern ? responses[0]?.error : undefined
    return c.json(response, error ? modernErrorStatus(error.code) : 200)
  })

  return app
}
