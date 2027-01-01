import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import { Hono } from 'hono/tiny'
import { applyAppOnboardingPatch } from '../utils/appOnboarding.ts'
import {
  BUILD_TIMEOUT_STATUS,
  calculateBuildRuntimeSeconds,
  calculateRunnerWaitSeconds,
  calculateTimeoutCompletedAt,
  capBuildRuntimeSeconds,
  formatBuildTimeoutError,
  isTerminalBuildStatus,
  normalizeBuildTimeoutSeconds,
  shouldApplyBuildTimeout,
  TERMINAL_BUILD_STATUSES,
} from '../utils/build_timeout.ts'
import { emitBuildTransitionEvent } from '../utils/build_tracking.ts'
import { isoFromBuilderTimestamp } from '../utils/builder_capacity.ts'
import { getBuilderXcodeVersion } from '../utils/builder_machine.ts'
import { buildBuilderBuildOutcomePatch, persistBuilderBuildOutcome } from '../utils/builder_onboarding_checklist.ts'
import { mapWithConcurrency } from '../utils/concurrency.ts'
import { BRES, middlewareAPISecret } from '../utils/hono.ts'
import { cloudlog, cloudlogErr } from '../utils/logging.ts'
import { closeClient, getPgClient } from '../utils/pg.ts'
import { limit, orderBy, where } from '../utils/reylo_clauses.ts'
import { buildRequestsRef, updateBuildRequestsIfStatusBatch } from '../utils/shared_queries/ops.generated.ts'
import { appsFull } from '../utils/shared_queries/tenancy.generated.ts'
import { recordBuildTime } from '../utils/supabase.ts'
import { getEnv } from '../utils/utils.ts'
import { updateBuildRequestIfStatus as updateBuildRequestIfStatusQuery } from './queries.generated.ts'

interface BuilderStatusResponse {
  job: {
    status: string
    started_at: number | null
    completed_at: number | null
    runner_wait_ms?: number | null
    error: string | null
  }
  machine: Record<string, unknown> | null
  uploadUrl?: string
}

const STALE_THRESHOLD_MINUTES = 5
const ORPHAN_THRESHOLD_HOURS = 1
const BATCH_LIMIT = 500
const BUILDER_FETCH_CONCURRENCY = 5
const BUILDER_FETCH_TIMEOUT_MS = 4_000
const RECONCILE_DEADLINE_MS = 10_000
const RECONCILE_ROTATION_INTERVAL_MS = 15 * 60_000
// The finished_only tick runs every 2 minutes, so it must rotate at that cadence too.
const FINISHED_ONLY_ROTATION_INTERVAL_MS = 2 * 60_000
// The `finished_only` tick (every 2 minutes) only records builds the builder reports as finished.
const FINISHED_ONLY_STALE_MS = 45 * 1000

const ORPHAN_BUILD_ERROR = 'Build request was never submitted to builder'
const MISSING_BUILDER_JOB_ERROR = 'Build job no longer exists in builder'

interface StaleBuild {
  id: string
  builder_job_id: string | null
  app_id: string
  owner_org: string
  requested_by: string
  platform: string
  build_mode: string
  is_trial: boolean
  status: string
  created_at: string
}

interface BuildRequestPatch {
  status: string
  last_error: string | null
  runner_wait_seconds?: number | null
  started_at?: string
  completed_at?: string
  xcode_version?: string
  updated_at: string
}

// CAS update: only advances the row when its status is still `previousStatus`.
// Undefined optional fields keep the current column value, like an omitted PATCH key.
async function updateBuildRequestIfStatus(pg: Awaited<ReturnType<typeof getPgClient>>, id: string, previousStatus: string, patch: BuildRequestPatch) {
  const hasRunnerWait = 'runner_wait_seconds' in patch
  const row = await updateBuildRequestIfStatusQuery.run(pg, {
    id,
    previousStatus,
    status: patch.status,
    lastError: patch.last_error,
    hasRunnerWait,
    runnerWaitSeconds: patch.runner_wait_seconds ?? null,
    startedAt: patch.started_at ?? null,
    completedAt: patch.completed_at ?? null,
    xcodeVersion: patch.xcode_version ?? null,
    updatedAt: patch.updated_at,
  })
  return row ? [row] : []
}

