import type { Json } from '~/types/database.types'
import { parseUserOnboardingProgress } from '~/utils/userOnboardingProgress'

/**
 * How a self-signup user chose to finish onboarding.
 *
 * - `ai`: the console creates the organization (with the plan picked in the UI) and hands
 *   the rest (app, channel, updater plugin, first upload) to the user's coding agent
 *   through Capgo MCP.
 * - `invite`: the console creates the organization (goal and plan picked in the UI) and the
 *   user invites a technical teammate as admin to finish the setup.
 * - `manual`: the existing browser wizard (intent → app → organization → setup).
 *
 * Stored in `users.onboarding.setup_mode`. The key is not one of the wizard progress fields,
 * so `mergeUserOnboardingProgress` keeps it when the manual wizard saves its progress.
 */
export const ONBOARDING_SETUP_MODES = ['ai', 'invite', 'manual'] as const
export type OnboardingSetupMode = typeof ONBOARDING_SETUP_MODES[number]

export const AI_ONBOARDING_PATH = '/onboarding/ai'

function asObject(value: Json | unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

export function readOnboardingSetupMode(onboarding: Json | unknown): OnboardingSetupMode | null {
  const mode = asObject(onboarding).setup_mode
  return (ONBOARDING_SETUP_MODES as readonly unknown[]).includes(mode) ? mode as OnboardingSetupMode : null
}

export function withOnboardingSetupMode(onboarding: Json, mode: OnboardingSetupMode): Json {
  return { ...asObject(onboarding), setup_mode: mode } as Json
}

/**
 * Which first screen `/onboarding/app` shows.
 * "Create new organization" always offers the choice again: it is a fresh setup.
 * A first-time user already inside the manual wizard (saved progress or a resume link)
 * keeps the manual flow, so nobody loses typed answers.
 */
export function initialOnboardingSetupScreen(options: {
  onboarding: Json | unknown
  newOrganization: boolean
  resuming: boolean
}): 'choice' | OnboardingSetupMode {
  if (options.resuming)
    return 'manual'
  if (options.newOrganization)
    return 'choice'
  const saved = readOnboardingSetupMode(options.onboarding)
  if (saved)
    return saved
  if (parseUserOnboardingProgress(options.onboarding))
    return 'manual'
  return 'choice'
}

/**
 * New users who picked AI setup and have an organization but no app yet go back to the
 * prompt page, unless they chose to look around the dashboard first.
 */
export function shouldRedirectToAiOnboarding(options: {
  onboarding: Json | unknown
  appCount: number
  organizationCount: number
  path: string
  canExploreDashboard: boolean
}) {
  if (readOnboardingSetupMode(options.onboarding) !== 'ai')
    return false
  if (options.organizationCount !== 1 || options.appCount !== 0 || options.canExploreDashboard)
    return false
  // Account, organization and billing settings stay reachable; so does the manual wizard,
  // and the native More page (help and log out; its links keep their own guards).
  return options.path !== AI_ONBOARDING_PATH && options.path !== '/app/new' && options.path !== '/more' && options.path !== '/apikeys' && !options.path.startsWith('/settings')
}

const PRIVATE_RELAY_EMAIL_DOMAINS = new Set([
  'privaterelay.appleid.com',
  'duck.com',
  'relay.firefox.com',
  'mozmail.com',
  'simplelogin.co',
  'simplelogin.com',
  'simplelogin.io',
  'anonaddy.me',
  'addy.io',
  'passmail.net',
  'passinbox.com',
  'aleeas.com',
])

const FREE_EMAIL_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'yahoo.fr',
  'yahoo.co.uk',
  'outlook.com',
  'hotmail.com',
  'hotmail.fr',
  'hotmail.co.uk',
  'live.com',
  'msn.com',
  'aol.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'proton.me',
  'protonmail.com',
  'pm.me',
  'mail.com',
  'mail.ru',
  'zoho.com',
  'hey.com',
  'qq.com',
  '163.com',
  '126.com',
  'foxmail.com',
  'gmx.com',
  'gmx.de',
  'gmx.net',
  'web.de',
  'yandex.ru',
  'yandex.com',
  'fastmail.com',
  'tutanota.com',
  'tuta.com',
  'orange.fr',
  'wanadoo.fr',
  'free.fr',
  'laposte.net',
  'sfr.fr',
  'comcast.net',
  'cox.net',
  'verizon.net',
  'att.net',
  't-online.de',
  'btinternet.com',
  'sky.com',
  'libero.it',
  'seznam.cz',
  'naver.com',
  'daum.net',
  'ymail.com',
  'rocketmail.com',
])

