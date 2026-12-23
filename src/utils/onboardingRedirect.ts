import type { OnboardingAnalyticsFlow, OnboardingAnalyticsStep } from '~/utils/onboardingProgressAnalytics'
import { shouldSkipOnboardingResume } from '~/utils/appOnboardingProgress'

// August uses Central European Summer Time (UTC+2).
export const ONBOARDING_REDIRECT_CUTOFF = Date.parse('2026-08-04T01:00:00+02:00')
export const ONBOARDING_DASHBOARD_EXPLORED_EVENT = 'capgo:onboarding-dashboard-explored'

const DASHBOARD_EXPLORATION_STORAGE_KEY = 'capgo:onboarding-dashboard-exploration'

interface DashboardExploration {
  userId: string
  resumeAppId: string | null
}

// Module memory keeps the grant alive when session storage is blocked, for
// example in private or restricted browsing contexts.
let dashboardExplorationFallback: DashboardExploration | null = null
let explorationGrantedThisPage = false
let explorationReminderShownThisPage = false
const EXPLORATION_REMINDER_DISMISSED_KEY = 'capgo:onboarding-exploration-reminder-dismissed'

function webStorages(): Storage[] {
  if (typeof window === 'undefined')
    return []

  const storages: Storage[] = []
  for (const key of ['localStorage', 'sessionStorage'] as const) {
    try {
      const storage = window[key]
      if (storage)
        storages.push(storage)
    }
    catch {
      // Storage can be missing or blocked in private / non-browser contexts.
    }
  }
  return storages
}

function parseExploration(raw: string | null): DashboardExploration | null {
  if (!raw)
    return null
  try {
    const parsed = JSON.parse(raw) as unknown
    if (parsed && typeof parsed === 'object' && typeof (parsed as { userId?: unknown }).userId === 'string') {
      const resumeAppId = (parsed as { resumeAppId?: unknown }).resumeAppId
      return {
        userId: (parsed as { userId: string }).userId,
        resumeAppId: typeof resumeAppId === 'string' ? resumeAppId : null,
      }
    }
  }
  catch {
    // Ignore unreadable storage.
  }
  return null
}

function readStoredExploration(): DashboardExploration | null {
  for (const storage of webStorages()) {
    try {
      const parsed = parseExploration(storage.getItem(DASHBOARD_EXPLORATION_STORAGE_KEY))
      if (parsed)
        return parsed
    }
    catch {
      // Ignore unreadable storage.
    }
  }
  return null
}

function writeStoredExploration(state: DashboardExploration) {
  const raw = JSON.stringify(state)
  for (const storage of webStorages()) {
    try {
      storage.setItem(DASHBOARD_EXPLORATION_STORAGE_KEY, raw)
    }
    catch {
      // Storage can be blocked in private or restricted browsing contexts.
    }
  }
}

function readDashboardExploration(): DashboardExploration | null {
  // In-memory grant is always the latest write in this tab. Prefer it so a
  // failed storage setItem cannot keep serving an older stored user.
  if (dashboardExplorationFallback)
    return dashboardExplorationFallback
  return readStoredExploration()
}

function matchingDashboardExploration(userId: string | null | undefined): DashboardExploration | null {
  if (!userId)
    return null

  const state = readDashboardExploration()
  return state?.userId === userId ? state : null
}

function matchesAppPath(path: string, appId: string) {
  const candidates = new Set([appId, encodeURIComponent(appId)])
  for (const candidate of candidates) {
    const prefix = `/app/${candidate}`
    if (path === prefix || path.startsWith(`${prefix}/`))
      return true
  }
  return false
}

export function allowOnboardingDashboardExploration(userId: string | null | undefined, resumeAppId?: string | null) {
  if (!userId)
    return

  const state: DashboardExploration = { userId, resumeAppId: resumeAppId ?? null }
  dashboardExplorationFallback = state
  explorationGrantedThisPage = true
  writeStoredExploration(state)
}

export function canExploreOnboardingDashboard(userId: string | null | undefined) {
  return !!matchingDashboardExploration(userId)
}

export function shouldConfirmOnboardingDashboardExploration(options: {
  destination: string
  resumeAppId: string | null | undefined
  userId: string | null | undefined
}) {
  return options.destination === '/dashboard'
    && !!options.resumeAppId
    && !canExploreOnboardingDashboard(options.userId)
}

export function getOnboardingResumeAppId(userId: string | null | undefined) {
  return matchingDashboardExploration(userId)?.resumeAppId ?? null
}

export function shouldShowOnboardingExplorationReminder(options: {
  userId: string | null | undefined
  appId: string
  navigationType: string | undefined
}) {
  if (options.navigationType !== 'reload' || explorationGrantedThisPage || explorationReminderShownThisPage)
    return false
  if (getOnboardingResumeAppId(options.userId) !== options.appId)
    return false
  try {
    return window.localStorage.getItem(`${EXPLORATION_REMINDER_DISMISSED_KEY}:${options.userId}`) !== 'true'
  }
  catch {
    return true
  }
}

