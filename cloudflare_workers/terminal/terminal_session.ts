import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { McpAgent } from 'agents/mcp'
import { z } from 'zod/v3'
import {
  TERMINAL_COMMAND_TIMEOUT_MS,
  TERMINAL_IDLE_MS,
  TERMINAL_DEFAULT_SESSION_MINUTES,
  TERMINAL_SANDBOX_TTL_GRACE_SECONDS,
  TERMINAL_SANDBOX_USER,
  TERMINAL_WORKSPACE_ROOT,
} from './lib/constants.ts'
import { finalizeTerminalSession, parseSessionMinutes, sha256Hex } from './lib/apikey.ts'
import { BoatApiError, type BoatEnv, createBoatSandbox, deleteBoatSandbox, execBoatCommand, isValidBoatSandboxId, streamBoatCommand, waitForBoatSandboxReady } from './lib/boat.ts'
import { TERMINAL_INTERNAL_MCP_BRIDGE } from './lib/mcp_bridge.ts'
import { TERMINAL_CALLER_KEY_HEADER } from './lib/ws.ts'
import { buildGitSyncScript, buildRepairWorkspaceOwnershipScript, createGitSyncNonce, gitSyncEnv, gitSyncNonceEnv, type GitSyncRequest, type GitSyncResult, parseGitSyncRequest, summarizeGitSync } from './lib/git_sync.ts'
import { buildReadFileScript, buildRunCommandScript, buildSandboxBootstrapScript, buildWriteFileScript, FILE_SCRIPT_ERRORS, sandboxCommandEnv, shScriptCommand, TERMINAL_SANDBOX_PATH } from './lib/run_command.ts'
import { baseSandboxLabels, currentSandboxOrigin, sandboxLabels, type SandboxOrigin, UNLABELLED_SANDBOX_ORIGIN } from './lib/sandbox_labels.ts'
import { parseTerminalToolCall, TERMINAL_TOOL_INPUT_SCHEMAS, terminalToolErrorResponse } from './lib/tool_call.ts'
import {
  clearPendingDestroy,
  destroyContainerOrScheduleRetry,
  finalizeOrScheduleRetry,
  pendingFinishDue,
  readPendingDestroy,
  readPendingFinish,
  readPendingFinishState,
  resolveSessionStartedAtMs,
  scheduleTeardownRetryAlarm,
  TEARDOWN_RETRY_STORAGE_KEYS,
  type TeardownStorage,
} from './lib/teardown.ts'
import {
  assertSafeCommand,
  capOutputBytes,
  nextSessionAlarmAtMs,
  readTextWithByteCap,
  resolveWorkspacePath,
  teardownReasonAtAlarm,
} from './lib/security.ts'
import { requestHasClientMcpHeaders } from './lib/ws.ts'

type McpTextResult = { content: Array<{ type: 'text', text: string }> }

function mcpJson(value: unknown): McpTextResult {
  return { content: [{ type: 'text', text: JSON.stringify(value) }] }
}

const SESSION_KEY_STORAGE = 'terminal_session_key'
const SESSION_PROPS_STORAGE = 'terminal_session_props'
/** Set by the agents SDK when an MCP DELETE schedules this agent's destruction. */
const SDK_DESTROY_PENDING_STORAGE = 'cf_agents_destroy_pending'
/**
 * Kept after the session storage is cleared. A recreated object would otherwise start with
 * `ended: false`, and a status read still cached by Hyperdrive could let it start a new sandbox
 * outside concurrency accounting and billing.
 */
const ENDED_TOMBSTONE_STORAGE = 'terminal_session_ended'
// The first teardown's reason and time, written before the finish call. A teardown that
// starts while another is still awaiting the DB (for example the alarm during a client end)
// reuses it, so the billed end never moves later.
const TEARDOWN_STARTED_STORAGE = 'terminal_teardown_started'
/**
 * Every key this class writes. A final clear deletes exactly these and never calls
 * `deleteAll()`: that would also drop the agents SDK's own SQL tables (cf_agents_state), which
 * the SDK assumes still exist for the life of the instance, so a later setState would fail.
 */
/** Boat VM of this session, stored as soon as Boat returns it so teardown can always delete it. */
const SANDBOX_ID_STORAGE = 'terminal_boat_sandbox_id'
/** Set once the VM answered and the bootstrap script (capgo user, workspace, Node 24) ran. */
const SANDBOX_READY_STORAGE = 'terminal_boat_sandbox_ready'
/**
 * Worker version that created the VM (SandboxOrigin). Written before the create call and reused by
 * a retry: the labels are part of the create body, and Boat answers 409 when an idempotency key
 * comes back with another body, for example after a deploy between the two attempts.
 */
const SANDBOX_ORIGIN_STORAGE = 'terminal_boat_sandbox_origin'
/** Bumped when a VM is lost mid-session, so the replacement gets a new create idempotency key. */
const SANDBOX_GENERATION_STORAGE = 'terminal_boat_sandbox_generation'
/**
 * Capgo API key of the caller who started the session. Every sandbox command gets it as
 * CAPGO_TOKEN, so the Capgo CLI in the terminal acts with that caller's own access. Deleted
 * first at teardown.
 */
const CREDENTIAL_STORAGE = 'terminal_capgo_apikey'
/**
 * Id of the API key that started the session. The sandbox holds that key, so only calls made
 * with that same key are served: another key, even of the same user, may have less access.
 */
