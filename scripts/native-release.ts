import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import process from 'node:process'
import { fetchChannelCompatibilityContext } from '../cli/src/api/channels'
import { checkCompatibilityCloud, findSavedKey, getAppId, getConfig, isCompatible } from '../cli/src/utils'

type ReleaseAs = 'patch' | 'minor' | 'major'

/**
 * Oldest store binary that can run the bundles released before bundles carried a
 * `min_update_version`: no native code changed between 28.0.0 and 30.0.2.
 */
const FIRST_MIN_UPDATE_VERSION = '28.0.0'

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

function readPackageJson(tag: string): string {
  try {
    git(['rev-parse', '--quiet', '--verify', `refs/tags/${tag}`])
  }
  catch {
    // Deploy jobs use a shallow checkout without tags. Never do this when the tag
    // exists: `--depth=1` would make a full checkout shallow.
    git(['fetch', '--quiet', '--no-tags', '--depth=1', 'origin', `+refs/tags/${tag}:refs/tags/${tag}`])
  }
  return git(['show', `${tag}:package.json`])
}

/**
 * `build needed` compares plugins, not the Capacitor runtime. An unreadable live
 * release counts as a new major: a new store build is safer than a wrong update.
 */
export function isNewCapacitorMajor(packageJson: string, readLivePackageJson: () => string): boolean {
  const major = getCapacitorMajor(packageJson)
  try {
    return getCapacitorMajor(readLivePackageJson()) !== major
  }
  catch (error) {
    console.error('Cannot read the Capacitor major of the live release:', error)
    return true
  }
}

async function resolveNativeState(channel: string, packageJson: string) {
  const apikey = findSavedKey(true)
  const appId = getAppId(undefined, (await getConfig(true)).config)
  if (!apikey || !appId)
    throw new Error('Missing API key or app id')
  const live = await fetchChannelCompatibilityContext({ apikey }, appId, channel)
  if (!live)
    throw new Error(`Cannot read channel ${channel}`)
  // Same check as `build needed`, on the bundle whose minimum is inherited: the
  // channel can move between two reads.
  const { finalCompatibility } = await checkCompatibilityCloud(apikey, appId, channel, undefined, undefined, {}, live.version?.native_packages ?? [])

  const changes = finalCompatibility.filter(entry => !isCompatible(entry)).map(entry => entry.name)
  const liveVersion = live.version?.name
  if (!liveVersion || isNewCapacitorMajor(packageJson, () => readPackageJson(`capgo-${liveVersion}`)))
    changes.push('Capacitor major')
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
  const { live, nativeBuild } = await resolveNativeState(channel, packageJson)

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
