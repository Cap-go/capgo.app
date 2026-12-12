import type { Compatibility } from '../cli/src/schemas/common'
import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import process from 'node:process'
import { getBuildNeeded } from '../cli/src/build/needed'
import { fetchChannelCompatibilityContext } from '../cli/src/api/channels'
import { findSavedKey, getCompatibilityDetails } from '../cli/src/utils'

type ReleaseAs = 'patch' | 'minor' | 'major'

const NOTIFICATIONS_PLUGIN = '@capgo/capacitor-notifications'

/** Everything in the workspace plugin that ends up in the store binary. */
const NOTIFICATIONS_NATIVE_PATHS = [
  'packages/capacitor-notifications/android',
  'packages/capacitor-notifications/ios',
  'packages/capacitor-notifications/Package.swift',
  'packages/capacitor-notifications/CapgoCapacitorNotifications.podspec',
]

/**
 * Oldest store binary that can run the bundles released before bundles carried a
 * `min_update_version`: no native code changed between 28.0.0 and 29.0.0.
 */
const FIRST_MIN_UPDATE_VERSION = '28.0.0'

/**
 * Packages that need a new store binary. The notifications plugin is released from
 * this repository, so its version moves without any native change: compare its
 * native files instead of its version.
 */
export function getNativeChanges(compatibility: Compatibility[], notificationsNativeChanged: () => boolean): string[] {
  return compatibility
    .filter((entry) => {
      const { compatible, reasons } = getCompatibilityDetails(entry)
      if (compatible)
        return false
      const onlyVersionChanged = reasons.every(reason => reason === 'version_mismatch' || reason === 'requested_version_changed')
      if (entry.name === NOTIFICATIONS_PLUGIN && onlyVersionChanged)
        return notificationsNativeChanged()
      return true
    })
    .map(entry => entry.name)
}

/**
 * A native change is a normal release: `min_update_version` keeps older store
 * binaries safe. Only a new Capacitor major moves the Capgo major by itself.
 */
export function resolveCapgoReleaseAs(requested: ReleaseAs, nativeBuild: boolean, capacitorMajorChanged: boolean): ReleaseAs {
  if (capacitorMajorChanged)
    return 'major'
  if (nativeBuild && requested === 'patch')
    return 'minor'
  return requested
}

/** Oldest store binary allowed to install the bundle of `version`. */
export function resolveMinUpdateVersion(version: string, nativeBuild: boolean, liveMinUpdateVersion: string | null | undefined): string {
  if (nativeBuild)
    return version
  return liveMinUpdateVersion || FIRST_MIN_UPDATE_VERSION
}

export function getCapacitorMajor(packageJson: string): string {
  const { dependencies = {}, devDependencies = {} } = JSON.parse(packageJson) as Record<string, Record<string, string> | undefined>
  const major = /^\D*(\d+)/.exec(dependencies['@capacitor/core'] ?? devDependencies['@capacitor/core'] ?? '')?.[1]
  if (!major)
    throw new Error('Cannot read the @capacitor/core major from package.json')
  return major
}

function git(args: string[]): string {
  return execFileSync('git', args, { encoding: 'utf8' })
}

function ensureTag(tag: string): void {
  try {
    git(['rev-parse', '--quiet', '--verify', `refs/tags/${tag}`])
  }
  catch {
    // Deploy jobs use a shallow checkout without tags. Never do this when the tag
    // exists: `--depth=1` would make a full checkout shallow.
    git(['fetch', '--quiet', '--no-tags', '--depth=1', 'origin', `+refs/tags/${tag}:refs/tags/${tag}`])
  }
}

function notificationsNativeChangedSince(liveVersion: string): boolean {
  const tag = `capgo-${liveVersion}`
  try {
    ensureTag(tag)
    return git(['diff', '--name-only', tag, 'HEAD', '--', ...NOTIFICATIONS_NATIVE_PATHS]).trim() !== ''
  }
  catch (error) {
    // Unknown history: build a new binary rather than ship an incompatible bundle.
    console.error(`Cannot compare the notifications plugin with ${tag}:`, error)
    return true
  }
}

function getPreviousTag(channel: string): string {
  const match = channel === 'production'
    ? ['--match', 'capgo-*', '--exclude', '*-alpha.*']
    : ['--match', 'capgo-*-alpha.*']
  try {
    return git(['describe', '--tags', ...match, '--abbrev=0']).trim()
  }
  catch {
    return ''
  }
}

async function resolveNativeState(channel: string) {
  const apikey = findSavedKey(true)
  const { resolvedAppId, finalCompatibility } = await getBuildNeeded(undefined, { apikey, channel })
  const live = await fetchChannelCompatibilityContext({ apikey }, resolvedAppId, channel)
  if (!live)
    throw new Error(`Cannot read channel ${channel}`)

  const changes = getNativeChanges(finalCompatibility, () => !live.version || notificationsNativeChangedSince(live.version.name))
  console.log(changes.length > 0 ? `Native changes: ${changes.join(', ')}` : 'No native change')
  return { live, nativeBuild: changes.length > 0 }
}

function writeOutputs(outputs: Record<string, string>): void {
  const lines = Object.entries(outputs).map(([key, value]) => `${key}=${value}\n`).join('')
  process.stdout.write(lines)
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, lines)
}

if (import.meta.main) {
  const [mode, channel] = process.argv.slice(2)
  if ((mode !== 'bump' && mode !== 'deploy') || (channel !== 'production' && channel !== 'dev')) {
    console.error('Usage: bun scripts/native-release.ts <bump|deploy> <production|dev>')
    process.exit(1)
  }

  const packageJson = readFileSync('package.json', 'utf8')
  const { live, nativeBuild } = await resolveNativeState(channel)

  if (mode === 'bump') {
    const requested = process.env.DEFAULT_RELEASE_AS
    if (requested !== 'patch' && requested !== 'minor' && requested !== 'major')
      throw new Error('DEFAULT_RELEASE_AS must be patch, minor or major')
    const previousTag = getPreviousTag(channel)
    const capacitorMajorChanged = previousTag !== ''
      && getCapacitorMajor(git(['show', `${previousTag}:package.json`])) !== getCapacitorMajor(packageJson)
    writeOutputs({
      native_build: String(nativeBuild),
      previous_tag: previousTag,
      release_as: resolveCapgoReleaseAs(requested, nativeBuild, capacitorMajorChanged),
    })
  }
  else {
    const { version } = JSON.parse(packageJson) as { version: string }
    writeOutputs({
      native_build_needed: String(nativeBuild),
      min_update_version: resolveMinUpdateVersion(version, nativeBuild, live.version?.min_update_version),
      set_metadata_strategy: String(live.disable_auto_update !== 'version_number'),
    })
  }
  // The CLI client keeps handles open.
  process.exit(0)
}
