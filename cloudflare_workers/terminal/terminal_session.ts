import { Files } from '@cloudflare/sandbox'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { McpAgent } from 'agents/mcp'
import { z } from 'zod/v3'
import {
  TERMINAL_COMMAND_TIMEOUT_MS,
  TERMINAL_IDLE_MS,
  TERMINAL_EGRESS_CA_PATH,
  TERMINAL_DEFAULT_SESSION_MINUTES,
  TERMINAL_WORKSPACE_ROOT,
} from './lib/constants.ts'
import { finalizeTerminalSession, parseSessionMinutes } from './lib/apikey.ts'
import { TERMINAL_INTERNAL_MCP_BRIDGE } from './lib/mcp_bridge.ts'
import { buildGitSyncScript, buildRepairWorkspaceOwnershipScript, gitSyncEnv, type GitSyncRequest, type GitSyncResult, parseGitSyncRequest, summarizeGitSync } from './lib/git_sync.ts'
import { buildRunCommandScript, buildTrustEgressCaScript } from './lib/run_command.ts'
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
const SESSION_OWNED_STORAGE_KEYS = [
  SESSION_KEY_STORAGE,
  SESSION_PROPS_STORAGE,
  TEARDOWN_STARTED_STORAGE,
  ...TEARDOWN_RETRY_STORAGE_KEYS,
]
/** Node does not read the system trust store; point it at the egress interception CA. */
// basic: 1/4 vCPU, 1 GiB memory, 4 GB disk. Enough for npm install and a web build of a
// typical app; terminal_time is priced from this size. The installed workers-types predates
// "basic" in the instance union (newer releases list it), hence the cast.
const TERMINAL_CONTAINER_INSTANCE = 'basic' as unknown as ContainerStartupOptions['instance']
// Node sizes its default heap from the 1 GiB limit (about half); builds get 768 MiB instead.
const TERMINAL_COMMAND_ENV = { NODE_EXTRA_CA_CERTS: TERMINAL_EGRESS_CA_PATH, NODE_OPTIONS: '--max-old-space-size=768' }

function registerMcpTool(
  server: McpServer,
  name: string,
  description: string,
  inputSchema: Record<string, z.ZodTypeAny>,
  handler: (args: Record<string, string>) => Promise<McpTextResult>,
) {
  const register = server.registerTool.bind(server) as (
    toolName: string,
    config: { description: string, inputSchema: Record<string, z.ZodTypeAny> },
    cb: (args: Record<string, string>) => Promise<McpTextResult>,
  ) => void
  register(name, { description, inputSchema }, handler)
}

export interface TerminalEnv {
  TERMINAL_SESSION: DurableObjectNamespace<TerminalSession>
  HYPERDRIVE_CAPGO_DIRECT_EU: { connectionString: string }
  TERMINAL_EGRESS?: Fetcher
}

export interface TerminalProps extends Record<string, unknown> {
  sessionKey: string
  orgId: string
  appId: string
  /** DB `terminal_sessions.started_at` (epoch ms) from the reservation; seeds the session clock. */
  startedAtMs?: number
  /** DB `terminal_sessions.max_duration_minutes` from the reservation (set by the org's plan). */
  maxDurationMinutes?: number
}

export interface TerminalAgentState {
  startedAtMs: number
  /** 0 until a reservation passed it; then the plan's session length in minutes. */
  maxDurationMinutes: number
  ended: boolean
}

export class TerminalSession extends McpAgent<TerminalEnv, TerminalAgentState, TerminalProps> {
  server = new McpServer({ name: 'Capgo Cloud Terminal', version: '1.0.0' })

  initialState: TerminalAgentState = {
    startedAtMs: 0,
    maxDurationMinutes: 0,
    ended: false,
  }

  private files: Files | null = null
  private containerSetup: Promise<void> | null = null
  /** Serializes /terminal/git operations for this session so fetch/merge/push never race on GIT_DIR. */
  private gitSyncQueue: Promise<void> = Promise.resolve()
  /** Set when a setup failed and cleanup did not stop the container; forces setup again. */
  private containerNeedsSetup = false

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
      // An ended session with a pending DB finish or container destroy must still wake for the retry alarm.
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
    if (path === '/terminal/end' && request.method === 'POST') {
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
      const reservation = request.body ? await request.json() as TerminalProps : this.props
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
      async args => mcpJson(await this.runCommand(args.command!)),
    )

    registerMcpTool(
      this.server,
      'read_file',
      'Read a file under /workspace/project.',
      TERMINAL_TOOL_INPUT_SCHEMAS.read_file,
      async args => mcpJson(await this.readFile(args.path!)),
    )

    registerMcpTool(
      this.server,
      'write_file',
      'Create or replace a UTF-8 text file under /workspace/project. The whole MCP request, JSON escaping included, must stay under 64 KiB, so write a larger file in parts (append each part with run_command) or fetch it with run_command (curl, git).',
      TERMINAL_TOOL_INPUT_SCHEMAS.write_file,
      async args => mcpJson(await this.writeFile(args.path!, args.content!)),
    )

