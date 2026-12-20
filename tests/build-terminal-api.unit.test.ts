/**
 * Public API /build/terminal handlers (also used by the hosted MCP terminal tools): they check
 * app.build_native, derive the org from the app and call the terminal worker's TerminalInternal
 * service binding.
 */
import { HTTPException } from 'hono/http-exception'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  ensureBuildPermission: vi.fn(),
  getBuildOwnerOrg: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/public/build/request.ts', () => ({
  ensureBuildPermission: mocks.ensureBuildPermission,
  getBuildOwnerOrg: mocks.getBuildOwnerOrg,
}))

const ORG = '11111111-1111-4111-8111-111111111111'
const SESSION = '22222222-2222-4222-8222-222222222222'
const principal = { kind: 'apikey', apikey: 'key' } as const

function fakeContext(terminal?: (url: string, init?: RequestInit) => Promise<Response>) {
  const sent: Array<{ url: string, body: Record<string, unknown> }> = []
  const binding = terminal
    ? {
        fetch: async (url: string, init?: RequestInit) => {
          sent.push({ url, body: JSON.parse(String(init?.body)) })
          return terminal(url, init)
        },
      }
    : undefined
  const c = {
    env: binding ? { TERMINAL: binding } : {},
    get: (key: string) => key === 'apikey' ? { id: 9 } : 'request-id',
    json: (value: unknown, status = 200) => Response.json(value, { status }),
  }
  return { c: c as never, sent }
}

async function api() {
  return import('../supabase/functions/_backend/public/build/terminal.ts')
}

async function expectHttpError(promise: Promise<unknown>, status: number, code: string) {
  const error = await promise.then(() => null, (e: unknown) => e)
  expect(error).toBeInstanceOf(HTTPException)
  expect((error as HTTPException).status).toBe(status)
  expect(JSON.stringify((error as HTTPException).cause)).toContain(code)
  return error as HTTPException
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.ensureBuildPermission.mockResolvedValue(undefined)
  mocks.getBuildOwnerOrg.mockResolvedValue(ORG)
})

