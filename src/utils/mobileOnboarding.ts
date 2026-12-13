import type { Json } from '~/types/database.types'
import { isValidAppId } from '~/utils/appId'
import { slugifyOnboardingSegment } from '~/utils/onboardingSlug'

export const GITHUB_FINE_GRAINED_TOKEN_URL = 'https://github.com/settings/personal-access-tokens/new'

export const MOBILE_ONBOARDING_PATHS = ['vibe_coded', 'desktop_handoff', 'this_phone'] as const
export type MobileOnboardingPath = typeof MOBILE_ONBOARDING_PATHS[number]

export interface MobileOnboardingState {
  path: MobileOnboardingPath | null
  orgId: string | null
  appId: string | null
  appName: string | null
  repository: string | null
  githubSkipped: boolean
  completedAt: string | null
}

export interface ParsedGithubRepository {
  owner: string
  repo: string
  fullName: string
}

export interface DerivedMobileApp {
  appName: string
  appId: string
  repository: string | null
}

const GITHUB_SEGMENT_RE = /^[\w.-]+$/
const REVERSE_DOMAIN_SEGMENT_RE = /^[a-z0-9][a-z0-9-]*$/i

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function trimEdgeChar(value: string, char: string): string {
  let start = 0
  let end = value.length
  while (start < end && value[start] === char)
    start++
  while (end > start && value[end - 1] === char)
    end--
  return value.slice(start, end)
}

