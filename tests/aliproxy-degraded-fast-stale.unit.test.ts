import type { AddressInfo } from 'node:net'
import http from 'node:http'
import { createRequire } from 'node:module'
import { afterEach, describe, expect, it } from 'vitest'

interface ProxyResponse {
  statusCode: number
  headers: Record<string, string | string[] | undefined>
  body: string
  isBase64Encoded?: boolean
}

interface ProxyInstance {
  handler: (event: unknown, context: unknown, callback: (err: unknown, result: ProxyResponse) => void) => void
  handleRequest: (event: unknown) => Promise<ProxyResponse>
  isDegraded: () => boolean
  getState: () => {
    upstreamDegraded: boolean
    lastProbeAt: number
    probeInFlight: boolean
    cacheSize: number
    cacheBytes: number
  }
}

interface AliproxyModule {
  handler: ProxyInstance['handler']
  createProxy: (config?: {
    targetHost?: string
    targetHostname?: string
    targetPort?: number
    protocol?: 'http:' | 'https:'
    clientBudgetMs?: number
    fetchTimeoutMs?: number
    probeIntervalMs?: number
    now?: () => number
    logger?: Pick<Console, 'log' | 'error'>
  }) => ProxyInstance
  isFastStaleEligible: (method: string, reqPath: string) => boolean
  CLIENT_BUDGET_MS: number
  FETCH_TIMEOUT_MS: number
  PROBE_INTERVAL_MS: number
}

const require = createRequire(import.meta.url)
const aliproxy = require('../aliproxy/index.js') as AliproxyModule

const silentLogger = {
  log: () => {},
  error: () => {},
}

interface StubControl {
  mode: 'healthy' | 'hang' | 'error' | 'delayed-error'
  delayMs: number
  version: number
  requests: Array<{ method: string, url: string, body: string }>
}

async function startStubServer() {
  const control: StubControl = {
    mode: 'healthy',
    delayMs: 0,
    version: 1,
    requests: [],
  }

  const openSockets = new Set<import('node:net').Socket>()

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      const method = req.method || 'GET'
      const url = req.url || '/'
      control.requests.push({ method, url, body })

      if (control.mode === 'hang') {
        // Intentionally never respond to simulate an upstream blackhole/timeout
        return
      }

      if (control.mode === 'delayed-error') {
        const timer = setTimeout(() => {
          if (!res.writableEnded) {
            res.writeHead(503, { 'content-type': 'text/plain' })
            res.end('service unavailable')
          }
        }, control.delayMs)
        timer.unref()
        return
      }

      if (control.mode === 'error') {
        res.writeHead(503, { 'content-type': 'text/plain' })
        res.end('service unavailable')
        return
      }

      const payload = JSON.stringify({
        path: url,
        method,
        version: control.version,
        seq: control.requests.length,
      })
      res.writeHead(200, {
        'content-type': 'application/json',
        'x-upstream-version': String(control.version),
      })
      res.end(payload)
    })
  })

  server.on('connection', (socket) => {
    openSockets.add(socket)
    socket.on('close', () => openSockets.delete(socket))
  })

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve())
  })

  const { port } = server.address() as AddressInfo

  const close = async () => {
    for (const socket of openSockets)
      socket.destroy()
    openSockets.clear()
    await new Promise<void>((resolve, reject) => {
      server.close(err => (err ? reject(err) : resolve()))
    })
  }

  return { server, port, control, close }
}

function makeEvent(method: string, rawPath: string, body?: unknown) {
  return {
    requestContext: { http: { method } },
    rawPath,
    headers: body !== undefined ? { 'content-type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : '',
  }
}

const cleanupFns: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanupFns.length > 0) {
    const fn = cleanupFns.pop()
    if (fn)
      await fn()
  }
})

