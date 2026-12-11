import { existsSync, realpathSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { satisfies, tryParse, tryParseRange } from '@std/semver'
import { DOMParser } from '@xmldom/xmldom'
import type {
  CapacitorConfigKind,
  DetectedAppflowProject,
  PackageDependencySection,
} from './types'
import {
  findMatchingClose,
  locateExportedConfigObject,
  maskTsJsCommentsAndStrings,
  maskTsJsCommentsPreserveStrings,
  parseJsStringLiteralAt,
  parseJsTemplateLiteralAt,
  readIdentAt,
  skipTrailingTsTypeAssertions,
  skipWhitespace,
  splitTopLevelObjectEntries,
} from './ts-scanner'

const REMOVABLE_APPFLOW_PACKAGES = new Set([
  'cordova-plugin-ionic',
  '@capacitor/live-updates',
  '@ionic/appflow',
  '@ionic/cloud-cli',
  '@ionic/deploy',
  '@ionic-enterprise/live-updates',
])

const IONIC_ENTERPRISE_PREFIXES = [
  '@ionic-enterprise/',
]

const PACKAGE_SECTIONS: PackageDependencySection[] = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
]

const CAPACITOR_VERSION_PACKAGES = [
  '@capacitor/core',
  '@capacitor/cli',
  '@capacitor/ios',
  '@capacitor/android',
] as const

const CAPACITOR_SECTION_PRIORITY: PackageDependencySection[] = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
]

const CAPACITOR_CONFIG_CANDIDATES: Array<{ filename: string, kind: CapacitorConfigKind }> = [
  { filename: 'capacitor.config.ts', kind: 'ts' },
  { filename: 'capacitor.config.js', kind: 'js' },
  { filename: 'capacitor.config.json', kind: 'json' },
]

function isInsideRoot(root: string, candidate: string): boolean {
  const realRoot = realpathSync(root)
  const realCandidate = realpathSync(candidate)
  const rel = relative(realRoot, realCandidate)
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
}

function readSafeExistingFile(root: string, filePath: string): string | undefined {
  if (!existsSync(filePath))
    return undefined
  try {
    if (!statSync(filePath).isFile())
      return undefined
    if (!isInsideRoot(root, filePath))
      return undefined
    return filePath
  }
  catch {
    return undefined
  }
}

export function isRemovableAppflowPackageName(name: string): boolean {
  return REMOVABLE_APPFLOW_PACKAGES.has(name)
}

export function isIonicEnterprisePackageName(name: string): boolean {
  return IONIC_ENTERPRISE_PREFIXES.some(prefix => name.startsWith(prefix)) && !REMOVABLE_APPFLOW_PACKAGES.has(name)
}

export function isAppflowPackageName(name: string): boolean {
  return isRemovableAppflowPackageName(name) || isIonicEnterprisePackageName(name)
}

function parseOptionalNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value))
    return value
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value.trim())
    if (Number.isFinite(parsed))
      return parsed
  }
  return undefined
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

type SemverRangeClause = NonNullable<ReturnType<typeof tryParseRange>>[number]

function extractCapacitorMajorFromClause(comparators: SemverRangeClause): number | undefined {
  let exactMajor: number | undefined
  let minMajor: number | undefined
  let maxMajor: number | undefined

  for (const comparator of comparators) {
    const major = comparator.major
    if (major === null || major === undefined)
      continue
    if (comparator.operator === undefined || comparator.operator === '=') {
      if (exactMajor !== undefined && exactMajor !== major)
        return undefined
      exactMajor = major
    }
    else if (comparator.operator === '>=' || comparator.operator === '>') {
      minMajor = minMajor === undefined ? major : Math.max(minMajor, major)
    }
    else if (comparator.operator === '<') {
      const upper = comparator.minor === 0 && comparator.patch === 0 ? major - 1 : major
      maxMajor = maxMajor === undefined ? upper : Math.min(maxMajor, upper)
    }
    else if (comparator.operator === '<=') {
      maxMajor = maxMajor === undefined ? major : Math.min(maxMajor, major)
    }
  }

  if (exactMajor !== undefined) {
    if (minMajor !== undefined && exactMajor < minMajor)
      return undefined
    if (maxMajor !== undefined && exactMajor > maxMajor)
      return undefined
    return exactMajor >= 1 ? exactMajor : undefined
  }

  if (minMajor !== undefined && maxMajor !== undefined && minMajor === maxMajor && minMajor >= 1)
    return minMajor

  return undefined
}

