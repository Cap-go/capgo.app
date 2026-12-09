/**
 * Bridge to the native cross-platform `capgo-ios-resign` Rust helper binary.
 *
 * Security model:
 * - Apple ID credentials stay strictly local on this machine and are piped to
 *   the helper over stdin (never CLI argv, never sent to Capgo servers).
 * - The local 7-day refresh tracker (`~/.capgo-credentials/ios-free-installs.json`,
 *   mode 0o600) stores ONLY non-secret metadata (bundle IDs, device UDID/name,
 *   local IPA path or build job ID, Apple ID email, expiry timestamp) — NEVER
 *   passwords or session tokens.
 */

import { execFileSync, spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

export interface IosConnectedDevice {
  udid: string
  name?: string | null
  productType?: string | null
  iosVersion?: string | null
  connection: 'usb' | 'network' | string
  deviceId: number
}

export interface IosResignProgressEvent {
  type: 'progress'
  stage: 'auth' | 'device' | 'signing' | 'uploading' | 'installing' | string
  percent: number
  message: string
}

export interface IosTwoFactorNumber {
  id: number
  numberWithDialCode: string
  lastTwoDigits: string
}

export interface IosTwoFactorPrompt {
  type: 'two_factor_required'
  sms: boolean
  unknown: boolean
  selectedNumberId?: number | null
  lastError?: string | null
  numbers: IosTwoFactorNumber[]
}

export type IosTwoFactorAnswer
  = | { action: 'submit', code: string }
    | { action: 'sms', numberId: number }
    | { action: 'devices' }
    | { action: 'resend' }
    | { action: 'abort' }

export interface IosResignErrorResult {
  ok: false
  errorCode: string
  message: string
  hint?: string
  devices?: IosConnectedDevice[]
}

export interface IosDevicesSuccessResult {
  ok: true
  devices: IosConnectedDevice[]
}

export interface IosInstallSuccessResult {
  ok: true
  bundleId: string
  signedBundleId: string
  appName: string
  teamId: string
  teamName?: string | null
  deviceUdid: string
  deviceName: string
  connection: string
  expiresAt: string
}

export interface IosResignSuccessResult {
  ok: true
  outputPath: string
  bundleId: string
  signedBundleId: string
  appName: string
  teamId: string
  teamName?: string | null
  expiresAt: string
}

export type IosDevicesResult = IosDevicesSuccessResult | IosResignErrorResult
export type IosInstallResult = IosInstallSuccessResult | IosResignErrorResult
export type IosResignResult = IosResignSuccessResult | IosResignErrorResult

export interface FreeIosInstallRecord {
  bundleId: string
  signedBundleId: string
  appName: string
  ipaPath?: string
  jobId?: string
  appId?: string
  deviceUdid: string
  deviceName: string
  appleId: string
  teamId: string
  installedAt: string
  expiresAt: string
}

export interface HelperRunHandlers {
  onProgress?: (event: IosResignProgressEvent) => void
  onTwoFactor?: (prompt: IosTwoFactorPrompt) => Promise<IosTwoFactorAnswer>
}

export function platformHelperPackageName(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string | null {
  const key = `${platform}-${arch}`
  switch (key) {
    case 'darwin-arm64':
    case 'darwin-x64':
    case 'linux-x64':
    case 'linux-arm64':
    case 'win32-x64':
      return `@capgo/cli-ios-resign-${key}`
    default:
      return null
  }
}

function findHelperViaRequire(reqFrom: string | URL, pkgName: string, binName: string): string | null {
  try {
    const req = createRequire(reqFrom)
    const pkgJsonPath = req.resolve(`${pkgName}/package.json`)
    const binPath = join(dirname(pkgJsonPath), 'bin', binName)
    return existsSync(binPath) ? binPath : null
  }
  catch {
    return null
  }
}

function collectGlobalNodeModulesDirs(
  platform: NodeJS.Platform,
  pathEnv: string | undefined,
  extraDirs?: string[],
): string[] {
  const dirs = new Set<string>()
  const add = (dir?: string | null) => {
    const trimmed = dir?.trim()
    if (trimmed)
      dirs.add(resolve(trimmed))
  }

  for (const dir of extraDirs ?? [])
    add(dir)

  const nodePath = process.env.NODE_PATH
  if (nodePath) {
    for (const entry of nodePath.split(delimiter))
      add(entry)
  }

  const npmPrefix = process.env.npm_config_prefix?.trim()
  if (npmPrefix)
    add(platform === 'win32' ? join(npmPrefix, 'node_modules') : join(npmPrefix, 'lib', 'node_modules'))

  // Sibling global node_modules for the active Node runtime (nvm, fnm, mise, Volta, Homebrew, system).
  const execDir = dirname(process.execPath)
  add(platform === 'win32' ? join(execDir, 'node_modules') : join(execDir, '..', 'lib', 'node_modules'))

  // Derive package roots from PATH entries (catches custom npm/pnpm/yarn prefixes on Windows & POSIX).
  if (pathEnv) {
    for (const entry of pathEnv.split(delimiter)) {
      const trimmed = entry.trim()
      if (!trimmed)
        continue
      add(platform === 'win32' ? join(trimmed, 'node_modules') : join(trimmed, '..', 'lib', 'node_modules'))
    }
  }

  const home = homedir()
  if (platform === 'win32') {
    if (process.env.APPDATA)
      add(join(process.env.APPDATA, 'npm', 'node_modules'))
  }
  else {
    add(join(home, '.npm-global', 'lib', 'node_modules'))
    add('/opt/homebrew/lib/node_modules')
    add('/usr/local/lib/node_modules')
  }

  const bunInstall = process.env.BUN_INSTALL?.trim() || join(home, '.bun')
  add(join(bunInstall, 'install', 'global', 'node_modules'))

  return [...dirs]
}

function findHelperInPackageRoots(roots: string[], pkgName: string, binName: string): string | null {
  const pkgSegments = pkgName.split('/')
  for (const root of roots) {
    const candidate = join(root, ...pkgSegments, 'bin', binName)
    if (existsSync(candidate))
      return candidate
  }
  return null
}

function findHelperOnPath(binName: string, pathEnv: string | undefined): string | null {
  if (!pathEnv)
    return null
  for (const dir of pathEnv.split(delimiter)) {
    const trimmed = dir.trim()
    if (!trimmed)
      continue
    const candidate = join(trimmed, binName)
    if (existsSync(candidate))
      return candidate
  }
  return null
}

function findHelperViaNpmGlobalRoot(pkgName: string, binName: string, platform: NodeJS.Platform): string | null {
  if (platform === 'win32')
    return null
  try {
    const npmRoot = execFileSync('npm', ['root', '-g'], {
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    if (!npmRoot)
      return null
    return findHelperInPackageRoots([npmRoot], pkgName, binName)
  }
  catch {
    return null
  }
}

export function resolveIosResignHelperPath(options?: {
  envPath?: string
  platform?: NodeJS.Platform
  arch?: string
  cwd?: string
  globalNodeModulesDirs?: string[]
  pathEnv?: string
  skipGlobalNpmLookup?: boolean
}): string | null {
  const envOverride = (options?.envPath ?? process.env.CAPGO_IOS_RESIGN_HELPER_PATH)?.trim()
  if (envOverride) {
    const resolved = resolve(envOverride)
    if (existsSync(resolved))
      return resolved
  }

  const platform = options?.platform ?? process.platform
  const arch = options?.arch ?? process.arch
  const ext = platform === 'win32' ? '.exe' : ''
  const binName = `capgo-ios-resign${ext}`
  const pathEnv = options?.pathEnv !== undefined ? options.pathEnv : process.env.PATH

  const pkgName = platformHelperPackageName(platform, arch)
  if (pkgName) {
    // 1. CLI's own module hierarchy (bundled / optionalDependencies / same-prefix install).
    const fromCli = findHelperViaRequire(import.meta.url, pkgName, binName)
    if (fromCli)
      return fromCli

    // 2. Current project's node_modules (e.g. `npm install -D @capgo/cli-ios-resign-...` with `npx @capgo/cli`).
    const cwd = options?.cwd ?? process.cwd()
    const fromCwd = findHelperViaRequire(join(cwd, 'package.json'), pkgName, binName)
    if (fromCwd)
      return fromCwd

    // 3. Global package manager node_modules directories (works with isolated `npx` caches).
    const globalRoots = options?.globalNodeModulesDirs ?? collectGlobalNodeModulesDirs(platform, pathEnv)
    const fromGlobal = findHelperInPackageRoots(globalRoots, pkgName, binName)
    if (fromGlobal)
      return fromGlobal
  }

  // 4. Native binary directly on PATH (e.g. `npm install -g` bin shim on POSIX, Homebrew, or `cargo install`).
  const fromPath = findHelperOnPath(binName, pathEnv)
  if (fromPath)
    return fromPath

  // 5. Fallback to `npm root -g` for custom global npm prefixes not covered by standard paths.
  if (pkgName && !options?.skipGlobalNpmLookup) {
    const fromNpmRoot = findHelperViaNpmGlobalRoot(pkgName, binName, platform)
    if (fromNpmRoot)
      return fromNpmRoot
  }

  // 6. Monorepo / local dev checkout fallback (supports built release or debug helper).
  const currentDir = dirname(fileURLToPath(import.meta.url))
  const candidates = [
    resolve(currentDir, '../../../cli-ios-resign/target/release', binName),
    resolve(currentDir, '../../../cli-ios-resign/target/debug', binName),
    resolve(currentDir, '../../../../cli-ios-resign/target/release', binName),
    resolve(currentDir, '../../../../cli-ios-resign/target/debug', binName),
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate))
      return candidate
  }

  return null
}

export function missingHelperErrorMessage(): string {
  const pkg = platformHelperPackageName()
  const installLine = pkg
    ? `Install the helper package globally (or in your project):\n  npm install -g ${pkg}`
    : `Your platform (${process.platform}-${process.arch}) does not have a prebuilt helper package.`
  return [
    'The local iOS re-sign helper binary (capgo-ios-resign) is not installed.',
    installLine,
    'Or build it locally from source (Rust required):',
    '  cargo build --release --manifest-path cli-ios-resign/Cargo.toml',
    '  CAPGO_IOS_RESIGN_HELPER_PATH=./cli-ios-resign/target/release/capgo-ios-resign npx @capgo/cli build ios install ...',
  ].join('\n')
}

export const UNSIGNED_IOS_STRIPPED_CREDENTIAL_KEYS = [
  'BUILD_CERTIFICATE_BASE64',
  'BUILD_PROVISION_PROFILE_BASE64',
  'APPLE_PROFILE_NAME',
  'P12_PASSWORD',
  'APP_STORE_CONNECT_TEAM_ID',
  'CAPGO_IOS_PROVISIONING_MAP',
  'APPLE_KEY_ID',
  'APPLE_ISSUER_ID',
  'APPLE_KEY_CONTENT',
  'FASTLANE_USER',
  'FASTLANE_APPLE_APPLICATION_SPECIFIC_PASSWORD',
  'APPLE_APP_ID',
] as const

export function stripUnsignedIosSigningKeys(
  credentials: Record<string, unknown>,
  sources?: Record<string, unknown>,
): void {
  for (const key of UNSIGNED_IOS_STRIPPED_CREDENTIAL_KEYS) {
    delete credentials[key]
    if (sources)
      delete sources[key]
  }
}

export function redactPassword(text: string, password?: string): string {
  if (!password)
    return text
  return text.split(password).join('[REDACTED]')
}

async function runHelperProcess<TResult extends { ok: boolean }>(
  binaryPath: string,
  args: string[],
  options?: {
    password?: string
    handlers?: HelperRunHandlers
  },
): Promise<TResult | IosResignErrorResult> {
  const password = options?.password
  const handlers = options?.handlers

  return new Promise((resolvePromise) => {
    const child = spawn(binaryPath, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        // Password is delivered exclusively over stdin JSON, never inherited env.
        CAPGO_APPLE_ID_PASSWORD: '',
      },
    })

    let stdoutBuf = ''
    let stderrBuf = ''
    let finalResult: (TResult | IosResignErrorResult) | null = null
    let settled = false
    let pendingTwoFactor: Promise<void> = Promise.resolve()

    const finish = (value: TResult | IosResignErrorResult) => {
      if (settled)
        return
      settled = true
      resolvePromise(value)
    }

    if (password !== undefined) {
      child.stdin.write(`${JSON.stringify({ type: 'credentials', password })}\n`)
    }
    else {
      child.stdin.end()
    }

    const handleLine = (rawLine: string) => {
      const line = rawLine.trim()
      if (!line)
        return
      let parsed: Record<string, unknown>
      try {
        parsed = JSON.parse(line) as Record<string, unknown>
      }
      catch {
        return
      }

      if (parsed.type === 'progress') {
        handlers?.onProgress?.(parsed as unknown as IosResignProgressEvent)
        return
      }

      if (parsed.type === 'two_factor_required') {
        const prompt = parsed as unknown as IosTwoFactorPrompt
        pendingTwoFactor = pendingTwoFactor.then(async () => {
          try {
            const answer: IosTwoFactorAnswer = handlers?.onTwoFactor
              ? await handlers.onTwoFactor(prompt)
              : { action: 'abort' }
            if (!child.stdin.destroyed && child.stdin.writable) {
              child.stdin.write(`${JSON.stringify({ type: 'two_factor_response', ...answer })}\n`)
            }
          }
          catch {
            if (!child.stdin.destroyed && child.stdin.writable) {
              child.stdin.write(`${JSON.stringify({ type: 'two_factor_response', action: 'abort' })}\n`)
            }
          }
        })
        return
      }

      if (typeof parsed.ok === 'boolean') {
        finalResult = parsed as unknown as TResult | IosResignErrorResult
        if (!child.stdin.destroyed && child.stdin.writable)
          child.stdin.end()
      }
    }

    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdoutBuf += chunk
      let newlineIdx = stdoutBuf.indexOf('\n')
      while (newlineIdx !== -1) {
        const line = stdoutBuf.slice(0, newlineIdx)
        stdoutBuf = stdoutBuf.slice(newlineIdx + 1)
        handleLine(line)
        newlineIdx = stdoutBuf.indexOf('\n')
      }
    })

    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      stderrBuf += chunk
    })

    child.on('error', (err) => {
      finish({
        ok: false,
        errorCode: 'HELPER_SPAWN_FAILED',
        message: redactPassword(`Failed to launch capgo-ios-resign helper: ${err.message}`, password),
      })
    })

    child.on('close', (code) => {
      if (stdoutBuf.trim())
        handleLine(stdoutBuf)

      void pendingTwoFactor.finally(() => {
        if (finalResult) {
          if (!finalResult.ok) {
            const err = finalResult as IosResignErrorResult
            finish({
              ...err,
              message: redactPassword(err.message, password),
            })
            return
          }
          finish(finalResult)
          return
        }
        const detail = redactPassword(stderrBuf.trim() || `Helper exited with status ${code ?? 'unknown'}`, password)
        finish({
          ok: false,
          errorCode: 'HELPER_PROTOCOL_ERROR',
          message: detail,
        })
      })
    })
  })
}