const CREATOR_STORAGE = 'terminal_creator_apikey_id'
/** VMs this session dropped but could not delete yet; teardown deletes them. */
const ORPHAN_SANDBOXES_STORAGE = 'terminal_boat_orphan_sandbox_ids'
const SESSION_OWNED_STORAGE_KEYS = [
  SESSION_KEY_STORAGE,
  SESSION_PROPS_STORAGE,
  TEARDOWN_STARTED_STORAGE,
  SANDBOX_ID_STORAGE,
  SANDBOX_READY_STORAGE,
  SANDBOX_ORIGIN_STORAGE,
  SANDBOX_GENERATION_STORAGE,
  CREDENTIAL_STORAGE,
  CREATOR_STORAGE,
  ORPHAN_SANDBOXES_STORAGE,
  ...TEARDOWN_RETRY_STORAGE_KEYS,
]
/** Boat's command timeout covers the in-sandbox watchdog plus transport slack. */
const BOAT_COMMAND_TIMEOUT_SECONDS = Math.ceil(TERMINAL_COMMAND_TIMEOUT_MS / 1000) + 15
const SANDBOX_BOOTSTRAP_TIMEOUT_SECONDS = 180
const FILE_COMMAND_TIMEOUT_SECONDS = 60

/** A failed read/write script, shaped like the errors `terminalToolErrorResponse` maps to fixed messages. */
function sandboxFileError(exitCode: number | null, operation: 'read' | 'write'): Error {
  const error = new Error(`file ${operation} failed (${exitCode ?? 'no exit code'})`) as Error & { code: string, operation: string }
  error.name = 'SandboxFileError'
  error.code = (exitCode !== null && FILE_SCRIPT_ERRORS[exitCode]) || 'UNKNOWN'
  error.operation = operation
  return error
}

function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value.trim())
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++)
    bytes[i] = binary.charCodeAt(i)
  return bytes
}

type McpToolExtra = { requestInfo?: { headers?: Record<string, string | string[] | undefined> } }

/**
 * Key id of the MCP request running this tool. The terminal worker sets the header on every
 * request after validating that request's own API key (clients cannot send it). Startup props
 * are not used: a warm Durable Object keeps the props of whichever request started it.
 */
export function mcpCallerKeyId(extra: McpToolExtra | undefined): string | undefined {
  const value = extra?.requestInfo?.headers?.[TERMINAL_CALLER_KEY_HEADER]
  const id = Array.isArray(value) ? value[0] : value
  return typeof id === 'string' && /^\d{1,19}$/.test(id) ? id : undefined
}

function registerMcpTool(
  server: McpServer,
  name: string,
  description: string,
  inputSchema: Record<string, z.ZodTypeAny>,
  handler: (args: Record<string, string>, extra: McpToolExtra) => Promise<McpTextResult>,
) {
  const register = server.registerTool.bind(server) as (
    toolName: string,
    config: { description: string, inputSchema: Record<string, z.ZodTypeAny> },
    cb: (args: Record<string, string>, extra: McpToolExtra) => Promise<McpTextResult>,
  ) => void
  register(name, { description, inputSchema }, handler)
}

export interface TerminalEnv extends BoatEnv {
  TERMINAL_SESSION: DurableObjectNamespace<TerminalSession>
  HYPERDRIVE_CAPGO_DIRECT_EU: { connectionString: string }
  /** Version of the running worker; labels the VMs it creates. */
  CF_VERSION_METADATA?: WorkerVersionMetadata
}

export interface TerminalProps extends Record<string, unknown> {
  sessionKey: string
  orgId: string
  appId: string
  /** DB `terminal_sessions.started_at` (epoch ms) from the reservation; seeds the session clock. */
  startedAtMs?: number
  /** DB `terminal_sessions.max_duration_minutes` from the reservation (set by the org's plan). */
  maxDurationMinutes?: number
  /** Id of the API key making this MCP request; compared with the session's creator. */
  callerKeyId?: string
}

/** Body of `/terminal/arm`: the reservation plus, from the start call only, the creator's credential. */
export interface TerminalArmBody extends TerminalProps {
  /** Id of the API key that started the session. */
  creatorKeyId?: string
  /** Raw Capgo API key of the caller who started the session (never stored in props). */
  capgoApikey?: string
  /**
   * Set when the start reused an existing reservation. Such an arm may only confirm the
   * recorded creator; it never records one, so only the request that created the
   * reservation can own the session.
   */
  reuse?: boolean
}

export interface TerminalAgentState {
  startedAtMs: number
  /** 0 until a reservation passed it; then the plan's session length in minutes. */
  maxDurationMinutes: number
  ended: boolean
}

/** Boat no longer knows the VM: it was deleted or expired outside teardown. */
function isBoatSandboxGone(error: unknown): boolean {
  return error instanceof BoatApiError && (error.status === 404 || error.status === 410)
}

/** The VM reached a state it never leaves (see BOAT_TERMINAL_STATES in lib/boat.ts). */
function isBoatSandboxDead(error: unknown): boolean {
  return error instanceof Error && /^boat_sandbox_(?:error|cancelled|archiving|archived|deleted|stopped)$/.test(error.message)
}

export class TerminalSession extends McpAgent<TerminalEnv, TerminalAgentState, TerminalProps> {
  server = new McpServer({ name: 'Capgo Cloud Terminal', version: '1.0.0' })

  initialState: TerminalAgentState = {
    startedAtMs: 0,
    maxDurationMinutes: 0,
    ended: false,
  }

  /** In-flight VM create + bootstrap; concurrent calls share it. */
  private sandboxSetup: Promise<string> | null = null
  /** Serializes /terminal/git operations for this session so fetch/merge/push never race on GIT_DIR. */
  private gitSyncQueue: Promise<void> = Promise.resolve()

