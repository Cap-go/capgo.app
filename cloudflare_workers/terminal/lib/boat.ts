/**
 * Minimal Boat (boat.dev) sandbox API client for the cloud terminal.
 *
 * Every terminal session gets its own ephemeral Boat VM. The Durable Object creates it on the
 * first tool call, runs commands through the commands API and deletes it at teardown. Boat bills
 * per second while the VM runs; `ttlSeconds` is only a safety net if a delete is ever lost.
 */

export const DEFAULT_BOAT_API_BASE_URL = 'https://boat.dev/api/v1'
export const DEFAULT_BOAT_TERMINAL_SANDBOX_TYPE = 'small'

const BOAT_SANDBOX_ID_PATTERN = /^bx_[a-z0-9]{6,32}$/
const BOAT_READY_STATES = new Set(['ready', 'idle', 'running'])
const BOAT_TERMINAL_STATES = new Set(['error', 'cancelled', 'archiving', 'archived', 'deleted', 'stopped'])
const BOAT_READY_POLL_INTERVAL_MS = 1_000
const BOAT_READY_TIMEOUT_MS = 90_000
/** Boat accepts a synchronous command timeout of 1..600 seconds. */
const BOAT_MAX_COMMAND_TIMEOUT_SECONDS = 600

export type BoatSandboxType = 'small' | 'default' | 'large' | 'xlarge'

export interface BoatEnv {
  BOAT_API_KEY?: string
  BOAT_API_BASE_URL?: string
  BOAT_TERMINAL_SANDBOX_TYPE?: string
}

export interface BoatSandbox {
  id: string
  state: string
  error?: string | null
}

export interface BoatCommandResult {
  exitCode: number | null
  stdout: string
  stderr: string
  timedOut: boolean
}

export interface BoatCommandParams {
  command: string
  /** Linux user; Boat's default is its own sandbox user, which has sudo, so callers always set it. */
  user: string
  /** Per-command environment; Boat does not keep it in command history. */
  env?: Record<string, string>
  stdin?: string
  timeoutSeconds: number
}

export class BoatApiError extends Error {
  readonly status: number
  readonly code: string | undefined
  constructor(message: string, status: number, code?: string) {
    super(message)
    this.name = 'BoatApiError'
    this.status = status
    this.code = code
  }
}

export function isValidBoatSandboxId(value: unknown): value is string {
  return typeof value === 'string' && BOAT_SANDBOX_ID_PATTERN.test(value)
}

export function boatApiBaseUrl(env: Pick<BoatEnv, 'BOAT_API_BASE_URL'>): string {
  return (env.BOAT_API_BASE_URL?.trim() || DEFAULT_BOAT_API_BASE_URL).replace(/\/+$/, '')
}

export function boatSandboxType(raw: string | undefined): BoatSandboxType {
  const value = raw?.trim().toLowerCase()
  if (value === 'small' || value === 'default' || value === 'large' || value === 'xlarge')
    return value
  return DEFAULT_BOAT_TERMINAL_SANDBOX_TYPE
}

export function clampBoatCommandTimeout(seconds: number): number {
  return Math.min(Math.max(Math.ceil(seconds), 1), BOAT_MAX_COMMAND_TIMEOUT_SECONDS)
}

function apiKey(env: BoatEnv): string {
  const key = env.BOAT_API_KEY?.trim()
  if (!key)
    throw new Error('boat_not_configured')
  return key
}

/** Boat error bodies are JSON envelopes; keep only the code and a short message for logs. */
function describeBoatError(text: string): { code?: string, message: string } {
  try {
    const parsed = JSON.parse(text) as { code?: unknown, message?: unknown }
    return {
      code: typeof parsed.code === 'string' ? parsed.code : undefined,
      message: typeof parsed.message === 'string' ? parsed.message.slice(0, 300) : text.slice(0, 300),
    }
  }
  catch {
    return { message: text.slice(0, 300) }
  }
}

/**
 * Sends one Boat request and hands the successful response to `consume`. The request timeout
 * is a cancellable timer cleared once `consume` finishes (or the request fails): these calls
 * run inside the session Durable Object, which must not keep a pending timer after a call
 * (`AbortSignal.timeout` would keep it until it fires).
 */
