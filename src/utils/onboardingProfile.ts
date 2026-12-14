import type { Json } from '~/types/database.types'
import type { OnboardingAnalyticsStep, OnboardingDevelopmentEnvironment } from '~/utils/onboardingProgressAnalytics'
import { hasFastFirstAppOnboardingTreatment, hasNewChannelTreatment, hasWebNativeDevelopmentEnvironmentTreatment } from '~/utils/onboardingABTests'
import { USER_ONBOARDING_DEVELOPMENT_ENVIRONMENTS } from '~/utils/userOnboardingProgress'

interface OnboardingProfileUser {
  id?: string | null
  created_at?: string | null
  first_name?: string | null
  last_name?: string | null
  created_via_invite?: boolean
  onboarding?: Json
}

export const PROFILE_ONBOARDING_HANDOFF_KEY = 'capgoProfileOnboardingHandoff'

export function readOnboardingCompanyName(onboarding: Json | undefined): string {
  if (!onboarding || typeof onboarding !== 'object' || Array.isArray(onboarding))
    return ''
  return typeof onboarding.org_name === 'string' ? onboarding.org_name.trim() : ''
}

// Optional answer from About you. Kept outside the wizard progress fields, which each
// wizard write replaces.
export function readProfileDevelopmentEnvironment(onboarding: Json | undefined): OnboardingDevelopmentEnvironment | null {
  if (!onboarding || typeof onboarding !== 'object' || Array.isArray(onboarding))
    return null
  return USER_ONBOARDING_DEVELOPMENT_ENVIRONMENTS.find(value => value !== 'skipped' && value === onboarding.profile_development_environment) ?? null
}

export function canEditInitialOnboardingName(user: OnboardingProfileUser | null | undefined, hasOrganizations = false): boolean {
  return Boolean(user && !hasOrganizations && !user.created_via_invite)
}

export function hasSkippedInitialOnboardingNameGate(onboarding: Json | undefined): boolean {
  if (!onboarding || typeof onboarding !== 'object' || Array.isArray(onboarding) || hasCompletedInitialOnboardingProfile(onboarding))
    return false
  return onboarding.profile_skipped_name_gate === true || typeof onboarding.mobile_path === 'string'
}

export function shouldRecordProfileSkippedNameGate(
  user: OnboardingProfileUser | null | undefined,
  hasOrganizations: boolean,
  options: { phoneSkipsNameStep: boolean },
): boolean {
  return Boolean(
    user
    && options.phoneSkipsNameStep
    && canEditInitialOnboardingName(user, hasOrganizations)
    && !hasSkippedInitialOnboardingNameGate(user.onboarding),
  )
}

export function applyProfileSkippedNameGateOnboarding(onboarding: Json | undefined): Json {
  const base = onboarding && typeof onboarding === 'object' && !Array.isArray(onboarding) ? { ...onboarding } : {}
  return hasSkippedInitialOnboardingNameGate(base) ? base : { ...base, profile_skipped_name_gate: true }
}

export function allowsBlankOnboardingLastName(user: OnboardingProfileUser | null | undefined): boolean {
  if (hasFastFirstAppOnboardingTreatment(user))
    return true
  if (hasSkippedInitialOnboardingNameGate(user?.onboarding))
    return true
  const onboarding = user?.onboarding
  return Boolean(onboarding && typeof onboarding === 'object' && !Array.isArray(onboarding) && onboarding.profile_fast_mode === true)
}

export function allowsBlankOnboardingFirstName(user: OnboardingProfileUser | null | undefined): boolean {
  return hasSkippedInitialOnboardingNameGate(user?.onboarding) && !user?.first_name?.trim()
}

export function hasCompletedInitialOnboardingProfile(onboarding: Json | undefined): boolean {
  if (!onboarding || typeof onboarding !== 'object' || Array.isArray(onboarding))
    return false
  const confirmedAt = onboarding.profile_completed_at
  return typeof confirmedAt === 'string' && Number.isFinite(Date.parse(confirmedAt))
}

export function showsInitialNameStep(
  onboarding: Json | undefined,
  options?: { isPhone?: boolean },
): boolean {
  return !options?.isPhone || hasCompletedInitialOnboardingProfile(onboarding)
}

export function filterInitialProfileProgressSteps(onboarding: unknown, isPhone: boolean) {
  const includeName = showsInitialNameStep(onboarding as Json | undefined, { isPhone })
  return initialProfileOnboardingProgressSteps(onboarding).filter(step => includeName || step.id !== 'name')
}

