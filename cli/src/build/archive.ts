/**
 * Native project archive for Capgo Builder.
 *
 * Shared by `build request` (which uploads the archive to the builder) and the
 * offline `build zip` packer (which only writes it to disk so an agent can upload
 * it through a signed URL). Everything here is local: no API key, no network.
 */

import type { Stats } from 'node:fs'
import type { BuildOptionsPayload } from '../schemas/build'
import type { ParallelZipEntryInput } from '../shared/parallel-zip'
import { Buffer } from 'node:buffer'
import { existsSync, lstatSync, readdirSync, readlinkSync, statSync } from 'node:fs'
import { open, readFile as readFileAsync, writeFile } from 'node:fs/promises'
import { dirname, join, posix, resolve, sep } from 'node:path'
import { buildZipBufferParallel } from '../shared/parallel-zip'
import { defaultCpuConcurrency, runWorkerPool } from '../shared/worker-pool'
import { getPlatformDirFromCapacitorConfig, normalizeNativeDependencyPathsInText } from './platform-paths'
import { syncAndroidVersion } from './android-version'
import { syncIosMarketingVersion } from './ios-marketing-version'

/**
 * Extract native node_modules roots that contain platform folders.
 */
export interface NativeDependencies {
  packages: Set<string> // Capacitor package paths like @capacitor/app
  cordovaPackages: Set<string> // Cordova plugin package paths like onesignal-cordova-plugin
  usesSPM: boolean
  usesCocoaPods: boolean
}

export interface ZipDirectoryOptions {
  nodeModules?: string
}

/** Reject package paths that escape node_modules via `..` or other traversal. */
export function isSafeNodeModulesPackagePath(packagePath: string): boolean {
  const normalized = posix.normalize(packagePath.replace(/\\/g, '/'))
  if (!normalized || normalized === '.' || normalized.startsWith('../') || normalized.includes('/../'))
    return false
  if (normalized.split('/').some(segment => segment === '..'))
    return false
  return true
}

/** Package path under node_modules from a Gradle `new File(...)` or apply-from literal tail. */
export function gradleNodeModulesTailToPackagePath(tail: string, stripPlatformSuffix = true): string {
  let fullPath = tail.replace(/\\/g, '/')
  const lastNodeModulesIdx = fullPath.lastIndexOf('node_modules/')
  if (lastNodeModulesIdx !== -1)
    fullPath = fullPath.substring(lastNodeModulesIdx + 'node_modules/'.length)

  if (!stripPlatformSuffix)
    return fullPath

  return fullPath.replace(/\/(android|capacitor)$/, '')
}

function parseSafeGradleNodeModulesTail(tail: string, stripPlatformSuffix = true): string | undefined {
  const packagePath = gradleNodeModulesTailToPackagePath(tail, stripPlatformSuffix)
  if (!isSafeNodeModulesPackagePath(packagePath))
    return undefined
  return packagePath
}

function androidGradleNewFileRelativePrefix(entryName: string, platformDir: string): string {
  const normalizedPlatformDir = platformDir.replace(/\\/g, '/').replace(/\/+$/, '') || 'android'
  const entryDir = entryName.includes('/') ? entryName.split('/').slice(0, -1).join('/') : ''
  if (entryDir === normalizedPlatformDir || entryDir.startsWith(`${normalizedPlatformDir}/`)) {
    const depth = entryDir.split('/').filter(Boolean).length
    return '../'.repeat(Math.max(1, depth))
  }
  const platformDepth = normalizedPlatformDir.split('/').filter(Boolean).length
  return '../'.repeat(Math.max(1, platformDepth))
}

/** Gradle resolves `apply from` relative to the applying subproject, not the applied script file. */
function androidGradleApplyFromRelativePrefix(entryName: string, platformDir: string): string {
  const normalizedPlatformDir = platformDir.replace(/\\/g, '/').replace(/\/+$/, '') || 'android'
  const normalizedEntry = entryName.replace(/\\/g, '/')
  const entryDir = normalizedEntry.includes('/') ? normalizedEntry.split('/').slice(0, -1).join('/') : ''
  if (entryDir === normalizedPlatformDir || entryDir.startsWith(`${normalizedPlatformDir}/`)) {
    const depth = entryDir.split('/').filter(Boolean).length
    return '../'.repeat(Math.max(1, depth))
  }
  if (normalizedEntry.startsWith('node_modules/')) {
    const entryDirParts = entryDir.split('/').filter(Boolean)
    const leafDir = entryDirParts[entryDirParts.length - 1] ?? ''
    if (leafDir === 'android' || leafDir === 'capacitor') {
      return '../'.repeat(Math.max(1, entryDirParts.length))
    }
    const cordovaSubprojectDir = `${normalizedPlatformDir}/capacitor-cordova-android-plugins`
    const depth = cordovaSubprojectDir.split('/').filter(Boolean).length
    return '../'.repeat(Math.max(1, depth))
  }
  const platformDepth = normalizedPlatformDir.split('/').filter(Boolean).length
  return '../'.repeat(Math.max(1, platformDepth))
}

