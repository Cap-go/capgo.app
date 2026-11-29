import type { R2Bucket } from '@cloudflare/workers-types'
import type { Context } from 'hono'
import type { ServingPolicy } from './servingRegions.ts'
import { servingRegionReaderEpoch } from './servingRegionRollout.js'
import { CacheHelper } from './cache.ts'
import { quickError } from './hono.ts'
import { cloudlogErr, serializeError } from './logging.ts'
import { admitServingRequest, requestServingAdmission } from './servingPolicyAdmission.ts'
import { trustedIngressRegion } from './servingRegionIngress.ts'
import { isRestrictedServingPolicy, parseServingPolicy, servingPolicyKey } from './servingRegions.ts'
import { servingPolicyStatusBaseUrl } from './servingPolicyGateway.ts'
import { updatesAppCacheTag } from './updatesCacheTag.ts'
import { backgroundTask, getEnv } from './utils.ts'

export { requestServingAdmission, requestServingPolicy, servingCachePartition } from './servingPolicyAdmission.ts'

export interface ServingPolicyDocument { f: 1, app_id: string, generation: string, policy: ServingPolicy }

/**
 * Restricted answers carry their allowed regions. The snippet stores them in
 * its per-app edge entry (and never fills app answers from them), so later
 * requests from a deselected region are denied at the edge.
 */
export const SERVING_REGIONS_HEADER = 'X-Serving-Regions'
/** A policy-store outage, not an unhealthy worker: the snippet must not open its circuit. */
export const SERVING_POLICY_UNAVAILABLE_HEADER = 'X-Serving-Policy'

/**
 * Policies change almost never. The enforcement copy lives in the Cache API
 * under the app's main purge tag; a policy publication purges that tag (with
 * the usual +3s/+10s/+60s/+180s re-purges), so this TTL is only a backstop
 * for a lost purge.
 */
export const SERVING_POLICY_CACHE_TTL_SECONDS = 86400
const POLICY_CACHE_PATH = '/.serving-policy-v1'
const POLICY_CACHE_MATCH_TIMEOUT_MS = 20
const POLICY_STORE_TIMEOUT_MS = 100

export function parseServingPolicyDocument(value: unknown, appId: string): ServingPolicyDocument {
  if (!value || typeof value !== 'object' || !('f' in value) || value.f !== 1
    || !('app_id' in value) || value.app_id !== appId
    || !('generation' in value) || typeof value.generation !== 'string' || !/^[1-9]\d{0,18}$/.test(value.generation)
    || !('policy' in value) || !value.policy || typeof value.policy !== 'object'
    || !('regions' in value.policy) || !('mode' in value.policy))
    throw new Error('Invalid serving policy document')
  return { f: 1, app_id: appId, generation: value.generation, policy: parseServingPolicy(value.policy.regions, value.policy.mode) }
}

async function readPolicyObject(bucket: R2Bucket, appId: string): Promise<ServingPolicyDocument | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      (async () => {
        const object = await bucket.get(servingPolicyKey(appId))
        return object ? parseServingPolicyDocument(await object.json(), appId) : null
      })(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Serving policy timeout')), POLICY_STORE_TIMEOUT_MS)
      }),
    ])
  }
  finally {
    clearTimeout(timer)
  }
}

/**
 * Strong read of the published document, for the status gateway (console)
 * and runtimes without the R2 binding. Never used per plugin request by a
 * Worker: enforcement reads cachedServingPolicy.
 */
export async function readServingPolicy(c: Context, appId: string): Promise<ServingPolicyDocument> {
  const bucket: R2Bucket | undefined = c.env?.PLUGIN_STATE_POINTERS
  if (!bucket) {
    // Deno shares the gate but has no R2 binding. Fetch only control metadata,
    // never app data or a primary database. No caller-selected origin.
    const targets: unknown = c.env?.PLUGIN_REGION_TARGETS ?? getEnv(c, 'PLUGIN_REGION_TARGETS')
    if (typeof targets !== 'string' || !targets)
      throw new Error('Serving policy gateway is not configured')
    const url = new URL(encodeURIComponent(appId), servingPolicyStatusBaseUrl(targets))
    const response = await fetch(url, {
      redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(1000),
    })
    if (!response.ok)
      throw new Error('Serving policy store unavailable')
    const value: unknown = await response.json()
    if (!value || typeof value !== 'object' || !('active' in value) || value.active !== true
      || !('epoch' in value) || value.epoch !== servingRegionReaderEpoch)
      throw new Error('Serving policy gateway is not active for this release')
    return parseServingPolicyDocument(value, appId)
  }
  const doc = await readPolicyObject(bucket, appId)
  if (!doc)
    throw new Error('Serving policy not initialized')
  return doc
}

