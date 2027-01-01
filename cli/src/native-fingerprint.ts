import type { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync } from 'node:fs'
import { join, posix } from 'node:path'

/** Bump when the hashed content changes: fingerprints of two formats never match. */
const FORMAT = 'v1'
const FINGERPRINT_REGEX = /^v\d+:[0-9a-f]{64}$/
const READ_CHUNK_BYTES = 1024 * 1024

/** package.json fields that cannot change the native code of a plugin. */
const IGNORED_PACKAGE_FIELDS = new Set(['version', 'scripts', 'devDependencies', 'gitHead', 'readme', 'readmeFilename'])

/** Root entries that are never native. package.json is hashed on its own. */
export const NATIVE_FINGERPRINT_IGNORED_ROOT_ENTRIES = new Set(['package.json', 'README.md', 'CHANGELOG.md', 'node_modules', '.git', '.DS_Store'])

/** Web code in the root `dist` and `src` folders: it ships in the web bundle. */
export const NATIVE_FINGERPRINT_WEB_FILE_REGEX = /^(?:dist|src)\/.*\.(?:[cm]?[jt]sx?|map|json|css|html)$/

/** Files that decide what is compiled into the app. */
const BUILD_FILE_REGEX = /(?:(?:^|\/)Package(?:@swift-[\w.]+)?\.swift|\.(?:podspec|podspec\.json|gradle|kts|cmake|txt|rb|sh|mk|pbxproj|xcconfig|properties))$/
/** Any mention of a web folder, however the path is built. */
const WEB_FOLDER_REGEX = /\b(?:dist|src)\b/
/** The same inside a native folder, where `src/main` and the like are Android's own source sets. */
const NESTED_WEB_FOLDER_REGEX = /\bdist\b|\.\.\/src\b|\bsrc\b(?!\/(?:main|debug|release|test|androidTest)\b)/
/** Any mention of the ignored docs, or of the whole package folder. */
const IGNORED_DOC_REGEX = /\b(?:readme|changelog|md)\b|["'`](?:\.\/)?\*\*?(?:\/\*)?["'`]|["'`]\.\.?\/?["'`]/i
/**
 * A path with a parent folder in it, not a Swift range such as `"1.0.0"..<"2.0.0"`.
 * The lookbehind keeps it linear on long lines without spaces.
 */