function extractCapacitorMajor(rawVersion: string): number | undefined {
  let spec = rawVersion.trim()
  if (!spec)
    return undefined

  if (spec.startsWith('npm:')) {
    const aliasTarget = spec.slice(4)
    const atIdx = aliasTarget.lastIndexOf('@')
    if (atIdx <= 0)
      return undefined
    spec = aliasTarget.slice(atIdx + 1).trim()
  }
  else if (spec.startsWith('workspace:')) {
    spec = spec.slice('workspace:'.length).trim()
  }

  const exact = tryParse(spec)
  if (exact)
    return exact.major >= 1 ? exact.major : undefined

  const range = tryParseRange(spec)
  if (!range || range.length === 0)
    return undefined

  let resolvedMajor: number | undefined
  for (const clause of range) {
    const clauseMajor = extractCapacitorMajorFromClause(clause)
    if (clauseMajor === undefined)
      return undefined
    if (resolvedMajor !== undefined && resolvedMajor !== clauseMajor)
      return undefined
    resolvedMajor = clauseMajor
  }

  return resolvedMajor
}

async function readInstalledCapacitorVersion(
  projectDir: string,
  packageName: string,
  allowHoisted: boolean,
  declaredVersion?: string,
): Promise<{ version: string, major: number } | undefined> {
  const declaredRange = declaredVersion ? tryParseRange(declaredVersion.trim()) : undefined
  let currentDir = projectDir
  let isHoisted = false
  while (true) {
    const candidate = join(currentDir, 'node_modules', packageName, 'package.json')
    if (existsSync(candidate)) {
      try {
        if (statSync(candidate).isFile()) {
          const parsed = JSON.parse(await readFile(candidate, 'utf8')) as { version?: unknown }
          const version = asNonEmptyString(parsed.version)
          const major = version ? extractCapacitorMajor(version) : undefined
          if (version && major !== undefined) {
            // For hoisted parent node_modules, verify the installed version satisfies
            // the project's declared semver range (when a semver range was declared)
            // so an unrelated ancestor workspace version is never mistakenly selected.
            if (isHoisted && declaredRange) {
              const parsedInstalled = tryParse(version)
              if (parsedInstalled && !satisfies(parsedInstalled, declaredRange)) {
                const parentDir = dirname(currentDir)
                if (parentDir === currentDir)
                  break
                currentDir = parentDir
                continue
              }
            }
            return { version, major }
          }
        }
      }
      catch {
        // Ignore unreadable or malformed node_modules package.json and continue fallback
      }
    }

    if (!allowHoisted)
      break
    const parentDir = dirname(currentDir)
    if (parentDir === currentDir)
      break
    currentDir = parentDir
    isHoisted = true
  }

  return undefined
}

async function detectCapacitorVersion(
  projectDir: string,
  pkg?: Record<string, unknown>,
): Promise<{ version?: string, major?: number }> {
  let fallbackRawVersion: string | undefined

  if (pkg) {
    for (const pkgName of CAPACITOR_VERSION_PACKAGES) {
      let declaredVersion: string | undefined
      for (const section of CAPACITOR_SECTION_PRIORITY) {
        const deps = asRecord(pkg[section])
        if (!deps || !Object.hasOwn(deps, pkgName))
          continue
        const raw = deps[pkgName]
        const asStr = typeof raw === 'string' ? raw.trim() : String(raw ?? '').trim()
        if (asStr) {
          declaredVersion = asStr
          break
        }
      }

      if (!declaredVersion)
        continue

      if (!fallbackRawVersion)
        fallbackRawVersion = declaredVersion

      const declaredMajor = extractCapacitorMajor(declaredVersion)
      if (declaredMajor !== undefined)
        return { version: declaredVersion, major: declaredMajor }

      // Walk up ancestor node_modules for declared dependencies (e.g. workspace-hoisted
      // @capacitor/core) before falling back to secondary packages like @capacitor/cli.
      const installed = await readInstalledCapacitorVersion(projectDir, pkgName, true, declaredVersion)
      if (installed)
        return installed
    }
  }

  for (const pkgName of CAPACITOR_VERSION_PACKAGES) {
    const installed = await readInstalledCapacitorVersion(projectDir, pkgName, false)
    if (installed)
      return installed
  }

  return fallbackRawVersion ? { version: fallbackRawVersion } : {}
}

type StaticPropertyValue
  = | { kind: 'string', value: string }
    | { kind: 'number', value: number }
    | { kind: 'boolean', value: boolean }
    | { kind: 'null' }
    | { kind: 'object', openBrace: number, closeBrace: number }
    | { kind: 'dynamic' }

function trimEndWhitespace(src: string, minPos: number, endPos: number): number {
  let end = endPos
  while (end > minPos && /\s/.test(src[end - 1]))
    end -= 1
  return end
}

