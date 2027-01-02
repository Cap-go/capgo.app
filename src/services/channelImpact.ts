import { lessThan, tryParse } from '@std/semver'
import { getConsoleApiHost, useConsole } from '~/services/console'
import { isBreakingChangeGatedByChannelStrategy } from '../../backend/functions/_backend/utils/bundle_compatibility_recovery'

// Mirrors backend/functions/_backend/private/channel_impact.ts.
export type ChannelImpactPlatform = 'ios' | 'android' | 'electron' | 'unknown'
export type ChannelImpactStrategy = 'major' | 'minor' | 'patch' | 'version_number' | 'none'
export type ChannelImpactOutcome
  = | 'receive'
    | 'receive_below_native'
    | 'revert_to_builtin'
    | 'already_on_target'
    | 'blocked_major'
    | 'blocked_minor'
    | 'blocked_patch'
    | 'blocked_metadata'
    | 'blocked_misconfigured'
    | 'blocked_private_channel'
    | 'blocked_under_native'
    | 'blocked_platform'
    | 'blocked_build_type'
    | 'plugin_too_old'
    | 'blocked_key_mismatch'
    | 'blocked_no_bundle'
    | 'unknown_native'

export type ChannelImpactTargetRequest
  = | { kind: 'bundle', version_id: number }
    | { kind: 'builtin' }
    | { kind: 'previous' }

export interface ChannelImpactBundleRef {
  id: number
  name: string
}

export interface ChannelImpactSample {
  device_id: string
  platform: ChannelImpactPlatform
  version_build: string
  version_name: string
  plugin_version: string
  is_prod: boolean | null
  is_emulator: boolean | null
  last_seen: string | null
  outcome: ChannelImpactOutcome
  device_count: number
}

export interface ChannelImpactNativeVersion {
  platform: ChannelImpactPlatform
  version_build: string
  device_count: number
  receive: number
  outcome: ChannelImpactOutcome
  mixed: boolean
}

export interface ChannelImpactResult {
  target: { kind: 'bundle' | 'builtin', id: number | null, name: string }
  total_devices: number
  receive: number
  rollout_receive: number | null
  outcomes: Record<ChannelImpactOutcome, number>
  requirement: { strategy: 'major' | 'minor' | 'patch' | 'metadata', native: string } | null
  native_versions: ChannelImpactNativeVersion[]
  samples: ChannelImpactSample[]
}

export interface ChannelImpactResponse {
  app_id: string
  channel: {
    id: number
    name: string
    public: boolean
    paused: boolean
    strategy: ChannelImpactStrategy
    under_native_guard: boolean
    current_bundle: ChannelImpactBundleRef | null
    rollout: { bundle: ChannelImpactBundleRef | null, enabled: boolean, percentage_bps: number, paused: boolean }
  }
  previous_bundle: ChannelImpactBundleRef | null
  window_days: number
  total_devices: number
  truncated: boolean
  overrides_truncated: boolean
  legacy_self_assignment_devices: number
  samples_included: boolean
  /** The device population could not be read: `impacts` is empty. */
  population_unavailable?: boolean
  impacts: ChannelImpactResult[]
  generated_at: string
}

export interface ChannelImpactRequest {
  appId: string
  channelId: number
  targets: ChannelImpactTargetRequest[]
  mode?: 'stable' | 'rollout'
  rolloutPercentageBps?: number
}

/**
 * Does the channel's update strategy keep this bundle away from the store builds
 * that run the channel's current bundle? Then a native package change is
 * expected, not a problem: the same rule picks the calm email over the crash
 * warning and keeps the Compatibility page quiet. False until the impact is
 * known, so the warning stays up while it loads or when it fails.
 */
export function isNativeChangeGatedByStrategy(response: ChannelImpactResponse | null, impact: ChannelImpactResult | null): boolean {
  if (!response || impact?.target.kind !== 'bundle')
    return false
  return isBreakingChangeGatedByChannelStrategy({
    strategy: response.channel.strategy,
    versionOldName: response.channel.current_bundle?.name,
    versionNewName: impact.target.name,
    minUpdateVersion: impact.requirement?.strategy === 'metadata' ? impact.requirement.native : null,
  })
}

/**
 * Can store builds made for the channel's current bundle receive this bundle?
 * Not when the downgrade guard is on and the bundle is older than the current
 * one (a rollback): `/updates` refuses a bundle below the device's native
 * version. Unknown or unparseable versions answer yes, so the warning keeps
 * its strongest wording.
 */