function parseCachedPolicy(value: unknown): ServingPolicy | null {
  if (!value || typeof value !== 'object' || !('v' in value) || !value.v || typeof value.v !== 'object'
    || !('regions' in value.v) || !('mode' in value.v))
    return null
  try {
    return parseServingPolicy(value.v.regions, value.v.mode)
  }
  catch {
    return null
  }
}

/**
 * Stores the copy, then closes the race with a publication purge in the
 * write path: a publication writes R2 before its ACK queues the purge, so
 * once the put has fully landed, a re-read that still sees the generation we
 * filled from means any purge for a newer one runs after our put and evicts
 * it. A re-read that sees another generation (or fails) deletes our copy.
 * The long TTL stays a backstop only.
 */
async function refillPolicyCopy(helper: CacheHelper, request: Request, bucket: R2Bucket, appId: string, policy: ServingPolicy, generation: string | null) {
  if (!await helper.putJson(request, { v: policy }, SERVING_POLICY_CACHE_TTL_SECONDS, { tags: [updatesAppCacheTag(appId)] }))
    return
  let current: string | null | undefined
  try {
    current = (await readPolicyObject(bucket, appId))?.generation ?? null
  }
  catch {
    current = undefined
  }
  if (current !== generation)
    await helper.delete(request)
}

/**
 * The enforcement read: one local Cache API lookup, R2 only when this data
 * center has no copy yet. No policy publication can be missed for longer
 * than its purge takes (the R2 read and the refill both happen within the
 * re-purge ladder). An app without a published document reads as the legacy
 * all-regions/Route default: restrictive policies are always published, and
 * their publication purges any cached default.
 */
export async function cachedServingPolicy(c: Context, appId: string): Promise<ServingPolicy> {
  const bucket: R2Bucket | undefined = c.env?.PLUGIN_STATE_POINTERS
  // Deno has neither the binding nor a purge-tagged cache: it asks the gateway.
  if (!bucket)
    return (await readServingPolicy(c, appId)).policy
  const helper = new CacheHelper(c)
  const request = helper.buildRequest(POLICY_CACHE_PATH, { app_id: appId })
  const cached = parseCachedPolicy(await helper.matchJson<unknown>(request, { timeoutMs: POLICY_CACHE_MATCH_TIMEOUT_MS }))
  if (cached)
    return cached
  const doc = await readPolicyObject(bucket, appId)
  const policy = doc?.policy ?? parseServingPolicy(undefined, undefined)
  if (helper.available) {
    try {
      await backgroundTask(c, refillPolicyCopy(helper, request, bucket, appId, policy, doc?.generation ?? null))
    }
    catch (error) {
      // Best effort: the next request in this data center reads R2 again.
      cloudlogErr({ requestId: c.get('requestId'), message: 'serving policy cache refill failed', app_id: appId, error: serializeError(error) })
    }
  }
  return policy
}

/** Throws 403 unless this request's own trusted ingress is allowed. Client headers have no authority. */
export function assertServingIngress(c: Context, policy: ServingPolicy) {
  if (!isRestrictedServingPolicy(policy))
    return
  c.header(SERVING_REGIONS_HEADER, policy.regions.join(','))
  const ingress = trustedIngressRegion(c.req.raw.cf?.colo)
  // Unknown ingress cannot be attested: deny instead of guessing.
  if (!ingress || !policy.regions.includes(ingress))
    throw quickError(403, 'serving_region_blocked', 'Requests from this region are blocked')
}

export async function enforceServingPolicy(c: Context, appId: string) {
  // An immutable deployment artifact, never a request header/envclient or KV miss.
  // Disabled releases retain the exact legacy data/cache path without control I/O.
  if (!servingRegionReaderEpoch)
    return
  // Shared handlers can call the gate twice without a second lookup.
  const admitted = requestServingAdmission(c)
  if (admitted) {
    if (admitted.appId !== appId)
      throw quickError(503, 'serving_policy_unavailable', 'Serving policy app identity mismatch')
    return
  }
  let policy: ServingPolicy
  try {
    policy = await cachedServingPolicy(c, appId)
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'serving policy unavailable', app_id: appId, error: serializeError(error) })
    c.header(SERVING_POLICY_UNAVAILABLE_HEADER, 'unavailable')
    throw quickError(503, 'serving_policy_unavailable', 'Regional serving policy temporarily unavailable', {}, undefined, { alert: false })
  }
  assertServingIngress(c, policy)
  admitServingRequest(c, { appId, policy })
}
