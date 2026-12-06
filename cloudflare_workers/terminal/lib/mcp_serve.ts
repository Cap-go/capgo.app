import type { ExecutionContext } from '@cloudflare/workers-types'
import { TerminalSession, type TerminalEnv, type TerminalProps } from '../terminal_session.ts'
import { wrapMcpStreamableNamespace } from './agent_routing.ts'
import { terminalMcpSessionHeaderId } from './security.ts'
import { TERMINAL_CALLER_KEY_HEADER, TERMINAL_CLIENT_MCP_HEADERS } from './ws.ts'
import { mcpRequestIncludesInitialize } from './mcp_rpc.ts'
import { readBodyTextWithinLimit } from './http.ts'
import { InitializeRequestSchema, JSONRPCMessageSchema, SUPPORTED_PROTOCOL_VERSIONS } from '@modelcontextprotocol/sdk/types.js'

export { terminalMcpSessionHeaderId } from './security.ts'
export { readBodyTextWithinLimit } from './http.ts'

export type TerminalMcpServeContext = ExecutionContext & {
  props?: TerminalProps
}

export type TerminalMcpSession = {
  sessionKey: string
  orgId: string
  appId: string
  /** DB started_at (epoch ms) from the reservation. */
  startedAtMs?: number
  /** Session length the plan gave at reservation, in minutes. */
  maxDurationMinutes?: number
  /** Id of the API key making the request; the session only serves the key that created it. */
  callerKeyId?: string
}

export { mcpRequestIncludesInitialize } from './mcp_rpc.ts'

// The agents SDK forwards each POST to the session Durable Object as a base64 `cf-mcp-message`
// request header (4/3 of the body size), and Workers cap all request headers together at
// 128 KB. 64 KiB encodes to about 85 KiB and leaves room for the other headers; a larger
// body is refused here with a clear error instead of failing on the Worker-to-DO hop.
export const MAXIMUM_MESSAGE_SIZE_BYTES = 64 * 1024

export type TerminalMcpPrecheckedPost = {
  bodyText: string
  rawBody: unknown
}

function mcpError(status: number, code: number, message: string): Response {
  return Response.json({ jsonrpc: '2.0', error: { code, message }, id: null }, { status })
}

