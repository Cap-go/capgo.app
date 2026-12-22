export type ServingRegionsStatusResponse
  = | { app_id: string, active: false }
    | { app_id: string, active: true, policy: { regions: string[], mode: 'route' | 'block' } }

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function parseServingRegionsStatus(value: unknown): ServingRegionsStatusResponse {
  if (!isRecord(value) || typeof value.app_id !== 'string' || typeof value.active !== 'boolean')
    throw new Error('Invalid serving policy status response')
  if (!value.active)
    return { app_id: value.app_id, active: false }
  if (
    !isRecord(value.policy)
    || !Array.isArray(value.policy.regions)
    || !value.policy.regions.every((region): region is string => typeof region === 'string')
    || (value.policy.mode !== 'route' && value.policy.mode !== 'block')
  ) {
    throw new Error('Invalid serving policy status response')
  }
  return {
    app_id: value.app_id,
    active: true,
    policy: {
      regions: value.policy.regions,
      mode: value.policy.mode,
    },
  }
}
