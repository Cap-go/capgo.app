import { spawnCommandSync } from '../init/command-execution'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { cwd, version as nodeVersion } from 'node:process'
import { platform, version } from 'node:os'
import { findInstallCommand, findPackageManagerRunner, findPackageManagerType } from '@capgo/find-package-manager'
import { confirm, isCancel, log, select, spinner } from '@clack/prompts'
import { canParse, lessThan, parse } from '@std/semver'
import pack from '../../package.json'
import type { IosSimulatorCompatibility } from '../run/ios-compatibility'
import { trackEvent } from '../analytics/track'
import { getPlatformDirFromCapacitorConfig } from '../build/platform-paths'
import { checkIosSimulatorCompatibility, formatIosSimulatorGuidance } from '../run/ios-compatibility'
import { CliUserError } from '../shared/cli-user-error'
import { canPromptInteractively, findProjectRoot, getAllPackagesDependencies, getAppId, getBundleVersion, getConfig, getPMAndCommand, NO_CAPACITOR_CONFIG_MESSAGE } from '../utils'
import { detectIosDependencyManager, formatCocoaPodsReadOnlyWarning, usesCocoaPods } from '../utils/ios-dependency-manager'
import { getLatestVersion } from '../utils/latest-version'

export const OUTDATED_DEPENDENCIES_ERROR = 'Some dependencies are not up to date'

export interface OutdatedDependency {
  name: string
  installed: string
  latest: string
}

export type DoctorUpdateChoice = 'capgo-only' | 'all' | 'skip'

async function getLatestDependencies(installedDependencies: Record<string, string>) {
  const latestDependencies: Record<string, string> = {}
  const keys = Object.keys(installedDependencies)
  const versions = await Promise.all(keys.map(dependency => getLatestVersion(dependency)))

  versions.forEach((v, index) => {
    if (v)
      latestDependencies[keys[index]] = v
  })

  return latestDependencies
}

async function getInstalledDependencies(packageJson?: string) {
  const projectRoot = resolveDoctorProjectRoot(packageJson)
  const dependencies = await getAllPackagesDependencies(projectRoot, packageJson)
  const installedDependencies: Record<string, string> = {
    '@capgo/cli': pack.version,
  }

  for (const [dependency, depVersion] of dependencies) {
    if (dependency.startsWith('@capgo/') || dependency.startsWith('@capawesome/') || dependency.startsWith('capacitor'))
      installedDependencies[dependency] = depVersion
  }

  return installedDependencies
}

interface DoctorInfoOptions {
  packageJson?: string
}

export function parseDoctorPackageJsonPaths(packageJson?: string): string[] | undefined {
  if (!packageJson)
    return undefined

  const paths = packageJson.split(',').map(path => path.trim()).filter(Boolean)
  return paths.length > 0 ? paths : undefined
}

export function resolveDoctorProjectRoot(packageJson?: string): string {
  const paths = parseDoctorPackageJsonPaths(packageJson)
  if (!paths)
    return findProjectRoot()

  return dirname(paths[0])
}

function readDeclaredDependencyNames(packageJsonPath: string): Set<string> {
  const pkg = JSON.parse(readFileSync(packageJsonPath, 'utf-8')) as {
    dependencies?: Record<string, string>
    devDependencies?: Record<string, string>
  }
  return new Set([
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.devDependencies ?? {}),
  ])
}

export function groupOutdatedPackagesByPackageJson(
  packageJsonPaths: string[],
  packages: OutdatedDependency[],
  readDeclaredNames: (packageJsonPath: string) => Set<string> = readDeclaredDependencyNames,
): { packageJsonPath: string, packages: OutdatedDependency[] }[] {
  const groups: { packageJsonPath: string, packages: OutdatedDependency[] }[] = []
  const declaredInAnyManifest = new Set<string>()

  for (const packageJsonPath of packageJsonPaths) {
    const declared = readDeclaredNames(packageJsonPath)
    const packagesForManifest = packages.filter(dep => declared.has(dep.name))
    if (packagesForManifest.length === 0)
      continue

    groups.push({ packageJsonPath, packages: packagesForManifest })
    for (const dep of packagesForManifest)
      declaredInAnyManifest.add(dep.name)
  }

  const unassigned = packages.filter(dep => !declaredInAnyManifest.has(dep.name))
  if (unassigned.length > 0 && packageJsonPaths[0])
    groups.push({ packageJsonPath: packageJsonPaths[0], packages: unassigned })

  return groups
}