function unsupportedProtocolVersion(request: Request): Response | null {
  const version = request.headers.get('mcp-protocol-version')
  if (version === null || (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(version))
    return null
  return mcpError(400, -32_000, `Bad Request: Unsupported protocol version: ${version}`)
}

/**
 * Header checks the agents SDK runs before it starts a Durable Object for GET (SSE stream)
 * requests. Run them before reserving a session, so a rejected request cannot leave an active
 * reservation with no session alarm behind it.
 */
export function precheckTerminalMcpGet(request: Request): Response | null {
  if (!request.headers.get('accept')?.includes('text/event-stream'))
    return mcpError(406, -32_000, 'Not Acceptable: Client must accept text/event-stream')
  return unsupportedProtocolVersion(request)
}

/**
 * Reads and checks a POST body the way the agents SDK does before it starts a Durable Object
 * (Accept and Content-Type headers, size, JSON, JSON-RPC envelopes, initialize rules, protocol
 * version), so every request the SDK would reject is rejected before a session is reserved.
 */
export async function validateTerminalMcpPostBody(
  request: Request,
): Promise<Response | TerminalMcpPrecheckedPost> {
  const accept = request.headers.get('accept')
  if (!accept?.includes('application/json') || !accept.includes('text/event-stream'))
    return mcpError(406, -32_000, 'Not Acceptable: Client must accept both application/json and text/event-stream')
  if (!request.headers.get('content-type')?.includes('application/json'))
    return mcpError(415, -32_000, 'Unsupported Media Type: Content-Type must be application/json')
  const tooLarge = `Request body too large. Maximum size is ${MAXIMUM_MESSAGE_SIZE_BYTES} bytes`
  const declaredLength = Number.parseInt(request.headers.get('content-length') ?? '0', 10)
  if (declaredLength > MAXIMUM_MESSAGE_SIZE_BYTES)
    return mcpError(413, -32_000, tooLarge)
  const bodyText = await readBodyTextWithinLimit(request, MAXIMUM_MESSAGE_SIZE_BYTES)
  if (bodyText === null)
    return mcpError(413, -32_000, tooLarge)
  // Reserve 8 KiB for the SDK session, routing and transport headers.
  const encoder = new TextEncoder()
  let headerBytes = 8192 + 4 * Math.ceil(encoder.encode(bodyText).length / 3)
  request.headers.forEach((value, name) => {
    headerBytes += encoder.encode(name).length + encoder.encode(value).length + 4
  })
  if (headerBytes > 128 * 1024)
    return mcpError(413, -32_000, 'Request headers and encoded MCP message exceed the transport limit')
  let rawBody: unknown
  try {
    rawBody = JSON.parse(bodyText)
  }
  catch {
    return mcpError(400, -32_700, 'Parse error: Invalid JSON')
  }
  const messages = Array.isArray(rawBody) ? rawBody : [rawBody]
  if (messages.length === 0 || messages.some(message => !JSONRPCMessageSchema.safeParse(message).success))
    return mcpError(400, -32_700, 'Parse error: Invalid JSON-RPC message')
  const initializeCount = messages.filter(message => InitializeRequestSchema.safeParse(message).success).length
  if (initializeCount > 0 && messages.length > 1)
    return mcpError(400, -32_600, 'Invalid Request: Only one initialization request is allowed')
  if (initializeCount === 0) {
    const unsupported = unsupportedProtocolVersion(request)
    if (unsupported)
      return unsupported
  }
  return { bodyText, rawBody }
}

/** The SDK matches exactly /terminal/mcp; the Worker also accepts a trailing slash. */
function canonicalMcpUrl(raw: string): string {
  const url = new URL(raw)
  url.pathname = '/terminal/mcp'
  return url.toString()
}

let terminalMcpHttp: ReturnType<typeof TerminalSession.serve> | null = null

function terminalMcpHttpHandler() {
  terminalMcpHttp ??= TerminalSession.serve('/terminal/mcp', { binding: 'TERMINAL_SESSION' })
  return terminalMcpHttp
}

function mcpServeContext(session: TerminalMcpSession, ctx: ExecutionContext): TerminalMcpServeContext {
  return {
    ...ctx,
    props: {
      sessionKey: session.sessionKey,
      orgId: session.orgId,
      appId: session.appId,
      ...(session.startedAtMs !== undefined ? { startedAtMs: session.startedAtMs } : {}),
      ...(session.maxDurationMinutes !== undefined ? { maxDurationMinutes: session.maxDurationMinutes } : {}),
    },
  } as TerminalMcpServeContext
}

/** The validated key of this request, the only identity a tool call is checked against. */
function setCallerKeyHeader(headers: Headers, session: TerminalMcpSession) {
  headers.delete(TERMINAL_CALLER_KEY_HEADER)
  if (session.callerKeyId)
    headers.set(TERMINAL_CALLER_KEY_HEADER, session.callerKeyId)
}

export async function handleTerminalMcpRequest(
  request: Request,
  env: TerminalEnv,
  session: TerminalMcpSession,
  ctx: ExecutionContext,
  precheckedPost?: TerminalMcpPrecheckedPost,
): Promise<Response> {
  const terminalEnv: TerminalEnv = {
    ...env,
    TERMINAL_SESSION: await wrapMcpStreamableNamespace(env.TERMINAL_SESSION, session.sessionKey),
  }
  if (request.method !== 'POST') {
    const pinned = await terminalMcpSessionHeaderId(session.sessionKey)
    const headers = new Headers(request.headers)
    for (const name of TERMINAL_CLIENT_MCP_HEADERS)
      headers.delete(name)
    setCallerKeyHeader(headers, session)
    headers.set('mcp-session-id', pinned)
    const cleaned = new Request(canonicalMcpUrl(request.url), { method: request.method, headers })
    return terminalMcpHttpHandler().fetch(cleaned, terminalEnv, mcpServeContext(session, ctx))
  }
  let bodyText: string
  let rawBody: unknown
  if (precheckedPost) {
    bodyText = precheckedPost.bodyText
    rawBody = precheckedPost.rawBody
  }
  else {
    const checked = await validateTerminalMcpPostBody(request)
    if (checked instanceof Response)
      return checked
    bodyText = checked.bodyText
    rawBody = checked.rawBody
  }

  const pinned = await terminalMcpSessionHeaderId(session.sessionKey)
  const headers = new Headers(request.headers)
  for (const name of TERMINAL_CLIENT_MCP_HEADERS)
    headers.delete(name)
  setCallerKeyHeader(headers, session)
  if (mcpRequestIncludesInitialize(rawBody))
    headers.delete('mcp-session-id')
  else
    headers.set('mcp-session-id', pinned)

  const routed = new Request(canonicalMcpUrl(request.url), { method: request.method, headers, body: bodyText })
  return terminalMcpHttpHandler().fetch(routed, terminalEnv, mcpServeContext(session, ctx))
}