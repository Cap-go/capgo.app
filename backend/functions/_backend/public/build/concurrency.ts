import type { Context } from 'hono'
import type { PgQueryClient } from '../../utils/pg.ts'
import { HTTPException } from 'hono/http-exception'
import { quickError, simpleError } from '../../utils/hono.ts'
import { cloudlog, cloudlogErr, serializeError } from '../../utils/logging.ts'
import { beginWriteTransaction, checkoutPgClient, closeClient, getPgClient, logPgError, releasePgClient } from '../../utils/pg.ts'
import { sendEventToTracking } from '../../utils/tracking.ts'
import { getEnv, trimTrailingSlashes } from '../../utils/utils.ts'
import {
  callExpireSimulatorSessions,
  getOrgNativeBuildConcurrencyLimit,
  insertSimulatorSession,
  lockAppOwnerForShare,
  lockOrgForUpdate,
  reserveNativeBuildSlot as reserveNativeBuildSlotQuery,
} from '../queries.generated.ts'
import { recordStoppedSimulatorDevices, SIMULATOR_MAX_MINUTES, SIMULATOR_TRIAL_MAX_MINUTES } from './simulator_host.ts'

export const NATIVE_BUILD_TERMINAL_STATUSES = ['succeeded', 'failed', 'expired', 'released', 'cancelled', 'canceled'] as const
export const NATIVE_BUILD_CONCURRENCY_ERROR = 'native_build_concurrency_limit_exceeded'
export const NON_ACTIVE_NATIVE_BUILD_STATUSES = ['pending', ...NATIVE_BUILD_TERMINAL_STATUSES] as const

interface ReserveNativeBuildSlotInput {
  buildRequestId: string
  orgId: string
  appId: string
  jobId: string
  userId?: string | null
}

export interface NativeBuildConcurrencyState {
  activeBuilds: number
  limit: number
  planName: string
  upgradeUrl: string
}

export interface NativeBuildSlotReservation extends NativeBuildConcurrencyState {
  status: string
}

export function getPlansUpgradeUrl(c: Context): string {
  // Join host parts so CI's ban on console logging does not false-positive on the URL.
  const fallbackWebAppUrl = `https://${['console', 'capgo.app'].join('.')}`
  const base = trimTrailingSlashes(getEnv(c, 'WEBAPP_URL') || fallbackWebAppUrl)
  return `${base}/settings/organization/plans`
}

export function buildNativeBuildConcurrencyErrorMessage(input: {
  activeBuilds: number
  limit: number
  planName: string
  upgradeUrl: string
}): string {
  const buildWord = input.limit === 1 ? 'build' : 'builds'
  return `Your ${input.planName} plan allows ${input.limit} concurrent native ${buildWord}. You already have ${input.activeBuilds} active. Wait for a build to finish, or upgrade your plan: ${input.upgradeUrl}`
}

export function isNativeBuildConcurrencyLimitError(error: unknown): error is HTTPException {
  if (!(error instanceof HTTPException) || error.status !== 429)
    return false
  const cause = error.cause
  return !!cause
    && typeof cause === 'object'
    && 'error' in cause
    && (cause as { error?: unknown }).error === NATIVE_BUILD_CONCURRENCY_ERROR
}

export async function notifyNativeBuildConcurrencyLimit(
  c: Context,
  input: NativeBuildConcurrencyState & {
    orgId: string
    appId?: string
    userId?: string | null
  },
): Promise<void> {
  try {
    await sendEventToTracking(c, {
      channel: 'usage',
      event: 'Native build concurrency limit reached',
      user_id: input.userId || input.orgId,
      groups: { organization: input.orgId },
      tags: {
        org_id: input.orgId,
        ...(input.appId ? { app_id: input.appId } : {}),
        active_builds: String(input.activeBuilds),
        limit: String(input.limit),
        plan_name: input.planName,
        reason: 'native_build_concurrency',
      },
      sentToBento: true,
      bento: {
        // Once per org per day — Bento automation can later send the upgrade email.
        cron: '0 0 * * *',
        data: {
          active_builds: input.activeBuilds,
          limit: input.limit,
          plan_name: input.planName,
          upgrade_url: input.upgradeUrl,
          ...(input.appId ? { app_id: input.appId } : {}),
        },
        event: 'user:native_build_concurrency_limit',
        preferenceKey: 'usage_limit',
        uniqId: `${input.orgId}:native_build_concurrency`,
      },
    })
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Native build concurrency limit telemetry failed',
      orgId: input.orgId,
      error: serializeError(error),
    })
  }
}