export function filterInitialProfileAnalyticsSteps(onboarding: unknown, isPhone: boolean, showWelcome = false) {
  const includeName = showsInitialNameStep(onboarding as Json | undefined, { isPhone })
  const steps = initialProfileOnboardingSteps(onboarding, showWelcome)
  return includeName ? steps : steps.filter(step => step !== 'name')
}

export function needsInitialOnboardingName(
  user: OnboardingProfileUser | null | undefined,
  hasOrganizations = false,
  options?: { isPhone?: boolean },
): boolean {
  if (!user || !canEditInitialOnboardingName(user, hasOrganizations))
    return false
  // Phones land directly on /onboarding/app (mobile path chooser) instead of a
  // blocking pre-onboarding name screen; desktop and tablet keep the name step.
  if (options?.isPhone)
    return false
  const requiresLastName = !allowsBlankOnboardingLastName(user)
  return !user.first_name?.trim() || (requiresLastName && !user.last_name?.trim())
    || !hasCompletedInitialOnboardingProfile(user.onboarding)
}

export function readProfileOnboardingHandoff(state: unknown): { attemptId: string, runId: string } | null {
  if (!state || typeof state !== 'object')
    return null
  const handoff = (state as Record<string, unknown>)[PROFILE_ONBOARDING_HANDOFF_KEY]
  if (!handoff || typeof handoff !== 'object')
    return null
  const { attemptId, runId } = handoff as Record<string, unknown>
  return typeof attemptId === 'string' && typeof runId === 'string' ? { attemptId, runId } : null
}

export function consumeProfileOnboardingHandoff(history: Pick<History, 'state' | 'replaceState'>): { attemptId: string, runId: string } | null {
  const handoff = readProfileOnboardingHandoff(history.state)
  if (handoff) {
    const { [PROFILE_ONBOARDING_HANDOFF_KEY]: _consumed, ...rest } = history.state as Record<string, unknown>
    history.replaceState(rest, '')
  }
  return handoff
}

export function initialProfileOnboardingSteps(onboarding: unknown, showWelcome: boolean): OnboardingAnalyticsStep[] {
  return [
    ...(showWelcome ? ['welcome' as const] : []),
    'name',
    'intent',
    ...(hasWebNativeDevelopmentEnvironmentTreatment(onboarding) ? ['publish_app_question' as const] : []),
    'app_name',
    'app_icon',
    'organization',
    ...(hasNewChannelTreatment(onboarding) ? ['channel' as const] : []),
    'setup',
  ]
}

export function initialProfileOnboardingProgressSteps(onboarding: unknown): Array<{
  id: 'name' | 'intent' | 'details' | 'organization' | 'channel' | 'setup'
  labelKey: string
}> {
  return [
    { id: 'name', labelKey: 'unified-onboarding-step-about-you' },
    { id: 'intent', labelKey: 'unified-onboarding-step-intent' },
    { id: 'details', labelKey: 'app-onboarding-step-details' },
    { id: 'organization', labelKey: 'unified-onboarding-step-organization' },
    ...(hasNewChannelTreatment(onboarding) ? [{ id: 'channel' as const, labelKey: 'unified-onboarding-step-channel' }] : []),
    { id: 'setup', labelKey: 'unified-onboarding-step-setup' },
  ]
}

// Phones get their own onboarding path: the CLI setup needs a computer. Tablets (including
// split-screen iPads in desktop-site mode) keep the normal flow. A narrow touch screen also
// counts for phone browsers that mask their device string unless the device is an iPad.
export function isPhoneOnboarding(
  userAgent: string,
  narrowTouchScreen: boolean,
  options?: { minScreenSide?: number },
): boolean {
  if (/iPad|Tablet|PlayBook|Silk/i.test(userAgent))
    return false
  if (/Android/i.test(userAgent) && !/Mobile/i.test(userAgent))
    return false
  if (/iPhone|iPod|Android.+Mobile|Windows Phone/i.test(userAgent))
    return true
  if (/Macintosh/i.test(userAgent)) {
    const minScreenSide = options?.minScreenSide
    return narrowTouchScreen && typeof minScreenSide === 'number' && minScreenSide > 0 && minScreenSide < 640
  }
  return narrowTouchScreen
}

export function isCurrentBrowserPhone(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined')
    return false
  const narrowTouchScreen = typeof window.matchMedia === 'function'
    && window.matchMedia('(pointer: coarse) and (max-width: 639px)').matches
  const minScreenSide = Math.min(window.screen?.width ?? 0, window.screen?.height ?? 0)
  return isPhoneOnboarding(
    navigator.userAgent,
    narrowTouchScreen,
    minScreenSide > 0 ? { minScreenSide } : undefined,
  )
}
