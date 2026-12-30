import { readServingPolicy } from '../../backend/functions/_backend/plugin_runtime/utils/servingPolicy.ts'
import type { ExecutionContext, Message, MessageBatch } from '@cloudflare/workers-types'
import type { Context } from 'hono'
import { timingSafeEqual } from 'hono/utils/buffer'
import type { SnippetEdgeStatRecord, SnippetEdgeStatsEnv } from '../../backend/functions/_backend/plugin_runtime/utils/snippetEdgeReplay.ts'
import { app as channel_self } from '../../backend/functions/_backend/plugin_runtime/plugins/channel_self.ts'
import { app as stats } from '../../backend/functions/_backend/plugin_runtime/plugins/stats.ts'
import { app as updates } from '../../backend/functions/_backend/plugin_runtime/plugins/updates.ts'
import { app as cache_purge_local } from '../../backend/functions/_backend/plugin_runtime/private/cache_purge_local.ts'
import { app as latency } from '../../backend/functions/_backend/plugin_runtime/private/latency.ts'
import { app as plugin_state_prewarm } from '../../backend/functions/_backend/plugin_runtime/private/plugin_state_prewarm.ts'
import { app as ok } from '../../backend/functions/_backend/plugin_runtime/public/ok.ts'
import { buildAlertFingerprint, getAlertEnvironment } from '../../backend/functions/_backend/plugin_runtime/utils/alert_webhook.ts'
import { sendDiscordAlert } from '../../backend/functions/_backend/plugin_runtime/utils/discord.ts'
import { BRES, createAllCatch, createHono, quickError, useCors } from '../../backend/functions/_backend/plugin_runtime/utils/hono.ts'
import { cloudlog, cloudlogErr } from '../../backend/functions/_backend/plugin_runtime/utils/logging.ts'
import { startPluginStateReadMetrics } from '../../backend/functions/_backend/plugin_runtime/utils/pluginStateStore.ts'
import { isPluginStateShared, parsePluginStateShareBps, pluginStateBucket } from '../../backend/functions/_backend/plugin_runtime/utils/pluginStateSwitch.ts'
import { pluginSkipsSupabaseStatsFallback } from '../../backend/functions/_backend/plugin_runtime/utils/supabase_write_guard.ts'
import {
  consumeSnippetEdgeStatsMessage,
  getR2NotificationObjectKey,
  handleSnippetEdgeStatsMessage,
  isSnippetEdgeFileResumeMessage,
  isSnippetEdgePackedReplayMessage,
  relaySnippetEdgeStatsMessage,
  SNIPPET_EDGE_INVALID_GZIP_CHUNK_ERROR,
  SNIPPET_EDGE_PACKED_CHUNK_CONCURRENCY,
  SNIPPET_EDGE_QUEUE_BATCH_CONCURRENCY,
  SNIPPET_EDGE_REPLAY_ENCODING_HEADER,
  SNIPPET_EDGE_REPLAY_GZIP_CHUNK_ENCODING,
  SNIPPET_EDGE_STATS_CONSUME_PATH,
  snippetEdgeQueueMaxAttempts,
  unpackSnippetEdgeChunk,
} from '../../backend/functions/_backend/plugin_runtime/utils/snippetEdgeReplay.ts'
import { syncPrewarmedAppToRegionDo } from '../../backend/functions/_backend/plugin_runtime/utils/pluginState.ts'
import type { PluginStateRegionPutDoc } from '../../backend/functions/_backend/plugin_runtime/utils/pluginStateRegionDo.ts'
import {
  deletePluginStateRegionApp,
  deletePluginStateRegionDocs,
  isPluginStateRegionDoEnabled,
  PLUGIN_STATE_REGION_SYNC_PATH,
  putPluginStateRegionDocs,
} from '../../backend/functions/_backend/plugin_runtime/utils/pluginStateRegionDo.ts'
import { getEnv, isValidAppId } from '../../backend/functions/_backend/plugin_runtime/utils/utils.ts'
import { version } from '../../backend/functions/_backend/plugin_runtime/utils/version.ts'

import { servingRegionReaderEpoch } from '../../backend/functions/_backend/plugin_runtime/utils/servingRegionRollout.js'

