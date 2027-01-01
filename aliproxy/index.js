// index.js
// Alibaba FC HTTP Trigger with Event Function
// Proxies updater.capgo.com.cn with stale-while-revalidate cache.
// After an upstream timeout/error, serve cached JSON/files until a
// revalidate succeeds.
//
// Important: FC freezes the instance after the HTTP response is returned, so
// revalidation must finish inside this request (within CLIENT_BUDGET_MS). Do
// not wait for a full upstream timeout and then answer — Capgo clients already
// abandon around 3s.
const { Buffer } = require('node:buffer')
const crypto = require('node:crypto')
const http = require('node:http')
const https = require('node:https')

const TARGET_HOST = 'updater.capgo.com.cn'
const CLIENT_BUDGET_MS = 2500
const FETCH_TIMEOUT_MS = 15000
const PROBE_INTERVAL_MS = 5000
const MAX_ENTRY_BYTES = 2 * 1024 * 1024
const MAX_TOTAL_CACHE_BYTES = 20 * 1024 * 1024
const MAX_MEMORY_ENTRIES = 200

/**
 * @typedef {{
 *   statusCode: number,
 *   headers: Record<string, string | string[] | undefined>,
 *   body: string,
 *   isBase64Encoded: boolean,
 *   cachedAt: number,
 *   byteLength: number,
 * }} CacheEntry
 */

/**
 * Safely decode percent-encoding in a pathname without throwing on malformed
 * escape sequences. Falls back to per-segment decoding if the full string has
 * a stray malformed `%` sequence alongside valid escapes like `/%73tats/%ZZ`.
 * @param {string} pathPart
 */
function safeDecodePathname(pathPart) {
  try {
    return decodeURIComponent(pathPart)
  }
  catch {
    return pathPart
      .split('/')
      .map((segment) => {
        try {
          return decodeURIComponent(segment)
        }
        catch {
          return segment
        }
      })
      .join('/')
  }
}

const EXCLUDED_FAST_STALE_PREFIXES = [
  '/stats',
  '/channel_self',
  '/ok',
  '/latency',
  '/serving_policy',
  '/plugin_state',
  '/cache_purge_local',
]

/**
 * Extract the pathname portion before `?` or `#`.
 * @param {string} reqPath
 */
function extractRawPathname(reqPath) {
  const raw = String(reqPath || '/')
  let end = raw.length
  const qIdx = raw.indexOf('?')
  if (qIdx !== -1 && qIdx < end)
    end = qIdx
  const hIdx = raw.indexOf('#')
  if (hIdx !== -1 && hIdx < end)
    end = hIdx
  return end === 0 ? '/' : raw.slice(0, end)
}

/**
 * Reject backslashes and `.` / `..` segments so path traversal or separator
 * ambiguity can never bypass fast-stale route exclusions.
 * Strictly linear scan with no regular expressions.
 * @param {string} decodedPathname
 */
function hasUnsafePathSyntax(decodedPathname) {
  if (decodedPathname.includes('\\'))
    return true
  const segments = decodedPathname.split('/')
  for (let i = 0; i < segments.length; i += 1) {
    if (segments[i] === '.' || segments[i] === '..')
      return true
  }
  return false
}

/**
 * Normalize a request path to a decoded, lowercase pathname without
 * query/fragment, collapsed slashes, or trailing slash (except root `/`).
 * Returns `null` when the decoded pathname contains `\` or `.` / `..` segments.
 * @param {string} reqPath
 */
