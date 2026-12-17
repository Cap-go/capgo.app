import { Buffer } from 'node:buffer'
import { connect as coreConnect } from 'drizzle-orm/postgres/client/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// A fake cloudflare:sockets Socket: answers the Postgres startup with
// AuthenticationOk + BackendKeyData + ReadyForQuery, answers a CancelRequest by
// closing, and otherwise never closes by itself (like a pooler that keeps the
// client connection open). Only Socket.close() frees it.
const fake = vi.hoisted(() => {
  function message(type: string, body: Uint8Array) {
    const out = new Uint8Array(5 + body.length)
    out[0] = type.charCodeAt(0)
    new DataView(out.buffer).setInt32(1, 4 + body.length)
    out.set(body, 5)
    return out
  }
  function int32s(...values: number[]) {
    const out = new Uint8Array(values.length * 4)
    values.forEach((value, i) => new DataView(out.buffer).setInt32(i * 4, value))
    return out
  }
  const READY = [message('R', int32s(0)), message('K', int32s(4242, 1234)), message('Z', Uint8Array.of(0x49))]

  function createSocket() {
    let controller!: ReadableStreamDefaultController<Uint8Array>
    let readableOpen = true
    const written: Uint8Array[] = []
    const endReadable = () => {
      if (readableOpen) {
        readableOpen = false
        controller.close()
      }
    }
    const socket = {
      written,
      opened: Promise.resolve({}),
      readable: new ReadableStream<Uint8Array>({
        start(c) { controller = c },
        cancel() { readableOpen = false },
      }),
      writable: new WritableStream<Uint8Array>({
        write(chunk) {
          written.push(chunk)
          if (written.length > 1)
            return
          const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength)
          if (chunk.byteLength === 16 && view.getInt32(4) === 80877102)
            endReadable()
          else
            READY.forEach(part => controller.enqueue(part))
        },
      }),
      close: vi.fn(async () => endReadable()),
      startTls: vi.fn(),
    }
    return socket
  }
  return { createSocket, sockets: [] as ReturnType<typeof createSocket>[] }
})

vi.mock('cloudflare:sockets', () => ({
  connect: vi.fn(() => {
    const socket = fake.createSocket()
    fake.sockets.push(socket)
    return socket
  }),
}))

const { closingCfTransport, closingDuplex } = await import('../supabase/functions/_backend/plugin_runtime/utils/pg_cf_transport.ts')

const target = { host: 'db.internal', port: 5432, ssl: false as const, connectTimeout: 1000 }

beforeEach(() => {
  fake.sockets.length = 0
})

describe('closingCfTransport (workerd Postgres transport)', () => {
  it('closes the Cloudflare socket when the connection ends, even if the server keeps it open', async () => {
    const conn = await coreConnect({ host: 'db.internal', port: 5432, user: 'u', database: 'd', prepare: false, reconnect: false, transport: closingCfTransport })
    const [socket] = fake.sockets
    expect(socket.close).not.toHaveBeenCalled()

    await conn.end()

    // Terminate ('X') was sent, then the socket was closed.
    expect(socket.written.some(chunk => chunk[0] === 0x58)).toBe(true)
    expect(socket.close).toHaveBeenCalledTimes(1)
  })

  it('closes the socket when the stream is destroyed', () => {
    const socket = fake.createSocket()
    closingDuplex(socket).destroy()
    expect(socket.close).toHaveBeenCalledTimes(1)
  })

  it('sends a CancelRequest on its own socket and closes it', async () => {
    await closingCfTransport.cancel(target, { pid: 4242, secret: 1234 }, () => true)

    const [socket] = fake.sockets
    const bytes = Buffer.concat(socket.written)
    const request = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    expect([request.getInt32(0), request.getInt32(4), request.getInt32(8), request.getInt32(12)]).toEqual([16, 80877102, 4242, 1234])
    expect(socket.close).toHaveBeenCalledTimes(1)
  })

  it('sends no CancelRequest when the query ended while the socket opened', async () => {
    let running = true
    const cancel = closingCfTransport.cancel(target, { pid: 4242, secret: 1234 }, () => running)
    running = false
    await cancel

    const [socket] = fake.sockets
    expect(socket.written).toHaveLength(0)
    expect(socket.close).toHaveBeenCalledTimes(1)
  })
})

describe('postgresConnectionSettings transport', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  it('uses the closing transport on workerd', async () => {
    vi.stubGlobal('navigator', { userAgent: 'Cloudflare-Workers' })
    vi.resetModules()
    const { postgresConnectionSettings } = await import('../supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts')
    expect(postgresConnectionSettings({ connectionString: 'postgresql://u:p@db.internal:5432/d' }).transport).toBeDefined()
  })

  it('keeps the default transport outside workerd', async () => {
    vi.resetModules()
    const { postgresConnectionSettings } = await import('../supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts')
    expect(postgresConnectionSettings({ connectionString: 'postgresql://u:p@db.internal:5432/d' }).transport).toBeUndefined()
  })
})
