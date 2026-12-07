import type {
  OnboardingAnalyticsVersion,
  OnboardingDevelopmentEnvironment,
  OnboardingIntent,
} from '~/utils/onboardingProgressAnalytics'
import {
  NEW_CHANNEL_ANALYTICS_VERSION,
  NEW_CHANNEL_DEVELOPMENT_ENVIRONMENT_ANALYTICS_VERSION,
  NEW_CHANNEL_PUBLISH_INTENT_ANALYTICS_VERSION,
  ONBOARDING_ANALYTICS_VERSION,
  WEBNATIVE_DEVELOPMENT_ENVIRONMENT_ANALYTICS_VERSION,
  WEBNATIVE_PUBLISH_INTENT_ANALYTICS_VERSION,
} from '~/utils/onboardingProgressAnalytics'

export const WEBNATIVE_PUBLISH_INTENT_AB_TEST = 'webnativeapp_publish_intent'
export const WEBNATIVE_DEVELOPMENT_ENVIRONMENT_AB_TEST = 'webnativeapp_development_environment'
export const NEW_CHANNEL_AB_TEST = 'new_channel'
export const OTA_TODO_LIST_V3_AB_TEST = 'ota_todo_list_v3'
export const FAST_FIRST_APP_ONBOARDING_AB_TEST = 'fast_first_app_onboarding'
export const GETTING_STARTED_MILESTONE_LOCKIN_AB_TEST = 'getting_started_milestone_lockin'
export const PLANS_ANNUAL_PAYG_CLARITY_AB_TEST = 'plans_annual_payg_clarity'
export const CONVERSION_EXPERIMENTS_ENROLL_AFTER = '2026-12-07T00:00:00.000Z'

export type OnboardingABTestBranch = 'A' | 'B' | 'C' | 'D'

