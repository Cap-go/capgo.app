import { describe, expect, it } from 'vitest'
import { buildInitialSignupABTestOnboarding } from '../supabase/functions/_backend/utils/ab_tests.ts'
import {
  CONVERSION_EXPERIMENTS_ENROLL_AFTER,
  FAST_FIRST_APP_ONBOARDING_AB_TEST,
  GETTING_STARTED_MILESTONE_LOCKIN_AB_TEST,
  hasFastFirstAppOnboardingTreatment,
  hasGettingStartedMilestoneLockinTreatment,
  hasNewChannelTreatment,
  hasPlansAnnualPaygClarityTreatment,
  hasWebNativeDevelopmentEnvironmentTreatment,
  hasWebNativePublishIntentTreatment,
  NEW_CHANNEL_AB_TEST,
  OTA_TODO_LIST_V3_AB_TEST,
  parseOnboardingABTestAssignments,
  PLANS_ANNUAL_PAYG_CLARITY_AB_TEST,
  reconcileOnboardingABTestAssignments,
  resolveOnboardingAnalyticsVersion,
  resolveProspectiveSelfSignupBranch,
  shouldShowWebNativePublishIntent,
  shouldShowWebNativeRecommendation,
  WEBNATIVE_DEVELOPMENT_ENVIRONMENT_AB_TEST,
  WEBNATIVE_PUBLISH_INTENT_AB_TEST,
} from '../src/utils/onboardingABTests'
import { needsInitialOnboardingName } from '../src/utils/onboardingProfile'

function onboardingFor(publishBranch: 'A' | 'B', environmentBranch: 'C' | 'D') {
  return {
    abtests: {
      [WEBNATIVE_PUBLISH_INTENT_AB_TEST]: {
        assigned_at: '2026-09-01T00:00:00.000Z',
        branch: publishBranch,
      },
      [WEBNATIVE_DEVELOPMENT_ENVIRONMENT_AB_TEST]: {
        assigned_at: '2026-09-01T00:00:00.000Z',
        branch: environmentBranch,
      },
    },
  }
}

function onboardingWithNewChannel(
  publishBranch: 'A' | 'B',
  environmentBranch: 'C' | 'D',
  channelBranch: 'A' | 'B',
) {
  const onboarding = onboardingFor(publishBranch, environmentBranch)
  return {
    ...onboarding,
    abtests: {
      ...onboarding.abtests,
      [NEW_CHANNEL_AB_TEST]: {
        assigned_at: '2026-09-10T00:00:00.000Z',
        branch: channelBranch,
      },
    },
  }
}

