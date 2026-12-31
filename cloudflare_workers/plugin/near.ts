import type { ExecutionContext } from '@cloudflare/workers-types'
import type { AppInfos } from '../../backend/functions/_backend/plugin_runtime/utils/types.ts'
import { Context } from 'hono'
import { createHono, parseBody, useCors } from '../../backend/functions/_backend/plugin_runtime/utils/hono.ts'
import { cloudlogErr, serializeError } from '../../backend/functions/_backend/plugin_runtime/utils/logging.ts'
import { forgetCachedPluginStateApp } from '../../backend/functions/_backend/plugin_runtime/utils/pluginState.ts'
import { parsePluginBody } from '../../backend/functions/_backend/plugin_runtime/utils/plugin_parser.ts'
import { updateRequestSchema } from '../../backend/functions/_backend/plugin_runtime/utils/plugin_validation.ts'
import { parsePluginStateShareBps, pluginStateBucket } from '../../backend/functions/_backend/plugin_runtime/utils/pluginStateSwitch.ts'
import { trustedIngressRegion } from '../../backend/functions/_backend/plugin_runtime/utils/servingRegionIngress.ts'
import { SERVING_REGIONS_HEADER } from '../../backend/functions/_backend/plugin_runtime/utils/servingPolicy.ts'
import { servingRegionReaderEpoch } from '../../backend/functions/_backend/plugin_runtime/utils/servingRegionRollout.js'
import { SNIPPET_EDGE_FILL_HEADER } from '../../backend/functions/_backend/plugin_runtime/utils/snippetEdgeAnswer.ts'
import { answerUpdateFromPluginState } from '../../backend/functions/_backend/plugin_runtime/utils/update.ts'
import { rememberUpdateEnumerationLimit } from '../../backend/functions/_backend/plugin_runtime/utils/updateOracleGuard.ts'
import { isListedLimitedApp } from '../../backend/functions/_backend/plugin_runtime/utils/utils.ts'
import { version } from '../../backend/functions/_backend/plugin_runtime/utils/version.ts'

/**
 * Near worker: unplaced, so it runs in the data center the device reached, in
 * front of the EU plugin worker (docs/plugin-near-worker.md).
 *
 * Every request goes to the EU worker, unchanged and at once. A POST /updates
 * from outside Europe is also answered here from this data center's copy of
 * the plugin state, and the device gets whichever answer is ready first. So:
 * - a cold, slow or broken copy costs the device nothing: the EU answer is
 *   already on its way;
 * - the EU worker still handles every request, and it alone records stats,
 *   devices, notifications and enumeration misses, exactly once. This worker
 *   has no binding to write them.
 *
 * Switch: worker secret `PLUGIN_NEAR_ANSWER` (off | shadow | shadow:N% | N% | on,
 * a share of devices, unset = off). `shadow` compares both answers and always
 * serves the EU one. Off, every request is a plain pass-through.
 */
export interface NearEnv {
  PLUGIN_EU: { fetch: (request: Request) => Promise<Response> }
  PLUGIN_STATE?: unknown
  PLUGIN_STATE_POINTERS?: unknown
  PLUGIN_NEAR_ANSWER?: string
  /** Outcome counts of this worker only: its logs are sampled at 0.1%. */
  PLUGIN_NEAR_RESULTS?: { writeDataPoint: (point: { blobs: string[], doubles: number[], indexes: string[] }) => void }
  /** Same values as on the EU worker, when set there. */
  LIMITED_APPS?: string
  SNIPPET_EDGE_OFFER_ANSWER?: string
  ENV_NAME?: string
  FILES_BANDWIDTH_ZONE_TAGS?: string
  PLUGIN_FILE_DOWNLOAD_BASE_URL?: string
}