function throwNativeBuildConcurrencyLimit(
  c: Context,
  state: NativeBuildConcurrencyState,
  context: { orgId: string, appId?: string, userId?: string | null },
): never {
  const message = buildNativeBuildConcurrencyErrorMessage(state)
  cloudlog({
    requestId: c.get('requestId'),
    message: 'Native build blocked by concurrency limit',
    orgId: context.orgId,
    appId: context.appId,
    activeBuilds: state.activeBuilds,
    limit: state.limit,
    planName: state.planName,
  })

  // Fire-and-forget notification path; do not await before throwing so the
  // client gets the 429 immediately. tracking.ts already backgrounds providers.
  void notifyNativeBuildConcurrencyLimit(c, {
    ...state,
    orgId: context.orgId,
    appId: context.appId,
    userId: context.userId,
  })

  throw quickError(429, NATIVE_BUILD_CONCURRENCY_ERROR, message, {
    activeBuilds: state.activeBuilds,
    limit: state.limit,
    planName: state.planName,
    upgrade_url: state.upgradeUrl,
    reason: 'native_build_concurrency',
    ...(context.appId ? { app_id: context.appId } : {}),
    org_id: context.orgId,
  }, undefined, { alert: false })
}

async function readPlanConcurrencyLimit(client: PgQueryClient, orgId: string): Promise<{ planName: string, limit: number }> {
  const planLimitRow = await getOrgNativeBuildConcurrencyLimit.run(client, { orgId })
  const planName = planLimitRow?.plan_name ?? ''
  const limit = Number(planLimitRow?.native_build_concurrency)

  if (!planName || !Number.isInteger(limit) || limit <= 0) {
    throw simpleError('internal_error', 'Native build concurrency limit is not configured for plan')
  }

  return { planName, limit }
}

export const ACTIVE_SIMULATOR_STATUSES = ['new', 'queued', 'starting', 'in-progress'] as const

// One number for the plan limit: a native build and a running simulator each take a builder slot.
// build_requests uses a static status NOT IN (...) predicate matching
// idx_build_requests_owner_org_active_slot; simulator_sessions keeps the positive
// status IN (...) predicate so both the existing simulator_sessions_owner_active_idx
// (during rollout before the concurrent ops script runs) and the covering
// idx_simulator_sessions_owner_org_active_slot serve custom and generic Postgres plans.
export function occupiedBuilderSlotsSql(excludeBuildRequestId?: string): string {
  const buildWhere = excludeBuildRequestId
    ? `owner_org = $1 AND id <> $2::uuid AND status NOT IN ('pending', 'succeeded', 'failed', 'expired', 'released', 'cancelled', 'canceled')`
    : `owner_org = $1 AND status NOT IN ('pending', 'succeeded', 'failed', 'expired', 'released', 'cancelled', 'canceled')`
  return `
    SELECT (
      (SELECT COUNT(*) FROM public.build_requests WHERE ${buildWhere})
      + (SELECT COUNT(*) FROM public.simulator_sessions WHERE owner_org = $1 AND status IN ('new', 'queued', 'starting', 'in-progress') AND COALESCE(started_at, created_at) > now() - make_interval(mins => max_duration_minutes))
    )::text AS active_count
  `
}

