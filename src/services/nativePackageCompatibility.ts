import subset from 'semver/ranges/subset'
import { useConsole } from '~/services/console'
import { hasSameNativeCode } from '../../supabase/functions/_backend/utils/bundle_compatibility.ts'

interface ConsoleNativePackage {
  name: string
  version: string
  native_fingerprint?: string
}

// Kept apart from console.ts so `semver` only loads with the bundle and channel pages.
export function convertNativePackages(nativePackages: ConsoleNativePackage[] | null | undefined) {
  // Missing metadata is normal for older bundles / empty channels — treat as empty.
  if (!nativePackages)
    return new Map<string, ConsoleNativePackage>()

  // Check types
  nativePackages.forEach((data) => {
    if (typeof data !== 'object') {
      throw new TypeError(`Invalid remote native package data: ${data}, expected object, got ${typeof data}`)
    }

    const { name, version } = data
    if (!name || typeof name !== 'string') {
      throw new Error(`Invalid remote native package name: ${name}, expected string, got ${typeof name}`)
    }

    if (!version || typeof version !== 'string') {
      throw new TypeError(`Invalid remote native package version: ${version}, expected string, got ${typeof version}`)
    }
  })

  const mappedRemoteNativePackages = new Map((nativePackages)
    .map(a => [a.name, a]))

  return mappedRemoteNativePackages
}

export async function getRemoteDependencies(appId: string, channel: string) {
  const { data: remoteNativePackages, error } = await useConsole()
    .from('channels')
    .select(`version:app_versions!channels_version_fkey(
            native_packages
        )`)
    .eq('name', channel)
    .eq('app_id', appId)
    .single()

  if (error) {
    throw new Error(error.message)
  }
  const version = remoteNativePackages.version as { native_packages?: unknown } | null
  // Channel may have no linked version, or an older version without metadata.
  // Match CLI: fall back to [] so linking still works.
  const nativePackages = Array.isArray(version?.native_packages)
    ? version.native_packages
    : []
  return convertNativePackages(nativePackages as ConsoleNativePackage[])
}

interface Compatibility {
  name: string
  localVersion: string | undefined
  remoteVersion: string | undefined
  localNativeFingerprint?: string
  remoteNativeFingerprint?: string
}

export function isCompatible(pkg: Compatibility): boolean {
  // Only check compatibility if there's a local version
  // If there's a local version but no remote version, or versions don't match, it's incompatible
  if (!pkg.localVersion)
    return true // If no local version, it's compatible (remote-only package)
  if (!pkg.remoteVersion)
    return false // If local version but no remote version, it's incompatible
  if (hasSameNativeCode({ native_fingerprint: pkg.localNativeFingerprint }, { native_fingerprint: pkg.remoteNativeFingerprint }))
    return true // Same native code under another version
  try {
    return subset(pkg.localVersion, pkg.remoteVersion)
  }
  catch {
    return false // If version comparison fails, consider it incompatible
  }
}

export async function checkCompatibilityNativePackages(appId: string, channel: string, nativePackages: ConsoleNativePackage[]) {
  const mappedRemoteNativePackages = await getRemoteDependencies(appId, channel)

  // Nothing on the channel to compare against → skip gate (same as missing local metadata).
  if (mappedRemoteNativePackages.size === 0) {
    return {
      finalCompatibility: [] as Compatibility[],
      localDependencies: nativePackages,
    }
  }

  const finalDependencies: Compatibility[] = nativePackages
    .map((local) => {
      const remotePackage = mappedRemoteNativePackages.get(local.name)
      if (remotePackage) {
        return {
          name: local.name,
          localVersion: local.version,
          remoteVersion: remotePackage.version,
          localNativeFingerprint: local.native_fingerprint,
          remoteNativeFingerprint: remotePackage.native_fingerprint,
        }
      }

      return {
        name: local.name,
        localVersion: local.version,
        remoteVersion: undefined,
      }
    })

  // Only include remote packages that are not in local for informational purposes
  // These won't affect compatibility
  const removeNotInLocal = [...mappedRemoteNativePackages]
    .filter(([remoteName]) => !nativePackages.some(a => a.name === remoteName))
    .map(([name, version]) => ({ name, localVersion: undefined, remoteVersion: version.version }))

  finalDependencies.push(...removeNotInLocal)

  return {
    finalCompatibility: finalDependencies,
    localDependencies: nativePackages,
  }
}

/**
 * Names of the bundle's native packages that the channel's current bundle does
 * not satisfy; empty when everything matches or there is nothing to compare.
 * Throws when the channel cannot be read: callers must stop the change rather
 * than skip the compatibility warning.
 */
export async function findIncompatibleNativePackages(appId: string, channel: string, nativePackages: ConsoleNativePackage[]): Promise<string[]> {
  const { finalCompatibility, localDependencies } = await checkCompatibilityNativePackages(appId, channel, nativePackages)
  if (!localDependencies.length)
    return []
  return finalCompatibility.filter(pkg => !isCompatible(pkg)).map(pkg => pkg.name)
}

/** Native-package warning shown before a bundle lands on a channel. */
export interface BundleChannelCompatibility {
  /** Native packages of the bundle that the channel's current bundle does not ship (or ships in another version). */
  packages: string[]
  /** Dependencies page of the bundle, diffed against the channel's current bundle. */
  dependenciesPath: string
}

/**
 * The warning for putting a bundle (with these native packages) on a channel:
 * null when every package matches. Throws when the channel cannot be read.
 */
export async function bundleChannelCompatibility(
  appId: string,
  channel: string,
  bundleId: number,
  nativePackages: ConsoleNativePackage[],
  compareVersionId?: number | null,
): Promise<BundleChannelCompatibility | null> {
  const packages = await findIncompatibleNativePackages(appId, channel, nativePackages)
  if (!packages.length)
    return null
  // Pre-select the channel's current bundle so the Dependencies page opens already diffed.
  const compareQuery = compareVersionId ? `?compare=${compareVersionId}` : ''
  return { packages, dependenciesPath: `/app/${appId}/bundle/${bundleId}/dependencies${compareQuery}` }
}

/**
 * bundleChannelCompatibility for a bundle known only by id (history rollback,
 * revert to the previous bundle). Throws when the bundle or channel cannot be read.
 */
export async function readBundleChannelCompatibility(appId: string, channel: string, bundleId: number, compareVersionId?: number | null) {
  const { data, error } = await useConsole()
    .from('app_versions')
    .select('native_packages')
    .eq('app_id', appId)
    .eq('id', bundleId)
    .single()
  if (error)
    throw error
  return bundleChannelCompatibility(appId, channel, bundleId, (data?.native_packages as ConsoleNativePackage[] | null) ?? [], compareVersionId)
}
