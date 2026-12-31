/**
 * TerminalInternal: the service-binding entrypoint the API worker (public API and hosted MCP)
 * uses to start sessions, run tools and stop sessions.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TERMINAL_WRITE_FILE_MAX_BYTES } from '../cloudflare_workers/terminal/lib/constants.ts'
import { parseTerminalToolCall, terminalToolErrorResponse } from '../cloudflare_workers/terminal/lib/tool_call.ts'

const mocks = vi.hoisted(() => ({
  reserve: vi.fn(),
  startedAt: vi.fn(),
  agentFetch: vi.fn(),
  getAgentByName: vi.fn(),
  validateKey: vi.fn(),
  setWsToken: vi.fn(),
  finish: vi.fn(),
  mcpActive: vi.fn(),
}))

vi.mock('../cloudflare_workers/terminal/terminal_session.ts', () => ({ TerminalSession: class {} }))
vi.mock('../cloudflare_workers/terminal/lib/apikey.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../cloudflare_workers/terminal/lib/apikey.ts')>()
  return { ...actual, reserveTerminalSession: mocks.reserve, activeTerminalSession: mocks.startedAt, validateApiKeyForApp: mocks.validateKey, setTerminalWsToken: mocks.setWsToken, finishTerminalSession: mocks.finish }
})
vi.mock('../cloudflare_workers/terminal/lib/agent_routing.ts', () => ({ getAgentByName: mocks.getAgentByName }))
vi.mock('../cloudflare_workers/terminal/lib/mcp_serve.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../cloudflare_workers/terminal/lib/mcp_serve.ts')>()
  return { ...actual, handleTerminalMcpRequest: mocks.mcpActive }
})

const ORG = 'ab111111-1111-4111-8111-111111111111'
const SESSION = '22222222-2222-4222-8222-222222222222'
const env = { HYPERDRIVE_CAPGO_DIRECT_EU: { connectionString: 'postgres://unused' }, TERMINAL_SESSION: {} }

async function call(path: string, body: unknown) {
  const { handleTerminalInternalFetch } = await import('../cloudflare_workers/terminal/index.ts')
  return handleTerminalInternalFetch(
    new Request(`https://terminal.capgo.internal${path}`, { method: 'POST', body: JSON.stringify(body) }),
    env as never,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getAgentByName.mockResolvedValue({ fetch: mocks.agentFetch })
  mocks.agentFetch.mockImplementation(async () => Response.json({ status: 'ok' }))
})

describe('TerminalInternal', () => {
  it('reserves a session keyed by org, app and the API-issued session id', async () => {
    mocks.reserve.mockResolvedValue({ ok: true, created: true, startedAtMs: Date.parse('2026-12-02T10:00:00Z') })
    const response = await call('/internal/sessions', { org_id: ORG, app_id: 'com.example.app', session_id: SESSION, apikey_id: 42 })
    expect(response.status).toBe(200)
    expect(mocks.reserve.mock.calls[0]?.[1]).toMatchObject({ sessionKey: `${ORG}:com.example.app:${SESSION}`, orgId: ORG, appId: 'com.example.app', apikeyId: 42 })
    expect(await response.json()).toMatchObject({
      session_id: SESSION,
      status: 'active',
      started_at: '2026-12-02T10:00:00.000Z',
      expires_at: '2026-12-02T11:00:00.000Z',
      max_duration_minutes: 60,
      idle_timeout_minutes: 10,
    })
  })

  it('passes reservation refusals through with their status', async () => {
    mocks.reserve.mockResolvedValue({ ok: false, error: 'terminal_not_entitled' })
    const response = await call('/internal/sessions', { org_id: ORG, app_id: 'a', session_id: SESSION, apikey_id: 1 })
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: 'terminal_not_entitled' })
  })

  it('rejects a session id that is not a UUID or a missing api key id', async () => {
    expect((await call('/internal/sessions', { org_id: ORG, app_id: 'a', session_id: 'x', apikey_id: 1 })).status).toBe(400)
    expect((await call('/internal/sessions', { org_id: ORG, app_id: 'a', session_id: SESSION })).status).toBe(400)
    expect(mocks.reserve).not.toHaveBeenCalled()
  })

  it('forwards a tool call to the session durable object only while the session is active', async () => {
    mocks.startedAt.mockResolvedValueOnce(null)
    const gone = await call('/internal/tool', { org_id: ORG, app_id: 'a', session_id: SESSION, tool: 'run_command', arguments: { command: 'ls' } })
    expect(gone.status).toBe(410)
    expect(mocks.getAgentByName).not.toHaveBeenCalled()

    mocks.startedAt.mockResolvedValueOnce({ startedAtMs: 1_000, maxDurationMinutes: 30 })
    mocks.agentFetch.mockResolvedValueOnce(Response.json({ exitCode: 0, stdout: 'ok', truncated: false }))
    const ran = await call('/internal/tool', { org_id: ORG, app_id: 'a', session_id: SESSION, tool: 'run_command', arguments: { command: 'ls' } })
    expect(await ran.json()).toEqual({ exitCode: 0, stdout: 'ok', truncated: false })
    expect(mocks.getAgentByName.mock.calls[0]?.[2]).toEqual({ props: { sessionKey: `${ORG}:a:${SESSION}`, orgId: ORG, appId: 'a', startedAtMs: 1_000, maxDurationMinutes: 30 } })
    const forwarded = mocks.agentFetch.mock.calls[0]?.[0] as Request
    expect(new URL(forwarded.url).pathname).toBe('/terminal/tool')
    expect(await forwarded.json()).toEqual({ tool: 'run_command', arguments: { command: 'ls' } })
  })

  it('ends a session through the durable object', async () => {
    mocks.agentFetch.mockResolvedValueOnce(Response.json({ status: 'ok' }))
    const response = await call('/internal/end', { org_id: ORG, app_id: 'a', session_id: SESSION })
    expect(await response.json()).toEqual({ session_id: SESSION, status: 'ended' })
    expect(new URL((mocks.agentFetch.mock.calls[0]![0] as Request).url).pathname).toBe('/terminal/end')
  })

  it('reports an already ended session as 410', async () => {
    mocks.getAgentByName.mockRejectedValueOnce(new Error('session_ended'))
    const response = await call('/internal/end', { org_id: ORG, app_id: 'a', session_id: SESSION })
    expect(response.status).toBe(410)
  })
})

describe('session alarm and error wrapping', () => {
  it('wakes the session durable object after a reservation so its alarm is armed', async () => {
    mocks.reserve.mockResolvedValue({ ok: true, created: true, startedAtMs: 5_000 })
    mocks.agentFetch.mockResolvedValueOnce(Response.json({ status: 'ok' }))
    const response = await call('/internal/sessions', { org_id: ORG, app_id: 'com.example.app', session_id: SESSION, apikey_id: 42 })
    expect(response.status).toBe(200)
    expect(mocks.getAgentByName.mock.calls[0]?.[2]).toEqual({ props: { sessionKey: `${ORG}:com.example.app:${SESSION}`, orgId: ORG, appId: 'com.example.app', startedAtMs: 5_000 } })
    expect(new URL((mocks.agentFetch.mock.calls[0]![0] as Request).url).pathname).toBe('/terminal/arm')
  })

  it('hands the starting caller\'s API key and its id to the session only in the arm body', async () => {
    mocks.reserve.mockResolvedValue({ ok: true, created: true, startedAtMs: 5_000 })
    mocks.agentFetch.mockResolvedValueOnce(Response.json({ status: 'ok' }))
    const response = await call('/internal/sessions', { org_id: ORG, app_id: 'com.example.app', session_id: SESSION, apikey_id: 42, capgo_apikey: 'raw-key' })
    expect(response.status).toBe(200)
    // Never in the props the agents SDK stores.
    expect(JSON.stringify(mocks.getAgentByName.mock.calls[0]?.[2])).not.toContain('raw-key')
    const armed = await (mocks.agentFetch.mock.calls[0]![0] as Request).json()
    expect(armed).toMatchObject({ sessionKey: `${ORG}:com.example.app:${SESSION}`, creatorKeyId: '42', capgoApikey: 'raw-key' })
  })

  it('forwards the calling key id with tool calls so the session can refuse other keys', async () => {
    mocks.startedAt.mockResolvedValueOnce({ startedAtMs: 1_000, maxDurationMinutes: 30 })
    mocks.agentFetch.mockResolvedValueOnce(Response.json({ exitCode: 0, stdout: '', truncated: false }))
    await call('/internal/tool', { org_id: ORG, app_id: 'a', session_id: SESSION, apikey_id: 7, tool: 'run_command', arguments: { command: 'ls' } })
    expect(await (mocks.agentFetch.mock.calls[0]![0] as Request).json()).toEqual({ tool: 'run_command', arguments: { command: 'ls' }, caller_key_id: '7' })
  })

  it.each([
    ['throws', () => mocks.agentFetch.mockRejectedValueOnce(new Error('do unavailable')).mockRejectedValueOnce(new Error('do unavailable'))],
    ['answers non-2xx', () => mocks.agentFetch
      .mockResolvedValueOnce(Response.json({ error: 'internal_error' }, { status: 500 }))
      .mockResolvedValueOnce(Response.json({ error: 'internal_error' }, { status: 500 }))],
  ])('fails a new session and releases it unbilled when arming %s', async (_name, failArm) => {
    mocks.reserve.mockResolvedValue({ ok: true, created: true, startedAtMs: 5_000 })
    failArm()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const response = await call('/internal/sessions', { org_id: ORG, app_id: 'com.example.app', session_id: SESSION, apikey_id: 42 })
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: 'terminal_unavailable' })
    expect(mocks.finish).toHaveBeenCalledWith(env.HYPERDRIVE_CAPGO_DIRECT_EU, `${ORG}:com.example.app:${SESSION}`, 'ws_token_failed')
    expect(log).toHaveBeenCalledWith(expect.stringContaining('terminal_arm_failed'))
    log.mockRestore()
  })

  it('retries a failed arm once before failing the start', async () => {
    mocks.reserve.mockResolvedValue({ ok: true, created: true, startedAtMs: 5_000 })
    mocks.agentFetch.mockRejectedValueOnce(new Error('do unavailable'))
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const response = await call('/internal/sessions', { org_id: ORG, app_id: 'com.example.app', session_id: SESSION, apikey_id: 42 })
    expect(response.status).toBe(200)
    expect(mocks.agentFetch).toHaveBeenCalledTimes(2)
    expect(mocks.finish).not.toHaveBeenCalled()
    log.mockRestore()
  })

  it('retries the unbilled release when the database fails, and still fails the start', async () => {
    mocks.reserve.mockResolvedValue({ ok: true, created: true, startedAtMs: 5_000 })
    mocks.agentFetch.mockRejectedValue(new Error('do unavailable'))
    mocks.finish.mockRejectedValueOnce(new Error('db down')).mockResolvedValueOnce(0)
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const response = await call('/internal/sessions', { org_id: ORG, app_id: 'com.example.app', session_id: SESSION, apikey_id: 42 })
    expect(response.status).toBe(503)
    expect(mocks.finish).toHaveBeenCalledTimes(2)
    log.mockRestore()
  })

  it('lets the key that made the reservation record itself on a retry, but no other key', async () => {
    // The first start reserved with key 42 and lost its arm; key 42 retries.
    mocks.reserve.mockResolvedValue({ ok: true, reused: true, created: false, startedAtMs: 5_000, reservedKeyId: '42' })
    const retry = await call('/internal/sessions', { org_id: ORG, app_id: 'com.example.app', session_id: SESSION, apikey_id: 42, capgo_apikey: 'raw-key' })
    expect(retry.status).toBe(200)
    const armed = await (mocks.agentFetch.mock.calls[0]![0] as Request).json()
    expect(armed).toMatchObject({ creatorKeyId: '42', capgoApikey: 'raw-key' })
    expect(armed).not.toHaveProperty('reuse')

    mocks.agentFetch.mockClear()
    await call('/internal/sessions', { org_id: ORG, app_id: 'com.example.app', session_id: SESSION, apikey_id: 9, capgo_apikey: 'other-key' })
    expect(await (mocks.agentFetch.mock.calls[0]![0] as Request).json()).toMatchObject({ creatorKeyId: '9', reuse: true })
  })

  it('answers 503 and keeps the reservation when a reused session cannot confirm its owner', async () => {
    mocks.reserve.mockResolvedValue({ ok: true, reused: true, created: false, startedAtMs: 5_000 })
    mocks.agentFetch.mockRejectedValueOnce(new Error('do unavailable')).mockRejectedValueOnce(new Error('do unavailable'))
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const response = await call('/internal/sessions', { org_id: ORG, app_id: 'com.example.app', session_id: SESSION, apikey_id: 42 })
    expect(response.status).toBe(503)
    // The reservation belongs to the start that created it; this one does not release it.
    expect(mocks.finish).not.toHaveBeenCalled()
    // A reuse may only confirm the creator, never record one.
    expect(await (mocks.agentFetch.mock.calls[0]![0] as Request).json()).toMatchObject({ creatorKeyId: '42', reuse: true })
    log.mockRestore()
  })

  it('answers an unhandled public route error with a CORS-wrapped 500', async () => {
    const { default: worker } = await import('../cloudflare_workers/terminal/index.ts')
    const body = new ReadableStream({
      pull() {
        throw new Error('stream broke')
      },
    })
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const response = await worker.fetch(
      new Request('https://terminal.capgo.app/terminal/sessions', {
        method: 'POST',
        body,
        duplex: 'half',
        headers: { 'origin': 'https://console.capgo.app', 'capgkey': 'k', 'content-type': 'application/json' },
      } as RequestInit),
      env as never,
      { waitUntil: () => {}, passThroughOnException: () => {} } as never,
    )
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: 'internal_error' })
    expect(response.headers.get('access-control-allow-origin')).toBe('https://console.capgo.app')
    expect(log).toHaveBeenCalledWith(expect.stringContaining('terminal_unhandled_error'))
    log.mockRestore()
  })
})

describe('public session start', () => {
  async function start() {
    const { default: worker } = await import('../cloudflare_workers/terminal/index.ts')
    return worker.fetch(
      new Request('https://terminal.capgo.app/terminal/sessions', {
        method: 'POST',
        headers: { 'capgkey': 'k', 'content-type': 'application/json' },
        body: JSON.stringify({ org_id: ORG, app_id: 'com.example.app', session_id: 's1' }),
      }),
      env as never,
      { waitUntil: () => {}, passThroughOnException: () => {} } as never,
    )
  }

  beforeEach(() => {
    mocks.validateKey.mockResolvedValue({ apikeyId: 7, userId: 'u', rbacId: 'r' })
    mocks.reserve.mockResolvedValue({ ok: true, created: false, reused: true, startedAtMs: 1_000 })
  })

  it('answers 410 session_ended when the DB refuses the token for an ended session', async () => {
    mocks.setWsToken.mockResolvedValueOnce(false)
    const response = await start()
    expect(response.status).toBe(410)
    expect(await response.json()).toEqual({ error: 'session_ended' })
  })

  it('refuses another key a running session before issuing it an output stream token', async () => {
    mocks.agentFetch.mockImplementation(async () => Response.json({ error: 'session_forbidden' }, { status: 403 }))
    const response = await start()
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: 'session_forbidden' })
    expect(mocks.setWsToken).not.toHaveBeenCalled()
    expect(mocks.finish).not.toHaveBeenCalled()
    const armed = await (mocks.agentFetch.mock.calls[0]![0] as Request).json()
    expect(armed).toMatchObject({ creatorKeyId: '7', capgoApikey: 'k' })
  })

  it('issues no output stream token when the reused session cannot confirm its owner', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.agentFetch.mockImplementation(async () => new Response('down', { status: 500 }))
    const response = await start()
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: 'terminal_unavailable' })
    expect(mocks.setWsToken).not.toHaveBeenCalled()
  })

  it('keeps 500 ws_token_failed for a database failure', async () => {
    mocks.setWsToken.mockRejectedValueOnce(new Error('db down'))
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const response = await start()
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: 'ws_token_failed' })
    log.mockRestore()
  })
})

describe('terminal tool calls', () => {
  it('accepts the three tools and rejects oversized writes', () => {
    expect(parseTerminalToolCall({ tool: 'write_file', arguments: { path: 'a', content: 'x' } }).ok).toBe(true)
    expect(parseTerminalToolCall({ tool: 'write_file', arguments: { path: 'a', content: 'x'.repeat(1024 * 1024 + 1) } }).ok).toBe(false)
    expect(parseTerminalToolCall({ tool: 'run_command', arguments: {} }).ok).toBe(false)
  })

  it('enforces exact UTF-8 byte boundaries for write_file across ASCII, multibyte, emoji, and unpaired surrogates', () => {
    const limit = TERMINAL_WRITE_FILE_MAX_BYTES
    const write = (content: string) => parseTerminalToolCall({ tool: 'write_file', arguments: { path: 'src/file.txt', content } })

    // ASCII exact boundary (fast-accept, exact-check, fast-reject)
    expect(write('a'.repeat(Math.floor(limit / 3))).ok).toBe(true)
    expect(write('a'.repeat(limit)).ok).toBe(true)
    const asciiOver = write('a'.repeat(limit + 1))
    expect(asciiOver).toEqual({ ok: false, message: 'arguments.content: content_too_large' })

    // 2-byte UTF-8 ('é') exact boundary
    expect(write('é'.repeat(limit / 2)).ok).toBe(true)
    expect(write(`${'é'.repeat(limit / 2)}a`)).toEqual({ ok: false, message: 'arguments.content: content_too_large' })

    // 3-byte UTF-8 ('€') around limit / 3 fast-accept threshold (1048576 = 349525 * 3 + 1)
    const maxThreeByte = Math.floor(limit / 3)
    expect(write('€'.repeat(maxThreeByte)).ok).toBe(true)
    expect(write(`${'€'.repeat(maxThreeByte)}a`).ok).toBe(true)
    expect(write(`${'€'.repeat(maxThreeByte)}ab`)).toEqual({ ok: false, message: 'arguments.content: content_too_large' })
    expect(write('€'.repeat(maxThreeByte + 1))).toEqual({ ok: false, message: 'arguments.content: content_too_large' })

    // 4-byte UTF-8 emoji ('😀', 2 UTF-16 code units -> 4 UTF-8 bytes)
    expect(write('😀'.repeat(limit / 4)).ok).toBe(true)
    expect(write(`${'😀'.repeat(limit / 4)}a`)).toEqual({ ok: false, message: 'arguments.content: content_too_large' })
    expect(write('😀'.repeat(limit / 4 + 1))).toEqual({ ok: false, message: 'arguments.content: content_too_large' })

    // Unpaired surrogates (each encodes to U+FFFD = 3 UTF-8 bytes)
    expect(write(`${'\uD800'.repeat(maxThreeByte)}a`).ok).toBe(true)
    expect(write('\uD800'.repeat(maxThreeByte + 1))).toEqual({ ok: false, message: 'arguments.content: content_too_large' })
    expect(write(`${'\uDC00'.repeat(maxThreeByte)}a`).ok).toBe(true)
    expect(write(`${'\uDC00'.repeat(maxThreeByte)}ab`)).toEqual({ ok: false, message: 'arguments.content: content_too_large' })
  })

  it('maps sandbox file errors to 400 and hides unknown failures', async () => {
    const sandboxError = (code: string) => Object.assign(new Error(`${code}: /workspace/project/secret-path`), { name: 'SandboxFileError', code, operation: 'readFile', path: '/x', detail: 'raw' })
    const missing = terminalToolErrorResponse(sandboxError('ENOENT'))
    expect(missing.status).toBe(400)
    expect(await missing.json()).toEqual({ error: 'file_error', code: 'ENOENT', message: 'The file or folder does not exist.' })
    const odd = terminalToolErrorResponse(sandboxError('EWEIRD'))
    expect(await odd.json()).toEqual({ error: 'file_error', code: 'UNKNOWN', message: 'The file operation failed.' })
    const plain = terminalToolErrorResponse(new Error('ENOENT: no such file or directory'))
    expect(plain.status).toBe(500)
    const unknown = terminalToolErrorResponse(new Error('secret internal detail'))
    expect(unknown.status).toBe(500)
    expect(await unknown.json()).toEqual({ error: 'terminal_tool_failed' })
  })
})

describe('public end route', () => {
  const end = async () => {
    const { default: worker } = await import('../cloudflare_workers/terminal/index.ts')
    return worker.fetch(
      new Request('https://terminal.capgo.app/terminal/sessions/end', {
        method: 'POST',
        headers: { 'capgkey': 'k', 'content-type': 'application/json' },
        body: JSON.stringify({ session_key: `${ORG}:com.example.app:${SESSION}` }),
      }),
      env as never,
      { waitUntil: () => {}, passThroughOnException: () => {} } as never,
    )
  }

  beforeEach(() => {
    mocks.validateKey.mockResolvedValue({ apikeyId: 7, userId: 'u', rbacId: 'r' })
  })

  it('answers a repeated stop of an evicted ended session like a warm one', async () => {
    mocks.getAgentByName.mockRejectedValueOnce(new Error('session_ended'))
    const response = await end()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ status: 'ok' })
  })

  it('sends the stopping key so the session can refuse any key but its creator', async () => {
    mocks.agentFetch.mockResolvedValueOnce(Response.json({ error: 'session_forbidden' }, { status: 403 }))
    const response = await end()
    expect(response.status).toBe(403)
    expect(await (mocks.agentFetch.mock.calls[0]![0] as Request).json()).toEqual({ caller_key_id: '7' })
  })

  it('keeps other startup failures as errors', async () => {
    mocks.getAgentByName.mockRejectedValueOnce(new Error('do unavailable'))
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const response = await end()
    expect(response.status).toBe(500)
    log.mockRestore()
  })
})

describe('session key spelling', () => {
  it('builds the session key from the lowercase org UUID on start', async () => {
    mocks.validateKey.mockResolvedValue({ apikeyId: 7, userId: 'u', rbacId: 'r' })
    mocks.reserve.mockResolvedValue({ ok: true, created: false, reused: true, startedAtMs: 1_000 })
    mocks.setWsToken.mockResolvedValueOnce(true)
    const { default: worker } = await import('../cloudflare_workers/terminal/index.ts')
    const response = await worker.fetch(
      new Request('https://terminal.capgo.app/terminal/sessions', {
        method: 'POST',
        headers: { 'capgkey': 'k', 'content-type': 'application/json' },
        body: JSON.stringify({ org_id: ORG.toUpperCase(), app_id: 'com.example.app', session_id: 's1' }),
      }),
      env as never,
      { waitUntil: () => {}, passThroughOnException: () => {} } as never,
    )
    expect(response.status).toBe(200)
    expect(mocks.validateKey.mock.calls[0]?.[2]).toBe(ORG)
    expect(mocks.reserve.mock.calls[0]?.[1]).toMatchObject({ sessionKey: `${ORG}:com.example.app:s1`, orgId: ORG })
  })
})

describe('standalone MCP route methods', () => {
  const mcpUrl = `https://terminal.capgo.app/terminal/mcp?session_key=${encodeURIComponent(`${ORG}:com.example.app:${SESSION}`)}`
  const mcpFetch = async (method: string) => {
    const { default: worker } = await import('../cloudflare_workers/terminal/index.ts')
    return worker.fetch(new Request(mcpUrl, { method, headers: { capgkey: 'k' } }), env as never, { waitUntil: () => {}, passThroughOnException: () => {} } as never)
  }

  it.each(['PUT', 'PATCH'])('refuses %s with 405 before authenticating or reserving', async (method) => {
    const response = await mcpFetch(method)
    expect(response.status).toBe(405)
    expect(response.headers.get('allow')).toContain('POST')
    expect(mocks.validateKey).not.toHaveBeenCalled()
    expect(mocks.reserve).not.toHaveBeenCalled()
  })

  it('answers DELETE for a session that is not active with 404 and never reserves one', async () => {
    mocks.validateKey.mockResolvedValue({ apikeyId: 7 })
    mocks.startedAt.mockResolvedValueOnce(null)
    const response = await mcpFetch('DELETE')
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ error: 'session_not_found' })
    expect(mocks.reserve).not.toHaveBeenCalled()
  })

  it('refuses DELETE from a key that did not create the session, before forwarding it', async () => {
    mocks.validateKey.mockResolvedValue({ apikeyId: 7 })
    mocks.startedAt.mockResolvedValueOnce({ startedAtMs: 1_000, maxDurationMinutes: 30 })
    mocks.agentFetch.mockResolvedValueOnce(Response.json({ error: 'session_forbidden' }, { status: 403 }))
    const response = await mcpFetch('DELETE')
    expect(response.status).toBe(403)
    expect(new URL((mocks.agentFetch.mock.calls[0]![0] as Request).url).pathname).toBe('/terminal/owner')
    expect(mocks.mcpActive).not.toHaveBeenCalled()
  })

  const initBody = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } } })
  const mcpRequest = async (method: 'POST' | 'GET', body?: string, extraHeaders?: Record<string, string>) => {
    const { default: worker } = await import('../cloudflare_workers/terminal/index.ts')
    const headers: Record<string, string> = method === 'POST'
      ? { 'capgkey': 'k', 'accept': 'application/json, text/event-stream', 'content-type': 'application/json' }
      : { capgkey: 'k', accept: 'text/event-stream' }
    return worker.fetch(new Request(mcpUrl, { method, body, headers: { ...headers, ...extraHeaders } }), env as never, { waitUntil: () => {}, passThroughOnException: () => {} } as never)
  }
  const mcpPost = () => mcpRequest('POST', initBody)

  it('rejects a foreign origin before authorization and reservation', async () => {
    const response = await mcpRequest('POST', initBody, { origin: 'https://other.example' })
    expect(response.status).toBe(403)
    expect(mocks.validateKey).not.toHaveBeenCalled()
    expect(mocks.reserve).not.toHaveBeenCalled()
  })

  it('rejects a mismatched stream ID before forwarding', async () => {
    mocks.validateKey.mockResolvedValue({ apikeyId: 7 })
    const response = await mcpRequest('GET', undefined, { 'mcp-session-id': 'wrong-session' })
    expect(response.status).toBe(404)
    expect(mocks.mcpActive).not.toHaveBeenCalled()
  })

  it('rejects combined oversized headers and body before reservation', async () => {
    mocks.validateKey.mockResolvedValue({ apikeyId: 7 })
    const response = await mcpRequest('POST', initBody.padEnd(60 * 1024), { 'x-metadata': 'a'.repeat(50 * 1024) })
    expect(response.status).toBe(413)
    expect(mocks.reserve).not.toHaveBeenCalled()
  })

  it('reports an ended object when the cached session still appears active', async () => {
    mocks.validateKey.mockResolvedValue({ apikeyId: 7 })
    mocks.startedAt.mockResolvedValue({ startedAtMs: 9000, maxDurationMinutes: 30 })
    mocks.mcpActive.mockRejectedValueOnce(new Error('session_ended'))
    expect((await mcpRequest('GET')).status).toBe(404)
  })

  it('routes a newly reserved session on the reservation result, without a cached status read', async () => {
    mocks.validateKey.mockResolvedValue({ apikeyId: 7 })
    mocks.reserve.mockResolvedValue({ ok: true, created: true, startedAtMs: 5_000 })
    // A cached read would answer "no session" for a key reserved a moment ago.
    mocks.startedAt.mockResolvedValue(null)
    mocks.mcpActive.mockResolvedValueOnce(new Response('ok', { status: 200 }))
    const response = await mcpPost()
    expect(response.status).toBe(200)
    expect(mocks.startedAt).not.toHaveBeenCalled()
    expect(mocks.mcpActive.mock.calls[0]?.[2]).toMatchObject({ sessionKey: `${ORG}:com.example.app:${SESSION}`, startedAtMs: 5_000 })
    expect(mocks.finish).not.toHaveBeenCalled()
  })

  it('lets the reserving key record itself when it retries an initialize whose arm was lost', async () => {
    mocks.validateKey.mockResolvedValue({ apikeyId: 7 })
    mocks.reserve.mockResolvedValue({ ok: true, created: false, reused: true, startedAtMs: 5_000, reservedKeyId: '7' })
    mocks.mcpActive.mockResolvedValueOnce(new Response('ok', { status: 200 }))
    const response = await mcpPost()
    expect(response.status).toBe(200)
    const armed = await (mocks.agentFetch.mock.calls[0]![0] as Request).json()
    expect(armed).toMatchObject({ creatorKeyId: '7', capgoApikey: 'k' })
    expect(armed).not.toHaveProperty('reuse')
    expect(mocks.finish).not.toHaveBeenCalled()
  })

  it('does not arm a reused initialize from another key; its tool calls stay refused', async () => {
    mocks.validateKey.mockResolvedValue({ apikeyId: 9 })
    mocks.reserve.mockResolvedValue({ ok: true, created: false, reused: true, startedAtMs: 5_000, reservedKeyId: '7' })
    mocks.mcpActive.mockResolvedValueOnce(new Response('ok', { status: 200 }))
    await mcpPost()
    expect(mocks.agentFetch).not.toHaveBeenCalled()
  })

  it.each([
    ['a non-initialize POST', () => mcpRequest('POST', JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }))],
    ['a GET stream', () => mcpRequest('GET')],
  ])('answers %s for an unknown session with 404, never reserving or ending one', async (_name, send) => {
    mocks.validateKey.mockResolvedValue({ apikeyId: 7 })
    mocks.startedAt.mockResolvedValue(null)
    const response = await send()
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ error: 'session_not_found' })
    expect(mocks.reserve).not.toHaveBeenCalled()
    expect(mocks.finish).not.toHaveBeenCalled()
    expect(mocks.mcpActive).not.toHaveBeenCalled()
  })

  it('routes a non-initialize POST for a live session without reserving', async () => {
    mocks.validateKey.mockResolvedValue({ apikeyId: 7 })
    mocks.startedAt.mockResolvedValue({ startedAtMs: 9_000, maxDurationMinutes: 30 })
    mocks.mcpActive.mockResolvedValueOnce(new Response('ok', { status: 200 }))
    const response = await mcpRequest('POST', JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }))
    expect(response.status).toBe(200)
    expect(mocks.reserve).not.toHaveBeenCalled()
    // The reserved length goes with the start time, in case this request wakes the object first.
    expect(mocks.mcpActive.mock.calls[0]?.[2]).toMatchObject({ startedAtMs: 9_000, maxDurationMinutes: 30 })
  })

  it('releases a session this request created when the MCP layer refuses the request', async () => {
    mocks.validateKey.mockResolvedValue({ apikeyId: 7 })
    mocks.reserve.mockResolvedValue({ ok: true, created: true, startedAtMs: 5_000 })
    mocks.mcpActive.mockResolvedValueOnce(Response.json({ error: 'bad' }, { status: 400 }))
    const response = await mcpPost()
    expect(response.status).toBe(400)
    expect(mocks.finish).toHaveBeenCalledWith(env.HYPERDRIVE_CAPGO_DIRECT_EU, `${ORG}:com.example.app:${SESSION}`, 'ws_token_failed')
  })

  it('keeps a reused session when the MCP layer refuses one request', async () => {
    mocks.validateKey.mockResolvedValue({ apikeyId: 7 })
    mocks.reserve.mockResolvedValue({ ok: true, reused: true, created: false, startedAtMs: 5_000 })
    mocks.mcpActive.mockResolvedValueOnce(Response.json({ error: 'bad' }, { status: 400 }))
    expect((await mcpPost()).status).toBe(400)
    expect(mocks.finish).not.toHaveBeenCalled()
  })
})