function resolvePackageDirUnderNodeModules(nodeModulesPath: string, packagePath: string): string | undefined {
  if (!isSafeNodeModulesPackagePath(packagePath))
    return undefined

  const root = resolve(nodeModulesPath)
  const packageDir = resolve(root, ...packagePath.split('/'))
  const rootPrefix = root.endsWith(sep) ? root : `${root}${sep}`
  if (packageDir !== root && !packageDir.startsWith(rootPrefix))
    return undefined

  if (!existsSync(packageDir))
    return undefined
  return packageDir
}

/** Walk upward from the Capacitor app dir and collect existing node_modules roots (nearest first). */
export function findNodeModulesRootsUpward(startDir: string): string[] {
  const roots: string[] = []
  const seen = new Set<string>()
  let dir = resolve(startDir)

  while (true) {
    const nodeModulesPath = join(dir, 'node_modules')
    if (existsSync(nodeModulesPath) && !seen.has(nodeModulesPath)) {
      roots.push(nodeModulesPath)
      seen.add(nodeModulesPath)
    }
    const parent = dirname(dir)
    if (parent === dir)
      break
    dir = parent
  }

  return roots
}

async function extractNativeDependencies(
  projectDir: string,
  platform: 'ios' | 'android',
  platformDir: string,
): Promise<NativeDependencies> {
  const packages = new Set<string>()
  const cordovaPackages = new Set<string>()
  let usesSPM = false
  let usesCocoaPods = false

  if (platform === 'ios') {
    // Detect Swift Package Manager dependencies from CapApp-SPM/Package.swift when present.
    const spmPackagePath = join(projectDir, platformDir, 'App', 'CapApp-SPM', 'Package.swift')
    if (existsSync(spmPackagePath)) {
      usesSPM = true
      const spmContent = await readFileAsync(spmPackagePath, 'utf-8')
      // Match lines like: .package(name: "CapacitorApp", path: "../../../node_modules/@capacitor/app")
      // The path can have varying numbers of ../ depending on project structure
      const spmMatches = spmContent.matchAll(/\.package\s*\([^)]*path:\s*["'](?:\.\.[\\/])*node_modules[\\/]([^"']+)["']\s*\)/g)
      for (const match of spmMatches) {
        let pkgPath = match[1].replace(/\\/g, '/')
        const lastNmIdx = pkgPath.lastIndexOf('node_modules/')
        if (lastNmIdx !== -1)
          pkgPath = pkgPath.substring(lastNmIdx + 'node_modules/'.length)
        packages.add(pkgPath)
      }
    }

    // Detect CocoaPods dependencies from Podfile(s). SPM and CocoaPods may coexist.
    const iosDir = join(projectDir, platformDir)
    if (existsSync(iosDir)) {
      const candidates: string[] = [
        join(iosDir, 'App', 'Podfile'),
        join(iosDir, 'Podfile'),
      ]

      for (const child of readdirSync(iosDir, { withFileTypes: true })) {
        if (child.isDirectory()) {
          candidates.push(join(iosDir, child.name, 'Podfile'))
        }
      }

      const uniqPodfiles = [...new Set(candidates)].filter(candidate => existsSync(candidate))
      if (uniqPodfiles.length > 0)
        usesCocoaPods = true

      for (const podfilePath of uniqPodfiles) {
        const podfileContent = await readFileAsync(podfilePath, 'utf-8')
        // Match lines like: pod 'CapacitorApp', :path => '../../node_modules/@capacitor/app'
        const podMatches = podfileContent.matchAll(/pod\s+['"][^'"]+['"],\s*:path\s*=>\s*['"](?:\.\.[\\/])+node_modules[\\/]([^'"]+)['"]/g)
        for (const match of podMatches) {
          let pkgPath = match[1].replace(/\\/g, '/')
          const lastNmIdx = pkgPath.lastIndexOf('node_modules/')
          if (lastNmIdx !== -1)
            pkgPath = pkgPath.substring(lastNmIdx + 'node_modules/'.length)
          packages.add(pkgPath)
        }
      }
    }
  }
  else if (platform === 'android') {
    // Parse Android capacitor.settings.gradle
    const settingsGradlePath = join(projectDir, platformDir, 'capacitor.settings.gradle')
    if (existsSync(settingsGradlePath)) {
      const settingsContent = await readFileAsync(settingsGradlePath, 'utf-8')
      // Match lines like: project(':capacitor-app').projectDir = new File('../node_modules/@capacitor/app/android')
      // Workspaces use deeper relatives (../../../node_modules/...) and isolated-linker store paths.
      const gradleMatches = settingsContent.matchAll(/new\s+File\s*\(\s*['"](?:\.\.[\\/])+node_modules[\\/]([^'"]+)['"]\s*\)/g)
      for (const match of gradleMatches) {
        const packagePath = parseSafeGradleNodeModulesTail(match[1])
        if (packagePath)
          packages.add(packagePath)
      }
    }

    // Parse Cordova plugin references from capacitor-cordova-android-plugins/build.gradle.
    // These plugins are NOT listed in capacitor.settings.gradle. They are wired via
    // `apply from: "../../node_modules/<plugin>/<file>.gradle"` lines that `cap sync`
    // injects between the PLUGIN GRADLE EXTENSIONS markers. The referenced files live
    // at the package root, not under an `android/` subfolder, so we must include the
    // entire package contents in the upload bundle.
    const cordovaBuildGradlePath = join(projectDir, platformDir, 'capacitor-cordova-android-plugins', 'build.gradle')
    if (existsSync(cordovaBuildGradlePath)) {
      const cordovaContent = await readFileAsync(cordovaBuildGradlePath, 'utf-8')
      // Match: apply from: "../../node_modules/<pkg>/..." (any depth of ../, single or double quotes)
      const applyFromMatches = cordovaContent.matchAll(/apply\s+from\s*:\s*["'](?:\.\.\/)+node_modules\/([^"']+)["']/g)
      for (const match of applyFromMatches) {
        const fullPath = parseSafeGradleNodeModulesTail(match[1], false)
        if (!fullPath)
          continue
        // Extract package name: scoped (@scope/pkg) takes two segments, otherwise one
        const segments = fullPath.split('/')
        const packagePath = segments[0].startsWith('@') && segments.length >= 2
          ? `${segments[0]}/${segments[1]}`
          : segments[0]
        cordovaPackages.add(packagePath)
      }
    }
  }

  return { packages, cordovaPackages, usesSPM, usesCocoaPods }
}