describe('webNativeApp onboarding A/B tests', () => {
  it.concurrent('uses 5.C when C is present, then 5.A for A-only users, and otherwise stays on V4', () => {
    expect(resolveOnboardingAnalyticsVersion(onboardingFor('A', 'C'))).toBe('5.C')
    expect(resolveOnboardingAnalyticsVersion(onboardingFor('B', 'C'))).toBe('5.C')
    expect(resolveOnboardingAnalyticsVersion(onboardingFor('A', 'D'))).toBe('5.A')
    expect(resolveOnboardingAnalyticsVersion(onboardingFor('B', 'D'))).toBe(4)
  })

  it.concurrent('uses the channel experiment analytics versions with explicit precedence', () => {
    expect(resolveOnboardingAnalyticsVersion(onboardingWithNewChannel('B', 'D', 'A'), 'ota')).toBe('5.E')
    expect(resolveOnboardingAnalyticsVersion(onboardingWithNewChannel('A', 'C', 'A'), 'ota')).toBe('5.F')
    expect(resolveOnboardingAnalyticsVersion(onboardingWithNewChannel('A', 'D', 'A'), 'ota')).toBe('5.G')
    expect(resolveOnboardingAnalyticsVersion(onboardingWithNewChannel('A', 'D', 'A'), 'both')).toBe('5.G')
    expect(resolveOnboardingAnalyticsVersion(onboardingWithNewChannel('A', 'D', 'A'), 'builder')).toBe('5.E')
    expect(resolveOnboardingAnalyticsVersion(onboardingWithNewChannel('A', 'D', 'B'), 'ota')).toBe('5.A')
    expect(hasNewChannelTreatment(onboardingWithNewChannel('B', 'D', 'A'))).toBe(true)
    expect(hasNewChannelTreatment(onboardingWithNewChannel('B', 'D', 'B'))).toBe(false)
  })

  it.concurrent('shows the publish intent for either treatment and the environment question only for C', () => {
    expect(shouldShowWebNativePublishIntent(onboardingFor('A', 'D'))).toBe(true)
    expect(shouldShowWebNativePublishIntent(onboardingFor('B', 'C'))).toBe(true)
    expect(shouldShowWebNativePublishIntent(onboardingFor('B', 'D'))).toBe(false)
    expect(hasWebNativePublishIntentTreatment(onboardingFor('A', 'D'))).toBe(true)
    expect(hasWebNativeDevelopmentEnvironmentTreatment(onboardingFor('B', 'C'))).toBe(true)
  })

  it.concurrent('requires treatment C and the hosted-builder answer for recommendations', () => {
    const publishOnly = onboardingFor('A', 'D')
    const qualified = onboardingFor('B', 'C')
    const base = { dismissed: false, intent: 'publish' as const, startingOut: true }

    expect(shouldShowWebNativeRecommendation({ ...base, developmentEnvironment: null, onboarding: publishOnly })).toBe(false)
    expect(shouldShowWebNativeRecommendation({ ...base, developmentEnvironment: 'hosted_builder', onboarding: publishOnly })).toBe(false)
    expect(shouldShowWebNativeRecommendation({ ...base, developmentEnvironment: 'hosted_builder', onboarding: qualified })).toBe(true)
    expect(shouldShowWebNativeRecommendation({ ...base, developmentEnvironment: 'local_project', onboarding: qualified })).toBe(false)
    expect(shouldShowWebNativeRecommendation({ ...base, developmentEnvironment: 'ai_assistant', onboarding: qualified })).toBe(false)
    expect(shouldShowWebNativeRecommendation({ ...base, developmentEnvironment: 'hand_coded', onboarding: qualified })).toBe(false)
    expect(shouldShowWebNativeRecommendation({ ...base, developmentEnvironment: 'other', onboarding: qualified })).toBe(false)
    expect(shouldShowWebNativeRecommendation({ ...base, developmentEnvironment: 'hosted_builder', onboarding: onboardingFor('B', 'D') })).toBe(false)
    expect(shouldShowWebNativeRecommendation({ ...base, developmentEnvironment: 'hosted_builder', onboarding: qualified, startingOut: false })).toBe(false)
    expect(shouldShowWebNativeRecommendation({ ...base, developmentEnvironment: 'hosted_builder', dismissed: true, onboarding: qualified })).toBe(false)
  })

  it.concurrent('parses endpoint assignments and rejects malformed payloads', () => {
    const assignments = onboardingFor('A', 'C').abtests
    expect(parseOnboardingABTestAssignments(assignments)).toEqual(assignments)
    expect(parseOnboardingABTestAssignments(null)).toBeNull()
    expect(parseOnboardingABTestAssignments({ invalid: { assigned_at: 12, branch: 'A' } })).toBeNull()
    expect(parseOnboardingABTestAssignments({ invalid: { assigned_at: 'now', branch: 'Z' } })).toBeNull()
  })

  it.concurrent('removes a revoked channel assignment while preserving unrelated tests', () => {
    const current = onboardingWithNewChannel('A', 'D', 'A').abtests
    const authoritative = onboardingFor('A', 'D').abtests

    expect(reconcileOnboardingABTestAssignments(current, authoritative)).toEqual(authoritative)
  })
})

describe('channel and checklist experiment interaction', () => {
  it.concurrent('explicitly disables the channel treatment when the new todo list is assigned', () => {
    const channelTreatment = onboardingWithNewChannel('B', 'D', 'A')
    const combinedTreatment = {
      ...channelTreatment,
      abtests: {
        ...channelTreatment.abtests,
        [OTA_TODO_LIST_V3_AB_TEST]: { branch: 'A', assigned_at: '2026-09-16T00:00:00Z' },
      },
    }
    const todoControl = {
      ...channelTreatment,
      abtests: {
        ...channelTreatment.abtests,
        [OTA_TODO_LIST_V3_AB_TEST]: { branch: 'B', assigned_at: '2026-09-16T00:00:00Z' },
      },
    }

    expect(hasNewChannelTreatment(channelTreatment)).toBe(true)
    expect(hasNewChannelTreatment(combinedTreatment)).toBe(false)
    expect(hasNewChannelTreatment(todoControl)).toBe(true)
    expect(resolveOnboardingAnalyticsVersion(channelTreatment, 'ota')).toBe('5.E')
    expect(resolveOnboardingAnalyticsVersion(combinedTreatment, 'ota')).toBe(4)
    expect(resolveOnboardingAnalyticsVersion(todoControl, 'ota')).toBe('5.E')
  })

  it.concurrent('falls back to the remaining active experiment analytics version', () => {
    for (const [publishBranch, environmentBranch, expected] of [
      ['A', 'D', '5.A'],
      ['B', 'C', '5.C'],
    ] as const) {
      const channelTreatment = onboardingWithNewChannel(publishBranch, environmentBranch, 'A')
      const combinedTreatment = {
        ...channelTreatment,
        abtests: {
          ...channelTreatment.abtests,
          [OTA_TODO_LIST_V3_AB_TEST]: { branch: 'A', assigned_at: '2026-09-16T00:00:00Z' },
        },
      }

      expect(resolveOnboardingAnalyticsVersion(combinedTreatment, 'ota')).toBe(expected)
    }
  })
})

