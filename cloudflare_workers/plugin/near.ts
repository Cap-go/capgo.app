import type { ExecutionContext } from '@cloudflare/workers-types'
import type { AppInfos } from '../../backend/functions/_backend/plugin_runtime/utils/types.ts'
import { Context } from 'hono'
import { createHono, parseBody, useCors } from '../../backend/functions/_backend/plugin_runtime/utils/hono.ts'
import { cloudlogErr, serializeError } from '../../backend/functions/_backend/plugin_runtime/utils/logging.ts'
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
 * Switch: worker secret `PLUGIN_NEAR_ANSWER` (off | shadow | on | N% of
 * devices, unset = off). `shadow` compares both answers and always serves the
 * EU one. Off, every request is a plain pass-through.
 */
export interface NearEnv {
  PLUGIN_EU: { fetch: (request: Request) => Promise<Response> }
  PLUGIN_STATE?: unknown
  PLUGIN_STATE_POINTERS?: unknown
  PLUGIN_NEAR_ANSWER?: string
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
/** Response headers that describe how an answer was made, not the answer. */
const UNCOMPARED_HEADERS = new Set(['alt-svc', 'cf-cache-status', 'cf-placement', 'cf-ray', 'content-length', 'date', 'nel', 'report-to', 'server', 'server-timing', 'x-plugin-state', 'x-plugin-state-shared', 'x-replication-lag', 'x-replication-lag-seconds', 'x-database-source', 'x-updates-cache', 'x-request-id', 'x-worker-source'])

let pausedUntil = 0
const pausedApps = new Map<string, number>()

/** Test hook. */
export function resetNearPauses() {
  pausedUntil = 0
  pausedApps.clear()
}

function pauseApp(appId: string) {
  pausedApps.delete(appId)
  pausedApps.set(appId, Date.now() + PAUSE_MS)
  if (pausedApps.size > MAX_PAUSED_APPS)
    pausedApps.delete(pausedApps.keys().next().value!)
}

type NearMode = { shadow: boolean, bps: number }

function nearMode(env: NearEnv): NearMode {
  const value = env.PLUGIN_NEAR_ANSWER ?? ''
  const shadow = value.trim().toLowerCase() === 'shadow'
  return { shadow, bps: shadow ? 10_000 : parsePluginStateShareBps(value) }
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

interface Answer {
  /** null: the EU worker's. */
  appId: string | null
  response: Response
}
type LocalAnswer = Answer & { appId: string }

/** The answer built here, or null when only the EU worker may give it. */
async function localAnswer(request: Request, env: NearEnv, ctx: ExecutionContext, bps: number): Promise<LocalAnswer | null> {
  const text = await readSmallBody(request)
  const body = text ? JSON.parse(text) as { app_id?: unknown, device_id?: unknown } | null : null
  const appId = body?.app_id
  const deviceId = body?.device_id
  if (typeof appId !== 'string' || typeof deviceId !== 'string')
    return null
  if (bps < 10_000 && pluginStateBucket(appId, deviceId.toLowerCase()) >= bps)
    return null
  if ((pausedApps.get(appId) ?? 0) > Date.now())
    return null
  const response = await localApp.fetch(new Request(request.url, { method: 'POST', headers: request.headers, body: text, cf: (request as { cf?: unknown }).cf } as RequestInit), localEnv(env), ctx as never)
  // Only plain answers from the state. One the snippet may learn must be the
  // EU worker's own, with its fill, so that the snippet answers the next ones.
  if (response.status !== 200 || response.headers.get('X-Plugin-State') !== 'kv' || response.headers.has(SNIPPET_EDGE_FILL_HEADER))
    return null
  response.headers.set('X-Plugin-State-Shared', '1')
  return { appId, response }
}

/** What every EU answer tells this data center, whoever answers the device. */
async function learnFromEu(request: Request, env: NearEnv, response: Response) {
  // A failing EU worker, one that enforces serving regions while this build
  // does not, or one no longer reading the plugin state: only its answers count.
  if (response.status >= 500 || response.headers.has(SERVING_REGIONS_HEADER) || (response.status === 200 && !response.headers.has('X-Plugin-State')))
    pausedUntil = Date.now() + PAUSE_MS
  // An IP that guessed too many app ids: refuse it here as well.
  if (response.status === 429 && response.headers.get('Cache-Control')?.includes('no-store')) {
    const resetAt = Number(response.headers.get('X-RateLimit-Reset')) * 1000
    const c = new Context(new Request(request.url, { headers: request.headers }), { env: localEnv(env) })
    if (Number.isFinite(resetAt))
      await rememberUpdateEnumerationLimit(c, resetAt).catch(() => undefined)
  }
}

function answerHeaders(response: Response) {
  return JSON.stringify([...response.headers].filter(([name]) => !UNCOMPARED_HEADERS.has(name) && !name.startsWith('cf-')).sort(([a], [b]) => a.localeCompare(b)))
}

/** Stop answering for an app as soon as the EU worker says something else. */
async function compareAnswers(appId: string, copy: Response, eu: Response, requestId: string | null) {
  const [localBody, euBody] = await Promise.all([copy.text(), eu.text()])
  const differs = {
    status: copy.status !== eu.status,
    headers: answerHeaders(copy) !== answerHeaders(eu),
    body: localBody !== euBody,
  }
  if (!differs.status && !differs.headers && !differs.body)
    return
  pauseApp(appId)
  cloudlogErr({ requestId, message: 'plugin near answer differs from the EU worker', app_id: appId, eu_status: eu.status, ...differs })
}

async function race(request: Request, env: NearEnv, ctx: ExecutionContext, mode: NearMode): Promise<Response> {
  const requestId = request.headers.get('cf-ray')
  const own = request.clone() as Request
  const headers = new Request(request.url, { headers: request.headers })
  const eu = env.PLUGIN_EU.fetch(request)
  // An unreachable EU worker records nothing: stop answering in its place.
  eu.catch(() => {
    pausedUntil = Date.now() + PAUSE_MS
  })
  // Never rejects: any failure here leaves the device with the EU answer.
  const local = localAnswer(own, env, ctx, mode.bps).catch((error: unknown) => {
    cloudlogErr({ requestId, message: 'plugin near answer failed', error: serializeError(error) })
    return null
  })
  // Keeps both alive after the response: the EU worker records the request,
  // and a cold read finishes filling this data center.
  ctx.waitUntil(Promise.allSettled([eu, local]))

  if (mode.shadow) {
    const response = await eu
    await learnFromEu(headers, env, response)
    const copy = response.clone()
    ctx.waitUntil(local.then(answer => answer ? compareAnswers(answer.appId, answer.response, copy, requestId) : copy.body?.cancel()).catch(() => undefined))
    return response
  }

  const euAnswer = eu.then((response): Answer => ({ appId: null, response }))
  const first = await Promise.race([
    euAnswer,
    local.then((answer): Answer | Promise<Answer> => answer ?? euAnswer),
  ])
  const { appId } = first
  if (appId === null) {
    await learnFromEu(headers, env, first.response)
    return first.response
  }
  const copy = first.response.clone()
  ctx.waitUntil(eu.then(async (response) => {
    await learnFromEu(headers, env, response)
    await compareAnswers(appId, copy, response, requestId)
  }).catch((error: unknown) => {
    cloudlogErr({ requestId, message: 'plugin near: the EU worker did not record an answered request', app_id: appId, error: serializeError(error) })
  }))
  return first.response
}

export default {
  fetch(request: Request, env: NearEnv, ctx: ExecutionContext): Promise<Response> {
    const mode = nearMode(env)
    if (mode.bps === 0 || pausedUntil > Date.now() || !isEligible(request, env))
      return env.PLUGIN_EU.fetch(request)
    return race(request, env, ctx, mode)
  },
}