/**
 * Detect the iOS dependency manager the same way the Capacitor CLI does:
 * a Podfile in the native App folder means CocoaPods, otherwise a CapApp-SPM
 * package means Swift Package Manager. Reported to Capgo for build analytics.
 */
export function detectIosDependencyManager(projectDir: string, platformDir: string): 'cocoapods' | 'spm' | undefined {
  const appDir = join(projectDir, platformDir, 'App')
  if (existsSync(join(appDir, 'Podfile')))
    return 'cocoapods'
  if (existsSync(join(appDir, 'CapApp-SPM', 'Package.swift')))
    return 'spm'
  return undefined
}

/**
 * Check if a file path should be included in the zip
 */
export function shouldIncludeFile(filePath: string, platform: 'ios' | 'android', nativeDeps: NativeDependencies, platformDir: string): boolean {
  // Normalize path separators
  const normalizedPath = filePath.replace(/\\/g, '/')

  // Always include platform folder
  if (normalizedPath.startsWith(`${platformDir}/`))
    return true

  // Always include config files at root
  if (normalizedPath === 'package.json' || normalizedPath === 'package-lock.json' || normalizedPath.startsWith('capacitor.config.'))
    return true

  // Include resources folder
  if (normalizedPath.startsWith('resources/'))
    return true

  // Include @capacitor core for the platform
  if (platform === 'ios' && normalizedPath.startsWith('node_modules/@capacitor/ios/'))
    return true
  if (platform === 'android' && normalizedPath.startsWith('node_modules/@capacitor/android/'))
    return true

  // Cordova plugins: include the entire package contents EXCEPT the plugin's own
  // nested node_modules. Cordova plugins don't follow Capacitor's `<pkg>/android/`
  // convention — supporting files like `build-extras-*.gradle` live at the package
  // root, native sources may live under `src/android/`, and `plugin.xml` is at the
  // root. We include all of those, but exclude any bundled transitive dependencies
  // under `<pkg>/node_modules/...` to avoid pulling unrelated code (and arbitrary
  // size) into the upload bundle.
  if (platform === 'android') {
    for (const cordovaPkg of nativeDeps.cordovaPackages) {
      const cordovaPrefix = `node_modules/${cordovaPkg}/`
      if (normalizedPath === `node_modules/${cordovaPkg}/package.json`)
        return true
      if (normalizedPath.startsWith(cordovaPrefix)) {
        const subpath = normalizedPath.slice(cordovaPrefix.length)
        // Reject anything inside the plugin's own bundled node_modules.
        if (subpath === 'node_modules' || subpath.startsWith('node_modules/'))
          continue
        return true
      }
    }
  }

  // Check if file is in one of the native dependencies
  for (const packagePath of nativeDeps.packages) {
    const packagePrefix = `node_modules/${packagePath}/`

    // Native dependency package metadata used by some podspecs/gradle scripts.
    if (normalizedPath === `${packagePrefix}package.json`)
      return true

    if (platform === 'android') {
      // For Android, only include the android/ subfolder
      if (normalizedPath.startsWith(`${packagePrefix}android/`))
        return true
    }
    else if (platform === 'ios') {
      // For iOS, include ios/ folder and either Package.swift (SPM) or *.podspec (CocoaPods)
      if (normalizedPath.startsWith(`${packagePrefix}ios/`))
        return true

      if (nativeDeps.usesSPM) {
        // SPM: include Package.swift
        if (normalizedPath === `${packagePrefix}Package.swift`)
          return true
      }
      if (nativeDeps.usesCocoaPods || !nativeDeps.usesSPM) {
        // CocoaPods: include *.podspec files (also when neither manager is explicitly detected)
        if (normalizedPath.startsWith(packagePrefix) && normalizedPath.endsWith('.podspec'))
          return true
      }
    }
  }

  return false
}