export async function runHelperDevices(binaryPath: string): Promise<IosDevicesResult> {
  return runHelperProcess<IosDevicesSuccessResult>(binaryPath, ['devices'])
}

export interface RunHelperInstallArgs {
  ipaPath: string
  appleId: string
  password: string
  udid?: string
  teamId?: string
  anisetteUrl?: string
  storageDir?: string
  revokeOldestCert?: boolean
  machineName?: string
}

export async function runHelperInstall(
  binaryPath: string,
  params: RunHelperInstallArgs,
  handlers?: HelperRunHandlers,
): Promise<IosInstallResult> {
  const args = ['install', '--ipa', params.ipaPath, '--apple-id', params.appleId]
  if (params.udid)
    args.push('--udid', params.udid)
  if (params.teamId)
    args.push('--team-id', params.teamId)
  if (params.anisetteUrl)
    args.push('--anisette-url', params.anisetteUrl)
  if (params.storageDir)
    args.push('--storage-dir', params.storageDir)
  if (params.revokeOldestCert)
    args.push('--revoke-oldest-cert')
  if (params.machineName)
    args.push('--machine-name', params.machineName)

  return runHelperProcess<IosInstallSuccessResult>(binaryPath, args, {
    password: params.password,
    handlers,
  })
}

export interface RunHelperResignArgs {
  ipaPath: string
  outputPath: string
  appleId: string
  password: string
  udid?: string
  deviceName?: string
  teamId?: string
  anisetteUrl?: string
  storageDir?: string
  revokeOldestCert?: boolean
  machineName?: string
}