const functionName = 'plugin'
const app = createHono(functionName, version)

app.use('*', async (c, next) => {
  const requestSignal = c.req.raw.signal
  if (requestSignal)
    c.set('pluginReadAbortSignal', requestSignal)

  c.set('skipSupabaseStatsFallback', pluginSkipsSupabaseStatsFallback(c.env))
  c.set('skipSupabaseNotificationWrites', true)
  c.set('queuePluginNotifications', true)
  c.set('skipChannelSelfPostgresFallback', true)
  c.set('requireReadReplica', true)
  await next()
})

app.use('*', useCors)

// Once KV is authoritative at 100% every device reads it, so the snippet may
// learn its on-prem / plan answers like database ones (snippet
// canCacheWorkerAnswer). Only pure KV answers: kv-escaped read the database.
app.use('*', async (c, next) => {
  await next()
  if (c.res.headers.get('X-Plugin-State') === 'kv' && isPluginStateShared(c)) {
    try {
      c.res.headers.set('X-Plugin-State-Shared', '1')
    }
    catch {
      // Immutable response: the snippet keeps treating it as a canary answer.
    }
  }
})

// Sample both read paths during rollout. This measures Worker wall time;
// external probes measure device-to-edge latency and release propagation.
app.use('*', async (c, next) => {
  const share = parsePluginStateShareBps(getEnv(c, 'PLUGIN_STATE_TIMING'))
  if (share === 0 || pluginStateBucket('timing', c.get('requestId')) >= share) {
    await next()
    return
  }
  const startedAt = performance.now()
  const reads = startPluginStateReadMetrics(c)
  await next()
  cloudlog({
    requestId: c.get('requestId'),
    message: 'plugin_state_request_timing',
    path: c.req.path,
    method: c.req.method,
    source: c.res.headers.get('X-Plugin-State') ?? 'db-or-prevalidation',
    status: c.res.status,
    duration_ms: Math.round((performance.now() - startedAt) * 100) / 100,
    colo: c.req.raw.cf?.colo ?? null,
    sample_bps: share,
    ...reads,
  })
})

// Public control metadata only; no app payload/replica/cache access. The
// console status check and the Deno runtime read the published document here;
// plugin requests never call it (they enforce from their cached copy).
app.get('/serving_policy/:appId', async (c) => {
  c.header('Cache-Control', 'no-store')
  if (!servingRegionReaderEpoch)
    return c.json({ app_id: c.req.param('appId'), active: false, phase: 'disabled' })
  try {
    const doc = await readServingPolicy(c, c.req.param('appId'))
    return c.json({ ...doc, active: true, epoch: servingRegionReaderEpoch })
  }
  catch {
    return quickError(503, 'serving_policy_unavailable', 'Regional serving policy temporarily unavailable')
  }
})

// TODO: deprecated remove when everyone use the new endpoint
app.route('/plugin/ok', ok)
app.route('/plugin/channel_self', channel_self)
app.route('/plugin/updates', updates)
app.route('/plugin/stats', stats)

