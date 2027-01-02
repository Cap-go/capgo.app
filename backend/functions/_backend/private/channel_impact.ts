import type { Context } from 'hono'
import type { ChannelImpactChannelConfig, ChannelImpactStrategy, ChannelImpactSummary, ChannelImpactTarget, ChannelImpactUpdatePackage } from '../utils/channel_impact.ts'
import type { ChannelDevicePopulation } from '../utils/channel_impact_population.ts'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import { HTTPException } from 'hono/http-exception'
import { Hono } from 'hono/tiny'
import { z } from 'zod'
import { CacheHelper } from '../utils/cache.ts'
import { CHANNEL_IMPACT_WINDOW_DAYS, countLegacySelfAssignmentDevices, estimateRolloutReceive, summarizeChannelImpact } from '../utils/channel_impact.ts'
import { parseBody, quickError, simpleError, useCors } from '../utils/hono.ts'
import { middlewareAuth } from '../utils/hono_jwt.ts'
import { cloudlogErr, serializeError } from '../utils/logging.ts'
import { authPrincipal, withRlsContext } from '../utils/pg_rls.ts'
import { appIdSchema } from '../utils/privateAnalyticsValidation.ts'
import { checkPermission } from '../utils/rbac.ts'
import { safeParseSchema } from '../utils/schema_validation.ts'
import { readChannelDevicePopulation } from '../utils/stats.ts'
import { getChannelImpactConfig } from './queries.generated.ts'
import { orgBillingGate } from '../utils/org_billing_gate.ts'

// "Who gets what if I change this channel?" for the console confirm dialogs
// (set a bundle, start a progressive rollout, roll back, revert to the store
// bundle). Channel and bundle rows are read fresh as the caller (one RLS
// transaction); the device population behind the counts is a full device_info
// scan, so it sits behind a short colo cache keyed per app + channel. Several
// targets share one scan, so the revert dialog asks for both choices at once.
const POPULATION_CACHE_TTL_SECONDS = 120
const POPULATION_CACHE_MATCH_TIMEOUT_MS = 200
const POPULATION_CACHE_PATH = '/.channel-impact-population'
const MAX_TARGETS = 3

const targetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('bundle'), version_id: z.number().int().positive() }),
  z.object({ kind: z.literal('builtin') }),
  z.object({ kind: z.literal('previous') }),
])

const bodySchema = z.object({
  app_id: appIdSchema,
  channel_id: z.number().int().positive(),
  targets: z.array(targetSchema).min(1).max(MAX_TARGETS),
  mode: z.enum(['stable', 'rollout']).optional(),
  rollout_percentage_bps: z.number().int().min(0).max(10000).optional(),
})

type ChannelImpactRequest = z.infer<typeof bodySchema>
type RequestedTarget = ChannelImpactRequest['targets'][number]

interface BundleRef {
  id: number
  name: string
  min_update_version?: string | null
  key_id?: string | null
  has_zip?: boolean
}

interface ChannelRow {
  id: number
  name: string
  public: boolean
  allow_device_self_set: boolean
  paused_at: string | null
  disable_auto_update: ChannelImpactStrategy
  disable_auto_update_under_native: boolean
  ios: boolean
  android: boolean
  electron: boolean
  allow_prod: boolean
  allow_dev: boolean
  allow_device: boolean
  allow_emulator: boolean
  update_package: ChannelImpactUpdatePackage | null
  rollout_enabled: boolean | null
  rollout_percentage_bps: number | null
  rollout_paused_at: string | null
  current_bundle: BundleRef | null
  rollout_bundle: BundleRef | null
  previous_bundle: BundleRef | null
  bundles: Array<BundleRef & { deleted: boolean }> | null
  app_allows_self_assignment: boolean
}

export interface ChannelImpactResult extends ChannelImpactSummary {
  target: { kind: 'bundle' | 'builtin', id: number | null, name: string }
  /** Expected devices in the first wave when the target is set as a progressive rollout. */
  rollout_receive: number | null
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
    current_bundle: BundleRef | null
    rollout: { bundle: BundleRef | null, enabled: boolean, percentage_bps: number, paused: boolean }
  }
  /** Bundle the channel served before the current one (rollback choice), when it still exists. */
  previous_bundle: BundleRef | null
  window_days: number
  total_devices: number
  truncated: boolean
  /** Too many channel_devices assignments to check them all: counts for assigned devices are estimates. */
  overrides_truncated: boolean
  /**
   * Devices on updaters that keep self-assigned channels in the legacy server-side
   * store, which the preview cannot read: their channel may differ (only counted when
   * the app lets devices pick a channel).
   */
  legacy_self_assignment_devices: number
  samples_included: boolean
  /** The device population could not be read: `impacts` is empty, the channel and `previous_bundle` are still valid. */
  population_unavailable: boolean
  impacts: ChannelImpactResult[]
  generated_at: string
}