export function markOnboardingExplorationReminderShown() {
  explorationReminderShownThisPage = true
}

export function dismissOnboardingExplorationReminder(userId: string) {
  try {
    window.localStorage.setItem(`${EXPLORATION_REMINDER_DISMISSED_KEY}:${userId}`, 'true')
  }
  catch {
    // Keep dashboard navigation usable when browser storage is blocked.
  }
}

export const ONBOARDING_SETUP_HANDOFF_STATE_KEY = 'capgoOnboardingSetupHandoff'

export interface OnboardingSetupHandoff {
  appId: string
  attemptId: string
  flow: OnboardingAnalyticsFlow
  previousStep: OnboardingAnalyticsStep
  runId: string
}

export function getAppGettingStartedPath(appId: string) {
  return `/app/${encodeURIComponent(appId)}/getting-started`
}

export function withOnboardingConflictResumeParam(path: string): string {
  const [withoutHash, hash] = path.split('#')
  const [pathname, search = ''] = withoutHash.split('?')
  const params = new URLSearchParams(search)
  params.set('conflictResume', '1')
  const query = params.toString()
  return `${pathname}${query ? `?${query}` : ''}${hash !== undefined ? `#${hash}` : ''}`
}

export function hasOnboardingConflictResumeQuery(query: Record<string, unknown> | null | undefined): boolean {
  if (!query)
    return false
  const conflictFlag = Array.isArray(query.conflictResume) ? query.conflictResume[0] : query.conflictResume
  if (conflictFlag === '1')
    return true
  let redirectTarget = Array.isArray(query.to) ? query.to[0] : query.to
  for (let depth = 0; depth < 3 && typeof redirectTarget === 'string'; depth++) {
    const [withoutHash] = redirectTarget.split('#')
    const queryIndex = withoutHash.indexOf('?')
    if (queryIndex < 0)
      return false
    const params = new URLSearchParams(withoutHash.slice(queryIndex + 1))
    if (params.get('conflictResume') === '1')
      return true
    redirectTarget = params.get('to')
  }
  return false
}

export function readOnboardingSetupHandoff(state: unknown, appId: string): OnboardingSetupHandoff | null {
  if (!state || typeof state !== 'object')
    return null
  const handoff = (state as Record<string, unknown>)[ONBOARDING_SETUP_HANDOFF_STATE_KEY]
  if (!handoff || typeof handoff !== 'object')
    return null
  const { appId: handoffAppId, attemptId, flow, previousStep, runId } = handoff as Record<string, unknown>
  if (handoffAppId !== appId || typeof attemptId !== 'string' || typeof runId !== 'string' || typeof previousStep !== 'string')
    return null
  if (flow !== 'pre_org' && flow !== 'existing_org')
    return null
  return { appId, attemptId, flow, previousStep: previousStep as OnboardingAnalyticsStep, runId }
}

export function getOnboardingExploreBannerAppId(options: {
  app: { app_id: string, need_onboarding: boolean, onboarding?: unknown } | null
  organizationAppCount: number
  organizationCount: number
}) {
  if (options.organizationCount !== 1 || options.organizationAppCount !== 1 || !options.app?.need_onboarding)
    return null
  if (shouldSkipOnboardingResume(options.app.onboarding))
    return null

  return options.app.app_id
}

export function isNewOnboardingUser(createdAt: string | null | undefined) {
  if (!createdAt)
    return false

  const timestamp = Date.parse(createdAt)
  return Number.isFinite(timestamp) && timestamp > ONBOARDING_REDIRECT_CUTOFF
}

export function getOnboardingResumeRedirect(options: {
  appId: string | null | undefined
  appCount: number
  createdAt: string | null | undefined
  organizationCount: number
  path: string
  userId: string | null | undefined
}) {
  if (canExploreOnboardingDashboard(options.userId))
    return null
  if (!isNewOnboardingUser(options.createdAt))
    return null
  if (options.organizationCount !== 1 || options.appCount !== 1 || !options.appId)
    return null
  // Direct-offer users need to subscribe before finishing setup. Keep billing
  // reachable without requiring them to dismiss onboarding first.
  if (/^\/settings\/organization\/(?:plans|billing|credits)(?:\/|$)/.test(options.path))
    return null
  // The native More page holds help and log out. Its links go through openTab(),
  // which still asks before leaving setup, so the page itself stays reachable.
  // Setup needs an API key, so API keys stays reachable too, without counting
  // as choosing to explore the dashboard.
  if (options.path === '/more' || options.path === '/apikeys')
    return null
  // The pending app already exists. Let the user open it, its devices, bundles,
  // and settings without bouncing back to Getting started.
  if (matchesAppPath(options.path, options.appId))
    return null

  return { path: getAppGettingStartedPath(options.appId) }
}
