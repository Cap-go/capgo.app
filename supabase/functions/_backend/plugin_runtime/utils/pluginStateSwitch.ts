import type { Context } from 'hono'
import { getEnv } from './utils.ts'

/**
 * Rollout switch of the KV plugin state (pluginState.ts), without its
 * readers, so the edge cache and pg.ts can consult it without an import
 * cycle. `PLUGIN_STATE_KV` = off | on | N% of devices.
 */

type AnyContext = Context<any>

/** `off` | `on` | a percentage such as `1%`, `0.5` or `25`, in basis points. */
export function parsePluginStateShareBps(value: string) {
  const raw = value.replace(/\s+/g, '').toLowerCase()
  if (raw === 'on')
    return 10_000
  if (!/^\d+(?:\.\d+)?%?$/.test(raw))
    return 0
  const percent = Number(raw.replace(/%$/, ''))
  if (!Number.isFinite(percent) || percent <= 0)
    return 0
  return Math.min(Math.round(percent * 100), 10_000)
}

/** Stable bucket 0-9999 (FNV-1a), independent of the edge cache bucket. */
export function pluginStateBucket(appId: string, deviceId: string) {
  let hash = 0x811C9DC5
  for (const char of `plugin-state:${appId}:${deviceId}`) {
    hash ^= char.codePointAt(0) ?? 0
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0) % 10_000
}

/**
 * Longest snippet fill from a non-shared (canary) KV answer.
 *
 * Shared authoritative KV answers (`isPluginStateShared`) use the normal fill
 * TTL: every publication durably purges `pluginStateAppCacheTag(appId)` and
 * cold fills reconcile against strongly consistent R2 (`reconcileDocument` in
 * pluginState.ts). Partial/non-authoritative canary fills stay tightly bounded.
 */
export const PLUGIN_STATE_FILL_MAX_TTL_SECONDS = 30

/**
 * Published deletions are trusted and full-KV regions share snippet edge
 * answers by default (opt out with `PLUGIN_STATE_KV_AUTHORITATIVE=false`).
 */
export function isPluginStateAuthoritative(c: AnyContext) {
  return getEnv(c, 'PLUGIN_STATE_KV_AUTHORITATIVE').trim().toLowerCase() !== 'false'
}

/**
 * KV answers may be shared with every device: authoritative AND every device
 * reads KV. A partial share keeps the database cohort on its own answers.
 */
export function isPluginStateShared(c: AnyContext) {
  return isPluginStateAuthoritative(c) && pluginStateShareBps(c) >= 10_000
}

/**
 * Share of devices this worker serves from KV, in basis points (0 without the
 * PLUGIN_STATE binding). The snippet uses it to keep each cohort on its own
 * edge answers (snippetEdgeAnswer.ts).
 */
export function pluginStateShareBps(c: AnyContext) {
  if (!(c.env as { PLUGIN_STATE?: unknown } | undefined)?.PLUGIN_STATE)
    return 0
  return parsePluginStateShareBps(getEnv(c, 'PLUGIN_STATE_KV'))
}

/** Tests: a request served from the plugin state must never open a database connection. */
export function isPluginStateStrict(c: AnyContext) {
  return getEnv(c, 'PLUGIN_STATE_KV_STRICT').trim().toLowerCase() === 'true'
}

const servedRequests = new WeakSet<object>()

/** This request is answered from the plugin state (its edge cache reads are skipped). */
export function markPluginStateServed(c: AnyContext) {
  servedRequests.add(c.req.raw)
}

export function unmarkPluginStateServed(c: AnyContext) {
  servedRequests.delete(c.req.raw)
}

export function isPluginStateServed(c: AnyContext) {
  return servedRequests.has(c.req.raw)
}

const cohortRequests = new WeakSet<object>()

/** This device is in the KV share, whether or not its documents were ready. */
export function markPluginStateCohort(c: AnyContext) {
  cohortRequests.add(c.req.raw)
}

/**
 * Database reads of this request use the EU replica, not the region's own:
 * the worker serves every device from KV (`on`), or this device is in the KV
 * share. KV misses and fallbacks then never touch the regional replica, which
 * only serves the database cohort of a partial rollout and can be retired once
 * its region is `on`.
 */
export function readsUseEUReplica(c: AnyContext) {
  return pluginStateShareBps(c) >= 10_000 || cohortRequests.has(c.req.raw)
}
