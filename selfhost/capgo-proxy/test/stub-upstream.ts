// Stand-in for one Worker in the capgo-proxy routing test: answers every request, and every
// WebSocket, with what it received, so check-routes.ts can see where the proxy sent it.
//   STUB_NAME=api bun selfhost/capgo-proxy/test/stub-upstream.ts

const stubName = process.env.STUB_NAME ?? 'stub'
const port = Number(process.env.PORT ?? 8787)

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