export function shellQuotePath(path: string, shellPlatform: NodeJS.Platform = platform()): string {
  if (shellPlatform === 'win32')
    return `"${path.replace(/"/g, '""')}"`

  return `'${path.replaceAll('\'', '\'\\\'\'')}'`
}

export function formatDoctorInstallHint(
  projectRoot: string,
  installCommand: string,
  shellPlatform: NodeJS.Platform = platform(),
): string {
  if (shellPlatform === 'win32')
    return `cd /d ${shellQuotePath(projectRoot, shellPlatform)} && ${installCommand}`

  return `(cd ${shellQuotePath(projectRoot, shellPlatform)} && ${installCommand})`
}

export function buildOutdatedInstallCommandsForDoctor(
  packageJson: string | undefined,
  packages: OutdatedDependency[],
  readDeclaredNames?: (packageJsonPath: string) => Set<string>,
  shellPlatform: NodeJS.Platform = platform(),
): string {
  const packageJsonPaths = parseDoctorPackageJsonPaths(packageJson)
  if (!packageJsonPaths || packageJsonPaths.length <= 1) {
    const projectRoot = resolveDoctorProjectRoot(packageJson)
    return buildOutdatedInstallCommand(getPMAndCommandForDir(projectRoot), packages)
  }

  return groupOutdatedPackagesByPackageJson(packageJsonPaths, packages, readDeclaredNames)
    .map(({ packageJsonPath, packages: groupPackages }) => {
      const projectRoot = dirname(packageJsonPath)
      const pm = getPMAndCommandForDir(projectRoot)
      return formatDoctorInstallHint(projectRoot, buildOutdatedInstallCommand(pm, groupPackages), shellPlatform)
    })
    .join('\n')
}

export function runOutdatedDependencyUpdatesForDoctor(
  packageJson: string | undefined,
  packages: OutdatedDependency[],
  readDeclaredNames?: (packageJsonPath: string) => Set<string>,
): void {
  const packageJsonPaths = parseDoctorPackageJsonPaths(packageJson)
  if (!packageJsonPaths || packageJsonPaths.length <= 1) {
    const projectRoot = resolveDoctorProjectRoot(packageJson)
    runOutdatedDependencyUpdates(getPMAndCommandForDir(projectRoot), packages, projectRoot)
    return
  }

  for (const { packageJsonPath, packages: groupPackages } of groupOutdatedPackagesByPackageJson(packageJsonPaths, packages, readDeclaredNames)) {
    const projectRoot = dirname(packageJsonPath)
    runOutdatedDependencyUpdates(getPMAndCommandForDir(projectRoot), groupPackages, projectRoot)
  }
}

export function getPMAndCommandForDir(projectRoot: string) {
  const pm = findPackageManagerType(projectRoot, 'npm')
  const command = findInstallCommand(pm)
  const runner = findPackageManagerRunner(projectRoot)
  return { pm, command, installCommand: `${pm} ${command}`, runner }
}

export interface DoctorRecoveryResult {
  recovered: boolean
  remainingOutdated: OutdatedDependency[]
}

export function listOutdatedDependencies(
  installed: Record<string, string>,
  latest: Record<string, string>,
): OutdatedDependency[] {
  const outdated: OutdatedDependency[] = []
  for (const name of Object.keys(installed)) {
    const have = installed[name]
    const want = latest[name]
    if (have && want && isOlderThanLatest(have, want))
      outdated.push({ name, installed: have, latest: want })
  }
  return outdated
}

/**
 * Only a version behind the registry's latest is outdated. A newer one (a
 * release built before npm approves its staged publish, a prerelease, a local
 * build) is not. Unparseable versions keep the plain inequality check.
 */
function isOlderThanLatest(installed: string, latest: string): boolean {
  if (installed === latest)
    return false
  if (!canParse(installed) || !canParse(latest))
    return true
  return lessThan(parse(installed), parse(latest))
}