const FREE_EMAIL_PROVIDER_STEMS = new Set([
  'aol',
  'fastmail',
  'gmail',
  'gmx',
  'googlemail',
  'hotmail',
  'icloud',
  'live',
  'mail',
  'msn',
  'outlook',
  'proton',
  'protonmail',
  'rocketmail',
  'tuta',
  'tutanota',
  'yahoo',
  'yandex',
  'ymail',
  'zoho',
])

const GENERIC_EMAIL_SUBDOMAINS = new Set([
  'app',
  'corp',
  'dev',
  'email',
  'eu',
  'mail',
  'mx',
  'smtp',
  'staging',
  'us',
  'www',
])

const ROLE_EMAIL_LOCAL_PARTS = new Set([
  'admin',
  'app',
  'billing',
  'contact',
  'demo',
  'dev',
  'donotreply',
  'hello',
  'help',
  'hey',
  'hi',
  'info',
  'mail',
  'noreply',
  'office',
  'postmaster',
  'root',
  'sales',
  'support',
  'team',
  'test',
  'user',
  'webmaster',
])

function extractNormalizedEmailParts(email: string | null | undefined): { local: string, domain: string } | null {
  const normalized = email?.trim().toLowerCase() ?? ''
  const atIndex = normalized.lastIndexOf('@')
  if (atIndex <= 0 || atIndex === normalized.length - 1)
    return null
  return {
    local: normalized.slice(0, atIndex),
    domain: normalized.slice(atIndex + 1),
  }
}

const SECOND_LEVEL_CCTLD_LABELS = new Set(['ac', 'co', 'com', 'edu', 'gov', 'ne', 'net', 'or', 'org'])

function isPrivateRelayEmailDomain(domain: string): boolean {
  for (const relayDomain of PRIVATE_RELAY_EMAIL_DOMAINS) {
    if (domain === relayDomain || domain.endsWith(`.${relayDomain}`))
      return true
  }
  return false
}

function isFreeOrConsumerEmailDomain(domain: string): boolean {
  if (FREE_EMAIL_DOMAINS.has(domain))
    return true
  const labels = domain.split('.').filter(Boolean)
  if (labels.length < 2)
    return true
  const firstLabel = labels[0]
  if (!FREE_EMAIL_PROVIDER_STEMS.has(firstLabel))
    return false
  // Treat regional consumer domains (e.g. yahoo.fr, hotmail.co.uk, mail.ru) as personal,
  // without misclassifying work subdomains like mail.acme.com.
  if (labels.length === 2)
    return true
  return labels.length === 3 && SECOND_LEVEL_CCTLD_LABELS.has(labels[1]) && labels[2].length === 2
}

function organizationNameFromWorkEmailDomain(domain: string): string {
  if (!domain || isPrivateRelayEmailDomain(domain) || isFreeOrConsumerEmailDomain(domain))
    return ''
  const labels = domain.split('.').filter(Boolean)
  if (labels.length < 2)
    return ''
  // Skip leading generic host labels (e.g. mail.acme.com -> acme, mail.acme.co.uk -> acme)
  // while accounting for two-part ccTLD suffixes (e.g. app.com.au -> app, not com).
  const hasTwoPartSuffix = labels.length >= 3
    && SECOND_LEVEL_CCTLD_LABELS.has(labels[labels.length - 2])
    && labels[labels.length - 1].length === 2
  const suffixLength = hasTwoPartSuffix ? 2 : 1
  let labelIndex = 0
  while (labelIndex < labels.length - suffixLength - 1 && GENERIC_EMAIL_SUBDOMAINS.has(labels[labelIndex]))
    labelIndex++
  const rawStem = labels[labelIndex] ?? ''
  if (FREE_EMAIL_PROVIDER_STEMS.has(rawStem))
    return ''
  const stem = rawStem.replace(/[-_]+/g, ' ').trim()
  if (stem.length < 3)
    return ''
  return stem.replace(/\b\w/g, ch => ch.toUpperCase()).slice(0, 80)
}