async function boatRequest<T>(
  env: BoatEnv,
  method: string,
  path: string,
  options: { body?: unknown, headers?: Record<string, string>, timeoutMs: number, fetchImpl?: typeof fetch },
  consume: (response: Response) => Promise<T>,
): Promise<T> {
  const fetchFn = options.fetchImpl ?? fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('boat_request_timeout')), options.timeoutMs)
  try {
    const response = await fetchFn(`${boatApiBaseUrl(env)}${path}`, {
      method,
      headers: {
        'Authorization': `Bearer ${apiKey(env)}`,
        ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...options.headers,
      },
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      signal: controller.signal,
    })
    if (!response.ok) {
      const { code, message } = describeBoatError(await response.text().catch(() => ''))
      throw new BoatApiError(`Boat API ${method} ${path.split('?')[0]} failed (${response.status}${code ? ` ${code}` : ''}): ${message}`, response.status, code)
    }
    return await consume(response)
  }
  finally {
    clearTimeout(timer)
  }
}

async function boatJson<T>(env: BoatEnv, method: string, path: string, options: Parameters<typeof boatRequest>[3]): Promise<T> {
  return boatRequest(env, method, path, options, async (response) => {
    const text = await response.text()
    return (text ? JSON.parse(text) : {}) as T
  })
}

export async function createBoatSandbox(
  env: BoatEnv,
  params: { name: string, ttlSeconds: number, labels: Record<string, string>, idempotencyKey: string },
  fetchImpl?: typeof fetch,
): Promise<BoatSandbox> {
  const result = await boatJson<{ sandbox?: BoatSandbox }>(env, 'POST', '/sandboxes', {
    body: {
      type: boatSandboxType(env.BOAT_TERMINAL_SANDBOX_TYPE),
      ttlSeconds: Math.max(60, Math.floor(params.ttlSeconds)),
      noEnv: true,
      snapshots: false,
      monitoring: false,
      name: params.name.slice(0, 120),
      labels: params.labels,
    },
    // A retried create (lost answer, concurrent wake) returns the same sandbox instead of a second VM.
    headers: { 'Idempotency-Key': params.idempotencyKey.slice(0, 255) },
    timeoutMs: 65_000,
    fetchImpl,
  })
  if (!result.sandbox || !isValidBoatSandboxId(result.sandbox.id))
    throw new Error('boat_create_invalid_response')
  return result.sandbox
}

export async function getBoatSandbox(env: BoatEnv, sandboxId: string, fetchImpl?: typeof fetch): Promise<BoatSandbox> {
  const result = await boatJson<{ sandbox?: BoatSandbox }>(env, 'GET', `/sandboxes/${encodeURIComponent(sandboxId)}`, { timeoutMs: 15_000, fetchImpl })
  if (!result.sandbox)
    throw new Error('boat_get_invalid_response')
  return result.sandbox
}

export async function waitForBoatSandboxReady(
  env: BoatEnv,
  sandboxId: string,
  options: { fetchImpl?: typeof fetch, timeoutMs?: number, pollIntervalMs?: number, sleep?: (ms: number) => Promise<void> } = {},
): Promise<BoatSandbox> {
  const deadline = Date.now() + (options.timeoutMs ?? BOAT_READY_TIMEOUT_MS)
  const sleep = options.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)))
  while (true) {
    const sandbox = await getBoatSandbox(env, sandboxId, options.fetchImpl)
    if (BOAT_READY_STATES.has(sandbox.state))
      return sandbox
    if (BOAT_TERMINAL_STATES.has(sandbox.state))
      throw new Error(`boat_sandbox_${sandbox.state}`)
    if (Date.now() >= deadline)
      throw new Error('boat_sandbox_not_ready')
    await sleep(options.pollIntervalMs ?? BOAT_READY_POLL_INTERVAL_MS)
  }
}

function commandBody(params: BoatCommandParams, stream: boolean) {
  return {
    command: params.command,
    user: params.user,
    timeoutSeconds: clampBoatCommandTimeout(params.timeoutSeconds),
    ...(params.env ? { env: params.env } : {}),
    ...(params.stdin !== undefined ? { stdin: params.stdin } : {}),
    ...(stream ? { stream: true } : {}),
  }
}