const UNIX_MADE_BY = 3
const UNIX_SYMLINK_TYPE = 0o120000
const UNIX_FILE_TYPE_MASK = 0o170000
// Directories skipped by addDirectoryToZip:
// .git: version control
// dist, build, .angular, .vite: build output directories
// .gradle, .idea: Android build cache and IDE settings
// .swiftpm: Swift Package Manager cache
const EXCLUDED_ZIP_DIRS = new Set(['.git', 'dist', 'build', '.angular', '.vite', '.gradle', '.idea', '.swiftpm'])

/**
 * Determine the containment root inside the zip archive for a candidate symlink.
 * Returns undefined for paths where symlinks must be followed instead of preserved
 * (for example top-level pnpm/workspace package symlinks at `node_modules/@scope/pkg`).
 */
function getSymlinkContainmentRoot(normalizedZipPath: string, normalizedPlatformDir: string): string | undefined {
  if (normalizedZipPath.startsWith(`${normalizedPlatformDir}/`)) {
    return normalizedPlatformDir
  }

  if (normalizedZipPath.startsWith('node_modules/')) {
    const rest = normalizedZipPath.slice('node_modules/'.length)
    const parts = rest.split('/')
    if (parts[0]?.startsWith('@')) {
      if (parts.length <= 2)
        return undefined
      return `node_modules/${parts[0]}/${parts[1]}`
    }
    if (parts.length <= 1)
      return undefined
    return `node_modules/${parts[0]}`
  }

  return undefined
}

/**
 * Preserve a symlink as a real POSIX zip symlink only when it is a safe internal
 * relative link whose target stays inside the archived subtree (for example macOS/
 * Mac Catalyst framework links like `Versions/Current -> A` inside signed
 * `.xcframework` bundles). External, absolute, or pnpm/bun store symlinks are
 * dereferenced instead so their contents travel with the archive.
 */
function shouldPreserveZipSymlink(
  itemZipPath: string,
  linkTarget: string,
  platform: 'ios' | 'android',
  nativeDeps: NativeDependencies,
  platformDir: string,
): boolean {
  const normalizedTarget = linkTarget.replace(/\\/g, '/')
  if (!normalizedTarget || normalizedTarget.startsWith('/') || /^[a-z]:/i.test(normalizedTarget))
    return false

  if (
    normalizedTarget.includes('/.pnpm/')
    || normalizedTarget.startsWith('.pnpm/')
    || normalizedTarget.includes('/.bun/')
    || normalizedTarget.startsWith('.bun/')
  ) {
    return false
  }

  const normalizedZipPath = itemZipPath.replace(/\\/g, '/')
  const normalizedPlatformDir = platformDir.replace(/\\/g, '/').replace(/\/+$/, '')
  const containmentRoot = getSymlinkContainmentRoot(normalizedZipPath, normalizedPlatformDir)
  if (!containmentRoot)
    return false

  const resolvedTarget = posix.normalize(posix.join(posix.dirname(normalizedZipPath), normalizedTarget))
  if (resolvedTarget === '..' || resolvedTarget.startsWith('../'))
    return false

  const withinRoot = resolvedTarget === containmentRoot || resolvedTarget.startsWith(`${containmentRoot}/`)
  if (!withinRoot)
    return false

  // If traversal skips any directory segment or file along the target path,
  // preserving the symlink would leave a dangling link in the archive; fall back
  // to dereferencing so the target's contents are archived instead.
  const targetSegments = resolvedTarget.split('/')
  if (targetSegments.some(segment => EXCLUDED_ZIP_DIRS.has(segment)))
    return false
  const targetBasename = targetSegments[targetSegments.length - 1] || ''
  if (targetBasename === '.DS_Store' || targetBasename.endsWith('.log'))
    return false

  return shouldIncludeFile(resolvedTarget, platform, nativeDeps, platformDir)
    || shouldIncludeFile(`${resolvedTarget}/`, platform, nativeDeps, platformDir)
}

function addSymlinkToZip(entries: Map<string, ParallelZipEntryInput>, zipEntryPath: string, linkTarget: string, mode: number) {
  const normalizedEntryPath = zipEntryPath.replace(/\\/g, '/')
  if (entries.has(normalizedEntryPath))
    return

  const normalizedTarget = linkTarget.replace(/\\/g, '/')
  const unixMode = UNIX_SYMLINK_TYPE | ((mode & 0o777) || 0o755)
  entries.set(normalizedEntryPath, {
    name: normalizedEntryPath,
    data: Buffer.from(normalizedTarget, 'utf-8'),
    madeBy: (UNIX_MADE_BY << 8) | 20,
    externalAttr: ((unixMode & 0xFFFF) << 16) >>> 0,
  })
}