function organizationNameSeedFromEmailLocal(local: string): string {
  const baseLocal = local.split('+')[0] ?? ''
  const compactLocal = baseLocal.replace(/[._-]+/g, '')
  if (ROLE_EMAIL_LOCAL_PARTS.has(compactLocal))
    return ''
  const segment = baseLocal.split(/[._-]/).find(part => part.trim().length > 0)?.trim() ?? ''
  if (!/^[a-z]{2,24}$/i.test(segment))
    return ''
  const lower = segment.toLowerCase()
  if (ROLE_EMAIL_LOCAL_PARTS.has(lower))
    return ''
  return lower.charAt(0).toUpperCase() + lower.slice(1)
}

/** Default organization name, so AI setup needs no typing. Must be at least 3 characters. */
export function defaultAiOrganizationName(
  firstName: string | null | undefined,
  fallback: string,
  template: (name: string) => string,
  email?: string | null,
) {
  const name = firstName?.replace(/\s+/g, ' ').trim()
  if (name) {
    const candidate = template(name)
    return candidate.length >= 3 ? candidate : fallback
  }
  const parts = extractNormalizedEmailParts(email)
  if (!parts || isPrivateRelayEmailDomain(parts.domain))
    return fallback
  const workDomainName = organizationNameFromWorkEmailDomain(parts.domain)
  if (workDomainName.length >= 3)
    return workDomainName
  const emailSeed = organizationNameSeedFromEmailLocal(parts.local)
  const candidate = emailSeed ? template(emailSeed) : fallback
  return candidate.length >= 3 ? candidate : fallback
}

/** Live AI agent progress written by `/private/events` when the agent's CLI or MCP reaches Capgo. */
export function readAiAgentProgress(onboarding: Json | unknown) {
  const value = asObject(onboarding)
  const mcpConnected = typeof value.ai_mcp_connected_at === 'string'
  return {
    agentConnected: mcpConnected || typeof value.ai_agent_connected_at === 'string',
    mcpConnected,
  }
}

/**
 * What the user wants first on the AI path. Saved as the usual onboarding intent before the
 * agent registers the app, so the app gets the matching Getting started checklist.
 * `unsure` lets the agent inspect the project and recommend one.
 */
export const AI_ONBOARDING_GOALS = ['ota', 'builder', 'both', 'unsure'] as const
export type AiOnboardingGoal = typeof AI_ONBOARDING_GOALS[number]

export function aiGoalToIntent(goal: AiOnboardingGoal): 'ota' | 'builder' | 'both' | 'exploring' {
  return goal === 'unsure' ? 'exploring' : goal
}

/** Analytics `intent` property, with the saved value; empty until a goal is chosen. */
export function aiIntentEventProperties(goal: AiOnboardingGoal | null): { intent?: ReturnType<typeof aiGoalToIntent> } {
  return goal ? { intent: aiGoalToIntent(goal) } : {}
}

export function readAiOnboardingGoal(onboarding: Json | unknown): AiOnboardingGoal | null {
  const intent = asObject(onboarding).intent
  if (intent === 'ota' || intent === 'builder' || intent === 'both')
    return intent
  return intent === 'exploring' ? 'unsure' : null
}

export function withOnboardingFields(onboarding: Json, fields: Record<string, Json>): Json {
  return { ...asObject(onboarding), ...fields } as Json
}

/**
 * Drops the agent markers of an earlier AI setup, so a new organization's prompt page starts
 * from "waiting for your agent". Keys are removed, not nulled: the backend marker only writes
 * when the key is absent.
 */
