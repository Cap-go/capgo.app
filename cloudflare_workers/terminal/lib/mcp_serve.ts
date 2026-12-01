import type { ExecutionContext } from '@cloudflare/workers-types'
import { TerminalSession, type TerminalEnv, type TerminalProps } from '../terminal_session.ts'
import { wrapMcpStreamableNamespace } from './agent_routing.ts'
import { terminalMcpSessionHeaderId } from './security.ts'
import { TERMINAL_CLIENT_MCP_HEADERS } from './ws.ts'
import { mcpRequestIncludesInitialize } from './mcp_rpc.ts'

export { terminalMcpSessionHeaderId } from './security.ts'

export type TerminalMcpServeContext = ExecutionContext & {
  props?: TerminalProps
}

export type TerminalMcpSession = {
  sessionKey: string
  orgId: string
  appId: string
  /** DB started_at (epoch ms) from the reservation. */
  startedAtMs?: number
}

export { mcpRequestIncludesInitialize } from './mcp_rpc.ts'

const MAXIMUM_MESSAGE_SIZE_BYTES = 4 * 1024 * 1024

export type TerminalMcpPrecheckedPost = {
  bodyText: string
  rawBody: unknown
}

/**
 * Reads the body incrementally and stops (cancelling the stream) as soon as it exceeds
 * `maxBytes`, so a chunked body without content-length is never fully buffered.
 * Returns null when the limit is exceeded.
 */
export async function readBodyTextWithinLimit(request: Request, maxBytes: number): Promise<string | null> {
  if (!request.body)
    return ''
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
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
  }
  finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(bytes)
}

export async function validateTerminalMcpPostBody(
  request: Request,
): Promise<Response | TerminalMcpPrecheckedPost> {
  const declaredLength = Number.parseInt(request.headers.get('content-length') ?? '0', 10)
  if (declaredLength > MAXIMUM_MESSAGE_SIZE_BYTES) {
    return Response.json({
      jsonrpc: '2.0',
      error: { code: -32_000, message: `Request body too large. Maximum size is ${MAXIMUM_MESSAGE_SIZE_BYTES} bytes` },
      id: null,
    }, { status: 413 })
  }
  const bodyText = await readBodyTextWithinLimit(request, MAXIMUM_MESSAGE_SIZE_BYTES)
  if (bodyText === null) {
    return Response.json({
      jsonrpc: '2.0',
      error: { code: -32_000, message: `Request body too large. Maximum size is ${MAXIMUM_MESSAGE_SIZE_BYTES} bytes` },
      id: null,
    }, { status: 413 })
  }
  try {
    const rawBody = JSON.parse(bodyText)
    return { bodyText, rawBody }
  }
  catch {
    return Response.json({
      jsonrpc: '2.0',
      error: { code: -32_700, message: 'Parse error: Invalid JSON' },
      id: null,
    }, { status: 400 })
  }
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
    },
  } as TerminalMcpServeContext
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
    headers.set('mcp-session-id', pinned)
    const cleaned = new Request(request.url, { method: request.method, headers })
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
  if (mcpRequestIncludesInitialize(rawBody))
    headers.delete('mcp-session-id')
  else
    headers.set('mcp-session-id', pinned)

  const routed = new Request(request.url, { method: request.method, headers, body: bodyText })
  return terminalMcpHttpHandler().fetch(routed, terminalEnv, mcpServeContext(session, ctx))
}