    const startedAt = this.state.startedAtMs || Date.now()
    if (!this.state.startedAtMs)
      this.setState({ ...this.state, startedAtMs: startedAt })
    await this.bumpSessionAlarm()
  }

  /** Runs one shell command in the workspace and returns its exit code and capped output. */
  async runCommand(command: string): Promise<{ exitCode: number, stdout: string, truncated: boolean }> {
    this.assertActive()
    assertSafeCommand(command)
    await this.bumpSessionAlarm()
    await this.ensureContainer()
    // teardown() may have run while the container was being set up.
    this.assertActive()
    return this.execCapped(buildRunCommandScript(command, TERMINAL_COMMAND_TIMEOUT_MS), { user: '1000', env: TERMINAL_COMMAND_ENV })
  }

  /**
   * Pushes the workspace to, or restores it from, the app's GitHub repository. Runs as root
   * so the repository token, only in git's environment, is unreadable by sandbox commands.
   */
  async runGitSync(request: GitSyncRequest): Promise<GitSyncResult> {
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
    await this.ensureContainer()
    this.assertActive()
    try {
      const result = await this.execCapped(
        buildRunCommandScript(buildGitSyncScript(request.action), TERMINAL_COMMAND_TIMEOUT_MS),
        { user: '0', env: { ...TERMINAL_COMMAND_ENV, ...gitSyncEnv(request) }, broadcast: false },
      )
      return summarizeGitSync(request.action, result.exitCode, result.stdout, request.token)
    }
    finally {
      // If the watchdog SIGKILLed the process group on timeout, its EXIT trap could not run.
      await this.repairWorkspaceOwnership()
    }
  }

  private async repairWorkspaceOwnership(): Promise<void> {
    const container = this.ctx.container
    if (!container?.running)
      return
    try {
      const proc = await container.exec(['sh', '-c', buildRepairWorkspaceOwnershipScript()], { user: '0' })
      await proc.exitCode
    }
    catch {
      // Best-effort recovery; do not mask the sync result.
    }
  }

  private async execCapped(script: string, options: { user: string, env: Record<string, string>, broadcast?: boolean }): Promise<{ exitCode: number, stdout: string, truncated: boolean }> {
    const container = this.ctx.container!
    const controller = new AbortController()
    const deadline = setTimeout(() => controller.abort(), TERMINAL_COMMAND_TIMEOUT_MS)
    let bytes = 0
    let combined = ''
    let truncated = false
    let exitCode = -1
    try {
      const proc = await container.exec(['sh', '-c', script], {
        cwd: TERMINAL_WORKSPACE_ROOT,
        user: options.user,
        env: options.env,
        stdout: 'pipe',
        stderr: 'combined',
        signal: controller.signal,
      })
      if (proc.stdout) {
        const reader = proc.stdout.getReader()
        const decoder = new TextDecoder()
        // Stop reading as soon as the deadline fires, even if something still holds the pipe.
        controller.signal.addEventListener('abort', () => {
          void reader.cancel().catch(() => {})
        }, { once: true })
        const emit = (text: string) => {
          const capped = capOutputBytes(text, bytes)
          bytes = capped.total
          truncated = truncated || capped.truncated
          if (capped.text) {
            combined += capped.text
            if (options.broadcast !== false)
              this.broadcast(JSON.stringify({ type: 'stdout', chunk: capped.text, truncated }))
          }
        }
        try {
          while (true) {
            const { done, value } = await reader.read()
            if (done)
              break
            emit(decoder.decode(value, { stream: true }))
            if (truncated) {
              void proc.kill?.()
              break
            }
          }
          const tail = decoder.decode()
          if (tail)
            emit(tail)
        }
        finally {
          reader.releaseLock()
        }
      }
      try {
        exitCode = await proc.exitCode
      }
      catch {
        exitCode = -1
      }
    }
    finally {
      clearTimeout(deadline)
    }
    return { exitCode, stdout: combined, truncated }
  }

  /** Reads a text file under the workspace, capped in size. */
  async readFile(path: string): Promise<{ content: string, truncated: boolean }> {
    this.assertActive()
    await this.bumpSessionAlarm()
    const fullPath = resolveWorkspacePath(path)
    await this.ensureContainer()
    this.assertActive()
    const response = await this.workspaceFiles().readFile(fullPath)
    const { text, truncated } = await readTextWithByteCap(response)
    return { content: text, truncated }
  }

  /** Writes a text file under the workspace. */
  async writeFile(path: string, content: string): Promise<{ ok: true, path: string }> {
    this.assertActive()
    await this.bumpSessionAlarm()
    const fullPath = resolveWorkspacePath(path)
    await this.ensureContainer()
    this.assertActive()
    await this.workspaceFiles().writeFile(fullPath, content)
    return { ok: true, path: fullPath }
  }

  private workspaceFiles(): Files {
    if (!this.files) {
      if (!this.ctx.container)
        throw new Error('container_not_configured')
      this.files = new Files(this.ctx.container)
    }
    return this.files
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
      return Response.json(await this.runGitSync(parsed.request))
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
      if (call.tool === 'run_command')
        return Response.json(await this.runCommand(call.arguments.command))
      if (call.tool === 'read_file')
        return Response.json(await this.readFile(call.arguments.path))
      return Response.json(await this.writeFile(call.arguments.path, call.arguments.content))
    }
    catch (error) {
      return terminalToolErrorResponse(error)
    }
  }

  async ensureContainer() {
    const container = this.ctx.container
    if (!container)
      throw new Error('container_not_configured')
    // Serialize setup: a concurrent call must not exec before egress interception is registered.
    if (this.containerSetup) {
      await this.containerSetup
    }
    else if (!container.running || this.containerNeedsSetup) {
      this.containerSetup = this.startContainer(container).finally(() => {
        this.containerSetup = null
      })
      await this.containerSetup
    }
    await container.setInactivityTimeout(TERMINAL_IDLE_MS)
  }

  /**
   * Starts the container, then checks the CA cert and registers egress interception. If any
   * step fails the container is destroyed, so the next call sees it stopped and repeats the
   * full setup instead of running commands without interception. If the destroy also fails,
   * `containerNeedsSetup` stays set and every later call repeats setup until one succeeds.
   */
  private async startContainer(container: NonNullable<DurableObjectState['container']>) {
    this.containerNeedsSetup = true
    try {
      await this.setupContainer(container)
      this.containerNeedsSetup = false
    }
    catch (error) {
      try {
        if (container.running)
          await container.destroy()
        if (!container.running)
          this.containerNeedsSetup = false
      }
      catch (destroyError) {
        console.error(JSON.stringify({
          event: 'terminal_container_destroy_failed',
          message: destroyError instanceof Error ? destroyError.message : String(destroyError),
        }))
      }
      throw error
    }
  }

  private async setupContainer(container: NonNullable<DurableObjectState['container']>) {
    if (!container.running) {
      container.start({
        image: container.images.sandbox,
        instance: TERMINAL_CONTAINER_INSTANCE,
        enableInternet: false,
      })
    }
    // Without an egress interceptor the container has no network and no interception CA.
    if (!this.env.TERMINAL_EGRESS)
      return
    await container.interceptAllOutboundHttp(this.env.TERMINAL_EGRESS)
    await container.interceptOutboundHttps('*', this.env.TERMINAL_EGRESS)
    // Cloudflare writes the interception CA into the container at runtime, after HTTPS
    // interception is registered; it is not in any image. Trust it system-wide (curl, git)
    // before any command runs; Node gets it through NODE_EXTRA_CA_CERTS on each exec.
    const trustCa = await container.exec(['sh', '-c', buildTrustEgressCaScript()], { user: '0' })
    if (await trustCa.exitCode !== 0)
      throw new Error('container_ca_cert_unavailable')
  }

  async alarm() {
    await this.restoreSessionIdentityFromStorage()
    const pending = await readPendingFinish(this.ctx.storage)
    if (pending) {
      if (pendingFinishDue(pending, Date.now())) {
        await this.teardown(pending.reason, pending.endedAtMs)
        return
      }
      // The alarm woke for a container destroy retry; the finish keeps its own backoff and
      // its attempt budget is not spent here.
      if (await readPendingDestroy(this.ctx.storage))
        await this.destroyContainer()
      await scheduleTeardownRetryAlarm(this.ctx.storage as unknown as TeardownStorage, Date.now())
      return
    }
    // Finish retries stopped after 7 days: never call the finish again from this DO. The
    // exhausted record stays in storage with the original teardown time for an operator.
    const finishExhausted = (await readPendingFinishState(this.ctx.storage))?.exhausted === true
    if (this.state.ended && await readPendingDestroy(this.ctx.storage)) {
      // The DB row is already final (or its finish retries are exhausted); only the container destroy is left.
      if (await this.destroyContainer()) {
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
    const destroyed = await this.destroyContainer()
    // Keep the session state until both the DB row is final and the container is gone,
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

  private async destroyContainer(): Promise<boolean> {
    return destroyContainerOrScheduleRetry({
      storage: this.ctx.storage as unknown as TeardownStorage,
      container: this.ctx.container ?? undefined,
      nowMs: () => Date.now(),
      onError: (error) => {
        console.error(JSON.stringify({
          event: 'terminal_container_destroy_failed',
          session_key: this.props?.sessionKey,
          message: error instanceof Error ? error.message : String(error),
        }))
      },
    })
  }
}