function isMissingBuilderJob(status: number, body: string): boolean {
  return (status === 404 || status === 500) && /job not found/i.test(body)
}

export const __reconcileTestUtils__ = {
  rotateBuilderBuilds,
  FINISHED_ONLY_ROTATION_INTERVAL_MS,
  RECONCILE_ROTATION_INTERVAL_MS,
}

export const app = new Hono<MiddlewareKeyVariables>()

type BuilderStatusFetchResult
  = | { ok: true, data: BuilderStatusResponse }
    | { ok: false, status: number, errorText: string }

async function fetchBuilderJobStatus(builderUrl: string, builderApiKey: string, jobId: string): Promise<BuilderStatusFetchResult> {
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), BUILDER_FETCH_TIMEOUT_MS)
  try {
    const response = await fetch(`${builderUrl}/jobs/${jobId}`, {
      method: 'GET',
      headers: { 'x-api-key': builderApiKey },
      signal: controller.signal,
    })

    if (!response.ok) {
      // Always drain the body: unread responses pin one of the few concurrent
      // connection slots and Workers cancels them as a stalled deadlock.
      const errorText = await response.text().catch(() => '')
      return { ok: false, status: response.status, errorText }
    }

    const data = await response.json() as BuilderStatusResponse
    return { ok: true, data }
  }
  finally {
    clearTimeout(timeoutId)
  }
}