export interface OnboardingABTestAssignment {
  assigned_at: string
  branch: OnboardingABTestBranch
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isABTestBranch(value: unknown): value is OnboardingABTestBranch {
  return value === 'A' || value === 'B' || value === 'C' || value === 'D'
}

export function parseOnboardingABTestAssignments(value: unknown): Record<string, OnboardingABTestAssignment> | null {
  if (!isRecord(value))
    return null

  const assignments: Record<string, OnboardingABTestAssignment> = {}
  for (const [testName, assignment] of Object.entries(value)) {
    if (!isRecord(assignment) || typeof assignment.assigned_at !== 'string' || !isABTestBranch(assignment.branch))
      return null
    assignments[testName] = {
      assigned_at: assignment.assigned_at,
      branch: assignment.branch,
    }
  }
  return assignments
}

export function reconcileOnboardingABTestAssignments(
  current: Record<string, OnboardingABTestAssignment>,
  authoritative: Record<string, OnboardingABTestAssignment>,
): Record<string, OnboardingABTestAssignment> {
  const next = { ...current }
  delete next[NEW_CHANNEL_AB_TEST]
  return {
    ...next,
    ...authoritative,
  }
}

function getABTestBranch(onboarding: unknown, testName: string): OnboardingABTestBranch | null {
  if (!isRecord(onboarding) || !isRecord(onboarding.abtests))
    return null

  const assignment = onboarding.abtests[testName]
  if (!isRecord(assignment) || !isABTestBranch(assignment.branch))
    return null

  return assignment.branch
}

export function hasWebNativePublishIntentTreatment(onboarding: unknown): boolean {
  return getABTestBranch(onboarding, WEBNATIVE_PUBLISH_INTENT_AB_TEST) === 'A'
}

export function hasWebNativeDevelopmentEnvironmentTreatment(onboarding: unknown): boolean {
  return getABTestBranch(onboarding, WEBNATIVE_DEVELOPMENT_ENVIRONMENT_AB_TEST) === 'C'
}

export function hasNewChannelTreatment(onboarding: unknown): boolean {
  // The new OTA todo list owns channel creation. Its treatment intentionally
  // overrides a simultaneous new-channel treatment so users do not see both.
  return getABTestBranch(onboarding, OTA_TODO_LIST_V3_AB_TEST) !== 'A'
    && getABTestBranch(onboarding, NEW_CHANNEL_AB_TEST) === 'A'
}

export function shouldShowWebNativePublishIntent(onboarding: unknown): boolean {
  return hasWebNativePublishIntentTreatment(onboarding)
    || hasWebNativeDevelopmentEnvironmentTreatment(onboarding)
}

export function resolveOnboardingAnalyticsVersion(
  onboarding: unknown,
  intent: OnboardingIntent | null = null,
): OnboardingAnalyticsVersion {
  if (hasNewChannelTreatment(onboarding) && hasWebNativeDevelopmentEnvironmentTreatment(onboarding))
    return NEW_CHANNEL_DEVELOPMENT_ENVIRONMENT_ANALYTICS_VERSION
  if (hasNewChannelTreatment(onboarding) && hasWebNativePublishIntentTreatment(onboarding) && (intent === 'ota' || intent === 'both'))
    return NEW_CHANNEL_PUBLISH_INTENT_ANALYTICS_VERSION
  if (hasNewChannelTreatment(onboarding))
    return NEW_CHANNEL_ANALYTICS_VERSION
  if (hasWebNativeDevelopmentEnvironmentTreatment(onboarding))
    return WEBNATIVE_DEVELOPMENT_ENVIRONMENT_ANALYTICS_VERSION
  if (hasWebNativePublishIntentTreatment(onboarding))
    return WEBNATIVE_PUBLISH_INTENT_ANALYTICS_VERSION
  return ONBOARDING_ANALYTICS_VERSION
}

export function shouldShowWebNativeRecommendation(options: {
  developmentEnvironment: OnboardingDevelopmentEnvironment | null
  dismissed: boolean
  intent: OnboardingIntent | null
  onboarding: unknown
  startingOut: boolean
}): boolean {
  if (options.dismissed || options.intent !== 'publish' || !options.startingOut)
    return false

  return hasWebNativeDevelopmentEnvironmentTreatment(options.onboarding)
    && options.developmentEnvironment === 'hosted_builder'
}

export interface ProspectiveABTestUser {
  id?: string | null
  created_at?: string | null
  created_via_invite?: boolean | null
  onboarding?: unknown
}

// Matches backend FNV-1a allocationFraction(userId, testName) in ab_test_allocation.ts
// so prospective self-signup users get the exact same deterministic branch before the
// async signup queue persists onboarding.abtests.
export function deterministicABTestFraction(userId: string, testName: string): number {
  let hash = 2166136261
  for (const character of `${testName}:${userId}`) {
    hash ^= character.codePointAt(0)!
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0) / 4294967296
}

export function resolveProspectiveSelfSignupBranch(
  userOrOnboarding: unknown,
  testName: string,
  enrollAfter = CONVERSION_EXPERIMENTS_ENROLL_AFTER,
  treatmentPercentage = 50,
): OnboardingABTestBranch | null {
  const userObj = isRecord(userOrOnboarding) && ('id' in userOrOnboarding || 'onboarding' in userOrOnboarding || 'created_at' in userOrOnboarding)
    ? userOrOnboarding as ProspectiveABTestUser
    : null
  const onboarding = userObj ? userObj.onboarding : userOrOnboarding
  const stored = getABTestBranch(onboarding, testName)
  if (stored)
    return stored

  if (!userObj || userObj.created_via_invite === true)
    return null
  // Require backend enrollment so non-enrolled accounts never receive unpersisted treatment.
  const enrolled = isRecord(onboarding) && Array.isArray(onboarding.abtests_enrolled)
    ? onboarding.abtests_enrolled
    : null
  if (!enrolled || !enrolled.includes(testName))
    return null
  const userId = typeof userObj.id === 'string' ? userObj.id.trim() : ''
  const createdAtMs = typeof userObj.created_at === 'string' ? Date.parse(userObj.created_at) : Number.NaN
  const cutoffMs = Date.parse(enrollAfter)
  if (!userId || !Number.isFinite(createdAtMs) || !Number.isFinite(cutoffMs) || createdAtMs < cutoffMs)
    return null

  return deterministicABTestFraction(userId, testName) * 100 < treatmentPercentage ? 'A' : 'B'
}

export function hasFastFirstAppOnboardingTreatment(userOrOnboarding: unknown): boolean {
  return resolveProspectiveSelfSignupBranch(userOrOnboarding, FAST_FIRST_APP_ONBOARDING_AB_TEST) === 'A'
}

export function hasGettingStartedMilestoneLockinTreatment(userOrOnboarding: unknown): boolean {
  return resolveProspectiveSelfSignupBranch(userOrOnboarding, GETTING_STARTED_MILESTONE_LOCKIN_AB_TEST) === 'A'
}

export function hasPlansAnnualPaygClarityTreatment(userOrOnboarding: unknown): boolean {
  return resolveProspectiveSelfSignupBranch(userOrOnboarding, PLANS_ANNUAL_PAYG_CLARITY_AB_TEST) === 'A'
}