/** Runs one command and waits for it; stdout and stderr come back separately. */
export async function execBoatCommand(env: BoatEnv, sandboxId: string, params: BoatCommandParams, fetchImpl?: typeof fetch): Promise<BoatCommandResult> {
  const result = await boatJson<{ exitCode?: number | null, stdout?: string, stderr?: string, timedOut?: boolean }>(
    env,
    'POST',
    `/sandboxes/${encodeURIComponent(sandboxId)}/commands`,
    { body: commandBody(params, false), timeoutMs: clampBoatCommandTimeout(params.timeoutSeconds) * 1000 + 20_000, fetchImpl },
  )
  return {
    exitCode: typeof result.exitCode === 'number' ? result.exitCode : null,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    timedOut: result.timedOut === true,
  }
}

type BoatStreamFrame =
  | { type: 'started' }
  | { type: 'stdout' | 'stderr', data?: string }
  | { type: 'exit', exitCode?: number | null, timedOut?: boolean }
  | { type: 'error', error?: string, message?: string }

/**
 * Runs one command with streamed output (NDJSON frames). `onOutput` gets each stdout/stderr chunk
 * in arrival order and may return false to stop reading (the caller hit its output cap). Returns
 * the exit code, or null when reading stopped before the exit frame.
 */
export async function streamBoatCommand(
  env: BoatEnv,
  sandboxId: string,
  params: BoatCommandParams,
  onOutput: (chunk: string) => boolean,
  fetchImpl?: typeof fetch,
): Promise<{ exitCode: number | null, timedOut: boolean, stopped: boolean }> {
  return boatRequest(env, 'POST', `/sandboxes/${encodeURIComponent(sandboxId)}/commands`, {
    body: commandBody(params, true),
    timeoutMs: clampBoatCommandTimeout(params.timeoutSeconds) * 1000 + 20_000,
    fetchImpl,
  }, response => readCommandStream(response, onOutput))
}

async function readCommandStream(
  response: Response,
  onOutput: (chunk: string) => boolean,
): Promise<{ exitCode: number | null, timedOut: boolean, stopped: boolean }> {
  if (!response.body)
    throw new Error('boat_stream_missing_body')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let exitCode: number | null = null
  let timedOut = false
  let finished = false
  let stopped = false
  const handleLine = (line: string) => {
    if (!line.trim())
      return
    let frame: BoatStreamFrame
    try {
      frame = JSON.parse(line) as BoatStreamFrame
    }
    catch {
      return
    }
    if (frame.type === 'stdout' || frame.type === 'stderr') {
      if (typeof frame.data === 'string' && frame.data && !onOutput(frame.data))
        stopped = true
    }
    else if (frame.type === 'exit') {
      exitCode = typeof frame.exitCode === 'number' ? frame.exitCode : null
      timedOut = frame.timedOut === true
      finished = true
    }
    else if (frame.type === 'error') {
      throw new Error(`boat_command_error:${frame.error ?? 'unknown'}`)
    }
  }
  try {
    while (!finished && !stopped) {
      const { done, value } = await reader.read()
      if (done)
        break
      buffer += decoder.decode(value, { stream: true })
      let newline = buffer.indexOf('\n')
      while (newline !== -1 && !stopped) {
        handleLine(buffer.slice(0, newline))
        buffer = buffer.slice(newline + 1)
        newline = buffer.indexOf('\n')
      }
    }
    if (!finished && !stopped) {
      buffer += decoder.decode()
      handleLine(buffer)
    }
  }
  finally {
    if (!finished)
      await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  return { exitCode, timedOut, stopped }
}

/**
 * Deletes a sandbox so billing stops. 404 (already gone) and 409 (delete in progress) count as
 * success; the confirm header must repeat the sandbox id.
 */
export async function deleteBoatSandbox(env: BoatEnv, sandboxId: string, fetchImpl?: typeof fetch): Promise<void> {
  if (!isValidBoatSandboxId(sandboxId))
    return
  try {
    await boatRequest(env, 'DELETE', `/sandboxes/${encodeURIComponent(sandboxId)}`, {
      headers: { 'X-Ascii-Confirm-Delete': sandboxId },
      timeoutMs: 20_000,
      fetchImpl,
    }, async (response) => {
      await response.body?.cancel()
    })
  }
  catch (error) {
    if (error instanceof BoatApiError && (error.status === 404 || error.status === 409))
      return
    throw error
  }
}