  shouldConnectionBeReadonly(_connection: unknown, _ctx: unknown): boolean {
    return true
  }

  validateStateChange(_nextState: TerminalAgentState, source: unknown): void {
    if (source !== 'server')
      throw new Error('state_readonly')
  }

  override async onConnect(
    conn: Parameters<McpAgent<TerminalEnv, TerminalAgentState, TerminalProps>['onConnect']>[0],
    ctx: Parameters<McpAgent<TerminalEnv, TerminalAgentState, TerminalProps>['onConnect']>[1],
  ): Promise<void> {
    if (requestHasClientMcpHeaders(ctx.request) && ctx.request.headers.get(TERMINAL_INTERNAL_MCP_BRIDGE) !== '1') {
      conn.close(1008, 'mcp_headers_forbidden')
      return
    }
    await super.onConnect(conn, ctx)
  }

  async onStart(props?: TerminalProps): Promise<void> {
    if (!this.state.ended && await this.ctx.storage.get(ENDED_TOMBSTONE_STORAGE))
      this.setState({ ...this.state, ended: true })
    if (this.state.ended) {
      // An ended session with a pending DB finish or VM delete must still wake for the retry alarm.
      if (await readPendingFinish(this.ctx.storage) || await readPendingDestroy(this.ctx.storage))
        return
      throw new Error('session_ended')
    }
    const key = props?.sessionKey
    if (key) {
      await this.ctx.storage.put(SESSION_KEY_STORAGE, key)
      if (props?.orgId && props?.appId)
        await this.ctx.storage.put(SESSION_PROPS_STORAGE, JSON.stringify(props))
    }
    if (props?.startedAtMs !== undefined) {
      const startedAtMs = resolveSessionStartedAtMs(props.startedAtMs, this.state.startedAtMs, Date.now())
      if (startedAtMs !== this.state.startedAtMs)
        this.setState({ ...this.state, startedAtMs })
    }
    // Set once by the reservation: a later wake cannot extend a running session.
    const maxDurationMinutes = parseSessionMinutes(props?.maxDurationMinutes)
    if (maxDurationMinutes !== undefined && !this.state.maxDurationMinutes)
      this.setState({ ...this.state, maxDurationMinutes })
    await super.onStart(props)
  }

  private async restoreSessionIdentityFromStorage(): Promise<void> {
    if (!this.props?.sessionKey) {
      const key = await this.ctx.storage.get<string>(SESSION_KEY_STORAGE)
      if (!key)
        return
      const raw = await this.ctx.storage.get<string>(SESSION_PROPS_STORAGE)
      if (raw) {
        try {
          const parsed = JSON.parse(raw) as TerminalProps
          if (parsed.sessionKey)
            this.props = parsed
          return
        }
        catch {
          // fall through with key only
        }
      }
      this.props = { ...this.props, sessionKey: key, orgId: this.props?.orgId ?? '', appId: this.props?.appId ?? '' }
    }
  }

  private async sessionKeyForTeardown(): Promise<string | undefined> {
    return this.props?.sessionKey
      ?? await this.ctx.storage.get<string>(SESSION_KEY_STORAGE)
      ?? undefined
  }

  private sessionMaxMinutes(): number {
    return this.state.maxDurationMinutes || TERMINAL_DEFAULT_SESSION_MINUTES
  }

  private assertActive() {
    const started = this.state.startedAtMs
    if (this.state.ended || (started && Date.now() >= started + this.sessionMaxMinutes() * 60_000))
      throw new Error('session_ended')
  }

  private async bumpSessionAlarm() {
    // A session that ended, or that an MCP DELETE scheduled for teardown, must keep its
    // teardown alarm; later tool activity may not push it back to the idle deadline.
    if (this.state.ended || await this.ctx.storage.get(SDK_DESTROY_PENDING_STORAGE))
      return
    const started = this.state.startedAtMs || Date.now()
    await this.ctx.storage.setAlarm(
      nextSessionAlarmAtMs(started, this.sessionMaxMinutes(), TERMINAL_IDLE_MS, Date.now()),
    )
  }