export function partitionOutdatedDependencies(outdated: OutdatedDependency[]): {
  capgo: OutdatedDependency[]
  other: OutdatedDependency[]
} {
  const capgo: OutdatedDependency[] = []
  const other: OutdatedDependency[] = []
  for (const dep of outdated) {
    if (dep.name.startsWith('@capgo/'))
      capgo.push(dep)
    else
      other.push(dep)
  }
  return { capgo, other }
}

export function packagesForDoctorUpdateChoice(
  choice: DoctorUpdateChoice,
  capgo: OutdatedDependency[],
  other: OutdatedDependency[],
): OutdatedDependency[] {
  if (choice === 'skip')
    return []
  if (choice === 'all')
    return [...capgo, ...other]
  return capgo
}

export function buildOutdatedInstallCommand(
  pm: ReturnType<typeof getPMAndCommand>,
  packages: OutdatedDependency[],
): string {
  const specs = packages.map(dep => `${dep.name}@latest`).join(' ')
  return `${pm.installCommand} ${specs}`.trim()
}

function formatSpawnOutput(output: string | Buffer | null | undefined): string {
  if (!output)
    return ''
  return typeof output === 'string' ? output : output.toString('utf8')
}

export function runOutdatedDependencyUpdates(
  pm: ReturnType<typeof getPMAndCommand>,
  packages: OutdatedDependency[],
  projectRoot: string,
): void {
  if (packages.length === 0)
    return

  const [command, ...baseArgs] = pm.installCommand.split(/\s+/).filter(Boolean)
  if (!command)
    throw new Error('Cannot determine package manager install command')

  const specs = packages.map(dep => `${dep.name}@latest`)
  const result = spawnCommandSync(command, [...baseArgs, ...specs], {
    stdio: 'pipe',
    cwd: projectRoot,
  })

  if (result.error || result.status !== 0) {
    const output = [formatSpawnOutput(result.stdout), formatSpawnOutput(result.stderr)]
      .map(text => text.trim())
      .filter(Boolean)
      .join('\n')
    const outputDetails = output ? `\n${output}` : ''
    const message = `Dependency update failed with code ${result.status ?? 'unknown'}${outputDetails}`
    throw result.error ?? new Error(message)
  }
}

export function computeDoctorAnalyticsTags(
  installed: Record<string, string>,
  latest: Record<string, string>,
): { is_outdated: boolean, dependency_count: number, outdated_count: number } {
  const outdated = listOutdatedDependencies(installed, latest)
  return {
    is_outdated: outdated.length > 0,
    dependency_count: Object.keys(installed).length,
    outdated_count: outdated.length,
  }
}

function logOutdatedDependencyTable(outdated: OutdatedDependency[]) {
  log.warn('\x1B[31m🚨 Some dependencies are not up to date\x1B[0m')
  for (const dep of outdated)
    log.warn(`   ${dep.name}: ${dep.installed} → ${dep.latest}`)
}

function throwOutdatedDependenciesError(packageJson: string | undefined, outdated: OutdatedDependency[], silent: boolean) {
  if (!silent && outdated.length > 0)
    log.info(`Run:\n${buildOutdatedInstallCommandsForDoctor(packageJson, outdated)}`)
  throw new Error(OUTDATED_DEPENDENCIES_ERROR)
}

async function promptDoctorUpdateChoice(capgo: OutdatedDependency[], other: OutdatedDependency[]): Promise<DoctorUpdateChoice> {
  if (capgo.length > 0 && other.length === 0) {
    const shouldUpdate = await confirm({
      message: 'Update outdated @capgo/* packages now?',
      initialValue: true,
    })
    if (isCancel(shouldUpdate))
      return 'skip'
    return shouldUpdate ? 'capgo-only' : 'skip'
  }

  if (capgo.length === 0 && other.length > 0) {
    const choice = await select({
      message: 'Outdated Capacitor-related packages detected. How do you want to proceed?',
      options: [
        { value: 'all', label: 'Update all listed packages now' },
        { value: 'skip', label: 'Skip (doctor will fail)' },
      ],
    })
    if (isCancel(choice))
      return 'skip'
    return choice as DoctorUpdateChoice
  }

  const choice = await select({
    message: 'Outdated dependencies detected. How do you want to proceed?',
    options: [
      { value: 'capgo-only', label: 'Update @capgo/* packages only (recommended)' },
      { value: 'all', label: 'Update all listed packages' },
      { value: 'skip', label: 'Skip (doctor will fail)' },
    ],
  })
  if (isCancel(choice))
    return 'skip'
  return choice as DoctorUpdateChoice
}