function isSymlinkZipEntry(entry: ParallelZipEntryInput): boolean {
  const madeBy = (entry.madeBy ?? 0) >>> 8
  const unixMode = ((entry.externalAttr ?? 0) >>> 16) & UNIX_FILE_TYPE_MASK
  return madeBy === UNIX_MADE_BY && unixMode === UNIX_SYMLINK_TYPE
}

/**
 * Recursively add directory to zip with filtering
 */
function addDirectoryToZip(
  entries: Map<string, ParallelZipEntryInput>,
  dirPath: string,
  zipPath: string,
  platform: 'ios' | 'android',
  nativeDeps: NativeDependencies,
  platformDir: string,
  nativePackages: readonly string[] = [...nativeDeps.packages],
) {
  const items = readdirSync(dirPath, { withFileTypes: true })
  const normalizedPlatformDir = platformDir.replace(/\\/g, '/').replace(/\/+$/, '')

  for (const dirent of items) {
    const item = dirent.name
    const itemPath = join(dirPath, item)
    const itemZipPath = zipPath ? `${zipPath}/${item}` : item

    let isSymlink = dirent.isSymbolicLink()
    let isDirectory = dirent.isDirectory()
    let isFile = dirent.isFile()
    let lstats: Stats | undefined

    // Some filesystems return DT_UNKNOWN where dirent type helpers are all false.
    if (!isSymlink && !isDirectory && !isFile) {
      lstats = lstatSync(itemPath)
      isSymlink = lstats.isSymbolicLink()
      isDirectory = lstats.isDirectory()
      isFile = lstats.isFile()
    }

    if (isSymlink) {
      const linkTarget = readlinkSync(itemPath)
      if (!EXCLUDED_ZIP_DIRS.has(item) && shouldPreserveZipSymlink(itemZipPath, linkTarget, platform, nativeDeps, platformDir)) {
        if (item !== '.DS_Store' && !item.endsWith('.log') && shouldIncludeFile(itemZipPath, platform, nativeDeps, platformDir)) {
          const mode = (lstats ?? lstatSync(itemPath)).mode
          addSymlinkToZip(entries, itemZipPath, linkTarget, mode)
        }
        continue
      }

      try {
        const targetStats = statSync(itemPath)
        isDirectory = targetStats.isDirectory()
        isFile = targetStats.isFile()
        lstats = targetStats
      }
      catch (err: any) {
        if (err?.code === 'ENOENT')
          continue
        throw err
      }
    }

    if (isDirectory) {
      if (EXCLUDED_ZIP_DIRS.has(item))
        continue

      const normalizedItemPath = itemZipPath.replace(/\\/g, '/')

      // Skip project-root node_modules: addNativePackagesFromNodeModules adds the exact
      // resolved native packages directly without scanning unrelated dependencies.
      // Nested node_modules inside platformDir, resources, or an included native package
      // still flow through shouldRecurse / shouldIncludeFile identically to main.
      if (normalizedItemPath === 'node_modules')
        continue

      // For resources folder, always recurse
      if (item === 'resources') {
        addDirectoryToZip(entries, itemPath, itemZipPath, platform, nativeDeps, platformDir, nativePackages)
        continue
      }

      // For other directories, check if we need to recurse into them
      // We should recurse if:
      // 1. This directory itself should be included (matches a pattern)
      // 2. This directory is a prefix of a nested platform directory (e.g. projects/app/android)
      // 3. This directory is inside an included native package under node_modules/
      const shouldRecurse = shouldIncludeFile(itemZipPath, platform, nativeDeps, platformDir)
        || normalizedPlatformDir === normalizedItemPath
        || normalizedPlatformDir.startsWith(`${normalizedItemPath}/`)
        || (
          normalizedItemPath.startsWith('node_modules/')
          && nativePackages.some((pkg) => {
            const pkgRoot = `node_modules/${pkg}`
            const depPath = `${pkgRoot}/`
            return depPath.startsWith(`${normalizedItemPath}/`)
              || normalizedItemPath === pkgRoot
              || normalizedItemPath.startsWith(depPath)
          })
        )

      if (shouldRecurse) {
        addDirectoryToZip(entries, itemPath, itemZipPath, platform, nativeDeps, platformDir, nativePackages)
      }
    }
    else if (isFile) {
      // Skip excluded files
      if (item === '.DS_Store' || item.endsWith('.log'))
        continue

      // Check if we should include this file
      if (shouldIncludeFile(itemZipPath, platform, nativeDeps, platformDir)) {
        const stats = lstats ?? statSync(itemPath)
        addFileToZip(entries, itemPath, itemZipPath, stats)
      }
    }
  }
}

function addFileToZip(entries: Map<string, ParallelZipEntryInput>, filePath: string, zipEntryPath: string, stats: Stats) {
  const normalizedEntryPath = zipEntryPath.replace(/\\/g, '/')
  if (entries.has(normalizedEntryPath))
    return

  entries.set(normalizedEntryPath, {
    name: normalizedEntryPath,
    localPath: filePath,
    mtime: stats.mtime,
    unixMode: stats.mode,
  })
}

