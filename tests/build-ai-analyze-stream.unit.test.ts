// tests/build-ai-analyze-stream.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { aiAnalyzeStreamBuild } from '../backend/functions/_backend/public/build/ai_analyze_stream'
import { postAnalyzeStreamRequest } from '../cli/src/ai/analyze.ts'
import { mockPgClient } from './support/reylo-mock-client.ts'

vi.mock('../cli/src/utils.ts', () => ({ resolveCapgoPublicApiHost: vi.fn() }))

const { mockRlsQuery, mockAdminQuery, mockCheckPermission, mockGetEnv, mockSendEventToTracking } = vi.hoisted(() => ({
  mockRlsQuery: vi.fn(),
  mockAdminQuery: vi.fn(),
  mockCheckPermission: vi.fn(),
  mockGetEnv: vi.fn(),
  mockSendEventToTracking: vi.fn(),
}))

vi.mock('../backend/functions/_backend/utils/pg_rls.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../backend/functions/_backend/utils/pg_rls.ts')>()
  return {
    ...actual,
    withRlsContext: async (_c: unknown, _principal: unknown, run: (client: unknown) => unknown) => run(mockPgClient(mockRlsQuery)),
  }
})
vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({
  getPgClient: async () => mockPgClient(mockAdminQuery),
  closeClient: () => {},
}))
vi.mock('../backend/functions/_backend/utils/rbac.ts', () => ({ checkPermission: mockCheckPermission }))
vi.mock('../backend/functions/_backend/utils/utils.ts', () => ({ getEnv: mockGetEnv }))
vi.mock('../backend/functions/_backend/utils/tracking.ts', () => ({ sendEventToTracking: mockSendEventToTracking }))

const jobId = 'job-abc'
const appId = 'com.test.ai.stream'
const orgId = 'org-test-1'
const apikey = { key: 'apikey-test', user_id: 'user-1' } as any

// waitUntil-captured promises so tests can await background work deterministically.
let waitUntilPromises: Promise<unknown>[]

function createContext() {
  waitUntilPromises = []
  return {
    req: { raw: new Request('http://localhost/build/ai_analyze_stream', { method: 'POST' }) },
    get: vi.fn().mockImplementation((key: string) => key === 'requestId' ? 'req-test' : undefined),
    json: vi.fn().mockImplementation((data: unknown, status: number) =>
      new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })),
    executionCtx: { waitUntil: (p: Promise<unknown>) => { waitUntilPromises.push(p) } },
  } as any
}

interface MockDbOpts {
  row?: { app_id: string, status: string, owner_org: string } | null
  claimRows?: Array<{ builder_job_id: string }>
}

// Wires the API-key RLS SELECT and the admin claim/refund UPDATE.
// Claim: SET ai_analyzed = true ... AND ai_analyzed = false. Refund: SET ai_analyzed = false.
function mockDb(opts: MockDbOpts = {}) {
  const row = opts.row === undefined ? { app_id: appId, status: 'failed', owner_org: orgId } : opts.row
  mockRlsQuery.mockResolvedValue({ rows: row ? [row] : [] })

  const claimRows = opts.claimRows ?? [{ builder_job_id: jobId }]
  const updateCalls: Array<Record<string, unknown>> = []
  const adminUpdate = mockAdminQuery.mockImplementation(async (text: string) => {
    const value = text.includes('SET ai_analyzed = true')
    updateCalls.push({ ai_analyzed: value })
    if (value)
      expect(text).toContain('AND ai_analyzed = false')
    const rows = value ? claimRows : [{ builder_job_id: jobId }]
    return { rows, rowCount: rows.length }
  })
  return { adminUpdate, updateCalls }
}

function sseBody(frames: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream({
    start(controller) {
      for (const f of frames) controller.enqueue(encoder.encode(f))
      controller.close()
    },
  })
}

async function readAll(res: Response): Promise<string> {
  return new TextDecoder().decode(new Uint8Array(await res.arrayBuffer()))
}

function resultEvents() {
  return mockSendEventToTracking.mock.calls
    .filter(([, p]) => p.event === 'AI Build Analysis Result')
    .map(([, p]) => p.tags.result)
}