const INTERNAL_VERSION_NAMES = new Set(['builtin', 'unknown'])

function bundleRef(value: BundleRef | null | undefined): BundleRef | null {
  if (!value || INTERNAL_VERSION_NAMES.has(value.name))
    return null
  return { id: Number(value.id), name: value.name }
}

function cacheBucket(ttlSeconds: number, nowMs = Date.now()) {
  return String(Math.floor(nowMs / (ttlSeconds * 1000)))
}

async function readChannelRow(c: Context<MiddlewareKeyVariables>, body: ChannelImpactRequest): Promise<ChannelRow | null> {
  const bundleIds = body.targets.flatMap(target => target.kind === 'bundle' ? [target.version_id] : [])
  // One statement in one RLS transaction: always fresh, and the caller only sees
  // channels, bundles and deploy history their role allows.
  const row = await withRlsContext(c, authPrincipal(c), client => getChannelImpactConfig.run(client, {
    channelId: body.channel_id,
    appId: body.app_id,
    bundleIds,
  }))
  if (!row)
    return null
  return {
    ...row,
    id: Number(row.id),
    app_allows_self_assignment: row.app_allows_self_assignment === true,
  } as ChannelRow
}

async function readPopulation(c: Context<MiddlewareKeyVariables>, appId: string, channel: { id: number, name: string }): Promise<ChannelDevicePopulation> {
  const cache = new CacheHelper(c)
  const cacheKey = cache.buildRequest(POPULATION_CACHE_PATH, {
    appId,
    channelId: String(channel.id),
    channelName: channel.name,
    bucket: cacheBucket(POPULATION_CACHE_TTL_SECONDS),
  })
  const cached = await cache.matchJson<ChannelDevicePopulation>(cacheKey, {
    timeoutMs: POPULATION_CACHE_MATCH_TIMEOUT_MS,
  })
  if (cached)
    return cached
  const population = await readChannelDevicePopulation(c, appId, channel)
  await cache.putJson(cacheKey, population, POPULATION_CACHE_TTL_SECONDS)
  return population
}

function resolveTarget(row: ChannelRow, requested: RequestedTarget): ChannelImpactTarget & { id: number | null } {
  if (requested.kind === 'builtin')
    return { kind: 'builtin', id: null }
  if (requested.kind === 'previous') {
    const previous = row.previous_bundle
    if (!previous)
      throw simpleError('no_previous_bundle', 'This channel has no previous bundle to roll back to')
    return { kind: 'bundle', id: Number(previous.id), name: previous.name, min_update_version: previous.min_update_version ?? null, key_id: previous.key_id ?? null, has_zip: previous.has_zip !== false }
  }
  const bundle = (row.bundles ?? []).find(item => Number(item.id) === requested.version_id)
  if (!bundle || bundle.deleted)
    throw simpleError('cannot_find_version', 'Cannot find version', { version_id: requested.version_id })
  if (INTERNAL_VERSION_NAMES.has(bundle.name))
    return { kind: 'builtin', id: null }
  return { kind: 'bundle', id: Number(bundle.id), name: bundle.name, min_update_version: bundle.min_update_version ?? null, key_id: bundle.key_id ?? null, has_zip: bundle.has_zip !== false }
}

function channelConfig(row: ChannelRow): ChannelImpactChannelConfig {
  return {
    disable_auto_update: row.disable_auto_update,
    disable_auto_update_under_native: !!row.disable_auto_update_under_native,
    ios: !!row.ios,
    android: !!row.android,
    electron: !!row.electron,
    allow_prod: !!row.allow_prod,
    allow_dev: !!row.allow_dev,
    allow_device: !!row.allow_device,
    allow_emulator: !!row.allow_emulator,
    assigned_devices_only: !row.public && !row.allow_device_self_set,
    update_package: row.update_package,
  }
}

