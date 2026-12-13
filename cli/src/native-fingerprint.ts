import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** Bump when the hashed content changes: fingerprints of two formats never match. */
const FORMAT = 'v1'

/** package.json fields that cannot change the native code of a plugin. */
const IGNORED_PACKAGE_FIELDS = new Set(['version', 'scripts', 'devDependencies', 'gitHead', 'readme', 'readmeFilename'])

/** Web code and docs: they ship in the web bundle, or not at all. */
const WEB_FILE_REGEX = /\.(?:[cm]?[jt]sx?|map|json|css|html)$/
const DOC_FILE_REGEX = /\.mdx?$/i

/** A native file that builds something from the package version, such as a pod pinned to it. */
const PODSPEC_VERSION_DEPENDENCY_REGEX = /dependency[^\n]*version/i

function isIgnoredFile(relativePath: string): boolean {
  if (DOC_FILE_REGEX.test(relativePath))
    return true
  return /^(?:dist|src)\//.test(relativePath) && WEB_FILE_REGEX.test(relativePath)
}

/** Every file that may be native, as sorted POSIX paths. Throws when a directory cannot be read. */
function listFiles(root: string, relativeDir = ''): string[] {
  return readdirSync(join(root, relativeDir), { withFileTypes: true })
    .flatMap((entry) => {
      if (entry.name.startsWith('.') || entry.name === 'node_modules')
        return []
      const relativePath = relativeDir ? `${relativeDir}/${entry.name}` : entry.name
      if (entry.isDirectory())
        return listFiles(root, relativePath)
      return relativePath === 'package.json' || isIgnoredFile(relativePath) ? [] : [relativePath]
    })
    .sort()
}

/** Plugins can patch the native project from `capacitor:*` hooks, the other scripts never run in the app. */
function capacitorHooks(scripts: unknown): [string, unknown][] {
  return Object.entries(scripts ?? {}).filter(([name]) => name.startsWith('capacitor:')).sort(([a], [b]) => a < b ? -1 : 1)
}

/** Native code kept next to the web code cannot be told apart from it. */
function hasNativeCodeInWebFolder(capacitor: unknown): boolean {
  const platforms = (capacitor ?? {}) as Record<string, { src?: unknown } | undefined>
  return ['ios', 'android'].some(platform => /^(?:\.\/)?(?:dist|src)(?:\/|$)/.test(String(platforms[platform]?.src ?? '')))
}

function usesPackageVersion(relativePath: string, content: string): boolean {
  if (relativePath.endsWith('.podspec'))
    return PODSPEC_VERSION_DEPENDENCY_REGEX.test(content)
  return /\.(?:gradle|kts|swift|cmake|txt|rb|sh)$/.test(relativePath) && content.includes('package.json')
}

/**
 * Fingerprint of everything in a Capacitor plugin that can end up in the store
 * binary: sources in any language, manifests, resources, bundled binaries and build
 * files. Two versions with the same fingerprint contain the same native code, so a
 * live update can move between them.
 *
 * Files are included unless they are known to be web code or docs: an unknown file
 * can only cause an unneeded native build, never an incompatible live update.
 * Returns undefined when that cannot be guaranteed; versions are compared instead.
 */
export function calculateNativeFingerprint(packageDir: string): string | undefined {
  // Cordova plugins can list any file of the package as native in plugin.xml.
  if (existsSync(join(packageDir, 'plugin.xml')))
    return undefined

  try {
    const packageJson = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf-8')) as Record<string, unknown>
    const files = listFiles(packageDir)
    if (files.length === 0 || hasNativeCodeInWebFolder(packageJson.capacitor))
      return undefined

    const hash = createHash('sha256')
    const update = (name: string, content: string | Buffer) => {
      hash.update(`${Buffer.byteLength(name)}:${name}:${Buffer.byteLength(content)}:`)
      hash.update(content)
    }

    let dependsOnVersion = false
    for (const file of files) {
      const content = readFileSync(join(packageDir, file))
      update(file, content)
      dependsOnVersion ||= usesPackageVersion(file, new TextDecoder().decode(content))
    }

    const nativeFields = Object.keys(packageJson)
      // Package managers add their own `_` fields on install.
      .filter(key => !key.startsWith('_') && (dependsOnVersion || !IGNORED_PACKAGE_FIELDS.has(key)))
      .sort()
      .map(key => [key, packageJson[key]])
    update('package.json', JSON.stringify([nativeFields, capacitorHooks(packageJson.scripts)]))

    return `${FORMAT}:${hash.digest('hex')}`
  }
  catch {
    return undefined
  }
}