function parseStaticPropertyValue(
  withoutComments: string,
  masked: string,
  valStart: number,
  valEnd: number,
): StaticPropertyValue {
  let start = skipWhitespace(withoutComments, valStart)
  let end = trimEndWhitespace(withoutComments, start, valEnd)

  while (start < end && masked[start] === '(') {
    const closeParen = findMatchingClose(masked, start, '(', ')')
    if (closeParen < 0 || closeParen >= end)
      break
    const afterParen = skipTrailingTsTypeAssertions(masked, closeParen + 1)
    if (skipWhitespace(withoutComments, afterParen) < end)
      break
    start = skipWhitespace(withoutComments, start + 1)
    end = trimEndWhitespace(withoutComments, start, closeParen)
  }

  if (start >= end)
    return { kind: 'dynamic' }

  if (masked[start] === '{') {
    const closeBrace = findMatchingClose(masked, start, '{', '}')
    if (closeBrace >= 0 && closeBrace < end) {
      const after = skipTrailingTsTypeAssertions(masked, closeBrace + 1)
      if (skipWhitespace(withoutComments, after) >= end)
        return { kind: 'object', openBrace: start, closeBrace }
    }
    return { kind: 'dynamic' }
  }

  if ((withoutComments[start] === '\'' || withoutComments[start] === '"') && masked[start] === ' ') {
    const lit = parseJsStringLiteralAt(withoutComments, start)
    if (lit && lit.end <= end) {
      const after = skipTrailingTsTypeAssertions(masked, lit.end)
      if (skipWhitespace(withoutComments, after) >= end)
        return { kind: 'string', value: lit.value }
    }
    return { kind: 'dynamic' }
  }

  if (withoutComments[start] === '`' && masked[start] === ' ') {
    const lit = parseJsTemplateLiteralAt(withoutComments, start)
    if (lit && lit.end <= end) {
      const after = skipTrailingTsTypeAssertions(masked, lit.end)
      if (skipWhitespace(withoutComments, after) >= end)
        return { kind: 'string', value: lit.value }
    }
    return { kind: 'dynamic' }
  }

  const ident = readIdentAt(masked, start)
  if (ident && ident.end <= end && (ident.name === 'true' || ident.name === 'false' || ident.name === 'null')) {
    const after = skipTrailingTsTypeAssertions(masked, ident.end)
    if (skipWhitespace(withoutComments, after) >= end) {
      if (ident.name === 'null')
        return { kind: 'null' }
      return { kind: 'boolean', value: ident.name === 'true' }
    }
    return { kind: 'dynamic' }
  }

  const numMatch = /^\d+(?:\.\d+)?/.exec(withoutComments.slice(start, end))
  if (numMatch && masked[start] === withoutComments[start]) {
    const numEnd = start + numMatch[0].length
    const after = skipTrailingTsTypeAssertions(masked, numEnd)
    if (skipWhitespace(withoutComments, after) >= end) {
      const parsed = Number(numMatch[0])
      if (Number.isFinite(parsed))
        return { kind: 'number', value: parsed }
    }
  }

  return { kind: 'dynamic' }
}

interface StaticObjectEntries {
  props: Map<string, StaticPropertyValue>
  hasOpaqueEntries: boolean
}

function parseStaticObjectEntries(
  withoutComments: string,
  masked: string,
  openBrace: number,
  closeBrace: number,
): StaticObjectEntries {
  const props = new Map<string, StaticPropertyValue>()
  let hasOpaqueEntries = false
  const entries = splitTopLevelObjectEntries(masked, openBrace, closeBrace)

  for (const entry of entries) {
    const start = skipWhitespace(withoutComments, entry.start)
    const end = trimEndWhitespace(withoutComments, start, entry.end)
    if (start >= end)
      continue

    // A spread, computed key, or unicode-escaped identifier key can overwrite any preceding property in this object.
    if (masked.slice(start, start + 3) === '...' || masked[start] === '[' || masked[start] === '\\') {
      props.clear()
      hasOpaqueEntries = true
      continue
    }

    if ((withoutComments[start] === '\'' || withoutComments[start] === '"') && masked[start] === ' ') {
      const keyLit = parseJsStringLiteralAt(withoutComments, start)
      if (!keyLit || keyLit.end > end) {
        props.clear()
        hasOpaqueEntries = true
        continue
      }
      const afterKey = skipWhitespace(masked, keyLit.end)
      if (afterKey < end && masked[afterKey] === ':') {
        props.set(keyLit.value, parseStaticPropertyValue(withoutComments, masked, afterKey + 1, end))
      }
      else {
        props.set(keyLit.value, { kind: 'dynamic' })
      }
      continue
    }

    const key = readIdentAt(masked, start)
    if (!key || key.end > end) {
      if (!/^\d/.test(withoutComments[start])) {
        props.clear()
        hasOpaqueEntries = true
      }
      continue
    }
    if (masked[key.end] === '\\') {
      props.clear()
      hasOpaqueEntries = true
      continue
    }

    const afterKey = skipWhitespace(masked, key.end)
    if (afterKey < end && masked[afterKey] === ':') {
      props.set(key.name, parseStaticPropertyValue(withoutComments, masked, afterKey + 1, end))
      continue
    }

    if (key.name === 'get' || key.name === 'set' || key.name === 'async') {
      const nextStart = skipWhitespace(withoutComments, key.end)
      if (nextStart < end) {
        if (masked[nextStart] === '[' || masked[nextStart] === '\\') {
          props.clear()
          hasOpaqueEntries = true
        }
        else if ((withoutComments[nextStart] === '\'' || withoutComments[nextStart] === '"') && masked[nextStart] === ' ') {
          const nextLit = parseJsStringLiteralAt(withoutComments, nextStart)
          if (nextLit) {
            props.set(nextLit.value, { kind: 'dynamic' })
          }
          else {
            props.clear()
            hasOpaqueEntries = true
          }
        }
        else {
          const nextIdent = readIdentAt(masked, nextStart)
          if (nextIdent) {
            if (masked[nextIdent.end] === '\\') {
              props.clear()
              hasOpaqueEntries = true
            }
            else {
              props.set(nextIdent.name, { kind: 'dynamic' })
            }
          }
          else if (!/^\d/.test(withoutComments[nextStart])) {
            props.clear()
            hasOpaqueEntries = true
          }
        }
        continue
      }
    }

    // Shorthand property or method definition — mark as dynamic so any earlier static value is invalidated.
    props.set(key.name, { kind: 'dynamic' })
  }

  return { props, hasOpaqueEntries }
}

