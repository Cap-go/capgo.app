// POST /plugin_state/prewarm ({app_ids} | {push}): warm this region's plugin
// state cache (utils/pluginStatePrewarm.ts). Called by the API worker with the
// shared API secret after a publication purge, and by `POST /app/:id/prewarm`.

import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import type { PluginStatePrewarmResult } from '../utils/pluginStatePrewarm.ts'
import { Hono } from 'hono/tiny'
import { timingSafeEqual } from 'hono/utils/buffer'
import { BRES, quickError } from '../utils/hono.ts'
import { applyPushedPluginStateApp, executionColo, mapWithConcurrency, prewarmOperations, prewarmPluginStateApp } from '../utils/pluginStatePrewarm.ts'
import { PREWARM_CALL_BUDGET_MS, PREWARM_CLEANUP_RESERVE_MS, PREWARM_MAX_APPS } from '../utils/pluginStatePrewarmLimits.ts'
import { parsePushedPluginStatePayload, PayloadTooLargeError, readPrewarmRequestBody, UnsupportedEncodingError } from '../utils/pluginStatePushPrewarm.ts'
import { getEnv, isValidAppIdFormat } from '../utils/utils.ts'

const PREWARM_CONCURRENCY = 4

export const app = new Hono<MiddlewareKeyVariables>()

app.post('/', async (c) => {
  const secret = getEnv(c, 'API_SECRET')
  const provided = c.req.header('apisecret')
  if (!secret || !provided || !await timingSafeEqual(provided, secret))
    throw quickError(401, 'invalid_api_secret', 'Invalid API secret')

  let body: unknown = null
  try {
    body = await readPrewarmRequestBody(c.req.raw)
  }
  catch (error) {
    if (error instanceof PayloadTooLargeError)
      throw quickError(413, 'payload_too_large', error.message)
    if (error instanceof UnsupportedEncodingError)
      throw quickError(400, 'invalid_content_encoding', error.message)
    // Malformed JSON or corrupt gzip falls through to 400 validation below.
    body = null
  }

  const record = body && typeof body === 'object' && !Array.isArray(body)
    ? body as { app_ids?: unknown, push?: unknown }
    : null
  if (!record || (record.push !== undefined && record.app_ids !== undefined))
    throw quickError(400, record?.push !== undefined ? 'invalid_push_payload' : 'invalid_app_ids', 'Expected either app_ids or push prewarm payload')

  async function runPrewarm<T>(
    items: readonly T[],
    appIdOf: (item: T) => string,
    runItem: (item: T, budgetEndsAt: number, ops: ReturnType<typeof prewarmOperations>) => Promise<PluginStatePrewarmResult>,
  ) {
    const budgetEndsAt = Date.now() + PREWARM_CALL_BUDGET_MS
    // Where this call runs, which is the cache it warms (read alongside the prewarm).
    const ranIn = executionColo()
    // One operation budget for the whole call: every app and retry draws from it.
    const ops = prewarmOperations()
    const results = await mapWithConcurrency(items, PREWARM_CONCURRENCY, async (item): Promise<PluginStatePrewarmResult> => {
      // The last PREWARM_CLEANUP_RESERVE_MS only finish cleanups: no app starts then.
      if (Date.now() >= budgetEndsAt - PREWARM_CLEANUP_RESERVE_MS)
        return { app_id: appIdOf(item), revision: null, cached: 0, skipped: 'budget' }
      return runItem(item, budgetEndsAt, ops)
    })
    // colo: where the call entered Cloudflare. ran_in: where it ran. The caller
    // compares them when Cloudflare sends no cf-placement on the response.
    return c.json({ ...BRES, colo: c.req.raw.cf?.colo ?? null, ran_in: await ranIn, results })
  }

  if (record.push !== undefined) {
    const pushedApps = await parsePushedPluginStatePayload(record.push)
    if (!pushedApps)
      throw quickError(400, 'invalid_push_payload', `push must list 1 to ${PREWARM_MAX_APPS} valid plugin state payloads`)
    return runPrewarm(pushedApps, item => item.app_id, (pushedApp, budgetEndsAt, ops) => applyPushedPluginStateApp(c, pushedApp, budgetEndsAt, ops))
  }

  // Legacy pull mode: validate app_ids and let the worker read WEUR R2/KV.
  const raw = record.app_ids
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > PREWARM_MAX_APPS)
    throw quickError(400, 'invalid_app_ids', `app_ids must list 1 to ${PREWARM_MAX_APPS} valid app ids`)
  const appIds = [...new Set((raw as unknown[]).filter((id): id is string => typeof id === 'string' && isValidAppIdFormat(id)))]
  if (appIds.length === 0)
    throw quickError(400, 'invalid_app_ids', `app_ids must list 1 to ${PREWARM_MAX_APPS} valid app ids`)
  return runPrewarm(appIds, appId => appId, (appId, budgetEndsAt, ops) => prewarmPluginStateApp(c, appId, budgetEndsAt, ops))
})