function normalizePathname(reqPath) {
  const rawPathname = extractRawPathname(reqPath)
  const decoded = safeDecodePathname(rawPathname)
  if (hasUnsafePathSyntax(decoded))
    return null

  let collapsed = ''
  let prevSlash = false
  for (let i = 0; i < decoded.length; i += 1) {
    const ch = decoded[i]
    if (ch === '/') {
      if (!prevSlash) {
        collapsed += '/'
        prevSlash = true
      }
    }
    else {
      if (collapsed.length === 0)
        collapsed = '/'
      collapsed += ch
      prevSlash = false
    }
  }
  if (collapsed.length === 0)
    return '/'

  let trimEnd = collapsed.length
  while (trimEnd > 1 && collapsed[trimEnd - 1] === '/')
    trimEnd -= 1
  return collapsed.slice(0, trimEnd).toLowerCase()
}

/**
 * Strip the legacy `/plugin` mount prefix (e.g. `/plugin/updates` -> `/updates`)
 * without matching unrelated prefixes such as `/plugins` or `/plugin_state`.
 * @param {string} pathname
 */
function stripPluginPrefix(pathname) {
  if (pathname.startsWith('/plugin/'))
    return pathname.slice('/plugin'.length)
  return pathname
}

/**
 * Match a route prefix on exact path or path segment boundary (`/`).
 * @param {string} routePath
 * @param {string} prefix
 */
function matchesRoutePrefix(routePath, prefix) {
  return routePath === prefix || routePath.startsWith(`${prefix}/`)
}

/**
 * Write/override/telemetry, healthcheck, latency, and control endpoints must
 * never be short-circuited by degraded fast-stale serving or affect degraded
 * state for `/updates`.
 * @param {string} pathname
 */
function isExcludedFromFastStale(pathname) {
  const routePath = stripPluginPrefix(pathname)
  for (let i = 0; i < EXCLUDED_FAST_STALE_PREFIXES.length; i += 1) {
    if (matchesRoutePrefix(routePath, EXCLUDED_FAST_STALE_PREFIXES[i]))
      return true
  }
  return false
}

/**
 * Returns true when `routePath` (already normalized & `/plugin`-stripped)
 * targets the `/updates` endpoint.
 * @param {string} routePath
 */
function isUpdatesPath(routePath) {
  return matchesRoutePrefix(routePath, '/updates')
}

/**
 * Eligible reads for immediate degraded STALE serving:
 * - `GET` requests (excluding `/stats`, `/channel_self`, `/ok`, `/latency`,
 *   `/serving_policy`, `/plugin_state`, `/cache_purge_local`, `/plugin/*`
 *   aliases, and paths containing `\` or `.` / `..` segments)
 * - `POST` requests to `/updates` (and `/plugin/updates`)
 * @param {string} method
 * @param {string} reqPath
 */
function isFastStaleEligible(method, reqPath) {
  const normalized = normalizePathname(reqPath)
  if (normalized === null)
    return false

  const upperMethod = String(method || '').toUpperCase()
  const routePath = stripPluginPrefix(normalized)

  if (isExcludedFromFastStale(routePath))
    return false

  if (upperMethod === 'GET')
    return true

  if (isUpdatesPath(routePath))
    return upperMethod === 'POST'

  return false
}

function entryByteLength(entry) {
  return entry.byteLength ?? Buffer.byteLength(entry.body, entry.isBase64Encoded ? 'base64' : 'utf8')
}

/**
 * @param {string} method
 * @param {string} reqPath
 * @param {Buffer | null} bodyBuffer
 */
function makeCacheKey(method, reqPath, bodyBuffer) {
  const bodyHash = bodyBuffer?.length
    ? crypto.createHash('sha256').update(bodyBuffer).digest('hex')
    : ''
  return `${method.toUpperCase()} ${reqPath} ${bodyHash}`
}

/**
 * @param {Record<string, string | string[] | undefined>} headers
 */
function sanitizeResponseHeaders(headers) {
  const skip = new Set([
    'connection',
    'keep-alive',
    'transfer-encoding',
    'content-length',
    'set-cookie',
  ])
  /** @type {Record<string, string | string[] | undefined>} */
  const out = {}
  for (const [k, v] of Object.entries(headers || {})) {
    if (!skip.has(k.toLowerCase()))
      out[k] = v
  }
  out['access-control-allow-origin'] = '*'
  return out
}