function getStaticString(props: Map<string, StaticPropertyValue>, key: string): string | undefined {
  const entry = props.get(key)
  return entry?.kind === 'string' ? asNonEmptyString(entry.value) : undefined
}

function getStaticNumber(props: Map<string, StaticPropertyValue>, key: string): number | undefined {
  const entry = props.get(key)
  if (entry?.kind === 'number')
    return entry.value
  if (entry?.kind === 'string')
    return parseOptionalNumber(entry.value)
  return undefined
}

function getStaticBoolean(props: Map<string, StaticPropertyValue>, key: string): boolean | undefined {
  const entry = props.get(key)
  return entry?.kind === 'boolean' ? entry.value : undefined
}

export interface StaticCapacitorConfigExtract {
  appId?: string
  appName?: string
  webDir?: string
  liveUpdates?: Record<string, unknown>
  capacitorUpdater?: Record<string, unknown>
  hasUnresolvedApiHost: boolean
  unresolvedApiHostReason?: string
  hasUnresolvedUpdaterAppId: boolean
  unresolvedUpdaterAppIdReason?: string
}

export function extractStaticCapacitorConfig(source: string): StaticCapacitorConfigExtract {
  // Mask single-line (`//`) and block (`/* ... */`) comments with spaces while
  // preserving string/template literals (such as `https://...`) and exact offsets.
  const withoutComments = maskTsJsCommentsPreserveStrings(source)
  const masked = maskTsJsCommentsAndStrings(source)

  // Scope static extraction strictly to the statically resolved exported config object.
  // If the export cannot be statically established, return empty instead of scraping
  // unrelated helper objects elsewhere in the file, and mark API host and updater appId
  // resolution inconclusive.
  const exportedObj = locateExportedConfigObject(masked, withoutComments)
  if (!exportedObj) {
    const reason = 'Capacitor config export is dynamic or mutated and could not be statically resolved'
    return {
      hasUnresolvedApiHost: true,
      unresolvedApiHostReason: reason,
      hasUnresolvedUpdaterAppId: true,
      unresolvedUpdaterAppIdReason: reason,
    }
  }

  const rootEntries = parseStaticObjectEntries(withoutComments, masked, exportedObj.openBrace, exportedObj.closeBrace)
  const rootProps = rootEntries.props
  const result: StaticCapacitorConfigExtract = {
    appId: getStaticString(rootProps, 'appId'),
    appName: getStaticString(rootProps, 'appName'),
    webDir: getStaticString(rootProps, 'webDir'),
    hasUnresolvedApiHost: false,
    hasUnresolvedUpdaterAppId: false,
  }

  const pluginsEntry = rootProps.get('plugins')
  if (pluginsEntry?.kind === 'object') {
    const pluginsEntries = parseStaticObjectEntries(withoutComments, masked, pluginsEntry.openBrace, pluginsEntry.closeBrace)
    const pluginsProps = pluginsEntries.props

    let liveUpdatesEntry: StaticPropertyValue | undefined
    for (const alias of ['LiveUpdates', 'IonicDeploy', 'Deploy']) {
      const candidate = pluginsProps.get(alias)
      if (candidate && candidate.kind !== 'null') {
        liveUpdatesEntry = candidate
        break
      }
    }
    if (liveUpdatesEntry?.kind === 'object') {
      const liveProps = parseStaticObjectEntries(withoutComments, masked, liveUpdatesEntry.openBrace, liveUpdatesEntry.closeBrace).props
      const liveUpdates: Record<string, unknown> = {}
      for (const key of ['appId', 'channel', 'autoUpdateMethod', 'updateMethod', 'strategy', 'key']) {
        const val = getStaticString(liveProps, key)
        if (val !== undefined)
          liveUpdates[key] = val
      }
      for (const key of ['maxVersions', 'minBackgroundDuration']) {
        const val = getStaticNumber(liveProps, key)
        if (val !== undefined)
          liveUpdates[key] = val
      }
      const enabled = getStaticBoolean(liveProps, 'enabled')
      if (enabled !== undefined)
        liveUpdates.enabled = enabled
      if (Object.keys(liveUpdates).length > 0)
        result.liveUpdates = liveUpdates
    }

    const updaterEntry = pluginsProps.get('CapacitorUpdater')
    if (updaterEntry) {
      const updater: Record<string, unknown> = {}
      if (updaterEntry.kind === 'object') {
        const updaterEntries = parseStaticObjectEntries(withoutComments, masked, updaterEntry.openBrace, updaterEntry.closeBrace)
        const updaterProps = updaterEntries.props
        const appIdEntry = updaterProps.get('appId')
        const appId = getStaticString(updaterProps, 'appId')
        if (appId !== undefined)
          updater.appId = appId
        if (appIdEntry && appIdEntry.kind !== 'string') {
          result.hasUnresolvedUpdaterAppId = true
          result.unresolvedUpdaterAppIdReason = 'CapacitorUpdater.appId is not a static string literal'
        }
        else if (updaterEntries.hasOpaqueEntries && !appIdEntry) {
          result.hasUnresolvedUpdaterAppId = true
          result.unresolvedUpdaterAppIdReason = 'CapacitorUpdater contains spread or dynamic keys that may define appId'
        }
        const autoUpdateBool = getStaticBoolean(updaterProps, 'autoUpdate')
        const autoUpdateStr = getStaticString(updaterProps, 'autoUpdate')
        if (autoUpdateBool !== undefined)
          updater.autoUpdate = autoUpdateBool
        else if (autoUpdateStr !== undefined)
          updater.autoUpdate = autoUpdateStr
        const defaultChannel = getStaticString(updaterProps, 'defaultChannel')
        if (defaultChannel !== undefined)
          updater.defaultChannel = defaultChannel
        const directUpdateBool = getStaticBoolean(updaterProps, 'directUpdate')
        const directUpdateStr = getStaticString(updaterProps, 'directUpdate')
        if (directUpdateBool !== undefined)
          updater.directUpdate = directUpdateBool
        else if (directUpdateStr !== undefined)
          updater.directUpdate = directUpdateStr
        const autoDeleteFailed = getStaticBoolean(updaterProps, 'autoDeleteFailed')
        if (autoDeleteFailed !== undefined)
          updater.autoDeleteFailed = autoDeleteFailed
        const autoDeletePrevious = getStaticBoolean(updaterProps, 'autoDeletePrevious')
        if (autoDeletePrevious !== undefined)
          updater.autoDeletePrevious = autoDeletePrevious
        const localApiEntry = updaterProps.get('localApi')
        const localSupaEntry = updaterProps.get('localSupa')
        const localApi = getStaticString(updaterProps, 'localApi')
        if (localApi !== undefined)
          updater.localApi = localApi
        const localSupa = getStaticString(updaterProps, 'localSupa')
        if (localSupa !== undefined)
          updater.localSupa = localSupa

        if (localApiEntry && localApiEntry.kind !== 'string') {
          result.hasUnresolvedApiHost = true
          result.unresolvedApiHostReason = 'CapacitorUpdater.localApi is not a static string literal'
        }
        else if (localApi === undefined) {
          if (updaterEntries.hasOpaqueEntries && (!localApiEntry || !localSupaEntry)) {
            result.hasUnresolvedApiHost = true
            result.unresolvedApiHostReason = 'CapacitorUpdater contains spread or dynamic keys that may define localApi or localSupa'
          }
          else if (localSupaEntry && localSupaEntry.kind !== 'string') {
            result.hasUnresolvedApiHost = true
            result.unresolvedApiHostReason = 'CapacitorUpdater.localSupa is not a static string literal'
          }
        }
      }
      else {
        const reason = 'CapacitorUpdater is not a static object literal'
        result.hasUnresolvedApiHost = true
        result.unresolvedApiHostReason = reason
        result.hasUnresolvedUpdaterAppId = true
        result.unresolvedUpdaterAppIdReason = reason
      }
      result.capacitorUpdater = updater
    }
    else if (pluginsEntries.hasOpaqueEntries) {
      const reason = 'plugins contains spread or dynamic keys that may define CapacitorUpdater'
      result.hasUnresolvedApiHost = true
      result.unresolvedApiHostReason = reason
      result.hasUnresolvedUpdaterAppId = true
      result.unresolvedUpdaterAppIdReason = reason
    }
  }
  else if (pluginsEntry) {
    const reason = 'plugins is not a static object literal'
    result.hasUnresolvedApiHost = true
    result.unresolvedApiHostReason = reason
    result.hasUnresolvedUpdaterAppId = true
    result.unresolvedUpdaterAppIdReason = reason
  }
  else if (rootEntries.hasOpaqueEntries) {
    const reason = 'exported Capacitor config contains spread or dynamic keys that may define plugins'
    result.hasUnresolvedApiHost = true
    result.unresolvedApiHostReason = reason
    result.hasUnresolvedUpdaterAppId = true
    result.unresolvedUpdaterAppIdReason = reason
  }

  return result
}

