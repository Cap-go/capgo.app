// Retrigger CLI release so 8.41.2 publishes after the npm-stage CI fix.
import type { InstallCommand, PackageManagerRunner, PackageManagerType } from '@capgo/find-package-manager'
import type {
  SemVer,
} from '@std/semver'
import type { Buffer } from 'node:buffer'
import type { CurrentBundleResponse } from './api/channels'
import type { UploadSpinner } from './bundle/reporter'
import type { CapacitorConfig, ExtConfigPairs } from './config'
import type { Compatibility, CompatibilityDetails, IncompatibilityReason, NativePackage } from './schemas/common'
import type { Organization } from './types/api'
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir, platform as osPlatform } from 'node:os'
import path, { dirname, join, relative, resolve } from 'node:path'
import { cwd, env, stdin, stdout, versions } from 'node:process'
import { findInstallCommand, findPackageManagerRunner, findPackageManagerType } from '@capgo/find-package-manager'
import { log as clackLog, confirm as confirmC, isCancel, select, spinner as spinnerC } from '@clack/prompts'
import { canParse, format, lessThan, parse, parseRange, rangeIntersects } from '@std/semver'
import { isCI } from 'ci-info'
import open from 'open'
// Native fetch is available in Node.js >= 18
import * as tus from 'tus-js-client'
import { runPackageRunner, waitForCommandResult } from './init/command-execution'
import { buildCliRequestHeaders, validateCliRequestHeaderValue } from './analytics/cli-headers'
import { getGlobalAnalyticsProps } from './analytics/global-props'
import { createTimedFetch, isApiInstrumentationEnabled } from './analytics/api-perf'
import { readCapgoCliApiErrorPayload } from './api/capgo-http-error-payload'
import { fetchChannelCompatibilityContext } from './api/channels'
import { CapgoApiHttpError } from './api/http-error'
import { fetchBundleVersionRow } from './api/versions'
import { invokeCapgoCliApiResultWithRetry } from './shared/retryable-capgo-api-error'
import { zipFolderParallel } from './shared/parallel-zip'
import { assertMinCliVersion } from './api/min-cli-version'
import { sendCliEvent } from './app/debug'
import { getActiveUploadReporter } from './bundle/reporter'
import { findMonorepoRoot, findNXMonorepoRoot, isMonorepo, isNXMonorepo } from './capacitor-cli'
import { getChecksum } from './checksum'
import { loadConfig, loadConfigForWrite, writeConfig } from './config'
import { setupDebug, setupError } from './onboarding/setup-diagnostics'
import {
  calculateNativeFingerprint,
  hasSameNativeCode,
  NATIVE_FINGERPRINT_IGNORED_ROOT_ENTRIES,
  NATIVE_FINGERPRINT_WEB_FILE_REGEX,
} from './native-fingerprint'
import { IOS_SYNC_VALIDATION_FAILED_MESSAGE, isTruthyEnvValue } from './posthog'
import { getCliLoginCommand } from './runner-command'
import { nativePackageSchema } from './schemas/common'
import { safeParseSchema } from './schemas/schema_validation'
import { CliUserError } from './shared/cli-user-error'
import { trimTrailingSlashes } from './shared/trim-trailing-slashes'
import { redactSecrets } from './support/redact'
import { formatApiErrorForCli, parseSecurityPolicyError } from './utils/security_policy_errors'

export { trimTrailingSlashes }

function reportUploadContext(level: 'error' | 'info' | 'success' | 'warn', message: string) {
  const reporter = getActiveUploadReporter()
  if (reporter)
    reporter[level](message)
  else
    clackLog[level](message)
}

const log = {
  error: (message: string) => reportUploadContext('error', message),
  info: (message: string) => reportUploadContext('info', message),
  success: (message: string) => reportUploadContext('success', message),
  warn: (message: string) => reportUploadContext('warn', message),
}

export const baseKey = '.capgo_key'
export const baseKeyV2 = '.capgo_key_v2'
export const baseKeyPub = `${baseKey}.pub`
export const baseKeyPubV2 = `${baseKeyV2}.pub`
export const defaultHost = 'https://capgo.app'
export const defaultFileHost = 'https://files.capgo.app'
export const defaultApiHost = 'https://api.capgo.app'
export const defaultHostWeb = 'https://console.capgo.app'

/** Build a console web-app URL (settings, builds, connect, etc.). */
export function consoleWebUrl(path = ''): string {
  if (!path)
    return defaultHostWeb
  return `${defaultHostWeb}${path.startsWith('/') ? path : `/${path}`}`
}
export const UPLOAD_TIMEOUT = 120000
export const ALERT_UPLOAD_SIZE_BYTES = 1024 * 1024 * 20 // 20MB
export const MAX_UPLOAD_LENGTH_BYTES = 1024 * 1024 * 1024 // 1GB
export const MAX_CHUNK_SIZE_BYTES = 1024 * 1024 * 99 // 99MB
export const TUS_UPLOAD_RETRY_DELAYS = [0, 1000, 3000, 5000, 10000]
// Keep in sync with client/functions/_backend/private/set_manifest.ts
export const MAX_MANIFEST_ENTRIES = 10_000

/** User-facing error when a delta/manifest upload exceeds MAX_MANIFEST_ENTRIES. */
export function deltaManifestTooLargeMessage(fileCount: number): string {
  const max = MAX_MANIFEST_ENTRIES.toLocaleString('en-US')
  const count = fileCount.toLocaleString('en-US')
  return [
    `Delta updates cannot upload this bundle: it has ${count} files, and Capgo allows at most ${max} files per delta (manifest) upload.`,
    'Delta mode tracks and uploads each file individually so devices can download only what changed. Very large file counts are not supported on that path.',
    'What you can do:',
    `1. Upload a full zip instead: npx @capgo/cli@latest bundle upload --no-delta`,
    '2. Or reduce files in your web build output (remove unused assets, avoid copying large trees into dist).',
    'See https://capgo.app/docs/faq/#are-there-delta-update-file-path-limitations',
  ].join('\n')
}

/**
 * Stable `name` for the error thrown when the standard (non-TUS) upload hits its
 * wall-clock timeout. Kept typed and constant so error tracking groups every
 * occurrence into a single issue instead of one duplicate per CLI version.
 */
export const UPLOAD_TIMEOUT_ERROR_NAME = 'BundleUploadTimeoutError'

/** User-facing error when the standard HTTP PUT upload exceeds its wall-clock timeout. */
export function uploadTimeoutMessage(timeoutMs: number): string {
  const seconds = Math.round(timeoutMs / 1000)
  return [
    `Bundle upload timed out after ${seconds}s.`,
    `The standard upload has to finish the whole transfer within this window and does not retry, so a large bundle or a slow connection can trip it.`,
    `What you can do:`,
    `1. Retry with the resumable upload, which uploads in chunks and retries automatically: npx @capgo/cli@latest bundle upload --tus`,
    `2. Or raise the limit for the standard upload: npx @capgo/cli@latest bundle upload --timeout <milliseconds>`,
  ].join('\n')
}

export const PACKNAME = 'package.json'

/** Stable PostHog fingerprint for incomplete Capgo server config before the API client is created. */

export type ArrayElement<ArrayType extends readonly unknown[]>
  = ArrayType extends readonly (infer ElementType)[] ? ElementType : never
export type { Organization }

export const regexSemver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-z-][0-9a-z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-z-][0-9a-z-]*))*))?(?:\+([0-9a-z-]+(?:\.[0-9a-z-]+)*))?$/i

/**
 * Format an error for display. If it's a security policy error,
 * returns a human-readable message with actionable steps.
 */
export function formatError(error: any): string {
  if (!error)
    return 'Unknown error'

  // Check if this is a security policy error first
  const parsed = parseSecurityPolicyError(error)
  if (parsed.isSecurityPolicyError) {
    return formatApiErrorForCli(error)
  }

  const asError = error as {
    message?: string
    stack?: string
    cause?: { message?: string, name?: string }
    code?: string | number
    status?: number
    statusCode?: number
    details?: string
    hint?: string
    error?: string | { message?: string }
  }

  if (typeof error === 'string')
    return error

  if (error instanceof Error) {
    const reason = asError.message || asError.cause?.message || asError.stack || error.name
    const causeName = asError.cause?.name
    const reasonLower = reason.toLowerCase()
    if (reasonLower.includes('fetch failed') || reasonLower.includes('failed to fetch') || reasonLower.includes('connect timeout')
      || reasonLower.includes('network') || causeName?.startsWith('UND_ERR')) {
      return `Network error: ${reason}${asError.code ? ` (code ${asError.code})` : ''}. Check your network connection and API endpoint availability.`
    }

    const status = asError.status || asError.statusCode
    const details = [reason, asError.code ? `Code: ${asError.code}` : undefined, status ? `Status: ${status}` : undefined]
      .filter(Boolean)
      .join(' | ')
    return details || error.name
  }

  if (asError.message) {
    const details = [asError.message, asError.code ? `Code: ${asError.code}` : undefined, asError.status || asError.statusCode ? `Status: ${asError.status || asError.statusCode}` : undefined]
      .filter(Boolean)
      .join(' | ')
    const normalized = asError.message.toLowerCase()
    if (normalized.includes('fetch failed') || normalized.includes('failed to fetch') || asError.error === 'Failed to fetch') {
      return `Network error: ${details}. Check your network connection and API endpoint availability.`
    }
    if (asError.details || asError.hint || asError.error)
      return `${details}${details ? ' | ' : ''}${asError.error ? (typeof asError.error === 'string' ? asError.error : asError.error.message ?? '') : ''}${asError.details ? `Details: ${asError.details}` : ''}${asError.hint ? `Hint: ${asError.hint}` : ''}`.trim()
    return details
  }

  if (typeof asError.error === 'string' && asError.error.length > 0)
    return asError.error
  if (asError.error && typeof asError.error === 'object' && typeof asError.error.message === 'string' && asError.error.message.length > 0)
    return asError.error.message

  // Format arbitrary non-Error values without pulling in prettyjson
  return `\n${formatPlainObject(error)}`
}

function formatPlainObject(value: unknown, indent = 0, seen = new WeakSet<object>()): string {
  const pad = ' '.repeat(indent)
  if (value === null || value === undefined || typeof value !== 'object')
    return String(value)
  if (value instanceof Date)
    return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString()
  if (seen.has(value))
    return '[Circular]'
  seen.add(value)
  try {
    const childIndent = indent + 2
    const childPad = ' '.repeat(childIndent)
    if (Array.isArray(value)) {
      if (value.length === 0)
        return '[]'
      return value.map((item) => {
        const formatted = formatPlainObject(item, childIndent, seen)
        const firstLine = formatted.startsWith(childPad) ? formatted.slice(childIndent) : formatted
        return `${pad}- ${firstLine}`
      }).join('\n')
    }
    const entries: Array<[string, unknown]> = value instanceof Error
      ? [
          ['name', value.name],
          ['message', value.message],
          ...('cause' in value && value.cause !== undefined ? [['cause', value.cause] as [string, unknown]] : []),
          ...('errors' in value && Array.isArray(value.errors) ? [['errors', value.errors] as [string, unknown]] : []),
          ...Object.entries(value).filter(([key]) => key !== 'name' && key !== 'message' && key !== 'cause' && key !== 'errors'),
        ]
      : Object.entries(value as Record<string, unknown>)
    if (entries.length === 0)
      return '{}'
    return entries
      .map(([key, entryValue]) => {
        if (entryValue !== null && typeof entryValue === 'object') {
          const nested = formatPlainObject(entryValue, childIndent, seen)
          return !nested.includes('\n') && (nested === '[]' || nested === '{}' || nested === '[Circular]' || entryValue instanceof Date)
            ? `${pad}${key}: ${nested}`
            : `${pad}${key}:\n${nested}`
        }
        return `${pad}${key}: ${String(entryValue)}`
      })
      .join('\n')
  }
  finally {
    seen.delete(value)
  }
}

const MAX_VERBOSE_ERROR_NODES = 12
const MAX_VERBOSE_ERROR_MESSAGE_LENGTH = 2_000

interface VerboseErrorLike {
  name?: unknown
  message?: unknown
  code?: unknown
  errno?: unknown
  syscall?: unknown
  address?: unknown
  port?: unknown
  cause?: unknown
  causingError?: unknown
  errors?: unknown
}

function verboseErrorField(value: unknown): string | undefined {
  if (typeof value !== 'string' && typeof value !== 'number')
    return undefined
  return redactSecrets(String(value)).slice(0, MAX_VERBOSE_ERROR_MESSAGE_LENGTH)
}

function describeVerboseError(error: unknown): string {
  if (typeof error === 'string')
    return redactSecrets(error).slice(0, MAX_VERBOSE_ERROR_MESSAGE_LENGTH)

  if (!error || typeof error !== 'object')
    return String(error)

  const errorLike = error as VerboseErrorLike
  const name = verboseErrorField(errorLike.name)
  const message = verboseErrorField(errorLike.message)
  const description = name && message
    ? `${name}: ${message}`
    : message || name || Object.prototype.toString.call(error)
  const metadata = [
    ['code', errorLike.code],
    ['errno', errorLike.errno],
    ['syscall', errorLike.syscall],
    ['address', errorLike.address],
    ['port', errorLike.port],
  ]
    .map(([key, value]) => {
      const rendered = verboseErrorField(value)
      return rendered ? `${key}=${rendered}` : undefined
    })
    .filter(Boolean)

  return `${description}${metadata.length > 0 ? ` (${metadata.join(', ')})` : ''}`
}

/**
 * Render the safe, diagnostic part of an error chain for --verbose output.
 *
 * tus-js-client stores its underlying transport error in `causingError`, while
 * native fetch/Undici uses `cause`. Only known diagnostic fields are included;
 * request objects and headers are deliberately ignored, then the result passes
 * through the CLI's secret redactor as a final safeguard.
 */
export function formatVerboseError(error: unknown): string {
  const lines: string[] = []
  const seen = new Set<object>()
  let visitedNodes = 0

  const visit = (current: unknown, label: string, depth: number) => {
    if (visitedNodes >= MAX_VERBOSE_ERROR_NODES)
      return

    if (current && typeof current === 'object') {
      if (seen.has(current))
        return
      seen.add(current)
    }

    visitedNodes++
    const indent = '  '.repeat(depth)
    lines.push(`${indent}${label}${describeVerboseError(current)}`)

    if (!current || typeof current !== 'object')
      return

    const errorLike = current as VerboseErrorLike
    const causes = [errorLike.causingError, errorLike.cause]
      .filter((cause, index, all) => cause !== undefined && cause !== null && all.indexOf(cause) === index)
    for (const cause of causes)
      visit(cause, 'Caused by: ', depth + 1)

    if (Array.isArray(errorLike.errors)) {
      errorLike.errors.forEach((nestedError, index) => {
        visit(nestedError, `Contained error ${index + 1}: `, depth + 1)
      })
    }
  }

  visit(error, '', 0)
  return redactSecrets(lines.join('\n'))
}

type TagKey = Lowercase<string>
/** Tag Type */
type Tags = Record<TagKey, string | number | boolean>
/**
 * Options for publishing analytics events
 */
interface TrackOptions {
  /**
   * Channel name
   * example: "waitlist"
   */
  channel: string
  /**
   * Event name
   * example: "User Joined"
   */
  event: string
  /**
   * Event description
   * example: "joe@example.com joined waitlist"
   */
  description?: string
  /**
   * User ID
   * example: "user-123"
   */
  user_id?: string
  /**
   * Organization ID for actor-scoped tracking.
   */
  org_id?: string
  /**
   * Tracking payload contract version.
   */
  tracking_version?: number
  /**
   * Event tags
   * example: { username: "mattie" }
   */
  tags?: Tags
  /**
   * Event timestamp
   */
  timestamp?: number | Date
}

export function wait(ms: number) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

interface PromptInteractivityOptions {
  silent?: boolean
  stdinIsTTY?: boolean
  stdoutIsTTY?: boolean
  ci?: boolean
}

export function canPromptInteractively({
  silent = false,
  stdinIsTTY = !!stdin.isTTY,
  stdoutIsTTY = !!stdout.isTTY,
  ci = isCI,
}: PromptInteractivityOptions = {}) {
  return !silent && stdinIsTTY && stdoutIsTTY && !ci
}