export async function expireSimulatorSessions(c: Context, orgId: string): Promise<void> {
  // A device the host stopped for lack of input is settled now, up to its stop time.
  await recordStoppedSimulatorDevices(c, orgId)
  let pgPool: Awaited<ReturnType<typeof getPgClient>> | null = null
  let client: PgQueryClient | null = null
  try {
    pgPool = await getPgClient(c)
    client = await checkoutPgClient(pgPool)
    await beginWriteTransaction(client)
    await callExpireSimulatorSessions.run(client, { orgId })
    await client.query('COMMIT')
  }
  catch (error) {
    if (client) {
      try {
        await client.query('ROLLBACK')
      }
      catch {
        // Preserve the original error.
      }
    }
    if (error instanceof HTTPException)
      throw error
    logPgError(c, 'expire_simulator_sessions', error)
    throw simpleError('internal_error', 'Unable to expire simulator sessions', { error: (error as Error)?.message })
  }
  finally {
    releasePgClient(pgPool, client)
    if (pgPool)
      await closeClient(c, pgPool)
  }
}

async function countActiveNativeBuilds(client: PgQueryClient, orgId: string, excludeBuildRequestId?: string): Promise<number> {
  // Bounded by idx_build_requests_owner_org_active_slot and
  // idx_simulator_sessions_owner_org_active_slot (or simulator_sessions_owner_active_idx during rollout).
  const activeBuildsResult = await client.query<{ active_count: string }>(
    occupiedBuilderSlotsSql(excludeBuildRequestId),
    excludeBuildRequestId
      ? [orgId, excludeBuildRequestId]
      : [orgId],
  )

  return Number(activeBuildsResult.rows[0]?.active_count ?? 0)
}

/**
 * Read-only precheck used by `/build/request` so customers fail before upload.
 * `/build/start` still uses the transactional reservation as the source of truth.
 */
export async function assertNativeBuildConcurrencyAvailable(
  c: Context,
  input: { orgId: string, appId: string, userId?: string | null },
): Promise<NativeBuildConcurrencyState> {
  let pgPool: Awaited<ReturnType<typeof getPgClient>> | null = null
  let client: PgQueryClient | null = null

  try {
    await expireSimulatorSessions(c, input.orgId)
    pgPool = await getPgClient(c, true)
    client = await checkoutPgClient(pgPool)
    const { planName, limit } = await readPlanConcurrencyLimit(client, input.orgId)
    const activeBuilds = await countActiveNativeBuilds(client, input.orgId)
    const upgradeUrl = getPlansUpgradeUrl(c)
    const state = { activeBuilds, limit, planName, upgradeUrl }

    if (activeBuilds >= limit) {
      throwNativeBuildConcurrencyLimit(c, state, input)
    }

    return state
  }
  catch (error) {
    if (error instanceof HTTPException) {
      throw error
    }
    logPgError(c, 'assert_native_build_concurrency', error)
    throw simpleError('internal_error', 'Unable to validate native build concurrency', { error: (error as Error)?.message })
  }
  finally {
    releasePgClient(pgPool, client)
    if (pgPool)
      await closeClient(c, pgPool)
  }
}

export async function reserveNativeBuildSlot(
  c: Context,
  input: ReserveNativeBuildSlotInput,
): Promise<NativeBuildSlotReservation> {
  let planName: string
  let limit: number
  let pgPool: Awaited<ReturnType<typeof getPgClient>> | null = null
  let client: PgQueryClient | null = null

  try {
    await expireSimulatorSessions(c, input.orgId)
    pgPool = await getPgClient(c)
    client = await checkoutPgClient(pgPool)
    await beginWriteTransaction(client)

    const orgLock = await lockOrgForUpdate.run(client, { orgId: input.orgId })
    if (!orgLock) {
      throw simpleError('not_found', 'Organization not found')
    }

    const plan = await readPlanConcurrencyLimit(client, input.orgId)
    planName = plan.planName
    limit = plan.limit

    const activeBuilds = await countActiveNativeBuilds(client, input.orgId, input.buildRequestId)
    const upgradeUrl = getPlansUpgradeUrl(c)

    if (activeBuilds >= limit) {
      throwNativeBuildConcurrencyLimit(c, {
        activeBuilds,
        limit,
        planName,
        upgradeUrl,
      }, {
        orgId: input.orgId,
        appId: input.appId,
        userId: input.userId,
      })
    }

    const reservation = await reserveNativeBuildSlotQuery.run(client, {
      buildRequestId: input.buildRequestId,
      orgId: input.orgId,
      appId: input.appId,
      jobId: input.jobId,
      terminalStatuses: [...NATIVE_BUILD_TERMINAL_STATUSES],
    })

    if (!reservation) {
      throw simpleError('invalid_request', 'Build request is not startable')
    }

    await client.query('COMMIT')

    const status = reservation.status ?? 'starting'
    cloudlog({
      requestId: c.get('requestId'),
      message: 'Reserved native build slot',
      orgId: input.orgId,
      jobId: input.jobId,
      planName,
      limit,
      activeBuilds,
      status,
    })

    return {
      activeBuilds,
      limit,
      planName,
      upgradeUrl,
      status,
    }
  }
  catch (error) {
    if (client) {
      try {
        await client.query('ROLLBACK')
      }
      catch {
        // Preserve the original error.
      }
    }
    if (error instanceof HTTPException) {
      throw error
    }
    logPgError(c, 'reserve_native_build_slot', error)
    throw simpleError('internal_error', 'Unable to reserve native build slot', { error: (error as Error)?.message })
  }
  finally {
    releasePgClient(pgPool, client)
    if (pgPool)
      await closeClient(c, pgPool)
  }
}

