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
  websiteUrl: string | null
  githubSkipped: boolean
  completedAt: string | null
  mcpConnectedAt: string | null
  mcpConnectedOrgId: string | null
}

export interface ParsedGithubRepository {
  owner: string
  repo: string
  fullName: string
}

export interface ParsedWebAppUrl {
  url: string
  hostname: string
  appName: string
}

export interface DerivedMobileApp {
  appName: string
  appId: string
  repository: string | null
  websiteUrl: string | null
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
  if (/^(?:https?:\/\/)?(?:www\.)?github\.com\//i.test(value)) {
    const stripped = value.replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, '').split(/[?#]/, 1)[0]
    const [owner, repo, section, branch] = stripped.split('/')
    value = section === 'tree' && branch ? `${owner}/${repo}` : stripped
  }
  value = value.replace(/^git@github\.com:/i, '')
  while (value.endsWith('/'))
    value = value.slice(0, -1)
  value = value.replace(/\.git$/i, '')

  const parts = value.split('/').filter(Boolean)
  if (parts.length !== 2)
    return null

  const [owner, repo] = parts
  // GitHub owners cannot contain dots; rejecting dotted owners avoids misparsing host/path URLs (e.g. myapp.lovable.app/dashboard).
  if (owner.includes('.') || !GITHUB_SEGMENT_RE.test(owner) || !GITHUB_SEGMENT_RE.test(repo))
    return null
  if (repo === '.' || repo === '..')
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

const WEB_HOSTING_SUFFIXES = [
  '.lovable.app',
  '.vercel.app',
  '.netlify.app',
  '.replit.app',
  '.pages.dev',
  '.web.app',
  '.firebaseapp.com',
  '.herokuapp.com',
  '.fly.dev',
  '.railway.app',
  '.onrender.com',
  '.bolt.new',
  '.v0.dev',
] as const

const BARE_WEB_TLDS = new Set([
  'app',
  'com',
  'io',
  'dev',
  'ai',
  'co',
  'net',
  'org',
  'xyz',
  'site',
  'me',
  'gg',
  'sh',
  'so',
  'to',
  'eu',
  'fr',
  'de',
  'uk',
  'ca',
  'nl',
  'es',
  'it',
  'ch',
  'jp',
  'au',
  'cloud',
  'studio',
  'tech',
  'pro',
  'live',
  'page',
  'run',
  'build',
])

const CLASSIC_WEB_TLDS = new Set([
  'com',
  'io',
  'co',
  'net',
  'org',
  'ai',
  'dev',
  'so',
  'eu',
  'fr',
  'de',
  'uk',
  'ca',
  'nl',
  'es',
  'it',
  'ch',
  'jp',
  'au',
])

const DNS_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/
const ALPHA_TLD_RE = /^[a-z]{2,24}$/

const REVERSE_DOMAIN_ROOTS = new Set([
  'com',
  'org',
  'net',
  'io',
  'ai',
  'co',
  'me',
  'eu',
  'fr',
  'de',
  'uk',
  'ee',
  'ca',
  'nl',
  'es',
  'it',
  'ch',
  'jp',
  'au',
])

const GENERIC_WEB_SUBDOMAINS = new Set(['www', 'app', 'm', 'web', 'beta', 'staging', 'demo', 'portal', 'dev'])
const MAX_WEBSITE_PREVIEW_NAME_LENGTH = 60

/** Strips control characters, double quotes/backticks, and excess code points from untrusted website titles. */
export function sanitizeWebsitePreviewName(raw: unknown): string {
  if (typeof raw !== 'string')
    return ''
  let cleaned = ''
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i)
    cleaned += (code < 0x20 || code === 0x7F) ? ' ' : raw[i]
  }
  const normalized = cleaned
    .replace(/["`\u201C\u201D]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  // Slice by Unicode code points so multi-code-unit characters (such as emojis) are never split into lone surrogates.
  return Array.from(normalized).slice(0, MAX_WEBSITE_PREVIEW_NAME_LENGTH).join('').trim()
}

function toWellFormedString(value: string): string {
  if (typeof (value as { toWellFormed?: () => string }).toWellFormed === 'function')
    return (value as { toWellFormed: () => string }).toWellFormed()
  let result = ''
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code >= 0xD800 && code <= 0xDBFF) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0
      if (next >= 0xDC00 && next <= 0xDFFF) {
        result += value[i] + value[i + 1]
        i++
      }
      else {
        result += '\uFFFD'
      }
    }
    else if (code >= 0xDC00 && code <= 0xDFFF) {
      result += '\uFFFD'
    }
    else {
      result += value[i]
    }
  }
  return result
}

function deriveNameFromWebHostname(hostname: string): string {
  const cleanHost = hostname.toLowerCase().replace(/^www\./, '')
  const matchedSuffix = WEB_HOSTING_SUFFIXES.find(suffix => cleanHost.endsWith(suffix))
  if (matchedSuffix) {
    const prefixLabels = cleanHost.slice(0, -matchedSuffix.length).split('.').filter(Boolean)
    const lead = prefixLabels.length >= 2 && GENERIC_WEB_SUBDOMAINS.has(prefixLabels[0]!)
      ? prefixLabels[1]!
      : (prefixLabels[0] ?? cleanHost)
    return titleCaseRepoName(lead)
  }
  const labels = cleanHost.split('.').filter(Boolean)
  const lead = labels.length >= 3 && GENERIC_WEB_SUBDOMAINS.has(labels[0]!)
    ? labels[1]!
    : (labels[0] ?? cleanHost)
  return titleCaseRepoName(lead)
}