  async onRequest(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname
    if (path === '/terminal/owner' && request.method === 'POST') {
      const body = request.body ? await request.json().catch(() => undefined) : undefined
      return await this.isOwner(callerKeyIdOf(body))
        ? Response.json({ status: 'ok' })
        : Response.json({ error: 'session_forbidden' }, { status: 403 })
    }
    if (path === '/terminal/end' && request.method === 'POST') {
      // Only the creating key may stop a live session. An ended one only retries its own
      // pending finish (same reason and time), which any caller may trigger.
      const body = request.body ? await request.json().catch(() => undefined) : undefined
      if (!this.state.ended && !await this.isOwner(callerKeyIdOf(body)))
        return Response.json({ error: 'session_forbidden' }, { status: 403 })
      // A finish retry keeps its original reason and teardown time, so a later end call
      // cannot move the billed end. An already ended session is not torn down again.
      const pending = await readPendingFinish(this.ctx.storage)
      if (pending && pendingFinishDue(pending, Date.now()))
        await this.teardown(pending.reason, pending.endedAtMs)
      else if (!this.state.ended)
        await this.teardown('client_end')
      return Response.json({ status: 'ok' })
    }
    // Wakes the session right after a start reserves it, so init() arms the idle and
    // max-duration alarm even if the client never makes a call.
    if (path === '/terminal/arm' && request.method === 'POST') {
      this.assertActive()
      const reservation = request.body ? await request.json() as TerminalArmBody : this.props as TerminalArmBody | undefined
      // A start with another API key must not reuse (or stream the output of) this session.
      if (await this.armedByAnotherKey(reservation))
        return Response.json({ error: 'session_forbidden' }, { status: 403 })
      // A reuse that arrives before the creating start recorded its key cannot be confirmed.
      if (reservation?.reuse === true && !await this.ctx.storage.get<string>(CREATOR_STORAGE))
        return Response.json({ error: 'session_not_ready' }, { status: 409 })
      if (!await this.rememberCreator(reservation))
        return Response.json({ error: 'session_ended' }, { status: 410 })
      this.setState({
        ...this.state,
        startedAtMs: resolveSessionStartedAtMs(reservation?.startedAtMs, this.state.startedAtMs, Date.now()),
        maxDurationMinutes: this.state.maxDurationMinutes || (parseSessionMinutes(reservation?.maxDurationMinutes) ?? 0),
      })
      await this.bumpSessionAlarm()
      return Response.json({ status: 'ok' })
    }
    if (path === '/terminal/tool' && request.method === 'POST')
      return this.handleToolRequest(request)
    if (path === '/terminal/git' && request.method === 'POST')
      return this.handleGitRequest(request)
    return super.onRequest(request)
  }

  async init() {
    registerMcpTool(
      this.server,
      'run_command',
      'Run a shell command in the session workspace. Output is streamed to connected WebSocket clients.',
      TERMINAL_TOOL_INPUT_SCHEMAS.run_command,
      async (args, extra) => mcpJson(await this.runCommand(args.command!, mcpCallerKeyId(extra))),
    )

    registerMcpTool(
      this.server,
      'read_file',
      'Read a file under /workspace/project.',
      TERMINAL_TOOL_INPUT_SCHEMAS.read_file,
      async (args, extra) => mcpJson(await this.readFile(args.path!, mcpCallerKeyId(extra))),
    )

    registerMcpTool(
      this.server,
      'write_file',
      'Create or replace a UTF-8 text file under /workspace/project. The whole MCP request, JSON escaping included, must stay under 64 KiB, so write a larger file in parts (append each part with run_command) or fetch it with run_command (curl, git).',
      TERMINAL_TOOL_INPUT_SCHEMAS.write_file,
      async (args, extra) => mcpJson(await this.writeFile(args.path!, args.content!, mcpCallerKeyId(extra))),
    )

    const startedAt = this.state.startedAtMs || Date.now()
    if (!this.state.startedAtMs)
      this.setState({ ...this.state, startedAtMs: startedAt })
    await this.bumpSessionAlarm()
  }

  /**
   * Stores the session's creator (API key id and value) the first time a start arms the
   * session. A later start that reuses the session never replaces them.
   */
  private async armedByAnotherKey(reservation: TerminalArmBody | undefined): Promise<boolean> {
    const keyId = typeof reservation?.creatorKeyId === 'string' ? reservation.creatorKeyId.trim() : ''
    const creator = await this.ctx.storage.get<string>(CREATOR_STORAGE)
    return Boolean(keyId && creator && keyId !== creator)
  }

  /**
   * Records the creating key and its credential once. Every read happens first; the ended
   * check and the writes then run with no await in between, so a teardown that started
   * while this arm was waiting can never get the credential written back. False when the
   * session ended meanwhile.
   */
  private async rememberCreator(reservation: TerminalArmBody | undefined): Promise<boolean> {
    const keyId = typeof reservation?.creatorKeyId === 'string' ? reservation.creatorKeyId.trim() : ''
    const apikey = typeof reservation?.capgoApikey === 'string' ? reservation.capgoApikey.trim() : ''
    const [storedCreator, storedKey] = await Promise.all([
      this.ctx.storage.get<string>(CREATOR_STORAGE),
      this.ctx.storage.get<string>(CREDENTIAL_STORAGE),
    ])
    if (this.state.ended)
      return false
    const writes: Promise<void>[] = []
    if (reservation?.reuse !== true && keyId && !storedCreator)
      writes.push(this.ctx.storage.put(CREATOR_STORAGE, keyId))
    // Only the creator's own key is stored, and only once.
    if (apikey && apikey.length <= 512 && !storedKey && keyId && (storedCreator ?? keyId) === keyId)
      writes.push(this.ctx.storage.put(CREDENTIAL_STORAGE, apikey))
    await Promise.all(writes)
    return true
  }

  /**
   * True only for the recorded creating key. Like tool calls, a stop is refused until the
   * creating start recorded its key; an unarmed reservation is released by its own start or
   * ends at its max duration.
   */
  private async isOwner(callerKeyId: string | undefined): Promise<boolean> {
    const creator = await this.ctx.storage.get<string>(CREATOR_STORAGE)
    return Boolean(creator) && creator === callerKeyId
  }

  /**
   * The sandbox holds its creator's Capgo key, so only calls made with that same key may run
   * tools in it. Until the start records a creator, every call is refused: a call racing the
   * first arm must not end up running with the creator's key.
   */
  private async assertCaller(callerKeyId: string | undefined): Promise<void> {
    const creator = await this.ctx.storage.get<string>(CREATOR_STORAGE)
    if (!creator || creator !== callerKeyId)
      throw new Error('session_forbidden')
  }

