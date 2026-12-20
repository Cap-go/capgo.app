import type { PostgresSocket, Transport, TransportTarget } from './pg_driver.ts'
import { Buffer } from 'node:buffer'
import { Duplex } from 'node:stream'

// The workerd Postgres transport (pg_driver.ts uses it only on workerd).
//
// Same as drizzle's workerd transport (drizzle-orm/postgres/client cf.js), with
// one difference: ending or destroying the stream calls Socket.close(). drizzle
// only cancels the reader and aborts the writer, and workerd keeps such a socket
// open. Inside a Durable Object an open socket keeps the object billed for up to
// 15 minutes per connection (docs/durable-objects.md), so every QueueConsumer
// run stayed billed about 15 minutes after its response (December 2026).
//
// TODO: delete this file once a drizzle-orm release fixes
// https://github.com/drizzle-team/drizzle-orm/issues/6729 (its cf.js transport
// closes the Socket when the connection closes). Then remove the
// `transport: closingCfTransport` branch in pg_driver.ts and check that the
// Durable Object leak tests still pass on drizzle's own transport.

type CfSocket = Socket

// Resolved at run time, never as a literal import: Deno (Supabase Edge) loads
// every import it can see, even dynamic ones, and fails on the cloudflare:
// scheme. Node and Deno never reach this; workerd resolves the built-in module.
const CF_SOCKETS_MODULE = 'cloudflare:sockets'
async function connect(address: SocketAddress, options: SocketOptions): Promise<CfSocket> {
  const sockets = await import(/* @vite-ignore */ CF_SOCKETS_MODULE) as { connect: (address: SocketAddress, options: SocketOptions) => CfSocket }
  return sockets.connect(address, options)
}

const SSL_REQUEST = Uint8Array.of(0, 0, 0, 8, 0x04, 0xD2, 0x16, 0x2F)
const CANCEL_REQUEST_CODE = 80877102

/** Postgres STARTTLS: send SSLRequest, accept only a bare 'S'. Same checks as drizzle's negotiateSslRequest. */
async function negotiateSsl(socket: CfSocket) {
  const reader = socket.readable.getReader()
  const writer = socket.writable.getWriter()
  try {
    await writer.write(SSL_REQUEST)
    const { value, done } = await reader.read()
    if (done || !value || value.byteLength === 0)
      throw new Error('PostgreSQL connection closed during the SSLRequest exchange')
    if (value[0] !== 0x53)
      throw Object.assign(new Error(value[0] === 0x4E ? 'PostgreSQL server refused TLS' : 'Unexpected SSLRequest reply'), { fatal: true })
    if (value.byteLength > 1)
      throw new Error('Unexpected data after the SSLRequest reply, refusing to upgrade')
  }
  finally {
    reader.releaseLock()
    writer.releaseLock()
  }
}

async function openSocket(target: Pick<TransportTarget, 'host' | 'port' | 'ssl'>): Promise<CfSocket> {
  const tls = !!target.ssl
  const socket = await connect({ hostname: target.host, port: target.port }, { secureTransport: tls ? 'starttls' : 'off', allowHalfOpen: false })
  try {
    await socket.opened
    if (!tls)
      return socket
    await negotiateSsl(socket)
    const secure = socket.startTls()
    await secure.opened
    return secure
  }
  catch (error) {
    socket.close().catch(() => {})
    throw error
  }
}

/** A Node stream over the socket that closes the socket when it ends or is destroyed. */
export function closingDuplex(socket: Pick<CfSocket, 'readable' | 'writable' | 'close'>): Duplex {
  const reader = socket.readable.getReader()
  const writer = socket.writable.getWriter()
  reader.closed.catch(() => {})
  let pumping = false
  let closed = false
  const close = () => {
    if (closed)
      return
    closed = true
    socket.close().catch(() => {})
  }
  const duplex = new Duplex({
    allowHalfOpen: false,
    read() {
      if (pumping)
        return
      pumping = true
      void (async () => {
        try {
          for (;;) {
            const { value, done } = await reader.read()
            if (done) {
              pumping = false
              duplex.push(null)
              return
            }
            if (!value || value.byteLength === 0)
              continue
            if (!duplex.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength))) {
              pumping = false
              return
            }
          }
        }
        catch (error) {
          pumping = false
          if (!duplex.destroyed)
            duplex.destroy(error as Error)
        }
      })()
    },
    write(chunk: Buffer, _encoding, callback) {
      writer.write(chunk).then(() => callback(), error => callback(error))
    },
    final(callback) {
      // The client sent Terminate: nothing else will use this socket.
      writer.close().catch(() => {}).finally(() => {
        close()
        callback()
      })
    },
    destroy(error, callback) {
      reader.cancel().catch(() => {})
      writer.abort().catch(() => {})
      close()
      callback(error)
    },
  })
  return duplex
}

export const closingCfTransport: Required<Transport> = {
  async connect(target) {
    return closingDuplex(await openSocket(target)) as unknown as PostgresSocket
  },
  async cancel(target, key, isQueryRunning) {
    // Dial `host` like drizzle's cf.js: TLS checks the certificate against it.
    const socket = await openSocket(target)
    const reader = socket.readable.getReader()
    const writer = socket.writable.getWriter()
    try {
      // Checked once the socket is open, like drizzle: a query that ended
      // meanwhile must not get a cancel that could stop a later query.
      if (!isQueryRunning())
        return
      const request = new DataView(new ArrayBuffer(16))
      request.setInt32(0, 16)
      request.setInt32(4, CANCEL_REQUEST_CODE)
      request.setInt32(8, key.pid)
      request.setInt32(12, key.secret)
      await writer.write(new Uint8Array(request.buffer))
      // The server closes the connection once it has signaled the backend.
      while (!(await reader.read()).done);
    }
    finally {
      reader.releaseLock()
      writer.releaseLock()
      socket.close().catch(() => {})
    }
  },
}