interface CanOpenExternalUrlOptions {
  ci?: boolean
  stdinIsTTY?: boolean
  stdoutIsTTY?: boolean
  display?: string | undefined
  platform?: NodeJS.Platform
}

/** Whether the CLI may spawn a desktop browser for upgrade/docs links. */
export function canOpenExternalUrl(options: CanOpenExternalUrlOptions = {}) {
  const ci = options.ci ?? isCI
  const stdinIsTTY = options.stdinIsTTY ?? !!stdin.isTTY
  const stdoutIsTTY = options.stdoutIsTTY ?? !!stdout.isTTY
  const platform = options.platform ?? osPlatform()
  const display = 'display' in options ? options.display : env.DISPLAY
  if (ci || !stdinIsTTY || !stdoutIsTTY)
    return false
  if (platform === 'linux' && !display)
    return false
  return true
}

/** Best-effort browser open; skipped in CI/headless and when xdg-open is missing. */
export async function openExternalUrl(url: string): Promise<void> {
  if (!canOpenExternalUrl())
    return
  try {
    await open(url)
  }
  catch (error: unknown) {
    const code = (error as { code?: string })?.code
    if (code === 'ENOENT')
      return
  }
}

export function projectIsMonorepo(dir: string) {
  return isMonorepo(dir) || isNXMonorepo(dir)
}

export function findRoot(dir: string) {
  if (isMonorepo(dir)) {
    return findMonorepoRoot(dir)
  }
  else if (isNXMonorepo(dir)) {
    return findNXMonorepoRoot(dir)
  }
  return dir
}

export function findProjectRoot(dir: string = cwd()): string {
  return getNearestPackageDir(resolve(dir)) ?? findRoot(dir)
}

// do not expose this function this prevent missuses
function readPackageJson(f: string = findProjectRoot(), file: string | undefined = undefined) {
  const fileSplit = file?.split(',')[0]
  const packageJsonPath = fileSplit ?? join(f, PACKNAME)
  if (!existsSync(packageJsonPath)) {
    // When the user passed an explicit path we keep it simple; otherwise the
    // default path means the command is running outside a project directory,
    // so point them at how to fix it (mirrors getAllPackagesDependencies).
    const message = fileSplit
      ? `Package.json at ${packageJsonPath} does not exist`
      : `No package.json found at ${packageJsonPath}. Run this command from your project root (the folder that contains package.json), or pass --package-json <path> to point at it (for example in a monorepo).`
    log.error(message)
    throw new Error(message)
  }
  const packageJson = readFileSync(packageJsonPath)
  return JSON.parse(packageJson as any)
}

export function getPackageScripts(f: string = findProjectRoot(), file: string | undefined = undefined): Record<string, string> {
  const packageJson = readPackageJson(f, file)
  return packageJson.scripts
}
export function getBundleVersion(f: string = findProjectRoot(), file: string | undefined = undefined): string {
  const packageJson = readPackageJson(f, file)
  return packageJson.version ?? ''
}

function returnVersion(version: string) {
  const tmpVersion = version.replace('^', '').replace('~', '')
  if (canParse(tmpVersion)) {
    try {
      const parsed = parse(tmpVersion)
      return format(parsed)
    }
    catch {
      return tmpVersion
    }
  }
  return tmpVersion
}

/**
 * Get the actual installed version of a package from node_modules (not from package.json)
 * Uses multiple resolution strategies to find the installed version:
 * 1. require.resolve - Works with all package managers
 * 2. Walk up node_modules - Handles hoisted dependencies in monorepos
 * 3. Native config files (iOS/Android) - For @capgo/capacitor-updater only
 * 4. Fallback to declared version in package.json
 *
 * @param packageName - The package name to check
 * @param rootDir - The root directory of the project
 * @param packageJsonPath - Optional custom package.json path provided by user (takes priority if provided)
 */
