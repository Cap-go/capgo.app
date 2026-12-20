import { describe, expect, it, vi } from 'vitest'
import {
  BoatApiError,
  boatSandboxType,
  clampBoatCommandTimeout,
  createBoatSandbox,
  deleteBoatSandbox,
  execBoatCommand,
  isValidBoatSandboxId,
  streamBoatCommand,
  waitForBoatSandboxReady,
} from '../cloudflare_workers/terminal/lib/boat.ts'

const env = { BOAT_API_KEY: 'boat_test', BOAT_TERMINAL_SANDBOX_TYPE: 'small' }

function ndjson(frames: unknown[]): Response {
  const encoder = new TextEncoder()
  const text = frames.map(frame => JSON.stringify(frame)).join('\n')
  // Split mid-line so the parser must buffer partial frames.
  const middle = Math.floor(text.length / 2)
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(text.slice(0, middle)))
      controller.enqueue(encoder.encode(`${text.slice(middle)}\n`))
      controller.close()
    },
  })
  return new Response(body, { headers: { 'Content-Type': 'application/x-ndjson' } })
}

describe('Boat client', () => {
  it('creates an idempotent, ephemeral VM with no Boat agent extras', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ ok: true, sandbox: { id: 'bx_abc12345', state: 'provisioned' } }))
    const sandbox = await createBoatSandbox(env, { name: 'capgo-terminal-x', ttlSeconds: 4500, labels: { app: 'capgo-terminal' }, idempotencyKey: 'capgo-terminal:h:0' }, fetchImpl)
    expect(sandbox.id).toBe('bx_abc12345')
    const [url, init] = fetchImpl.mock.calls[0]!
    expect(url).toBe('https://boat.dev/api/v1/sandboxes')
    expect((init!.headers as Record<string, string>)['Idempotency-Key']).toBe('capgo-terminal:h:0')
    expect((init!.headers as Record<string, string>).Authorization).toBe('Bearer boat_test')
    expect(JSON.parse(init!.body as string)).toEqual({
      type: 'small',
      ttlSeconds: 4500,
      noEnv: true,
      snapshots: false,
      monitoring: false,
      name: 'capgo-terminal-x',
      labels: { app: 'capgo-terminal' },
    })
  })

  it('refuses to call Boat without an API key', async () => {
    await expect(createBoatSandbox({}, { name: 'x', ttlSeconds: 60, labels: {}, idempotencyKey: 'k' }, vi.fn())).rejects.toThrow('boat_not_configured')
  })

  it('surfaces Boat errors with status and code, without the response body secrets', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ ok: false, code: 'limit_reached', message: 'Too many sandboxes' }, { status: 429 }))
    const error = await execBoatCommand(env, 'bx_abc12345', { command: 'ls', user: 'capgo', timeoutSeconds: 30 }, fetchImpl).catch(e => e)
    expect(error).toBeInstanceOf(BoatApiError)
    expect(error).toMatchObject({ status: 429, code: 'limit_reached' })
  })

  it('streams output frames in order and returns the exit code', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => ndjson([
      { type: 'started' },
      { type: 'stdout', data: 'one\n' },
      { type: 'stderr', data: 'two\n' },
      { type: 'exit', exitCode: 3, timedOut: false },
    ]))
    const chunks: string[] = []
    const result = await streamBoatCommand(env, 'bx_abc12345', { command: 'x', user: 'capgo', env: { CAPGO_TOKEN: 'k' }, timeoutSeconds: 135 }, (chunk) => {
      chunks.push(chunk)
      return true
    }, fetchImpl)
    expect(chunks).toEqual(['one\n', 'two\n'])
    expect(result).toEqual({ exitCode: 3, timedOut: false, stopped: false })
    expect(JSON.parse(fetchImpl.mock.calls[0]![1]!.body as string)).toMatchObject({ user: 'capgo', stream: true, timeoutSeconds: 135, env: { CAPGO_TOKEN: 'k' } })
  })

  it('stops reading when the caller hits its output cap', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => ndjson([
      { type: 'stdout', data: 'a' },
      { type: 'stdout', data: 'b' },
      { type: 'exit', exitCode: 0 },
    ]))
    const chunks: string[] = []
    const result = await streamBoatCommand(env, 'bx_abc12345', { command: 'x', user: 'capgo', timeoutSeconds: 10 }, (chunk) => {
      chunks.push(chunk)
      return false
    }, fetchImpl)
    expect(chunks).toEqual(['a'])
    expect(result).toEqual({ exitCode: null, timedOut: false, stopped: true })
  })

  it('turns a stream error frame into an error', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => ndjson([{ type: 'error', error: 'sandbox_unavailable', message: 'gone' }]))
    await expect(streamBoatCommand(env, 'bx_abc12345', { command: 'x', user: 'capgo', timeoutSeconds: 10 }, () => true, fetchImpl))
      .rejects
      .toThrow('boat_command_error:sandbox_unavailable')
  })

  it('treats an already deleted VM as deleted and sends the confirm header', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 202 }))
      .mockResolvedValueOnce(Response.json({ code: 'not_found' }, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ code: 'boom' }, { status: 500 }))
    await deleteBoatSandbox(env, 'bx_abc12345', fetchImpl)
    expect((fetchImpl.mock.calls[0]![1]!.headers as Record<string, string>)['X-Ascii-Confirm-Delete']).toBe('bx_abc12345')
    await expect(deleteBoatSandbox(env, 'bx_abc12345', fetchImpl)).resolves.toBeUndefined()
    await expect(deleteBoatSandbox(env, 'bx_abc12345', fetchImpl)).rejects.toBeInstanceOf(BoatApiError)
    await deleteBoatSandbox(env, 'not-an-id', fetchImpl)
    expect(fetchImpl).toHaveBeenCalledTimes(3)
  })

  it('waits until the VM is ready and fails fast on a terminal state', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ sandbox: { id: 'bx_abc12345', state: 'provisioning' } }))
      .mockResolvedValueOnce(Response.json({ sandbox: { id: 'bx_abc12345', state: 'ready' } }))
      .mockResolvedValueOnce(Response.json({ sandbox: { id: 'bx_abc12345', state: 'error' } }))
    const sleep = vi.fn(async () => {})
    await expect(waitForBoatSandboxReady(env, 'bx_abc12345', { fetchImpl, sleep })).resolves.toMatchObject({ state: 'ready' })
    expect(sleep).toHaveBeenCalledTimes(1)
    await expect(waitForBoatSandboxReady(env, 'bx_abc12345', { fetchImpl, sleep })).rejects.toThrow('boat_sandbox_error')
  })

  it('leaves no request timeout timer behind once a call finishes', async () => {
    vi.useFakeTimers()
    try {
      const fetchImpl = vi.fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json({ exitCode: 0, stdout: '', stderr: '' }))
        .mockResolvedValueOnce(ndjson([{ type: 'exit', exitCode: 0 }]))
        .mockResolvedValueOnce(Response.json({ code: 'boom' }, { status: 500 }))
        .mockResolvedValueOnce(new Response(null, { status: 202 }))
        .mockRejectedValueOnce(new TypeError('network down'))
        .mockRejectedValueOnce(new TypeError('network down'))
      await execBoatCommand(env, 'bx_abc12345', { command: 'ls', user: 'capgo', timeoutSeconds: 30 }, fetchImpl)
      await streamBoatCommand(env, 'bx_abc12345', { command: 'ls', user: 'capgo', timeoutSeconds: 30 }, () => true, fetchImpl)
      await expect(execBoatCommand(env, 'bx_abc12345', { command: 'ls', user: 'capgo', timeoutSeconds: 30 }, fetchImpl)).rejects.toBeInstanceOf(BoatApiError)
      await deleteBoatSandbox(env, 'bx_abc12345', fetchImpl)
      // Transport failures, after the helper armed its timer.
      await expect(execBoatCommand(env, 'bx_abc12345', { command: 'ls', user: 'capgo', timeoutSeconds: 30 }, fetchImpl)).rejects.toThrow('network down')
      await expect(streamBoatCommand(env, 'bx_abc12345', { command: 'ls', user: 'capgo', timeoutSeconds: 30 }, () => true, fetchImpl)).rejects.toThrow('network down')
      expect(vi.getTimerCount()).toBe(0)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('validates ids, sizes and timeouts', () => {
    expect(isValidBoatSandboxId('bx_7mv8u9f3')).toBe(true)
    expect(isValidBoatSandboxId('bx_../x')).toBe(false)
    expect(boatSandboxType('LARGE')).toBe('large')
    expect(boatSandboxType('huge')).toBe('small')
    expect(clampBoatCommandTimeout(0)).toBe(1)
    expect(clampBoatCommandTimeout(9999)).toBe(600)
  })
})