beforeEach(() => {
  vi.restoreAllMocks()
  mockRlsQuery.mockReset()
  mockAdminQuery.mockReset()
  mockCheckPermission.mockReset()
  mockGetEnv.mockReset()
  mockSendEventToTracking.mockReset()
  mockSendEventToTracking.mockResolvedValue(undefined)
  mockCheckPermission.mockResolvedValue(true)
  mockGetEnv.mockImplementation((_: unknown, key: string) =>
    key === 'BUILDER_URL' ? 'https://builder.test' : key === 'BUILDER_API_KEY' ? 'builder-key' : '')
  globalThis.fetch = vi.fn()
})

describe('aiAnalyzeStreamBuild', () => {
  it('claims the flag BEFORE calling the builder, with the conditional ai_analyzed=false guard', async () => {
    const { adminUpdate } = mockDb()
    const order: string[] = []
    adminUpdate.mockImplementationOnce(async (text: string, params: unknown[]) => {
      order.push('claim')
      expect(text).toContain('SET ai_analyzed = true')
      expect(text).toContain('AND ai_analyzed = false')
      expect(params).toEqual([jobId, appId])
      return { rows: [{ builder_job_id: jobId }], rowCount: 1 }
    })
    ;(globalThis.fetch as any).mockImplementation(() => {
      order.push('fetch')
      return Promise.resolve(new Response(sseBody(['event: chunk\ndata: {"text":"x"}\n\n', 'event: done\ndata: {"durationMs":1}\n\n']),
        { status: 200, headers: { 'content-type': 'text/event-stream' } }))
    })
    const res = await aiAnalyzeStreamBuild(createContext(), jobId, appId, apikey, 'logs')
    expect(order).toEqual(['claim', 'fetch'])
    expect(res.status).toBe(200)
    await readAll(res)
    await Promise.all(waitUntilPromises)
  })

  it('returns 409 when the claim affects 0 rows, and never calls the builder', async () => {
    mockDb({ claimRows: [] })
    await expect(aiAnalyzeStreamBuild(createContext(), jobId, appId, apikey, 'logs'))
      .rejects.toMatchObject({ status: 409 })
    expect(globalThis.fetch).not.toHaveBeenCalled()
    expect(resultEvents()).toContain('already_analyzed')
  })

  it('pipes the builder SSE through verbatim and emits success telemetry', async () => {
    mockDb()
    ;(globalThis.fetch as any).mockResolvedValue(new Response(
      sseBody(['event: chunk\ndata: {"text":"hello"}\n\n', 'event: done\ndata: {"durationMs":5}\n\n']),
      { status: 200, headers: { 'content-type': 'text/event-stream' } },
    ))
    const res = await aiAnalyzeStreamBuild(createContext(), jobId, appId, apikey, 'logs')
    expect(res.headers.get('content-type')).toBe('text/event-stream')
    const body = await readAll(res)
    expect(body).toBe('event: chunk\ndata: {"text":"hello"}\n\nevent: done\ndata: {"durationMs":5}\n\n')
    await Promise.all(waitUntilPromises)
    expect(resultEvents()).toContain('success')
  })

  it.each(['before first byte', 'between chunks', 'during a blocked write'])('stops the builder on downstream cancellation %s', async (phase) => {
    vi.useFakeTimers()
    try {
      const { updateCalls } = mockDb()
      const log = vi.spyOn(console, 'error').mockImplementation(() => {})
      // This body ignores fetch abort and its cleanup fails. The locked reader
      // must still be cancelled and its pending read must not count as EOF.
      const cancel = vi.fn().mockRejectedValue(new Error('already disconnected'))
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          if (phase === 'during a blocked write')
            controller.enqueue(new TextEncoder().encode('event: done\ndata: {}\n\n'))
          if (phase === 'between chunks')
            controller.enqueue(new TextEncoder().encode('event: chunk\ndata: {"text":"event: done"}\n\nevent: done\ndata: {}\n'))
        },
        cancel,
      })
      vi.mocked(fetch).mockResolvedValue(new Response(body))
      const res = await aiAnalyzeStreamBuild(createContext(), jobId, appId, apikey, 'logs')
      const signal = vi.mocked(fetch).mock.calls[0][1]!.signal!
      const client = res.body!.getReader()
      if (phase === 'between chunks')
        expect((await client.read()).done).toBe(false)
      await vi.advanceTimersByTimeAsync(100)
      expect(signal.aborted).toBe(false)
      expect(resultEvents()).toEqual([])
      await client.cancel()
      await vi.advanceTimersByTimeAsync(0)
      expect(signal.aborted).toBe(true)
      expect(cancel).toHaveBeenCalledTimes(1)
      await Promise.all(waitUntilPromises)
      expect(log).not.toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(0)
      expect(updateCalls).toEqual([{ ai_analyzed: true }])
      expect(resultEvents()).toEqual(['mid_stream_error'])
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('keeps success when cancellation races builder EOF after the last frame', async () => {
    const { updateCalls } = mockDb()
    let upstream!: ReadableStreamDefaultController<Uint8Array>
    const frame = 'event: done\ndata: {}\n\n'
    vi.mocked(fetch).mockResolvedValue(new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        upstream = controller
        controller.enqueue(new TextEncoder().encode(frame))
      },
    })))
    const res = await aiAnalyzeStreamBuild(createContext(), jobId, appId, apikey, 'logs')
    const client = res.body!.getReader()
    expect(new TextDecoder().decode((await client.read()).value)).toBe(frame)
    const cancelled = client.cancel()
    upstream.close()
    await cancelled
    await Promise.all(waitUntilPromises)
    expect(resultEvents()).toEqual(['success'])
    expect(updateCalls).toEqual([{ ai_analyzed: true }])
  })

  it.each([
    ['event: done\r\ndata: {"durationMs":5}\r\n\r\n', 'success'],
    ['event: error\r\ndata: {"code":"ai_error"}\r\n\r\n', 'mid_stream_error'],
    ['unframed response', 'success'],
    ['event: error\ndata: {}\n', 'success'],
  ])('forwards split bytes verbatim at builder EOF and classifies %j', async (body, expected) => {
    const { updateCalls } = mockDb()
    vi.mocked(fetch).mockResolvedValue(new Response(sseBody([...body])))
    const res = await aiAnalyzeStreamBuild(createContext(), jobId, appId, apikey, 'logs')
    expect(await readAll(res)).toBe(body)
    await Promise.all(waitUntilPromises)
    expect(vi.mocked(fetch).mock.calls[0][1]!.signal!.aborted).toBe(false)
    expect(resultEvents()).toEqual([expected])
    expect(updateCalls).toEqual([{ ai_analyzed: true }])
  })

  it('recognizes a builder error coalesced with a large final chunk at EOF', async () => {
    const { updateCalls } = mockDb()
    // A truncated generation has partial text followed by the builder's fixed error.
    const text = '💡'.repeat(1024) + '\nevent: done\ndata: {}\n\n'
    const wire = `event: chunk\ndata: ${JSON.stringify({ text })}\n\nevent: error\ndata: {"code":"ai_error"}\n\n`
    vi.mocked(fetch).mockResolvedValue(new Response(sseBody([wire])))
    const res = await aiAnalyzeStreamBuild(createContext(), jobId, appId, apikey, 'logs')
    expect(await readAll(res)).toBe(wire)
    await Promise.all(waitUntilPromises)
    expect(resultEvents()).toEqual(['mid_stream_error'])
    expect(updateCalls).toEqual([{ ai_analyzed: true }])
  })

  it.each([
    ['split', 'done', 'event: done\r\ndata: {"durationMs":5}\r\n\r\n'],
    ['split', 'error', 'event: error\r\ndata: {"code":"ai_error"}\r\n\r\n'],
    // The buffered fallback emits both frames together. Exercise the widest
    // possible signed difference of two JavaScript Date timestamps.
    ['buffered', 'done', 'event: done\ndata: {"durationMs":-17280000000000000}\n\n'],
  ])('handles the real CLI cancelling after a %s %s frame before builder EOF', async (delivery, event, terminal) => {
    const { updateCalls } = mockDb()
    const cancel = vi.fn()
    const text = 'complete 💡'.repeat(100)
    const encoder = new TextEncoder()
    const chunk = `event: chunk\ndata: ${JSON.stringify({ text })}\n\n`
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        // Leave the stream open until the CLI cancels after the terminal frame.
        if (delivery === 'buffered') {
          controller.enqueue(encoder.encode(chunk + terminal))
          return
        }
        controller.enqueue(encoder.encode(chunk))
        for (const byte of encoder.encode(terminal))
          controller.enqueue(Uint8Array.of(byte))
      },
      cancel,
    })
    vi.mocked(fetch).mockResolvedValueOnce(new Response(body))
    const res = await aiAnalyzeStreamBuild(createContext(), jobId, appId, apikey, 'logs')
    const signal = vi.mocked(fetch).mock.calls[0][1]!.signal!
    vi.mocked(fetch).mockResolvedValueOnce(res)
    const result = await postAnalyzeStreamRequest({ apiHost: 'https://api.test', jobId, appId, apikey: apikey.key, logs: 'logs' })
    expect(result).toEqual(event === 'done'
      ? { kind: 'ok', analysis: text }
      : { kind: 'error', message: 'ai_error', partial: text })
    await Promise.all(waitUntilPromises)
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(signal.aborted).toBe(true)
    expect(resultEvents()).toEqual([event === 'done' ? 'success' : 'mid_stream_error'])
    expect(updateCalls).toEqual([{ ai_analyzed: true }])
  })

  it.each([false, true])('keeps the connected watchdog and in-band timeout (sent chunk: %s)', async (sentChunk) => {
    vi.useFakeTimers()
    try {
      const { updateCalls } = mockDb()
      const chunk = sentChunk ? 'data: hello\n\n' : ''
      vi.mocked(fetch).mockImplementation(async (_, init) => new Response(new ReadableStream({
        start(controller) {
          if (sentChunk)
            controller.enqueue(new TextEncoder().encode(chunk))
          init!.signal!.addEventListener('abort', () => controller.error(new Error('timeout')))
        },
      })))
      const res = await aiAnalyzeStreamBuild(createContext(), jobId, appId, apikey, 'logs')
      const text = readAll(res)
      const signal = vi.mocked(fetch).mock.calls[0][1]!.signal!
      await vi.advanceTimersByTimeAsync((sentChunk ? 30_000 : 90_000) - 1)
      expect(signal.aborted).toBe(false)
      expect(resultEvents()).toEqual([])
      await vi.advanceTimersByTimeAsync(1)
      expect(signal.aborted).toBe(true)
      expect(await text).toBe(`${chunk}event: error\ndata: {"code":"idle_timeout"}\n\n`)
      await Promise.all(waitUntilPromises)
      expect(vi.getTimerCount()).toBe(0)
      expect(updateCalls).toEqual([{ ai_analyzed: true }])
      expect(resultEvents()).toEqual(['mid_stream_error'])
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('keeps a backpressured stream intact and ignores cancellation after EOF', async () => {
    const { updateCalls } = mockDb()
    const frames = Array.from({ length: 1024 }, (_, i) => `data: ${i}\n\n`)
    vi.mocked(fetch).mockResolvedValue(new Response(sseBody(frames)))
    const res = await aiAnalyzeStreamBuild(createContext(), jobId, appId, apikey, 'logs')
    const client = res.body!.getReader()
    const signal = vi.mocked(fetch).mock.calls[0][1]!.signal!
    const decoder = new TextDecoder()
    for (const frame of frames)
      expect(decoder.decode((await client.read()).value)).toBe(frame)
    expect((await client.read()).done).toBe(true)
    await client.cancel()
    await Promise.all(waitUntilPromises)
    expect(signal.aborted).toBe(false)
    expect(updateCalls).toEqual([{ ai_analyzed: true }])
    expect(resultEvents()).toEqual(['success'])
  })

  it('refunds on connection failure (fetch throws non-abort) and reports 502', async () => {
    const { updateCalls } = mockDb()
    ;(globalThis.fetch as any).mockRejectedValue(new TypeError('fetch failed'))
    await expect(aiAnalyzeStreamBuild(createContext(), jobId, appId, apikey, 'logs'))
      .rejects.toMatchObject({})
    expect(updateCalls).toEqual([{ ai_analyzed: true }, { ai_analyzed: false }])
    expect(resultEvents()).toContain('refunded')
  })

  it('refunds when the builder answers non-200 with aiStarted: false', async () => {
    const { updateCalls } = mockDb()
    ;(globalThis.fetch as any).mockResolvedValue(new Response(
      JSON.stringify({ error: 'logs_too_big', aiStarted: false }), { status: 400 }))
    await expect(aiAnalyzeStreamBuild(createContext(), jobId, appId, apikey, 'logs')).rejects.toMatchObject({})
    expect(updateCalls).toEqual([{ ai_analyzed: true }, { ai_analyzed: false }])
    expect(resultEvents()).toContain('refunded')
  })

  it('does NOT refund when the builder answers non-200 with aiStarted: true', async () => {
    const { updateCalls } = mockDb()
    ;(globalThis.fetch as any).mockResolvedValue(new Response(
      JSON.stringify({ error: 'ai_error', aiStarted: true }), { status: 502 }))
    await expect(aiAnalyzeStreamBuild(createContext(), jobId, appId, apikey, 'logs')).rejects.toMatchObject({})
    expect(updateCalls).toEqual([{ ai_analyzed: true }])
    expect(resultEvents()).toContain('builder_error')
  })

  it('does NOT refund when the builder error body is malformed (fail closed)', async () => {
    const { updateCalls } = mockDb()
    ;(globalThis.fetch as any).mockResolvedValue(new Response('nonsense', { status: 500 }))
    await expect(aiAnalyzeStreamBuild(createContext(), jobId, appId, apikey, 'logs')).rejects.toMatchObject({})
    expect(updateCalls).toEqual([{ ai_analyzed: true }])
  })

  it('does NOT refund on abort/timeout fetch failures (fail closed)', async () => {
    const { updateCalls } = mockDb()
    const abortErr = new Error('aborted')
    abortErr.name = 'AbortError'
    ;(globalThis.fetch as any).mockRejectedValue(abortErr)
    await expect(aiAnalyzeStreamBuild(createContext(), jobId, appId, apikey, 'logs')).rejects.toMatchObject({})
    expect(updateCalls).toEqual([{ ai_analyzed: true }])
  })

  it.each(['event: chunk\ndata: {"text":"par"}\n\n', 'event: done\ndata: {}\n\n'])('keeps a real upstream failure after %j as an in-band error, no refund', async (frame) => {
    const { updateCalls } = mockDb()
    const encoder = new TextEncoder()
    const failing = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(frame))
      },
      // error() in start() would reset the queue and discard the chunk (WHATWG
      // streams spec) — erroring on the next pull delivers chunk-then-failure.
      pull(controller) {
        controller.error(new Error('upstream died'))
      },
    })
    ;(globalThis.fetch as any).mockResolvedValue(new Response(failing, { status: 200, headers: { 'content-type': 'text/event-stream' } }))
    const res = await aiAnalyzeStreamBuild(createContext(), jobId, appId, apikey, 'logs')
    const body = await readAll(res)
    expect(body).toBe(`${frame}event: error\ndata: {"code":"ai_error"}\n\n`)
    await Promise.all(waitUntilPromises)
    expect(updateCalls).toEqual([{ ai_analyzed: true }])
    expect(resultEvents()).toEqual(['mid_stream_error'])
  })

  it('rejects invalid_state without claiming when build is not failed', async () => {
    const { updateCalls } = mockDb({ row: { app_id: appId, status: 'running', owner_org: orgId } })
    await expect(aiAnalyzeStreamBuild(createContext(), jobId, appId, apikey, 'logs')).rejects.toMatchObject({})
    expect(updateCalls).toEqual([])
    expect(resultEvents()).toContain('invalid_state')
  })

  it('throws config_error before claiming when BUILDER_URL is missing', async () => {
    const { updateCalls } = mockDb()
    mockGetEnv.mockReturnValue('')
    await expect(aiAnalyzeStreamBuild(createContext(), jobId, appId, apikey, 'logs')).rejects.toMatchObject({})
    expect(updateCalls).toEqual([])
    expect(resultEvents()).toContain('config_error')
  })

  it('throws 413 logs_too_big for oversized logs without claiming or calling the builder', async () => {
    const { updateCalls } = mockDb()
    const oversized = 'x'.repeat(10 * 1024 * 1024 + 1)
    await expect(aiAnalyzeStreamBuild(createContext(), jobId, appId, apikey, oversized))
      .rejects.toMatchObject({ status: 413 })
    expect(updateCalls).toEqual([])
    expect(globalThis.fetch).not.toHaveBeenCalled()
    expect(resultEvents()).toContain('logs_too_big')
  })
})