/**
 * @param {CacheEntry} entry
 * @param {'HIT' | 'STALE'} cacheState
 */
function respondFromCache(entry, cacheState) {
  return {
    statusCode: entry.statusCode,
    headers: {
      ...sanitizeResponseHeaders(entry.headers),
      'x-aliproxy-cache': cacheState,
      'x-aliproxy-cached-at': String(entry.cachedAt),
    },
    body: entry.body,
    isBase64Encoded: entry.isBase64Encoded,
  }
}

function isUpstreamUsable(result) {
  return result.ok && result.statusCode < 500
}

/**
 * @param {{ statusCode: number, headers: any, body: Buffer }} upstream
 */
function buildProxyResponse(upstream) {
  const encoding = upstream.headers['content-encoding']
  const isCompressed = encoding === 'gzip' || encoding === 'deflate' || encoding === 'br' || encoding === 'zstd'
  const isTextResponse = !isCompressed && /^(?:text\/|application\/(?:json|javascript|xml))/.test(
    upstream.headers['content-type'] || '',
  )
  const body = isTextResponse ? upstream.body.toString('utf8') : upstream.body.toString('base64')
  const isBase64Encoded = !isTextResponse

  return {
    statusCode: upstream.statusCode,
    headers: {
      ...sanitizeResponseHeaders(upstream.headers),
      'x-aliproxy-cache': 'MISS',
    },
    body,
    isBase64Encoded,
  }
}

function parseRequestData(event) {
  if (Buffer.isBuffer(event))
    return JSON.parse(event.toString('utf8'))
  if (typeof event === 'string')
    return JSON.parse(event)
  return event
}

function upstreamErrorResponse() {
  return {
    statusCode: 502,
    headers: {
      'content-type': 'text/plain',
      'x-aliproxy-cache': 'MISS',
      'x-aliproxy-degraded': '1',
    },
    body: 'upstream error',
  }
}

/**
 * Create an isolated proxy instance (default instance is exported as `exports.handler`).
 * @param {{
 *   targetHost?: string,
 *   targetHostname?: string,
 *   targetPort?: number,
 *   protocol?: 'http:' | 'https:',
 *   requestFn?: typeof https.request | typeof http.request,
 *   clientBudgetMs?: number,
 *   fetchTimeoutMs?: number,
 *   probeIntervalMs?: number,
 *   maxEntryBytes?: number,
 *   maxTotalCacheBytes?: number,
 *   maxMemoryEntries?: number,
 *   now?: () => number,
 *   logger?: Pick<Console, 'log' | 'error'>,
 * }} [config]
 */