const NEAR_PATHS = new Set(['/updates', '/plugin/updates'])
/** An /updates body is under 1 KB; a larger one is left to the EU worker. */
const MAX_BODY_BYTES = 16 * 1024
/** How long this isolate stops answering after the EU worker disagreed or failed. */
const PAUSE_MS = 60_000
const MAX_PAUSED_APPS = 1000
/** An EU worker silent for this long is failing, even without an error. */
const EU_SILENCE_MS = 10_000
/**
 * Answers built at once in one isolate. A build takes milliseconds when this
 * data center holds the documents; the limit is reached when it does not, right
 * after a publication. The other requests only get the EU answer, so they neither
 * repeat the same reads nor add up large manifests in memory.
 */
const MAX_BUILDS = 8
/** Every read has a shorter deadline: an older build belongs to a request that was cut off. */
const BUILD_TTL_MS = 10_000
/** One matching answer in this many is counted; everything else always is. */
const MATCH_SAMPLE = 100
/** Response headers that describe how an answer was made, not the answer. */
const UNCOMPARED_HEADERS = new Set(['alt-svc', 'cf-cache-status', 'cf-placement', 'cf-ray', 'content-length', 'date', 'nel', 'report-to', 'server', 'server-timing', 'x-plugin-state', 'x-plugin-state-shared', 'x-replication-lag', 'x-replication-lag-seconds', 'x-database-source', 'x-updates-cache', 'x-request-id', 'x-worker-source'])

/** Start times of the builds in progress. */
const builds = new Set<{ startedAt: number }>()
let pausedUntil = 0
/** After a pause, the EU worker keeps answering until one healthy answer was seen. */
let recovering = false
/** End of each app's pause. The entry stays until a compared answer matches again. */
const pausedApps = new Map<string, number>()

/** Test hook. */
export function resetNearPauses() {
  builds.clear()
  pausedUntil = 0
  recovering = false
  pausedApps.clear()
}

function startBuild() {
  const now = Date.now()
  if (builds.size >= MAX_BUILDS) {
    for (const build of builds) {
      if (now - build.startedAt > BUILD_TTL_MS)
        builds.delete(build)
    }
    if (builds.size >= MAX_BUILDS)
      return null
  }
  const build = { startedAt: now }
  builds.add(build)
  return build
}

function pauseAll() {
  pausedUntil = Date.now() + PAUSE_MS
  recovering = true
}

function pauseApp(appId: string) {
  pausedApps.delete(appId)
  pausedApps.set(appId, Date.now() + PAUSE_MS)
  if (pausedApps.size > MAX_PAUSED_APPS)
    pausedApps.delete(pausedApps.keys().next().value!)
}

type Outcome = 'match' | 'differs' | 'failed' | 'eu_failed'

/** `ms`: time to the answer built here, and to the EU worker's. */
function count(env: NearEnv, outcome: Outcome, colo: unknown, appId = '', ms: [near: number, eu: number] = [0, 0]) {
  if (outcome === 'match' && crypto.getRandomValues(new Uint32Array(1))[0]! >= 2 ** 32 / MATCH_SAMPLE)
    return
  try {
    env.PLUGIN_NEAR_RESULTS?.writeDataPoint({ blobs: [outcome, String(colo ?? ''), appId], doubles: [outcome === 'match' ? MATCH_SAMPLE : 1, ...ms], indexes: [outcome] })
  }
  catch {
    // Counting must never matter to a device.
  }
}

interface NearMode { shadow: boolean, bps: number }

function nearMode(env: NearEnv): NearMode {
  const value = (env.PLUGIN_NEAR_ANSWER ?? '').trim().toLowerCase()
  const shadow = value === 'shadow' || value.startsWith('shadow:')
  const share = shadow ? value.slice('shadow:'.length) || 'on' : value
  return { shadow, bps: parsePluginStateShareBps(share) }
}

