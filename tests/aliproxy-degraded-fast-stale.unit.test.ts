import type { AddressInfo } from 'node:net'
import { EventEmitter } from 'node:events'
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
    probeStartedAt: number
    degradedRecoveryEpoch: number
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
    requestFn?: typeof http.request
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
  mode: 'healthy' | 'hang' | 'error' | 'delayed-error' | 'trickle' | 'slow-stream'
  delayMs: number
  trickleIntervalMs: number
  slowStreamChunks: number
  version: number
  failPathPrefix: string | null
  requests: Array<{ method: string, url: string, body: string }>
}

async function startStubServer() {
  const control: StubControl = {
    mode: 'healthy',
    delayMs: 0,
    trickleIntervalMs: 40,
    slowStreamChunks: 6,
    version: 1,
    failPathPrefix: null,
    requests: [],
  }

  const openSockets = new Set<import('node:net').Socket>()
  const activeTimers = new Set<ReturnType<typeof setInterval>>()

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      const method = req.method || 'GET'
      const url = req.url || '/'
      control.requests.push({ method, url, body })

      if (control.failPathPrefix && url.startsWith(control.failPathPrefix)) {
        res.writeHead(500, { 'content-type': 'text/plain' })
        res.end('endpoint error')
        return
      }

      if (control.mode === 'hang') {
        // Intentionally never respond to simulate an upstream blackhole/timeout
        return
      }

      if (control.mode === 'trickle') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.write('{')
        const interval = setInterval(() => {
          if (res.writableEnded || res.destroyed) {
            clearInterval(interval)
            activeTimers.delete(interval)
            return
          }
          res.write(' ')
        }, control.trickleIntervalMs)
        interval.unref()
        activeTimers.add(interval)
        res.on('close', () => {
          clearInterval(interval)
          activeTimers.delete(interval)
        })
        return
      }

      if (control.mode === 'slow-stream') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.write('{"chunks":[')
        let sent = 0
        const interval = setInterval(() => {
          if (res.writableEnded || res.destroyed) {
            clearInterval(interval)
            activeTimers.delete(interval)
            return
          }
          sent += 1
          res.write(`${sent > 1 ? ',' : ''}${sent}`)
          if (sent >= control.slowStreamChunks) {
            clearInterval(interval)
            activeTimers.delete(interval)
            res.end(`],"version":${control.version}}`)
          }
        }, control.trickleIntervalMs)
        interval.unref()
        activeTimers.add(interval)
        res.on('close', () => {
          clearInterval(interval)
          activeTimers.delete(interval)
        })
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
    for (const timer of activeTimers)
      clearInterval(timer)
    activeTimers.clear()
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
    // Eligible reads (including legacy /plugin/updates alias and percent-encoded variants)
    expect(aliproxy.isFastStaleEligible('GET', '/')).toBe(true)
    expect(aliproxy.isFastStaleEligible('GET', '/manifest.json')).toBe(true)
    expect(aliproxy.isFastStaleEligible('GET', '/files/bundle.zip?v=1')).toBe(true)
    expect(aliproxy.isFastStaleEligible('GET', '/updates')).toBe(true)
    expect(aliproxy.isFastStaleEligible('POST', '/updates')).toBe(true)
    expect(aliproxy.isFastStaleEligible('POST', '/updates/')).toBe(true)
    expect(aliproxy.isFastStaleEligible('POST', '/updates?channel=prod')).toBe(true)
    expect(aliproxy.isFastStaleEligible('post', '/UPDATES')).toBe(true)
    expect(aliproxy.isFastStaleEligible('POST', '/plugin/updates')).toBe(true)
    expect(aliproxy.isFastStaleEligible('POST', '/plugin/updates/')).toBe(true)
    expect(aliproxy.isFastStaleEligible('POST', '/%70lugin/%75pdates?v=1')).toBe(true)
    expect(aliproxy.isFastStaleEligible('GET', '/plugins/manifest.json')).toBe(true)

    // Excluded endpoints — NEVER fast-stale (including /plugin/* aliases and percent-encoding)
    expect(aliproxy.isFastStaleEligible('GET', '/stats')).toBe(false)
    expect(aliproxy.isFastStaleEligible('POST', '/stats')).toBe(false)
    expect(aliproxy.isFastStaleEligible('POST', '/stats/')).toBe(false)
    expect(aliproxy.isFastStaleEligible('POST', '/stats?batch=1')).toBe(false)
    expect(aliproxy.isFastStaleEligible('GET', '//stats')).toBe(false)
    expect(aliproxy.isFastStaleEligible('GET', '/plugin/stats')).toBe(false)
    expect(aliproxy.isFastStaleEligible('POST', '/plugin/stats')).toBe(false)
    expect(aliproxy.isFastStaleEligible('GET', '/%73tats')).toBe(false)
    expect(aliproxy.isFastStaleEligible('GET', '/%73tats/%ZZ')).toBe(false)
    expect(aliproxy.isFastStaleEligible('GET', '/%2fstats')).toBe(false)
    expect(aliproxy.isFastStaleEligible('GET', '/plugin/%73tats')).toBe(false)
    expect(aliproxy.isFastStaleEligible('GET', '/channel_self')).toBe(false)
    expect(aliproxy.isFastStaleEligible('POST', '/channel_self')).toBe(false)
    expect(aliproxy.isFastStaleEligible('DELETE', '/channel_self')).toBe(false)
    expect(aliproxy.isFastStaleEligible('GET', '/channel_self?device_id=test')).toBe(false)
    expect(aliproxy.isFastStaleEligible('GET', '//channel_self/')).toBe(false)
    expect(aliproxy.isFastStaleEligible('GET', '/plugin/channel_self')).toBe(false)
    expect(aliproxy.isFastStaleEligible('POST', '/plugin/channel_self')).toBe(false)
    expect(aliproxy.isFastStaleEligible('GET', '/%63hannel_self')).toBe(false)
    expect(aliproxy.isFastStaleEligible('GET', '/plugin/%63hannel_self?device_id=1')).toBe(false)

    // Operational/health/control endpoints — NEVER fast-stale
    expect(aliproxy.isFastStaleEligible('GET', '/ok')).toBe(false)
    expect(aliproxy.isFastStaleEligible('GET', '/ok/')).toBe(false)
    expect(aliproxy.isFastStaleEligible('GET', '/ok?check=1')).toBe(false)
    expect(aliproxy.isFastStaleEligible('GET', '/plugin/ok')).toBe(false)
    expect(aliproxy.isFastStaleEligible('GET', '/%6fk')).toBe(false)
    expect(aliproxy.isFastStaleEligible('GET', '/latency')).toBe(false)
    expect(aliproxy.isFastStaleEligible('GET', '/plugin/latency')).toBe(false)
    expect(aliproxy.isFastStaleEligible('GET', '/serving_policy/com.example.app')).toBe(false)
    expect(aliproxy.isFastStaleEligible('GET', '/plugin_state/health')).toBe(false)
    expect(aliproxy.isFastStaleEligible('GET', '/cache_purge_local')).toBe(false)

    // Dot segments and backslashes must never bypass exclusions
    expect(aliproxy.isFastStaleEligible('POST', '/updates/../channel_self')).toBe(false)
    expect(aliproxy.isFastStaleEligible('POST', '/updates/%2e%2e/stats')).toBe(false)
    expect(aliproxy.isFastStaleEligible('POST', '/updates/%2e%2e%2fchannel_self')).toBe(false)
    expect(aliproxy.isFastStaleEligible('POST', '/updates/%2e%2e/%ZZ')).toBe(false)
    expect(aliproxy.isFastStaleEligible('POST', '/updates/.')).toBe(false)
    expect(aliproxy.isFastStaleEligible('POST', '/updates/..')).toBe(false)
    expect(aliproxy.isFastStaleEligible('GET', '/x/../stats')).toBe(false)
    expect(aliproxy.isFastStaleEligible('GET', '/./stats')).toBe(false)
    expect(aliproxy.isFastStaleEligible('GET', '/%2e/stats')).toBe(false)
    expect(aliproxy.isFastStaleEligible('GET', '/\\stats')).toBe(false)
    expect(aliproxy.isFastStaleEligible('GET', '/%5cstats')).toBe(false)
    expect(aliproxy.isFastStaleEligible('GET', '/%5Cstats')).toBe(false)

    // Non-read methods on other paths (and malformed percent-encoding doesn't throw)
    expect(aliproxy.isFastStaleEligible('POST', '/other')).toBe(false)
    expect(aliproxy.isFastStaleEligible('POST', '/plugin/other')).toBe(false)
    expect(aliproxy.isFastStaleEligible('PUT', '/updates')).toBe(false)
    expect(aliproxy.isFastStaleEligible('PUT', '/plugin/updates')).toBe(false)
    expect(aliproxy.isFastStaleEligible('DELETE', '/updates')).toBe(false)
    expect(aliproxy.isFastStaleEligible('GET', '/%E0%A4%A')).toBe(true)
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

    // When upstream responds cleanly to /stats or /channel_self, they receive
    // fresh responses immediately, but MUST NOT clear upstreamDegraded set by /updates
    stub.control.mode = 'healthy'
    stub.control.version = 2
    const freshStats = await proxy.handleRequest(statsEvent)
    expect(freshStats.statusCode).toBe(200)
    expect(freshStats.headers['x-aliproxy-cache']).toBe('MISS')
    expect(JSON.parse(freshStats.body).version).toBe(2)
    expect(proxy.isDegraded()).toBe(true)

    const freshChannelSelf = await proxy.handleRequest(channelSelfGet)
    expect(freshChannelSelf.statusCode).toBe(200)
    expect(freshChannelSelf.headers['x-aliproxy-cache']).toBe('MISS')
    expect(JSON.parse(freshChannelSelf.body).version).toBe(2)
    expect(proxy.isDegraded()).toBe(true)

    // Cached /updates inside the probe window still returns fast STALE with 0 upstream hits
    const requestsBeforeStaleUpdates = stub.control.requests.length
    const stillStaleUpdates = await proxy.handleRequest(updatesEvent)
    expect(stillStaleUpdates.headers['x-aliproxy-cache']).toBe('STALE')
    expect(stub.control.requests).toHaveLength(requestsBeforeStaleUpdates)

    // Once the probe interval elapses, an eligible /updates success clears degraded state
    currentTime += 5000
    const recoveredUpdates = await proxy.handleRequest(updatesEvent)
    expect(recoveredUpdates.statusCode).toBe(200)
    expect(recoveredUpdates.headers['x-aliproxy-cache']).toBe('MISS')
    expect(JSON.parse(recoveredUpdates.body).version).toBe(2)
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

  it('aborts a trickling upstream probe via total deadline so recovery is never wedged', async () => {
    const stub = await startStubServer()
    cleanupFns.push(stub.close)

    let currentTime = 1_700_000_000_000
    const proxy = aliproxy.createProxy({
      protocol: 'http:',
      targetHostname: '127.0.0.1',
      targetPort: stub.port,
      clientBudgetMs: 200,
      fetchTimeoutMs: 1000,
      probeIntervalMs: 500,
      now: () => currentTime,
      logger: silentLogger,
    })

    const updatesEvent = makeEvent('POST', '/updates', { app_id: 'com.example.app' })

    // Prime v1 while healthy
    const warm = await proxy.handleRequest(updatesEvent)
    expect(warm.statusCode).toBe(200)
    expect(JSON.parse(warm.body).version).toBe(1)

    // Trip degraded with 503
    stub.control.mode = 'error'
    const tripped = await proxy.handleRequest(updatesEvent)
    expect(tripped.headers['x-aliproxy-cache']).toBe('STALE')
    expect(proxy.isDegraded()).toBe(true)

    // Switch upstream to trickle mode (1 byte every 40ms, never ending)
    stub.control.mode = 'trickle'
    stub.control.trickleIntervalMs = 40
    currentTime += 500

    const probeStart = performance.now()
    const trickledProbeRes = await proxy.handleRequest(updatesEvent)
    const probeElapsedMs = performance.now() - probeStart

    expect(trickledProbeRes.statusCode).toBe(200)
    expect(trickledProbeRes.headers['x-aliproxy-cache']).toBe('STALE')
    // Total deadline (~200ms) must cut off the trickling response instead of hanging forever
    expect(probeElapsedMs).toBeGreaterThanOrEqual(150)
    expect(probeElapsedMs).toBeLessThan(1000)
    expect(proxy.getState().probeInFlight).toBe(false)
    expect(proxy.getState().probeStartedAt).toBe(0)
    expect(proxy.isDegraded()).toBe(true)

    // Upstream recovers: next probe after cooldown restores fresh serving cleanly
    stub.control.mode = 'healthy'
    stub.control.version = 2
    currentTime += 500
    const recovered = await proxy.handleRequest(updatesEvent)
    expect(recovered.statusCode).toBe(200)
    expect(recovered.headers['x-aliproxy-cache']).toBe('MISS')
    expect(JSON.parse(recovered.body).version).toBe(2)
    expect(proxy.isDegraded()).toBe(false)
    expect(proxy.getState().probeInFlight).toBe(false)
  })

  it('expires wedged probeInFlight via probeStartedAt without letting the old probe clobber a newer probe', async () => {
    interface DeferredCall {
      req: EventEmitter & { write: () => void, end: () => void, destroy: () => void }
      resolveResponse: (statusCode: number, body: string) => void
      rejectError: (err: Error) => void
    }

    const deferredCalls: DeferredCall[] = []
    const mockRequestFn = ((_options: unknown, cb: (res: unknown) => void) => {
      const req = Object.assign(new EventEmitter(), {
        write: () => {},
        end: () => {},
        destroy: () => {},
      })
      const call: DeferredCall = {
        req,
        resolveResponse: (statusCode: number, body: string) => {
          const res = Object.assign(new EventEmitter(), {
            statusCode,
            headers: { 'content-type': 'application/json' },
            complete: true,
          })
          cb(res)
          res.emit('data', Buffer.from(body))
          res.emit('end')
        },
        rejectError: (err: Error) => {
          req.emit('error', err)
        },
      }
      deferredCalls.push(call)
      return req
    }) as unknown as typeof http.request

    let currentTime = 1_700_000_000_000
    const proxy = aliproxy.createProxy({
      protocol: 'http:',
      targetHostname: '127.0.0.1',
      targetPort: 80,
      requestFn: mockRequestFn,
      clientBudgetMs: 60_000,
      fetchTimeoutMs: 15_000,
      probeIntervalMs: 5000,
      now: () => currentTime,
      logger: silentLogger,
    })

    const updatesEvent = makeEvent('POST', '/updates', { app_id: 'com.example.app' })

    // Prime v1
    const pWarm = proxy.handleRequest(updatesEvent)
    deferredCalls[0].resolveResponse(200, JSON.stringify({ version: 1 }))
    expect(JSON.parse((await pWarm).body).version).toBe(1)

    // Trip degraded with 503
    const pTrip = proxy.handleRequest(updatesEvent)
    deferredCalls[1].resolveResponse(503, 'unavailable')
    expect((await pTrip).headers['x-aliproxy-cache']).toBe('STALE')
    expect(proxy.isDegraded()).toBe(true)

    // Start Probe #1 and leave it hanging in-flight
    currentTime += 5000
    const pProbe1 = proxy.handleRequest(updatesEvent)
    expect(deferredCalls).toHaveLength(3)
    expect(proxy.getState().probeInFlight).toBe(true)
    expect(proxy.getState().probeStartedAt).toBe(currentTime)

    // Before fetchTimeoutMs, concurrent request sees probeInFlight and returns STALE
    currentTime += 10_000
    const midStale = await proxy.handleRequest(updatesEvent)
    expect(midStale.headers['x-aliproxy-cache']).toBe('STALE')
    expect(deferredCalls).toHaveLength(3)

    // Once probeStartedAt exceeds fetchTimeoutMs (15s), guard expires and Probe #2 starts
    currentTime += 5000
    const pProbe2 = proxy.handleRequest(updatesEvent)
    expect(deferredCalls).toHaveLength(4)
    expect(proxy.getState().probeInFlight).toBe(true)
    expect(proxy.getState().probeStartedAt).toBe(currentTime)

    // Old expired Probe #1 finally fails: its finally must NOT clobber Probe #2's probeInFlight!
    deferredCalls[2].rejectError(new Error('late probe 1 failure'))
    const probe1Res = await pProbe1
    expect(probe1Res.headers['x-aliproxy-cache']).toBe('STALE')
    expect(proxy.getState().probeInFlight).toBe(true)
    expect(proxy.getState().probeStartedAt).toBe(currentTime)

    // Concurrent request during Probe #2 still respects Probe #2's singleflight guard
    const duringProbe2 = await proxy.handleRequest(updatesEvent)
    expect(duringProbe2.headers['x-aliproxy-cache']).toBe('STALE')
    expect(deferredCalls).toHaveLength(4)

    // Probe #2 succeeds -> clears degraded and resets probeInFlight cleanly
    deferredCalls[3].resolveResponse(200, JSON.stringify({ version: 2 }))
    const probe2Res = await pProbe2
    expect(probe2Res.headers['x-aliproxy-cache']).toBe('MISS')
    expect(JSON.parse(probe2Res.body).version).toBe(2)
    expect(proxy.isDegraded()).toBe(false)
    expect(proxy.getState().probeInFlight).toBe(false)
    expect(proxy.getState().probeStartedAt).toBe(0)

    // Backward clock step while a probe is in-flight also expires the guard cleanly
    const pTrip2 = proxy.handleRequest(updatesEvent)
    deferredCalls[4].resolveResponse(503, 'unavailable')
    await pTrip2
    expect(proxy.isDegraded()).toBe(true)

    currentTime += 5000
    const pProbe3 = proxy.handleRequest(updatesEvent)
    expect(deferredCalls).toHaveLength(6)
    expect(proxy.getState().probeInFlight).toBe(true)

    // Step clock backward by 60s -> expires probeInFlight and clamps lastProbeAt
    currentTime -= 60_000
    const clampedStale = await proxy.handleRequest(updatesEvent)
    expect(clampedStale.headers['x-aliproxy-cache']).toBe('STALE')
    expect(proxy.getState().probeInFlight).toBe(false)
    expect(proxy.getState().probeStartedAt).toBe(0)

    // 5s later, Probe #4 can launch and recover even before Probe #3 settles
    currentTime += 5000
    const pProbe4 = proxy.handleRequest(updatesEvent)
    expect(deferredCalls).toHaveLength(7)
    expect(proxy.getState().probeInFlight).toBe(true)

    deferredCalls[6].resolveResponse(200, JSON.stringify({ version: 3 }))
    const probe4Res = await pProbe4
    expect(probe4Res.headers['x-aliproxy-cache']).toBe('MISS')
    expect(JSON.parse(probe4Res.body).version).toBe(3)
    expect(proxy.isDegraded()).toBe(false)

    // Late failure of expired Probe #3 must NOT re-trip upstreamDegraded after Probe #4 recovered
    deferredCalls[5].rejectError(new Error('late probe 3 failure'))
    const probe3Res = await pProbe3
    expect(probe3Res.headers['x-aliproxy-cache']).toBe('STALE')
    expect(proxy.isDegraded()).toBe(false)
    expect(proxy.getState().probeInFlight).toBe(false)
  })

  it('does not let /stats or /channel_self 5xx failures trip upstreamDegraded for healthy /updates', async () => {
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
    const pluginStatsEvent = makeEvent('POST', '/plugin/stats', { action: 'set', app_id: 'com.example.app' })
    const channelSelfEvent = makeEvent('GET', '/channel_self?device_id=dev-1')

    // Prime /updates cache with v1
    const warmUpdates = await proxy.handleRequest(updatesEvent)
    expect(warmUpdates.statusCode).toBe(200)
    expect(warmUpdates.headers['x-aliproxy-cache']).toBe('MISS')
    expect(JSON.parse(warmUpdates.body).version).toBe(1)

    // /stats starts returning 500 while /updates stays healthy on v2
    stub.control.version = 2
    stub.control.failPathPrefix = '/stats'
    const failedStats = await proxy.handleRequest(statsEvent)
    expect(failedStats.statusCode).toBe(502)
    expect(proxy.isDegraded()).toBe(false)

    // /updates MUST revalidate fresh against upstream (MISS, v2), NOT serve stale v1
    currentTime += 100
    const freshUpdates1 = await proxy.handleRequest(updatesEvent)
    expect(freshUpdates1.statusCode).toBe(200)
    expect(freshUpdates1.headers['x-aliproxy-cache']).toBe('MISS')
    expect(JSON.parse(freshUpdates1.body).version).toBe(2)
    expect(proxy.isDegraded()).toBe(false)

    // /plugin/stats and /channel_self 500s also never trip upstreamDegraded
    stub.control.version = 3
    stub.control.failPathPrefix = '/plugin/stats'
    await proxy.handleRequest(pluginStatsEvent)
    expect(proxy.isDegraded()).toBe(false)

    stub.control.failPathPrefix = '/channel_self'
    await proxy.handleRequest(channelSelfEvent)
    expect(proxy.isDegraded()).toBe(false)

    currentTime += 100
    const freshUpdates2 = await proxy.handleRequest(updatesEvent)
    expect(freshUpdates2.statusCode).toBe(200)
    expect(freshUpdates2.headers['x-aliproxy-cache']).toBe('MISS')
    expect(JSON.parse(freshUpdates2.body).version).toBe(3)
    expect(proxy.isDegraded()).toBe(false)
  })

  it('does not let unrelated GET routes (/ok, /latency, uncached GETs) trip or clear upstreamDegraded for /updates', async () => {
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
    const okEvent = makeEvent('GET', '/ok')
    const pluginOkEvent = makeEvent('GET', '/plugin/ok')
    const latencyEvent = makeEvent('GET', '/latency')
    const unrelatedUncachedEvent = makeEvent('GET', '/unrelated-status')

    // Prime /updates (v1) and also warm /ok to prove even cached /ok never affects degraded state
    await proxy.handleRequest(updatesEvent)
    await proxy.handleRequest(okEvent)
    expect(proxy.isDegraded()).toBe(false)

    // 500s on /ok, /plugin/ok, /latency, and an uncached unrelated GET must NOT trip upstreamDegraded
    stub.control.version = 2
    stub.control.failPathPrefix = '/ok'
    await proxy.handleRequest(okEvent)
    expect(proxy.isDegraded()).toBe(false)

    stub.control.failPathPrefix = '/plugin/ok'
    await proxy.handleRequest(pluginOkEvent)
    expect(proxy.isDegraded()).toBe(false)

    stub.control.failPathPrefix = '/latency'
    await proxy.handleRequest(latencyEvent)
    expect(proxy.isDegraded()).toBe(false)

    stub.control.failPathPrefix = '/unrelated-status'
    const failedUnrelated = await proxy.handleRequest(unrelatedUncachedEvent)
    expect(failedUnrelated.statusCode).toBe(502)
    expect(proxy.isDegraded()).toBe(false)

    // Healthy /updates still revalidates fresh (MISS, v2)
    stub.control.failPathPrefix = null
    currentTime += 100
    const freshUpdates = await proxy.handleRequest(updatesEvent)
    expect(freshUpdates.statusCode).toBe(200)
    expect(freshUpdates.headers['x-aliproxy-cache']).toBe('MISS')
    expect(JSON.parse(freshUpdates.body).version).toBe(2)

    // Now trip degraded via /updates failing
    stub.control.failPathPrefix = '/updates'
    const tripped = await proxy.handleRequest(updatesEvent)
    expect(tripped.headers['x-aliproxy-cache']).toBe('STALE')
    expect(proxy.isDegraded()).toBe(true)

    // Healthy 200 responses on /ok, /latency, and an uncached unrelated GET must NOT clear upstreamDegraded
    stub.control.version = 3
    const ok200 = await proxy.handleRequest(okEvent)
    expect(ok200.statusCode).toBe(200)
    expect(ok200.headers['x-aliproxy-cache']).toBe('MISS')
    expect(proxy.isDegraded()).toBe(true)

    const latency200 = await proxy.handleRequest(latencyEvent)
    expect(latency200.statusCode).toBe(200)
    expect(proxy.isDegraded()).toBe(true)

    const unrelated200 = await proxy.handleRequest(makeEvent('GET', '/another-uncached-route'))
    expect(unrelated200.statusCode).toBe(200)
    expect(proxy.isDegraded()).toBe(true)

    // /updates still gets fast STALE inside the probe window (zero upstream hits)
    const countBefore = stub.control.requests.length
    const fastStale = await proxy.handleRequest(updatesEvent)
    expect(fastStale.headers['x-aliproxy-cache']).toBe('STALE')
    expect(stub.control.requests).toHaveLength(countBefore)

    // Once /updates recovers after the probe interval, degraded state clears cleanly
    stub.control.failPathPrefix = null
    currentTime += 5000
    const recovered = await proxy.handleRequest(updatesEvent)
    expect(recovered.statusCode).toBe(200)
    expect(recovered.headers['x-aliproxy-cache']).toBe('MISS')
    expect(JSON.parse(recovered.body).version).toBe(3)
    expect(proxy.isDegraded()).toBe(false)
  })

  it('keeps inactivity-timeout semantics for uncached streaming responses while enforcing a hard deadline on probes', async () => {
    const stub = await startStubServer()
    cleanupFns.push(stub.close)

    let currentTime = 1_700_000_000_000
    const proxy = aliproxy.createProxy({
      protocol: 'http:',
      targetHostname: '127.0.0.1',
      targetPort: stub.port,
      clientBudgetMs: 180,
      fetchTimeoutMs: 180,
      probeIntervalMs: 500,
      now: () => currentTime,
      logger: silentLogger,
    })

    // Ordinary uncached streaming response: 6 chunks * 45ms = ~270ms > 180ms fetchTimeoutMs,
    // with each chunk well within the 180ms inactivity timeout -> MUST succeed with 200
    stub.control.mode = 'slow-stream'
    stub.control.trickleIntervalMs = 45
    stub.control.slowStreamChunks = 6
    stub.control.version = 7

    const streamStart = performance.now()
    const streamRes = await proxy.handleRequest(makeEvent('GET', '/files/streamed.json'))
    const streamElapsedMs = performance.now() - streamStart

    expect(streamRes.statusCode).toBe(200)
    expect(streamRes.headers['x-aliproxy-cache']).toBe('MISS')
    expect(JSON.parse(streamRes.body)).toEqual({ chunks: [1, 2, 3, 4, 5, 6], version: 7 })
    expect(streamElapsedMs).toBeGreaterThanOrEqual(220)

    // Idle hanging uncached request STILL times out after ~180ms inactivity and returns 502
    stub.control.mode = 'hang'
    const hangStart = performance.now()
    const hangRes = await proxy.handleRequest(makeEvent('GET', '/files/hung.json'))
    const hangElapsedMs = performance.now() - hangStart

    expect(hangRes.statusCode).toBe(502)
    expect(hangElapsedMs).toBeGreaterThanOrEqual(150)
    expect(hangElapsedMs).toBeLessThan(1000)
  })

  it('does not let a late failure from an uncached /updates request started before recovery re-trip upstreamDegraded', async () => {
    interface DeferredCall {
      req: EventEmitter & { write: () => void, end: () => void, destroy: () => void }
      resolveResponse: (statusCode: number, body: string) => void
      triggerTimeout: () => void
      rejectError: (err: Error) => void
    }

    const deferredCalls: DeferredCall[] = []
    const mockRequestFn = ((_options: unknown, cb: (res: unknown) => void) => {
      const req = Object.assign(new EventEmitter(), {
        write: () => {},
        end: () => {},
        destroy: () => {},
      })
      const call: DeferredCall = {
        req,
        resolveResponse: (statusCode: number, body: string) => {
          const res = Object.assign(new EventEmitter(), {
            statusCode,
            headers: { 'content-type': 'application/json' },
            complete: true,
          })
          cb(res)
          res.emit('data', Buffer.from(body))
          res.emit('end')
        },
        triggerTimeout: () => {
          req.emit('timeout')
        },
        rejectError: (err: Error) => {
          req.emit('error', err)
        },
      }
      deferredCalls.push(call)
      return req
    }) as unknown as typeof http.request

    let currentTime = 1_700_000_000_000
    const proxy = aliproxy.createProxy({
      protocol: 'http:',
      targetHostname: '127.0.0.1',
      targetPort: 80,
      requestFn: mockRequestFn,
      clientBudgetMs: 2500,
      fetchTimeoutMs: 15_000,
      probeIntervalMs: 5000,
      now: () => currentTime,
      logger: silentLogger,
    })

    const cachedUpdatesEvent = makeEvent('POST', '/updates', { app_id: 'com.example.cached' })
    const uncachedOutageEvent = makeEvent('POST', '/updates', { app_id: 'com.example.uncached-outage' })
    const uncachedPreOutageEvent = makeEvent('POST', '/updates', { app_id: 'com.example.uncached-pre-outage' })

    // Prime cached /updates with v1
    const pWarm = proxy.handleRequest(cachedUpdatesEvent)
    deferredCalls[0].resolveResponse(200, JSON.stringify({ version: 1 }))
    const warmRes = await pWarm
    expect(warmRes.statusCode).toBe(200)
    expect(warmRes.headers['x-aliproxy-cache']).toBe('MISS')
    expect(proxy.isDegraded()).toBe(false)
    expect(proxy.getState().degradedRecoveryEpoch).toBe(0)

    // Trip degraded with 503 on cached /updates
    const pTrip = proxy.handleRequest(cachedUpdatesEvent)
    deferredCalls[1].resolveResponse(503, 'service unavailable')
    const tripRes = await pTrip
    expect(tripRes.headers['x-aliproxy-cache']).toBe('STALE')
    expect(proxy.isDegraded()).toBe(true)

    // Start an uncached /updates request during the outage; it stays in-flight (up to 15s)
    const pUncachedDuringOutage = proxy.handleRequest(uncachedOutageEvent)
    expect(deferredCalls).toHaveLength(3)

    // After probeIntervalMs (5s), a cached /updates probe succeeds and recovers the proxy
    currentTime += 5000
    const pProbe = proxy.handleRequest(cachedUpdatesEvent)
    expect(deferredCalls).toHaveLength(4)
    deferredCalls[3].resolveResponse(200, JSON.stringify({ version: 2 }))
    const probeRes = await pProbe
    expect(probeRes.statusCode).toBe(200)
    expect(probeRes.headers['x-aliproxy-cache']).toBe('MISS')
    expect(JSON.parse(probeRes.body).version).toBe(2)
    expect(proxy.isDegraded()).toBe(false)
    expect(proxy.getState().degradedRecoveryEpoch).toBe(1)

    // Now the older uncached /updates request from the outage finally times out
    deferredCalls[2].triggerTimeout()
    const staleUncachedRes = await pUncachedDuringOutage
    expect(staleUncachedRes.statusCode).toBe(502)
    expect(staleUncachedRes.headers['x-aliproxy-cache']).toBe('MISS')

    // Proxy MUST NOT re-trip degraded state
    expect(proxy.isDegraded()).toBe(false)
    expect(proxy.getState().degradedRecoveryEpoch).toBe(1)

    // Subsequent cached /updates read immediately hits upstream fresh (MISS, v3), NOT STALE
    const pFreshAfterLateTimeout = proxy.handleRequest(cachedUpdatesEvent)
    expect(deferredCalls).toHaveLength(5)
    deferredCalls[4].resolveResponse(200, JSON.stringify({ version: 3 }))
    const freshRes = await pFreshAfterLateTimeout
    expect(freshRes.statusCode).toBe(200)
    expect(freshRes.headers['x-aliproxy-cache']).toBe('MISS')
    expect(JSON.parse(freshRes.body).version).toBe(3)
    expect(proxy.isDegraded()).toBe(false)

    // An uncached /updates started while healthy before a new outage + recovery also cannot re-trip after recovery
    const pUncachedPreOutage = proxy.handleRequest(uncachedPreOutageEvent)
    expect(deferredCalls).toHaveLength(6)

    // New outage starts and trips degraded
    const pTrip2 = proxy.handleRequest(cachedUpdatesEvent)
    expect(deferredCalls).toHaveLength(7)
    deferredCalls[6].resolveResponse(503, 'service unavailable')
    const trip2Res = await pTrip2
    expect(trip2Res.headers['x-aliproxy-cache']).toBe('STALE')
    expect(proxy.isDegraded()).toBe(true)

    // Recovery probe clears the new outage (epoch increments to 2)
    currentTime += 5000
    const pProbe2 = proxy.handleRequest(cachedUpdatesEvent)
    expect(deferredCalls).toHaveLength(8)
    deferredCalls[7].resolveResponse(200, JSON.stringify({ version: 4 }))
    await pProbe2
    expect(proxy.isDegraded()).toBe(false)
    expect(proxy.getState().degradedRecoveryEpoch).toBe(2)

    // Late failure of the pre-outage uncached request does NOT re-trip degraded
    deferredCalls[5].rejectError(new Error('late pre-outage failure'))
    const preOutageRes = await pUncachedPreOutage
    expect(preOutageRes.statusCode).toBe(502)
    expect(proxy.isDegraded()).toBe(false)

    // Next cached read stays fresh (MISS, v5)
    const pFreshAfterPreOutage = proxy.handleRequest(cachedUpdatesEvent)
    expect(deferredCalls).toHaveLength(9)
    deferredCalls[8].resolveResponse(200, JSON.stringify({ version: 5 }))
    const freshAfterPreOutage = await pFreshAfterPreOutage
    expect(freshAfterPreOutage.statusCode).toBe(200)
    expect(freshAfterPreOutage.headers['x-aliproxy-cache']).toBe('MISS')
    expect(JSON.parse(freshAfterPreOutage.body).version).toBe(5)
  })
})
