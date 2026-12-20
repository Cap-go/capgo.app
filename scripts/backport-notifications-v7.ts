/**
 * Copies the notifications plugin of main into a checkout of the notifications-v7
 * branch and sets the next 7.x version. Pushing that branch tests and publishes it
 * to npm as `lts-v7`.
 *
 * The Capacitor 7 native project files and dependency ranges stay on the branch.
 *
 * Usage: bun scripts/backport-notifications-v7.ts <main checkout> <v7 checkout>
 */
import { execFileSync } from 'node:child_process'
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { matchesComponent } from './release-scope.ts'

const PACKAGE = 'packages/capacitor-notifications'
const SHARED_PATHS = ['tsconfig.json', 'src', 'ios/Sources', 'android/src', 'android/consumer-rules.pro']

interface Manifest {
  version: string
  peerDependencies: Record<string, string>
  devDependencies: Record<string, string>
}

/**
 * Mirrors the minor and patch of main: 9.2.1 becomes 7.2.1. Minors restart with
 * each Capacitor major, so take the next patch when that version is not newer.
 */
export function nextV7Version(mainVersion: string, currentVersion: string): string {
  const [, mainMinor, mainPatch] = mainVersion.split('.').map(Number)
  const [, minor, patch] = currentVersion.split('.').map(Number)
  if (mainMinor > minor || (mainMinor === minor && mainPatch > patch))
    return `7.${mainMinor}.${mainPatch}`
  return `7.${minor}.${patch + 1}`
}

export function toV7Manifest<T extends Manifest>(main: T, v7: Manifest, version: string): T {
  return { ...main, version, peerDependencies: v7.peerDependencies, devDependencies: v7.devDependencies }
}

function readManifest(dir: string): Manifest {
  return JSON.parse(readFileSync(join(dir, PACKAGE, 'package.json'), 'utf8'))
}

function write(v7Dir: string, manifest: Manifest) {
  writeFileSync(join(v7Dir, PACKAGE, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  writeFileSync(join(v7Dir, PACKAGE, 'src/version.ts'), `export const PLUGIN_VERSION = '${manifest.version}'\n`)
}

/** Returns the new version, or null when the branch already has the code of main. */
export function backport(mainDir: string, v7Dir: string): string | null {
  const main = readManifest(mainDir)
  const v7 = readManifest(v7Dir)

  for (const path of SHARED_PATHS) {
    rmSync(join(v7Dir, PACKAGE, path), { recursive: true, force: true })
    cpSync(join(mainDir, PACKAGE, path), join(v7Dir, PACKAGE, path), { recursive: true })
  }

  // Keep the current version first: a version bump alone is not a reason to release.
  write(v7Dir, toV7Manifest(main, v7, v7.version))
  const status = execFileSync('git', ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all', '--', PACKAGE], { cwd: v7Dir, encoding: 'utf8' })
  const paths = status.split('\0').map(entry => entry.slice(3))
  if (!matchesComponent('notifications', paths))
    return null

  cpSync(join(mainDir, PACKAGE, 'README.md'), join(v7Dir, PACKAGE, 'README.md'))
  const version = nextV7Version(main.version, v7.version)
  write(v7Dir, toV7Manifest(main, v7, version))
  return version
}

if (import.meta.main) {
  const [mainDir, v7Dir] = process.argv.slice(2)
  if (!mainDir || !v7Dir) {
    console.error('Usage: bun scripts/backport-notifications-v7.ts <main checkout> <v7 checkout>')
    process.exit(1)
  }
  console.log(`version=${backport(mainDir, v7Dir) ?? ''}`)
}
