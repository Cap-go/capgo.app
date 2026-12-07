import { parseAppOnboardingLedger } from '~/utils/appOnboardingProgress'

// Activation milestones that trigger the "add a card" prompt during the trial:
// ota = first device installed an update, builder = first successful native build.
export const TRIAL_CARD_MILESTONES = ['ota', 'builder'] as const
export type TrialCardMilestone = typeof TRIAL_CARD_MILESTONES[number]
export type TrialCardOtaSource = 'device' | 'bundle'

export interface ReachedTrialCardMilestone {
  milestone: TrialCardMilestone
  reachedAt: string
  otaSource?: TrialCardOtaSource
}

const STORAGE_PREFIX = 'capgo-trial-card-prompt:'

export interface TrialCardMilestoneOptions {
  /** Also treat a completed OTA upload_bundle / test_update setup step as reaching the OTA milestone immediately (before the daily UTC summary writes features.ota.succeeded_at). */
  includeBundleUpload?: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readCompletedOtaStepAt(
  onboarding: unknown,
  stepKeys: readonly ('upload_bundle' | 'test_update')[] = ['upload_bundle', 'test_update'],
): string | null {
  if (!isRecord(onboarding))
    return null
  const setup = isRecord(onboarding.setup) ? onboarding.setup : onboarding
  const stepsRoot = isRecord(setup.steps) ? setup.steps : null
  const otaSteps = stepsRoot && isRecord(stepsRoot.ota) ? stepsRoot.ota : stepsRoot
  if (!otaSteps)
    return null

  let earliest: string | null = null
  for (const stepKey of stepKeys) {
    const step = otaSteps[stepKey]
    if (!isRecord(step) || step.status !== 'done' || typeof step.at !== 'string' || !Number.isFinite(Date.parse(step.at)))
      continue
    if (!earliest || Date.parse(step.at) < Date.parse(earliest))
      earliest = step.at
  }
  return earliest
}

function recordEarlierMilestone(
  reached: Map<TrialCardMilestone, string>,
  milestone: TrialCardMilestone,
  candidateAt: string | null | undefined,
): void {
  if (!candidateAt || !Number.isFinite(Date.parse(candidateAt)))
    return
  const current = reached.get(milestone)
  if (!current || Date.parse(candidateAt) < Date.parse(current))
    reached.set(milestone, candidateAt)
}

// Earliest success per milestone across the org's apps.
export function getReachedTrialCardMilestones(
  apps: ReadonlyArray<{ onboarding?: unknown }>,
  options: TrialCardMilestoneOptions = {},
): ReachedTrialCardMilestone[] {
  const reached = new Map<TrialCardMilestone, string>()
  let hasDeviceDeliveredOta = false
  for (const app of apps) {
    const features = parseAppOnboardingLedger(app.onboarding).features ?? {}
    for (const milestone of TRIAL_CARD_MILESTONES)
      recordEarlierMilestone(reached, milestone, features[milestone]?.succeeded_at)
    if (features.ota?.succeeded_at && Number.isFinite(Date.parse(features.ota.succeeded_at)))
      hasDeviceDeliveredOta = true
    if (options.includeBundleUpload) {
      if (readCompletedOtaStepAt(app.onboarding, ['test_update']) !== null)
        hasDeviceDeliveredOta = true
      recordEarlierMilestone(reached, 'ota', readCompletedOtaStepAt(app.onboarding))
    }
  }
  return [...reached].map(([milestone, reachedAt]) => milestone === 'ota'
    ? { milestone, reachedAt, otaSource: hasDeviceDeliveredOta ? 'device' : 'bundle' }
    : { milestone, reachedAt })
}

// The most recent milestone the user was not asked about yet. Milestones reached
// together (e.g. before this prompt shipped) produce a single prompt.
export function pickTrialCardMilestone(
  reached: ReadonlyArray<ReachedTrialCardMilestone>,
  handled: ReadonlyArray<TrialCardMilestone>,
): TrialCardMilestone | null {
  const pending = reached
    .filter(entry => !handled.includes(entry.milestone))
    .sort((a, b) => Date.parse(b.reachedAt) - Date.parse(a.reachedAt))
  return pending[0]?.milestone ?? null
}

export function readHandledTrialCardMilestones(orgId: string): TrialCardMilestone[] {
  try {
    const parsed: unknown = JSON.parse(globalThis.localStorage?.getItem(STORAGE_PREFIX + orgId) ?? '[]')
    if (!Array.isArray(parsed))
      return []
    return parsed.filter((value): value is TrialCardMilestone => (TRIAL_CARD_MILESTONES as readonly unknown[]).includes(value))
  }
  catch {
    return []
  }
}

export function markTrialCardMilestonesHandled(orgId: string, milestones: ReadonlyArray<TrialCardMilestone>) {
  const handled = new Set([...readHandledTrialCardMilestones(orgId), ...milestones])
  try {
    globalThis.localStorage?.setItem(STORAGE_PREFIX + orgId, JSON.stringify([...handled]))
  }
  catch {
    // Storage can be unavailable (private mode); the prompt then shows again next session.
  }
}