/** Requests worth answering here; everything else only passes through. */
function isEligible(request: Request, env: NearEnv) {
  // An enforcing build must check each app's regions: the EU worker does.
  if (servingRegionReaderEpoch || !env.PLUGIN_STATE || !env.PLUGIN_STATE_POINTERS)
    return false
  // CORS answers depend on settings only the EU worker has; devices send no Origin.
  if (request.method !== 'POST' || request.headers.has('origin') || !NEAR_PATHS.has(new URL(request.url).pathname))
    return false
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY_BYTES)
    return false
  // Europe is already close to the EU worker; an unknown data center stays with it.
  const region = trustedIngressRegion((request as { cf?: { colo?: unknown } }).cf?.colo)
  return region !== undefined && region !== 'EU'
}

/**
 * Bindings and settings of the local run. No binding here can record anything.
 * The snippet settings only make the shared code mark the answers the snippet
 * may learn (SNIPPET_EDGE_FILL_HEADER), which localAnswer then leaves to the EU worker.
 */
function localEnv(env: NearEnv) {
  return {
    ENV_NAME: env.ENV_NAME,
    FILES_BANDWIDTH_ZONE_TAGS: env.FILES_BANDWIDTH_ZONE_TAGS,
    PLUGIN_FILE_DOWNLOAD_BASE_URL: env.PLUGIN_FILE_DOWNLOAD_BASE_URL,
    LIMITED_APPS: env.LIMITED_APPS,
    PLUGIN_STATE: env.PLUGIN_STATE,
    PLUGIN_STATE_POINTERS: env.PLUGIN_STATE_POINTERS,
    PLUGIN_STATE_KV: 'on',
    PLUGIN_STATE_KV_AUTHORITATIVE: 'true',
    // A query the state cannot answer fails: this worker has no database.
    PLUGIN_STATE_KV_STRICT: 'true',
    SNIPPET_EDGE_ANSWER: 'on',
    SNIPPET_EDGE_OFFER_ANSWER: env.SNIPPET_EDGE_OFFER_ANSWER,
    UPDATES_CACHE_LOCAL_PURGE_URL: 'unused',
  }
}

const localApp = createHono('plugin', version)
localApp.use('*', async (c, next) => {
  c.set('answerOnly', true)
  c.set('skipSupabaseStatsFallback', true)
  c.set('skipSupabaseNotificationWrites', true)
  c.set('queuePluginNotifications', true)
  c.set('skipChannelSelfPostgresFallback', true)
  c.set('requireReadReplica', true)
  await next()
})
localApp.use('*', useCors)
localApp.post('*', async (c) => {
  const body = parsePluginBody<AppInfos>(c, await parseBody<AppInfos>(c), updateRequestSchema)
  const response = isListedLimitedApp(c, body.app_id) ? null : await answerUpdateFromPluginState(c, body)
  return response ?? c.body(null, 404)
})
// Invalid bodies and unavailable state are the EU worker's to answer (and to report).
localApp.onError((_error, c) => c.body(null, 500))

async function readSmallBody(request: Request): Promise<string | null> {
  const reader = request.body?.getReader()
  if (!reader)
    return null
  const decoder = new TextDecoder()
  let text = ''
  let bytes = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done)
      return text + decoder.decode()
    bytes += value.byteLength
    if (bytes > MAX_BODY_BYTES) {
      void reader.cancel().catch(() => undefined)
      return null
    }
    text += decoder.decode(value, { stream: true })
  }
}

interface LocalAnswer {
  appId: string
  response: Response
  /** SHA-256 of the body: large bodies are not kept while the EU worker answers. */
  digest: Promise<string>
  readyAt: number
}

/** What one request found out before its answer is ready. */
interface Probe {
  /** The EU worker answers this device, and both answers are compared. */
  compareOnly: boolean
}