function createProxy(config = {}) {
  const targetHost = config.targetHost ?? TARGET_HOST
  const targetHostname = config.targetHostname ?? targetHost
  const targetProtocol = config.protocol ?? 'https:'
  const targetPort = config.targetPort ?? (targetProtocol === 'http:' ? 80 : 443)
  const requestFn = config.requestFn ?? (targetProtocol === 'http:' ? http.request : https.request)
  const clientBudgetMs = config.clientBudgetMs ?? CLIENT_BUDGET_MS
  const fetchTimeoutMs = config.fetchTimeoutMs ?? FETCH_TIMEOUT_MS
  const probeIntervalMs = config.probeIntervalMs ?? PROBE_INTERVAL_MS
  const maxEntryBytes = config.maxEntryBytes ?? MAX_ENTRY_BYTES
  const maxTotalCacheBytes = config.maxTotalCacheBytes ?? MAX_TOTAL_CACHE_BYTES
  const maxMemoryEntries = config.maxMemoryEntries ?? MAX_MEMORY_ENTRIES
  const now = config.now ?? Date.now
  const logger = config.logger ?? console

  /** @type {Map<string, CacheEntry>} */
  const memoryCache = new Map()
  let memoryCacheBytes = 0
  let upstreamDegraded = false
  let lastProbeAt = 0
  let probeInFlight = false
  let probeStartedAt = 0
  let probeTokenSeq = 0
  let activeProbeToken = 0
  let degradedRecoveryEpoch = 0

  function isDegraded() {
    return upstreamDegraded
  }

  function setDegraded(value, { updateProbeTimestamp = false } = {}) {
    if (value) {
      if (!upstreamDegraded || updateProbeTimestamp)
        lastProbeAt = now()
      upstreamDegraded = true
    }
    else {
      if (upstreamDegraded)
        degradedRecoveryEpoch += 1
      upstreamDegraded = false
      lastProbeAt = 0
    }
  }

  /**
   * @param {string} key
   * @returns {CacheEntry | null}
   */
  function getCache(key) {
    const mem = memoryCache.get(key)
    if (!mem)
      return null
    memoryCache.delete(key)
    memoryCache.set(key, mem)
    return mem
  }

  function trimMemoryCache() {
    while (
      memoryCache.size > maxMemoryEntries
      || memoryCacheBytes > maxTotalCacheBytes
    ) {
      const oldest = memoryCache.keys().next().value
      if (oldest === undefined)
        break
      const oldestEntry = memoryCache.get(oldest)
      if (oldestEntry)
        memoryCacheBytes -= entryByteLength(oldestEntry)
      memoryCache.delete(oldest)
    }
  }

  /**
   * @param {string} key
   * @param {CacheEntry} entry
   */
  function setCache(key, entry) {
    if (entry.byteLength > maxEntryBytes) {
      logger.log('[CACHE] skip oversized entry', { key: key.slice(0, 120), bodyBytes: entry.byteLength })
      return
    }

    const previous = memoryCache.get(key)
    if (previous)
      memoryCacheBytes -= entryByteLength(previous)

    memoryCache.set(key, entry)
    memoryCacheBytes += entry.byteLength
    trimMemoryCache()
  }

  /**
   * @param {import('https').RequestOptions} options
   * @param {Buffer | null} bodyBuffer
   * @param {number} timeoutMs
   * @param {{ enforceTotalDeadline?: boolean }} [fetchOptions]
   */
  function fetchUpstream(options, bodyBuffer, timeoutMs, { enforceTotalDeadline = false } = {}) {
    return new Promise((resolve) => {
      let settled = false
      /** @type {ReturnType<typeof setTimeout> | null} */
      let deadlineTimer = null
      /** @type {import('http').ClientRequest | null} */
      let req = null

      const clearDeadline = () => {
        if (deadlineTimer !== null) {
          clearTimeout(deadlineTimer)
          deadlineTimer = null
        }
      }

      const fail = (err, timeout = false) => {
        if (settled)
          return
        settled = true
        clearDeadline()
        resolve({ ok: false, error: err, timeout })
      }

      req = requestFn({ ...options, timeout: timeoutMs }, (res) => {
        const chunks = []
        res.on('data', d => chunks.push(d))
        res.on('error', err => fail(err, false))
        res.on('end', () => {
          if (settled)
            return
          settled = true
          clearDeadline()
          resolve({
            ok: true,
            statusCode: res.statusCode || 502,
            headers: res.headers,
            body: Buffer.concat(chunks),
          })
        })
        res.on('close', () => {
          if (!settled && !res.complete)
            fail(new Error('upstream response closed prematurely'), false)
        })
      })

      if (enforceTotalDeadline) {
        // Enforce a total wall-clock deadline in addition to socket inactivity
        // timeout so a trickling upstream response cannot hold a recovery probe
        // open or exceed the cached client budget. Ordinary uncached requests
        // keep socket inactivity-timeout semantics so legitimate slow streams
        // are not cut off mid-transfer.
        deadlineTimer = setTimeout(() => {
          if (settled)
            return
          req?.destroy()
          fail(new Error(`upstream timeout after ${timeoutMs}ms`), true)
        }, timeoutMs)
      }

      req.on('timeout', () => {
        req.destroy()
        fail(new Error(`upstream timeout after ${timeoutMs}ms`), true)
      })
      req.on('error', err => fail(err, false))

      try {
        if (bodyBuffer)
          req.write(bodyBuffer)
        req.end()
      }
      catch (err) {
        clearDeadline()
        throw err
      }
    })
  }

  /**
   * @param {string} key
   * @param {ReturnType<typeof buildProxyResponse>} response
   * @param {any} upstreamHeaders
   */
  function maybeCacheResponse(key, response, upstreamHeaders) {
    if (response.statusCode < 200 || response.statusCode >= 300)
      return

    setCache(key, {
      statusCode: response.statusCode,
      headers: sanitizeResponseHeaders(upstreamHeaders),
      body: response.body,
      isBase64Encoded: response.isBase64Encoded,
      cachedAt: now(),
      byteLength: Buffer.byteLength(response.body, response.isBase64Encoded ? 'base64' : 'utf8'),
    })
  }

  function buildUpstreamRequest(requestData) {
    const method = requestData.requestContext?.http?.method || requestData.httpMethod || 'POST'
    const reqPath = requestData.rawPath || requestData.path || '/'
    const headers = requestData.headers || {}
    const bodyString = requestData.body || ''

    const proxyHeaders = { ...headers, host: targetHost }
    if (!proxyHeaders['user-agent'])
      proxyHeaders['user-agent'] = 'CapgoAlibabaProxy/1.0'

    let bodyBuffer = null
    if (bodyString) {
      bodyBuffer = requestData.isBase64Encoded
        ? Buffer.from(bodyString, 'base64')
        : Buffer.from(bodyString, 'utf8')
      proxyHeaders['content-length'] = bodyBuffer.length
    }

    return {
      method,
      reqPath,
      bodyBuffer,
      options: {
        hostname: targetHostname,
        port: targetPort,
        path: reqPath,
        method,
        headers: proxyHeaders,
      },
    }
  }

  function storeFreshUpstream(cacheKey, result, canClearDegraded) {
    const response = buildProxyResponse(result)
    maybeCacheResponse(cacheKey, response, result.headers)
    if (canClearDegraded)
      setDegraded(false)
    return response
  }

  async function handleRequest(event) {
    const requestData = parseRequestData(event)
    const { method, reqPath, bodyBuffer, options } = buildUpstreamRequest(requestData)
    const cacheKey = makeCacheKey(method, reqPath, bodyBuffer)
    const cached = getCache(cacheKey)
    const degraded = isDegraded()
    const normalizedPath = normalizePathname(reqPath)
    const routePath = normalizedPath === null ? null : stripPluginPrefix(normalizedPath)
    const eligibleForFastStale = isFastStaleEligible(method, reqPath)
    const isUpdatesRequest = eligibleForFastStale && routePath !== null && isUpdatesPath(routePath)
    // Only `/updates` requests and already-cached fast-stale-eligible reads may
    // trip or clear `upstreamDegraded`; excluded endpoints (`/stats`,
    // `/channel_self`, `/ok`, `/latency`, etc.) and uncached unrelated GETs
    // never interfere with degraded state.
    const canTrackDegraded = eligibleForFastStale && (isUpdatesRequest || !!cached)
    const fastStaleEligible = degraded && !!cached && eligibleForFastStale

    let isRecoveryProbe = false
    let myProbeToken = 0
    if (fastStaleEligible) {
      const currentTime = now()
      if (currentTime < lastProbeAt)
        lastProbeAt = currentTime
      if (probeInFlight) {
        const probeElapsed = currentTime - probeStartedAt
        if (probeElapsed < 0 || probeElapsed >= fetchTimeoutMs) {
          probeInFlight = false
          probeStartedAt = 0
          activeProbeToken = 0
        }
      }
      if (probeInFlight || currentTime - lastProbeAt < probeIntervalMs) {
        logger.log('[DEBUG] Serving fast STALE while upstreamDegraded:', {
          url: `${targetProtocol}//${targetHost}${reqPath}`,
          method,
          probeInFlight,
          msSinceLastProbe: currentTime - lastProbeAt,
        })
        return respondFromCache(cached, 'STALE')
      }
      probeInFlight = true
      probeStartedAt = currentTime
      lastProbeAt = currentTime
      probeTokenSeq += 1
      myProbeToken = probeTokenSeq
      activeProbeToken = myProbeToken
      isRecoveryProbe = true
    }

    logger.log('[DEBUG] Proxying request:', {
      url: `${targetProtocol}//${targetHost}${reqPath}`,
      method,
      hasBody: !!bodyBuffer,
      bodySize: bodyBuffer ? bodyBuffer.length : 0,
      degraded,
      hasCache: !!cached,
      isRecoveryProbe,
    })

    // With cache (healthy or recovery probe): revalidate in-request within client budget,
    // then fall back to stale. Never depend on work after the response is sent.
    const waitMs = cached ? clientBudgetMs : fetchTimeoutMs
    const enforceTotalDeadline = isRecoveryProbe || !!cached
    const startEpoch = degradedRecoveryEpoch
    try {
      const result = await fetchUpstream(options, bodyBuffer, waitMs, { enforceTotalDeadline })

      if (isUpstreamUsable(result)) {
        const canClearDegraded = canTrackDegraded && (!isRecoveryProbe || activeProbeToken === myProbeToken)
        const response = storeFreshUpstream(cacheKey, result, canClearDegraded)
        logger.log('[DEBUG] Response:', {
          statusCode: response.statusCode,
          contentType: result.headers['content-type'],
          bodySize: result.body.length,
          cache: 'MISS',
        })
        return response
      }

      const failureReason = result.ok
        ? `upstream status ${result.statusCode}`
        : result.error.message
      logger.error('[ERROR] Request failed:', failureReason, { timeout: !result.ok && result.timeout })
      if (
        canTrackDegraded
        && (!isRecoveryProbe || activeProbeToken === myProbeToken)
        && degradedRecoveryEpoch === startEpoch
      ) {
        setDegraded(true, { updateProbeTimestamp: isRecoveryProbe })
      }

      if (cached) {
        logger.log('[DEBUG] Serving STALE within client budget')
        return respondFromCache(cached, 'STALE')
      }

      return upstreamErrorResponse()
    }
    finally {
      if (isRecoveryProbe && activeProbeToken === myProbeToken) {
        probeInFlight = false
        probeStartedAt = 0
        activeProbeToken = 0
      }
    }
  }

  function handler(event, _context, callback) {
    handleRequest(event)
      .then(result => callback(null, result))
      .catch((err) => {
        logger.error('[ERROR] Handler exception:', err)
        callback(null, {
          statusCode: 500,
          headers: { 'content-type': 'text/plain' },
          body: 'internal error',
        })
      })
  }

  return {
    handler,
    handleRequest,
    isDegraded,
    getState: () => ({
      upstreamDegraded,
      lastProbeAt,
      probeInFlight,
      probeStartedAt,
      degradedRecoveryEpoch,
      cacheSize: memoryCache.size,
      cacheBytes: memoryCacheBytes,
    }),
  }
}

const defaultProxy = createProxy()

exports.handler = defaultProxy.handler
exports.createProxy = createProxy
exports.isFastStaleEligible = isFastStaleEligible
exports.CLIENT_BUDGET_MS = CLIENT_BUDGET_MS
exports.FETCH_TIMEOUT_MS = FETCH_TIMEOUT_MS
exports.PROBE_INTERVAL_MS = PROBE_INTERVAL_MS