export function withoutAiAgentProgress(onboarding: Json): Json {
  const { ai_agent_connected_at: _agent, ai_mcp_connected_at: _mcp, ...rest } = asObject(onboarding)
  return rest as Json
}

/**
 * Starts tracking the agent for one organization: clears earlier markers and records the
 * organization, so the backend only counts events sent with that organization's prompt key.
 */
export function withAiSetupOrganization(onboarding: Json, orgId: string): Json {
  return { ...asObject(withoutAiAgentProgress(onboarding)), ai_setup_org_id: orgId } as Json
}

/** Page the AI path opens after creating an organization; `org` pins the new one. */
export function aiOnboardingPathFor(orgId: string) {
  return `${AI_ONBOARDING_PATH}?org=${encodeURIComponent(orgId)}`
}

/**
 * How Getting started shows its task list:
 * - AI setup: open, so the user watches the agent tick tasks off.
 * - Manual setup (new signups): hidden, one next step at a time without counts.
 * - Teammate invite: unchanged (the invited teammate sees every step).
 * - Accounts from before the setup choice: unchanged (every step shown, user can hide the list).
 */
export type ChecklistTaskListMode = 'default' | 'hidden' | 'open'

export function checklistTaskListMode(onboarding: Json | unknown): ChecklistTaskListMode {
  const mode = readOnboardingSetupMode(onboarding)
  if (mode === 'ai')
    return 'open'
  return mode === 'manual' ? 'hidden' : 'default'
}

/**
 * Whether the task list starts expanded. Below the `lg` breakpoint the list stacks
 * above the current task, so the default list starts collapsed there: the user reads
 * the task to do first and can still open every step. AI setup keeps it open.
 */
export function initialChecklistOpen(mode: ChecklistTaskListMode, wideScreen: boolean): boolean {
  if (mode === 'hidden')
    return false
  return mode === 'open' || wideScreen
}

/**
 * Whether the user last chose their AI agent or the manual way for a setup task (the
 * onboarding choice, add app, bundle upload, channel creation, native build). Every choice
 * proposes the AI agent first unless the user last picked the manual way.
 *
 * Stored in `users.onboarding.setup_method`. Without it, the onboarding setup mode decides.
 */
export type SetupMethod = 'ai' | 'manual'

export function readSetupMethod(onboarding: Json | unknown): SetupMethod {
  const method = asObject(onboarding).setup_method
  if (method === 'ai' || method === 'manual')
    return method
  return readOnboardingSetupMode(onboarding) === 'manual' ? 'manual' : 'ai'
}

export function withSetupMethod(onboarding: Json, method: SetupMethod): Json {
  return { ...asObject(onboarding), setup_method: method } as Json
}

/** Builder intents get the Builder setup command; every other intent gets live update `init`. */
export function manualSetupUsesBuilder(onboarding: Json | unknown) {
  const intent = asObject(onboarding).intent
  return intent === 'builder' || intent === 'publish'
}

export function buildInitCliCommand(apiKey: string, apiHostArgs = '', platform?: 'ios' | 'android') {
  const platformArg = platform ? ` --platform ${platform}` : ''
  return `npx @capgo/cli@latest build init -a ${apiKey}${platformArg}${apiHostArgs}`
}

export function buildRequestCliCommand(appId: string, platform: 'ios' | 'android', apiHostArgs = '') {
  return `npx @capgo/cli@latest build request ${appId} --platform ${platform}${apiHostArgs}`
}

export function buildLoginCliCommand(apiHostArgs = '') {
  return `npx @capgo/cli@latest login${apiHostArgs}`
}

/**
 * The single CLI command shown first on the manual setup, so users leaving the AI path
 * still run one command in their project. Same commands as the setup step of the wizard:
 * Builder setup for native builds, live update `init` otherwise.
 */
export function manualSetupCliCommand(onboarding: Json | unknown, apiKey: string, apiHostArgs = '') {
  return manualSetupUsesBuilder(onboarding)
    ? buildInitCliCommand(apiKey, apiHostArgs)
    : `npx @capgo/cli@latest i ${apiKey}${apiHostArgs}`
}