  /** Runs one shell command in the workspace and returns its exit code and capped output. */
  async runCommand(command: string, callerKeyId?: string): Promise<{ exitCode: number, stdout: string, truncated: boolean }> {
    this.assertActive()
    assertSafeCommand(command)
    await this.assertCaller(callerKeyId)
    await this.bumpSessionAlarm()
    await this.ensureSandbox()
    // teardown() may have run while the sandbox was being set up.
    this.assertActive()
    const apikey = await this.ctx.storage.get<string>(CREDENTIAL_STORAGE)
    // Checked again next to the key read, after every await above.
    await this.assertCaller(callerKeyId)
    const script = [
      `export PATH='${TERMINAL_SANDBOX_PATH}'`,
      `cd ${TERMINAL_WORKSPACE_ROOT} || exit 1`,
      // One stream: stdout and stderr combined in order.
      'exec 2>&1',
      buildRunCommandScript(command, TERMINAL_COMMAND_TIMEOUT_MS),
    ].join('\n')
    let bytes = 0
    let combined = ''
    let truncated = false
    const shell = shScriptCommand(script)
    const result = await this.withSandbox(sandboxId => streamBoatCommand(this.env, sandboxId, {
      command: shell.command,
      user: TERMINAL_SANDBOX_USER,
      env: { ...sandboxCommandEnv(apikey), ...shell.env },
      timeoutSeconds: BOAT_COMMAND_TIMEOUT_SECONDS,
    }, (chunk) => {
      const capped = capOutputBytes(chunk, bytes)
      bytes = capped.total
      truncated = truncated || capped.truncated
      if (capped.text) {
        combined += capped.text
        this.broadcast(JSON.stringify({ type: 'stdout', chunk: capped.text, truncated }))
      }
      // Past the cap output is dropped, but the stream is read to the end for the real exit code.
      return true
    }))
    return { exitCode: result.exitCode ?? -1, stdout: combined, truncated }
  }

  /**
   * Pushes the workspace to, or restores it from, the app's GitHub repository. The generated
   * script copies credentials once, keeps network git on a root-owned mirror, and runs workspace
   * git as the sandbox user without token-bearing environment variables.
   */
  async runGitSync(request: GitSyncRequest, callerKeyId?: string): Promise<GitSyncResult> {
    await this.assertCaller(callerKeyId)
    const previous = this.gitSyncQueue
    let release!: () => void
    this.gitSyncQueue = new Promise<void>((resolve) => {
      release = resolve
    })
    await previous
    try {
      return await this.runGitSyncExclusive(request)
    }
    finally {
      release()
    }
  }

  private async runGitSyncExclusive(request: GitSyncRequest): Promise<GitSyncResult> {
    this.assertActive()
    await this.bumpSessionAlarm()
    await this.ensureSandbox()
    this.assertActive()
    try {
      const syncNonce = createGitSyncNonce()
      const shell = shScriptCommand(`exec 2>&1\n${buildRunCommandScript(buildGitSyncScript(request.action), TERMINAL_COMMAND_TIMEOUT_MS)}`)
      const result = await this.withSandbox(sandboxId => execBoatCommand(this.env, sandboxId, {
        command: shell.command,
        user: 'root',
        env: { PATH: TERMINAL_SANDBOX_PATH, ...gitSyncEnv(request), ...gitSyncNonceEnv(syncNonce), ...shell.env },
        timeoutSeconds: BOAT_COMMAND_TIMEOUT_SECONDS,
      }))
      return summarizeGitSync(request.action, result.exitCode ?? -1, `${result.stdout}${result.stderr}`, request.token, syncNonce)
    }
    finally {
      // If the watchdog SIGKILLed the process group on timeout, its EXIT trap could not run.
      await this.repairWorkspaceOwnership()
    }
  }

  private async repairWorkspaceOwnership(): Promise<void> {
    const sandboxId = await this.ctx.storage.get<string>(SANDBOX_READY_STORAGE)
    if (!isValidBoatSandboxId(sandboxId))
      return
    try {
      await execBoatCommand(this.env, sandboxId, { command: buildRepairWorkspaceOwnershipScript(), user: 'root', timeoutSeconds: FILE_COMMAND_TIMEOUT_SECONDS })
    }
    catch {
      // Best-effort recovery; do not mask the sync result.
    }
  }

  /** Reads a text file under the workspace, capped in size. */
  async readFile(path: string, callerKeyId?: string): Promise<{ content: string, truncated: boolean }> {
    this.assertActive()
    await this.assertCaller(callerKeyId)
    await this.bumpSessionAlarm()
    const fullPath = resolveWorkspacePath(path)
    await this.ensureSandbox()
    this.assertActive()
    const result = await this.withSandbox(sandboxId => execBoatCommand(this.env, sandboxId, {
      command: buildReadFileScript(),
      user: TERMINAL_SANDBOX_USER,
      env: { CAPGO_FILE: fullPath },
      timeoutSeconds: FILE_COMMAND_TIMEOUT_SECONDS,
    }))
    if (result.exitCode !== 0)
      throw sandboxFileError(result.exitCode, 'read')
    const { text, truncated } = await readTextWithByteCap(new Response(base64ToBytes(result.stdout) as Uint8Array<ArrayBuffer>))
    return { content: text, truncated }
  }