export function stripXmlComments(xml: string): string {
  let current = xml
  while (true) {
    let cursor = 0
    let start = current.indexOf('<!--', cursor)
    if (start === -1)
      return current

    const parts: string[] = []
    while (start !== -1) {
      parts.push(current.slice(cursor, start))
      const end = current.indexOf('-->', start + 4)
      if (end === -1) {
        cursor = current.length
        break
      }
      cursor = end + 3
      start = current.indexOf('<!--', cursor)
    }
    if (cursor < current.length)
      parts.push(current.slice(cursor))
    current = parts.join('')
  }
}

const XML_PREDEFINED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: '\'',
}

function decodeXmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|amp|lt|gt|quot|apos);/gi, (match, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const codePoint = Number.parseInt(entity.slice(2), 16)
      return Number.isFinite(codePoint) && codePoint >= 0 && codePoint <= 0x10FFFF
        ? String.fromCodePoint(codePoint)
        : match
    }
    if (entity.startsWith('#')) {
      const codePoint = Number.parseInt(entity.slice(1), 10)
      return Number.isFinite(codePoint) && codePoint >= 0 && codePoint <= 0x10FFFF
        ? String.fromCodePoint(codePoint)
        : match
    }
    return XML_PREDEFINED_ENTITIES[entity.toLowerCase()] ?? match
  })
}