export async function getInstalledVersion(packageName: string, rootDir: string = cwd(), packageJsonPath?: string): Promise<string | null> {
  const providedPackageJsonFiles = packageJsonPath
    ? packageJsonPath
        .split(',')
        .map(packageJsonPathItem => packageJsonPathItem.trim())
        .filter(Boolean)
    : []

  const candidateBaseDirs: string[] = []
  const addCandidateDir = (dir: string) => {
    const normalized = resolve(dir)
    if (!candidateBaseDirs.includes(normalized))
      candidateBaseDirs.push(normalized)
  }

  for (const packageJsonFile of providedPackageJsonFiles) {
    const resolvedPackageJson = resolve(rootDir, packageJsonFile)
    if (existsSync(resolvedPackageJson))
      addCandidateDir(dirname(resolvedPackageJson))
  }

  addCandidateDir(resolve(rootDir))
  addCandidateDir(cwd())

  // Priority 1: Use require.resolve to find the actual installed package
  // This works with all package managers (npm, yarn, pnpm, bun) and monorepos
  for (const baseDir of candidateBaseDirs) {
    try {
      const packageJsonFile = `${packageName}/package.json`
      // Create require from baseDir context to resolve from the right location
      const { createRequire } = await import('node:module')
      const requireFromBase = createRequire(join(baseDir, 'package.json'))
      const resolvedPath = requireFromBase.resolve(packageJsonFile)
      const pkg = JSON.parse(readFileSync(resolvedPath, 'utf-8'))
      if (pkg.version)
        return pkg.version
    }
    catch {
      // try next candidate directory
    }
  }

  // Priority 2: Walk up directories looking for node_modules (handles monorepos with hoisting)
  for (const baseDir of candidateBaseDirs) {
    let currentDir = baseDir
    const currentRoot = path.parse(currentDir).root
    while (currentDir !== currentRoot) {
      const nodeModulesPath = join(currentDir, 'node_modules', packageName, PACKNAME)
      if (existsSync(nodeModulesPath)) {
        try {
          const pkg = JSON.parse(readFileSync(nodeModulesPath, 'utf-8'))
          if (pkg.version)
            return pkg.version
        }
        catch {
          // Continue walking up
        }
      }
      const parentDir = dirname(currentDir)
      if (parentDir === currentDir)
        break
      currentDir = parentDir
    }
  }

  // Priority 3: Check native config files (iOS Podfile or Android gradle) - only for @capgo/capacitor-updater
  if (packageName === '@capgo/capacitor-updater') {
    let packagePath: string | null = null

    // Try iOS Podfile
    const podfilePath = join(rootDir, 'ios', 'App', 'Podfile')
    if (existsSync(podfilePath)) {
      try {
        const podfileContent = readFileSync(podfilePath, 'utf-8')
        // Look for: pod 'CapgoCapacitorUpdater', :path => '../../node_modules/@capgo/capacitor-updater'
        const match = podfileContent.match(/pod\s+['"]CapgoCapacitorUpdater['"],\s*:path\s*=>\s*['"]([^'"]+)['"]/)
        if (match?.[1]) {
          // Resolve relative path from ios/App directory
          packagePath = resolve(join(rootDir, 'ios', 'App', match[1]))
        }
      }
      catch {
        // Continue to try Android
      }
    }

    // Try Android capacitor.settings.gradle if iOS didn't work
    if (!packagePath) {
      const gradlePath = join(rootDir, 'android', 'capacitor.settings.gradle')
      if (existsSync(gradlePath)) {
        try {
          const gradleContent = readFileSync(gradlePath, 'utf-8')
          // Look for: project(':capgo-capacitor-updater').projectDir = new File('../node_modules/@capgo/capacitor-updater/android')
          const match = gradleContent.match(/project\(':capgo-capacitor-updater'\)\.projectDir\s*=\s*new\s+File\(['"]([^'"]+)['"]/)
          if (match?.[1]) {
            // Resolve relative path from android directory, remove /android suffix
            const fullPath = resolve(join(rootDir, 'android', match[1]))
            packagePath = fullPath.replace(/\/android$/, '')
          }
        }
        catch {
          // Both failed
        }
      }
    }

    // Read package.json from the resolved path
    if (packagePath) {
      const pkgJsonPath = join(packagePath, PACKNAME)
      if (existsSync(pkgJsonPath)) {
        try {
          const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf-8'))
          if (pkg.version)
            return pkg.version
        }
        catch {
          // Fall through to final fallback
        }
      }
    }
  }

  // Priority 5: Final fallback - use default package.json location (declared version)
  try {
    const normalizedPackageJsonPath = packageJsonPath
      ? packageJsonPath
          .split(',')
          .map(path => path.trim())
          .filter(Boolean)
          .join(',')
      : packageJsonPath
    const dependencies = await getAllPackagesDependencies(rootDir, normalizedPackageJsonPath)
    const version = dependencies.get(packageName)
    if (version)
      return version
  }
  catch {
    // All methods failed
  }

  return null
}

function readPackageJsonVersion(packageJsonPath: string, skipExistsCheck = false): string | undefined {
  if (!skipExistsCheck && !existsSync(packageJsonPath))
    return undefined
  try {
    const depPkg = JSON.parse(readFileSync(packageJsonPath, 'utf-8'))
    return depPkg.version || undefined
  }
  catch {
    return undefined
  }
}

export async function getAllPackagesDependencies(f: string = findProjectRoot(), file: string | undefined = undefined) {
  return getMatchingPackagesDependencies(f, file, () => true)
}

export async function getMatchingPackagesDependencies(f: string, file: string | undefined, matches: (name: string) => boolean) {
  // if file contain , split by comma and return the array
  let files = file?.split(',').map(file => file.trim()).filter(Boolean)
  files ??= [join(f, PACKNAME)]
  if (files) {
    for (const file of files) {
      if (!existsSync(file)) {
        const message = `Package.json at ${file} does not exist`
        log.error(message)
        throw new Error(message)
      }
    }
  }
  const dependencies = new Map<string, string>()

  for (const file of files) {
    const packageJson = readFileSync(file)
    const pkg = JSON.parse(packageJson as any)
    const packageDir = dirname(resolve(file))
    // Pre-filter ancestor node_modules directories that actually exist on disk
    // so each dependency lookup checks them directly without instantiating
    // createRequire or throwing ERR_PACKAGE_PATH_NOT_EXPORTED on ESM packages.
    const existingNodeModulesDirs = getHoistedNodeModulesPaths(packageDir).filter(nmDir => existsSync(nmDir))
    let requireFromBase: ReturnType<typeof createRequire> | undefined

    // Helper function to resolve actual installed version from node_modules
    const lastNodeModulesIndex = existingNodeModulesDirs.length - 1
    const shouldTryRequireFallback = existingNodeModulesDirs.length === 0 || Boolean(env.NODE_PATH) || 'pnp' in versions
    const resolveInstalledVersion = (depName: string, declaredVersion: string): string => {
      for (let i = 0; i <= lastNodeModulesIndex; i++) {
        const version = readPackageJsonVersion(
          join(existingNodeModulesDirs[i], depName, PACKNAME),
          i === lastNodeModulesIndex,
        )
        if (version)
          return version
      }

      // Fallback for non-standard layouts (e.g. Yarn Plug'n'Play / NODE_PATH) using a
      // single shared createRequire instance per packageDir.
      if (shouldTryRequireFallback) {
        try {
          requireFromBase ??= createRequire(join(packageDir, PACKNAME))
          const resolvedPath = requireFromBase.resolve(`${depName}/package.json`)
          const depPkg = JSON.parse(readFileSync(resolvedPath, 'utf-8'))
          if (depPkg.version) {
            return depPkg.version
          }
        }
        catch {
          // require.resolve failed, fall back to declared version
        }
      }

      // Fall back to declared version (stripped of ^ and ~)
      return returnVersion(declaredVersion)
    }

    for (const section of [pkg.dependencies, pkg.devDependencies]) {
      for (const dependency in section) {
        const declared = section[dependency]
        if (matches(dependency))
          dependencies.set(dependency, resolveInstalledVersion(dependency, declared))
        else if (typeof declared !== 'string')
          // Preserve resolution errors for malformed declarations, even outside the filter.
          resolveInstalledVersion(dependency, declared)
      }
    }
  }
  return dependencies
}

export async function getDeclaredPackageVersionMap(f: string = findProjectRoot(), file: string | undefined = undefined) {
  return readPackageVersionMap(f, file, 'declared')
}

async function readPackageVersionMap(f: string, file: string | undefined, mode: 'declared' | 'framework') {
  // if file contain , split by comma and return the array
  let files = file?.split(',').map(file => file.trim()).filter(Boolean)
  files ??= [join(f, PACKNAME)]
  if (files) {
    for (const file of files) {
      if (!existsSync(file)) {
        const message = `Package.json at ${file} does not exist`
        log.error(message)
        throw new Error(message)
      }
    }
  }

  const dependencies = new Map<string, string>()

  for (const file of files) {
    const packageJson = readFileSync(file)
    const pkg = JSON.parse(packageJson as any)

    for (const section of [pkg.dependencies, pkg.devDependencies]) {
      for (const dependency in section) {
        const version = section[dependency]
        // Framework detection only checks truthiness. Keep installed resolution
        // when returnVersion could strip the entire range or throw on bad input.
        if (mode === 'framework' && (typeof version !== 'string' || /^[~^]*$/.test(version)))
          return getAllPackagesDependencies(f, file)
        if (typeof version === 'string')
          dependencies.set(dependency, version)
      }
    }
  }

  return dependencies
}

function isPresentCapacitorConfig(extConfig: ExtConfigPairs | undefined): extConfig is ExtConfigPairs {
  if (!extConfig)
    return false
  if (extConfig.config && Object.keys(extConfig.config).length > 0)
    return true
  // Capacitor's no-file fallback still reports a default path when the file is
  // absent. Only treat empty config as missing when that path does not exist.
  return !!extConfig.path && existsSync(extConfig.path)
}

export const NO_CAPACITOR_CONFIG_MESSAGE = 'No capacitor config file found, run `cap init` first'

async function getConfigFrom(loader: () => Promise<ExtConfigPairs | undefined>, silent = false): Promise<ExtConfigPairs> {
  const message = NO_CAPACITOR_CONFIG_MESSAGE
  try {
    const extConfig = await loader()
    if (!isPresentCapacitorConfig(extConfig)) {
      if (!silent)
        log.error(message)
      throw new CliUserError(message)
    }
    return extConfig
  }
  catch (err) {
    if (err instanceof CliUserError)
      throw err
    const cause = formatError(err)
    if (!silent)
      log.error(`${message}: ${cause}`)
    throw new CliUserError(message, { cause })
  }
}

export function getConfig(silent = false) {
  return getConfigFrom(loadConfig, silent)
}

/** Loads the source config that a subsequent mutation will write. */
export function getConfigForWrite(silent = false) {
  return getConfigFrom(loadConfigForWrite, silent)
}

export async function updateConfigbyKey(key: string, newConfig: any): Promise<ExtConfigPairs> {
  const extConfig = await getConfigForWrite()

  if (extConfig?.config) {
    extConfig.config.plugins ??= {}
    extConfig.config.plugins.extConfig ??= {}
    extConfig.config.plugins[key] ??= {}

    extConfig.config.plugins[key] = {
      ...extConfig.config.plugins[key],
      ...newConfig,
    }
    // console.log('extConfig', extConfig)
    await writeConfig(key, extConfig)
  }
  return extConfig
}

export async function updateConfigUpdater(newConfig: any): Promise<ExtConfigPairs> {
  return updateConfigbyKey('CapacitorUpdater', newConfig)
}

/** `localApi` / `localApiFiles` carry the API key: same rules as --api-host. */
function configApiHost(name: 'localApi' | 'localApiFiles', value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim())
    return undefined
  try {
    return normalizeCapgoApiHost(value)
  }
  catch (error) {
    throw new CliUserError(`Invalid ${name} in capacitor config: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/**
 * Returns the explicitly overridden Capgo API host from --api-host / SDK scope
 * (`setCapgoHostOverride` / `withCapgoHosts`) or `CAPGO_API_HOST`, if set.
 */
export function getExplicitCapgoApiHostOverride(apiHost?: string): string | undefined {
  const explicit = apiHost?.trim()
  if (explicit)
    return normalizeCapgoApiHost(explicit)
  return currentHostOverride().apiHost ?? envHost('CAPGO_API_HOST')
}

/**
 * Resolve the Capgo API host from statically extracted CapacitorUpdater values
 * without runtime-evaluating executable JS/TS project configs.
 */
export function resolveLocalApiHostFromValues(values?: { localApi?: unknown, localSupa?: unknown }): string {
  const localApi = configApiHost('localApi', values?.localApi)
  if (!localApi && values?.localSupa && !currentHostOverride().apiHost && !envHost('CAPGO_API_HOST'))
    throw new CliUserError('`localSupa` in capacitor.config is no longer supported. Set `localApi` to your Capgo API URL instead.')
  return applyCapgoHostOverride({
    hostApi: localApi ?? defaultApiHost,
    hostFilesApi: localApi ?? defaultFileHost,
  }).hostApi
}

export async function getLocalConfig(silent = false) {
  let extConfig: Awaited<ReturnType<typeof getConfig>> | undefined
  try {
    extConfig = await getConfig(silent)
  }
  catch {
    return applyCapgoHostOverride({
      host: defaultHost,
      hostWeb: defaultHostWeb,
      hostFilesApi: defaultFileHost,
      hostApi: defaultApiHost,
    })
  }
  const localApi = configApiHost('localApi', extConfig?.config?.plugins?.CapacitorUpdater?.localApi)
  const localApiFiles = configApiHost('localApiFiles', extConfig?.config?.plugins?.CapacitorUpdater?.localApiFiles)
  const capConfig: CapgoConfig = {
    host: (extConfig?.config?.plugins?.CapacitorUpdater?.localHost || defaultHost) as string,
    hostWeb: (extConfig?.config?.plugins?.CapacitorUpdater?.localWebHost || defaultHostWeb) as string,
    // A self-hosted API serves files on the same origin unless localApiFiles says otherwise.
    hostFilesApi: localApiFiles ?? localApi ?? defaultFileHost,
    hostApi: localApi ?? defaultApiHost,
  }

  // A stale `localSupa` must not silently fall back to Capgo cloud with a self-hosted key.
  if (!localApi && extConfig?.config?.plugins?.CapacitorUpdater?.localSupa && !currentHostOverride().apiHost && !envHost('CAPGO_API_HOST'))
    throw new CliUserError('`localSupa` in capacitor.config is no longer supported. Set `localApi` to your Capgo API URL instead.')
  return applyCapgoHostOverride(capConfig)
}

interface CapgoHostOverride {
  apiHost?: string
  filesHost?: string
}

let capgoHostOverride: CapgoHostOverride = {}
const capgoHostScope = new AsyncLocalStorage<CapgoHostOverride>()

function normalizeHostOverride(hosts: CapgoHostOverride): CapgoHostOverride {
  return {
    apiHost: hosts.apiHost ? normalizeCapgoApiHost(hosts.apiHost) : undefined,
    filesHost: hosts.filesHost ? normalizeCapgoApiHost(hosts.filesHost) : undefined,
  }
}

/** Hosts pinned for the current call: an SDK/client scope, else the CLI process pin. */
function currentHostOverride(): CapgoHostOverride {
  return capgoHostScope.getStore() ?? capgoHostOverride
}

/**
 * Pin the Capgo API for this CLI process (--api-host / --files-host). Every host
 * lookup (HTTP calls, remote config, files config, TUS uploads) then uses it, so
 * tests and self-hosted backends never leak traffic to Capgo cloud. Library code
 * uses withCapgoHosts instead so concurrent clients never share a host.
 */
export function setCapgoHostOverride(hosts: CapgoHostOverride) {
  capgoHostOverride = normalizeHostOverride(hosts)
}

/**
 * Run `action` with its own Capgo hosts. Empty hosts mean Capgo defaults (env,
 * capacitor config, cloud): a scope never inherits the CLI process pin.
 */
export function withCapgoHosts<T>(hosts: CapgoHostOverride, action: () => T): T {
  return capgoHostScope.run(normalizeHostOverride(hosts), action)
}

function envHost(name: 'CAPGO_API_HOST' | 'CAPGO_FILES_HOST'): string | undefined {
  const value = env[name]?.trim()
  return value ? normalizeCapgoApiHost(value) : undefined
}

/**
 * Host precedence: --api-host / --files-host (or SDK), then CAPGO_API_HOST /
 * CAPGO_FILES_HOST, then capacitor config, then Capgo cloud. A custom API host
 * also serves files unless a files host is given: self-hosted backends (Edge
 * Functions, a single worker, a test server) expose both on one origin.
 */
export const chinaApiHost = 'https://api.capgo.com.cn'
const chinaHostWeb = 'https://console.capgo.com.cn'

/** First party Capgo cloud API origins (global and China). */
export function isCapgoCloudApiHost(host: string): boolean {
  const normalized = host.replace(/\/+$/, '')
  return normalized === defaultApiHost || normalized === chinaApiHost
}

/**
 * Pick the Capgo API host from already collected sources with the same
 * precedence as getLocalConfig: explicit (--api-host / SDK), then
 * CAPGO_API_HOST, then capacitor config `localApi`, then Capgo cloud. For
 * callers (background workers) that must not load the capacitor config again.
 */
export function pickCapgoApiHost(sources: { explicit?: string, env?: string, localApi?: string }): string {
  const explicit = sources.explicit?.trim()
  if (explicit)
    return normalizeCapgoApiHost(explicit)
  const fromEnv = sources.env?.trim()
  if (fromEnv)
    return normalizeCapgoApiHost(fromEnv)
  return sources.localApi?.trim() || defaultApiHost
}

/** Console links for the China API point at the China console: the global one cannot reach its API from China. */
export function consoleHostWebForApiHost(apiHost: string, hostWeb: string): string {
  if (apiHost.replace(/\/+$/, '') === chinaApiHost && hostWeb.replace(/\/+$/, '') === defaultHostWeb)
    return chinaHostWeb
  return hostWeb
}

function applyCapgoHostOverride<T extends { hostApi: string, hostFilesApi: string, hostWeb?: string }>(config: T): T {
  const pinned = currentHostOverride()
  const apiHost = pinned.apiHost ?? envHost('CAPGO_API_HOST')
  // An explicit API host owns its files too: CAPGO_FILES_HOST must not send that key elsewhere.
  const filesHost = pinned.filesHost ?? (pinned.apiHost ? undefined : envHost('CAPGO_FILES_HOST'))
  if (apiHost) {
    config.hostApi = apiHost
    config.hostFilesApi = apiHost
  }
  if (typeof config.hostWeb === 'string')
    config.hostWeb = consoleHostWebForApiHost(config.hostApi, config.hostWeb)
  if (filesHost)
    config.hostFilesApi = filesHost
  return config
}
// eslint-disable-next-line regexp/no-unused-capturing-group
const nativeFileRegex = /([A-Za-z0-9]+)\.(java|swift|kt|scala)$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function packageDeclaresNativePlugin(packageJson: unknown): boolean {
  if (!isRecord(packageJson))
    return false

  const capacitor = packageJson.capacitor
  if (isRecord(capacitor) && (capacitor.ios !== undefined || capacitor.android !== undefined))
    return true

  return false
}

interface CapgoConfig {
  host: string
  hostWeb: string
  hostFilesApi: string
  hostApi: string
  minCliVersion?: string
  minCliVersionReason?: string
}
// Remote config metadata is cached per API host; caller-resolved hosts are
// overlaid on every read so filesHost overrides never leak across clients.
const cachedRemoteConfig = new Map<string, Partial<CapgoConfig>>()
const remoteConfigInFlight = new Map<string, Promise<Partial<CapgoConfig>>>()

/**
 * `/private/config` and `/files/config` only use the key for usage attribution.
 * Send the caller's key, or the saved key only to Capgo cloud: a saved key must
 * never reach a self-hosted or test backend it was not issued for.
 */
function configProbeKey(host: string, apikey?: string): string | undefined {
  if (apikey)
    return apikey
  return host === defaultApiHost || host === defaultFileHost ? findSavedKeySilent() : undefined
}

export async function getRemoteConfig(
  silent = false,
  signal?: AbortSignal,
  apikey?: string,
  options?: { apiHost?: string, filesHost?: string, fresh?: boolean, strict?: boolean, timeoutMs?: number },
) {
  // call host + /api/get_config and parse the result as json using fetch
  // Always overlay the caller's resolved hosts onto a defensive copy so
  // callers cannot mutate the cache and filesHost overrides stay isolated.
  const explicitApiHost = options?.apiHost ? normalizeCapgoApiHost(options.apiHost) : undefined
  const explicitFilesHost = options?.filesHost ? normalizeCapgoApiHost(options.filesHost) : undefined
  const fresh = Boolean(options?.fresh)
  const strict = Boolean(options?.strict)
  const timeoutMs = options?.timeoutMs
  const localConfig: CapgoConfig = explicitApiHost
    ? {
        host: defaultHost,
        hostWeb: consoleHostWebForApiHost(explicitApiHost, defaultHostWeb),
        hostFilesApi: explicitFilesHost ?? (
          explicitApiHost === defaultApiHost
            ? (currentHostOverride().filesHost ?? envHost('CAPGO_FILES_HOST') ?? defaultFileHost)
            : explicitApiHost
        ),
        hostApi: explicitApiHost,
      }
    : await getLocalConfig(silent)
  /**
   * Return a defensive copy after enforcing the API-published minimum CLI version.
   */
  const finish = (remoteData: Partial<CapgoConfig>) => {
    const copy = { ...remoteData, ...localConfig } as CapgoConfig
    assertMinCliVersion(copy, undefined, silent)
    return copy
  }
  const host = localConfig.hostApi
  // A cached config needs no request, so callers with an abort signal (telemetry) reuse it too.
  if (!fresh) {
    const cached = cachedRemoteConfig.get(host)
    if (cached)
      return finish(cached)
    const inFlight = remoteConfigInFlight.get(host)
    if (!signal && !strict && timeoutMs === undefined && inFlight)
      return inFlight.then(finish)
  }

  const shouldShareInFlight = !fresh && !signal && !strict && timeoutMs === undefined
  const run = (async (): Promise<Partial<CapgoConfig>> => {
    const timeoutController = timeoutMs !== undefined ? new AbortController() : undefined
    const effectiveSignal = timeoutController
      ? (signal ? AbortSignal.any([signal, timeoutController.signal]) : timeoutController.signal)
      : signal
    let timer: ReturnType<typeof setTimeout> | undefined
    let activeResponse: Response | undefined
    try {
      const key = configProbeKey(host, apikey)
      const fetchAndParse = async (): Promise<Partial<CapgoConfig>> => {
        const response = await fetch(`${host}/private/config`, {
          ...(effectiveSignal ? { signal: effectiveSignal } : {}),
          redirect: 'manual',
          headers: buildCliRequestHeaders(key ? { capgkey: key } : undefined),
        })
        activeResponse = response
        if (!response.ok)
          throw new Error(`HTTP error! status: ${response.status}`)
        const parsed = await response.json() as unknown
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
          throw new Error('Invalid remote config response')
        return parsed as Partial<CapgoConfig>
      }

      const data = timeoutMs !== undefined
        ? await Promise.race([
            fetchAndParse(),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => {
                const err = new Error(`Timed out after ${timeoutMs}ms waiting for ${host}/private/config`)
                err.name = 'TimeoutError'
                timeoutController?.abort(err)
                void activeResponse?.body?.cancel().catch(() => {})
                reject(err)
              }, timeoutMs)
              timer.unref?.()
            }),
          ])
        : await fetchAndParse()

      cachedRemoteConfig.set(host, { ...data })
      return data
    }
    catch (error) {
      if (strict) {
        const message = `Could not verify minimum Capgo CLI version from ${host}/private/config (${formatError(error)}). Refusing to continue without confirming backend compatibility.`
        if (!silent)
          log.error(message)
        throw new CliUserError(message)
      }
      if (!silent)
        log.info(`Local config ${formatError(localConfig)}`)
      // Do not cache fallbacks — a later call can recover after a transient failure.
      return {}
    }
    finally {
      if (timer)
        clearTimeout(timer)
      if (shouldShareInFlight)
        remoteConfigInFlight.delete(host)
    }
  })()

  if (shouldShareInFlight)
    remoteConfigInFlight.set(host, run)
  return run.then(finish)
}

export interface CapgoFilesConfig {
  partialUpload: boolean
  partialUploadForced: boolean
  TUSUpload: boolean
  TUSUploadForced: boolean
  maxUploadLength: number
  maxChunkSize: number
  alertUploadSize: number
}

export async function getRemoteFileConfig(apikey?: string) {
  const localConfig = await getLocalConfig()
  try {
    const key = configProbeKey(localConfig.hostFilesApi, apikey)
    const response = await fetch(`${localConfig.hostFilesApi}/files/config`, {
      redirect: 'manual',
      headers: buildCliRequestHeaders(key ? { capgkey: key } : undefined),
    })
    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`)
    }
    return await response.json() as CapgoFilesConfig
  }
  catch {
    return {
      partialUpload: false,
      TUSUpload: false,
      partialUploadForced: false,
      TUSUploadForced: false,
      maxUploadLength: MAX_UPLOAD_LENGTH_BYTES,
      maxChunkSize: MAX_CHUNK_SIZE_BYTES,
      alertUploadSize: ALERT_UPLOAD_SIZE_BYTES,
    }
  }
}

export function formatCapgoApiErrorBody(body: unknown): string {
  if (!body || typeof body !== 'object')
    return ''
  const record = body as { error?: string, message?: string, status?: string }
  return [record.error, record.message, record.status].filter(Boolean).join(' | ')
}

function messageAfterPrefix(text: string, prefix: string): string {
  const index = text.indexOf(prefix)
  if (index < 0)
    return text
  return text.slice(index + prefix.length).replace(/^:\s*/, '').split('\n')[0]!.trim()
}

export async function channelUpdatePackageCliError(error: unknown): Promise<string | null> {
  const payload = await readCapgoCliApiErrorPayload(error)
  if (payload?.error === 'channel_zip_required' || payload?.error === 'channel_delta_required')
    return payload.message || payload.error
  const text = error instanceof Error ? error.message : String(error ?? '')
  if (text.includes('CHANNEL_ZIP_REQUIRED'))
    return messageAfterPrefix(text, 'CHANNEL_ZIP_REQUIRED')
  if (text.includes('CHANNEL_DELTA_REQUIRED'))
    return messageAfterPrefix(text, 'CHANNEL_DELTA_REQUIRED')
  return null
}

/** Options that select the Capgo API. */
export interface CapgoHostOptions {
  /** Capgo API base URL (`--api-host`): any Capgo backend, e.g. `https://api.example.com` or `http://127.0.0.1:8787`. */
  apiHost?: string
  /** Capgo files API base URL (`--files-host`); defaults to apiHost when apiHost is set. */
  filesHost?: string
}

/** Validate a Capgo API base URL: https (http only on loopback), no credentials/query. */
export function normalizeCapgoApiHost(host: string): string {
  const parsed = new URL(host)
  if (!['http:', 'https:'].includes(parsed.protocol))
    throw new CliUserError('Capgo API host must use HTTPS')
  const isLoopback = parsed.hostname === 'localhost'
    || parsed.hostname === '127.0.0.1'
    || parsed.hostname === '[::1]'
  if (parsed.protocol === 'http:' && !isLoopback)
    throw new CliUserError('Capgo API host must use HTTPS (HTTP is only allowed for localhost)')
  if (parsed.username || parsed.password)
    throw new CliUserError('Capgo API host must not include credentials')
  if (parsed.search || parsed.hash)
    throw new CliUserError('Capgo API host must not include query parameters or fragments')
  return `${parsed.origin}${trimTrailingSlashes(parsed.pathname)}`
}

export interface CapgoApiHosts {
  /** Capgo API base URL. */
  apiHost: string
  /** Capgo files API base URL (same as apiHost when self-hosting on Edge Functions). */
  filesHost: string
}

/**
 * Resolve Capgo API hosts: explicit apiHost/filesHost, then the process override,
 * env and capacitor config (see applyCapgoHostOverride), then Capgo cloud.
 */
export async function resolveCapgoApiHosts(apiHost?: string, silent = true, filesHost?: string): Promise<CapgoApiHosts> {
  if (apiHost && filesHost) {
    return {
      apiHost: normalizeCapgoApiHost(apiHost),
      filesHost: normalizeCapgoApiHost(filesHost),
    }
  }
  const localConfig = await getLocalConfig(silent)
  const resolvedApi = apiHost ? normalizeCapgoApiHost(apiHost) : localConfig.hostApi
  const resolvedFiles = filesHost
    ? normalizeCapgoApiHost(filesHost)
    : apiHost && resolvedApi !== localConfig.hostApi ? resolvedApi : localConfig.hostFilesApi
  return { apiHost: resolvedApi, filesHost: resolvedFiles }
}

export interface CapgoCliInvokeOptions {
  apikey: string
  method?: string
  body?: unknown
  /** Capgo cloud files worker; same as the API host when self-hosting */
  useFilesHost?: boolean
  /** Capgo API base URL; defaults to capacitor config / Capgo cloud. */
  apiHost?: string
  signal?: AbortSignal
  /** Set false for telemetry-internal calls so perf events never recurse. */
  instrument?: boolean
  /** Opt this request into a newer `capgo_api` contract than the CLI default. */
  apiVersion?: string
}

export { getCapgoCliHttpStatus, readCapgoCliApiErrorPayload } from './api/capgo-http-error-payload'

export async function formatCapgoCliInvokeError(error: unknown): Promise<string> {
  const payload = await readCapgoCliApiErrorPayload(error)
  if (payload) {
    const formatted = formatCapgoApiErrorBody(payload)
    if (formatted)
      return formatted
  }
  return formatError(error)
}

/**
 * Call the Capgo HTTP API. Every request carries the API key and the `capgo_api`
 * version header (see buildCliRequestHeaders); the backend owns all data access.
 */
export async function invokeCapgoCliApi<T = any>(
  path: string,
  options: CapgoCliInvokeOptions,
): Promise<{ data: T | null, error: Error | null }> {
  const method = (options.method ?? 'POST').toUpperCase()
  const base = options.apiHost && !options.useFilesHost
    ? normalizeCapgoApiHost(options.apiHost)
    : (await resolveCapgoApiHosts(options.apiHost))[options.useFilesHost ? 'filesHost' : 'apiHost']
  const url = `${trimTrailingSlashes(base)}/${path.replace(/^\//, '')}`
  const doFetch = options.instrument !== false && isApiInstrumentationEnabled() ? createTimedFetch(path.replace(/^\//, '')) : fetch
  try {
    const response = await doFetch(url, {
      method,
      redirect: 'manual',
      headers: buildCliRequestHeaders({
        'Content-Type': 'application/json',
        'Authorization': options.apikey,
        'capgkey': options.apikey,
        ...(options.apiVersion ? { capgo_api: options.apiVersion } : {}),
      }),
      body: method === 'GET' || method === 'HEAD'
        ? undefined
        : (typeof options.body === 'string' ? options.body : JSON.stringify(options.body ?? {})),
      signal: options.signal,
    })

    if (!response.ok) {
      return {
        data: null,
        error: new CapgoApiHttpError(response),
      }
    }

    const contentType = response.headers.get('content-type') ?? ''
    const payload = contentType.includes('application/json')
      ? await response.json().catch(() => null)
      : await response.text().catch(() => null)

    return { data: payload as T, error: null }
  }
  catch (error) {
    return {
      data: null,
      error: error instanceof Error ? error : new Error(String(error)),
    }
  }
}

export async function resolveCapgoPublicApiHost(
  options?: { apiHost?: string },
  silent = true,
): Promise<string> {
  if (options?.apiHost)
    return normalizeCapgoApiHost(options.apiHost)
  return (await resolveCapgoApiHosts(undefined, silent)).apiHost
}

/**
 * Connection to the Capgo HTTP API. The CLI never queries the database directly:
 * every read/write goes through Capgo HTTP endpoints via `invokeCapgoCliApi`.
 */
export interface CapgoClient extends CapgoApiHosts {
  apikey: string
}

export async function createCapgoClient(apikey: string, apiHost?: string, silent = false, signal?: AbortSignal, filesHost?: string): Promise<CapgoClient> {
  const key = validateCliRequestHeaderValue('capgkey', apikey)
  const connect = async (explicitHosts?: { apiHost: string, filesHost?: string }): Promise<CapgoClient> => {
    // Enforces the API-published minimum CLI version before any command runs.
    const remoteConfig = await getRemoteConfig(silent, signal, key, explicitHosts)
    const hosts = explicitHosts
      ? { apiHost: remoteConfig.hostApi, filesHost: remoteConfig.hostFilesApi }
      : await resolveCapgoApiHosts(undefined, silent)
    if (apiHost && !silent)
      log.info(`Using custom Capgo API ${hosts.apiHost}`)
    return { apikey: key, ...hosts }
  }
  if (!apiHost && !filesHost)
    return connect()
  // The client keeps its own hosts; nothing process-wide changes.
  const current = currentHostOverride()
  const api = apiHost ? normalizeCapgoApiHost(apiHost) : current.apiHost
  const resolvedFilesHost = filesHost ?? (api === current.apiHost ? current.filesHost : undefined)
  return withCapgoHosts({
    apiHost: api,
    filesHost: resolvedFilesHost,
  }, () => connect(api ? { apiHost: api, filesHost: resolvedFilesHost } : undefined))
}

export async function fetchCliMembers2faStatus(
  apikey: string,
  orgId: string,
  httpOptions: CliHttpOptions = {},
): Promise<Array<{ 'user_id': string, '2fa_enabled': boolean }>> {
  const { data, error } = await invokeCapgoCliApi<Array<{ 'user_id': string, '2fa_enabled': boolean }>>(
    `private/cli/members/2fa-status?org_id=${encodeURIComponent(orgId)}`,
    {
      apikey,
      method: 'GET',
      body: undefined,
      apiHost: httpOptions.apiHost,
    },
  )
  if (error)
    throw error
  return data ?? []
}

export async function fetchCliMembersPasswordPolicyStatus(
  apikey: string,
  orgId: string,
  httpOptions: CliHttpOptions = {},
): Promise<Array<{
  user_id: string
  email: string
  first_name: string
  last_name: string
  password_policy_compliant: boolean
}>> {
  const { data, error } = await invokeCapgoCliApi<Array<{
    user_id: string
    email: string
    first_name: string
    last_name: string
    password_policy_compliant: boolean
  }>>(
    `private/cli/members/password-policy?org_id=${encodeURIComponent(orgId)}`,
    {
      apikey,
      method: 'GET',
      body: undefined,
      apiHost: httpOptions.apiHost,
    },
  )
  if (error)
    throw error
  return data ?? []
}

function tryReadKey(path: string): string | undefined {
  try {
    if (!existsSync(path))
      return undefined
    return readFileSync(path, 'utf8').trim() || undefined
  }
  catch {
    // Swallow permission errors, TOCTOU races, transient fs issues —
    // the contract is silent best-effort resolution.
    return undefined
  }
}

export function findSavedKeySilent(): string | undefined {
  const envKey = env.CAPGO_TOKEN?.trim()
  if (envKey)
    return envKey
  const globalKey = tryReadKey(`${homedir()}/.capgo`)
  if (globalKey)
    return globalKey
  return tryReadKey(`.capgo`)
}

export function findSavedKey(quiet = false, report: (message: string) => void = message => log.info(message)) {
  const envKey = env.CAPGO_TOKEN?.trim()
  if (envKey) {
    if (!quiet)
      report('Use CAPGO_TOKEN environment variable')
    return envKey
  }
  // search for key in home dir
  const userHomeDir = homedir()
  let keyPath = `${userHomeDir}/.capgo`
  let key = tryReadKey(keyPath)
  if (key) {
    if (!quiet)
      report(`Use global API key ${keyPath}`)
  }
  else {
    keyPath = `.capgo`
    key = tryReadKey(keyPath)
    if (key && !quiet)
      report(`Use local API key ${keyPath}`)
  }
  if (!key) {
    const loginCommand = getCliLoginCommand()
    const message = `No Capgo API key found. Run \`${loginCommand}\` first, then retry this command.`
    log.error(message)
    throw new CliUserError(message)
  }
  return key
}

const FIND_MAIN_FILE_EXCLUDED_DIRS = new Set(['ios', 'android', 'Pods', 'coverage'])

interface GetFilesOptions {
  maxDepth?: number
  excludeDirs?: ReadonlySet<string>
}

async function* getFiles(dir: string, options?: GetFilesOptions, depth = 0): AsyncGenerator<string> {
  const dirents = readdirSync(dir, { withFileTypes: true })
  const maxDepth = options?.maxDepth
  const excludeDirs = options?.excludeDirs
  for (const dirent of dirents) {
    const res = resolve(dir, dirent.name)
    if (dirent.isDirectory()) {
      if (
        !dirent.name.startsWith('.')
        && !dirent.name.startsWith('node_modules')
        && !dirent.name.startsWith('dist')
        && !excludeDirs?.has(dirent.name)
        && (maxDepth === undefined || depth < maxDepth)
      ) {
        yield* getFiles(res, options, depth + 1)
      }
      else if (maxDepth === undefined && !excludeDirs?.has(dirent.name)) {
        yield res
      }
    }
    else {
      yield res
    }
  }
}

export function getContentType(filename: string): string {
  // Remove .br extension if present to get the actual file type
  const cleanFilename = filename.endsWith('.br') ? filename.slice(0, -3) : filename
  const ext = cleanFilename.split('.').pop()?.toLowerCase() || ''

  // MIME type mapping for web bundle files
  const mimeTypes: Record<string, string> = {
    // HTML
    html: 'text/html',
    htm: 'text/html',
    // JavaScript
    js: 'application/javascript',
    mjs: 'application/javascript',
    cjs: 'application/javascript',
    // CSS
    css: 'text/css',
    // JSON
    json: 'application/json',
    // Images
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    gif: 'image/gif',
    bmp: 'image/bmp',
    webp: 'image/webp',
    svg: 'image/svg+xml',
    ico: 'image/x-icon',
    avif: 'image/avif',
    // Fonts
    woff: 'font/woff',
    woff2: 'font/woff2',
    ttf: 'font/ttf',
    otf: 'font/otf',
    eot: 'application/vnd.ms-fontobject',
    // Media
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    ogg: 'audio/ogg',
    mp4: 'video/mp4',
    webm: 'video/webm',
    // Other web assets
    xml: 'application/xml',
    txt: 'text/plain',
    md: 'text/markdown',
    pdf: 'application/pdf',
    wasm: 'application/wasm',
    map: 'application/json',
  }

  return mimeTypes[ext] || 'application/octet-stream'
}

type ProjectFramework = 'angular' | 'nuxtjs' | 'nextjs' | 'sveltekit' | 'svelte' | 'vue' | 'react'

function getProjectTypeWithLanguage(framework: ProjectFramework, isTypeScript: boolean) {
  return `${framework}-${isTypeScript ? 'ts' : 'js'}`
}

function logFoundProject(framework: ProjectFramework, quiet: boolean) {
  if (!quiet)
    log.info(`Found ${framework} project`)
}

function detectProjectFrameworkFromConfig(projectDir: string): ProjectFramework | undefined {
  if (existsSync(resolve(projectDir, 'angular.json')))
    return 'angular'
  if (existsSync(resolve(projectDir, 'nuxt.config.js')) || existsSync(resolve(projectDir, 'nuxt.config.ts')))
    return 'nuxtjs'
  if (existsSync(resolve(projectDir, 'next.config.js')) || existsSync(resolve(projectDir, 'next.config.mjs')) || existsSync(resolve(projectDir, 'next.config.ts')))
    return 'nextjs'
  if (existsSync(resolve(projectDir, 'svelte.config.js')) || existsSync(resolve(projectDir, 'svelte.config.ts')))
    return 'sveltekit'
  if (existsSync(resolve(projectDir, 'vue.config.js')) || existsSync(resolve(projectDir, 'vue.config.ts')))
    return 'vue'
}

function detectProjectFrameworkFromDependencies(dependencies: Map<string, string>): ProjectFramework | undefined {
  if (dependencies.get('@angular/core'))
    return 'angular'
  if (dependencies.get('nuxt'))
    return 'nuxtjs'
  if (dependencies.get('next'))
    return 'nextjs'
  if (dependencies.get('@sveltejs/kit'))
    return 'sveltekit'
  if (dependencies.get('svelte'))
    return 'svelte'
  if (dependencies.get('vue'))
    return 'vue'
  if (dependencies.get('react'))
    return 'react'
}

async function detectProjectTypeInDir(projectDir: string, quiet: boolean): Promise<string | undefined> {
  const isTypeScript = existsSync(resolve(projectDir, 'tsconfig.json'))
  const frameworkFromConfig = detectProjectFrameworkFromConfig(projectDir)
  if (frameworkFromConfig) {
    logFoundProject(frameworkFromConfig, quiet)
    return getProjectTypeWithLanguage(frameworkFromConfig, isTypeScript)
  }

  const packageJsonPath = resolve(projectDir, PACKNAME)
  if (!existsSync(packageJsonPath))
    return undefined

  const dependencies = await readPackageVersionMap(projectDir, packageJsonPath, 'framework')
  const frameworkFromDependencies = detectProjectFrameworkFromDependencies(dependencies)
  if (!frameworkFromDependencies)
    return undefined

  logFoundProject(frameworkFromDependencies, quiet)
  return getProjectTypeWithLanguage(frameworkFromDependencies, isTypeScript)
}

function addProjectTypeCandidateDir(dirs: string[], dir: string | undefined) {
  if (!dir)
    return
  const normalized = resolve(dir)
  if (!dirs.includes(normalized))
    dirs.push(normalized)
}

function getNearestPackageDir(startDir: string) {
  let currentDir = startDir
  const rootDir = path.parse(currentDir).root

  while (true) {
    if (existsSync(resolve(currentDir, PACKNAME)))
      return currentDir
    if (currentDir === rootDir)
      return undefined
    const parentDir = dirname(currentDir)
    if (parentDir === currentDir)
      return undefined
    currentDir = parentDir
  }
}

function getProjectTypeCandidateDirs(packageJsonPath?: string) {
  const dirs: string[] = []
  const firstPackageJsonPath = packageJsonPath
    ?.split(',')
    .map(path => path.trim())
    .filter(Boolean)[0]

  if (firstPackageJsonPath)
    addProjectTypeCandidateDir(dirs, dirname(resolve(firstPackageJsonPath)))

  addProjectTypeCandidateDir(dirs, getNearestPackageDir(cwd()))
  addProjectTypeCandidateDir(dirs, findRoot(cwd()))
  return dirs
}

export async function findProjectType(options?: { quiet?: boolean, packageJsonPath?: string }) {
  const pwd = cwd()
  let isTypeScript = false
  const quiet = options?.quiet ?? false

  for (const candidateDir of getProjectTypeCandidateDirs(options?.packageJsonPath)) {
    const detected = await detectProjectTypeInDir(candidateDir, quiet)
    if (detected)
      return detected
  }

  const tsConfigPath = resolve(pwd, 'tsconfig.json')
  if (existsSync(tsConfigPath))
    isTypeScript = true

  for await (const f of getFiles(pwd)) {
    if (f.includes('angular.json')) {
      logFoundProject('angular', quiet)
      return getProjectTypeWithLanguage('angular', isTypeScript)
    }
    if (f.includes('nuxt.config.js') || f.includes('nuxt.config.ts')) {
      logFoundProject('nuxtjs', quiet)
      return getProjectTypeWithLanguage('nuxtjs', isTypeScript)
    }
    if (f.includes('next.config.js') || f.includes('next.config.mjs') || f.includes('next.config.ts')) {
      logFoundProject('nextjs', quiet)
      return getProjectTypeWithLanguage('nextjs', isTypeScript)
    }
    if (f.includes('svelte.config.js') || f.includes('svelte.config.ts')) {
      logFoundProject('sveltekit', quiet)
      return getProjectTypeWithLanguage('sveltekit', isTypeScript)
    }
    if (f.includes('vue.config.js') || f.includes('vue.config.ts')) {
      logFoundProject('vue', quiet)
      return getProjectTypeWithLanguage('vue', isTypeScript)
    }
    if (f.includes(PACKNAME)) {
      const folder = dirname(f)
      const dependencies = await readPackageVersionMap(folder, undefined, 'framework')
      const frameworkFromDependencies = detectProjectFrameworkFromDependencies(dependencies)
      if (frameworkFromDependencies) {
        logFoundProject(frameworkFromDependencies, quiet)
        return getProjectTypeWithLanguage(frameworkFromDependencies, isTypeScript)
      }
    }
  }

  return 'unknown'
}

export function findMainFileForProjectType(projectType: string, isTypeScript: boolean, rootDir: string = cwd()): string | null {
  if (projectType === 'angular-js' || projectType === 'angular-ts') {
    return isTypeScript ? 'src/main.ts' : 'src/main.js'
  }
  if (projectType === 'nextjs-js' || projectType === 'nextjs-ts') {
    return isTypeScript ? 'src/app/layout.tsx' : 'src/app/layout.js'
  }
  if (projectType === 'svelte-js' || projectType === 'svelte-ts') {
    return isTypeScript ? 'src/main.ts' : 'src/main.js'
  }
  if (projectType === 'vue-js' || projectType === 'vue-ts') {
    return isTypeScript ? 'src/main.ts' : 'src/main.js'
  }
  if (projectType === 'react-js' || projectType === 'react-ts') {
    // Vite React projects commonly use src/main.tsx, while CRA uses src/index.tsx
    // Check for main first, then fall back to index
    const mainExt = isTypeScript ? 'src/main.tsx' : 'src/main.js'
    const indexExt = isTypeScript ? 'src/index.tsx' : 'src/index.js'
    if (existsSync(resolve(rootDir, mainExt))) {
      return mainExt
    }
    return indexExt
  }
  return null
}
// create a function to find the right command to build the project in static mode depending on the project type

export async function findBuildCommandForProjectType(projectType: string) {
  const framework = projectType.replace(/-(?:ts|js)$/, '')
  if (framework === 'angular') {
    log.info('Angular project detected')
    return 'build'
  }

  if (framework === 'nuxtjs') {
    log.info('Nuxtjs project detected')
    return 'generate'
  }

  if (framework === 'nextjs') {
    log.info('Nextjs project detected')
    log.warn('Please make sure you have configured static export in your next.config.js: https://nextjs.org/docs/pages/building-your-application/deploying/static-exports')
    log.warn('Please make sure you have the output: \'export\' and distDir: \'dist\' in your next.config.js')
    const doContinue = await confirmC({ message: 'Do you want to continue?' })
    if (!doContinue) {
      const message = 'Build command selection aborted by user'
      log.error(message)
      throw new Error(message)
    }
    return 'build'
  }

  if (framework === 'sveltekit') {
    log.info('Sveltekit project detected')
    log.warn('Please make sure you have the adapter-static installed: https://kit.svelte.dev/docs/adapter-static')
    log.warn('Please make sure you have the pages: \'dist\' and assets: \'dest\', in your svelte.config.js adapter')
    const doContinue = await confirmC({ message: 'Do you want to continue?' })
    if (!doContinue) {
      const message = 'Build command selection aborted by user'
      log.error(message)
      throw new Error(message)
    }
    return 'build'
  }

  return 'build'
}

export async function findMainFile(silent = false, rootDir: string = cwd()) {
  // eslint-disable-next-line regexp/no-unused-capturing-group
  const mainRegex = /(main|index)\.(ts|tsx|js|jsx)$/
  // search for main.ts or main.js in local dir and immediate subdirs (folders <= 2)
  let mainFile = ''
  const pwd = resolve(rootDir)
  const pwdL = pwd.split('/').length
  for await (const f of getFiles(pwd, { maxDepth: 1, excludeDirs: FIND_MAIN_FILE_EXCLUDED_DIRS })) {
    // find number of folder in path after pwd
    const folders = f.split('/').length - pwdL
    if (folders <= 2 && mainRegex.test(f)) {
      mainFile = f
      if (!silent)
        log.info(`Found main file here ${f}`)
      break
    }
  }
  return mainFile
}

export async function uploadUrl(apikey: string, appId: string, name: string, options?: { apiHost?: string }): Promise<string> {
  const data = {
    app_id: appId,
    name,
    version: 0,
  }
  try {
    const res = await invokeCapgoCliApi<{ url?: string }>('files/upload_link', {
      apikey,
      body: data,
      useFilesHost: true,
      apiHost: options?.apiHost,
    })

    if (res.error) {
      if (res.error instanceof CapgoApiHttpError) {
        const errorBody = await res.error.context.json().catch(() => ({})) as Record<string, any>
        log.error(`Upload URL error: ${errorBody.status || JSON.stringify(errorBody)}`)
      }
      else {
        log.error(`Cannot get upload url: ${res.error.message}`)
      }
      return ''
    }

    return res.data?.url ?? ''
  }
  catch (error) {
    log.error(`Cannot get upload url ${formatError(error)}`)
  }
  return ''
}

async function* walkDirectory(dir: string): AsyncGenerator<string> {
  const entries = readdirSync(dir, { withFileTypes: true })
  for (const entry of entries) {
    const fullPath = join(dir, entry.name)
    if (entry.isDirectory()) {
      yield* walkDirectory(fullPath)
    }
    else {
      yield fullPath
    }
  }
}

// Version required for Brotli support with .br extension
export const BROTLI_MIN_UPDATER_VERSION_V5 = '5.10.0'
export const BROTLI_MIN_UPDATER_VERSION_V6 = '6.25.0'
export const BROTLI_MIN_UPDATER_VERSION_V7 = '7.0.30'

export function isDeprecatedPluginVersion(parsedPluginVersion: SemVer, minFive = '5.10.0', minSix = '6.25.0', minSeven = '7.25.0'): boolean {
  // v5 is deprecated if < 5.10.0, v6 is deprecated if < 6.25.0, v7 is deprecated if < 7.25.0
  if (parsedPluginVersion.major === 5 && lessThan(parsedPluginVersion, parse(minFive))) {
    return true
  }
  if (parsedPluginVersion.major === 6 && lessThan(parsedPluginVersion, parse(minSix))) {
    return true
  }
  if (parsedPluginVersion.major === 7 && lessThan(parsedPluginVersion, parse(minSeven))) {
    return true
  }
  return false
}

export async function generateManifest(path: string): Promise<{ file: string, hash: string }[]> {
  const allFiles: { file: string, hash: string }[] = []
  const ignoredFiles = ['.DS_Store', '.git', '.gitignore', 'node_modules', 'package-lock.json', 'tsconfig.json', 'tsconfig.app.json', 'tsconfig.spec.json', 'tsconfig.app.json', 'tsconfig.spec.json', 'tsconfig.app.json', 'tsconfig.spec.json']

  for await (const file of walkDirectory(path)) {
    if (ignoredFiles.some(ignoredFile => file.includes(ignoredFile))) {
      log.info(`Ignoring file ${file}, please ensure you have only required files in your dist folder`)
      continue
    }
    const buffer = readFileSync(file)
    // ignore files with size 0
    if (buffer.length === 0) {
      log.info(`Ignoring empty file ${file}, please ensure you have only required files in your dist folder`)
      continue
    }
    const hash = await getChecksum(buffer, 'sha256')
    let filePath = relative(path, file)
    if (filePath.startsWith('/'))
      filePath = filePath.substring(1)
    allFiles.push({ file: filePath, hash })
  }

  return allFiles
}

export type manifestType = Awaited<ReturnType<typeof generateManifest>>

// Zip contents are the user's responsibility, not Capgo's; Capgo packages the user-provided files as-is.
export async function zipFile(filePath: string, videoStoreLimit?: number): Promise<Buffer> {
  if (osPlatform() === 'win32') {
    return zipFileWindows(filePath, videoStoreLimit)
  }
  else {
    return zipFileUnix(filePath, videoStoreLimit)
  }
}

export async function zipFileUnix(filePath: string, videoStoreLimit?: number): Promise<Buffer> {
  return zipFolderParallel(filePath, { videoStoreLimit })
}

export async function zipFileWindows(filePath: string, videoStoreLimit?: number): Promise<Buffer> {
  log.info('Zipping file windows mode')
  return zipFolderParallel(filePath, { videoStoreLimit })
}

export function appAddHintMessage(appId: string): string {
  const pm = getPMAndCommand()
  return `App ${appId} does not exist, run first \`${pm.runner} @capgo/cli app add ${appId}\` to create it`
}

// The files backend rejects uploads for unknown apps with a `404 app_not_found` body
// (see client/functions/_backend/files/files.ts). Detect it from either a tus
// DetailedError (which exposes the raw response body) or a generic error message so we
// can surface the actionable `app add` hint instead of a raw tus error string.
export function isAppNotFoundError(error: unknown): boolean {
  const detailed = error as { originalResponse?: { getBody?: () => string } }
  const responseBody = detailed?.originalResponse?.getBody?.()
  const message = error instanceof Error ? error.message : String(error ?? '')
  return `${responseBody ?? ''} ${message}`.includes('app_not_found')
}

export async function uploadTUS(apikey: string, data: Buffer, orgId: string, appId: string, name: string, spinner: UploadSpinner, localConfig: CapgoConfig, chunkSize: number): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const upload = new tus.Upload(data as any, {
      endpoint: `${localConfig.hostFilesApi}/files/upload/attachments/`,
      // parallelUploads: multipart,
      chunkSize,
      retryDelays: [...TUS_UPLOAD_RETRY_DELAYS],
      metadataForPartialUploads: {
        filename: `orgs/${orgId}/apps/${appId}/${name}.zip`,
        filetype: 'application/gzip',
      },
      metadata: {
        filename: `orgs/${orgId}/apps/${appId}/${name}.zip`,
        filetype: 'application/zip',
      },
      headers: buildCliRequestHeaders({ Authorization: apikey }),
      // Callback for errors which cannot be fixed using retries
      onError(error) {
        log.error(`Error uploading bundle: ${error.message}`)
        // Turn the backend's `app_not_found` rejection into the actionable `app add`
        // hint instead of leaking a raw tus error string to the user.
        if (isAppNotFoundError(error)) {
          reject(new Error(appAddHintMessage(appId)))
          return
        }
        if (error instanceof tus.DetailedError) {
          const body = error.originalResponse?.getBody()
          const status = error.originalResponse?.getStatus()
          const url = error.originalRequest?.getURL()

          // Parse can throw on a non-JSON body (an HTML 502/504 page from a proxy),
          // so keep it inside the try and fall back to the raw body, then the tus
          // error message. An empty body used to collapse to the literal
          // "unknown error" and drop the status, URL, and body on the floor.
          const errorMsg = (() => {
            try {
              const jsonBody = JSON.parse(body || '{"error": "unknown error"}')
              return jsonBody.status || jsonBody.error || jsonBody.message || 'unknown error'
            }
            catch {
              return body || error.message
            }
          })()
          reject(new Error(`TUS upload failed (status ${status ?? 'unknown'}, url ${url ?? 'unknown'}): ${errorMsg}`))
        }
        else {
          reject(new Error(`TUS upload failed: ${error.message || error.toString()}`))
        }
      },
      // Callback for reporting upload progress
      onProgress(bytesUploaded, bytesTotal) {
        const percentage = ((bytesUploaded / bytesTotal) * 100).toFixed(2)
        spinner.message(`Uploaded ${percentage}%`)
      },
      // Callback for once the upload is completed
      onSuccess() {
        resolve(true)
      },
    })

    // Start the upload
    upload.start()
  })
}

export async function deletedFailedVersion(apikey: string, appId: string, name: string, options?: { apiHost?: string }): Promise<void> {
  const data = {
    app_id: appId,
    name,
  }
  const res = await invokeCapgoCliApi('private/delete_failed_version', {
    apikey,
    method: 'DELETE',
    body: data,
    apiHost: options?.apiHost,
  })

  if (res.error) {
    if (res.error instanceof CapgoApiHttpError) {
      const errorBody = await res.error.context.json().catch(() => ({})) as Record<string, any>
      throw new Error(errorBody.status || errorBody.message || JSON.stringify(errorBody))
    }
    throw new Error(res.error.message)
  }
}

export interface VersionManifestEntry {
  file_name: string
  s3_path: string
  file_hash: string
  file_size_receipt?: string
}

/**
 * Writes delta manifest rows through the backend (file_size stays 0 until R2 size lookup).
 * Prefer this over writing app_versions.manifest jsonb — old CLIs still use that legacy path.
 */
export async function setVersionManifest(
  apikey: string,
  appId: string,
  name: string,
  manifest: VersionManifestEntry[],
  options?: { apiHost?: string },
  manifestChecksum?: string,
): Promise<void> {
  const data = {
    app_id: appId,
    name,
    manifest,
    manifest_checksum: manifestChecksum,
  }
  const res = await invokeCapgoCliApiResultWithRetry(() => invokeCapgoCliApi<{ manifest_checksum?: string }>('private/set_manifest', {
    apikey,
    body: data,
    apiHost: options?.apiHost,
  }))

  if (res.error) {
    if (res.error instanceof CapgoApiHttpError) {
      const errorBody = await res.error.context.json().catch(() => ({})) as Record<string, any>
      throw new Error(errorBody.error || errorBody.status || errorBody.message || JSON.stringify(errorBody))
    }
    throw new Error(res.error.message)
  }
  if (manifestChecksum?.startsWith('mldsa65:') && res.data?.manifest_checksum !== manifestChecksum)
    throw new Error('Backend did not confirm the ML-DSA-65 manifest signature. Check backend support before publishing this bundle.')
}

type SendEventPayload = TrackOptions & { nonPersonTags?: Record<string, unknown> } & (
  | { notifyConsole: true, icon?: string }
  | { notifyConsole?: false, icon?: never }
)

export async function sendEvent(capgkey: string, payload: SendEventPayload, verbose?: boolean, signal?: AbortSignal, apiHost?: string, redirect?: RequestInit['redirect']): Promise<void> {
  const started = Date.now()
  const telemetryDisabled = isTruthyEnvValue(env.CAPGO_DISABLE_TELEMETRY) || isTruthyEnvValue(env.CAPGO_DISABLE_POSTHOG)
  if (telemetryDisabled && !payload.notifyConsole)
    return

  try {
    // Attach the global analytics props as nonPersonTags — event properties the
    // backend never writes as PostHog person properties ($set) — built
    // DEFENSIVELY: a fault while reading them degrades to the caller's tags and
    // must never drop the event. sendEvent is the single send path that
    // trackEvent() and every direct caller funnel through, so OS/version
    // segmentation stays complete. Caller-supplied nonPersonTags win on conflict.
    let globalProps = {}
    try {
      globalProps = getGlobalAnalyticsProps()
    }
    catch (enrichError) {
      if (verbose)
        log.error(`Failed to enrich event tags, sending caller tags only: ${formatError(enrichError)}`)
    }
    const enrichedPayload = {
      ...payload,
      nonPersonTags: { ...globalProps, ...(payload.nonPersonTags ?? {}) },
    }
    if (verbose) {
      log.info(`Get remove config: for ${payload.event}`)
    }
    // A resolved destination avoids rediscovering config in background workers.
    // Fetch config silently when needed so telemetry cannot interrupt terminal UIs.
    const hostApi = apiHost ?? (await getRemoteConfig(true, signal)).hostApi
    if (verbose) {
      log.info(`Sending analytics event: ${JSON.stringify(enrichedPayload)}`)
    }
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), 10000) // 10 seconds timeout
    // Keep the timeout active through body consumption, including on Node 20.0
    // where AbortSignal.any is unavailable.
    const onAbort = () => controller.abort(signal?.reason)
    if (signal?.aborted)
      onAbort()
    else
      signal?.addEventListener('abort', onAbort, { once: true })

    try {
      setupDebug('telemetry request started')
      const fetchResponse = await fetch(`${trimTrailingSlashes(hostApi)}/private/events`, {
        method: 'POST',
        body: JSON.stringify(enrichedPayload),
        headers: buildCliRequestHeaders({
          'Content-Type': 'application/json',
          'capgkey': capgkey,
        }),
        signal: controller.signal,
        redirect,
      })

      setupDebug('telemetry response received', { duration_ms: Date.now() - started, status: fetchResponse.status })
      if (!fetchResponse.ok) {
        controller.abort()
        throw new Error(`HTTP error! status: ${fetchResponse.status}`)
      }

      const response = await fetchResponse.json() as { error?: string }

      if (response.error && verbose) {
        log.error(`Failed to send analytics event: ${response.error}`)
      }
    }
    finally {
      clearTimeout(timeoutId)
      signal?.removeEventListener('abort', onAbort)
    }
  }
  catch (error) {
    setupDebug('telemetry request failed', { duration_ms: Date.now() - started, error: setupError(error) })
    if (verbose) {
      log.error('Failed to send Stats event details:')
      log.error(formatError(error))
    }
  }
}