/**
 * Recognizes a live web app URL (`https://myapp.lovable.app`, `myapp.vercel.app`, `myapp.com`)
 * while excluding GitHub repo URLs and reverse-domain bundle IDs (`com.example.myapp`).
 * Query strings and fragments are stripped so secret preview tokens are never persisted or shared.
 */
export function parseWebAppUrl(raw: string): ParsedWebAppUrl | null {
  const trimmed = raw.trim()
  if (!trimmed || /\s/.test(trimmed))
    return null
  if (parseGithubRepository(trimmed))
    return null

  const hasProtocol = /^https?:\/\//i.test(trimmed)
  if (!hasProtocol && (trimmed.startsWith('/') || trimmed.startsWith('.') || trimmed.includes('..')))
    return null

  let parsed: URL
  try {
    parsed = new URL(hasProtocol ? trimmed : `https://${trimmed}`)
  }
  catch {
    return null
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')
    return null
  if (parsed.username || parsed.password)
    return null
  const host = parsed.hostname.toLowerCase()
  if (!host.includes('.') || host.endsWith('.') || host === 'github.com' || host === 'www.github.com')
    return null
  if (host.startsWith('[') || /^\d+(?:\.\d+)+$/.test(host) || host === 'localhost' || host.endsWith('.localhost'))
    return null

  if (!hasProtocol) {
    const labels = host.split('.').filter(Boolean)
    if (labels.length < 2)
      return null
    const isKnownHost = WEB_HOSTING_SUFFIXES.some(suffix => host.endsWith(suffix))
    if (!isKnownHost) {
      const hasPathOrQuery = /[/?#]/.test(trimmed) || Boolean(parsed.port)
      const tld = labels[labels.length - 1]!
      const isAppStyleReverseDomain = (labels[0] === 'app' || labels[0] === 'dev') && !CLASSIC_WEB_TLDS.has(tld)
      if (!hasPathOrQuery && labels.length >= 3 && (REVERSE_DOMAIN_ROOTS.has(labels[0]!) || isAppStyleReverseDomain))
        return null
      if (hasPathOrQuery) {
        // Any valid DNS hostname with a port, path, query, or fragment is unambiguously a web URL.
        if (!labels.every(label => DNS_LABEL_RE.test(label)) || !ALPHA_TLD_RE.test(tld))
          return null
      }
      else if (!BARE_WEB_TLDS.has(tld)) {
        return null
      }
    }
  }

  // Strip query parameters and fragments so preview tokens are never stored or forwarded to AI chats.
  const normalizedUrl = parsed.pathname === '/'
    ? parsed.origin
    : `${parsed.origin}${parsed.pathname}`

  return {
    url: normalizedUrl,
    hostname: host,
    appName: deriveNameFromWebHostname(host),
  }
}

/** Derives a valid reverse-domain `app_id` directly from a plain title and org name (no repo/URL parsing). */
export function deriveAppIdFromPlainName(appName: string, orgFallback = 'capgo'): string {
  const orgSeg = toAppIdSegment(orgFallback, 'capgo')
  const appSeg = toAppIdSegment(appName, 'app')
  const candidate = `com.${orgSeg}.${appSeg}`
  return isValidAppId(candidate) ? candidate : 'com.capgo.app'
}

/**
 * Turns a GitHub repo (`owner/repo` or URL), a live web app URL (`https://myapp.lovable.app`),
 * or a plain app name into a display name and a valid reverse-domain `app_id`.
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
      websiteUrl: null,
    }
  }

  const webApp = parseWebAppUrl(trimmed)
  if (webApp) {
    const orgSeg = toAppIdSegment(orgFallback, 'capgo')
    const appSeg = toAppIdSegment(webApp.appName, 'app')
    const candidate = `com.${orgSeg}.${appSeg}`
    return {
      appName: webApp.appName,
      appId: isValidAppId(candidate) ? candidate : 'com.capgo.app',
      repository: null,
      websiteUrl: webApp.url,
    }
  }

  let safeName = trimmed
  const hasScheme = /^https?:\/\//i.test(trimmed)
  const hasEmbeddedCredentials = !/\s/.test(trimmed) && /^(?:https?:\/\/)?[^\s:@]+:\S*@[^\s@]+$/i.test(trimmed)
  const looksLikeRejectedUrl = hasScheme
    || hasEmbeddedCredentials
    || /^(?:\[[^\]]+\](?::\d+)?|[a-z0-9-]+:\d+|\d+(?:\.\d+){3}(?::\d+)?)(?:[/?#]|$)/i.test(trimmed)
    || (!/\s/.test(trimmed) && /^[^\s/?#]+\.[a-z0-9-]{2,}(?::\d+)?[/?#]/i.test(trimmed))
  if (looksLikeRejectedUrl) {
    // Rejected URL-like input (e.g. localhost, IP/IPv6, single-label host:port, embedded credentials, or partial GitHub URL):
    // never leak query parameters, fragments, or credentials into the app name.
    const withoutCredentials = hasEmbeddedCredentials
      ? trimmed.replace(/^.*@/, '')
      : trimmed
    try {
      const candidateUrl = /^https?:\/\//i.test(withoutCredentials) ? withoutCredentials : `https://${withoutCredentials}`
      const rejectedUrl = new URL(candidateUrl)
      const pathPart = rejectedUrl.pathname.split('/').filter(Boolean).pop()
      const host = rejectedUrl.hostname.toLowerCase()
      const isIpOrLocal = !host.includes('.') || host.startsWith('[') || host === 'localhost' || host.endsWith('.localhost') || /^\d+(?:\.\d+)+$/.test(host)
      safeName = pathPart
        ? titleCaseRepoName(pathPart)
        : (isIpOrLocal ? 'My App' : deriveNameFromWebHostname(host))
    }
    catch {
      safeName = withoutCredentials.split(/[?#]/, 1)[0]!.replace(/^https?:\/\//i, '') || 'My App'
    }
  }

  const orgSeg = toAppIdSegment(orgFallback, 'capgo')
  const appSeg = toAppIdSegment(safeName, 'app')
  const candidate = `com.${orgSeg}.${appSeg}`
  return {
    appName: safeName,
    appId: isValidAppId(candidate) ? candidate : 'com.capgo.app',
    repository: null,
    websiteUrl: null,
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
    websiteUrl: readString(obj, 'mobile_path_website_url'),
    githubSkipped: obj.mobile_path_github_skipped === true,
    completedAt: readString(obj, 'mobile_path_completed_at'),
    mcpConnectedAt: readString(obj, 'mobile_mcp_connected_at'),
    mcpConnectedOrgId: readString(obj, 'mobile_mcp_connected_org_id'),
  }
}

/** Checks whether hosted MCP connection evidence belongs to the active mobile setup organization. */
export function isMobileMcpConnectedForOrg(onboarding: unknown, orgId: string | null | undefined): boolean {
  const state = readMobileOnboardingState(onboarding)
  if (!state.mcpConnectedAt)
    return false
  if (!orgId)
    return !state.mcpConnectedOrgId
  return state.mcpConnectedOrgId === orgId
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
  if ('websiteUrl' in patch)
    next.mobile_path_website_url = patch.websiteUrl
  if ('githubSkipped' in patch)
    next.mobile_path_github_skipped = patch.githubSkipped
  if ('completedAt' in patch)
    next.mobile_path_completed_at = patch.completedAt
  if ('mcpConnectedAt' in patch)
    next.mobile_mcp_connected_at = patch.mcpConnectedAt
  if ('mcpConnectedOrgId' in patch)
    next.mobile_mcp_connected_org_id = patch.mcpConnectedOrgId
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

function resolvePublicConsoleOrigin(origin: string, fallback = 'https://console.capgo.app'): string {
  const cleanOrigin = origin.trim().replace(/\/+$/, '')
  if (!cleanOrigin || !/^https?:\/\//i.test(cleanOrigin))
    return fallback
  return cleanOrigin
}

export function buildDesktopHandoffUrl(origin: string): string {
  return `${resolvePublicConsoleOrigin(origin)}/onboarding/app`
}

/**
 * Magic links append `#access_token=...&refresh_token=...` to `redirect_to`.
 * Landing on `/login?to=%2Fonboarding%2Fapp` lets `login.vue` consume the hash tokens
 * without the auth guard bouncing them into a query string, then redirects to `/onboarding/app`.
 */
export function buildDesktopMagicLinkRedirectUrl(origin: string): string {
  return `${resolvePublicConsoleOrigin(origin)}/login?to=%2Fonboarding%2Fapp`
}

export function buildAiChatLaunchUrls(prompt: string): { chatgpt: string, claude: string } {
  const encoded = encodeURIComponent(toWellFormedString(prompt))
  return {
    chatgpt: `https://chatgpt.com/?q=${encoded}`,
    claude: `https://claude.ai/new?q=${encoded}`,
  }
}

export function buildMobileVibePrompt(options: {
  appId: string
  appName?: string | null
  organizationName?: string | null
  repository?: string | null
  websiteUrl?: string | null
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

  const websitePart = options.websiteUrl?.trim() ? ` at ${options.websiteUrl.trim()}` : ''
  const repositoryPart = options.repository ? ` ${options.repository}` : ''
  return `Use the Capgo MCP to turn my web app${websitePart} into a native mobile app and install it on my phone using Capgo app ${appLabel}${orgPart}. Guide me to connect my GitHub repository${repositoryPart} to Capgo code sync if it is not connected yet, then start a cloud terminal with capgo_start_terminal, pull the repository with capgo_terminal_git_pull, set up Capacitor and signing (capgo_setup_ios_signing or capgo_setup_android_signing), build it, and give me the direct phone install link with capgo_get_build_install_link.`
}
