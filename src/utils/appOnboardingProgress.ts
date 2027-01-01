import type { AppOnboardingState, AppOnboardingStepId } from '~/services/appOnboarding'
import type { Json } from '~/types/database.types'
import { getAppOnboardingStepIds, parseAppOnboarding } from '~/services/appOnboarding'
import { BUILDER_STEP_IDS, hasSupportedBuilderTodoList, parseBuilderOnboarding } from '~/services/builderOnboardingChecklist'
import { hasDualOnboardingChecklists, resolveDualChecklistResume } from '~/utils/dualOnboardingChecklists'

export const APP_ONBOARDING_FEATURES = ['cli_install', 'ota', 'builder'] as const
export type AppOnboardingFeatureKey = typeof APP_ONBOARDING_FEATURES[number]

export const APP_ONBOARDING_STAGES = [
  'no_device',
  'local_only',
  'native_unknown',
  'play_unknown',
  'testflight',
  'store_live',
] as const
export type AppOnboardingStage = typeof APP_ONBOARDING_STAGES[number]

export interface AppOnboardingFeature {
  started_at?: string | null
  succeeded_at?: string | null
  last_used_at?: string | null
  retained_30d_at?: string | null
  stage?: AppOnboardingStage | null
}

export interface AppOnboardingLedger {
  refreshed_at?: string | null
  getting_started_dismissed_at?: string | null
  features?: Partial<Record<string, AppOnboardingFeature>>
}