export async function runHelperResign(
  binaryPath: string,
  params: RunHelperResignArgs,
  handlers?: HelperRunHandlers,
): Promise<IosResignResult> {
  const args = ['resign', '--ipa', params.ipaPath, '--output', params.outputPath, '--apple-id', params.appleId]
  if (params.udid)
    args.push('--udid', params.udid)
  if (params.deviceName)
    args.push('--device-name', params.deviceName)
  if (params.teamId)
    args.push('--team-id', params.teamId)
  if (params.anisetteUrl)
    args.push('--anisette-url', params.anisetteUrl)
  if (params.storageDir)
    args.push('--storage-dir', params.storageDir)
  if (params.revokeOldestCert)
    args.push('--revoke-oldest-cert')
  if (params.machineName)
    args.push('--machine-name', params.machineName)

  return runHelperProcess<IosResignSuccessResult>(binaryPath, args, {
    password: params.password,
    handlers,
  })
}

// ---------------------------------------------------------------------------
// Local 7-day free-Apple-ID install tracker (non-secret metadata only)
// ---------------------------------------------------------------------------

export function getFreeIosInstallsRegistryPath(overridePath?: string): string {
  if (overridePath?.trim())
    return resolve(overridePath.trim())
  const envPath = process.env.CAPGO_IOS_FREE_INSTALLS_PATH?.trim()
  if (envPath)
    return resolve(envPath)
  return join(homedir(), '.capgo-credentials', 'ios-free-installs.json')
}