export function nativeChangeReachesCurrentStoreBuilds(response: ChannelImpactResponse | null, impact: ChannelImpactResult | null): boolean {
  if (!response?.channel.under_native_guard || impact?.target.kind !== 'bundle')
    return true
  const target = tryParse(impact.target.name)
  const current = response.channel.current_bundle?.name ? tryParse(response.channel.current_bundle.name) : undefined
  if (!target || !current)
    return true
  return !lessThan(target, current)
}

export const STRATEGY_BLOCKED_OUTCOMES: ReadonlySet<ChannelImpactOutcome> = new Set(['blocked_major', 'blocked_minor', 'blocked_patch', 'blocked_metadata'])

// The server already caches the device scan; this only makes reopening the
// same dialog instant and collapses duplicate in-flight requests.
const CLIENT_CACHE_MS = 15_000
const cache = new Map<string, { at: number, promise: Promise<ChannelImpactResponse> }>()

// The signed-in user is part of the key: a preview is never reused for another account.
function cacheKey(userId: string, request: ChannelImpactRequest) {
  return JSON.stringify([userId, request.appId, request.channelId, request.targets, request.mode ?? 'stable', request.rolloutPercentageBps ?? null])
}

export class ChannelImpactError extends Error {
  constructor(public status: number, public code?: string) {
    super(`channel impact request failed (${status})`)
    this.name = 'ChannelImpactError'
  }
}

async function requestChannelImpact(token: string, request: ChannelImpactRequest): Promise<ChannelImpactResponse> {
  const response = await fetch(`${getConsoleApiHost()}/private/channel_impact`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'authorization': `Bearer ${token}`,
    },
    body: JSON.stringify({
      app_id: request.appId,
      channel_id: request.channelId,
      targets: request.targets,
      mode: request.mode,
      rollout_percentage_bps: request.rolloutPercentageBps,
    }),
  })
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null
    throw new ChannelImpactError(response.status, body?.error)
  }
  return await response.json() as ChannelImpactResponse
}

// One warm-up per channel and minute fills the server cache of the device scan.
// A dialog opened while it runs waits for it instead of starting a second scan
// (the server cannot share one in-flight scan between requests).
const WARM_INTERVAL_MS = 60_000
const warmups = new Map<string, { at: number, promise: Promise<unknown> }>()

function warmKey(appId: string, channelId: number) {
  return `${appId}|${channelId}`
}

export function warmChannelImpactCache(appId: string, channelId: number) {
  const key = warmKey(appId, channelId)
  const now = Date.now()
  const previous = warmups.get(key)
  if (previous && now - previous.at < WARM_INTERVAL_MS)
    return
  const promise = fetchChannelImpact({ appId, channelId, targets: [{ kind: 'builtin' }] }, { skipWarmupWait: true }).catch(() => null)
  warmups.set(key, { at: now, promise })
}

export async function fetchChannelImpact(request: ChannelImpactRequest, options: { skipWarmupWait?: boolean } = {}): Promise<ChannelImpactResponse> {
  if (!options.skipWarmupWait)
    await warmups.get(warmKey(request.appId, request.channelId))?.promise
  const { data } = await useConsole().auth.getSession()
  const session = data.session
  if (!session?.access_token || !session.user?.id)
    throw new ChannelImpactError(401)
  const key = cacheKey(session.user.id, request)
  const now = Date.now()
  const hit = cache.get(key)
  if (hit && now - hit.at < CLIENT_CACHE_MS)
    return hit.promise
  const promise = requestChannelImpact(session.access_token, request)
  cache.set(key, { at: now, promise })
  // A failed request must not be served from the cache.
  const evict = () => {
    if (cache.get(key)?.promise === promise)
      cache.delete(key)
  }
  promise.then((response) => {
    if (response.population_unavailable)
      evict()
  }, evict)
  return promise
}

/** Drop cached previews of a channel after it changed (bundle set, reverted, rolled out). */
export function invalidateChannelImpact(channelId?: number) {
  if (channelId == null) {
    cache.clear()
    return
  }
  for (const key of cache.keys()) {
    const [, , cachedChannelId] = JSON.parse(key) as [string, string, number]
    if (cachedChannelId === channelId)
      cache.delete(key)
  }
}

export function formatImpactPercent(part: number, total: number) {
  if (!total)
    return '0%'
  const value = (part / total) * 100
  const digits = value > 0 && value < 1 ? 1 : 0
  return `${value.toLocaleString(undefined, { maximumFractionDigits: digits })}%`
}