const PATH_REGEX = /(?<![\w.$@{}()/-])[\w.$@{}()/-]*\.\.(?![.<])[\w.$@{}()/-]*/g
/** Capacitor itself: never code of the plugin. */
const CAPACITOR_PATH_REGEX = /^(?:\.\.\/)+node_modules\/@capacitor\/[\w/-]+$/
/** How the official Capacitor plugins apply the scripts they are published with. */
const PUBLISH_SCRIPT_REGEX = /\bapply from: file\((["'])(?:\.\.\/)+scripts\/android\/publish-(?:root|module)\.gradle\1\)/g
/** The same without writing a path. */
const PARENT_FOLDER_REGEX = /\bparentFile\b|\bgetParent|\.parent\b/
/** Native code taken from another package. */
const OTHER_PACKAGE_REGEX = /\bnode_modules\b(?!\/@capacitor\/)/
/** A build that runs a command or a script can generate native code from any file. */
const COMMAND_REGEX = /\b(?:node|npm|npx|yarn|pnpm|bunx?|exec|Exec|JavaExec|executable|commandLine|ProcessBuilder|script_phases?|prepare_command|shellScript|execute_process|add_custom_(?:command|target)|popen|Open3)\b|\bsystem\s*[("']|%x\W|\$\(shell\b|\.execute\(|\.plugin\(|`[^`\n]+`/
/** A podspec pattern that starts with a wildcard can match ignored files at the root. */
const PODSPEC_ROOT_PATTERN_REGEX = /["'](?:\.\/)*[^"'/\n]*[*?][^"'\n]*["']|%w[[({](?:[^\])}]*\s)?[^\s\])}/]*[*?]/
/** Podspec fields that describe the pod without changing what it contains. */
const PODSPEC_METADATA_REGEX = /^[ \t]*\w+\.(?:version|source|swift_versions?)\s*=[^;\n]*(?:;|$)/gm

/** True when both packages contain the same native code, whatever their versions are. */
export function hasSameNativeCode(local: string | undefined, remote: string | undefined): boolean {
  return !!local && local === remote && FINGERPRINT_REGEX.test(local)
}

/** Every file that may be native, as sorted POSIX paths. Throws when a directory cannot be read. */
function collectFiles(root: string, relativeDir: string, out: string[]): void {
  for (const entry of readdirSync(join(root, relativeDir), { withFileTypes: true })) {
    if (!relativeDir && NATIVE_FINGERPRINT_IGNORED_ROOT_ENTRIES.has(entry.name))
      continue
    const relativePath = relativeDir ? `${relativeDir}/${entry.name}` : entry.name
    if (entry.isDirectory())
      collectFiles(root, relativePath, out)
    else if (!NATIVE_FINGERPRINT_WEB_FILE_REGEX.test(relativePath))
      out.push(relativePath)
  }
}

function listFiles(root: string): string[] {
  const files: string[] = []
  collectFiles(root, '', files)
  return files.sort()
}

function hasCapacitorHook(scripts: unknown): boolean {
  return Object.keys(scripts ?? {}).some(name => name.startsWith('capacitor:'))
}

/** Native code at the root or in a web folder cannot be told apart from web code. */
function hasNativeFolders(capacitor: unknown): boolean {
  const platforms = (capacitor ?? {}) as Record<string, { src?: unknown } | undefined>
  return ['ios', 'android'].every(platform => /^(?!(?:dist|src)(?:\/|$))\w/.test(posix.normalize(String(platforms[platform]?.src ?? platform))))
}

/** True when a path in a build file goes above the package, where files are not hashed. */
function leavesPackage(relativePath: string, content: string): boolean {
  const depth = relativePath.split('/').length - 1
  return (content.replace(PUBLISH_SCRIPT_REGEX, '').match(PATH_REGEX) ?? [])
    .filter(path => !CAPACITOR_PATH_REGEX.test(path))
    .some(path => path.split(/[/()]/).filter(segment => segment === '..').length > depth)
}

function canUseIgnoredFiles(relativePath: string, content: string): boolean {
  return (relativePath.includes('/') ? NESTED_WEB_FOLDER_REGEX : WEB_FOLDER_REGEX).test(content)
    || IGNORED_DOC_REGEX.test(content)
    || leavesPackage(relativePath, content)
    || PARENT_FOLDER_REGEX.test(content)
    || OTHER_PACKAGE_REGEX.test(content)
    || COMMAND_REGEX.test(content)
    || (/\.podspec(?:\.json)?$/.test(relativePath) && PODSPEC_ROOT_PATTERN_REGEX.test(content))
}

function usesPackageVersion(relativePath: string, content: string): boolean {
  if (relativePath.endsWith('.podspec'))
    return /version/i.test(content.replace(PODSPEC_METADATA_REGEX, ''))
  return content.includes('package.json')
}

/** Reads in chunks: plugins can bundle binaries of several hundred megabytes. */
function readChunks(path: string, onSize: (size: number) => void, onChunk: (chunk: Buffer | Uint8Array) => void): void {
  const fd = openSync(path, 'r')
  try {
    const { size } = fstatSync(fd)
    onSize(size)
    if (size === 0)
      return
    const buffer = new Uint8Array(Math.min(size, READ_CHUNK_BYTES))
    let read = readSync(fd, buffer, 0, buffer.length, null)
    while (read > 0) {
      onChunk(buffer.subarray(0, read))
      if (size <= READ_CHUNK_BYTES && read === size)
        break
      read = readSync(fd, buffer, 0, buffer.length, null)
    }
  }
  finally {
    closeSync(fd)
  }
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
export interface NativeFingerprintPrecomputed {
  packageJson?: Record<string, unknown> | null
  files?: string[]
  hasPluginXml?: boolean
  fileCache?: Map<string, Buffer>
}

export function calculateNativeFingerprint(
  packageDir: string,
  precomputed?: NativeFingerprintPrecomputed,
): string | undefined {
  // Cordova plugins can list any file of the package as native in plugin.xml.
  const hasPluginXml = precomputed?.hasPluginXml ?? existsSync(join(packageDir, 'plugin.xml'))
  if (hasPluginXml)
    return undefined

  try {
    const packageJson = precomputed && 'packageJson' in precomputed
      ? precomputed.packageJson
      : JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf-8')) as Record<string, unknown>
    if (!packageJson)
      return undefined
    // A hook runs any script of the package, and can patch the native project from it.
    if (hasCapacitorHook(packageJson.scripts) || !hasNativeFolders(packageJson.capacitor))
      return undefined

    const files = precomputed?.files
      ? [...precomputed.files].sort()
      : listFiles(packageDir)
    if (files.length === 0)
      return undefined

    const hash = createHash('sha256')
    let dependsOnVersion = false
    for (const file of files) {
      const path = join(packageDir, file)
      const cached = precomputed?.fileCache?.get(path)
      if (cached !== undefined) {
        if (BUILD_FILE_REGEX.test(file)) {
          const content = cached.toString('utf-8')
          if (canUseIgnoredFiles(file, content))
            return undefined
          dependsOnVersion ||= usesPackageVersion(file, content)
        }
        // Sizes delimit the entries, so moving bytes between files changes the hash.
        hash.update(`${JSON.stringify(file)}:${cached.byteLength}:`)
        hash.update(cached)
      }
      else if (BUILD_FILE_REGEX.test(file)) {
        const buf = readFileSync(path)
        const content = buf.toString('utf-8')
        if (canUseIgnoredFiles(file, content))
          return undefined
        dependsOnVersion ||= usesPackageVersion(file, content)
        // Sizes delimit the entries, so moving bytes between files changes the hash.
        hash.update(`${JSON.stringify(file)}:${buf.byteLength}:`)
        hash.update(buf)
      }
      else {
        // Sizes delimit the entries, so moving bytes between files changes the hash.
        readChunks(path, size => hash.update(`${JSON.stringify(file)}:${size}:`), chunk => hash.update(chunk))
      }
    }

    const nativeFields = Object.keys(packageJson)
      // Package managers add their own `_` fields on install.
      .filter(key => !key.startsWith('_') && (dependsOnVersion || !IGNORED_PACKAGE_FIELDS.has(key)))
      .sort()
      .map(key => [key, packageJson[key]])
    hash.update(`package.json:${JSON.stringify(nativeFields)}`)

    return `${FORMAT}:${hash.digest('hex')}`
  }
  catch {
    return undefined
  }
}
