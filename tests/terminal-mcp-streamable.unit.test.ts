import type { ExecutionContext } from '@cloudflare/workers-types'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

beforeAll(() => {
  if (typeof globalThis.URLPattern === 'undefined') {
    globalThis.URLPattern = class URLPattern {
      #pathname: string
      constructor(init: { pathname?: string }) {
        this.#pathname = init.pathname ?? '/*'
      }

      test(url: URL) {
        if (this.#pathname === '/*')
          return true
        return url.pathname === this.#pathname
      }
    } as unknown as typeof URLPattern
  }
})

vi.mock('@cloudflare/sandbox', () => ({
  Files: class {},
}))
import { buildSessionKey } from '../cloudflare_workers/terminal/lib/security.ts'

const noopExecutionContext = {
  waitUntil: () => {},
  passThroughOnException: () => {},
} as unknown as ExecutionContext

const getAgentByNameMock = vi.fn()

vi.mock('../cloudflare_workers/terminal/lib/agent_routing.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../cloudflare_workers/terminal/lib/agent_routing.ts')>()
  return {
    ...actual,
    getAgentByName: (...args: unknown[]) => getAgentByNameMock(...args),
  }
})

/**
 * A WebSocket pair like the runtime's: messages sent before the client registers its
 * message listener are queued and delivered once it does, instead of being dropped.
 */
function mockBridgeWebSocket() {
  const listeners: Record<string, Array<(event: { data: string }) => void>> = {}
  const pending: string[] = []
  const deliver = (data: string) => {
    for (const fn of listeners.message ?? [])
      fn({ data })
  }
  const client = {
    accept: vi.fn(),
    addEventListener: vi.fn((name: string, fn: (event: { data: string }) => void) => {
      listeners[name] = listeners[name] ?? []
      listeners[name].push(fn)
      if (name === 'message')
        queueMicrotask(() => pending.splice(0).forEach(deliver))
    }),
    send: vi.fn(),
    close: vi.fn(),
  }
  const server = {
    accept: vi.fn(),
    send: vi.fn((data: string) => {
      if (listeners.message?.length)
        deliver(data)
      else
        pending.push(data)
    }),
    close: vi.fn(),
  }
  return { client, server }
}

function makeAgent(stubs?: { initialized?: boolean }) {
  const { client, server } = mockBridgeWebSocket()
  return {
    __unsafe_ensureInitialized: vi.fn(async () => {}),
    getInitializeRequest: vi.fn(async () => stubs?.initialized ? { method: 'initialize' } : null),
    setInitializeRequest: vi.fn(async () => {}),
    fetch: vi.fn(async () => {
      queueMicrotask(() => {
        server.send(JSON.stringify({
          type: 'cf_mcp_agent_event',
          event: 'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-11-25","capabilities":{},"serverInfo":{"name":"test","version":"0"}}}\n\n',
          close: true,
        }))
      })
      return { webSocket: client } as unknown as Response
    }),
  }
}

async function mockStreamableNamespace(agent: ReturnType<typeof makeAgent>, sessionKey: string) {
  const { terminalMcpSessionHeaderId } = await import('../cloudflare_workers/terminal/lib/security.ts')
  const headerId = await terminalMcpSessionHeaderId(sessionKey)
  const ns = {
    newUniqueId: () => ({ toString: () => headerId }),
    idFromName: (name: string) => ({ toString: () => name }),
    get: () => agent,
    jurisdiction: () => ns,
  }
  return ns
}

function mcpHeaders(sessionId?: string): HeadersInit {
  const headers: Record<string, string> = {
    accept: 'application/json, text/event-stream',
    'content-type': 'application/json',
  }
  if (sessionId)
    headers['mcp-session-id'] = sessionId
  return headers
}

describe('terminal mcp streamable http', () => {
  afterEach(() => {
    vi.clearAllMocks()
    vi.resetModules()
  })

  it('handleTerminalMcpRequest initializes without a client mcp-session-id header', async () => {
    const agent = makeAgent()
    const sessionKey = buildSessionKey('00000000-0000-4000-8000-000000000001', 'com.test.app', 'sess')
    const terminalNs = await mockStreamableNamespace(agent, sessionKey)
    const { handleTerminalMcpRequest } = await import('../cloudflare_workers/terminal/lib/mcp_serve.ts')
    const response = await handleTerminalMcpRequest(
      new Request('https://api.capgo.app/terminal/mcp', {
        method: 'POST',
        headers: mcpHeaders(),
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-11-25',
            capabilities: {},
            clientInfo: { name: 'vitest', version: '1' },
          },
        }),
      }),
      { TERMINAL_SESSION: terminalNs as never, HYPERDRIVE_CAPGO_DIRECT_EU: { connectionString: 'x' } },
      {
        sessionKey,
        orgId: '00000000-0000-4000-8000-000000000001',
        appId: 'com.test.app',
      },
      noopExecutionContext,
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('mcp-session-id')).toMatch(/^[a-f0-9]{64}$/)
    // The SSE stream carries the initialize result and then ends.
    const body = await response.text()
    expect(body).toContain('"result":{"protocolVersion":"2025-11-25"')
  })

  it('sends the Durable Object the key validated for this request, never a client copy', async () => {
    const agent = makeAgent()
    const sessionKey = buildSessionKey('00000000-0000-4000-8000-000000000001', 'com.test.app', 'sess')
    const terminalNs = await mockStreamableNamespace(agent, sessionKey)
    const { handleTerminalMcpRequest } = await import('../cloudflare_workers/terminal/lib/mcp_serve.ts')
    await handleTerminalMcpRequest(
      new Request('https://api.capgo.app/terminal/mcp', {
        method: 'POST',
        headers: { ...mcpHeaders(), 'x-capgo-terminal-caller-key': '99' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'vitest', version: '1' } } }),
      }),
      { TERMINAL_SESSION: terminalNs as never, HYPERDRIVE_CAPGO_DIRECT_EU: { connectionString: 'x' } },
      { sessionKey, orgId: '00000000-0000-4000-8000-000000000001', appId: 'com.test.app', callerKeyId: '42' },
      noopExecutionContext,
    )
    const forwarded = (agent.fetch.mock.calls as unknown as [Request][])[0]![0]
    expect(forwarded.headers.get('x-capgo-terminal-caller-key')).toBe('42')
  })
})