// Plugin API
app.route('/channel_self', channel_self)
app.route('/updates', updates)
app.route('/stats', stats)
app.route('/ok', ok)
app.route('/latency', latency)
// Synchronize regional DO state after prewarm succeeds (wipe stale docs and seed app doc).
app.use('/plugin_state/prewarm', async (c, next) => {
  await next()
  if (c.req.method !== 'POST' || c.res.status !== 200 || !isPluginStateRegionDoEnabled(c))
    return
  try {
    const payload = await c.res.clone().json() as {
      results?: Array<{ app_id?: unknown, revision?: unknown, skipped?: unknown, error?: unknown }>
    }
    const results = Array.isArray(payload?.results) ? payload.results : []
    await Promise.allSettled(results.map(async (item) => {
      if (!item || typeof item !== 'object')
        return
      const appId = item.app_id
      if (typeof appId !== 'string' || !isValidAppId(appId))
        return
      if (item.error || (item.skipped && item.skipped !== 'unpublished'))
        return
      const revision = typeof item.revision === 'string' && item.revision.length > 0 ? item.revision : null
      await syncPrewarmedAppToRegionDo(c, appId, revision)
    }))
  }
  catch {
    // Fail open: DO sync must never fail /plugin_state/prewarm.
  }
})
// API-secret protected: warms this region's plugin state cache after a publication.
app.route('/plugin_state/prewarm', plugin_state_prewarm)
// API-secret protected: populates or invalidates this region's sharded DO plugin state cache.
app.post(PLUGIN_STATE_REGION_SYNC_PATH, async (c) => {
  const secret = getEnv(c, 'API_SECRET')
  const provided = c.req.header('apisecret')
  if (!secret || !provided || !await timingSafeEqual(provided, secret))
    throw quickError(401, 'invalid_api_secret', 'Invalid API secret')
  const payload: unknown = await c.req.json().catch(() => null)
  if (!payload || typeof payload !== 'object')
    throw quickError(400, 'invalid_body', 'Expected JSON body')
  const { app_id: appId, docs, delete_keys: deleteKeys, invalidate_app: invalidateApp } = payload as {
    app_id?: unknown
    docs?: unknown
    delete_keys?: unknown
    invalidate_app?: unknown
  }
  if (typeof appId !== 'string' || !isValidAppId(appId))
    throw quickError(400, 'invalid_app_id', 'app_id must be a valid app id')
  if (invalidateApp !== undefined && typeof invalidateApp !== 'boolean')
    throw quickError(400, 'invalid_body', 'invalidate_app must be a boolean')
  const normalizedDocs: PluginStateRegionPutDoc[] = []
  if (docs !== undefined) {
    if (!Array.isArray(docs) || docs.length > 64)
      throw quickError(400, 'invalid_docs', 'docs must be an array of at most 64 items')
    for (const entry of docs) {
      if (!entry || typeof entry !== 'object')
        throw quickError(400, 'invalid_docs', 'Invalid doc entry')
      const item = entry as { cache_key?: unknown, cacheKey?: unknown, revision?: unknown, body?: unknown }
      const cacheKey = typeof item.cache_key === 'string' ? item.cache_key : item.cacheKey
      if (typeof cacheKey !== 'string' || !cacheKey || typeof item.body !== 'string')
        throw quickError(400, 'invalid_docs', 'Each doc requires cache_key and body strings')
      if (item.revision !== undefined && item.revision !== null && typeof item.revision !== 'string')
        throw quickError(400, 'invalid_docs', 'Doc revision must be a string or null')
      normalizedDocs.push({
        cacheKey,
        revision: typeof item.revision === 'string' && item.revision.length > 0 ? item.revision : null,
        body: item.body,
      })
    }
  }
  const normalizedDeleteKeys: string[] = []
  if (deleteKeys !== undefined) {
    if (!Array.isArray(deleteKeys) || deleteKeys.length > 64 || !deleteKeys.every(k => typeof k === 'string' && k.length > 0))
      throw quickError(400, 'invalid_delete_keys', 'delete_keys must be an array of at most 64 non-empty strings')
    normalizedDeleteKeys.push(...deleteKeys)
  }
  if (!normalizedDocs.length && !normalizedDeleteKeys.length && invalidateApp !== true)
    throw quickError(400, 'invalid_body', 'Expected docs, delete_keys, or invalidate_app')
  if (!isPluginStateRegionDoEnabled(c))
    return c.json({ ...BRES, app_id: appId, skipped: 'disabled' })
  const invalidated = invalidateApp === true ? await deletePluginStateRegionApp(c, appId) : null
  const del = normalizedDeleteKeys.length ? await deletePluginStateRegionDocs(c, appId, normalizedDeleteKeys) : null
  const put = normalizedDocs.length ? await putPluginStateRegionDocs(c, appId, normalizedDocs) : null
  return c.json({
    ...BRES,
    app_id: appId,
    ...(invalidated ? { app_deleted: invalidated.deleted } : {}),
    ...(put ? { put } : {}),
    ...(del ? { deleted: del.deleted } : {}),
  })
})
// Local-only purge-by-tag emulation for the /updates edge cache.
app.route('/cache_purge_local', cache_purge_local)
// API-secret protected: a snippet edge stats queue message relayed by queue()
// below, so it runs in this worker's placement data center.
app.post(SNIPPET_EDGE_STATS_CONSUME_PATH, async (c) => {
  const secret = getEnv(c, 'API_SECRET')
  const provided = c.req.header('apisecret')
  if (!secret || !provided || !await timingSafeEqual(provided, secret))
    throw quickError(401, 'invalid_api_secret', 'Invalid API secret')
  // c.executionCtx throws when the runtime passed no context.
  const ctx = (() => {
    try {
      return c.executionCtx
    }
    catch {
      return undefined
    }
  })()
  const encoding = c.req.header(SNIPPET_EDGE_REPLAY_ENCODING_HEADER)
  if (encoding === SNIPPET_EDGE_REPLAY_GZIP_CHUNK_ENCODING) {
    const id = c.req.header('x-capgo-queue-msg-id')
    if (!id)
      throw quickError(400, 'invalid_body', 'Expected a relayed queue message')
    const rawBytes = new Uint8Array(await c.req.arrayBuffer())
    let records: SnippetEdgeStatRecord[]
    try {
      records = await unpackSnippetEdgeChunk(rawBytes)
    }
    catch (error) {
      cloudlogErr({ requestId: id, functionName, message: 'Invalid gzipped snippet edge stats chunk', error })
      throw quickError(400, SNIPPET_EDGE_INVALID_GZIP_CHUNK_ERROR, 'Invalid gzipped snippet edge stats chunk')
    }
    // A throw answers 5xx, so the relaying queue handler retries the message.
    await handleSnippetEdgeStatsMessage(c.env, id, { snippetEdgeStats: records }, request => app.fetch(request, c.env, ctx))
    return c.json(BRES)
  }
  if (encoding !== undefined)
    throw quickError(400, 'invalid_encoding', 'Unsupported snippet edge stats replay encoding')
  const payload: unknown = await c.req.json().catch(() => null)
  const id = payload && typeof payload === 'object' ? (payload as { id?: unknown }).id : undefined
  if (typeof id !== 'string' || !id)
    throw quickError(400, 'invalid_body', 'Expected a relayed queue message')
  // A throw answers 5xx, so the relaying queue handler retries the message.
  await handleSnippetEdgeStatsMessage(c.env, id, (payload as { body?: unknown }).body, request => app.fetch(request, c.env, ctx))
  return c.json(BRES)
})

