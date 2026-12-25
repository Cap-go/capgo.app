import type { Context } from 'hono'
import type { ServingPolicy } from './servingRegions.ts'
import { compareServingRegions, isRestrictedServingPolicy } from './servingRegions.ts'

/**
 * The policy a request was admitted with. Dependency-free (no cache or store
 * imports) so the cache helper and replica selector can read it.
 */
export interface ServingAdmission { appId: string, policy: ServingPolicy }

const admissions = new WeakMap<Request, ServingAdmission>()

export function admitServingRequest(c: Context, admission: ServingAdmission) {
  admissions.set(c.req.raw, admission)
}

export function requestServingAdmission(c: Context) {
  return admissions.get(c.req.raw)
}

export function requestServingPolicy(c: Context) {
  return admissions.get(c.req.raw)?.policy
}

/** Stable policy partition: tightened settings cannot reuse entries filled from disabled replicas. */
export function servingCachePartition(c: Context) {
  const policy = requestServingPolicy(c)
  return policy && isRestrictedServingPolicy(policy) ? [...policy.regions].sort(compareServingRegions).join(',') : null
}