export function show2FADeniedError(organizationName?: string): never {
  log.error(`\n🔐 Access Denied: Two-Factor Authentication Required`)
  log.error(`━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`)
  if (organizationName) {
    log.error(`\nThe organization "${organizationName}" requires all members to have 2FA enabled.`)
  }
  else {
    log.error(`\nThis organization requires all members to have 2FA enabled.`)
  }
  log.error(`\nTo regain access:`)
  log.error(`  1. Go to ${consoleWebUrl('/settings/account')}`)
  log.error(`  2. Enable Two-Factor Authentication on your account`)
  log.error(`  3. Try your command again`)
  log.error(`\nFor more information, visit: https://capgo.app/docs/webapp/2fa-enforcement/\n`)
  throw new Error('2FA required for this organization')
}

/** Capgo API selection for helpers that are not handed a CapgoClient. */
export interface CliHttpOptions {
  apiHost?: string
}

/** API key plus optional host: a CapgoClient, or command options before a client exists. */
export interface CapgoApiTarget {
  apikey: string
  apiHost?: string
  filesHost?: string
}

/** Call the Capgo API with a client's key and host. */
export async function invokeCliHttpFromClient<T>(
  client: CapgoApiTarget,
  path: string,
  options: {
    method?: string
    body?: unknown
    query?: Record<string, string | undefined>
    useFilesHost?: boolean
    signal?: AbortSignal
  } = {},
): Promise<{ data: T | null, error: Error | null }> {
  const method = (options.method ?? 'GET').toUpperCase()
  const query = options.query
    ? new URLSearchParams(
        Object.entries(options.query).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].length > 0),
      ).toString()
    : ''
  const resolvedPath = query ? `${path}?${query}` : path

  return invokeCapgoCliApi<T>(resolvedPath, {
    apikey: client.apikey,
    method,
    body: method === 'GET' || method === 'HEAD' ? undefined : options.body,
    apiHost: options.useFilesHost ? (client.filesHost ?? client.apiHost) : client.apiHost,
    useFilesHost: options.useFilesHost && !client.filesHost,
    signal: options.signal,
  })
}