describe('aliproxy degraded fast-stale', () => {
  it('preserves default Alibaba FC handler export and expected timing constants', () => {
    expect(typeof aliproxy.handler).toBe('function')
    expect(aliproxy.CLIENT_BUDGET_MS).toBe(2500)
    expect(aliproxy.PROBE_INTERVAL_MS).toBe(5000)
  })

  it('classifies only GET and /updates reads as eligible and always excludes /stats and /channel_self', () => {
    // Eligible reads
    expect(aliproxy.isFastStaleEligible('GET', '/')).toBe(true)
    expect(aliproxy.isFastStaleEligible('GET', '/manifest.json')).toBe(true)
    expect(aliproxy.isFastStaleEligible('GET', '/files/bundle.zip?v=1')).toBe(true)
    expect(aliproxy.isFastStaleEligible('GET', '/updates')).toBe(true)
    expect(aliproxy.isFastStaleEligible('POST', '/updates')).toBe(true)
    expect(aliproxy.isFastStaleEligible('POST', '/updates/')).toBe(true)
    expect(aliproxy.isFastStaleEligible('POST', '/updates?channel=prod')).toBe(true)
    expect(aliproxy.isFastStaleEligible('post', '/UPDATES')).toBe(true)

    // Excluded endpoints — NEVER fast-stale
    expect(aliproxy.isFastStaleEligible('GET', '/stats')).toBe(false)
    expect(aliproxy.isFastStaleEligible('POST', '/stats')).toBe(false)
    expect(aliproxy.isFastStaleEligible('POST', '/stats/')).toBe(false)
    expect(aliproxy.isFastStaleEligible('POST', '/stats?batch=1')).toBe(false)
    expect(aliproxy.isFastStaleEligible('GET', '//stats')).toBe(false)
    expect(aliproxy.isFastStaleEligible('GET', '/channel_self')).toBe(false)
    expect(aliproxy.isFastStaleEligible('POST', '/channel_self')).toBe(false)
    expect(aliproxy.isFastStaleEligible('DELETE', '/channel_self')).toBe(false)
    expect(aliproxy.isFastStaleEligible('GET', '/channel_self?device_id=test')).toBe(false)
    expect(aliproxy.isFastStaleEligible('GET', '//channel_self/')).toBe(false)

    // Non-read methods on other paths
    expect(aliproxy.isFastStaleEligible('POST', '/other')).toBe(false)
    expect(aliproxy.isFastStaleEligible('PUT', '/updates')).toBe(false)
    expect(aliproxy.isFastStaleEligible('DELETE', '/updates')).toBe(false)
  })

  it('keeps the healthy path 100% unchanged and always serves fresh upstream responses', async () => {
    const stub = await startStubServer()
    cleanupFns.push(stub.close)

    let currentTime = 1_700_000_000_000
    const proxy = aliproxy.createProxy({
      protocol: 'http:',
      targetHostname: '127.0.0.1',
      targetPort: stub.port,
      now: () => currentTime,
      logger: silentLogger,
    })

    const updateEvent = makeEvent('POST', '/updates', { app_id: 'com.example.app', version_name: '1.0.0' })
    const res1 = await proxy.handleRequest(updateEvent)
    expect(res1.statusCode).toBe(200)
    expect(res1.headers['x-aliproxy-cache']).toBe('MISS')
    expect(res1.headers['access-control-allow-origin']).toBe('*')
    expect(JSON.parse(res1.body).version).toBe(1)
    expect(proxy.isDegraded()).toBe(false)

    // Upstream updates to v2; healthy path must revalidate and return v2 immediately
    stub.control.version = 2
    currentTime += 100
    const res2 = await proxy.handleRequest(updateEvent)
    expect(res2.statusCode).toBe(200)
    expect(res2.headers['x-aliproxy-cache']).toBe('MISS')
    expect(JSON.parse(res2.body).version).toBe(2)
    expect(stub.control.requests).toHaveLength(2)

    // Callback-style FC handler works identically
    const callbackRes = await new Promise<ProxyResponse>((resolve, reject) => {
      proxy.handler(makeEvent('GET', '/manifest.json'), {}, (err, result) => {
        if (err)
          reject(err)
        else
          resolve(result)
      })
    })
    expect(callbackRes.statusCode).toBe(200)
    expect(callbackRes.headers['x-aliproxy-cache']).toBe('MISS')
    expect(stub.control.requests).toHaveLength(3)
  })

  it('serves cached GET and /updates STALE in <50ms during a hanging 2500ms outage instead of stalling every request', async () => {
    const stub = await startStubServer()
    cleanupFns.push(stub.close)

    let currentTime = 1_700_000_000_000
    const proxy = aliproxy.createProxy({
      protocol: 'http:',
      targetHostname: '127.0.0.1',
      targetPort: stub.port,
      // Real production defaults: 2500ms client budget, 5000ms probe interval
      clientBudgetMs: aliproxy.CLIENT_BUDGET_MS,
      probeIntervalMs: aliproxy.PROBE_INTERVAL_MS,
      now: () => currentTime,
      logger: silentLogger,
    })

    const updatesEvent = makeEvent('POST', '/updates', { app_id: 'com.example.app', version_name: '1.0.0' })
    const getEvent = makeEvent('GET', '/manifest.json')

    // Prime cache while healthy
    const warmUpdates = await proxy.handleRequest(updatesEvent)
    const warmGet = await proxy.handleRequest(getEvent)
    expect(warmUpdates.statusCode).toBe(200)
    expect(warmGet.statusCode).toBe(200)
    expect(stub.control.requests).toHaveLength(2)

    // Upstream begins hanging indefinitely
    stub.control.mode = 'hang'
    currentTime += 1000

    // First request while healthy waits the full CLIENT_BUDGET_MS (2500ms) and trips upstreamDegraded
    const firstStart = performance.now()
    const firstOutageRes = await proxy.handleRequest(updatesEvent)
    const firstElapsedMs = performance.now() - firstStart

    expect(firstOutageRes.statusCode).toBe(200)
    expect(firstOutageRes.headers['x-aliproxy-cache']).toBe('STALE')
    expect(firstOutageRes.headers['x-aliproxy-cached-at']).toBe(String(1_700_000_000_000))
    expect(firstOutageRes.headers['access-control-allow-origin']).toBe('*')
    expect(firstElapsedMs).toBeGreaterThanOrEqual(2300)
    expect(proxy.isDegraded()).toBe(true)
    expect(stub.control.requests).toHaveLength(3)

    // Subsequent cached /updates and GET requests within the 5s window must return STALE in <50ms
    // with ZERO additional upstream calls and identical stale headers
    const fastDurations: number[] = []
    for (let i = 0; i < 6; i++) {
      currentTime += 500 // total +3000ms < 5000ms probe interval
      const event = i % 2 === 0 ? updatesEvent : getEvent
      const start = performance.now()
      const res = await proxy.handleRequest(event)
      const elapsedMs = performance.now() - start
      fastDurations.push(elapsedMs)

      expect(res.statusCode).toBe(200)
      expect(res.headers['x-aliproxy-cache']).toBe('STALE')
      expect(res.headers['x-aliproxy-cached-at']).toBe(String(1_700_000_000_000))
      expect(res.headers['access-control-allow-origin']).toBe('*')
      expect(res.headers['x-upstream-version']).toBe('1')
      expect(elapsedMs).toBeLessThan(50)
    }

    expect(Math.max(...fastDurations)).toBeLessThan(50)
    // No upstream requests fired during the 5s degraded window
    expect(stub.control.requests).toHaveLength(3)
  })

  it('guards recovery probes with singleflight so concurrent traffic sends at most 1 probe per 5s', async () => {
    const stub = await startStubServer()
    cleanupFns.push(stub.close)

    let currentTime = 1_700_000_000_000
    const proxy = aliproxy.createProxy({
      protocol: 'http:',
      targetHostname: '127.0.0.1',
      targetPort: stub.port,
      clientBudgetMs: 1000,
      probeIntervalMs: 5000,
      now: () => currentTime,
      logger: silentLogger,
    })

    const updatesEvent = makeEvent('POST', '/updates', { app_id: 'com.example.app', device_id: 'd1' })
    const getEvent = makeEvent('GET', '/bundle.json')

    // Prime cache
    await proxy.handleRequest(updatesEvent)
    await proxy.handleRequest(getEvent)
    expect(stub.control.requests).toHaveLength(2)

    // Trip degraded quickly with a 503
    stub.control.mode = 'error'
    const tripped = await proxy.handleRequest(updatesEvent)
    expect(tripped.headers['x-aliproxy-cache']).toBe('STALE')
    expect(proxy.isDegraded()).toBe(true)
    expect(stub.control.requests).toHaveLength(3)

    // Before 5000ms: concurrent burst hits zero upstreams
    currentTime += 4999
    const preProbeBurst = await Promise.all([
      proxy.handleRequest(updatesEvent),
      proxy.handleRequest(getEvent),
      proxy.handleRequest(updatesEvent),
    ])
    for (const res of preProbeBurst)
      expect(res.headers['x-aliproxy-cache']).toBe('STALE')
    expect(stub.control.requests).toHaveLength(3)

    // At exactly +5000ms: upstream responds slowly with 503 (150ms) so probe is in-flight
    // Only 1 request probes; the other 5 return fast STALE in <50ms without touching upstream
    stub.control.mode = 'delayed-error'
    stub.control.delayMs = 150
    currentTime += 1

    const startTimes: number[] = []
    const durations: number[] = []
    const concurrentEvents = [updatesEvent, getEvent, updatesEvent, getEvent, updatesEvent, getEvent]
    const results = await Promise.all(
      concurrentEvents.map(async (ev, idx) => {
        startTimes[idx] = performance.now()
        const res = await proxy.handleRequest(ev)
        durations[idx] = performance.now() - startTimes[idx]
        return res
      }),
    )

    for (const res of results) {
      expect(res.statusCode).toBe(200)
      expect(res.headers['x-aliproxy-cache']).toBe('STALE')
    }

    // Exactly 1 probe went to upstream
    expect(stub.control.requests).toHaveLength(4)
    // First request was the probe (~150ms), the other 5 returned immediately (<50ms)
    expect(durations[0]).toBeGreaterThanOrEqual(120)
    for (let i = 1; i < durations.length; i++)
      expect(durations[i]).toBeLessThan(50)

    expect(proxy.getState().probeInFlight).toBe(false)
    expect(proxy.isDegraded()).toBe(true)

    // Immediately after failed probe, another 5s cooldown applies
    currentTime += 4000
    const duringCooldown = await proxy.handleRequest(updatesEvent)
    expect(duringCooldown.headers['x-aliproxy-cache']).toBe('STALE')
    expect(stub.control.requests).toHaveLength(4)
  })

  it('never serves /stats or /channel_self from the degraded fast-stale shortcut', async () => {
    const stub = await startStubServer()
    cleanupFns.push(stub.close)

    let currentTime = 1_700_000_000_000
    const proxy = aliproxy.createProxy({
      protocol: 'http:',
      targetHostname: '127.0.0.1',
      targetPort: stub.port,
      clientBudgetMs: 1000,
      probeIntervalMs: 5000,
      now: () => currentTime,
      logger: silentLogger,
    })

    const updatesEvent = makeEvent('POST', '/updates', { app_id: 'com.example.app' })
    const statsEvent = makeEvent('POST', '/stats', { action: 'set', app_id: 'com.example.app' })
    const channelSelfGet = makeEvent('GET', '/channel_self?device_id=dev-1')
    const channelSelfPost = makeEvent('POST', '/channel_self', { device_id: 'dev-1', channel: 'beta' })
    const channelSelfDelete = makeEvent('DELETE', '/channel_self', { device_id: 'dev-1' })

    // Warm caches for every endpoint while healthy
    await proxy.handleRequest(updatesEvent)
    await proxy.handleRequest(statsEvent)
    await proxy.handleRequest(channelSelfGet)
    await proxy.handleRequest(channelSelfPost)
    await proxy.handleRequest(channelSelfDelete)
    expect(stub.control.requests).toHaveLength(5)

    // Trip degraded via /updates
    stub.control.mode = 'error'
    await proxy.handleRequest(updatesEvent)
    expect(proxy.isDegraded()).toBe(true)
    expect(stub.control.requests).toHaveLength(6)

    // Confirm /updates is now short-circuited (0 upstream hits)
    currentTime += 100
    const fastUpdates = await proxy.handleRequest(updatesEvent)
    expect(fastUpdates.headers['x-aliproxy-cache']).toBe('STALE')
    expect(stub.control.requests).toHaveLength(6)

    // Every /stats and /channel_self variant MUST still hit upstream despite degraded + cached
    await proxy.handleRequest(statsEvent)
    expect(stub.control.requests).toHaveLength(7)
    expect(stub.control.requests[6].url).toBe('/stats')

    await proxy.handleRequest(channelSelfGet)
    expect(stub.control.requests).toHaveLength(8)
    expect(stub.control.requests[7].url).toBe('/channel_self?device_id=dev-1')

    await proxy.handleRequest(channelSelfPost)
    expect(stub.control.requests).toHaveLength(9)
    expect(stub.control.requests[8].url).toBe('/channel_self')

    await proxy.handleRequest(channelSelfDelete)
    expect(stub.control.requests).toHaveLength(10)
    expect(stub.control.requests[9].method).toBe('DELETE')

    // When upstream recovers, /stats immediately receives fresh response (never short-circuited)
    stub.control.mode = 'healthy'
    stub.control.version = 2
    const freshStats = await proxy.handleRequest(statsEvent)
    expect(freshStats.statusCode).toBe(200)
    expect(freshStats.headers['x-aliproxy-cache']).toBe('MISS')
    expect(JSON.parse(freshStats.body).version).toBe(2)
    expect(proxy.isDegraded()).toBe(false)
  })

  it('clears upstreamDegraded on a successful recovery probe and restores normal fresh serving', async () => {
    const stub = await startStubServer()
    cleanupFns.push(stub.close)

    let currentTime = 1_700_000_000_000
    const proxy = aliproxy.createProxy({
      protocol: 'http:',
      targetHostname: '127.0.0.1',
      targetPort: stub.port,
      clientBudgetMs: 1000,
      probeIntervalMs: 5000,
      now: () => currentTime,
      logger: silentLogger,
    })

    const updatesEvent = makeEvent('POST', '/updates', { app_id: 'com.example.app' })
    const getEvent = makeEvent('GET', '/manifest.json')

    // Prime v1
    await proxy.handleRequest(updatesEvent)
    await proxy.handleRequest(getEvent)
    expect(stub.control.requests).toHaveLength(2)

    // Outage trips degraded
    stub.control.mode = 'error'
    const staleTrip = await proxy.handleRequest(updatesEvent)
    expect(staleTrip.headers['x-aliproxy-cache']).toBe('STALE')
    expect(JSON.parse(staleTrip.body).version).toBe(1)
    expect(proxy.isDegraded()).toBe(true)
    expect(stub.control.requests).toHaveLength(3)

    // Upstream recovers with v2, but we are still inside the 5s cooldown
    stub.control.mode = 'healthy'
    stub.control.version = 2
    currentTime += 2500

    const stillStale = await proxy.handleRequest(updatesEvent)
    expect(stillStale.headers['x-aliproxy-cache']).toBe('STALE')
    expect(JSON.parse(stillStale.body).version).toBe(1)
    expect(stub.control.requests).toHaveLength(3)

    // Advance past 5s probe interval: next eligible request probes and recovers
    currentTime += 2500
    const recovered = await proxy.handleRequest(updatesEvent)
    expect(recovered.statusCode).toBe(200)
    expect(recovered.headers['x-aliproxy-cache']).toBe('MISS')
    expect(JSON.parse(recovered.body).version).toBe(2)
    expect(proxy.isDegraded()).toBe(false)
    expect(proxy.getState().probeInFlight).toBe(false)
    expect(stub.control.requests).toHaveLength(4)

    // Immediately after recovery (0ms elapsed), other endpoints also serve fresh normally
    const freshGet = await proxy.handleRequest(getEvent)
    expect(freshGet.statusCode).toBe(200)
    expect(freshGet.headers['x-aliproxy-cache']).toBe('MISS')
    expect(JSON.parse(freshGet.body).version).toBe(2)
    expect(stub.control.requests).toHaveLength(5)
  })

  it('recovers cleanly if the system clock steps backward while degraded', async () => {
    const stub = await startStubServer()
    cleanupFns.push(stub.close)

    let currentTime = 1_700_000_100_000
    const proxy = aliproxy.createProxy({
      protocol: 'http:',
      targetHostname: '127.0.0.1',
      targetPort: stub.port,
      probeIntervalMs: 5000,
      now: () => currentTime,
      logger: silentLogger,
    })

    const getEvent = makeEvent('GET', '/manifest.json')
    await proxy.handleRequest(getEvent)

    stub.control.mode = 'error'
    await proxy.handleRequest(getEvent)
    expect(proxy.isDegraded()).toBe(true)

    // Simulate NTP clock step backwards by 60 seconds
    stub.control.mode = 'healthy'
    stub.control.version = 2
    currentTime -= 60_000

    const clamped = await proxy.handleRequest(getEvent)
    expect(clamped.headers['x-aliproxy-cache']).toBe('STALE')

    // Only 5s after the clamped timestamp, recovery probe fires
    currentTime += 5000
    const recovered = await proxy.handleRequest(getEvent)
    expect(recovered.headers['x-aliproxy-cache']).toBe('MISS')
    expect(JSON.parse(recovered.body).version).toBe(2)
    expect(proxy.isDegraded()).toBe(false)
  })
})