function readString(obj: Record<string, unknown>, key: string): string | null {
  const value = obj[key]
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

/** Accepts `owner/name`, `https://github.com/owner/name(.git)` and `git@github.com:owner/name.git`. */
export function parseGithubRepository(raw: string): ParsedGithubRepository | null {
  let value = raw.trim()
  if (!value)
    return null
  if (/^https?:\/\/(?:www\.)?github\.com\//i.test(value)) {
    const withoutQueryOrHash = value.split(/[?#]/, 1)[0]
    const [, , , owner, repo, section, branch] = withoutQueryOrHash.split('/')
    value = section === 'tree' && branch ? `${owner}/${repo}` : withoutQueryOrHash
  }
  value = value
    .replace(/^git@github\.com:/i, '')
    .replace(/^https?:\/\/(?:www\.)?github\.com\//i, '')
  while (value.endsWith('/'))
    value = value.slice(0, -1)
  value = value.replace(/\.git$/i, '')

  const parts = value.split('/').filter(Boolean)
  if (parts.length !== 2)
    return null

  const [owner, repo] = parts
  if (!GITHUB_SEGMENT_RE.test(owner) || !GITHUB_SEGMENT_RE.test(repo))
    return null
  if (owner === '.' || owner === '..' || repo === '.' || repo === '..')
    return null

  return { owner, repo, fullName: `${owner}/${repo}` }
}

function toAppIdSegment(value: string, fallback: string): string {
  const cleaned = trimEdgeChar(
    slugifyOnboardingSegment(value, fallback)
      .replace(/\./g, '')
      .replace(/[^a-z0-9-]/gi, '')
      .toLowerCase(),
    '-',
  )

  if (!cleaned || !REVERSE_DOMAIN_SEGMENT_RE.test(cleaned))
    return fallback
  return /^\d/.test(cleaned) ? `app${cleaned}` : cleaned
}

function titleCaseRepoName(value: string): string {
  const words = value
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)

  if (words.length === 0)
    return 'My App'
  return words.map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ')
}

/**
 * Turns either a GitHub repo (`owner/repo` or URL) or a plain app name into a display name
 * and a valid reverse-domain `app_id`.
 */
export function deriveAppFromGithubOrName(rawInput: string, orgFallback = 'capgo'): DerivedMobileApp | null {
  const trimmed = rawInput.trim()
  if (!trimmed)
    return null

  const parsed = parseGithubRepository(trimmed)
  if (parsed) {
    const ownerSeg = toAppIdSegment(parsed.owner, toAppIdSegment(orgFallback, 'app'))
    const repoSeg = toAppIdSegment(parsed.repo, 'mobile')
    const candidate = `com.${ownerSeg}.${repoSeg}`
    return {
      appName: titleCaseRepoName(parsed.repo),
      appId: isValidAppId(candidate) ? candidate : `com.capgo.${repoSeg}`,
      repository: parsed.fullName,
    }
  }

  const orgSeg = toAppIdSegment(orgFallback, 'capgo')
  const appSeg = toAppIdSegment(trimmed, 'app')
  const candidate = `com.${orgSeg}.${appSeg}`
  return {
    appName: trimmed,
    appId: isValidAppId(candidate) ? candidate : 'com.capgo.app',
    repository: null,
  }
}

export function readMobileOnboardingState(onboarding: unknown): MobileOnboardingState {
  const obj = asObject(onboarding)
  const rawPath = obj.mobile_path
  const path = (MOBILE_ONBOARDING_PATHS as readonly unknown[]).includes(rawPath)
    ? rawPath as MobileOnboardingPath
    : null

  return {
    path,
    orgId: readString(obj, 'mobile_path_org_id'),
    appId: readString(obj, 'mobile_path_app_id'),
    appName: readString(obj, 'mobile_path_app_name'),
    repository: readString(obj, 'mobile_path_repo'),
    githubSkipped: obj.mobile_path_github_skipped === true,
    completedAt: readString(obj, 'mobile_path_completed_at'),
  }
}

export function withMobileOnboardingState(
  onboarding: Json,
  patch: Partial<MobileOnboardingState>,
): Json {
  const next: Record<string, unknown> = { ...asObject(onboarding) }
  if ('path' in patch)
    next.mobile_path = patch.path
  if ('orgId' in patch)
    next.mobile_path_org_id = patch.orgId
  if ('appId' in patch)
    next.mobile_path_app_id = patch.appId
  if ('appName' in patch)
    next.mobile_path_app_name = patch.appName
  if ('repository' in patch)
    next.mobile_path_repo = patch.repository
  if ('githubSkipped' in patch)
    next.mobile_path_github_skipped = patch.githubSkipped
  if ('completedAt' in patch)
    next.mobile_path_completed_at = patch.completedAt
  return next as Json
}

/**
 * Keeps a phone user who is mid-way through the zero-computer flow on `/onboarding/app`
 * across tab reloads (for example when switching to GitHub to generate a token), until they
 * explicitly open their app or finish the mobile onboarding flow.
 */
export function shouldKeepMobileVibeOnboardingOnAppPage(onboarding: unknown, path: string): boolean {
  if (path !== '/onboarding/app')
    return false
  const state = readMobileOnboardingState(onboarding)
  return state.path === 'vibe_coded' && !state.completedAt
}

/**
 * Decides whether `/onboarding/app` opens on the phone-specific chooser/resume screen.
 * Honors an already-completed "Continue on this phone" (`this_phone`) choice across reloads
 * while still automatically resuming an incomplete `vibe_coded` flow.
 */
export function shouldShowMobileOnboardingPath(options: {
  onboarding: unknown
  explicitResume: boolean
  isNewOrganization: boolean
  setupScreen: string
  isPhone: boolean
}): boolean {
  if (options.isNewOrganization)
    return false
  const saved = readMobileOnboardingState(options.onboarding)
  if (!options.explicitResume && saved.path === 'vibe_coded' && !saved.completedAt)
    return true
  if (saved.path === 'this_phone' && Boolean(saved.completedAt))
    return false
  return options.setupScreen === 'choice' && options.isPhone
}

export function buildMobileVibePrompt(options: {
  appId: string
  appName?: string | null
  organizationName?: string | null
  repository?: string | null
  branch?: string | null
  githubConnected: boolean
}): string {
  const appLabel = options.appName?.trim()
    ? `${options.appName.trim()} (${options.appId})`
    : options.appId
  const orgPart = options.organizationName?.trim()
    ? ` in my Capgo organization "${options.organizationName.trim()}"`
    : ''

  if (options.githubConnected && options.repository) {
    const branchPart = options.branch?.trim() ? ` (branch ${options.branch.trim()})` : ''
    return `Use the Capgo MCP to turn my GitHub repository ${options.repository}${branchPart} into a native mobile app and install it on my phone using Capgo app ${appLabel}${orgPart}. Start a cloud terminal with capgo_start_terminal, pull my connected repository with capgo_terminal_git_pull, set up Capacitor and signing (capgo_setup_ios_signing or capgo_setup_android_signing), register my device if needed, build it, and give me the direct phone install link with capgo_get_build_install_link.`
  }

  const repositoryPart = options.repository ? ` ${options.repository}` : ''
  return `Use the Capgo MCP to turn my web app into a native mobile app and install it on my phone using Capgo app ${appLabel}${orgPart}. Guide me to connect my GitHub repository${repositoryPart} to Capgo code sync if it is not connected yet, then start a cloud terminal with capgo_start_terminal, pull the repository with capgo_terminal_git_pull, set up Capacitor and signing (capgo_setup_ios_signing or capgo_setup_android_signing), build it, and give me the direct phone install link with capgo_get_build_install_link.`
}