const STAGE_RANK = new Map<AppOnboardingStage, number>(
  APP_ONBOARDING_STAGES.map((stage, index) => [stage, index]),
)
const LOCAL_ONLY_STAGE_RANK = STAGE_RANK.get('local_only') ?? -1

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asTimestamp(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

export function parseAppOnboardingStage(value: unknown): AppOnboardingStage | null {
  if (typeof value !== 'string')
    return null
  return STAGE_RANK.has(value as AppOnboardingStage)
    ? value as AppOnboardingStage
    : null
}

export function parseAppOnboardingFeature(value: unknown): AppOnboardingFeature {
  if (!isRecord(value))
    return {}

  return {
    started_at: asTimestamp(value.started_at),
    succeeded_at: asTimestamp(value.succeeded_at),
    last_used_at: asTimestamp(value.last_used_at),
    retained_30d_at: asTimestamp(value.retained_30d_at),
    stage: parseAppOnboardingStage(value.stage),
  }
}

export function parseAppOnboardingLedger(value: unknown): AppOnboardingLedger {
  if (!isRecord(value))
    return {}

  const featuresValue = value.features
  const features: AppOnboardingLedger['features'] = {}
  if (isRecord(featuresValue)) {
    for (const [key, feature] of Object.entries(featuresValue))
      features[key] = parseAppOnboardingFeature(feature)
  }

  return {
    refreshed_at: asTimestamp(value.refreshed_at),
    getting_started_dismissed_at: asTimestamp(value.getting_started_dismissed_at),
    features,
  }
}

export function withGettingStartedDismissed(
  value: unknown,
  at = new Date().toISOString(),
): Json {
  const existing: { [key: string]: Json | undefined } = isRecord(value)
    ? { ...value as { [key: string]: Json | undefined } }
    : {}
  return {
    ...existing,
    getting_started_dismissed_at: at,
  }
}

export function withoutGettingStartedDismissed(value: unknown): Json {
  const existing: { [key: string]: Json | undefined } = isRecord(value)
    ? { ...value as { [key: string]: Json | undefined } }
    : {}
  delete existing.getting_started_dismissed_at
  return existing
}

export function getAppOnboardingFeature(
  ledger: AppOnboardingLedger,
  key: AppOnboardingFeatureKey,
): AppOnboardingFeature {
  return parseAppOnboardingLedger(ledger).features?.[key] ?? {}
}

export function rankAppOnboardingStage(stage: AppOnboardingStage | null | undefined): number {
  if (!stage)
    return -1
  return STAGE_RANK.get(stage) ?? -1
}

export function highestAppOnboardingStage(
  stages: Array<AppOnboardingStage | null | undefined>,
): AppOnboardingStage | null {
  let best: AppOnboardingStage | null = null
  let bestRank = -1
  for (const stage of stages) {
    const rank = rankAppOnboardingStage(stage)
    if (rank > bestRank) {
      best = stage ?? null
      bestRank = rank
    }
  }
  return best
}

export function isFeatureRetained30d(feature: AppOnboardingFeature): boolean {
  return Boolean(feature.retained_30d_at)
}

export function isFeatureUsedSince(feature: AppOnboardingFeature, sinceMs: number, now = Date.now()): boolean {
  if (!feature.last_used_at)
    return false
  const usedAt = Date.parse(feature.last_used_at)
  return Number.isFinite(usedAt) && usedAt >= now - sinceMs
}

export function nextOnboardingAction(ledger: AppOnboardingLedger): {
  feature: AppOnboardingFeatureKey
  stage: AppOnboardingStage | null
} {
  const cliInstall = ledger.features?.cli_install ?? {}
  const ota = ledger.features?.ota ?? {}
  const builder = ledger.features?.builder ?? {}
  const parsedOtaStage = parseAppOnboardingStage(ota.stage)
  const cliDone = Boolean(cliInstall.succeeded_at)
    || Boolean(ota.succeeded_at)
    || rankAppOnboardingStage(parsedOtaStage) > LOCAL_ONLY_STAGE_RANK
  const stage = parsedOtaStage ?? (cliDone ? 'native_unknown' : 'no_device')

  if (builder.started_at && !builder.succeeded_at)
    return { feature: 'builder', stage }
  if (!cliDone)
    return { feature: 'cli_install', stage }
  if (!ota.started_at || !ota.succeeded_at)
    return { feature: 'ota', stage }
  if (stage === 'testflight' || stage === 'play_unknown' || stage === 'native_unknown')
    return { feature: 'ota', stage }
  return { feature: 'ota', stage }
}

export function shouldShowOnboardingNextStep(ledger: AppOnboardingLedger): boolean {
  return nextOnboardingAction(ledger).stage !== 'store_live'
}

export const GETTING_STARTED_STEP_IDS = ['cli_install', 'live_update', 'store_release', 'builder'] as const
export type GettingStartedStepId = typeof GETTING_STARTED_STEP_IDS[number]
export type GettingStartedGroup = 'essential' | 'grow'

export interface GettingStartedStep {
  id: GettingStartedStepId
  group: GettingStartedGroup
  done: boolean
  titleKey: string
  descKey: string
  actionKey: string
}

export interface GettingStartedStepExtras {
  builderDone?: boolean
  storeReleaseValidated?: boolean
}

const GETTING_STARTED_STEP_DEFS: Array<Omit<GettingStartedStep, 'done'>> = [
  {
    id: 'cli_install',
    group: 'essential',
    titleKey: 'onboarding-next-cli-install',
    descKey: 'onboarding-next-cli-install-desc',
    actionKey: 'getting-started-action-setup',
  },
  {
    id: 'live_update',
    group: 'essential',
    titleKey: 'getting-started-live-update',
    descKey: 'getting-started-live-update-desc',
    actionKey: 'getting-started-action-setup',
  },
  {
    id: 'store_release',
    group: 'essential',
    titleKey: 'store-release-validation-badge',
    descKey: 'onboarding-next-ota-store-desc',
    actionKey: 'getting-started-action-validate',
  },
  {
    id: 'builder',
    group: 'grow',
    titleKey: 'builder-promo-banner-title',
    descKey: 'builder-promo-banner-subtitle',
    actionKey: 'getting-started-action-explore',
  },
]

function onboardingStage(ledger: AppOnboardingLedger): AppOnboardingStage | null {
  const ota = ledger.features?.ota ?? {}
  const cliInstall = ledger.features?.cli_install ?? {}
  return parseAppOnboardingStage(ota.stage) ?? parseAppOnboardingStage(cliInstall.stage)
}

export function isGettingStartedStepDone(
  ledger: AppOnboardingLedger,
  id: GettingStartedStepId,
  extras?: GettingStartedStepExtras,
): boolean {
  const cliInstall = ledger.features?.cli_install ?? {}
  const ota = ledger.features?.ota ?? {}
  const builder = ledger.features?.builder ?? {}
  const stage = onboardingStage(ledger)

  if (id === 'cli_install') {
    return Boolean(cliInstall.succeeded_at)
      || Boolean(ota.succeeded_at)
      || rankAppOnboardingStage(stage) > LOCAL_ONLY_STAGE_RANK
  }
  if (id === 'live_update')
    return Boolean(ota.succeeded_at)
  if (id === 'store_release')
    return stage === 'store_live' || extras?.storeReleaseValidated === true
  return extras?.builderDone === true || Boolean(builder.succeeded_at)
}

export function buildGettingStartedSteps(
  ledger: AppOnboardingLedger,
  extras?: GettingStartedStepExtras,
): GettingStartedStep[] {
  return GETTING_STARTED_STEP_DEFS.map(def => ({
    ...def,
    done: isGettingStartedStepDone(ledger, def.id, extras),
  }))
}

export function gettingStartedProgress(steps: GettingStartedStep[]): {
  done: number
  total: number
  percent: number
} {
  const total = steps.length
  const done = steps.filter(step => step.done).length
  return {
    done,
    total,
    percent: total === 0 ? 0 : Math.round((done / total) * 100),
  }
}

function usageProvenStepIdsFromLedger(ledger: AppOnboardingLedger): AppOnboardingStepId[] {
  const { cli_install: cliInstall, ota } = ledger.features ?? {}
  // A device row only exists once the updater plugin reported from a running app.
  const ids: AppOnboardingStepId[] = cliInstall?.succeeded_at || ota?.succeeded_at ? ['add_updater', 'run_device'] : []
  // ota.succeeded_at is the first device install of a published bundle: the
  // whole live update path (CLI, channel, code, upload) already worked.
  if (ota?.succeeded_at)
    ids.push('login_cli_mcp', 'add_channel', 'add_code', 'upload_bundle', 'test_update')
  return ids
}

// Steps proven by real usage in the features ledger (refreshed by the backend
// worker from devices and daily_version), even if the CLI never reported them.
export function usageProvenStepIds(onboarding: unknown): AppOnboardingStepId[] {
  return usageProvenStepIdsFromLedger(parseAppOnboardingLedger(onboarding))
}

function applyUsageProvenSteps(checklist: AppOnboardingState, ledger: AppOnboardingLedger): AppOnboardingState {
  const proven = usageProvenStepIdsFromLedger(ledger)
  if (!proven.length)
    return checklist
  const steps = { ...checklist.steps }
  for (const id of proven) {
    if (steps[id]?.status !== 'done' && (id === 'add_channel' || steps[id]?.status !== 'skipped'))
      steps[id] = { ...steps[id], status: 'done' }
  }
  return { ...checklist, steps }
}

// Stored checklist state OR usage-proven steps; skipped steps stay skipped,
// except add_channel which is required for live updates.
export function withUsageProvenSteps(
  checklist: AppOnboardingState,
  onboarding: unknown,
  parsedLedger?: AppOnboardingLedger,
): AppOnboardingState {
  return applyUsageProvenSteps(checklist, parsedLedger ?? parseAppOnboardingLedger(onboarding))
}

function shouldShowGettingStartedNavParsed(
  onboarding: unknown,
  ledger: AppOnboardingLedger,
  parsedChecklist: AppOnboardingState,
  extras?: GettingStartedStepExtras,
): boolean {
  const checklist = applyUsageProvenSteps(parsedChecklist, ledger)
  const hasPendingOtaStep = getAppOnboardingStepIds(checklist.todo_list_version, checklist.ota_todo_list_version)
    .some((id) => {
      const status = checklist.steps[id]?.status
      return status !== 'done' && status !== 'skipped'
    })
  if (hasDualOnboardingChecklists(onboarding))
    return hasPendingOtaStep || !resolveDualChecklistResume(onboarding).builderComplete

  if (checklist.todo_list_version === 3 || checklist.todo_list_version === 4) {
    if (checklist.todo_list_version === 3)
      return hasPendingOtaStep
    if (hasPendingOtaStep)
      return true

    if (!hasSupportedBuilderTodoList(onboarding))
      return false

    const builder = parseBuilderOnboarding(onboarding)
    return (Object.keys(BUILDER_STEP_IDS) as Array<keyof typeof BUILDER_STEP_IDS>)
      .some(platform => BUILDER_STEP_IDS[platform].some((id) => {
        const status = builder.steps[platform][id]
        return status !== 'done' && status !== 'skipped'
      }))
  }
  if (checklist.todo_list_version !== 1 && checklist.todo_list_version !== 2)
    return false

  return buildGettingStartedSteps(ledger, extras)
    .some(step => step.group === 'essential' && !step.done)
}

export function shouldShowGettingStartedNav(onboarding: unknown, extras?: GettingStartedStepExtras): boolean {
  const ledger = parseAppOnboardingLedger(onboarding)
  if (ledger.getting_started_dismissed_at)
    return false

  return shouldShowGettingStartedNavParsed(onboarding, ledger, parseAppOnboarding(onboarding), extras)
}

function setupOutcome(value: unknown): string | null {
  if (!isRecord(value))
    return null
  const setup = isRecord(value.setup) ? value.setup : value
  if (typeof setup.outcome === 'string')
    return setup.outcome
  return typeof value.outcome === 'string' ? value.outcome : null
}

export function shouldSkipOnboardingResume(onboarding: unknown): boolean {
  const ledger = parseAppOnboardingLedger(onboarding)
  if (ledger.getting_started_dismissed_at)
    return true
  const checklist = parseAppOnboarding(onboarding)
  // Keep versioned checklists reachable whenever the sidebar shows them.
  // Feature timestamps and summary outcomes must not override pending items.
  if (checklist.todo_list_version === 3 || checklist.todo_list_version === 4)
    return !shouldShowGettingStartedNavParsed(onboarding, ledger, checklist)
  // started_at is set when the user opens OTA setup, and refresh also copies
  // first-bundle time into it. succeeded_at is first device install. Do not
  // skip on started_at or opening OTA setup would hide Getting Started.
  if (ledger.features?.ota?.succeeded_at)
    return true
  const outcome = setupOutcome(onboarding)
  return outcome === 'completed' || outcome === 'skipped'
}

export function onboardingNextStepMessageKeys(ledger: AppOnboardingLedger): {
  titleKey: string
  descKey: string
} {
  const next = nextOnboardingAction(ledger)
  if (next.feature === 'cli_install') {
    return {
      titleKey: 'onboarding-next-cli-install',
      descKey: 'onboarding-next-cli-install-desc',
    }
  }
  if (next.feature === 'builder') {
    return {
      titleKey: 'onboarding-next-builder',
      descKey: 'onboarding-next-builder-desc',
    }
  }
  if (next.stage === 'testflight' || next.stage === 'play_unknown' || next.stage === 'native_unknown') {
    return {
      titleKey: 'onboarding-next-ota-store',
      descKey: 'onboarding-next-ota-store-desc',
    }
  }
  return {
    titleKey: 'onboarding-next-ota-device',
    descKey: 'onboarding-next-ota-device-desc',
  }
}
