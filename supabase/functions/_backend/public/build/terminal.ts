import type { Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { RlsPrincipal } from '../../utils/pg_rls.ts'
import { quickError, simpleError } from '../../utils/hono.ts'
import { cloudlogErr } from '../../utils/logging.ts'
import { ensureBuildPermission, getBuildOwnerOrg } from './request.ts'

/**
 * Cloud terminal for the public API and the hosted Capgo MCP.
 *
 * The API worker authenticates the caller, checks app.build_native on the app and derives the
 * org from the app; the terminal worker (cloudflare_workers/terminal) is reached only through
 * the TERMINAL service binding to its TerminalInternal entrypoint, which reserves the billed
 * session and runs tools in the session's Boat VM. The starting caller's API key is passed
 * once, so the Capgo CLI in the sandbox is logged in as that caller.
 */

/** Decoded file content accepted by write (same as the terminal worker). */
export const TERMINAL_WRITE_MAX_BYTES = 1024 * 1024
/** Request body limit: worst-case JSON escaping (6 bytes per content byte) plus metadata. */
export const TERMINAL_REQUEST_MAX_BYTES = 6 * TERMINAL_WRITE_MAX_BYTES + 64 * 1024

export const TERMINAL_TOOLS = ['run_command', 'read_file', 'write_file'] as const
export type TerminalTool = typeof TERMINAL_TOOLS[number]

export interface TerminalBody {
  app_id?: string
  command?: string
  path?: string
  content?: string
}

interface TerminalBinding {
  fetch: (input: string, init?: RequestInit) => Promise<Response>
}

const TERMINAL_INTERNAL_ORIGIN = 'https://terminal.capgo.internal'
const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Messages for terminal worker error codes, written for the person or agent who called the API. */
const TERMINAL_ERRORS: Record<string, { status: number, message: string }> = {
  terminal_not_entitled: { status: 403, message: 'The cloud terminal needs an active plan, a running trial or usage credits. Choose a plan or buy credits in the Capgo console (Settings > Organization > Plans or Credits).' },
  terminal_time_exceeded: { status: 402, message: 'This organization used all the cloud terminal minutes included in its plan for this billing cycle and has no usage credits left. Buy credits (Settings > Organization > Credits) or upgrade the plan to start a new terminal.' },
  concurrency_limit: { status: 429, message: 'This organization already has the maximum number of cloud terminals running. Stop one with POST /build/terminal/:id/stop (or capgo_stop_terminal) and try again.' },
  session_ended: { status: 410, message: 'This terminal session has ended (stopped, idle for 10 minutes, or past the longest session of the plan). Its files are gone; start a new session.' },
  session_forbidden: { status: 403, message: 'This terminal session was started with another API key. Use that key, or start your own session with POST /build/terminal (or capgo_start_terminal).' },
  invalid_app: { status: 404, message: 'App not found in this organization.' },
  command_denied: { status: 400, message: 'This command is blocked in the cloud terminal: sudo, su, mount, chroot and other privilege changes are not allowed.' },
  command_too_long: { status: 400, message: 'The command is longer than 8 KiB. Write a script with write_file and run it instead.' },
  empty_command: { status: 400, message: 'The command is empty.' },
  path_outside_workspace: { status: 400, message: 'Paths must be relative to the workspace (/workspace/project) and cannot contain "..".' },
  terminal_unavailable: { status: 503, message: 'The cloud terminal could not start this session or did not answer. Try again in a moment; if a command or write was in flight, check its result before repeating it.' },
  body_too_large: { status: 413, message: 'The request is too large. Files written through the API are limited to 1 MiB.' },
}

function terminalBinding(c: Context): TerminalBinding {
  const binding = (c.env as { TERMINAL?: TerminalBinding } | undefined)?.TERMINAL
  if (!binding)
    quickError(503, 'terminal_unavailable', 'The cloud terminal is not available in this environment.')
  return binding
}

function requireAppId(body: TerminalBody): string {
  const appId = typeof body.app_id === 'string' ? body.app_id.trim() : ''
  if (!appId)
    throw simpleError('invalid_request', 'app_id is required.')
  return appId
}

export function requireSessionId(sessionId: string | undefined): string {
  if (!sessionId || !SESSION_ID_RE.test(sessionId))
    throw simpleError('invalid_request', 'The terminal session id must be the UUID returned when the session started.')
  return sessionId
}

function validTerminalResult(result: Record<string, unknown>, tool: unknown, path: string): boolean {
  if (path === '/internal/git')
    return typeof result.ok === 'boolean' && typeof result.status === 'string' && typeof result.output === 'string'
  switch (tool) {
    case 'run_command': return Number.isInteger(result.exitCode) && typeof result.stdout === 'string' && typeof result.truncated === 'boolean'
    case 'read_file': return typeof result.content === 'string' && typeof result.truncated === 'boolean'
    case 'write_file': return result.ok === true && typeof result.path === 'string'
    default: return result.status === (path === '/internal/end' ? 'ended' : 'active')
  }
}

export async function callTerminal(c: Context, path: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  const binding = terminalBinding(c)
  let response: Response
  try {
    response = await binding.fetch(`${TERMINAL_INTERNAL_ORIGIN}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Cloud terminal unreachable', path, error })
    quickError(503, 'terminal_unavailable', 'The cloud terminal did not answer. A command or file write may still have completed: check its result before repeating it.', {}, error)
  }
  let data: Record<string, unknown> = {}
  try {
    const parsed = await response.json()
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      throw new Error('Invalid terminal response')
    data = parsed as Record<string, unknown>
    if (response.ok && !validTerminalResult(data, payload.tool, path))
      throw new Error('Incomplete terminal response')
  }
  catch {
    if (response.ok)
      quickError(502, 'terminal_failed', 'The cloud terminal returned an unreadable result. A command or file write may still have completed: check its result before repeating it.')
    data = {}
  }
  if (response.ok)
    return data
  const code = typeof data.error === 'string' ? data.error : 'terminal_failed'
  const known = TERMINAL_ERRORS[code]
  if (known)
    quickError(known.status, code, known.message, typeof data.message === 'string' ? { detail: data.message } : {}, undefined, { alert: false })
  if (response.status < 500)
    quickError(response.status, code, typeof data.message === 'string' ? data.message : 'The cloud terminal rejected the request.', {}, undefined, { alert: false })
  cloudlogErr({ requestId: c.get('requestId'), message: 'Cloud terminal failed', path, status: response.status, code })
  quickError(502, 'terminal_failed', 'The cloud terminal failed to answer this request. A command or file write may still have completed: check its result before repeating it. If it keeps failing, start a new session.')
}

export async function resolveTerminalApp(c: Context, body: TerminalBody, userId: string, principal: RlsPrincipal) {
  const appId = requireAppId(body)
  await ensureBuildPermission(c, appId, userId)
  const orgId = await getBuildOwnerOrg(c, principal, appId)
  return { appId, orgId }
}

/**
 * The caller's own API key, given to the session so `npx @capgo/cli` in the sandbox runs with
 * exactly the caller's access (CAPGO_TOKEN). Hashed keys have no stored value, so the raw key
 * of this request (capgkey) is used.
 */
function callerApikey(c: Context, principal: RlsPrincipal): string | undefined {
  const raw = principal.kind === 'apikey' ? principal.apikey : c.get('capgkey')
  return typeof raw === 'string' && raw ? raw : undefined
}

/**
 * Id of the API key making this request. The session is bound to the key that started it,
 * since its sandbox holds that key: another key, even of the same user, may have less access.
 */
export function callerApikeyId(c: Context): number | undefined {
  const id = Number((c.get('apikey') as { id?: unknown } | undefined)?.id)
  return Number.isSafeInteger(id) && id > 0 ? id : undefined
}

/** POST /build/terminal: start a cloud terminal session for an app. */
export async function startTerminal(c: Context, body: TerminalBody, userId: string, apikeyId: number, principal: RlsPrincipal) {
  const { appId, orgId } = await resolveTerminalApp(c, body, userId, principal)
  const sessionId = crypto.randomUUID()
  const capgoApikey = callerApikey(c, principal)
  const data = await callTerminal(c, '/internal/sessions', {
    org_id: orgId,
    app_id: appId,
    session_id: sessionId,
    apikey_id: apikeyId,
    ...(capgoApikey ? { capgo_apikey: capgoApikey } : {}),
  })
  return c.json({ data: { ...data, session_id: sessionId, app_id: appId, workspace: '/workspace/project' } })
}

/** POST /build/terminal/:id/command, /read and /write: run one tool in a running session. */
export async function runTerminalTool(c: Context, tool: TerminalTool, rawSessionId: string | undefined, body: TerminalBody, userId: string, principal: RlsPrincipal) {
  const sessionId = requireSessionId(rawSessionId)
  const { appId, orgId } = await resolveTerminalApp(c, body, userId, principal)
  let args: Record<string, string>
  if (tool === 'run_command') {
    if (typeof body.command !== 'string' || !body.command.trim())
      throw simpleError('invalid_request', 'command is required.')
    args = { command: body.command }
  }
  else {
    if (typeof body.path !== 'string' || !body.path.trim())
      throw simpleError('invalid_request', 'path is required.')
    if (tool === 'write_file' && typeof body.content !== 'string')
      throw simpleError('invalid_request', 'content is required.')
    if (tool === 'write_file' && new TextEncoder().encode(body.content!).byteLength > TERMINAL_WRITE_MAX_BYTES)
      quickError(413, 'body_too_large', TERMINAL_ERRORS.body_too_large!.message, {}, undefined, { alert: false })
    args = tool === 'write_file' ? { path: body.path, content: body.content! } : { path: body.path }
  }
  // apikey_id lets the session refuse any key other than the one it holds.
  const data = await callTerminal(c, '/internal/tool', { org_id: orgId, app_id: appId, session_id: sessionId, apikey_id: callerApikeyId(c), tool, arguments: args })
  return c.json({ data: { session_id: sessionId, tool, ...data } })
}

/** POST /build/terminal/:id/stop: end a session, bill it and destroy its container. */
export async function stopTerminal(c: Context, rawSessionId: string | undefined, body: TerminalBody, userId: string, principal: RlsPrincipal) {
  const sessionId = requireSessionId(rawSessionId)
  const { appId, orgId } = await resolveTerminalApp(c, body, userId, principal)
  try {
    // Only the key that started the session may stop it.
    await callTerminal(c, '/internal/end', { org_id: orgId, app_id: appId, session_id: sessionId, apikey_id: callerApikeyId(c) })
  }
  catch (error) {
    // Stopping a session that already ended is a success for the caller.
    if (!(error instanceof HTTPException && error.status === 410))
      throw error
  }
  return c.json({ data: { session_id: sessionId, status: 'ended' } })
}
