// Stand-in for one Worker in the capgo-proxy routing test: answers every request, and every
// WebSocket, with what it received, so check-routes.ts can see where the proxy sent it.
//   STUB_NAME=api bun selfhost/capgo-proxy/test/stub-upstream.ts

const stubName = process.env.STUB_NAME ?? 'stub'
const port = Number(process.env.PORT ?? 8787)

// Compressible binary fixture (ZIP magic + repeated bytes) so accidental compression is obvious.
const binaryFixture = new Uint8Array(4096).fill(0x41)
binaryFixture[0] = 0x50
binaryFixture[1] = 0x4B
binaryFixture[2] = 0x03
binaryFixture[3] = 0x04

function describe(request: Request) {
  const url = new URL(request.url)
  return {
    worker: stubName,
    method: request.method,
    path: url.pathname,
    query: url.search,
    cfConnectingIp: request.headers.get('cf-connecting-ip'),
    forwardedFor: request.headers.get('x-forwarded-for'),
    cfIpCountry: request.headers.get('cf-ipcountry'),
  }
}

Bun.serve<ReturnType<typeof describe>, never>({
  port,
  fetch(request, server) {
    if (request.headers.get('upgrade')?.toLowerCase() === 'websocket') {
      // A client that offers subprotocols drops the socket unless the server picks one.
      const protocol = request.headers.get('sec-websocket-protocol')?.split(',')[0]?.trim()
      const headers = protocol ? { 'Sec-WebSocket-Protocol': protocol } : undefined
      if (server.upgrade(request, { data: describe(request), headers }))
        return undefined
    }
    const url = new URL(request.url)
    const mode = url.searchParams.get('mode')
    if (mode === 'binary') {
      return new Response(binaryFixture, {
        headers: { 'Content-Type': 'application/zip' },
      })
    }
    if (mode === 'sse') {
      const encoder = new TextEncoder()
      const stream = new ReadableStream({
        async start(controller) {
          controller.enqueue(encoder.encode('data: chunk-1\n\n'))
          await Bun.sleep(250)
          controller.enqueue(encoder.encode('data: chunk-2\n\n'))
          controller.close()
        },
      })
      return new Response(stream, {
        headers: {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
        },
      })
    }
    if (mode === 'notransform') {
      return Response.json(
        { ...describe(request), padding: 'x'.repeat(2048) },
        { headers: { 'Cache-Control': 'private, no-store, no-transform' } },
      )
    }
    const pad = Number(url.searchParams.get('pad') ?? 0)
    if (pad > 0) {
      return Response.json(
        { ...describe(request), padding: 'capgo-manifest-entry-'.repeat(Math.ceil(pad / 21)) },
        { headers: { Vary: 'Origin' } },
      )
    }
    return Response.json(describe(request))
  },
  websocket: {
    open(socket) {
      socket.send(JSON.stringify(socket.data))
    },
    message() {},
  },
})

console.log(`stub ${stubName} listening on ${port}`)