function parseNodeModulesPaths(nodeModules: string | undefined): string[] {
  if (!nodeModules)
    return []

  const paths = nodeModules
    .split(',')
    .map(nodeModulesPath => nodeModulesPath.trim())
    .filter(Boolean)
    .map(nodeModulesPath => resolve(nodeModulesPath))

  return [...new Set(paths)]
}

function getNativePackagePaths(platform: 'ios' | 'android', nativeDeps: NativeDependencies): Set<string> {
  const packages = new Set([...nativeDeps.packages, ...nativeDeps.cordovaPackages])
  packages.add(platform === 'ios' ? '@capacitor/ios' : '@capacitor/android')
  return packages
}

function findIsolatedLinkerPackageDir(
  storeDir: string,
  storeLabel: string,
  packagePath: string,
  storeListings: Map<string, string[]>,
): string | undefined {
  let names = storeListings.get(storeDir)
  if (!names) {
    if (!existsSync(storeDir))
      return undefined
    names = readdirSync(storeDir, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => entry.name)
    storeListings.set(storeDir, names)
  }

  const prefix = `${packagePath.replace('/', '+')}@`
  const storeEntries = names.filter(name => name.startsWith(prefix))

  if (storeEntries.length > 1) {
    throw new Error(`Multiple ${storeLabel} store entries found for ${packagePath} in ${storeDir}; provide the app-specific node_modules path so the native build archive can use the exact resolved package.`)
  }

  if (!isSafeNodeModulesPackagePath(packagePath))
    return undefined

  for (const entry of storeEntries) {
    const packageDir = resolvePackageDirUnderNodeModules(join(storeDir, entry, 'node_modules'), packagePath)
    if (packageDir)
      return packageDir
  }

  return undefined
}

function findPackageInNodeModules(nodeModulesPath: string, packagePath: string, storeListings: Map<string, string[]>): string | undefined {
  const directPackageDir = resolvePackageDirUnderNodeModules(nodeModulesPath, packagePath)
  if (directPackageDir)
    return directPackageDir

  const pnpmDir = findIsolatedLinkerPackageDir(join(nodeModulesPath, '.pnpm'), 'pnpm', packagePath, storeListings)
  if (pnpmDir)
    return pnpmDir

  return findIsolatedLinkerPackageDir(join(nodeModulesPath, '.bun'), 'bun', packagePath, storeListings)
}

function addNativePackagesFromNodeModules(
  entries: Map<string, ParallelZipEntryInput>,
  nodeModulesPaths: string[],
  platform: 'ios' | 'android',
  nativeDeps: NativeDependencies,
  platformDir: string,
) {
  if (nodeModulesPaths.length === 0)
    return

  const missingPaths = nodeModulesPaths.filter(nodeModulesPath => !existsSync(nodeModulesPath))
  if (missingPaths.length > 0)
    throw new Error(`Missing node_modules folder at ${missingPaths.join(', ')}`)

  // Share only directory names within this archive. Installs may change between calls.
  const storeListings = new Map<string, string[]>()

  // Resolve each native package from the first root that has it (explicit --node-modules first,
  // then nearest ancestor). Later roots are skipped so another version never merges into the archive.
  for (const packagePath of getNativePackagePaths(platform, nativeDeps)) {
    if (!isSafeNodeModulesPackagePath(packagePath))
      continue
    for (const nodeModulesPath of nodeModulesPaths) {
      const packageDir = findPackageInNodeModules(nodeModulesPath, packagePath, storeListings)
      if (!packageDir)
        continue

      addDirectoryToZip(
        entries,
        packageDir,
        `node_modules/${packagePath}`,
        platform,
        nativeDeps,
        platformDir,
      )
      break
    }
  }
}

const REWRITE_TEXT_EXTENSIONS = new Set([
  '.gradle',
  '.swift',
  '.json',
  '.lock',
  '.xml',
  '.properties',
  '.pbxproj',
  '.xcconfig',
  '.plist',
  '.podspec',
  '.rb',
  '.yaml',
  '.yml',
])
const BINARY_SNIFF_BYTES = 8192
const PNPM_PATH_PATTERN = /node_modules\/\.pnpm\/[^/\n\r]+(?:\/[^/\n\r]+)*\/node_modules\//g
const BUN_PATH_PATTERN = /node_modules\/\.bun\/[^/\n\r]+(?:\/[^/\n\r]+)*\/node_modules\//g

function isCopiedWebAssetPath(entryName: string, platform: 'ios' | 'android', normalizedPlatformDir: string): boolean {
  if (platform === 'ios') {
    return entryName.startsWith(`${normalizedPlatformDir}/App/App/public/`)
      || entryName.startsWith(`${normalizedPlatformDir}/App/public/`)
  }
  return entryName.startsWith(`${normalizedPlatformDir}/app/src/main/assets/public/`)
}

function isRewriteCandidatePath(entryName: string, platform: 'ios' | 'android', normalizedPlatformDir: string): boolean {
  if (isCopiedWebAssetPath(entryName, platform, normalizedPlatformDir))
    return false
  const basename = posix.basename(entryName)
  const ext = posix.extname(basename).toLowerCase()
  if (ext)
    return REWRITE_TEXT_EXTENSIONS.has(ext)
  // Extensionless files (Podfile, Fastfile, Snapfile, Dangerfile, gradlew, build-phase
  // scripts, etc.) are sniffed for NUL bytes before decoding so binaries are skipped fast.
  return true
}