function parseCordovaConfigXml(xml: string): { widgetId?: string, variables: Record<string, string> } {
  const variables: Record<string, string> = {}

  try {
    let hadFatalError = false
    const doc = new DOMParser({
      onError: (level) => {
        if (level === 'fatalError')
          hadFatalError = true
      },
    }).parseFromString(xml, 'text/xml')

    const root = doc.documentElement
    if (!hadFatalError && root) {
      const widgetId = root.nodeName.toLowerCase() === 'widget'
        ? (root.getAttribute('id')?.trim() || undefined)
        : undefined

      const allElements = doc.getElementsByTagName('*')
      for (let i = 0; i < allElements.length; i++) {
        const el = allElements[i]
        if (el.nodeName.toLowerCase() !== 'plugin')
          continue
        if (el.getAttribute('name')?.trim().toLowerCase() !== 'cordova-plugin-ionic')
          continue
        const pluginChildren = el.getElementsByTagName('*')
        for (let j = 0; j < pluginChildren.length; j++) {
          const child = pluginChildren[j]
          if (child.nodeName.toLowerCase() !== 'variable')
            continue
          const key = child.getAttribute('name')?.trim()
          const value = child.getAttribute('value')?.trim() ?? ''
          if (key && !(key in variables))
            variables[key] = value
        }
      }

      return { widgetId, variables }
    }
  }
  catch {
    // Fall back to comment-stripped regex parsing for malformed XML files.
  }

  const activeXml = stripXmlComments(xml)
  const widgetMatch = /<widget\b[^>]*\bid\s*=\s*["']([^"']+)["']/i.exec(activeXml)
  const widgetId = widgetMatch?.[1] ? decodeXmlEntities(widgetMatch[1]).trim() : undefined

  const pluginMatch = /<plugin\b[^>]*\bname\s*=\s*["']cordova-plugin-ionic["'][^>]*>([\s\S]*?)<\/plugin>/i.exec(activeXml)
  if (pluginMatch) {
    const block = pluginMatch[1]
    const varRegex = /<variable\b[^>]*\bname\s*=\s*["']([^"']+)["'][^>]*\bvalue\s*=\s*["']([^"']*)["'][^>]*\/?>/gi
    let match = varRegex.exec(block)
    while (match) {
      const key = decodeXmlEntities(match[1]).trim()
      const value = decodeXmlEntities(match[2]).trim()
      if (key)
        variables[key] = value
      match = varRegex.exec(block)
    }
    const reverseRegex = /<variable\b[^>]*\bvalue\s*=\s*["']([^"']*)["'][^>]*\bname\s*=\s*["']([^"']+)["'][^>]*\/?>/gi
    match = reverseRegex.exec(block)
    while (match) {
      const value = decodeXmlEntities(match[1]).trim()
      const key = decodeXmlEntities(match[2]).trim()
      if (key && !(key in variables))
        variables[key] = value
      match = reverseRegex.exec(block)
    }
  }

  return { widgetId, variables }
}

export async function detectAppflowProject(projectDirInput: string): Promise<DetectedAppflowProject> {
  const projectDir = resolve(projectDirInput)
  if (!existsSync(projectDir) || !statSync(projectDir).isDirectory()) {
    throw new Error(`Project directory does not exist: ${projectDir}`)
  }

  const detected: DetectedAppflowProject = {
    projectDir,
    hasCapgoUpdaterPackage: false,
    hasExistingCapgoUpdaterConfig: false,
    hasUnresolvedApiHost: false,
    hasUnresolvedUpdaterAppId: false,
    detectedPackages: [],
    cordovaPluginVariables: {},
    warnings: [],
  }

  // 1. package.json
  const packageJsonPath = readSafeExistingFile(projectDir, join(projectDir, 'package.json'))
  let parsedPackageJson: Record<string, unknown> | undefined
  if (packageJsonPath) {
    detected.packageJsonPath = packageJsonPath
    try {
      const pkg = JSON.parse(await readFile(packageJsonPath, 'utf8')) as Record<string, unknown>
      parsedPackageJson = pkg
      for (const section of PACKAGE_SECTIONS) {
        const deps = asRecord(pkg[section])
        if (!deps)
          continue
        for (const [name, rawVersion] of Object.entries(deps)) {
          const version = typeof rawVersion === 'string' ? rawVersion : String(rawVersion ?? '')
          if (name === '@capgo/capacitor-updater')
            detected.hasCapgoUpdaterPackage = true
          if (isAppflowPackageName(name)) {
            detected.detectedPackages.push({
              name,
              version,
              section,
              replaceable: isRemovableAppflowPackageName(name),
            })
          }
        }
      }

      const cordova = asRecord(pkg.cordova)
      const cordovaPlugins = asRecord(cordova?.plugins)
      const ionicPluginVars = asRecord(cordovaPlugins?.['cordova-plugin-ionic'])
      if (ionicPluginVars) {
        for (const [key, value] of Object.entries(ionicPluginVars)) {
          if (value !== undefined && value !== null && String(value).trim() !== '') {
            detected.cordovaPluginVariables[key] = String(value).trim()
          }
        }
      }
    }
    catch (error) {
      detected.warnings.push(`Could not parse package.json: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const capacitorInfo = await detectCapacitorVersion(projectDir, parsedPackageJson)
  if (capacitorInfo.version)
    detected.capacitorVersion = capacitorInfo.version
  if (capacitorInfo.major !== undefined)
    detected.capacitorMajor = capacitorInfo.major

  // 2. capacitor.config.{ts,js,json}
  for (const candidate of CAPACITOR_CONFIG_CANDIDATES) {
    const configPath = readSafeExistingFile(projectDir, join(projectDir, candidate.filename))
    if (!configPath)
      continue

    detected.configFilePath = configPath
    detected.configFileKind = candidate.kind

    let loadedConfig: Record<string, unknown> | undefined
    detected.configParseMode = 'static'
    try {
      const rawSource = await readFile(configPath, 'utf8')
      detected.configFileContent = rawSource
      if (candidate.kind === 'json') {
        const parseSource = rawSource.startsWith('\uFEFF') ? rawSource.slice(1) : rawSource
        const parsed = JSON.parse(parseSource) as unknown
        loadedConfig = asRecord(parsed)
        if (!loadedConfig) {
          const reason = `Expected a JSON object in ${candidate.filename}`
          detected.warnings.push(`${reason}.`)
          detected.hasUnresolvedApiHost = true
          detected.unresolvedApiHostReason = reason
          detected.hasUnresolvedUpdaterAppId = true
          detected.unresolvedUpdaterAppIdReason = reason
        }
      }
      else {
        // Inspect JS/TS configs strictly statically to avoid executing untrusted project code.
        const staticExtract = extractStaticCapacitorConfig(rawSource)
        detected.hasUnresolvedApiHost = staticExtract.hasUnresolvedApiHost
        if (staticExtract.unresolvedApiHostReason)
          detected.unresolvedApiHostReason = staticExtract.unresolvedApiHostReason
        detected.hasUnresolvedUpdaterAppId = staticExtract.hasUnresolvedUpdaterAppId
        if (staticExtract.unresolvedUpdaterAppIdReason)
          detected.unresolvedUpdaterAppIdReason = staticExtract.unresolvedUpdaterAppIdReason
        loadedConfig = {
          ...(staticExtract.appId ? { appId: staticExtract.appId } : {}),
          ...(staticExtract.appName ? { appName: staticExtract.appName } : {}),
          ...(staticExtract.webDir ? { webDir: staticExtract.webDir } : {}),
          plugins: {
            ...(staticExtract.liveUpdates ? { LiveUpdates: staticExtract.liveUpdates } : {}),
            ...(staticExtract.capacitorUpdater ? { CapacitorUpdater: staticExtract.capacitorUpdater } : {}),
          },
        }
      }
    }
    catch {
      const reason = `Could not parse ${candidate.filename}`
      detected.warnings.push(`${reason}.`)
      detected.hasUnresolvedApiHost = true
      detected.unresolvedApiHostReason = reason
      detected.hasUnresolvedUpdaterAppId = true
      detected.unresolvedUpdaterAppIdReason = reason
    }

    if (loadedConfig) {
      detected.appId = asNonEmptyString(loadedConfig.appId) ?? detected.appId
      detected.appName = asNonEmptyString(loadedConfig.appName) ?? detected.appName
      detected.webDir = asNonEmptyString(loadedConfig.webDir) ?? detected.webDir

      const plugins = asRecord(loadedConfig.plugins)
      const liveUpdates = asRecord(plugins?.LiveUpdates) ?? asRecord(plugins?.IonicDeploy) ?? asRecord(plugins?.Deploy)
      if (liveUpdates) {
        detected.appflowAppId = asNonEmptyString(liveUpdates.appId) ?? detected.appflowAppId
        detected.channel = asNonEmptyString(liveUpdates.channel) ?? detected.channel
        detected.updateMethod = asNonEmptyString(liveUpdates.autoUpdateMethod)
          ?? asNonEmptyString(liveUpdates.updateMethod)
          ?? detected.updateMethod
        detected.maxVersions = parseOptionalNumber(liveUpdates.maxVersions) ?? detected.maxVersions
        detected.minBackgroundDuration = parseOptionalNumber(liveUpdates.minBackgroundDuration) ?? detected.minBackgroundDuration
        detected.strategy = asNonEmptyString(liveUpdates.strategy) ?? detected.strategy
        detected.signingKeyPath = asNonEmptyString(liveUpdates.key) ?? detected.signingKeyPath
      }

      const capgoUpdater = asRecord(plugins?.CapacitorUpdater)
      if (capgoUpdater) {
        detected.hasExistingCapgoUpdaterConfig = true
        detected.existingCapgoUpdaterConfig = capgoUpdater
      }
    }

    break
  }

  // 3. ionic.config.json
  const ionicConfigPath = readSafeExistingFile(projectDir, join(projectDir, 'ionic.config.json'))
  if (ionicConfigPath) {
    detected.ionicConfigPath = ionicConfigPath
    try {
      const ionicConfig = JSON.parse(await readFile(ionicConfigPath, 'utf8')) as Record<string, unknown>
      const directId = asNonEmptyString(ionicConfig.id) ?? asNonEmptyString(ionicConfig.app_id)
      if (directId && !detected.appflowAppId)
        detected.appflowAppId = directId
      if (!detected.appName)
        detected.appName = asNonEmptyString(ionicConfig.name)

      const projects = asRecord(ionicConfig.projects)
      if (projects && !detected.appflowAppId) {
        for (const projectValue of Object.values(projects)) {
          const projectEntry = asRecord(projectValue)
          const projId = asNonEmptyString(projectEntry?.id) ?? asNonEmptyString(projectEntry?.app_id)
          if (projId) {
            detected.appflowAppId = projId
            break
          }
        }
      }
    }
    catch (error) {
      detected.warnings.push(`Could not parse ionic.config.json: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  // 4. config.xml (Cordova / hybrid fallback)
  const configXmlPath = readSafeExistingFile(projectDir, join(projectDir, 'config.xml'))
  if (configXmlPath) {
    detected.configXmlPath = configXmlPath
    try {
      const xml = await readFile(configXmlPath, 'utf8')
      const parsedXml = parseCordovaConfigXml(xml)
      if (parsedXml.widgetId && !detected.appId)
        detected.appId = parsedXml.widgetId
      for (const [key, value] of Object.entries(parsedXml.variables)) {
        if (!(key in detected.cordovaPluginVariables))
          detected.cordovaPluginVariables[key] = value
      }
    }
    catch (error) {
      detected.warnings.push(`Could not parse config.xml: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  // Fill any unset fields from cordova-plugin-ionic variables
  const vars = detected.cordovaPluginVariables
  if (!detected.appflowAppId && vars.APP_ID)
    detected.appflowAppId = vars.APP_ID
  if (!detected.channel && vars.CHANNEL_NAME)
    detected.channel = vars.CHANNEL_NAME
  if (!detected.updateMethod && vars.UPDATE_METHOD)
    detected.updateMethod = vars.UPDATE_METHOD
  if (detected.maxVersions === undefined && vars.MAX_STORE)
    detected.maxVersions = parseOptionalNumber(vars.MAX_STORE)
  if (detected.minBackgroundDuration === undefined && vars.MIN_BACKGROUND_DURATION)
    detected.minBackgroundDuration = parseOptionalNumber(vars.MIN_BACKGROUND_DURATION)

  return detected
}