  /** Writes a text file under the workspace. */
  async writeFile(path: string, content: string, callerKeyId?: string): Promise<{ ok: true, path: string }> {
    this.assertActive()
    await this.assertCaller(callerKeyId)
    await this.bumpSessionAlarm()
    const fullPath = resolveWorkspacePath(path)
    await this.ensureSandbox()
    this.assertActive()
    const result = await this.withSandbox(sandboxId => execBoatCommand(this.env, sandboxId, {
      command: buildWriteFileScript(),
      user: TERMINAL_SANDBOX_USER,
      env: { CAPGO_FILE: fullPath },
      stdin: content,
      timeoutSeconds: FILE_COMMAND_TIMEOUT_SECONDS,
    }))
    if (result.exitCode !== 0)
      throw sandboxFileError(result.exitCode, 'write')
    return { ok: true, path: fullPath }
  }

  /** Code sync for the hosted Capgo MCP and the public API (TerminalInternal only). */
  private async handleGitRequest(request: Request): Promise<Response> {
    let body: unknown
    try {
      body = await request.json()
    }
    catch {
      return Response.json({ error: 'invalid_json' }, { status: 400 })
    }
    const parsed = parseGitSyncRequest(body)
    if (!parsed.ok)
      return Response.json({ error: 'invalid_git_request', message: parsed.message }, { status: 400 })
    try {
      return Response.json(await this.runGitSync(parsed.request, callerKeyIdOf(body)))
    }
    catch (error) {
      return terminalToolErrorResponse(error)
    }
  }

  /**
   * Runs one tool for the hosted Capgo MCP and the public API. Only reachable through the
   * TerminalInternal service binding, after the API worker checked the caller's app permission.
   */
  private async handleToolRequest(request: Request): Promise<Response> {
    let body: unknown
    try {
      body = await request.json()
    }
    catch {
      return Response.json({ error: 'invalid_json' }, { status: 400 })
    }
    const parsed = parseTerminalToolCall(body)
    if (!parsed.ok)
      return Response.json({ error: 'invalid_tool_call', message: parsed.message }, { status: 400 })
    try {
      const call = parsed.call
      const caller = callerKeyIdOf(body)
      if (call.tool === 'run_command')
        return Response.json(await this.runCommand(call.arguments.command, caller))
      if (call.tool === 'read_file')
        return Response.json(await this.readFile(call.arguments.path, caller))
      return Response.json(await this.writeFile(call.arguments.path, call.arguments.content, caller))
    }
    catch (error) {
      return terminalToolErrorResponse(error)
    }
  }

  /** Returns the session's ready Boat VM, creating and bootstrapping it on first use. */
  async ensureSandbox(): Promise<string> {
    // Assigned synchronously, so a concurrent call joins this setup instead of starting another.
    this.sandboxSetup ??= this.resolveSandbox().finally(() => {
      this.sandboxSetup = null
    })
    return this.sandboxSetup
  }

  private async resolveSandbox(): Promise<string> {
    const ready = await this.ctx.storage.get<string>(SANDBOX_READY_STORAGE)
    if (isValidBoatSandboxId(ready))
      return ready
    let sandboxId = await this.ctx.storage.get<string>(SANDBOX_ID_STORAGE)
    if (!isValidBoatSandboxId(sandboxId)) {
      const sessionKey = await this.sessionKeyForTeardown() ?? this.ctx.id.toString()
      const sessionHash = (await sha256Hex(sessionKey)).slice(0, 32)
      const generation = (await this.ctx.storage.get<number>(SANDBOX_GENERATION_STORAGE)) ?? 0
      let origin = await this.ctx.storage.get<SandboxOrigin>(SANDBOX_ORIGIN_STORAGE)
      if (!origin) {
        origin = currentSandboxOrigin(this.env.CF_VERSION_METADATA)
        await this.ctx.storage.put(SANDBOX_ORIGIN_STORAGE, origin)
      }
      const createParams = {
        name: `capgo-terminal-${sessionHash.slice(0, 16)}`,
        // Safety net only: teardown deletes the VM when the session ends.
        ttlSeconds: this.sessionMaxMinutes() * 60 + TERMINAL_SANDBOX_TTL_GRACE_SECONDS,
        labels: sandboxLabels(sessionHash, origin),
        idempotencyKey: `capgo-terminal:${sessionHash}:${generation}`,
      }
      const sandbox = await createBoatSandbox(this.env, createParams).catch(async (error: unknown) => {
        if (!(error instanceof BoatApiError) || error.status !== 409 || error.code !== 'idempotency_key_reused')
          throw error
        // Boat accepted this key from a worker without version labels and the answer was lost.
        // The original body returns that VM; a new key would leave it running untracked.
        const recovered = await createBoatSandbox(this.env, { ...createParams, labels: baseSandboxLabels(sessionHash) })
        origin = UNLABELLED_SANDBOX_ORIGIN
        return recovered
      })
      sandboxId = sandbox.id
      // No await between the writes, so the Durable Object commits them together.
      await Promise.all([
        this.ctx.storage.put(SANDBOX_ID_STORAGE, sandboxId),
        this.ctx.storage.put(SANDBOX_ORIGIN_STORAGE, origin),
      ])
      console.log(JSON.stringify({
        event: 'terminal_sandbox_created',
        sandbox_id: sandboxId,
        session: sessionHash,
        worker_version_id: origin.workerVersionId,
      }))
      // A teardown that ran during the create could not see this VM; delete it now.
      if (this.state.ended) {
        await this.destroySandbox()
        throw new Error('session_ended')
      }
    }
    let bootstrap: Awaited<ReturnType<typeof execBoatCommand>>
    try {
      await waitForBoatSandboxReady(this.env, sandboxId)
      bootstrap = await execBoatCommand(this.env, sandboxId, {
        command: buildSandboxBootstrapScript(),
        user: 'root',
        timeoutSeconds: SANDBOX_BOOTSTRAP_TIMEOUT_SECONDS,
      })
    }
    catch (error) {
      // A VM that Boat lost, or that reached a state it never comes back from, is replaced
      // on the next call instead of being retried until the session ends.
      if (isBoatSandboxGone(error)) {
        await this.forgetSandbox(sandboxId)
      }
      else if (isBoatSandboxDead(error)) {
        const deleted = await deleteBoatSandbox(this.env, sandboxId).then(() => true, () => false)
        await this.forgetSandbox(sandboxId, { orphan: !deleted })
      }
      throw error
    }
    if (bootstrap.exitCode !== 0) {
      console.error(JSON.stringify({ event: 'terminal_sandbox_bootstrap_failed', exit_code: bootstrap.exitCode, output: `${bootstrap.stdout}${bootstrap.stderr}`.slice(-500) }))
      throw new Error('boat_sandbox_bootstrap_failed')
    }
    // A teardown that ran during the bootstrap already deleted (or retries) this VM.
    if (this.state.ended)
      throw new Error('session_ended')
    await this.ctx.storage.put(SANDBOX_READY_STORAGE, sandboxId)
    return sandboxId
  }