/**
 * Read an extensionless file as text only if it contains no NUL bytes.
 * Sniffs the first 8 KiB before reading larger files so Mach-O/ELF binaries and
 * model weights are skipped in O(1) without reading the full payload or decoding UTF-8.
 */
async function readExtensionlessTextFile(filePath: string): Promise<Buffer | undefined> {
  let needsFullRead = false
  const handle = await open(filePath, 'r')
  try {
    const probe = Buffer.allocUnsafe(BINARY_SNIFF_BYTES + 1)
    let totalRead = 0
    while (totalRead < probe.length) {
      const { bytesRead } = await handle.read(probe, totalRead, probe.length - totalRead, totalRead)
      if (bytesRead === 0)
        break
      totalRead += bytesRead
    }
    if (totalRead === 0)
      return undefined
    const sniffLen = Math.min(totalRead, BINARY_SNIFF_BYTES)
    if (probe.subarray(0, sniffLen).includes(0))
      return undefined
    if (totalRead <= BINARY_SNIFF_BYTES)
      return probe.subarray(0, totalRead)
    needsFullRead = true
  }
  finally {
    await handle.close()
  }

  if (!needsFullRead)
    return undefined

  const full = await readFileAsync(filePath)
  if (full.subarray(BINARY_SNIFF_BYTES).includes(0))
    return undefined
  return full
}

function mayNeedPathRewrite(raw: Buffer, platform: 'ios' | 'android'): boolean {
  if (raw.includes('node_modules'))
    return true
  if (platform === 'ios' && raw.includes('../../../../'))
    return true
  if (raw.includes(0x5C) && (raw.includes('path:') || raw.includes(':path') || raw.includes('File')))
    return true
  return false
}

/**
 * Zip directory for native build, including only necessary files:
 * - ios/ OR android/ folder (based on platform)
 * - node_modules with native code (from Podfile/settings.gradle)
 * - capacitor.config.*, package.json, package-lock.json
 * Zip contents are the user's responsibility, not Capgo's; Capgo packages the user-provided files as-is.
 */