/** Host options matching a Capgo client, for helpers that take CliHttpOptions. */
export function hostOptionsFromClient(client: CapgoClient): CliHttpOptions {
  return { apiHost: client.apiHost }
}

/**
 * Organizations visible to the API key. With `permission`, each row carries
 * `allowed`: whether the key holds that permission in the org.
 */
export async function fetchOrganizations(
  apikey: string,
  httpOptions: CliHttpOptions = {},
  permission?: string,
): Promise<Array<Organization & { allowed?: boolean }>> {
  const path = permission ? `private/cli/organizations?permission=${encodeURIComponent(permission)}` : 'private/cli/organizations'
  const { data, error } = await invokeCapgoCliApi<Array<Organization & { allowed?: boolean }>>(path, {
    apikey,
    method: 'GET',
    body: undefined,
    apiHost: httpOptions.apiHost,
  })

  if (error) {
    throw new Error(`Cannot get the list of organizations: ${formatError(error)}`, { cause: error })
  }

  return data ?? []
}

export interface CliOrganizationDetails {
  name: string
  management_email?: string
  created_by?: string
  enforcing_2fa: boolean
  password_policy_config: {
    enabled: boolean
    min_length: number
    require_uppercase: boolean
    require_number: boolean
    require_special: boolean
  } | null
  require_apikey_expiration: boolean
  max_apikey_expiration_days: number | null
  enforce_hashed_api_keys: boolean
}