describe('paid conversion prospective A/B experiments (P1, P2, P3)', () => {
  it.concurrent('honors persisted backend assignments over prospective hash', () => {
    const onboardingA = {
      abtests: {
        [FAST_FIRST_APP_ONBOARDING_AB_TEST]: { branch: 'A', assigned_at: '2026-12-08T00:00:00.000Z' },
        [GETTING_STARTED_MILESTONE_LOCKIN_AB_TEST]: { branch: 'B', assigned_at: '2026-12-08T00:00:00.000Z' },
        [PLANS_ANNUAL_PAYG_CLARITY_AB_TEST]: { branch: 'A', assigned_at: '2026-12-08T00:00:00.000Z' },
      },
    }
    expect(hasFastFirstAppOnboardingTreatment(onboardingA)).toBe(true)
    expect(hasGettingStartedMilestoneLockinTreatment(onboardingA)).toBe(false)
    expect(hasPlansAnnualPaygClarityTreatment(onboardingA)).toBe(true)
  })

  it.concurrent('withholds unpersisted treatment without enrollment and matches backend-derived FNV-1a vectors once enrolled', () => {
    const enrolledAll = [
      FAST_FIRST_APP_ONBOARDING_AB_TEST,
      GETTING_STARTED_MILESTONE_LOCKIN_AB_TEST,
      PLANS_ANNUAL_PAYG_CLARITY_AB_TEST,
    ] as const
    const vectors = [
      {
        userId: '550e8400-e29b-41d4-a716-446655440000',
        expected: {
          [FAST_FIRST_APP_ONBOARDING_AB_TEST]: 'A',
          [GETTING_STARTED_MILESTONE_LOCKIN_AB_TEST]: 'B',
          [PLANS_ANNUAL_PAYG_CLARITY_AB_TEST]: 'B',
        },
      },
      {
        userId: '6ba7b810-9dad-11d1-80b4-00c04fd430c8',
        expected: {
          [FAST_FIRST_APP_ONBOARDING_AB_TEST]: 'B',
          [GETTING_STARTED_MILESTONE_LOCKIN_AB_TEST]: 'A',
          [PLANS_ANNUAL_PAYG_CLARITY_AB_TEST]: 'A',
        },
      },
    ] as const

    for (const { userId, expected } of vectors) {
      expect(resolveProspectiveSelfSignupBranch({ id: userId, created_at: '2026-11-01T00:00:00.000Z', created_via_invite: false, onboarding: { abtests_enrolled: enrolledAll } }, FAST_FIRST_APP_ONBOARDING_AB_TEST)).toBeNull()
      expect(resolveProspectiveSelfSignupBranch({ id: userId, created_at: CONVERSION_EXPERIMENTS_ENROLL_AFTER, created_via_invite: true, onboarding: { abtests_enrolled: enrolledAll } }, FAST_FIRST_APP_ONBOARDING_AB_TEST)).toBeNull()
      expect(resolveProspectiveSelfSignupBranch({ id: userId, created_at: '2026-12-08T00:00:00.000Z', created_via_invite: false, onboarding: {} }, FAST_FIRST_APP_ONBOARDING_AB_TEST)).toBeNull()
      expect(resolveProspectiveSelfSignupBranch({ id: userId, created_at: '2026-12-08T00:00:00.000Z', created_via_invite: false, onboarding: { abtests_enrolled: [] } }, FAST_FIRST_APP_ONBOARDING_AB_TEST)).toBeNull()

      const provisioned = buildInitialSignupABTestOnboarding({
        id: userId,
        email: 'signup@example.com',
        createdAt: '2026-12-08T00:00:00.000Z',
      })
      for (const testName of enrolledAll) {
        expect(provisioned.abtests_enrolled).toContain(testName)
        expect(provisioned.abtests[testName]?.branch).toBe(expected[testName])
        expect(resolveProspectiveSelfSignupBranch({
          id: userId,
          created_at: '2026-12-08T00:00:00.000Z',
          created_via_invite: false,
          onboarding: { abtests_enrolled: enrolledAll },
        }, testName)).toBe(expected[testName])
      }
      expect(provisioned.abtests_bento_sync.pending).toBe(true)
    }
  })

  it.concurrent('allows single-word names without redirecting back to About You in fast_first_app_onboarding treatment', () => {
    const completedAt = '2026-12-08T01:00:00.000Z'
    const treatmentUser = {
      first_name: 'Alex',
      last_name: '',
      created_via_invite: false,
      onboarding: {
        profile_completed_at: completedAt,
        abtests: {
          [FAST_FIRST_APP_ONBOARDING_AB_TEST]: { branch: 'A', assigned_at: completedAt },
        },
      },
    }
    const controlUser = {
      ...treatmentUser,
      onboarding: {
        profile_completed_at: completedAt,
        abtests: {
          [FAST_FIRST_APP_ONBOARDING_AB_TEST]: { branch: 'B', assigned_at: completedAt },
        },
      },
    }
    expect(needsInitialOnboardingName(treatmentUser, false)).toBe(false)
    expect(needsInitialOnboardingName(controlUser, false)).toBe(true)
  })
})