function hex(digest: ArrayBuffer) {
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

/** Digest of a body as it streams through, without holding it. */
async function streamDigest(response: Response): Promise<string> {
  if (!response.body)
    return hex(await crypto.subtle.digest('SHA-256', new Uint8Array()))
  const stream = new (crypto as unknown as { DigestStream: new (algorithm: string) => WritableStream<Uint8Array> & { digest: Promise<ArrayBuffer> } }).DigestStream('SHA-256')
  await response.body.pipeTo(stream)
  return hex(await stream.digest)
}

/** The answer built here, or null when only the EU worker may give it. */
async function localAnswer(request: Request, env: NearEnv, ctx: ExecutionContext, bps: number, probe: Probe): Promise<LocalAnswer | null> {
  const text = await readSmallBody(request)
  const body = text ? JSON.parse(text) as { app_id?: unknown, device_id?: unknown } | null : null
  const appId = body?.app_id
  const deviceId = body?.device_id
  if (typeof appId !== 'string' || typeof deviceId !== 'string')
    return null
  if (bps < 10_000 && pluginStateBucket(appId, deviceId.toLowerCase()) >= bps)
    return null
  const appPausedUntil = pausedApps.get(appId)
  if (appPausedUntil !== undefined) {
    if (appPausedUntil > Date.now())
      return null
    probe.compareOnly = true
  }
  const build = startBuild()
  if (!build)
    return null
  try {
    return await buildAnswer(appId, new Request(request.url, { method: 'POST', headers: request.headers, body: text, cf: (request as { cf?: unknown }).cf } as RequestInit), env, ctx)
  }
  finally {
    builds.delete(build)
  }
}

async function buildAnswer(appId: string, request: Request, env: NearEnv, ctx: ExecutionContext): Promise<LocalAnswer | null> {
  const response = await localApp.fetch(request, localEnv(env), ctx as never)
  // Only plain answers from the state. One the snippet may learn must be the
  // EU worker's own, with its fill, so that the snippet answers the next ones.
  if (response.status !== 200 || response.headers.get('X-Plugin-State') !== 'kv' || response.headers.has(SNIPPET_EDGE_FILL_HEADER))
    return null
  const bytes = await response.arrayBuffer()
  const headers = new Headers(response.headers)
  headers.set('X-Plugin-State-Shared', '1')
  return {
    appId,
    response: new Response(bytes, { status: response.status, headers }),
    digest: crypto.subtle.digest('SHA-256', bytes).then(hex),
    readyAt: Date.now(),
  }
}

/** The EU worker limited this IP for guessing app ids. */
function isIpLimit(response: Response) {
  return response.status === 429 && Boolean(response.headers.get('Cache-Control')?.includes('no-store'))
}

/** What every EU answer tells this data center, whoever answers the device. Never delays it. */
function learnFromEu(request: Request, env: NearEnv, ctx: ExecutionContext, response: Response) {
  // A failing EU worker, or one that enforces serving regions while this build
  // does not: only its answers count.
  if (response.status >= 500 || response.headers.has(SERVING_REGIONS_HEADER))
    pauseAll()
  else if (pausedUntil <= Date.now())
    recovering = false
  // Refuse a limited IP here as well.
  const resetAt = isIpLimit(response) ? Number(response.headers.get('X-RateLimit-Reset')) * 1000 : Number.NaN
  if (Number.isFinite(resetAt)) {
    const c = new Context(new Request(request.url, { headers: request.headers }), { env: localEnv(env) })
    ctx.waitUntil(rememberUpdateEnumerationLimit(c, resetAt).catch(() => undefined))
  }
}

function answerHeaders(response: Response) {
  return JSON.stringify([...response.headers].filter(([name]) => !UNCOMPARED_HEADERS.has(name) && !name.startsWith('cf-')).sort(([a], [b]) => a.localeCompare(b)))
}

interface Exchange {
  request: Request
  env: NearEnv
  ctx: ExecutionContext
  colo: unknown
  startedAt: number
}

/** Stop answering for an app as soon as the EU worker says something else, and until it agrees again. */
async function compareAnswers({ request, env, ctx, colo, startedAt }: Exchange, local: LocalAnswer, eu: Response) {
  const { appId, response } = local
  const euMs = Date.now() - startedAt
  if (isIpLimit(eu) || eu.status >= 500) {
    // About the IP or the EU worker, not about the app (learnFromEu).
    await eu.body?.cancel()
    return
  }
  // The EU worker no longer reads the plugin state: neither should this one.
  if (eu.status === 200 && !eu.headers.has('X-Plugin-State'))
    pauseAll()
  const [localDigest, euDigest] = await Promise.all([local.digest, streamDigest(eu)])
  const differs = {
    status: response.status !== eu.status,
    headers: answerHeaders(response) !== answerHeaders(eu),
    body: localDigest !== euDigest,
  }
  if (!differs.status && !differs.headers && !differs.body) {
    if ((pausedApps.get(appId) ?? Infinity) <= Date.now())
      pausedApps.delete(appId)
    count(env, 'match', colo, appId, [local.readyAt - startedAt, euMs])
    return
  }
  pauseApp(appId)
  count(env, 'differs', colo, appId)
  cloudlogErr({ requestId: request.headers.get('cf-ray'), message: 'plugin near answer differs from the EU worker', app_id: appId, eu_status: eu.status, ...differs })
  // In case a purge never reached this data center: read the publication again.
  const c = new Context(new Request(request.url, { headers: request.headers }), { env: localEnv(env), executionCtx: ctx as never })
  await forgetCachedPluginStateApp(c, appId)
}

/** Rejects when the EU worker stays silent, which `waitUntil` alone would hide. */
async function withinSilence(eu: Promise<Response>) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      eu,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('the EU worker did not answer')), EU_SILENCE_MS)
      }),
    ])
  }
  finally {
    clearTimeout(timer)
  }
}