export async function fetchCliOrganization(
  apikey: string,
  orgId: string,
  httpOptions: CliHttpOptions = {},
): Promise<CliOrganizationDetails> {
  const { data, error } = await invokeCapgoCliApi<CliOrganizationDetails>(
    `organization?orgId=${encodeURIComponent(orgId)}`,
    {
      apikey,
      method: 'GET',
      body: undefined,
      apiHost: httpOptions.apiHost,
    },
  )

  if (error || !data?.name) {
    throw new Error(`Cannot get organization details: ${formatError(error)}`, { cause: error })
  }

  return data
}

export async function getOrganizationListWithPermission(
  client: CapgoClient,
  apikey: string,
  permissionKey: string,
  httpOptions: CliHttpOptions = {},
): Promise<{ allOrganizations: Organization[], allowedOrganizations: Organization[] }> {
  let allOrganizations: Array<Organization & { allowed?: boolean }>
  try {
    allOrganizations = await fetchOrganizations(apikey, { apiHost: httpOptions.apiHost ?? client.apiHost }, permissionKey)
  }
  catch (error) {
    log.error('Cannot get the list of organizations - exiting')
    log.error(formatError(error))
    throw error
  }

  if (allOrganizations.length === 0) {
    log.error('Could not get organization please create an organization first')
    throw new Error('No organizations available')
  }

  const allowedOrganizations = allOrganizations.filter(org => org.allowed === true)

  if (allowedOrganizations.length === 0) {
    log.error(`Could not find organization with permission: ${permissionKey}`)
    throw new Error('Could not find organization with required permission')
  }

  return { allOrganizations, allowedOrganizations }
}

export async function getOrganizationWithPermission(
  client: CapgoClient,
  apikey: string,
  permissionKey: string,
): Promise<Organization> {
  const { allOrganizations, allowedOrganizations } = await getOrganizationListWithPermission(client, apikey, permissionKey)

  const organizationUidRaw = (allowedOrganizations.length > 1)
    ? await select({
        message: 'Please pick the organization that you want to insert to',
        options: allowedOrganizations.map((org) => {
          const twoFaWarning = (org.enforcing_2fa && !org['2fa_has_access']) ? ' ⚠️ (2FA required)' : ''
          return { value: org.gid, label: `${org.name}${twoFaWarning}` }
        }),
      })
    : allowedOrganizations[0].gid

  if (isCancel(organizationUidRaw)) {
    log.warn('Canceled organization selection, exiting')
    throw new CliUserError('Organization selection cancelled')
  }

  const organizationUid = organizationUidRaw as string
  const organization = allOrganizations.find(org => org.gid === organizationUid)!

  if (organization.enforcing_2fa && !organization['2fa_has_access']) {
    show2FADeniedError(organization.name)
  }

  log.info(`Using the organization "${organization.name}" as the app owner`)
  return organization
}

export async function resolveUserIdFromApiKey(
  client: CapgoClient,
  apikey: string,
  silent = false,
  httpOptions: CliHttpOptions = {},
) {
  const resolvedHttpOptions = { apiHost: httpOptions.apiHost ?? client.apiHost }
  const { data, error: userIdError } = await invokeCapgoCliApi<{ userId?: string }>('private/cli/identity', {
    apikey,
    method: 'GET',
    body: undefined,
    apiHost: resolvedHttpOptions.apiHost,
  })

  const userId = (data?.userId || '').toString()

  if (userIdError) {
    if (!silent)
      log.error(formatError(userIdError))
    throw userIdError
  }
  if (!userId) {
    if (!silent)
      log.error(`Capgo authentication failed: invalid Capgo API key or insufficient Capgo permissions.`)
    // Same status as the identity endpoint's 401 so callers classify both as a bad key.
    throw Object.assign(new Error('Capgo authentication failed: invalid Capgo API key or insufficient Capgo permissions.'), { status: 401 })
  }
  return userId
}

interface CliPermissionScope {
  orgId?: string | null
  appId?: string | null
  channelId?: number | null
}

/** Ask the backend which of these RBAC permissions the client key holds in one scope. */
export async function fetchCliPermissions(
  client: CapgoClient,
  permissionKeys: string[],
  scope: CliPermissionScope = {},
): Promise<Record<string, boolean>> {
  const { data, error } = await invokeCliHttpFromClient<{ permissions?: Record<string, boolean> }>(client, 'private/cli/permissions', {
    method: 'POST',
    body: {
      permissions: permissionKeys,
      org_id: scope.orgId ?? undefined,
      app_id: scope.appId ?? undefined,
      channel_id: scope.channelId ?? undefined,
    },
  })
  if (error)
    throw new Error(`Cannot check permissions ${permissionKeys.join(', ')}: ${await formatCapgoCliInvokeError(error)}`, { cause: error })
  return Object.fromEntries(permissionKeys.map(key => [key, data?.permissions?.[key] === true]))
}

export async function hasCliPermission(
  client: CapgoClient,
  _apikey: string,
  permissionKey: string,
  scope: CliPermissionScope = {},
  silent = false,
): Promise<boolean> {
  try {
    const permissions = await fetchCliPermissions(client, [permissionKey], scope)
    return permissions[permissionKey] === true
  }
  catch (error) {
    if (!silent) {
      log.error(`Cannot check permission ${permissionKey}`)
      log.error(formatError(error))
    }
    throw error
  }
}

export async function assertCliPermission(
  client: CapgoClient,
  apikey: string,
  permissionKey: string,
  scope: CliPermissionScope = {},
  options: {
    message?: string
    silent?: boolean
  } = {},
): Promise<void> {
  const allowed = await hasCliPermission(client, apikey, permissionKey, scope)
  if (allowed)
    return

  const message = options.message || `Insufficient permissions for ${permissionKey}`
  if (!options.silent)
    log.error(message)
  throw new CliUserError(`Insufficient permissions for ${permissionKey}`, {
    permissionKey,
    ...scope,
  })
}

export async function assertOrgPermission(
  client: CapgoClient,
  apikey: string,
  permissionKey: string,
  orgId: string,
  message: string,
  silent: boolean,
): Promise<void> {
  await resolveUserIdFromApiKey(client, apikey, silent)
  await assertCliPermission(client, apikey, permissionKey, { orgId }, { message, silent })
}

export async function getOrganizationId(
  apikey: string,
  appId: string,
  options?: { apiHost?: string },
) {
  const { data, error } = await invokeCapgoCliApi<{ owner_org?: string }>(`app/${encodeURIComponent(appId)}`, {
    apikey,
    method: 'GET',
    body: undefined,
    apiHost: options?.apiHost,
  })

  if (!data?.owner_org || error) {
    const cause = formatError(error)
    // Surface the underlying cause instead of discarding it — a bare
    // "Cannot get organization id" leaves both users and triage with no signal.
    log.error(`Cannot get organization id for app id ${appId}: ${cause}`)
    throw new CliUserError('Cannot get organization id for app', { appId, cause })
  }
  return data.owner_org
}

export function getHumanDate(createdA: string | null) {
  const date = new Date(createdA || '')
  return date.toLocaleString()
}

let pmProjectDir: string | undefined
let pm: PackageManagerType = 'npm'
let pmCommand: InstallCommand = 'install'
let pmRunner: PackageManagerRunner = 'npx'
export function getPMAndCommand() {
  const projectDir = findProjectRoot()
  if (pmProjectDir === projectDir)
    return { pm, command: pmCommand, installCommand: `${pm} ${pmCommand}`, runner: pmRunner }
  let dir = projectDir
  while (findPackageManagerType(dir, 'unknown') === 'unknown') {
    const parent = dirname(dir)
    if (parent === dir) {
      dir = projectDir
      break
    }
    dir = parent
  }
  pm = findPackageManagerType(dir, 'npm')
  pmCommand = findInstallCommand(pm)
  pmProjectDir = projectDir
  pmRunner = findPackageManagerRunner(dir)
  return { pm, command: pmCommand, installCommand: `${pm} ${pmCommand}`, runner: pmRunner }
}

export function setPMAndCommand(next: { pm: PackageManagerType, command: InstallCommand, runner: PackageManagerRunner }): void {
  pm = next.pm
  pmCommand = next.command
  pmRunner = next.runner
  pmProjectDir = findProjectRoot()
}

export function getNativeProjectResetAdvice(platformRunner: string, nativePlatform: 'ios' | 'android') {
  const nativeLabel = nativePlatform === 'ios' ? 'iOS' : 'Android'
  return {
    summary: `Best fix: recreate and sync ${nativeLabel} with this one-line command.`,
    command: `rm -rf ${nativePlatform} && ${platformRunner} cap add ${nativePlatform} && ${platformRunner} cap sync ${nativePlatform}`,
  }
}

const NATIVE_PLUGIN_FILE_CACHE_MAX_FILE_BYTES = 256 * 1024
const NATIVE_PLUGIN_FILE_CACHE_MAX_TOTAL_BYTES = 4 * 1024 * 1024

interface NativePluginWalkResult {
  hasNativeFiles: boolean
  hasPluginXml: boolean
  iosFiles: string[]
  androidFiles: string[]
  fingerprintFiles: string[]
}

function collectPlatformChecksumFiles(
  platformDir: string,
  platform: 'ios' | 'android',
  targetFiles: string[],
): void {
  const visitedDirs = new Set<string>()

  const walkPlatform = (currentDir: string, relativeDir: string): void => {
    try {
      const canonicalDir = realpathSync(currentDir)
      if (visitedDirs.has(canonicalDir))
        return
      visitedDirs.add(canonicalDir)
    }
    catch {
      return
    }

    let entries
    try {
      entries = readdirSync(currentDir, { withFileTypes: true })
    }
    catch {
      return
    }

    for (const entry of entries) {
      const fullPath = join(currentDir, entry.name)
      const relativePath = `${relativeDir}/${entry.name}`
      if (entry.isDirectory()) {
        walkPlatform(fullPath, relativePath)
        continue
      }

      if (nativeFileRegex.test(entry.name))
        targetFiles.push(fullPath)
      // Preserve duplicate inclusion of `ios/Package.swift` (both native source
      // and platform config) for bit-for-bit ios_checksum parity.
      if (platform === 'ios' && relativePath === 'ios/Package.swift')
        targetFiles.push(fullPath)
      else if (platform === 'android' && (relativePath === 'android/build.gradle' || relativePath === 'android/build.gradle.kts'))
        targetFiles.push(fullPath)
    }
  }

  walkPlatform(platformDir, platform)
}

/**
 * Walk a native plugin directory once and collect everything needed for:
 * 1. native source file detection (`hasNativeFiles`)
 * 2. iOS & Android platform checksums (`iosFiles`, `androidFiles`)
 * 3. `calculateNativeFingerprint` (`fingerprintFiles`, `hasPluginXml`)
 */