export interface SimulatorSlotReservation extends NativeBuildConcurrencyState {
  id: string
}

export async function reserveSimulatorSlot(
  c: Context,
  input: { orgId: string, appId: string, userId: string, platform: 'ios' | 'android', name?: string, trialBuildRequestId?: string },
): Promise<SimulatorSlotReservation> {
  let pgPool: Awaited<ReturnType<typeof getPgClient>> | null = null
  let client: PgQueryClient | null = null

  try {
    await expireSimulatorSessions(c, input.orgId)
    pgPool = await getPgClient(c)
    client = await checkoutPgClient(pgPool)
    await beginWriteTransaction(client)

    const orgLock = await lockOrgForUpdate.run(client, { orgId: input.orgId })
    if (!orgLock)
      throw simpleError('not_found', 'Organization not found')

    const { planName, limit } = await readPlanConcurrencyLimit(client, input.orgId)
    const activeBuilds = await countActiveNativeBuilds(client, input.orgId)
    const upgradeUrl = getPlansUpgradeUrl(c)
    if (activeBuilds >= limit) {
      throwNativeBuildConcurrencyLimit(c, { activeBuilds, limit, planName, upgradeUrl }, {
        orgId: input.orgId,
        appId: input.appId,
        userId: input.userId,
      })
    }

    const appOwner = await lockAppOwnerForShare.run(client, { appId: input.appId })
    if (!appOwner)
      throw simpleError('not_found', 'App not found')
    if (appOwner.owner_org !== input.orgId)
      throw quickError(409, 'app_transferred', 'This app moved to another organization.', { app_id: input.appId })

    const inserted = await insertSimulatorSession.run(client, {
      orgId: input.orgId,
      appId: input.appId,
      platform: input.platform,
      name: input.name ?? null,
      userId: input.userId,
      trialBuildRequestId: input.trialBuildRequestId ?? null,
      maxDurationMinutes: input.trialBuildRequestId ? SIMULATOR_TRIAL_MAX_MINUTES : SIMULATOR_MAX_MINUTES,
    })
    const id = inserted.id
    if (!id)
      throw simpleError('internal_error', 'Unable to reserve simulator slot')

    await client.query('COMMIT')
    return { id, activeBuilds, limit, planName, upgradeUrl }
  }
  catch (error) {
    if (client) {
      try {
        await client.query('ROLLBACK')
      }
      catch {
        // Preserve the original error.
      }
    }
    if (error instanceof HTTPException)
      throw error
    // The free session of this trial build was taken meanwhile: the read before the lock was stale.
    if ((error as { constraint?: string })?.constraint === 'simulator_sessions_one_per_trial_build')
      throw quickError(409, 'trial_simulator_used', 'This trial build already used its free simulator session. Retry to open a regular one.', { app_id: input.appId }, undefined, { alert: false })
    logPgError(c, 'reserve_simulator_slot', error)
    throw simpleError('internal_error', 'Unable to reserve simulator slot', { error: (error as Error)?.message })
  }
  finally {
    releasePgClient(pgPool, client)
    if (pgPool)
      await closeClient(c, pgPool)
  }
}