async function cancelTimedOutBuilderJob(builderUrl: string, builderApiKey: string, jobId: string): Promise<{ ok: true } | { ok: false, status: number, errorText: string }> {
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), BUILDER_FETCH_TIMEOUT_MS)
  try {
    const response = await fetch(`${builderUrl}/jobs/${jobId}/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': builderApiKey },
      // The builder logs why the build stopped instead of "cancelled by user".
      body: JSON.stringify({ reason: 'timeout' }),
      signal: controller.signal,
    })
    if (response.ok) {
      await response.body?.cancel()
      return { ok: true }
    }
    const errorText = await response.text().catch(() => '')
    return { ok: false, status: response.status, errorText }
  }
  finally {
    clearTimeout(timeoutId)
  }
}

app.post('/', middlewareAPISecret, async (c) => {
  const builderUrl = getEnv(c, 'BUILDER_URL')
  const builderApiKey = getEnv(c, 'BUILDER_API_KEY')

  if (!builderUrl || !builderApiKey) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Missing BUILDER_URL or BUILDER_API_KEY env var, skipping reconciliation' })
    return c.json(BRES)
  }

  const body = await c.req.json<{ finished_only?: unknown } | null>().catch(() => null)
  const finishedOnly = body?.finished_only === true

  const pg = await getPgClient(c)
  try {
    return await reconcileBuilds(c, pg, builderUrl, builderApiKey, finishedOnly)
  }
  finally {
    closeClient(c, pg)
  }
})

function loadStaleBuilds(pg: Awaited<ReturnType<typeof getPgClient>>, startTime: number, orphanCutoff: number, finishedOnly: boolean): Promise<StaleBuild[]> {
  const staleMs = finishedOnly ? FINISHED_ONLY_STALE_MS : STALE_THRESHOLD_MINUTES * 60 * 1000
  // Started builds only, for their first hour: `pending` holds no concurrency slot, and the
  // full tick keeps asking about older ones, so no build is asked about every 2 minutes forever.
  const finishedOnlyFilters = finishedOnly
    ? [
        where`${buildRequestsRef.$status} <> ${'pending'}`,
        where`${buildRequestsRef.$created_at} > ${new Date(orphanCutoff).toISOString()}`,
      ]
    : []
  return buildRequestsRef.extend(
    where`${buildRequestsRef.$status} <> ALL(${[...TERMINAL_BUILD_STATUSES]})`,
    where`${buildRequestsRef.$updated_at} < ${new Date(startTime - staleMs).toISOString()}`,
    ...finishedOnlyFilters,
    orderBy`${buildRequestsRef.$updated_at} ASC`,
    limit(BATCH_LIMIT),
  ).run(pg)
}

function collectOrphanOnboardingUpdates(sortedOrphans: StaleBuild[], updatedIds: Set<string>, appOnboardingById: Map<string, unknown> | null) {
  const onboardingUpdates = new Map<string, { appId: string, platform: 'ios' | 'android' }>()
  for (const build of sortedOrphans) {
    if (!updatedIds.has(build.id) || (build.platform !== 'ios' && build.platform !== 'android'))
      continue
    const key = `${build.app_id}:${build.platform}`
    if (onboardingUpdates.has(key))
      continue
    if (
      appOnboardingById === null
      || buildBuilderBuildOutcomePatch(appOnboardingById.get(build.app_id), [{ platform: build.platform, status: BUILD_TIMEOUT_STATUS }]) !== null
    ) {
      onboardingUpdates.set(key, { appId: build.app_id, platform: build.platform })
    }
  }
  return onboardingUpdates
}

// Rotate the starting offset by one worker wave per cron tick (`intervalMs` is
// the cadence of the tick that is running) so persistently hanging builds at the
// front of `updated_at ASC` cannot exhaust the 10s deadline on every tick and
// starve builds behind them.
function rotateBuilderBuilds<T>(builds: T[], startTime: number, intervalMs: number): T[] {
  const rotationOffset = builds.length > BUILDER_FETCH_CONCURRENCY
    ? (Math.floor(startTime / intervalMs) * BUILDER_FETCH_CONCURRENCY) % builds.length
    : 0
  return rotationOffset > 0
    ? builds.slice(rotationOffset).concat(builds.slice(0, rotationOffset))
    : builds
}

// Runs `work` on up to BUILDER_FETCH_CONCURRENCY items at a time and starts no new item after
// `deadlineAt`. Returns how many items were started; the rest wait for the next tick.
async function runUntilDeadline<T>(items: T[], deadlineAt: number, work: (item: T) => Promise<void>): Promise<number> {
  let next = 0
  const workerCount = Math.min(BUILDER_FETCH_CONCURRENCY, items.length)
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (next < items.length && Date.now() < deadlineAt)
      await work(items[next++]!)
  }))
  return next
}

type PersistOutcome = (appId: string, platform: 'ios' | 'android', status: string) => Promise<void>

// Marks builds that never reached the builder as failed, in one batch, and records the outcome
// for apps in builder onboarding. Returns how many rows it moved and how many steps failed.
async function settleOrphanBuilds(
  c: Context<MiddlewareKeyVariables>,
  pg: Awaited<ReturnType<typeof getPgClient>>,
  orphanBuilds: StaleBuild[],
  appOnboardingById: Map<string, unknown> | null,
  persistOutcome: PersistOutcome,
): Promise<{ orphaned: number, errors: number }> {
  let orphaned = 0
  let errors = 0
  if (orphanBuilds.length > 0) {
    // Sort by primary key before batching; the SQL CTE also locks matching rows in PK order.
    const sortedOrphans = [...orphanBuilds].sort((a, b) => a.id.localeCompare(b.id))
    let updatedIds: Set<string> | null = null
    try {
      const updatedRows = await updateBuildRequestsIfStatusBatch.run(pg, {
        ids: sortedOrphans.map(build => build.id),
        previousStatuses: sortedOrphans.map(build => build.status),
        status: BUILD_TIMEOUT_STATUS,
        lastError: ORPHAN_BUILD_ERROR,
        updatedAt: new Date().toISOString(),
      })
      updatedIds = new Set(updatedRows.map(row => row.id))
      orphaned = updatedIds.size
    }
    catch (orphanError) {
      cloudlogErr({
        requestId: c.get('requestId'),
        message: 'Failed to mark orphan build as failed',
        count: orphanBuilds.length,
        error: orphanError instanceof Error ? orphanError.message : String(orphanError),
      })
      errors += orphanBuilds.length
    }

    if (updatedIds && updatedIds.size > 0) {
      const onboardingUpdates = collectOrphanOnboardingUpdates(sortedOrphans, updatedIds, appOnboardingById)

      if (onboardingUpdates.size > 0) {
        await mapWithConcurrency([...onboardingUpdates.values()], BUILDER_FETCH_CONCURRENCY, async ({ appId, platform }) => {
          try {
            await persistOutcome(appId, platform, BUILD_TIMEOUT_STATUS)
          }
          catch (error) {
            cloudlogErr({
              requestId: c.get('requestId'),
              message: 'Failed to persist orphan build onboarding outcome',
              appId,
              platform,
              error: error instanceof Error ? error.message : String(error),
            })
            errors++
          }
        })
      }
    }
  }
  return { orphaned, errors }
}

async function reconcileBuilds(c: Context<MiddlewareKeyVariables>, pg: Awaited<ReturnType<typeof getPgClient>>, builderUrl: string, builderApiKey: string, finishedOnly = false) {
  const startTime = Date.now()
  const deadlineAt = startTime + RECONCILE_DEADLINE_MS
  let reconciled = 0
  let deferred = 0
  let timedOut = 0
  let orphaned = 0
  let missing = 0
  let errors = 0
  const orphanCutoff = startTime - ORPHAN_THRESHOLD_HOURS * 60 * 60 * 1000

  let staleBuilds: StaleBuild[]
  try {
    staleBuilds = await loadStaleBuilds(pg, startTime, orphanCutoff, finishedOnly)
  }
  catch (queryError) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Failed to query stale build_requests', error: queryError instanceof Error ? queryError.message : String(queryError) })
    return c.json(BRES)
  }

  if (!staleBuilds?.length) {
    cloudlog({ requestId: c.get('requestId'), message: 'No stale builds to reconcile' })
    return c.json(BRES)
  }

  cloudlog({ requestId: c.get('requestId'), message: `Found ${staleBuilds.length} stale builds to reconcile` })

  const orphanBuilds = staleBuilds.filter(b => !b.builder_job_id && new Date(b.created_at).getTime() < orphanCutoff)
  const builderBuilds = staleBuilds.filter(b => !!b.builder_job_id)

  const appTimeouts = new Map<string, { timeoutSeconds: number, timeoutUpdatedAt: string }>()
  let appOnboardingById: Map<string, unknown> | null = null
  let appsPrefetchOk = true
  const relevantAppIds = [...new Set([
    ...orphanBuilds.map(build => build.app_id),
    ...builderBuilds.map(build => build.app_id),
  ])]
  if (relevantAppIds.length > 0) {
    try {
      const appRows = await appsFull.extend(where`${appsFull.$app_id} = ANY(${relevantAppIds})`).run(pg)
      appOnboardingById = new Map<string, unknown>()
      for (const app of appRows) {
        appTimeouts.set(app.app_id, {
          timeoutSeconds: Number(app.build_timeout_seconds),
          timeoutUpdatedAt: app.build_timeout_updated_at,
        })
        appOnboardingById.set(app.app_id, app.onboarding)
      }
    }
    catch (appTimeoutError) {
      appsPrefetchOk = false
      cloudlogErr({ requestId: c.get('requestId'), message: 'Failed to query app build timeouts', error: appTimeoutError instanceof Error ? appTimeoutError.message : String(appTimeoutError) })
    }
  }

  // Pre-filter against the batch-loaded onboarding snapshot so apps outside
  // active v4 builder onboarding skip the primary `apps FOR UPDATE` transaction.
  // When the prefetch failed (`appOnboardingById === null`), fall back to calling
  // `persistBuilderBuildOutcome` unconditionally.
  async function persistBuilderBuildOutcomeIfNeeded(appId: string, platform: 'ios' | 'android', status: string) {
    if (appOnboardingById === null) {
      await persistBuilderBuildOutcome(c, { appId, platform, status })
      return
    }
    const onboarding = appOnboardingById.get(appId)
    if (buildBuilderBuildOutcomePatch(onboarding, [{ platform, status }]) === null)
      return
    const persisted = await persistBuilderBuildOutcome(c, { appId, platform, status })
    if (persisted) {
      const latest = appOnboardingById.get(appId)
      const appliedPatch = buildBuilderBuildOutcomePatch(latest, [{ platform, status }])
      if (appliedPatch)
        appOnboardingById.set(appId, applyAppOnboardingPatch(latest, appliedPatch))
    }
  }

  if (orphanBuilds.length > 0) {
    const orphanResult = await settleOrphanBuilds(c, pg, orphanBuilds, appOnboardingById, persistBuilderBuildOutcomeIfNeeded)
    orphaned += orphanResult.orphaned
    errors += orphanResult.errors
  }

  // Builder answers 500 "job not found" once a job is purged from its
  // database. Such a build can never be reconciled, so settle it as failed
  // instead of retrying it on every cron run forever.
  async function markMissingBuilderJobFailed(build: typeof builderBuilds[number]) {
    const updatedRows = await updateBuildRequestIfStatus(pg, build.id, build.status, {
      status: BUILD_TIMEOUT_STATUS,
      last_error: MISSING_BUILDER_JOB_ERROR,
      updated_at: new Date().toISOString(),
    })
    if (!updatedRows.length)
      return
    missing++
    if (build.platform === 'ios' || build.platform === 'android')
      await persistBuilderBuildOutcomeIfNeeded(build.app_id, build.platform, BUILD_TIMEOUT_STATUS)
  }

  async function reconcileOneBuilderBuild(build: StaleBuild) {
    const fetchResult = await fetchBuilderJobStatus(builderUrl, builderApiKey, build.builder_job_id!)

    if (!fetchResult.ok) {
      if (isMissingBuilderJob(fetchResult.status, fetchResult.errorText) && new Date(build.created_at).getTime() < orphanCutoff)
        return await markMissingBuilderJobFailed(build)
      throw new Error(`Builder status fetch failed: ${fetchResult.status} ${fetchResult.errorText.slice(0, 200)}`.trim())
    }

    const builderJob = fetchResult.data
    const jobStatus = builderJob.job.status
    // Not finished: leave the row alone, so the full tick still sees it and applies the
    // build timeout exactly as if this tick did not exist.
    if (finishedOnly && !isTerminalBuildStatus(jobStatus))
      return
    const appTimeout = appTimeouts.get(build.app_id)
    const timeoutSeconds = normalizeBuildTimeoutSeconds(appTimeout?.timeoutSeconds)
    const runtimeSeconds = calculateBuildRuntimeSeconds(builderJob.job.started_at, builderJob.job.completed_at)
    const runnerWaitSeconds = calculateRunnerWaitSeconds(builderJob.job.runner_wait_ms)
    const buildTimedOut = shouldApplyBuildTimeout(
      builderJob.job.started_at,
      builderJob.job.completed_at,
      jobStatus,
      timeoutSeconds,
      appTimeout?.timeoutUpdatedAt,
    )
    const timeoutCompletedAt = buildTimedOut && typeof builderJob.job.started_at === 'number'
      ? calculateTimeoutCompletedAt(builderJob.job.started_at, timeoutSeconds)
      : null
    let timeoutApplied = false

    if (buildTimedOut && builderJob.job.completed_at) {
      timeoutApplied = true
    }
    else if (buildTimedOut) {
      try {
        const cancelResult = await cancelTimedOutBuilderJob(builderUrl, builderApiKey, build.builder_job_id!)
        if (cancelResult.ok) {
          timeoutApplied = true
        }
        else {
          cloudlogErr({
            requestId: c.get('requestId'),
            message: 'Failed to cancel timed out build in builder',
            buildId: build.id,
            jobId: build.builder_job_id,
            status: cancelResult.status,
            error: cancelResult.errorText,
          })
        }
      }
      catch (error) {
        cloudlogErr({
          requestId: c.get('requestId'),
          message: 'Failed to cancel timed out build in builder',
          buildId: build.id,
          jobId: build.builder_job_id,
          error: String(error),
        })
      }
    }

    const effectiveStatus = timeoutApplied ? BUILD_TIMEOUT_STATUS : jobStatus
    const effectiveError = timeoutApplied ? formatBuildTimeoutError(timeoutSeconds) : builderJob.job.error || null
    const effectiveCompletedAt = timeoutApplied ? timeoutCompletedAt : builderJob.job.completed_at
    const effectiveBuildTimeSeconds = runtimeSeconds === null
      ? null
      : timeoutApplied
        ? capBuildRuntimeSeconds(runtimeSeconds, timeoutSeconds)
        : runtimeSeconds

    if (timeoutApplied)
      timedOut++

    const previousStatus = build.status

    // Optimistic concurrency-control (CAS) guard: `WHERE status = previousStatus`
    // ensures only one writer wins when the cron races with a CLI/dashboard
    // poller on the same row. `RETURNING id` lets us detect whether this
    // writer actually advanced the row; if `updatedRows` is empty, another
    // writer already moved the status and has emitted the transition — skip
    // emission here. A lost race must NOT throw: we just skip the event and continue.
    const updatedRows = await updateBuildRequestIfStatus(pg, build.id, previousStatus, {
      status: effectiveStatus,
      last_error: effectiveError,
      runner_wait_seconds: runnerWaitSeconds,
      started_at: isoFromBuilderTimestamp(builderJob.job.started_at) ?? undefined,
      completed_at: isoFromBuilderTimestamp(effectiveCompletedAt) ?? undefined,
      xcode_version: getBuilderXcodeVersion(builderJob.machine) ?? undefined,
      updated_at: new Date().toISOString(),
    })

    const transitionApplied = updatedRows.length > 0

    if (transitionApplied && (build.platform === 'ios' || build.platform === 'android'))
      await persistBuilderBuildOutcomeIfNeeded(build.app_id, build.platform, effectiveStatus)

    // recordBuildTime stays unconditional on terminal status: it's idempotent
    // at the DB layer, and skipping it on the CAS-lost branch would let
    // billing miss a build (worse than the rare duplicate).
    // A trial build is free: its time is never recorded.
    if (
      !build.is_trial
      && (isTerminalBuildStatus(effectiveStatus) || timeoutApplied)
      && builderJob.job.started_at
      && effectiveCompletedAt
      && effectiveBuildTimeSeconds !== null
    ) {
      if (build.platform !== 'ios' && build.platform !== 'android') {
        cloudlogErr({ requestId: c.get('requestId'), message: 'Unexpected platform, skipping recordBuildTime', buildId: build.id, platform: build.platform })
      }
      else {
        await recordBuildTime(
          c,
          build.owner_org,
          build.requested_by,
          build.builder_job_id!,
          build.platform,
          effectiveBuildTimeSeconds,
          effectiveCompletedAt,
          build.app_id,
        )
      }
    }

    if (transitionApplied) {
      await emitBuildTransitionEvent(c, {
        jobId: build.builder_job_id!,
        previousStatus,
        effectiveStatus,
        timeoutApplied,
        effectiveError,
        effectiveBuildTimeSeconds,
        build: {
          app_id: build.app_id,
          platform: build.platform,
          build_mode: build.build_mode,
          owner_org: build.owner_org,
          requested_by: build.requested_by,
        },
      })
    }
    // else: another writer (start.ts/status.ts, or another cron tick) already
    // advanced this row and emitted — skip to avoid double-firing.
  }

  if (!appsPrefetchOk) {
    deferred = builderBuilds.length
  }
  else if (builderBuilds.length > 0) {
    const orderedBuilderBuilds = rotateBuilderBuilds(
      builderBuilds,
      startTime,
      finishedOnly ? FINISHED_ONLY_ROTATION_INTERVAL_MS : RECONCILE_ROTATION_INTERVAL_MS,
    )
    const started = await runUntilDeadline(orderedBuilderBuilds, deadlineAt, async (build) => {
      try {
        await reconcileOneBuilderBuild(build)
        reconciled++
      }
      catch (error) {
        cloudlogErr({
          requestId: c.get('requestId'),
          message: 'Error reconciling build',
          buildId: build.id,
          jobId: build.builder_job_id,
          error: String(error),
        })
        errors++
      }
    })
    deferred = orderedBuilderBuilds.length - started
  }

  cloudlog({
    requestId: c.get('requestId'),
    message: 'Build status reconciliation completed',
    finished_only: finishedOnly,
    duration_ms: Date.now() - startTime,
    total: staleBuilds.length,
    reconciled,
    deferred,
    timed_out: timedOut,
    orphaned,
    missing,
    errors,
  })

  return c.json(BRES)
}
