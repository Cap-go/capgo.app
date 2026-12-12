import type { ReyloRows } from '../reylo.generated.ts'
import type { Context } from 'hono'
import type { z } from 'zod'
import type { onboardingRefreshBody } from './app_onboarding_refresh.ts'
import type { TodoEvidenceResult } from './app_onboarding_todo_evidence.ts'
import type { AppOnboardingPatch, AppOnboardingStepHistoryChange } from './appOnboarding.ts'
import type { BuilderBuildOutcome } from './builder_onboarding_checklist.ts'
import type { MiddlewareKeyVariables } from './hono.ts'
import type { getDrizzleClient } from './pg.ts'
import { sql } from 'drizzle-orm'
import { emitCommittedAppOnboardingBento } from './app_onboarding_bento.ts'
import { buildAppOnboardingStepPosthogEvent } from './app_onboarding_posthog.ts'
import { gatherTodoEvidence, getTodoEvidenceNeeds, loadTodoEvidenceCandidates } from './app_onboarding_todo_evidence.ts'
import { appendAppOnboardingStepHistory, applyAppOnboardingPatch, getAppOnboardingStepHistoryChanges, inferredAddCodeStep, parseAppOnboarding, shouldInferAddCode } from './appOnboarding.ts'
import { buildBuilderBuildOutcomePatch } from './builder_onboarding_checklist.ts'
import { cloudlogErr } from './logging.ts'
import { trackPosthogEventBatch } from './posthog.ts'
import { backgroundTask } from './utils.ts'

type Database = Pick<ReturnType<typeof getDrizzleClient>, 'execute' | 'transaction'>
type Body = z.infer<typeof onboardingRefreshBody>

interface LockedApp extends Record<string, unknown> {
  app_id: string
  onboarding: unknown
  owner_org: string
}

interface StepEvent {
  appId: string
  orgId: string
  onboarding: unknown
  changes: AppOnboardingStepHistoryChange[]
}

type BuilderBuildEvidence = Map<string, Array<Pick<BuilderBuildOutcome, 'platform' | 'status'>>>

async function loadBuilderBuildEvidence(database: Pick<Database, 'execute'>, appIds: string[]): Promise<BuilderBuildEvidence> {
  if (!appIds.length)
    return new Map()
  const { rows } = await database.execute<ReyloRows['loadBuilderBuildEvidence']>(sql`
    SELECT app_id, platform,
      bool_or(status IN ('succeeded', 'released')) AS succeeded,
      bool_or(status = 'failed') AS failed
    FROM public.build_requests
    WHERE app_id = ANY(${sql.param(appIds)}::varchar[])
      AND platform IN ('ios', 'android')
      AND status IN ('succeeded', 'released', 'failed')
    GROUP BY app_id, platform
  `)
  const outcomes: BuilderBuildEvidence = new Map()
  for (const row of rows) {
    const status = row.succeeded ? 'succeeded' : row.failed ? 'failed' : null
    if (!status)
      continue
    const appOutcomes = outcomes.get(row.app_id) ?? []
    appOutcomes.push({ platform: row.platform, status })
    outcomes.set(row.app_id, appOutcomes)
  }
  return outcomes
}

function positiveTodoPatch(row: LockedApp, evidence: TodoEvidenceResult, buildEvidence: BuilderBuildEvidence, at: string): AppOnboardingPatch {
  const needs = getTodoEvidenceNeeds(row.onboarding)
  const patch: AppOnboardingPatch = { steps: {} }
  if (needs.channel && evidence.channel.has(row.app_id))
    patch.steps!.add_channel = { status: 'done', at }
  if (needs.device && evidence.device.has(row.app_id))
    patch.steps!.run_device = { status: 'done', at }
  if (needs.bundle && evidence.bundle.has(row.app_id))
    patch.steps!.upload_bundle = { status: 'done', at }
  if (needs.update && evidence.update.has(row.app_id))
    patch.steps!.test_update = { status: 'done', at }
  if (shouldInferAddCode(parseAppOnboarding(row.onboarding), evidence.update.has(row.app_id)))
    patch.steps!.add_code = inferredAddCodeStep(at)
  const buildPatch = buildBuilderBuildOutcomePatch(row.onboarding, buildEvidence.get(row.app_id) ?? [], () => at)
  if (buildPatch?.builderSteps)
    patch.builderSteps = buildPatch.builderSteps
  return patch
}