async function maybeRecoverOutdatedDependencies(
  outdated: OutdatedDependency[],
  options: DoctorInfoOptions,
  silent: boolean,
): Promise<DoctorRecoveryResult> {
  if (!canPromptInteractively({ silent }))
    return { recovered: false, remainingOutdated: outdated }

  const { capgo, other } = partitionOutdatedDependencies(outdated)
  const choice = await promptDoctorUpdateChoice(capgo, other)
  const packagesToUpdate = packagesForDoctorUpdateChoice(choice, capgo, other)

  if (packagesToUpdate.length === 0)
    return { recovered: false, remainingOutdated: outdated }

  const installCommand = buildOutdatedInstallCommandsForDoctor(options.packageJson, packagesToUpdate)
  const s = spinner()
  s.start(`Running: ${installCommand.split('\n')[0]}`)

  try {
    runOutdatedDependencyUpdatesForDoctor(options.packageJson, packagesToUpdate)
    s.stop('Dependencies updated')
  }
  catch (error) {
    s.stop('Dependency update failed')
    log.error(error instanceof Error ? error.message : String(error))
    log.info(`Run manually: ${installCommand}`)
    return { recovered: false, remainingOutdated: outdated }
  }

  const installedAfterUpdate = await getInstalledDependencies(options.packageJson)
  const latestAfterUpdate = await getLatestDependencies(installedAfterUpdate)
  const stillOutdated = listOutdatedDependencies(installedAfterUpdate, latestAfterUpdate)

  if (stillOutdated.length === 0) {
    void trackEvent({
      channel: 'cli-usage',
      event: 'CLI Recovered Outdated Dependencies',
      tags: { recovery: 'update', outdated_count: outdated.length },
    })
    log.success('\x1B[32m✅ All dependencies are up to date after update\x1B[0m')
    return { recovered: true, remainingOutdated: [] }
  }

  logOutdatedDependencyTable(stillOutdated)
  return { recovered: false, remainingOutdated: stillOutdated }
}