  /**
   * Runs one call against the session's VM. When Boat no longer knows the VM (deleted or
   * expired outside teardown), the stored id is dropped so the next call starts a new one.
   */
  private async withSandbox<T>(run: (sandboxId: string) => Promise<T>): Promise<T> {
    const sandboxId = await this.ensureSandbox()
    try {
      return await run(sandboxId)
    }
    catch (error) {
      if (isBoatSandboxGone(error))
        await this.forgetSandbox(sandboxId)
      throw error
    }
  }

  /**
   * Drops the stored VM and moves to a new idempotency key, so the next call creates a VM.
   * Only when `sandboxId` is still the stored one: a late failure from a VM that was already
   * replaced must not drop its replacement. An `orphan` VM is kept for teardown to delete.
   */
  private async forgetSandbox(sandboxId: string, options: { orphan?: boolean } = {}) {
    if (await this.ctx.storage.get<string>(SANDBOX_ID_STORAGE) !== sandboxId)
      return
    if (options.orphan) {
      const orphans = (await this.ctx.storage.get<string[]>(ORPHAN_SANDBOXES_STORAGE)) ?? []
      if (!orphans.includes(sandboxId))
        await this.ctx.storage.put(ORPHAN_SANDBOXES_STORAGE, [...orphans, sandboxId])
    }
    const generation = (await this.ctx.storage.get<number>(SANDBOX_GENERATION_STORAGE)) ?? 0
    // No await between the writes, so the Durable Object commits them together: a dropped origin
    // with the old idempotency key would make the next create fail with a different body.
    await Promise.all([
      this.ctx.storage.delete([SANDBOX_ID_STORAGE, SANDBOX_READY_STORAGE, SANDBOX_ORIGIN_STORAGE]),
      this.ctx.storage.put(SANDBOX_GENERATION_STORAGE, generation + 1),
    ])
  }

  async alarm() {
    await this.restoreSessionIdentityFromStorage()
    const pending = await readPendingFinish(this.ctx.storage)
    if (pending) {
      if (pendingFinishDue(pending, Date.now())) {
        await this.teardown(pending.reason, pending.endedAtMs)
        return
      }
      // The alarm woke for a VM delete retry; the finish keeps its own backoff and
      // its attempt budget is not spent here.
      if (await readPendingDestroy(this.ctx.storage))
        await this.destroySandbox()
      await scheduleTeardownRetryAlarm(this.ctx.storage as unknown as TeardownStorage, Date.now())
      return
    }
    // Finish retries stopped after 7 days: never call the finish again from this DO. The
    // exhausted record stays in storage with the original teardown time for an operator.
    const finishExhausted = (await readPendingFinishState(this.ctx.storage))?.exhausted === true
    if (this.state.ended && await readPendingDestroy(this.ctx.storage)) {
      // The DB row is already final (or its finish retries are exhausted); only the VM delete is left.
      if (await this.destroySandbox()) {
        if (finishExhausted)
          await clearPendingDestroy(this.ctx.storage as unknown as TeardownStorage)
        else
          await this.clearStorageKeepTombstone()
      }
      return
    }
    if (finishExhausted)
      return
    // An ended session whose teardown completed has nothing left to do (a leftover session alarm).
    if (this.state.ended && !await this.ctx.storage.get(TEARDOWN_STARTED_STORAGE))
      return
    const started = this.state.startedAtMs || Date.now()
    const reason = teardownReasonAtAlarm(started, this.sessionMaxMinutes(), Date.now())
    await this.teardown(reason)
  }

  /**
   * @param endedAtMs original teardown time; retries pass the stored value so
   * billing stops at the teardown, not at the retry.
   */
  private teardownInFlight?: Promise<void>

  teardown(reason: string, endedAtMs: number = Date.now()): Promise<void> {
    this.teardownInFlight ??= this.finishTeardown(reason, endedAtMs).finally(() => {
      this.teardownInFlight = undefined
    })
    return this.teardownInFlight
  }