describe('/build/terminal', () => {
  it('starts a session for the app owner org after the build permission check', async () => {
    const { startTerminal } = await api()
    const { c, sent } = fakeContext(async () => Response.json({ session_id: 'ignored', status: 'active', expires_at: 'x' }))
    const response = await startTerminal(c, { app_id: 'com.example.app' }, 'user-1', 7, principal)
    expect(mocks.ensureBuildPermission).toHaveBeenCalledWith(c, 'com.example.app', 'user-1')
    expect(sent[0]?.url).toBe('https://terminal.capgo.internal/internal/sessions')
    // The caller's own key and user go to the session, so the sandbox CLI acts as this caller.
    expect(sent[0]?.body).toMatchObject({ org_id: ORG, app_id: 'com.example.app', apikey_id: 7, capgo_apikey: principal.apikey })
    const sessionId = sent[0]?.body.session_id
    expect(sessionId).toMatch(/^[0-9a-f-]{36}$/)
    const json = await response.json() as { data: Record<string, unknown> }
    expect(json.data).toMatchObject({ session_id: sessionId, app_id: 'com.example.app', status: 'active', workspace: '/workspace/project' })
  })

  it('does not call the terminal when the build permission check fails', async () => {
    const { startTerminal } = await api()
    mocks.ensureBuildPermission.mockRejectedValue(new HTTPException(401))
    const { c, sent } = fakeContext(async () => Response.json({}))
    await expect(startTerminal(c, { app_id: 'a' }, 'u', 1, principal)).rejects.toBeInstanceOf(HTTPException)
    expect(sent).toHaveLength(0)
  })

  it('explains a terminal that is not enabled for the org', async () => {
    const { startTerminal } = await api()
    const { c } = fakeContext(async () => Response.json({ error: 'terminal_not_entitled' }, { status: 403 }))
    await expectHttpError(startTerminal(c, { app_id: 'a' }, 'u', 1, principal), 403, 'terminal_not_entitled')
  })

  it('returns 503 when the terminal binding is missing', async () => {
    const { startTerminal } = await api()
    const { c } = fakeContext()
    const error = await expectHttpError(startTerminal(c, { app_id: 'a' }, 'u', 1, principal), 503, 'terminal_unavailable')
    expect(JSON.stringify(error.cause)).toContain('The cloud terminal is not available in this environment.')
  })

  it('runs a command in the session of the caller app org', async () => {
    const { runTerminalTool } = await api()
    const { c, sent } = fakeContext(async () => Response.json({ exitCode: 0, stdout: 'v24\n', truncated: false }))
    const response = await runTerminalTool(c, 'run_command', SESSION, { app_id: 'a', command: 'node -v' }, 'u', principal)
    expect(sent[0]).toEqual({
      url: 'https://terminal.capgo.internal/internal/tool',
      body: { org_id: ORG, app_id: 'a', session_id: SESSION, apikey_id: 9, tool: 'run_command', arguments: { command: 'node -v' } },
    })
    expect(await response.json()).toEqual({ data: { session_id: SESSION, tool: 'run_command', exitCode: 0, stdout: 'v24\n', truncated: false } })
  })

  it('validates tool input before calling the terminal', async () => {
    const { runTerminalTool } = await api()
    const { c, sent } = fakeContext(async () => Response.json({}))
    await expect(runTerminalTool(c, 'run_command', 'not-a-uuid', { app_id: 'a', command: 'ls' }, 'u', principal)).rejects.toThrow()
    await expect(runTerminalTool(c, 'write_file', SESSION, { app_id: 'a', path: 'x' }, 'u', principal)).rejects.toThrow()
    await expect(runTerminalTool(c, 'read_file', SESSION, { app_id: 'a' }, 'u', principal)).rejects.toThrow()
    expect(sent).toHaveLength(0)
  })

  it('refuses file content over 1 MiB of UTF-8 before calling the terminal', async () => {
    const { runTerminalTool } = await api()
    const { c, sent } = fakeContext(async () => Response.json({}))
    // 524,289 two-byte characters: under 1 MiB in UTF-16 length, over 1 MiB in UTF-8.
    const content = 'é'.repeat(512 * 1024 + 1)
    await expectHttpError(runTerminalTool(c, 'write_file', SESSION, { app_id: 'a', path: 'x', content }, 'u', principal), 413, 'body_too_large')
    expect(sent).toHaveLength(0)
  })

  it('reports an ended session as 410 on a tool call and as success on stop', async () => {
    const { runTerminalTool, stopTerminal } = await api()
    const { c } = fakeContext(async () => Response.json({ error: 'session_ended' }, { status: 410 }))
    await expectHttpError(runTerminalTool(c, 'read_file', SESSION, { app_id: 'a', path: 'x' }, 'u', principal), 410, 'session_ended')
    const stopped = await stopTerminal(c, SESSION, { app_id: 'a' }, 'u', principal)
    expect(await stopped.json()).toEqual({ data: { session_id: SESSION, status: 'ended' } })
  })

  it.each(['{', 'null', '[]', '{}'])('rejects an unreadable terminal result %s', async (body) => {
    const { runTerminalTool } = await api()
    const { c } = fakeContext(async () => new Response(body))
    await expectHttpError(runTerminalTool(c, 'run_command', SESSION, { app_id: 'a', command: 'pwd' }, 'u', principal), 502, 'terminal_failed')
  })

  it('hides unexpected terminal failures behind a 502', async () => {
    const { runTerminalTool } = await api()
    const { c } = fakeContext(async () => Response.json({ error: 'internal_error' }, { status: 500 }))
    await expectHttpError(runTerminalTool(c, 'read_file', SESSION, { app_id: 'a', path: 'x' }, 'u', principal), 502, 'terminal_failed')
  })
})

describe('/build/terminal routes', () => {
  it('reject an oversized body with 413 before authentication', async () => {
    const { app } = await import('../supabase/functions/_backend/public/build/index.ts')
    const { TERMINAL_REQUEST_MAX_BYTES } = await api()
    const body = JSON.stringify({ app_id: 'a', path: 'x', content: 'x'.repeat(TERMINAL_REQUEST_MAX_BYTES) })
    const response = await app.request(`/terminal/${SESSION}/write`, {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/json', 'content-length': String(body.length) },
    })
    expect(response.status).toBe(413)
    expect(await response.text()).toContain('limited to 1 MiB')
  })
})