export function buildChannelImpactResponse(
  appId: string,
  row: ChannelRow,
  population: ChannelDevicePopulation | null,
  targets: RequestedTarget[],
  options: { mode?: 'stable' | 'rollout', rolloutPercentageBps?: number, includeSamples: boolean, now?: Date },
): ChannelImpactResponse {
  const config = channelConfig(row)
  const rolloutBps = options.rolloutPercentageBps ?? row.rollout_percentage_bps ?? 0
  const resolved = targets.map(requested => resolveTarget(row, requested))
  const impacts = !population ? [] : resolved.map((target) => {
    const summary = summarizeChannelImpact(population.groups, config, target)
    return {
      ...summary,
      // Setups past the cap are not evaluated; the response says so with `truncated`.
      samples: options.includeSamples ? summary.samples : [],
      target: { kind: target.kind, id: target.id, name: target.kind === 'builtin' ? 'builtin' : target.name },
      rollout_receive: options.mode === 'rollout' ? estimateRolloutReceive(summary.receive, rolloutBps) : null,
    } satisfies ChannelImpactResult
  })

  return {
    app_id: appId,
    channel: {
      id: Number(row.id),
      name: row.name,
      public: !!row.public,
      paused: !!row.paused_at,
      strategy: row.disable_auto_update,
      under_native_guard: !!row.disable_auto_update_under_native,
      current_bundle: bundleRef(row.current_bundle),
      rollout: {
        bundle: bundleRef(row.rollout_bundle),
        enabled: !!row.rollout_enabled,
        percentage_bps: row.rollout_percentage_bps ?? 0,
        paused: !!row.rollout_paused_at,
      },
    },
    previous_bundle: bundleRef(row.previous_bundle),
    window_days: CHANNEL_IMPACT_WINDOW_DAYS,
    total_devices: population?.total_devices ?? 0,
    truncated: !!population?.truncated,
    overrides_truncated: !!population?.overrides_truncated,
    legacy_self_assignment_devices: row.app_allows_self_assignment && population ? countLegacySelfAssignmentDevices(population.groups) : 0,
    samples_included: options.includeSamples,
    population_unavailable: !population,
    impacts,
    generated_at: (options.now ?? new Date()).toISOString(),
  }
}

export const app = new Hono<MiddlewareKeyVariables>()

// Paywall (no-op without Stripe).
const billingGate = orgBillingGate()

app.use('/', useCors)

app.post('/', middlewareAuth, billingGate, async (c) => {
  const parsed = safeParseSchema(bodySchema, await parseBody<unknown>(c))
  if (!parsed.success)
    throw simpleError('invalid_body', 'Invalid body')
  const body = parsed.data

  const [canReadChannel, canReadDevices, row] = await Promise.all([
    checkPermission(c, 'channel.read', { appId: body.app_id, channelId: body.channel_id }),
    checkPermission(c, 'app.read_devices', { appId: body.app_id }),
    readChannelRow(c, body).catch((error: unknown) => {
      cloudlogErr({ requestId: c.get('requestId'), message: 'channel_impact channel read failed', error: serializeError(error) })
      return null
    }),
  ])
  if (!canReadChannel)
    throw quickError(403, 'channel_access_denied', 'You can\'t access this channel', { app_id: body.app_id, channel_id: body.channel_id })
  if (!row)
    throw quickError(404, 'channel_not_found', 'Channel not found', { app_id: body.app_id, channel_id: body.channel_id })

  try {
    // The preview is optional: without device counts, still answer with the rollback target.
    const population = await readPopulation(c, body.app_id, { id: Number(row.id), name: row.name }).catch((error: unknown) => {
      cloudlogErr({ requestId: c.get('requestId'), message: 'Error reading channel device population', error: serializeError(error) })
      return null
    })
    return c.json(buildChannelImpactResponse(body.app_id, row, population, body.targets, {
      mode: body.mode,
      rolloutPercentageBps: body.rollout_percentage_bps,
      includeSamples: canReadDevices,
    }))
  }
  catch (error) {
    if (error instanceof HTTPException)
      throw error
    cloudlogErr({ requestId: c.get('requestId'), message: 'Error computing channel impact', error: serializeError(error) })
    throw simpleError('fetch_error', 'Failed to compute channel impact')
  }
})