  private async finishTeardown(reason: string, endedAtMs: number) {
    const started = await this.ctx.storage.get<{ reason: string, endedAtMs: number }>(TEARDOWN_STARTED_STORAGE)
    if (started && typeof started.reason === 'string' && Number.isFinite(started.endedAtMs)) {
      reason = started.reason
      endedAtMs = started.endedAtMs
    }
    else {
      await this.ctx.storage.put(TEARDOWN_STARTED_STORAGE, { reason, endedAtMs })
    }
    this.setState({ ...this.state, ended: true })
    // The creator's Capgo key must not outlive the session, whatever else is still pending.
    await this.ctx.storage.delete(CREDENTIAL_STORAGE)
    this.closeClientSockets()
    await this.restoreSessionIdentityFromStorage()
    const key = await this.sessionKeyForTeardown()
    let dbFinalized = !key
    // Set when the database has no session for this key (an end call for an unused key).
    let noSuchSession = false
    if (key) {
      dbFinalized = await finalizeOrScheduleRetry({
        storage: this.ctx.storage as unknown as TeardownStorage,
        sessionKey: key,
        reason,
        endedAtMs,
        finalize: async (sessionKey, finishReason, finishEndedAtMs) => {
          const result = await finalizeTerminalSession(this.env.HYPERDRIVE_CAPGO_DIRECT_EU, sessionKey, finishReason, finishEndedAtMs)
          noSuchSession = result.sessionExists === false
          return result
        },
        nowMs: () => Date.now(),
        onError: (error) => {
          console.error(JSON.stringify({
            event: 'terminal_finish_failed',
            session_key: key,
            reason,
            message: error instanceof Error ? error.message : String(error),
          }))
        },
        onExhausted: (state) => {
          console.error(JSON.stringify({
            event: 'terminal_finish_retries_exhausted',
            session_key: key,
            reason: state.reason,
            ended_at_ms: state.endedAtMs,
            attempts: state.attempts,
          }))
        },
      })
    }
    const destroyed = await this.destroySandbox()
    // Keep the session state until both the DB row is final and the VM is gone,
    // so a failed step is retried by the alarm instead of being forgotten.
    if (dbFinalized && destroyed) {
      if (noSuchSession) {
        // Nothing was ever reserved under this key: forget it entirely, with no ended marker,
        // so a later start with the same key is not refused.
        await this.ctx.storage.deleteAlarm()
        await this.ctx.storage.delete([...SESSION_OWNED_STORAGE_KEYS, ENDED_TOMBSTONE_STORAGE])
        this.setState({ ...this.initialState })
        return
      }
      await this.clearStorageKeepTombstone()
    }
  }

  /** Clears the session storage but keeps a durable ended marker (see ENDED_TOMBSTONE_STORAGE). */
  private async clearStorageKeepTombstone() {
    // Both writes are issued with no await between them, so the Durable Object commits them
    // together (automatic write coalescing): the clear never lands without the marker.
    const cleared = this.ctx.storage.delete(SESSION_OWNED_STORAGE_KEYS)
    const marked = this.ctx.storage.put(ENDED_TOMBSTONE_STORAGE, '1')
    await Promise.all([cleared, marked])
  }

  /**
   * Closes every stdout WebSocket when the session ends, so a subscribed browser learns the
   * session is over instead of holding an open socket to a destroyed sandbox. Not destroy():
   * that would also wipe the finish and destroy retry records teardown still needs.
   */
  private closeClientSockets() {
    for (const connection of this.getConnections()) {
      try {
        connection.close(1000, 'session_ended')
      }
      catch {
        // already closed
      }
    }
  }

  /** Deletes the session's Boat VM; on failure the teardown retry alarm tries again. */
  private async destroySandbox(): Promise<boolean> {
    const sandboxId = await this.ctx.storage.get<string>(SANDBOX_ID_STORAGE)
    const orphans = ((await this.ctx.storage.get<string[]>(ORPHAN_SANDBOXES_STORAGE)) ?? []).filter(isValidBoatSandboxId)
    return destroyContainerOrScheduleRetry({
      storage: this.ctx.storage as unknown as TeardownStorage,
      container: isValidBoatSandboxId(sandboxId) || orphans.length > 0
        ? {
            running: true,
            destroy: async () => {
              for (const orphan of orphans)
                await deleteBoatSandbox(this.env, orphan)
              if (isValidBoatSandboxId(sandboxId))
                await deleteBoatSandbox(this.env, sandboxId)
              // Clear only what this cleanup deleted: a VM or orphan recorded during the
              // awaits above stays stored, so the next retry deletes it.
              const remaining = ((await this.ctx.storage.get<string[]>(ORPHAN_SANDBOXES_STORAGE)) ?? []).filter(id => !orphans.includes(id))
              if (remaining.length > 0)
                await this.ctx.storage.put(ORPHAN_SANDBOXES_STORAGE, remaining)
              else
                await this.ctx.storage.delete(ORPHAN_SANDBOXES_STORAGE)
              if (await this.ctx.storage.get<string>(SANDBOX_ID_STORAGE) === sandboxId)
                await this.ctx.storage.delete([SANDBOX_ID_STORAGE, SANDBOX_READY_STORAGE, SANDBOX_ORIGIN_STORAGE])
              else if ((await this.ctx.storage.get<string>(SANDBOX_ID_STORAGE)) !== undefined)
                throw new Error('boat_sandbox_replaced_during_teardown')
            },
          }
        : undefined,
      nowMs: () => Date.now(),
      onError: (error) => {
        console.error(JSON.stringify({
          event: 'terminal_sandbox_destroy_failed',
          session_key: this.props?.sessionKey,
          message: error instanceof Error ? error.message : String(error),
        }))
      },
    })
  }
}

/** Caller API key id the terminal worker adds to tool and git bodies. */
function callerKeyIdOf(body: unknown): string | undefined {
  const value = body && typeof body === 'object' ? (body as Record<string, unknown>).caller_key_id : undefined
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}