createAllCatch(app, functionName)

/**
 * Placement only moves fetch handlers, so a queue invocation runs away from
 * the replica the replays read. With the PLACED_SELF binding each message runs
 * in the placed fetch handler instead; without it (local), in process. Batches
 * stay small: one invocation may call at most 32 workers through bindings.
 */
async function reportExhaustedPackedQueueFailure(
  env: SnippetEdgeStatsEnv,
  batchQueue: string,
  messageId: string,
  messageAttempt: number,
  queueMaxAttempts: number,
  error: unknown,
) {
  const err = error instanceof Error ? error : new Error(String(error))
  const errorMessage = err.message || String(error)
  cloudlogErr({
    requestId: messageId,
    functionName,
    kind: 'queue_exhausted',
    queueName: batchQueue,
    attempt: messageAttempt,
    maxAttempts: queueMaxAttempts,
    errorMessage,
  })
  const values: Record<string, unknown> = { requestId: messageId, functionName }
  const alertContext = {
    env,
    get: (key: string) => values[key],
  } as unknown as Context
  const envName = getAlertEnvironment(alertContext)
  await sendDiscordAlert(alertContext, {
    content: `🚨 **${functionName}** Queue Exhausted Alert`,
    embeds: [{
      title: `❌ ${batchQueue} exhausted retries`,
      description: `**Error:** ${err.name}\n**Message:** ${errorMessage}`,
      color: 0xFF0000,
      timestamp: new Date().toISOString(),
      fields: [{
        name: 'Queue Details',
        value: `**Queue:** ${batchQueue}\n**Message ID:** ${messageId}\n**Attempt:** ${messageAttempt}/${queueMaxAttempts}`,
        inline: false,
      }],
      footer: { text: `Function: ${functionName} | Environment: ${envName}` },
    }],
  }, {
    agentContext: {
      kind: 'alert',
      envName,
      functionName,
      requestId: messageId,
      errorName: err.name,
      errorMessage,
      fingerprint: buildAlertFingerprint([functionName, 'queue_exhausted', batchQueue, err.name, errorMessage]),
    },
  }).catch((alertError: unknown) => {
    cloudlogErr({ requestId: messageId, functionName, message: 'sendDiscordAlert failed', error: alertError })
  })
}