export async function getInfoInternal(options: DoctorInfoOptions, silent = false) {
  if (!silent)
    log.warn(' 💊   Capgo Doctor  💊')

  const extConfig = await getConfig(silent).catch((error: unknown) => {
    // Agents call doctor from the wrong folder far more often than from an uninitialized app.
    // Only for a missing file: a config that fails to load carries its cause in context.
    if (silent && error instanceof CliUserError && error.message === NO_CAPACITOR_CONFIG_MESSAGE && !error.context)
      throw new CliUserError(`No capacitor config file found in ${cwd()}. Run doctor from the Capacitor app folder (MCP: pass projectDir) or run \`cap init\` there.`)
    throw error
  })
  const pkgVersion = getBundleVersion('', options.packageJson)
  const appVersion = extConfig?.config?.plugins?.CapacitorUpdater?.version || pkgVersion
  const appName = extConfig?.config?.appName || ''
  const appId = getAppId('', extConfig?.config)
  const webDir = extConfig?.config?.webDir || ''
  const projectDir = resolveDoctorProjectRoot(options.packageJson)
  const iosDir = getPlatformDirFromCapacitorConfig(extConfig?.config, 'ios')
  const iosSimulatorCompatibility: IosSimulatorCompatibility = existsSync(resolve(projectDir, iosDir))
    ? checkIosSimulatorCompatibility(projectDir)
    : { kind: 'unaffected' }
  if (iosSimulatorCompatibility.kind === 'unsupported') {
    const guidance = formatIosSimulatorGuidance(iosSimulatorCompatibility)
    if (!silent)
      log.error(guidance)
    throw new CliUserError(guidance)
  }

  const iosDependencyManager = detectIosDependencyManager(projectDir, extConfig?.config)

  if (!silent) {
    log.info(` App Name: ${appName}`)
    log.info(` App ID: ${appId}`)
    log.info(` App Version: ${appVersion}`)
    log.info(` Web Dir: ${webDir}`)
    log.info(` OS: ${platform()} ${version()}`)
    log.info(` Node: ${nodeVersion}`)
    if (iosDependencyManager !== 'none')
      log.info(` iOS dependency manager: ${iosDependencyManager === 'spm' ? 'Swift Package Manager' : iosDependencyManager === 'mixed' ? 'CocoaPods + Swift Package Manager' : 'CocoaPods'}`)
    if (usesCocoaPods(iosDependencyManager))
      log.warn(`\x1B[33m⚠️  ${formatCocoaPodsReadOnlyWarning(iosDependencyManager)}\x1B[0m`)
    log.info(' Installed Dependencies:')
  }

  let installedDependencies = await getInstalledDependencies(options.packageJson)

  if (Object.keys(installedDependencies).length === 0) {
    if (!silent)
      log.warning('\x1B[31m%s\x1B[0m 🚨 No dependencies found')
    throw new Error('No dependencies found')
  }

  if (!silent) {
    for (const dependency of Object.keys(installedDependencies))
      log.info(`   ${dependency}: ${installedDependencies[dependency]}`)
  }

  let latestDependencies: Record<string, string> = {}

  if (!silent) {
    const s = spinner()
    s.start('Running: Loading latest dependencies')
    latestDependencies = await getLatestDependencies(installedDependencies)
    s.stop('Latest Dependencies:')

    for (const dependency of Object.keys(latestDependencies))
      log.info(`   ${dependency}: ${latestDependencies[dependency]}`)
  }
  else {
    latestDependencies = await getLatestDependencies(installedDependencies)
  }

  void trackEvent({
    channel: 'cli-usage',
    event: 'Doctor Ran',
    tags: computeDoctorAnalyticsTags(installedDependencies, latestDependencies),
  })

  let outdated = listOutdatedDependencies(installedDependencies, latestDependencies)

  // Silent callers (SDK, MCP) cannot prompt: report what is outdated and how to fix it
  // instead of failing with no details.
  if (outdated.length > 0 && !silent) {
    logOutdatedDependencyTable(outdated)

    const recovery = await maybeRecoverOutdatedDependencies(outdated, options, silent)
    if (!recovery.recovered)
      throwOutdatedDependenciesError(options.packageJson, recovery.remainingOutdated, silent)

    installedDependencies = await getInstalledDependencies(options.packageJson)
    latestDependencies = await getLatestDependencies(installedDependencies)
    outdated = []
  }

  if (!silent)
    log.success('\x1B[32m✅ All dependencies are up to date\x1B[0m')

  return {
    appName,
    appId,
    appVersion,
    webDir,
    installedDependencies,
    latestDependencies,
    iosSimulatorCompatibility,
    iosDependencyManager,
    iosDependencyWarning: usesCocoaPods(iosDependencyManager) ? formatCocoaPodsReadOnlyWarning(iosDependencyManager) : undefined,
    outdatedDependencies: outdated,
    installCommands: await buildSilentInstallCommands(options.packageJson, outdated),
  }
}

/**
 * Install steps for silent callers. Each step names the absolute folder to run it in, so it
 * works from any shell and any caller working directory, and each can fail on its own. The
 * running CLI is left out unless the app declares it: installing it would add a dependency
 * without upgrading the launcher.
 */
async function buildSilentInstallCommands(packageJson: string | undefined, outdated: OutdatedDependency[]) {
  const declared = await getAllPackagesDependencies(resolveDoctorProjectRoot(packageJson), packageJson)
  const installable = outdated.filter(dep => dep.name !== '@capgo/cli' || declared.has(dep.name))
  if (installable.length === 0)
    return []
  const packageJsonPaths = parseDoctorPackageJsonPaths(packageJson)?.map(path => resolve(path))
  const groups = packageJsonPaths && packageJsonPaths.length > 1
    ? groupOutdatedPackagesByPackageJson(packageJsonPaths, installable).map(group => ({ cwd: dirname(group.packageJsonPath), packages: group.packages }))
    : [{ cwd: resolve(resolveDoctorProjectRoot(packageJson)), packages: installable }]
  return groups.map(({ cwd, packages }) => ({ cwd, command: buildOutdatedInstallCommand(getPMAndCommandForDir(cwd), packages) }))
}

export async function getInfo(options: DoctorInfoOptions) {
  return getInfoInternal(options)
}