export function getFreeIosIpaCacheDir(overrideDir?: string): string {
  if (overrideDir?.trim())
    return resolve(overrideDir.trim())
  return join(homedir(), '.capgo-credentials', 'ios-free-ipas')
}

export function loadFreeIosInstalls(registryPath?: string): FreeIosInstallRecord[] {
  const filePath = getFreeIosInstallsRegistryPath(registryPath)
  if (!existsSync(filePath))
    return []
  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf8')) as unknown
    if (!Array.isArray(raw))
      return []
    return raw.filter((item): item is FreeIosInstallRecord => (
      typeof item === 'object'
      && item !== null
      && typeof (item as FreeIosInstallRecord).bundleId === 'string'
      && typeof (item as FreeIosInstallRecord).deviceUdid === 'string'
      && typeof (item as FreeIosInstallRecord).expiresAt === 'string'
    ))
  }
  catch {
    return []
  }
}

export function recordFreeIosInstall(record: FreeIosInstallRecord, registryPath?: string): FreeIosInstallRecord[] {
  const filePath = getFreeIosInstallsRegistryPath(registryPath)
  const dir = dirname(filePath)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  try {
    chmodSync(dir, 0o700)
  }
  catch {
    // Windows does not enforce POSIX modes.
  }

  const existing = loadFreeIosInstalls(filePath).filter(
    entry => !(entry.bundleId === record.bundleId && entry.deviceUdid === record.deviceUdid),
  )
  const next = [record, ...existing]
  writeFileSync(filePath, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 })
  try {
    chmodSync(filePath, 0o600)
  }
  catch {
    // Ignore on platforms without POSIX chmod.
  }
  return next
}

export interface ExpiryStatus {
  expired: boolean
  expiringSoon: boolean
  hoursRemaining: number
  label: string
}

export function computeExpiryStatus(expiresAtIso: string, nowMs: number = Date.now()): ExpiryStatus {
  const expiresMs = Date.parse(expiresAtIso)
  if (Number.isNaN(expiresMs)) {
    return { expired: true, expiringSoon: true, hoursRemaining: 0, label: 'unknown expiry' }
  }
  const diffHours = (expiresMs - nowMs) / (1000 * 60 * 60)
  if (diffHours <= 0) {
    return { expired: true, expiringSoon: true, hoursRemaining: 0, label: 'expired' }
  }
  const days = Math.floor(diffHours / 24)
  const hours = Math.floor(diffHours % 24)
  const label = days > 0 ? `${days}d ${hours}h left` : `${Math.max(1, hours)}h left`
  return {
    expired: false,
    expiringSoon: diffHours <= 48,
    hoursRemaining: Math.round(diffHours * 10) / 10,
    label,
  }
}