function inspectNativePluginDirectory(dependencyFolderPath: string, initialHasPluginXml: boolean): NativePluginWalkResult {
  let hasNativeFiles = false
  let hasPluginXml = initialHasPluginXml
  const iosFiles: string[] = []
  const androidFiles: string[] = []
  const fingerprintFiles: string[] = []

  const walk = (
    currentDir: string,
    relativeDir: string,
    platformBranch: 'ios' | 'android' | undefined,
    inNestedNodeModules: boolean,
    platformDir?: string,
  ): void => {
    const entries = readdirSync(currentDir, { withFileTypes: true })
    const rootEntryNames = !relativeDir ? new Set(entries.map(e => e.name)) : null
    for (const entry of entries) {
      const fullPath = join(currentDir, entry.name)
      const relativePath = relativeDir ? `${relativeDir}/${entry.name}` : entry.name

      if (!relativeDir) {
        if (entry.name === 'plugin.xml')
          hasPluginXml = true
        if (entry.name.endsWith('.podspec') || entry.name === 'Package.swift')
          iosFiles.push(fullPath)
        if (NATIVE_FINGERPRINT_IGNORED_ROOT_ENTRIES.has(entry.name))
          continue
      }

      const resolveRootPlatform = (name: string): 'ios' | 'android' | undefined => {
        if (name === 'ios' || name === 'android')
          return name
        const lower = name.toLowerCase()
        if (
          (lower === 'ios' || lower === 'android')
          && !rootEntryNames?.has(lower)
          && existsSync(join(dependencyFolderPath, lower))
        ) {
          return lower
        }
        return undefined
      }

      if (entry.isDirectory()) {
        const nextBranch = !relativeDir ? resolveRootPlatform(entry.name) : platformBranch
        const nextPlatformDir = !relativeDir && nextBranch && entry.name !== nextBranch
          ? join(dependencyFolderPath, nextBranch)
          : platformDir
            ? join(platformDir, entry.name)
            : undefined
        walk(fullPath, relativePath, nextBranch, inNestedNodeModules || entry.name === 'node_modules', nextPlatformDir)
        continue
      }

      // Preserve platform-root symlink traversal for checksums (`readdirSync(join(dep, platform))`
      // follows a symlinked `ios`/`android` root), while keeping the symlink entry in
      // `fingerprintFiles` so `calculateNativeFingerprint` matches standalone behavior.
      const symlinkPlatform = !relativeDir && entry.isSymbolicLink() ? resolveRootPlatform(entry.name) : undefined
      if (symlinkPlatform) {
        try {
          const platformRoot = join(dependencyFolderPath, symlinkPlatform)
          if (statSync(platformRoot).isDirectory())
            collectPlatformChecksumFiles(platformRoot, symlinkPlatform, symlinkPlatform === 'ios' ? iosFiles : androidFiles)
        }
        catch {
          // Ignore broken or inaccessible platform symlinks
        }
        fingerprintFiles.push(relativePath)
        continue
      }

      const isNativeSource = nativeFileRegex.test(entry.name)
      if (isNativeSource && !inNestedNodeModules)
        hasNativeFiles = true

      const platformFilePath = platformDir ? join(platformDir, entry.name) : fullPath
      if (platformBranch === 'ios') {
        if (isNativeSource)
          iosFiles.push(platformFilePath)
        // Preserve duplicate inclusion of `ios/Package.swift` (both native source
        // and platform config) for bit-for-bit ios_checksum parity.
        if (relativePath === 'ios/Package.swift' || (relativeDir.toLowerCase() === 'ios' && entry.name === 'Package.swift'))
          iosFiles.push(platformFilePath)
      }
      else if (platformBranch === 'android') {
        if (isNativeSource)
          androidFiles.push(platformFilePath)
        if (
          relativePath === 'android/build.gradle'
          || relativePath === 'android/build.gradle.kts'
          || (relativeDir.toLowerCase() === 'android' && (entry.name === 'build.gradle' || entry.name === 'build.gradle.kts'))
        )
          androidFiles.push(platformFilePath)
      }

      if (!NATIVE_FINGERPRINT_WEB_FILE_REGEX.test(relativePath))
        fingerprintFiles.push(relativePath)
    }
  }

  walk(dependencyFolderPath, '', undefined, false)

  return { hasNativeFiles, hasPluginXml, iosFiles, androidFiles, fingerprintFiles }
}

/**
 * Calculate checksum for a platform's collected native + config files and
 * populate a bounded file buffer cache so `calculateNativeFingerprint` can
 * reuse the already-read buffers without hitting disk a second time.
 */
function calculatePlatformChecksumFromFiles(
  dependencyFolderPath: string,
  files: string[],
  fileCache: Map<string, Buffer>,
  cacheBudget: { remaining: number },
): string | undefined {
  if (files.length === 0)
    return undefined

  const sortedFiles = [...files].sort((a, b) => a.localeCompare(b))
  const hash = createHash('sha256')

  for (const file of sortedFiles) {
    try {
      // Include relative path in hash to detect file renames/moves
      const relativePath = relative(dependencyFolderPath, file)
      hash.update(relativePath)
      // Include file content
      let content = fileCache.get(file)
      if (content === undefined) {
        content = readFileSync(file)
        if (content.byteLength <= NATIVE_PLUGIN_FILE_CACHE_MAX_FILE_BYTES && content.byteLength <= cacheBudget.remaining) {
          fileCache.set(file, content)
          cacheBudget.remaining -= content.byteLength
        }
      }
      hash.update(content)
    }
    catch {
      // Skip files that can't be read
    }
  }

  return hash.digest('hex')
}

// Collect every `node_modules` directory from `startDir` up to the filesystem
// root. This mirrors the parent-directory walk `getAllPackagesDependencies`
// uses to resolve versions, so that the existence check validates the same
// hoisted locations the enumeration reads from. Without this, dependencies
// hoisted to a monorepo/workspace root read as missing.
function getHoistedNodeModulesPaths(startDir: string): string[] {
  const paths: string[] = []
  let currentDir = startDir
  const root = path.parse(currentDir).root
  while (true) {
    paths.push(join(currentDir, 'node_modules'))
    if (currentDir === root)
      break
    const parentDir = dirname(currentDir)
    if (parentDir === currentDir)
      break
    currentDir = parentDir
  }
  return paths
}

export async function getLocalDependencies(packageJsonPath: string | undefined, nodeModulesString: string | undefined) {
  const nodeModules = nodeModulesString
    ? nodeModulesString
        .split(',')
        .map(nodeModulesPath => nodeModulesPath.trim())
        .filter(Boolean)
    : []

  const firstPackageJson = packageJsonPath
    ? packageJsonPath.split(',')[0].trim()
    : undefined
  const dir = !firstPackageJson ? findProjectRoot() : dirname(path.resolve(firstPackageJson))

  const files = packageJsonPath
    ? packageJsonPath.split(',').map(file => file.trim()).filter(Boolean)
    : [join(dir, PACKNAME)]

  const declaredDependencies = new Map<string, string>()
  try {
    for (const file of files) {
      if (!existsSync(file)) {
        const message = `Package.json at ${file} does not exist`
        log.error(message)
        throw new Error(message)
      }
    }
    for (const file of files) {
      const pkg = JSON.parse(readFileSync(file, 'utf-8'))
      for (const dependency in (pkg.dependencies ?? {})) {
        declaredDependencies.set(dependency, pkg.dependencies[dependency])
      }
      for (const dependency in (pkg.devDependencies ?? {})) {
        declaredDependencies.set(dependency, pkg.devDependencies[dependency])
      }
    }
  }
  catch (err) {
    log.error('Invalid package.json, JSON parsing failed')
    log.error(`json parse error: ${formatError(err)}`)
    throw err instanceof Error ? err : new Error('Invalid package.json')
  }

  const packageDirs = packageJsonPath
    ? files.map(file => dirname(resolve(file)))
    : [dir]
  const nodeModulesPaths = nodeModules.length === 0
    ? [...new Set(packageDirs.flatMap(getHoistedNodeModulesPaths))]
    : nodeModules

  const existingNodeModulesPaths = nodeModulesPaths.filter(modulePath => existsSync(modulePath))
  if (existingNodeModulesPaths.length === 0) {
    const pm = findPackageManagerType(dir, 'npm')
    const installCmd = findInstallCommand(pm)
    log.error(`Missing node_modules folder at ${nodeModulesPaths.join(', ')}, please run ${pm} ${installCmd}`)
    throw new Error('Missing node_modules folder')
  }

  let anyInvalid = false
  const dependenciesObject = Array.from(declaredDependencies.entries()).map(([key, declaredVersion]) => {
    let dependencyFound = false
    let hasNativeFiles = false
    let actualVersion: string | undefined
    const requestedVersion = typeof declaredVersion === 'string' ? declaredVersion : returnVersion(declaredVersion)
    let foundDependencyPath: string | undefined
    let foundPkgJson: Record<string, unknown> | null = null
    let walkResult: NativePluginWalkResult | undefined

    const lastModulePathIndex = existingNodeModulesPaths.length - 1
    for (let i = 0; i <= lastModulePathIndex; i++) {
      const modulePath = existingNodeModulesPaths[i]
      const dependencyFolderPath = join(modulePath, key)
      const pkgJsonPath = join(dependencyFolderPath, PACKNAME)
      let parsedPkgJson: Record<string, unknown> | null = null

      if (i === lastModulePathIndex) {
        // Fast path on the only/final node_modules dir: reading package.json
        // directly proves the package folder exists in a single syscall.
        try {
          const parsed = JSON.parse(readFileSync(pkgJsonPath, 'utf-8'))
          if (isRecord(parsed))
            parsedPkgJson = parsed
          dependencyFound = true
        }
        catch {
          if (!existsSync(dependencyFolderPath))
            continue
          dependencyFound = true
        }
      }
      else {
        if (!existsSync(dependencyFolderPath))
          continue
        dependencyFound = true
        try {
          const parsed = JSON.parse(readFileSync(pkgJsonPath, 'utf-8'))
          if (isRecord(parsed))
            parsedPkgJson = parsed
        }
        catch {
          // If we can't read the package.json, fall back to declared version below
        }
      }

      let hasPluginXml = false
      let declaresNative = packageDeclaresNativePlugin(parsedPkgJson)
      if (!declaresNative) {
        hasPluginXml = existsSync(join(dependencyFolderPath, 'plugin.xml'))
        declaresNative = hasPluginXml
      }

      // Skip leftover/empty folders or stub package.json files without a version
      // unless they declare a native plugin (e.g. a private linked plugin with no
      // version field, or a Cordova plugin with plugin.xml).
      const hasValidPackageVersion = Boolean(parsedPkgJson && typeof parsedPkgJson.version === 'string' && parsedPkgJson.version)
      if (!hasValidPackageVersion && !declaresNative)
        continue

      if (!declaresNative) {
        foundDependencyPath = dependencyFolderPath
        if (parsedPkgJson) {
          foundPkgJson = parsedPkgJson
          if (hasValidPackageVersion)
            actualVersion = parsedPkgJson.version as string
        }
        break
      }

      let candidateWalk: NativePluginWalkResult
      try {
        candidateWalk = inspectNativePluginDirectory(dependencyFolderPath, hasPluginXml)
      }
      catch (error) {
        log.error(`Error reading node_modules files for ${key} package in ${modulePath}`)
        log.error(formatError(error))
        throw error instanceof Error ? error : new Error(`Error reading node_modules files for ${key}`)
      }

      // If this folder declares a native plugin but has no native files (damaged/partial
      // install), remember it as a fallback and keep climbing in case a complete hoisted
      // copy exists in a parent node_modules.
      if (!candidateWalk.hasNativeFiles) {
        if (!foundDependencyPath) {
          foundDependencyPath = dependencyFolderPath
          foundPkgJson = parsedPkgJson
          walkResult = candidateWalk
          if (hasValidPackageVersion && parsedPkgJson)
            actualVersion = parsedPkgJson.version as string
        }
        continue
      }

      foundDependencyPath = dependencyFolderPath
      foundPkgJson = parsedPkgJson
      walkResult = candidateWalk
      hasNativeFiles = true
      if (hasValidPackageVersion && parsedPkgJson)
        actualVersion = parsedPkgJson.version as string

      break
    }

    if (!actualVersion) {
      for (const modulePath of existingNodeModulesPaths) {
        const version = readPackageJsonVersion(join(modulePath, key, PACKNAME))
        if (version) {
          actualVersion = version
          break
        }
      }
      actualVersion ??= returnVersion(declaredVersion)
    }

    if (!dependencyFound) {
      anyInvalid = true
      const pm = findPackageManagerType(dir, 'npm')
      const installCmd = findInstallCommand(pm)
      log.error(`Missing dependency ${key}, please run ${pm} ${installCmd}`)
      return { name: key, version: actualVersion, requested_version: requestedVersion }
    }

    // Calculate platform checksums and native fingerprint in one pass reusing the walk and file cache
    let ios_checksum: string | undefined
    let android_checksum: string | undefined
    let native_fingerprint: string | undefined
    if (hasNativeFiles && foundDependencyPath && walkResult) {
      const fileCache = new Map<string, Buffer>()
      const cacheBudget = { remaining: NATIVE_PLUGIN_FILE_CACHE_MAX_TOTAL_BYTES }
      ios_checksum = calculatePlatformChecksumFromFiles(foundDependencyPath, walkResult.iosFiles, fileCache, cacheBudget)
      android_checksum = calculatePlatformChecksumFromFiles(foundDependencyPath, walkResult.androidFiles, fileCache, cacheBudget)
      native_fingerprint = calculateNativeFingerprint(foundDependencyPath, {
        packageJson: foundPkgJson,
        files: walkResult.fingerprintFiles,
        hasPluginXml: walkResult.hasPluginXml,
        fileCache,
      })
    }

    return {
      name: key,
      version: actualVersion,
      requested_version: requestedVersion,
      native: hasNativeFiles,
      ios_checksum,
      android_checksum,
      native_fingerprint,
    }
  })

  if (anyInvalid || dependenciesObject.some(a => a.native === undefined)) {
    log.error('Missing dependencies or invalid dependencies')
    log.error('If you use monorepo, workspace or any special package manager you can use the --package-json [path,] and --node-modules [path,] options to make the command work properly')
    throw new Error('Missing dependencies or invalid dependencies')
  }

  return dependenciesObject as { name: string, version: string, requested_version?: string, native: boolean, ios_checksum?: string, android_checksum?: string, native_fingerprint?: string }[]
}

export async function getRemoteDependencies(
  apikey: string,
  appId: string,
  channel: string,
  httpOptions: CliHttpOptions = {},
): Promise<Map<string, NativePackage>> {
  const channelContext = await fetchChannelCompatibilityContext(
    { apikey, ...httpOptions },
    appId,
    channel,
  )

  if (!channelContext?.version)
    return convertNativePackages([])

  return convertNativePackages(channelContext.version.native_packages ?? [])
}

export async function getRemoteChecksums(
  apikey: string,
  appId: string,
  channel: string,
  httpOptions: CliHttpOptions = {},
  /** Keeps the full answer, so the compatibility check does not ask for it again. */
  answers?: Map<string, CurrentBundleResponse>,
) {
  const params = new URLSearchParams({
    app_id: appId,
    channel,
  })
  const { data, error } = await invokeCapgoCliApi<CurrentBundleResponse>(`channel/current-bundle?${params.toString()}`, {
    apikey,
    method: 'GET',
    body: undefined,
    apiHost: httpOptions.apiHost,
  })

  if (data && !error)
    answers?.set(channel, data)
  if (error || !data?.bundle_name)
    return null
  // The API returns the linked bundle checksum; older self-hosted backends need a bundle lookup.
  if (data.checksum !== undefined)
    return data.checksum

  // Missing bundle → null; other lookup failures propagate so checksum checks are not skipped.
  const version = await fetchBundleVersionRow(apikey, appId, data.bundle_name, httpOptions)
  return version?.checksum ?? null
}

export type { NativePackage } from './schemas/common'

export function convertNativePackages(nativePackages: NativePackage[]): Map<string, NativePackage> {
  if (!nativePackages) {
    log.error(`Error parsing native packages, perhaps the metadata does not exist in Capgo?`)
    throw new Error('Error parsing native packages')
  }

  // Validate each package using Zod schema
  for (const data of nativePackages) {
    const result = safeParseSchema(nativePackageSchema, data)
    if (!result.success) {
      const errorMsg = result.error.issues.map(i => `${(i.path ?? []).join('.')}: ${i.message}`).join(', ')
      log.error(`Invalid remote native package data: ${errorMsg}`)
      throw new Error(`Invalid remote native package data: ${errorMsg}`)
    }
  }

  const mappedRemoteNativePackages = new Map((nativePackages)
    .map(a => [a.name, a]))

  return mappedRemoteNativePackages
}

export type { Compatibility, CompatibilityDetails } from './schemas/common'

export function getAppId(appId: string | undefined, config: CapacitorConfig | undefined) {
  const finalAppId = appId || config?.plugins?.CapacitorUpdater?.appId || config?.appId
  return finalAppId
}

/**
 * Check if a package is compatible and return detailed reasons if not
 */
