import { describe, expect, it, vi } from 'vitest'
import { allowsBlankAccountFirstName, allowsBlankAccountLastName, allowsBlankOnboardingLastName, applyProfileSkippedNameGateOnboarding, consumeProfileOnboardingHandoff, filterInitialProfileProgressSteps, hasCompletedInitialOnboardingProfile, hasSkippedInitialOnboardingNameGate, initialProfileOnboardingSteps, needsInitialOnboardingName, PROFILE_ONBOARDING_HANDOFF_KEY, readProfileOnboardingHandoff, shouldRecordProfileSkippedNameGate, showsInitialNameStep } from '../src/utils/onboardingProfile'

const onboarding = {}

describe('required initial onboarding name', () => {
  it.each([['', ''], ['Alice', ''], ['', 'Smith'], [' ', 'Smith']])('requires both saved names for every new self-signup (%s, %s)', (first_name, last_name) => {
    expect(needsInitialOnboardingName({ first_name, last_name, onboarding })).toBe(true)
  })
  it('requires saved confirmation but excludes invitations and existing organization members', () => {
    expect(needsInitialOnboardingName({ first_name: 'Alice', last_name: 'Smith', onboarding })).toBe(true)
    expect(needsInitialOnboardingName({ first_name: 'Alice', last_name: 'Smith', onboarding: { ...onboarding, profile_completed_at: '2026-10-19T11:00:00Z' } })).toBe(false)
    expect(needsInitialOnboardingName({ created_via_invite: true, onboarding })).toBe(false)
    expect(needsInitialOnboardingName({ onboarding }, true)).toBe(false)
    expect(needsInitialOnboardingName(undefined)).toBe(false)
  })
  it('allows confirmed single-word names completed in mobile fast mode across devices', () => {
    const fastUser = {
      first_name: 'Alex',
      last_name: '',
      created_via_invite: false,
      onboarding: {
        profile_completed_at: '2026-12-13T18:00:00Z',
        profile_fast_mode: true,
      },
    }
    expect(allowsBlankOnboardingLastName(fastUser)).toBe(true)
    expect(needsInitialOnboardingName(fastUser, false)).toBe(false)
    expect(needsInitialOnboardingName({ ...fastUser, first_name: '' }, false)).toBe(true)
    expect(needsInitialOnboardingName({ ...fastUser, onboarding: { profile_fast_mode: true } }, false)).toBe(true)
    expect(allowsBlankOnboardingLastName({ first_name: 'Alex', last_name: '', onboarding: { profile_completed_at: '2026-12-13T18:00:00Z' } })).toBe(false)
  })
  it('skips the standalone initial name gate on phones while keeping it required on desktop', () => {
    const newSignup = { first_name: '', last_name: '', onboarding }
    expect(hasCompletedInitialOnboardingProfile(onboarding)).toBe(false)
    expect(hasCompletedInitialOnboardingProfile({ profile_completed_at: '2026-12-14T12:00:00Z' })).toBe(true)
    expect(needsInitialOnboardingName(newSignup, false, { isPhone: true })).toBe(false)
    expect(needsInitialOnboardingName(newSignup, false, { isPhone: false })).toBe(true)
    expect(needsInitialOnboardingName(newSignup, false)).toBe(true)
    expect(showsInitialNameStep(onboarding, { isPhone: true })).toBe(false)
    expect(showsInitialNameStep({ profile_completed_at: '2026-12-14T12:00:00Z' }, { isPhone: true })).toBe(true)
    expect(showsInitialNameStep(onboarding, { isPhone: false })).toBe(true)
  })
  it('records the phone skip and relaxes account name validation until names are set', () => {
    const phoneSignup = { first_name: '', last_name: '', onboarding: {} }
    expect(shouldRecordProfileSkippedNameGate(phoneSignup, false, { phoneSkipsNameStep: true })).toBe(true)
    expect(shouldRecordProfileSkippedNameGate({ ...phoneSignup, onboarding: { profile_completed_at: '2026-12-14T12:00:00Z' } }, false, { phoneSkipsNameStep: true })).toBe(false)
    expect(shouldRecordProfileSkippedNameGate({ ...phoneSignup, created_via_invite: true }, false, { phoneSkipsNameStep: true })).toBe(false)
    expect(applyProfileSkippedNameGateOnboarding({ profile_completed_at: '2026-12-14T12:00:00Z' })).toEqual({ profile_completed_at: '2026-12-14T12:00:00Z' })
    const marked = applyProfileSkippedNameGateOnboarding(phoneSignup.onboarding)
    expect(hasSkippedInitialOnboardingNameGate(marked)).toBe(true)
    expect(applyProfileSkippedNameGateOnboarding(marked)).toEqual(marked)
    const skippedUser = { ...phoneSignup, onboarding: marked }
    expect(allowsBlankAccountFirstName(skippedUser)).toBe(true)
    expect(allowsBlankAccountLastName(skippedUser)).toBe(true)
    expect(allowsBlankAccountFirstName({ ...skippedUser, first_name: 'Ada' })).toBe(false)
    // Desktop /onboarding/name gate stays unchanged (requires last name) even after a phone desktop_handoff visit.
    expect(allowsBlankOnboardingLastName({ first_name: 'Ada', last_name: '', onboarding: { mobile_path: 'desktop_handoff' } })).toBe(false)
    expect(allowsBlankOnboardingLastName(skippedUser)).toBe(false)
    expect(hasSkippedInitialOnboardingNameGate({ mobile_path: 'vibe_coded' })).toBe(true)
    expect(hasSkippedInitialOnboardingNameGate({ mobile_path: 'vibe_coded', profile_completed_at: '2026-12-14T12:00:00Z' })).toBe(false)
  })
  it('omits the About you stepper step on phones until the profile is confirmed', () => {
    expect(showsInitialNameStep({}, { isPhone: true })).toBe(false)
    expect(showsInitialNameStep({ profile_completed_at: '2026-12-14T12:00:00Z' }, { isPhone: true })).toBe(true)
    expect(showsInitialNameStep({}, { isPhone: false })).toBe(true)
    expect(filterInitialProfileProgressSteps({}, true).map(step => step.id)).toEqual(['intent', 'details', 'organization', 'setup'])
    expect(filterInitialProfileProgressSteps({}, false).map(step => step.id)).toEqual(['name', 'intent', 'details', 'organization', 'setup'])
  })
  it.each([{}, { version: 4 }, { abtests: { onboarding_v6: { branch: 'B', assigned_at: '2026-10-19' } } }])('requires names regardless of stored version or experiment data: %j', (stored) => {
    expect(needsInitialOnboardingName({ onboarding: stored })).toBe(true)
  })
  it('tracks welcome before names and then the goal', () => {
    expect(initialProfileOnboardingSteps(onboarding, true)).toEqual(['welcome', 'name', 'intent', 'app_name', 'app_icon', 'organization', 'setup'])
  })
  it('shares the name, goal and app step order with combined onboarding flags', () => {
    expect(initialProfileOnboardingSteps({ abtests: { webnativeapp_development_environment: { branch: 'C' }, new_channel: { branch: 'A' } } }, true))
      .toEqual(['welcome', 'name', 'intent', 'publish_app_question', 'app_name', 'app_icon', 'organization', 'channel', 'setup'])
  })
  it('consumes the handoff once so a refresh starts a new telemetry run', () => {
    const identity = { attemptId: 'attempt', runId: 'run' }
    let state: Record<string, unknown> = { position: 3, [PROFILE_ONBOARDING_HANDOFF_KEY]: identity }
    const history = {
      get state() {
        return state
      },
      replaceState: vi.fn((next: Record<string, unknown>) => {
        state = next
      }),
    }
    expect(consumeProfileOnboardingHandoff(history)).toEqual(identity)
    expect(state).toEqual({ position: 3 })
    expect(consumeProfileOnboardingHandoff(history)).toBeNull()
    expect(history.replaceState).toHaveBeenCalledTimes(1)
  })
  it('carries the same attempt and run into the app onboarding funnel', () => {
    const identity = { attemptId: 'attempt', runId: 'run' }
    expect(readProfileOnboardingHandoff({ [PROFILE_ONBOARDING_HANDOFF_KEY]: identity })).toEqual(identity)
    expect(readProfileOnboardingHandoff(null)).toBeNull()
    expect(readProfileOnboardingHandoff({ [PROFILE_ONBOARDING_HANDOFF_KEY]: { attemptId: 1 } })).toBeNull()
  })
})