async function race(request: Request, env: NearEnv, ctx: ExecutionContext, mode: NearMode): Promise<Response> {
  const requestId = request.headers.get('cf-ray')
  const colo = (request as { cf?: { colo?: unknown } }).cf?.colo
  const own = request.clone() as Request
  const exchange: Exchange = { request: new Request(request.url, { headers: request.headers }), env, ctx, colo, startedAt: Date.now() }
  const probe: Probe = { compareOnly: mode.shadow || recovering }
  const eu = env.PLUGIN_EU.fetch(request)
  // An unreachable EU worker records nothing: stop answering in its place.
  eu.catch(pauseAll)
  // Never rejects: any failure here leaves the device with the EU answer.
  const local = localAnswer(own, env, ctx, mode.bps, probe)
    .catch((error: unknown) => {
      count(env, 'failed', colo)
      cloudlogErr({ requestId, message: 'plugin near answer failed', error: serializeError(error) })
      return null
    })
  // Keeps both alive after the response: the EU worker records the request,
  // and a cold read finishes filling this data center.
  ctx.waitUntil(Promise.allSettled([eu, local]))

  const answer = await Promise.race([
    eu.then(() => null),
    local.then(found => found && !probe.compareOnly ? found : eu.then(() => null)),
  ])
  if (answer) {
    ctx.waitUntil(withinSilence(eu).then(async (response) => {
      learnFromEu(exchange.request, env, ctx, response)
      await compareAnswers(exchange, answer, response)
    }).catch((error: unknown) => {
      pauseAll()
      count(env, 'eu_failed', colo, answer.appId)
      cloudlogErr({ requestId, message: 'plugin near: the EU worker did not record an answered request', app_id: answer.appId, error: serializeError(error) })
    }))
    return answer.response
  }

  const response = await eu
  learnFromEu(exchange.request, env, ctx, response)
  if (probe.compareOnly) {
    const copy = response.clone()
    ctx.waitUntil(local.then(found => found ? compareAnswers(exchange, found, copy) : copy.body?.cancel()).catch(() => undefined))
  }
  return response
}

export default {
  fetch(request: Request, env: NearEnv, ctx: ExecutionContext): Promise<Response> {
    const mode = nearMode(env)
    if (mode.bps === 0 || pausedUntil > Date.now() || !isEligible(request, env))
      return env.PLUGIN_EU.fetch(request)
    return race(request, env, ctx, mode)
  },
}