function queueMessageFileKey(body: unknown): string | null {
  try {
    if (isSnippetEdgeFileResumeMessage(body))
      return body.snippetEdgeStatsFile
    return getR2NotificationObjectKey(body)
  }
  catch {
    return null
  }
}

/**
 * Groups batch messages into concurrent lanes while serializing messages that
 * target the same R2 object key so duplicate R2 event notifications cannot race.
 */
function groupQueueMessageLanes(messages: readonly Message<unknown>[]): Message<unknown>[][] {
  const lanes: Message<unknown>[][] = []
  const lanesByFileKey = new Map<string, Message<unknown>[]>()
  for (const message of messages) {
    const fileKey = queueMessageFileKey(message.body)
    if (fileKey) {
      const existing = lanesByFileKey.get(fileKey)
      if (existing) {
        existing.push(message)
        continue
      }
      const lane = [message]
      lanesByFileKey.set(fileKey, lane)
      lanes.push(lane)
      continue
    }
    lanes.push([message])
  }
  return lanes
}

function createConcurrencyLimiter(limit: number) {
  let active = 0
  const waiting: Array<() => void> = []
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active >= limit)
      await new Promise<void>(resolve => waiting.push(resolve))
    else
      active++
    try {
      return await task()
    }
    finally {
      const next = waiting.shift()
      if (next)
        next()
      else
        active--
    }
  }
}

async function queue(batch: MessageBatch<unknown>, env: SnippetEdgeStatsEnv, ctx: ExecutionContext) {
  const queueMaxAttempts = snippetEdgeQueueMaxAttempts(batch.queue)
  const lanes = groupQueueMessageLanes(batch.messages)
  if (lanes.length === 0)
    return
  // Shared outbound relay cap ensures total concurrent PLACED_SELF fetches never
  // exceed Cloudflare Workers' 6 simultaneous outbound connection limit.
  const limitRelay = createConcurrencyLimiter(SNIPPET_EDGE_PACKED_CHUNK_CONCURRENCY)

  async function processMessage(message: Message<unknown>) {
    const messageAttempt = typeof message.attempts === 'number' && Number.isInteger(message.attempts) && message.attempts > 0
      ? message.attempts
      : 1
    try {
      // A packed replay message is unpacked here: each chunk is relayed on its own.
      await consumeSnippetEdgeStatsMessage(env, message.id, message.body, (id, body, retry) => env.PLACED_SELF
        ? limitRelay(() => relaySnippetEdgeStatsMessage(env, id, body, {
            queueName: batch.queue,
            msgId: id,
            readCount: retry ? retry.attempt : messageAttempt,
            maxReads: retry?.maxAttempts ?? queueMaxAttempts,
          }))
        : handleSnippetEdgeStatsMessage(env, id, body, request => app.fetch(request, env, ctx)))
      message.ack()
    }
    catch (error) {
      cloudlog({ requestId: message.id, message: 'snippet edge stats queue error', error })
      if (messageAttempt >= queueMaxAttempts && isSnippetEdgePackedReplayMessage(message.body))
        ctx.waitUntil(reportExhaustedPackedQueueFailure(env, batch.queue, message.id, messageAttempt, queueMaxAttempts, error))
      message.retry()
    }
  }

  let next = 0
  async function worker() {
    while (next < lanes.length) {
      const lane = lanes[next++]!
      for (const message of lane)
        await processMessage(message)
    }
  }
  await Promise.all(Array.from({ length: Math.min(SNIPPET_EDGE_QUEUE_BATCH_CONCURRENCY, lanes.length) }, worker))
}

export { PluginStateRegion } from './plugin_state_region_do.ts'

export default {
  fetch: app.fetch,
  queue,
}