function changingTodoPatch(row: LockedApp, evidence: TodoEvidenceResult, buildEvidence: BuilderBuildEvidence, at: string): AppOnboardingPatch | null {
  const current = parseAppOnboarding(row.onboarding)
  if (current.outcome === 'completed' || current.outcome === 'skipped')
    return null
  const patch = positiveTodoPatch(row, evidence, buildEvidence, at)
  if (!Object.keys(patch.steps ?? {}).length && !Object.keys(patch.builderSteps ?? {}).length)
    return null
  return patch
}

export async function refreshAppOnboardingTodoBatch(
  c: Context<MiddlewareKeyVariables>,
  database: Database,
  body: Body,
  options: { gatherEvidence?: typeof gatherTodoEvidence } = {},
) {
  const candidates = await loadTodoEvidenceCandidates(database, body.appIds)
  if (!candidates.length)
    return { updated: 0, steps: 0, cfErrors: 0 }

  // Evidence can involve network requests. Never hold app row locks while
  // waiting for Analytics Engine; recheck the row after acquiring the lock.
  const evidence = await (options.gatherEvidence ?? gatherTodoEvidence)(c, database, candidates)
  for (const error of evidence.errors) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'onboarding todo evidence query failed', source: error.source, appIds: error.appIds, error: error.message })
  }
  const buildEvidence = await loadBuilderBuildEvidence(database, candidates.map(candidate => candidate.appId))
  // Lock only apps whose committed snapshot would actually change. Builds and
  // channels stay as evidence forever, so without this every refresh locked
  // already-done apps and queued behind CLI/MCP onboarding writers.
  const snapshotAt = new Date().toISOString()
  const positiveIds = candidates
    .filter(candidate => changingTodoPatch({ app_id: candidate.appId, onboarding: candidate.onboarding, owner_org: candidate.ownerOrg }, evidence, buildEvidence, snapshotAt))
    .map(candidate => candidate.appId)
    .sort((a, b) => a.localeCompare(b))
  if (!positiveIds.length)
    return { updated: 0, steps: 0, cfErrors: evidence.errors.length }

  const events = await database.transaction(async (tx) => {
    await tx.execute(sql`SELECT
      pg_catalog.set_config('statement_timeout', '8s', true) AS statement_timeout,
      pg_catalog.set_config('lock_timeout', '5s', true) AS lock_timeout
    `)
    const { rows } = await tx.execute<ReyloRows['refreshAppOnboardingTodoBatch.events']>(sql`
      SELECT app_id, onboarding, owner_org FROM public.apps
      WHERE app_id = ANY(${sql.param(positiveIds)}::varchar[])
      ORDER BY app_id FOR UPDATE
    `)
    const changed: StepEvent[] = []
    const updates: Array<{ app_id: string, onboarding: Record<string, unknown> }> = []
    for (const row of rows) {
      const at = new Date().toISOString()
      const patch = changingTodoPatch(row, evidence, buildEvidence, at)
      if (!patch)
        continue

      const merged = applyAppOnboardingPatch(row.onboarding, patch, () => at)
      const onboarding = appendAppOnboardingStepHistory(row.onboarding, merged, patch, () => at)
      const changes = getAppOnboardingStepHistoryChanges(row.onboarding, onboarding, patch)
      updates.push({ app_id: row.app_id, onboarding })
      changed.push({ appId: row.app_id, orgId: row.owner_org, onboarding, changes })
    }
    if (updates.length) {
      await tx.execute(sql`
        UPDATE public.apps AS app
        SET onboarding = updated.onboarding, updated_at = now()
        FROM pg_catalog.jsonb_to_recordset(${JSON.stringify(updates)}::jsonb)
          AS updated(app_id varchar, onboarding jsonb)
        WHERE app.app_id = updated.app_id
      `)
      await tx.execute<ReyloRows['refreshAppOnboardingTodoBatch.events.2']>(sql`
        SELECT public.try_complete_pending_onboarding_if_setup_done(changed.app_id)
        FROM pg_catalog.unnest(${sql.param(updates.map(update => update.app_id))}::varchar[]) AS changed(app_id)
      `)
    }
    return changed
  })

  const stepCount = events.reduce((sum, event) => sum + event.changes.length, 0)
  if (stepCount) {
    await emitCommittedAppOnboardingBento(c, events.map(event => ({ ...event, historyChanges: event.changes })))
    const payloads = events.flatMap(event => event.changes.map(change => buildAppOnboardingStepPosthogEvent({
      appId: event.appId,
      change,
      orgId: event.orgId,
      setup: parseAppOnboarding(event.onboarding),
      system: true,
    })))
    await backgroundTask(c, trackPosthogEventBatch(c, payloads))
  }
  return { updated: events.length, steps: stepCount, cfErrors: evidence.errors.length }
}