export function getCompatibilityDetails(pkg: Compatibility): CompatibilityDetails {
  const reasons: IncompatibilityReason[] = []

  // If no local version, it's compatible (remote-only package - being removed is ok for OTA)
  if (!pkg.localVersion) {
    return {
      compatible: true,
      reasons: [],
      message: 'Package only exists on remote (will be removed)',
    }
  }

  // If local version but no remote version, it's a new plugin
  if (!pkg.remoteVersion) {
    reasons.push('new_plugin')
    return {
      compatible: false,
      reasons,
      message: `New native plugin added (requires app store update)`,
    }
  }

  // Same native code under another version (docs or web code release): the installed
  // binary already has everything this package needs.
  if (hasSameNativeCode(pkg.localNativeFingerprint, pkg.remoteNativeFingerprint)) {
    return {
      compatible: true,
      reasons: [],
      message: pkg.localVersion === pkg.remoteVersion
        ? 'Compatible'
        : `version changed: ${pkg.remoteVersion} → ${pkg.localVersion}, same native code`,
    }
  }

  // Check version compatibility
  let versionsCompatible = false
  try {
    const localRange = parseRange(pkg.localVersion)
    const remoteRange = parseRange(pkg.remoteVersion)
    versionsCompatible = rangeIntersects(localRange, remoteRange)
  }
  catch {
    versionsCompatible = false
  }

  if (!versionsCompatible) {
    reasons.push('version_mismatch')
  }

  if (pkg.localRequestedVersion && pkg.remoteRequestedVersion && pkg.localRequestedVersion.trim() !== pkg.remoteRequestedVersion.trim()) {
    reasons.push('requested_version_changed')
  }

  // Check checksum changes (even if versions match, native code could have changed)
  const hasChecksum = (value: string | undefined) => typeof value === 'string' && value.trim().length > 0
  const iosChanged = hasChecksum(pkg.localIosChecksum) && hasChecksum(pkg.remoteIosChecksum) && pkg.localIosChecksum !== pkg.remoteIosChecksum
  const androidChanged = hasChecksum(pkg.localAndroidChecksum) && hasChecksum(pkg.remoteAndroidChecksum) && pkg.localAndroidChecksum !== pkg.remoteAndroidChecksum

  if (iosChanged && androidChanged) {
    reasons.push('both_platforms_changed')
  }
  else if (iosChanged) {
    reasons.push('ios_code_changed')
  }
  else if (androidChanged) {
    reasons.push('android_code_changed')
  }

  // One-sided platform checksums (CLI old↔new metadata). Still incompatible so a
  // real same-version native bump is not silently passed; message warns of CLI drift.
  const iosOneSided = hasChecksum(pkg.localIosChecksum) !== hasChecksum(pkg.remoteIosChecksum)
  const androidOneSided = hasChecksum(pkg.localAndroidChecksum) !== hasChecksum(pkg.remoteAndroidChecksum)
  if (iosOneSided || androidOneSided)
    reasons.push('platform_checksum_metadata_changed')

  const messages: string[] = []
  const isIncompatibleReason = (reason: IncompatibilityReason) => reason !== 'requested_version_changed'
  for (const reason of reasons) {
    switch (reason) {
      case 'version_mismatch':
        messages.push(`version changed: ${pkg.remoteVersion} → ${pkg.localVersion}`)
        break
      case 'requested_version_changed':
        messages.push(`requested version changed: ${pkg.remoteRequestedVersion ?? 'unknown'} → ${pkg.localRequestedVersion ?? 'unknown'}`)
        break
      case 'ios_code_changed':
        messages.push('iOS native code changed')
        break
      case 'android_code_changed':
        messages.push('Android native code changed')
        break
      case 'both_platforms_changed':
        messages.push('iOS and Android native code changed')
        break
      case 'platform_checksum_metadata_changed':
        messages.push('iOS/Android checksum metadata appeared or disappeared (may be Capgo CLI change — verify native code)')
        break
      case 'new_plugin':
        messages.push('new plugin (requires app store update)')
        break
      case 'removed_plugin':
        messages.push('plugin removed')
        break
    }
  }

  const isCompatible = !reasons.some(isIncompatibleReason)
  if (isCompatible) {
    return {
      compatible: true,
      reasons,
      message: messages.length > 0 ? messages.join(', ') : 'Compatible',
    }
  }

  return {
    compatible: false,
    reasons,
    message: messages.join(', '),
  }
}

/**
 * Simple compatibility check (backward compatible)
 */
export function isCompatible(pkg: Compatibility): boolean {
  return getCompatibilityDetails(pkg).compatible
}

export async function checkCompatibilityCloud(
  apikey: string,
  appId: string,
  channel: string,
  packageJsonPath: string | undefined,
  nodeModules: string | undefined,
  httpOptions: CliHttpOptions = {},
  /** Native packages of the channel bundle when the caller already loaded them. */
  remoteNativePackages?: NativePackage[],
  /** Local dependencies when the caller already resolved and memoized them. */
  preloadedLocalDependencies?: Awaited<ReturnType<typeof getLocalDependencies>>,
) {
  const dependenciesObject = preloadedLocalDependencies ?? await getLocalDependencies(packageJsonPath, nodeModules)
  const mappedRemoteNativePackages = remoteNativePackages
    ? convertNativePackages(remoteNativePackages)
    : await getRemoteDependencies(apikey, appId, channel, httpOptions)

  const finalDependencies: Compatibility[] = dependenciesObject
    .filter(a => !!a.native)
    .map((local) => {
      const remotePackage = mappedRemoteNativePackages.get(local.name)
      if (remotePackage) {
        return {
          name: local.name,
          localVersion: local.version,
          localRequestedVersion: local.requested_version,
          remoteVersion: remotePackage.version,
          remoteRequestedVersion: remotePackage.requested_version,
          localIosChecksum: local.ios_checksum,
          remoteIosChecksum: remotePackage.ios_checksum,
          localAndroidChecksum: local.android_checksum,
          remoteAndroidChecksum: remotePackage.android_checksum,
          localNativeFingerprint: local.native_fingerprint,
          remoteNativeFingerprint: remotePackage.native_fingerprint,
        }
      }

      return {
        name: local.name,
        localVersion: local.version,
        localRequestedVersion: local.requested_version,
        remoteVersion: undefined,
        localIosChecksum: local.ios_checksum,
        localAndroidChecksum: local.android_checksum,
        localNativeFingerprint: local.native_fingerprint,
      }
    })

  // Only include remote packages that are not in local for informational purposes
  // These won't affect compatibility
  const removeNotInLocal = [...mappedRemoteNativePackages]
    .filter(([remoteName]) => !dependenciesObject.some(a => a.name === remoteName))
    .map(([name, pkg]) => ({
      name,
      localVersion: undefined,
      remoteVersion: pkg.version,
      remoteRequestedVersion: pkg.requested_version,
      remoteIosChecksum: pkg.ios_checksum,
      remoteAndroidChecksum: pkg.android_checksum,
      remoteNativeFingerprint: pkg.native_fingerprint,
    }))

  finalDependencies.push(...removeNotInLocal)

  return {
    finalCompatibility: finalDependencies,
    localDependencies: dependenciesObject,
  }
}

export async function checkCompatibilityNativePackages(
  apikey: string,
  appId: string,
  channel: string,
  nativePackages: NativePackage[],
  httpOptions: CliHttpOptions = {},
) {
  const mappedRemoteNativePackages = await getRemoteDependencies(apikey, appId, channel, httpOptions)

  const finalDependencies: Compatibility[] = nativePackages
    .map((local) => {
      const remotePackage = mappedRemoteNativePackages.get(local.name)
      if (remotePackage) {
        return {
          name: local.name,
          localVersion: local.version,
          localRequestedVersion: local.requested_version,
          remoteVersion: remotePackage.version,
          remoteRequestedVersion: remotePackage.requested_version,
          localIosChecksum: local.ios_checksum,
          remoteIosChecksum: remotePackage.ios_checksum,
          localAndroidChecksum: local.android_checksum,
          remoteAndroidChecksum: remotePackage.android_checksum,
          localNativeFingerprint: local.native_fingerprint,
          remoteNativeFingerprint: remotePackage.native_fingerprint,
        }
      }

      return {
        name: local.name,
        localVersion: local.version,
        localRequestedVersion: local.requested_version,
        remoteVersion: undefined,
        localIosChecksum: local.ios_checksum,
        localAndroidChecksum: local.android_checksum,
        localNativeFingerprint: local.native_fingerprint,
      }
    })

  // Only include remote packages that are not in local for informational purposes
  // These won't affect compatibility
  const removeNotInLocal = [...mappedRemoteNativePackages]
    .filter(([remoteName]) => !nativePackages.some(a => a.name === remoteName))
    .map(([name, pkg]) => ({
      name,
      localVersion: undefined,
      remoteVersion: pkg.version,
      remoteRequestedVersion: pkg.requested_version,
      remoteIosChecksum: pkg.ios_checksum,
      remoteAndroidChecksum: pkg.android_checksum,
      remoteNativeFingerprint: pkg.native_fingerprint,
    }))

  finalDependencies.push(...removeNotInLocal)

  return {
    finalCompatibility: finalDependencies,
    localDependencies: nativePackages,
  }
}

export interface IosUpdaterSyncValidationResult {
  shouldCheck: boolean
  valid: boolean
  details: string[]
}

function readJsonFileSafely(filePath: string): Record<string, unknown> | null {
  if (!existsSync(filePath))
    return null

  try {
    return JSON.parse(readFileSync(filePath, 'utf-8'))
  }
  catch {
    return null
  }
}

function hasUpdaterInText(content: string | undefined): boolean {
  if (!content)
    return false
  return /@capgo\/capacitor-updater|CapgoCapacitorUpdater|CapacitorUpdaterPlugin/.test(content)
}

function hasUpdaterInCapacitorConfigJson(filePath: string): boolean {
  const config = readJsonFileSafely(filePath)
  if (!config)
    return false

  const packageClassList = config.packageClassList
  return Array.isArray(packageClassList) && packageClassList.includes('CapacitorUpdaterPlugin')
}

function resolvePackageJsonLocation(rootDir: string, packageJsonPath?: string): string {
  if (!packageJsonPath)
    return join(rootDir, PACKNAME)
  return path.isAbsolute(packageJsonPath) ? packageJsonPath : resolve(rootDir, packageJsonPath)
}

/**
 * Validate whether the iOS native project is correctly synced for capacitor-updater.
 *
 * `shouldCheck` is `false` when no iOS project is present or no updater signals are detected
 * (no dependency declaration, installed package, or native references). `shouldCheck` is `true`
 * as soon as any signal indicates updater should be wired, then both dependency definitions
 * (`Podfile` or SPM `Package.swift`) and generated native outputs (`Podfile.lock`,
 * `capacitor.plugins.json`, or `ios/App/App/capacitor.config.json`) must include
 * updater markers for `valid` to be `true`.
 */
export function validateIosUpdaterSync(
  rootDir: string = cwd(),
  packageJsonPath?: string,
): IosUpdaterSyncValidationResult {
  const packageJsonLocation = resolvePackageJsonLocation(rootDir, packageJsonPath)
  const projectRoot = path.basename(packageJsonLocation) === PACKNAME ? dirname(packageJsonLocation) : packageJsonLocation
  const iosAppPath = [join(projectRoot, 'ios', 'App'), join(rootDir, 'ios', 'App')]
    .find(candidate => existsSync(candidate))

  if (!iosAppPath) {
    return {
      shouldCheck: false,
      valid: true,
      details: [],
    }
  }

  const packageJson = readJsonFileSafely(packageJsonLocation)
  const dependencies = {
    ...(packageJson?.dependencies as Record<string, unknown> | undefined),
    ...(packageJson?.devDependencies as Record<string, unknown> | undefined),
    ...(packageJson?.optionalDependencies as Record<string, unknown> | undefined),
  }
  const updaterDeclaredInPackageJson = Object.hasOwn(dependencies, '@capgo/capacitor-updater')
  const updaterPresentInNodeModules = [projectRoot, rootDir]
    .some(baseDir => existsSync(join(baseDir, 'node_modules', '@capgo', 'capacitor-updater')))

  const podfilePath = join(iosAppPath, 'Podfile')
  const spmPackagePath = join(iosAppPath, 'CapApp-SPM', 'Package.swift')
  const podfileContent = existsSync(podfilePath) ? readFileSync(podfilePath, 'utf-8') : undefined
  const spmPackageContent = existsSync(spmPackagePath) ? readFileSync(spmPackagePath, 'utf-8') : undefined
  const hasDependencyEntry = hasUpdaterInText(podfileContent) || hasUpdaterInText(spmPackageContent)

  const podfileLockPath = join(iosAppPath, 'Podfile.lock')
  const capacitorPluginsPath = join(iosAppPath, 'App', 'capacitor.plugins.json')
  const capacitorConfigJsonPath = join(iosAppPath, 'App', 'capacitor.config.json')
  const podfileLockContent = existsSync(podfileLockPath) ? readFileSync(podfileLockPath, 'utf-8') : undefined
  const capacitorPluginsContent = existsSync(capacitorPluginsPath) ? readFileSync(capacitorPluginsPath, 'utf-8') : undefined
  const hasNativeProjectEntry = hasUpdaterInText(podfileLockContent)
    || hasUpdaterInText(capacitorPluginsContent)
    || hasUpdaterInCapacitorConfigJson(capacitorConfigJsonPath)

  const shouldCheck = updaterDeclaredInPackageJson
    || updaterPresentInNodeModules
    || hasDependencyEntry
    || hasNativeProjectEntry

  if (!shouldCheck) {
    return {
      shouldCheck: false,
      valid: true,
      details: [],
    }
  }

  const details: string[] = []
  if (!hasDependencyEntry) {
    details.push(`Missing @capgo/capacitor-updater in iOS dependency files (${podfilePath} or ${spmPackagePath})`)
  }
  if (!hasNativeProjectEntry) {
    details.push(`Missing @capgo/capacitor-updater in iOS native project outputs (${podfileLockPath}, ${capacitorPluginsPath}, or ${capacitorConfigJsonPath})`)
  }

  return {
    shouldCheck: true,
    valid: hasDependencyEntry && hasNativeProjectEntry,
    details,
  }
}

interface PromptAndSyncOptions {
  validateIosUpdater?: boolean
  packageJsonPath?: string
}

export type IosUpdaterSyncValidation = ReturnType<typeof validateIosUpdaterSync>

export function throwIfIosUpdaterSyncInvalid(
  syncValidation: IosUpdaterSyncValidation,
  platformRunner: string,
  onFailure?: () => void,
): void {
  if (!syncValidation.shouldCheck || syncValidation.valid)
    return

  const resetAdvice = getNativeProjectResetAdvice(platformRunner, 'ios')
  onFailure?.()
  log.error('Capgo iOS dependency sync verification failed.')
  for (const detail of syncValidation.details) {
    log.error(detail)
  }
  log.error('Stop here to avoid testing on a broken native iOS project.')
  log.warn(resetAdvice.summary)
  log.info(resetAdvice.command)
  throw new CliUserError(IOS_SYNC_VALIDATION_FAILED_MESSAGE)
}

export async function promptAndSyncCapacitor(
  isInit?: boolean,
  orgId?: string,
  apikey?: string,
  options?: PromptAndSyncOptions,
): Promise<void> {
  // Ask user if they want to sync with Capacitor
  const shouldSync = await confirmC({
    message: 'Would you like to sync your project with Capacitor now? This is recommended to ensure encrypted updates work properly.',
  })

  // Handle user cancellation
  if (isCancel(shouldSync)) {
    // For init flow, mark the cancellation
    if (isInit && orgId && apikey) {
      await sendCliEvent('onboarding-v2', orgId, apikey, 'canceled')
    }
    log.warn('Canceled Capacitor sync')
    throw new CliUserError('Capacitor sync cancelled')
  }

  if (shouldSync) {
    const pm = getPMAndCommand()
    const s = spinnerC()
    s.start('Running the command...')
    let syncError: unknown

    try {
      const child = runPackageRunner(pm.runner, ['cap', 'sync'], { stdio: 'pipe' })
      const result = await waitForCommandResult(child)
      if (!result.success)
        throw result.error ?? new Error('Capacitor sync failed')
    }
    catch (error) {
      syncError = error
      log.error(`Failed to run Capacitor sync: ${error}`)
      log.warn(`Please run "${pm.runner} cap sync" manually to ensure encrypted updates work properly`)
    }

    if (options?.validateIosUpdater) {
      throwIfIosUpdaterSyncInvalid(
        validateIosUpdaterSync(cwd(), options.packageJsonPath),
        pm.runner,
        () => s.stop('iOS sync check failed ❌'),
      )
    }

    if (syncError) {
      s.stop('Error')
      return
    }

    s.stop('Capacitor sync completed ✅')
  }
  else {
    const pm = getPMAndCommand()
    log.warn('⚠️  Important: If you upload encrypted bundles without syncing, updates will fail!')
    log.info(`Remember to run "${pm.runner} cap sync" before uploading encrypted bundles`)
  }
}