export async function zipDirectory(projectDir: string, outputPath: string, platform: 'ios' | 'android', capConfig: any, options: ZipDirectoryOptions = {}): Promise<void> {
  const platformDir = getPlatformDirFromCapacitorConfig(capConfig, platform)

  // Extract which node_modules have native code for this platform
  const nativeDeps = await extractNativeDependencies(projectDir, platform, platformDir)

  const entries = new Map<string, ParallelZipEntryInput>()

  // Add files with filtering
  addDirectoryToZip(entries, projectDir, '', platform, nativeDeps, platformDir)

  const nodeModulesPaths = [...new Set([
    ...parseNodeModulesPaths(options.nodeModules),
    ...findNodeModulesRootsUpward(projectDir),
  ])]
  addNativePackagesFromNodeModules(entries, nodeModulesPaths, platform, nativeDeps, platformDir)

  // Rewrite isolated-linker store paths to standard flat paths (node_modules/@scope/pkg).
  // Both pnpm (node_modules/.pnpm/…/node_modules/@scope/pkg) and bun's isolated linker
  // (node_modules/.bun/@scope+pkg@ver+hash/node_modules/@scope/pkg) leak store paths into
  // Package.swift, Podfile, Podfile.lock, Pods.xcodeproj/project.pbxproj, .xcconfig files,
  // Manifest.lock, settings.gradle, etc. The cloud builder only ships the flat plugin dirs,
  // so these store paths must be collapsed back to node_modules/@scope/pkg.
  const normalizedPlatformDir = platformDir.replace(/\\/g, '/').replace(/\/+$/, '')
  const rewriteCandidates: ParallelZipEntryInput[] = []
  for (const entry of entries.values()) {
    if (entry.isDirectory || isSymlinkZipEntry(entry) || !entry.localPath)
      continue
    if (!isRewriteCandidatePath(entry.name, platform, normalizedPlatformDir))
      continue
    rewriteCandidates.push(entry)
  }

  await runWorkerPool(rewriteCandidates.length, defaultCpuConcurrency(), async (index) => {
    const entry = rewriteCandidates[index]!
    const ext = posix.extname(posix.basename(entry.name)).toLowerCase()
    const raw = ext
      ? await readFileAsync(entry.localPath!)
      : await readExtensionlessTextFile(entry.localPath!)
    if (!raw)
      return
    // Skip binary property lists so UTF-8 decoding cannot corrupt them.
    if (ext === '.plist' && raw.subarray(0, 8).toString('ascii') === 'bplist00')
      return
    // Fast raw-buffer needle pre-check before UTF-8 decoding and regex scans.
    if (!mayNeedPathRewrite(raw, platform))
      return
    const original = raw.toString('utf-8')
    let rewritten = normalizeNativeDependencyPathsInText(original)
    rewritten = rewritten.replace(PNPM_PATH_PATTERN, 'node_modules/').replace(BUN_PATH_PATTERN, 'node_modules/')

    // pnpm can leave deep relative paths in iOS files like Package.swift and Pods output.
    // Collapse any excessive ../ before project-root ios/ or node_modules/ paths back to
    // the current zip entry's actual depth.
    if (platform === 'ios') {
      const rootRelativePrefix = '../'.repeat(entry.name.split('/').length - 1)
      rewritten = rewritten.replace(
        /(?:\.\.\/){4,}(ios\/|node_modules\/)/g,
        (_match, rootPath: string) => `${rootRelativePrefix}${rootPath}`,
      )
    }
    else if (platform === 'android') {
      const applyFromRelativePrefix = androidGradleApplyFromRelativePrefix(entry.name, platformDir)
      const newFileRelativePrefix = androidGradleNewFileRelativePrefix(entry.name, platformDir)
      rewritten = rewritten.replace(
        /new\s+File\s*\(\s*(['"])(?:\.\.\/)+node_modules\/([^'"]+)\1\s*\)/g,
        (_match, quote: string, tail: string) => {
          const safeTail = parseSafeGradleNodeModulesTail(tail, false)
          if (!safeTail)
            return _match
          return `new File(${quote}${newFileRelativePrefix}node_modules/${safeTail}${quote})`
        },
      )
      rewritten = rewritten.replace(
        /apply\s+from\s*:\s*(["'])(?:\.\.\/)+node_modules\/([^"']+)\1/g,
        (_match, quote: string, tail: string) => {
          const safeTail = parseSafeGradleNodeModulesTail(tail, false)
          if (!safeTail)
            return _match
          return `apply from: ${quote}${applyFromRelativePrefix}node_modules/${safeTail}${quote}`
        },
      )
    }

    if (rewritten !== original) {
      entry.localPath = undefined
      entry.data = Buffer.from(rewritten, 'utf-8')
    }
  })

  // Cloud builders may only parse JSON configs. Ensure a resolved JSON exists even if the project
  // uses capacitor.config.ts/js, so android.path/ios.path is visible remotely.
  const configJsonPath = join(projectDir, 'capacitor.config.json')
  if (capConfig && !existsSync(configJsonPath)) {
    const json = `${JSON.stringify(capConfig, null, 2)}\n`
    entries.set('capacitor.config.json', {
      name: 'capacitor.config.json',
      data: Buffer.from(json, 'utf-8'),
    })
  }

  // Write zip to file
  await writeFile(outputPath, await buildZipBufferParallel([...entries.values()]))
}

/**
 * Credential-map keys that tell the builder where the native project lives.
 * `build request` merges these into the credentials map (they are later moved to
 * build_options by splitPayload, never sent as secrets).
 */
export function nativeProjectDirCredentials(platform: 'ios' | 'android', nativeProjectDir: string | undefined): Record<string, string> {
  if (!nativeProjectDir)
    return {}
  if (platform === 'ios') {
    return {
      CAPGO_IOS_SOURCE_DIR: nativeProjectDir,
      CAPGO_IOS_APP_DIR: nativeProjectDir,
      CAPGO_IOS_PROJECT_DIR: nativeProjectDir,
      IOS_PROJECT_DIR: nativeProjectDir,
    }
  }
  return {
    CAPGO_ANDROID_SOURCE_DIR: nativeProjectDir,
    CAPGO_ANDROID_APP_DIR: nativeProjectDir,
    CAPGO_ANDROID_PROJECT_DIR: nativeProjectDir,
    ANDROID_PROJECT_DIR: nativeProjectDir,
  }
}

/** build_options fields derived from the local project layout (see splitPayload). */
export const PROJECT_DERIVED_BUILD_OPTION_KEYS = [
  'iosSourceDir',
  'iosAppDir',
  'iosProjectDir',
  'androidSourceDir',
  'androidAppDir',
  'androidProjectDir',
] as const satisfies ReadonlyArray<keyof BuildOptionsPayload>

export interface LocalNativeVersionSyncOptions {
  syncIosVersion?: boolean
  syncAndroidVersion?: boolean
}

/**
 * Optional local version sync (--sync-ios-version / --sync-android-version), run
 * before the native project is archived. Edits files inside the project only.
 */
export function syncLocalNativeVersion(
  platform: 'ios' | 'android',
  projectDir: string,
  options: LocalNativeVersionSyncOptions,
  info: (message: string) => void,
): void {
  if (platform === 'ios' && options.syncIosVersion) {
    const syncResult = syncIosMarketingVersion({ path: projectDir })
    info(syncResult.changed
      ? `Synced iOS app version to ${syncResult.marketingVersion}`
      : `iOS app version is already ${syncResult.marketingVersion}`)
  }

  if (platform === 'android' && options.syncAndroidVersion) {
    const syncResult = syncAndroidVersion({ path: projectDir })
    info(syncResult.changed
      ? `Synced Android app version to ${syncResult.packageVersion}`
      : `Android app version is already ${syncResult.packageVersion}`)
  }
}

