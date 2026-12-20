import type {
  AppflowExportApp,
  AppflowMigrationPlan,
  CapgoUpdaterSuggestedConfig,
  ConfigPatchPlan,
  DetectedAppflowProject,
  MigrationChecklistStep,
  ParsedAppflowExport,
} from './types'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { CAPGO_UPDATER_PACKAGE, getUpdaterVersionForCapacitorMajor, LATEST_CAPACITOR_MAJOR } from '../init/updater'
import { redactSecrets } from '../support/redact'
import { isRemovableAppflowPackageName } from './detect'
import {
  findMatchingClose,
  locateExportedConfigObject,
  maskTsJsCommentsAndStrings,
  maskTsJsCommentsPreserveStrings,
  parseJsStringLiteralAt,
  readIdentAt,
  skipWhitespace,
  splitTopLevelObjectEntries,
} from './ts-scanner'

const SAFE_SHELL_ARG_RE = /^[\w./@:+-]+$/
const SENSITIVE_CONFIG_KEY_RE = /(?:^|[\s,{;+-])((?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|[A-Z_$][\w$-]*)\s*:\s*)(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`((?:[^`\\]|\\.)*)`)/gi
const SENSITIVE_KEY_NAME_RE = /(?:token|secret|password|passwd|pwd|apikey|api[_-]?key|private[_-]?key|auth(?:orization)?|proxy[-_]?authorization|cookie|set[-_]?cookie|credential|x[-_]?api[-_]?key)/i
const AUTH_SCHEME_RE = /\b(Bearer|Basic|Digest)\s+[A-Z0-9._~+/=-]{4,}/gi

export function redactSensitiveConfigText(text: string): string {
  if (!text)
    return text
  let redacted = redactSecrets(text)
  redacted = redacted.replace(
    SENSITIVE_CONFIG_KEY_RE,
    (fullMatch, prefix: string, dblVal?: string, sglVal?: string, tplVal?: string) => {
      const colonIdx = prefix.lastIndexOf(':')
      const rawKey = prefix.slice(0, colonIdx).trim().replace(/^["'`]|["'`]$/g, '')
      if (!SENSITIVE_KEY_NAME_RE.test(rawKey))
        return fullMatch
      const leading = fullMatch.slice(0, fullMatch.indexOf(prefix))
      if (dblVal !== undefined)
        return `${leading}${prefix}"[REDACTED]"`
      if (sglVal !== undefined)
        return `${leading}${prefix}'[REDACTED]'`
      if (tplVal !== undefined)
        return `${leading}${prefix}\`[REDACTED]\``
      return fullMatch
    },
  )
  redacted = redacted.replace(AUTH_SCHEME_RE, '$1 [REDACTED]')
  return redacted
}

export function redactSensitiveObject(value: unknown): unknown {
  if (Array.isArray(value))
    return value.map(redactSensitiveObject)
  if (!value || typeof value !== 'object')
    return typeof value === 'string' ? redactSensitiveConfigText(value) : value
  const out: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    out[key] = SENSITIVE_KEY_NAME_RE.test(key) ? '[REDACTED]' : redactSensitiveObject(entry)
  }
  return out
}

function serializeTsStringLiteral(value: string): string {
  let escaped = ''
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]
    const code = value.charCodeAt(i)
    if (ch === '\\')
      escaped += '\\\\'
    else if (ch === '\'')
      escaped += '\\\''
    else if (ch === '\n')
      escaped += '\\n'
    else if (ch === '\r')
      escaped += '\\r'
    else if (ch === '\t')
      escaped += '\\t'
    else if (ch === '\b')
      escaped += '\\b'
    else if (ch === '\f')
      escaped += '\\f'
    else if (code === 0x2028)
      escaped += '\\u2028'
    else if (code === 0x2029)
      escaped += '\\u2029'
    else if (code < 0x20 || code === 0x7F)
      escaped += `\\u${code.toString(16).padStart(4, '0')}`
    else
      escaped += ch
  }
  return `'${escaped}'`
}

function shellQuoteArg(value: string): string {
  if (value.length > 0 && SAFE_SHELL_ARG_RE.test(value))
    return value
  return `'${value.replace(/'/g, '\'\\\'\'')}'`
}

export function createSimpleUnifiedDiff(fileLabel: string, original: string, updated: string): string {
  const beforeLines = original.split('\n')
  const afterLines = updated.split('\n')
  const output: string[] = [`--- a/${fileLabel}`, `+++ b/${fileLabel}`]

  let start = 0
  while (start < beforeLines.length && start < afterLines.length && beforeLines[start] === afterLines[start])
    start += 1

  let beforeEnd = beforeLines.length - 1
  let afterEnd = afterLines.length - 1
  while (beforeEnd >= start && afterEnd >= start && beforeLines[beforeEnd] === afterLines[afterEnd]) {
    beforeEnd -= 1
    afterEnd -= 1
  }

  if (start > beforeEnd && start > afterEnd)
    return ''

  const contextStart = Math.max(0, start - 2)
  const beforeContextEnd = Math.min(beforeLines.length - 1, beforeEnd + 2)
  const afterContextEnd = Math.min(afterLines.length - 1, afterEnd + 2)
  const oldCount = beforeContextEnd - contextStart + 1
  const newCount = afterContextEnd - contextStart + 1
  output.push(`@@ -${contextStart + 1},${oldCount} +${contextStart + 1},${newCount} @@`)

  for (let i = contextStart; i < start; i++)
    output.push(` ${beforeLines[i]}`)
  for (let i = start; i <= beforeEnd; i++)
    output.push(`-${beforeLines[i]}`)
  for (let i = start; i <= afterEnd; i++)
    output.push(`+${afterLines[i]}`)
  for (let i = beforeEnd + 1; i <= beforeContextEnd; i++)
    output.push(` ${beforeLines[i]}`)

  return output.join('\n')
}

function formatTsUpdaterEntries(config: CapgoUpdaterSuggestedConfig, indent: string): string {
  const inner = `${indent}  `
  const lines: string[] = [`${indent}CapacitorUpdater: {`]
  if (config.appId)
    lines.push(`${inner}appId: ${serializeTsStringLiteral(config.appId)},`)
  const renderedAutoUpdate = typeof config.autoUpdate === 'string'
    ? serializeTsStringLiteral(config.autoUpdate)
    : String(config.autoUpdate)
  lines.push(`${inner}autoUpdate: ${renderedAutoUpdate},`)
  if (config.defaultChannel)
    lines.push(`${inner}defaultChannel: ${serializeTsStringLiteral(config.defaultChannel)},`)
  if (config.directUpdate !== undefined) {
    const rendered = typeof config.directUpdate === 'string'
      ? serializeTsStringLiteral(config.directUpdate)
      : String(config.directUpdate)
    lines.push(`${inner}directUpdate: ${rendered},`)
  }
  if (config.autoDeleteFailed !== undefined)
    lines.push(`${inner}autoDeleteFailed: ${String(config.autoDeleteFailed)},`)
  if (config.autoDeletePrevious !== undefined)
    lines.push(`${inner}autoDeletePrevious: ${String(config.autoDeletePrevious)},`)
  lines.push(`${indent}},`)
  return lines.join('\n')
}

function buildConfigSnippetPreview(config: CapgoUpdaterSuggestedConfig): string {
  return [
    'plugins: {',
    formatTsUpdaterEntries(config, '  '),
    '}',
  ].join('\n')
}

function buildJsonConfigSnippetPreview(config: CapgoUpdaterSuggestedConfig): string {
  return JSON.stringify({
    plugins: {
      CapacitorUpdater: config,
    },
  }, null, 2)
}

function describeUpdaterConflicts(
  existing: Record<string, unknown> | undefined,
  suggested: CapgoUpdaterSuggestedConfig,
): string[] {
  if (!existing)
    return []
  const conflicts: string[] = []
  for (const [key, suggestedVal] of Object.entries(suggested)) {
    if (suggestedVal !== undefined && Object.hasOwn(existing, key) && existing[key] !== suggestedVal) {
      // Never serialize raw existing values here — they may be arbitrary objects
      // containing nested credentials or tokens.
      const expectedType = typeof suggestedVal
      conflicts.push(`${key} (expected ${expectedType} ${JSON.stringify(suggestedVal)})`)
    }
  }
  return conflicts
}

interface ResolvedExportScope {
  matchedApp?: AppflowExportApp
  matchedChannelAppId?: string
  ambiguous: boolean
  warning?: string
}

function buildNativeBundleIdsByAppId(exportData: ParsedAppflowExport): Map<string, Set<string>> {
  const index = new Map<string, Set<string>>()
  for (const cfg of exportData.nativeConfigs) {
    if (!cfg.appId || !cfg.bundleId)
      continue
    const lowerAppId = cfg.appId.toLowerCase()
    let set = index.get(lowerAppId)
    if (!set) {
      set = new Set<string>()
      index.set(lowerAppId, set)
    }
    set.add(cfg.bundleId.toLowerCase())
  }
  return index
}

function exportAppHasAnyBundleId(
  app: AppflowExportApp,
  nativeBundleIdsByAppId: Map<string, Set<string>>,
): boolean {
  if (app.bundleId)
    return true
  const indexed = nativeBundleIdsByAppId.get(app.id.toLowerCase())
  return Boolean(indexed && indexed.size > 0)
}

function exportAppHasBundleId(
  app: AppflowExportApp,
  needleLower: string,
  nativeBundleIdsByAppId: Map<string, Set<string>>,
): boolean {
  if (app.bundleId?.toLowerCase() === needleLower)
    return true
  return nativeBundleIdsByAppId.get(app.id.toLowerCase())?.has(needleLower) ?? false
}

function formatExportAppsSummary(apps: AppflowExportApp[]): string {
  return apps
    .map(app => `${app.id}${app.bundleId ? ` (${app.bundleId})` : app.name ? ` (${app.name})` : ''}`)
    .join(', ')
}

function resolveExportAppScope(
  exportData: ParsedAppflowExport | undefined,
  detected: DetectedAppflowProject,
  overrideAppId?: string,
): ResolvedExportScope {
  if (!exportData)
    return { ambiguous: false }

  const nativeBundleIdsByAppId = buildNativeBundleIdsByAppId(exportData)
  const overrideTrimmed = overrideAppId?.trim()
  const detectedAppflowId = detected.appflowAppId?.trim()
  const detectedUpdaterAppId = typeof detected.existingCapgoUpdaterConfig?.appId === 'string'
    && detected.existingCapgoUpdaterConfig.appId.trim()
    ? detected.existingCapgoUpdaterConfig.appId.trim()
    : undefined
  const detectedBundleId = detected.appId?.trim() ?? detectedUpdaterAppId
  const localBundleIds = new Set(
    [detected.appId?.trim(), detectedUpdaterAppId]
      .filter((value): value is string => Boolean(value))
      .map(value => value.toLowerCase()),
  )

  if (exportData.apps.length === 1) {
    const onlyApp = exportData.apps[0]
    if (!overrideTrimmed) {
      const appflowIdConflicts = Boolean(
        detectedAppflowId
        && onlyApp.id.toLowerCase() !== detectedAppflowId.toLowerCase(),
      )
      const bundleIdConflicts = Boolean(
        localBundleIds.size > 0
        && exportAppHasAnyBundleId(onlyApp, nativeBundleIdsByAppId)
        && ![...localBundleIds].some(id => exportAppHasBundleId(onlyApp, id, nativeBundleIdsByAppId)),
      )
      if (appflowIdConflicts || bundleIdConflicts) {
        const localIdentity = [detectedAppflowId, detectedBundleId].filter(Boolean).join(' / ')
        const exportIdentity = formatExportAppsSummary([onlyApp])
        return {
          ambiguous: true,
          warning: `Appflow export app "${exportIdentity}" does not match local project identity (${localIdentity}). Exported channels were skipped to avoid merging unrelated apps; pass --app-id <bundle-id-or-appflow-id> to explicitly authorize migrating across app IDs.`,
        }
      }
    }
    return {
      matchedApp: onlyApp,
      matchedChannelAppId: onlyApp.id,
      ambiguous: false,
    }
  }

  if (exportData.apps.length > 1) {
    if (overrideTrimmed) {
      const needle = overrideTrimmed.toLowerCase()
      const matches = exportData.apps.filter(
        app => app.id.toLowerCase() === needle || exportAppHasBundleId(app, needle, nativeBundleIdsByAppId),
      )
      if (matches.length === 1) {
        return {
          matchedApp: matches[0],
          matchedChannelAppId: matches[0].id,
          ambiguous: false,
        }
      }
      if (matches.length > 1) {
        return {
          ambiguous: true,
          warning: `Multiple exported Appflow apps matched --app-id "${overrideTrimmed}" (${formatExportAppsSummary(matches)}). Exported channels were skipped to avoid merging unrelated apps; pass a unique Appflow app ID with --app-id.`,
        }
      }
    }

    if (detectedAppflowId) {
      const needle = detectedAppflowId.toLowerCase()
      const matches = exportData.apps.filter(app => app.id.toLowerCase() === needle)
      if (matches.length === 1) {
        return {
          matchedApp: matches[0],
          matchedChannelAppId: matches[0].id,
          ambiguous: false,
        }
      }
    }

    if (detectedBundleId) {
      const needle = detectedBundleId.toLowerCase()
      const matches = exportData.apps.filter(
        app => exportAppHasBundleId(app, needle, nativeBundleIdsByAppId),
      )
      if (matches.length === 1) {
        return {
          matchedApp: matches[0],
          matchedChannelAppId: matches[0].id,
          ambiguous: false,
        }
      }
      if (matches.length > 1) {
        return {
          ambiguous: true,
          warning: `Multiple exported Appflow apps matched bundle ID "${detectedBundleId}" (${formatExportAppsSummary(matches)}). Exported channels were skipped to avoid merging unrelated apps; re-run with --app-id <appflow-app-id> to select the target app.`,
        }
      }
    }

    return {
      ambiguous: true,
      warning: `Appflow export contains ${exportData.apps.length} apps (${formatExportAppsSummary(exportData.apps)}) and none matched this project unambiguously. Exported channels were skipped to avoid merging unrelated apps; re-run with --app-id <bundle-id-or-appflow-id> to select the target app.`,
    }
  }

  // Export has no `apps` records: inspect distinct appIds present on channels.
  const distinctChannelAppIds = new Map<string, string>()
  for (const ch of exportData.channels) {
    if (ch.appId) {
      const lower = ch.appId.toLowerCase()
      if (!distinctChannelAppIds.has(lower))
        distinctChannelAppIds.set(lower, ch.appId)
    }
  }

  if (distinctChannelAppIds.size <= 1) {
    const onlyId = distinctChannelAppIds.size === 1 ? [...distinctChannelAppIds.values()][0] : undefined
    if (onlyId && !overrideTrimmed) {
      const onlyBundleIds = nativeBundleIdsByAppId.get(onlyId.toLowerCase()) ?? new Set<string>()
      const appflowIdConflicts = Boolean(
        detectedAppflowId
        && onlyId.toLowerCase() !== detectedAppflowId.toLowerCase(),
      )
      const bundleIdConflicts = Boolean(
        localBundleIds.size > 0
        && onlyBundleIds.size > 0
        && ![...localBundleIds].some(id => onlyBundleIds.has(id)),
      )
      if (appflowIdConflicts || bundleIdConflicts) {
        const localIdentity = [detectedAppflowId, detectedBundleId].filter(Boolean).join(' / ')
        return {
          ambiguous: true,
          warning: `Appflow export channels belong to app "${onlyId}" which does not match local project identity (${localIdentity}). Exported channels were skipped to avoid merging unrelated apps; pass --app-id <bundle-id-or-appflow-id> to explicitly authorize migrating across app IDs.`,
        }
      }
    }
    return { matchedChannelAppId: onlyId, ambiguous: false }
  }

  const findAppIdByNativeBundleId = (bundleId: string): string[] => {
    const needle = bundleId.toLowerCase()
    const matched = new Set<string>()
    for (const cfg of exportData.nativeConfigs) {
      if (cfg.bundleId && cfg.bundleId.toLowerCase() === needle && cfg.appId) {
        const canonical = distinctChannelAppIds.get(cfg.appId.toLowerCase())
        if (canonical)
          matched.add(canonical)
      }
    }
    return [...matched]
  }

  const candidateSelectors = [overrideAppId?.trim(), detected.appflowAppId?.trim(), detected.appId?.trim()].filter(Boolean) as string[]
  for (const selector of candidateSelectors) {
    const direct = distinctChannelAppIds.get(selector.toLowerCase())
    if (direct)
      return { matchedChannelAppId: direct, ambiguous: false }
    const byBundle = findAppIdByNativeBundleId(selector)
    if (byBundle.length === 1)
      return { matchedChannelAppId: byBundle[0], ambiguous: false }
  }

  return {
    ambiguous: true,
    warning: `Appflow export contains channels for multiple apps (${[...distinctChannelAppIds.values()].join(', ')}) and none matched this project unambiguously. Exported channels were skipped to avoid merging unrelated apps; re-run with --app-id <bundle-id-or-appflow-id> to select the target app.`,
  }
}

function findExportedPluginsInsertionLine(
  originalContent: string,
  withoutComments: string,
  maskedContent: string,
): { matchStart: number, matchEnd: number, baseIndent: string } | null {
  const exportedObj = locateExportedConfigObject(maskedContent, withoutComments)
  if (!exportedObj)
    return null

  const entries = splitTopLevelObjectEntries(maskedContent, exportedObj.openBrace, exportedObj.closeBrace)
  const pluginsMatches: Array<{ keyStart: number, openBrace: number, closeBrace: number }> = []
  const spreadPositions: number[] = []

  for (const entry of entries) {
    const rawStart = skipWhitespace(withoutComments, entry.start)
    const start = skipWhitespace(maskedContent, entry.start)
    let end = entry.end
    while (end > start && /\s/.test(maskedContent[end - 1]))
      end -= 1
    if (rawStart >= entry.end)
      continue

    if (maskedContent.slice(start, start + 3) === '...') {
      spreadPositions.push(start)
      continue
    }

    // Reject computed property keys or unicode-escaped identifiers we cannot verify safely.
    if (maskedContent[start] === '[' || maskedContent[start] === '\\')
      return null

    // Reject quoted 'plugins' keys (including escape sequences) or undecodable quoted keys.
    if ((withoutComments[rawStart] === '\'' || withoutComments[rawStart] === '"') && maskedContent[rawStart] === ' ') {
      const keyLit = parseJsStringLiteralAt(withoutComments, rawStart)
      if (!keyLit || keyLit.value === 'plugins')
        return null
      continue
    }

    const key = readIdentAt(maskedContent, start)
    if (!key)
      continue
    if (maskedContent[key.end] === '\\')
      return null

    if (key.name === 'get' || key.name === 'set' || key.name === 'async') {
      const nextRawStart = skipWhitespace(withoutComments, key.end)
      if (maskedContent[nextRawStart] === '[' || maskedContent[nextRawStart] === '\\')
        return null
      if ((withoutComments[nextRawStart] === '\'' || withoutComments[nextRawStart] === '"') && maskedContent[nextRawStart] === ' ') {
        const nextLit = parseJsStringLiteralAt(withoutComments, nextRawStart)
        if (!nextLit || nextLit.value === 'plugins')
          return null
        continue
      }
      const nextIdent = readIdentAt(maskedContent, nextRawStart)
      if (nextIdent && (nextIdent.name === 'plugins' || maskedContent[nextIdent.end] === '\\'))
        return null
      continue
    }

    if (key.name !== 'plugins')
      continue

    const colonPos = skipWhitespace(maskedContent, key.end)
    if (maskedContent[colonPos] !== ':')
      return null

    const valStart = skipWhitespace(maskedContent, colonPos + 1)
    if (maskedContent[valStart] !== '{')
      return null

    const pluginsClose = findMatchingClose(maskedContent, valStart, '{', '}')
    if (pluginsClose < 0 || pluginsClose >= exportedObj.closeBrace)
      return null

    const trailing = skipWhitespace(maskedContent, pluginsClose + 1)
    if (trailing < end)
      return null

    pluginsMatches.push({
      keyStart: key.start,
      openBrace: valStart,
      closeBrace: pluginsClose,
    })
  }

  if (pluginsMatches.length !== 1)
    return null

  const target = pluginsMatches[0]
  // A spread after `plugins: { ... }` on the exported config object could overwrite `plugins`.
  if (spreadPositions.some(pos => pos > target.keyStart))
    return null

  // Reject spreads, computed keys, undecodable quoted keys, unicode-escaped
  // identifiers, or any existing CapacitorUpdater entry inside `plugins: { ... }`
  // so `--apply` never inserts a duplicate CapacitorUpdater key.
  const pluginEntries = splitTopLevelObjectEntries(maskedContent, target.openBrace, target.closeBrace)
  for (const pluginEntry of pluginEntries) {
    const rawStart = skipWhitespace(withoutComments, pluginEntry.start)
    const entryStart = skipWhitespace(maskedContent, pluginEntry.start)
    if (rawStart >= pluginEntry.end)
      continue
    if (
      maskedContent.slice(entryStart, entryStart + 3) === '...'
      || maskedContent[entryStart] === '['
      || maskedContent[entryStart] === '\\'
    ) {
      return null
    }
    if ((withoutComments[rawStart] === '\'' || withoutComments[rawStart] === '"') && maskedContent[rawStart] === ' ') {
      const keyLit = parseJsStringLiteralAt(withoutComments, rawStart)
      if (!keyLit || keyLit.value === 'CapacitorUpdater')
        return null
      continue
    }
    const key = readIdentAt(maskedContent, entryStart)
    if (!key || maskedContent[key.end] === '\\' || key.name === 'CapacitorUpdater')
      return null
    if (key.name === 'get' || key.name === 'set' || key.name === 'async') {
      const nextRawStart = skipWhitespace(withoutComments, key.end)
      if (maskedContent[nextRawStart] === '[' || maskedContent[nextRawStart] === '\\')
        return null
      if ((withoutComments[nextRawStart] === '\'' || withoutComments[nextRawStart] === '"') && maskedContent[nextRawStart] === ' ') {
        const nextLit = parseJsStringLiteralAt(withoutComments, nextRawStart)
        if (!nextLit || nextLit.value === 'CapacitorUpdater')
          return null
        continue
      }
      const nextIdent = readIdentAt(maskedContent, nextRawStart)
      if (nextIdent && (nextIdent.name === 'CapacitorUpdater' || maskedContent[nextIdent.end] === '\\'))
        return null
    }
  }

  let lineStart = target.keyStart
  while (lineStart > 0 && originalContent[lineStart - 1] !== '\n')
    lineStart -= 1
  let lineEnd = target.openBrace + 1
  while (lineEnd < originalContent.length && originalContent[lineEnd] !== '\r' && originalContent[lineEnd] !== '\n')
    lineEnd += 1

  if (lineEnd >= originalContent.length)
    return null

  const maskedLine = maskedContent.slice(lineStart, lineEnd)
  if (!/^[ \t]*plugins\s*:\s*\{[ \t]*$/.test(maskedLine))
    return null

  const originalLine = originalContent.slice(lineStart, lineEnd)
  const originalLineMatch = /^([ \t]*)plugins\s*:\s*\{[ \t]*(?:\/\/[^\r\n]*)?$/.exec(originalLine)
  if (!originalLineMatch)
    return null

  return {
    matchStart: lineStart,
    matchEnd: lineEnd,
    baseIndent: originalLineMatch[1],
  }
}

interface JsonObjectEntrySpan {
  key: string
  keyStart: number
  keyEnd: number
  valueStart: number
  valueEnd: number
  valueKind: 'object' | 'array' | 'string' | 'number' | 'boolean' | 'null'
  objectEntries?: JsonObjectEntrySpan[]
}

const JSON_NUMBER_RE = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y

function skipJsonWs(src: string, pos: number): number {
  let i = pos
  while (i < src.length) {
    const ch = src[i]
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r')
      i += 1
    else
      break
  }
  return i
}

function scanJsonStringEnd(src: string, start: number): number {
  if (src[start] !== '"')
    return -1
  let i = start + 1
  while (i < src.length) {
    const ch = src[i]
    if (ch === '\\') {
      i += 2
      continue
    }
    if (ch === '"')
      return i + 1
    i += 1
  }
  return -1
}

function scanJsonValue(src: string, start: number): {
  kind: 'object' | 'array' | 'string' | 'number' | 'boolean' | 'null'
  start: number
  end: number
  objectEntries?: JsonObjectEntrySpan[]
} | null {
  const pos = skipJsonWs(src, start)
  if (pos >= src.length)
    return null
  const ch = src[pos]
  if (ch === '"') {
    const end = scanJsonStringEnd(src, pos)
    return end < 0 ? null : { kind: 'string', start: pos, end }
  }
  if (ch === '{') {
    const entries: JsonObjectEntrySpan[] = []
    let i = skipJsonWs(src, pos + 1)
    if (src[i] === '}')
      return { kind: 'object', start: pos, end: i + 1, objectEntries: entries }
    while (i < src.length) {
      const keyStart = skipJsonWs(src, i)
      const keyEnd = scanJsonStringEnd(src, keyStart)
      if (keyEnd < 0)
        return null
      let key: string
      try {
        key = JSON.parse(src.slice(keyStart, keyEnd)) as string
      }
      catch {
        return null
      }
      const colonPos = skipJsonWs(src, keyEnd)
      if (src[colonPos] !== ':')
        return null
      const val = scanJsonValue(src, colonPos + 1)
      if (!val)
        return null
      entries.push({
        key,
        keyStart,
        keyEnd,
        valueStart: val.start,
        valueEnd: val.end,
        valueKind: val.kind,
        objectEntries: val.objectEntries,
      })
      i = skipJsonWs(src, val.end)
      if (src[i] === ',') {
        i += 1
        continue
      }
      if (src[i] === '}')
        return { kind: 'object', start: pos, end: i + 1, objectEntries: entries }
      return null
    }
    return null
  }
  if (ch === '[') {
    let i = skipJsonWs(src, pos + 1)
    if (src[i] === ']')
      return { kind: 'array', start: pos, end: i + 1 }
    while (i < src.length) {
      const val = scanJsonValue(src, i)
      if (!val)
        return null
      i = skipJsonWs(src, val.end)
      if (src[i] === ',') {
        i += 1
        continue
      }
      if (src[i] === ']')
        return { kind: 'array', start: pos, end: i + 1 }
      return null
    }
    return null
  }
  if (src.startsWith('true', pos))
    return { kind: 'boolean', start: pos, end: pos + 4 }
  if (src.startsWith('false', pos))
    return { kind: 'boolean', start: pos, end: pos + 5 }
  if (src.startsWith('null', pos))
    return { kind: 'null', start: pos, end: pos + 4 }
  JSON_NUMBER_RE.lastIndex = pos
  const numMatch = JSON_NUMBER_RE.exec(src)
  if (numMatch)
    return { kind: 'number', start: pos, end: pos + numMatch[0].length }
  return null
}

function getLineIndentAt(src: string, pos: number): string {
  let lineStart = pos
  while (lineStart > 0 && src[lineStart - 1] !== '\n')
    lineStart -= 1
  let end = lineStart
  while (end < src.length && (src[end] === ' ' || src[end] === '\t'))
    end += 1
  return src.slice(lineStart, end)
}

function formatIndentedJsonValue(value: unknown, baseIndent: string, indentUnit: string, eol: string): string {
  return JSON.stringify(value, null, indentUnit)
    .split('\n')
    .map((line, idx) => (idx === 0 ? line : `${baseIndent}${line}`))
    .join(eol)
}

/**
 * Inserts `CapacitorUpdater` into a JSON Capacitor config using exact source spans
 * so unrelated values (such as >53-bit integers, formatting, and key order) are
 * preserved byte-for-byte without parse-and-re-serialize loss.
 */
function insertUpdaterIntoJsonSource(
  originalContent: string,
  suggested: CapgoUpdaterSuggestedConfig,
): { ok: true, updatedContent: string } | { ok: false, reason: string } {
  const startOffset = originalContent.startsWith('\uFEFF') ? 1 : 0
  const root = scanJsonValue(originalContent, startOffset)
  if (!root || root.kind !== 'object' || skipJsonWs(originalContent, root.end) !== originalContent.length) {
    return { ok: false, reason: 'Could not locate top-level JSON object boundaries for source-preserving edit.' }
  }

  const rootEntries = root.objectEntries ?? []
  const pluginsMatches = rootEntries.filter(entry => entry.key === 'plugins')
  if (pluginsMatches.length > 1) {
    return { ok: false, reason: 'Contains duplicate "plugins" keys; merge CapacitorUpdater manually.' }
  }

  const eol = originalContent.includes('\r\n') ? '\r\n' : '\n'
  const rootSlice = originalContent.slice(root.start, root.end)
  const rootIsMultiline = rootSlice.includes('\n')
  const rootIndent = getLineIndentAt(originalContent, root.start)
  const firstRootEntryIndent = rootEntries.length > 0
    ? getLineIndentAt(originalContent, rootEntries[0].keyStart)
    : `${rootIndent}  `
  const defaultIndentUnit = firstRootEntryIndent.length > rootIndent.length && firstRootEntryIndent.startsWith(rootIndent)
    ? firstRootEntryIndent.slice(rootIndent.length)
    : '  '

  let updatedContent: string
  if (pluginsMatches.length === 1) {
    const pluginsEntry = pluginsMatches[0]
    if (pluginsEntry.valueKind !== 'object') {
      return { ok: false, reason: 'Expected "plugins" to be a JSON object.' }
    }
    const pluginsEntries = pluginsEntry.objectEntries ?? []
    if (pluginsEntries.some(entry => entry.key === 'CapacitorUpdater')) {
      return { ok: false, reason: 'Already contains a CapacitorUpdater block.' }
    }

    const pluginsSlice = originalContent.slice(pluginsEntry.valueStart, pluginsEntry.valueEnd)
    const pluginsIsMultiline = pluginsSlice.includes('\n')
    const pluginsKeyIndent = getLineIndentAt(originalContent, pluginsEntry.keyStart)

    if (pluginsEntries.length === 0) {
      if (pluginsIsMultiline || rootIsMultiline) {
        const entryIndent = `${pluginsKeyIndent}${defaultIndentUnit}`
        const formatted = formatIndentedJsonValue(suggested, entryIndent, defaultIndentUnit, eol)
        const replacement = `{${eol}${entryIndent}"CapacitorUpdater": ${formatted}${eol}${pluginsKeyIndent}}`
        updatedContent = `${originalContent.slice(0, pluginsEntry.valueStart)}${replacement}${originalContent.slice(pluginsEntry.valueEnd)}`
      }
      else {
        const replacement = `{"CapacitorUpdater":${JSON.stringify(suggested)}}`
        updatedContent = `${originalContent.slice(0, pluginsEntry.valueStart)}${replacement}${originalContent.slice(pluginsEntry.valueEnd)}`
      }
    }
    else {
      const lastEntry = pluginsEntries[pluginsEntries.length - 1]
      if (pluginsIsMultiline) {
        const entryIndent = getLineIndentAt(originalContent, lastEntry.keyStart)
        const indentUnit = entryIndent.length > pluginsKeyIndent.length && entryIndent.startsWith(pluginsKeyIndent)
          ? entryIndent.slice(pluginsKeyIndent.length)
          : defaultIndentUnit
        const formatted = formatIndentedJsonValue(suggested, entryIndent, indentUnit, eol)
        const insertion = `,${eol}${entryIndent}"CapacitorUpdater": ${formatted}`
        updatedContent = `${originalContent.slice(0, lastEntry.valueEnd)}${insertion}${originalContent.slice(lastEntry.valueEnd)}`
      }
      else {
        const insertion = `,"CapacitorUpdater":${JSON.stringify(suggested)}`
        updatedContent = `${originalContent.slice(0, lastEntry.valueEnd)}${insertion}${originalContent.slice(lastEntry.valueEnd)}`
      }
    }
  }
  else {
    if (rootEntries.length === 0) {
      if (rootIsMultiline) {
        const formatted = formatIndentedJsonValue({ plugins: { CapacitorUpdater: suggested } }, rootIndent, defaultIndentUnit, eol)
        updatedContent = `${originalContent.slice(0, root.start)}${formatted}${originalContent.slice(root.end)}`
      }
      else {
        const formatted = JSON.stringify({ plugins: { CapacitorUpdater: suggested } })
        updatedContent = `${originalContent.slice(0, root.start)}${formatted}${originalContent.slice(root.end)}`
      }
    }
    else {
      const lastEntry = rootEntries[rootEntries.length - 1]
      if (rootIsMultiline) {
        const entryIndent = getLineIndentAt(originalContent, lastEntry.keyStart)
        const indentUnit = entryIndent.length > rootIndent.length && entryIndent.startsWith(rootIndent)
          ? entryIndent.slice(rootIndent.length)
          : defaultIndentUnit
        const formatted = formatIndentedJsonValue({ CapacitorUpdater: suggested }, entryIndent, indentUnit, eol)
        const insertion = `,${eol}${entryIndent}"plugins": ${formatted}`
        updatedContent = `${originalContent.slice(0, lastEntry.valueEnd)}${insertion}${originalContent.slice(lastEntry.valueEnd)}`
      }
      else {
        const insertion = `,"plugins":{"CapacitorUpdater":${JSON.stringify(suggested)}}`
        updatedContent = `${originalContent.slice(0, lastEntry.valueEnd)}${insertion}${originalContent.slice(lastEntry.valueEnd)}`
      }
    }
  }

  // Final safety check: ensure the source-preserving edit produced valid JSON.
  try {
    const verifyText = updatedContent.startsWith('\uFEFF') ? updatedContent.slice(1) : updatedContent
    JSON.parse(verifyText)
  }
  catch {
    return { ok: false, reason: 'Source-preserving JSON edit did not validate cleanly.' }
  }

  return { ok: true, updatedContent }
}

export async function buildConfigPatchPlan(
  detected: DetectedAppflowProject,
  suggested: CapgoUpdaterSuggestedConfig,
): Promise<ConfigPatchPlan> {
  if (!detected.configFilePath || !detected.configFileKind || (detected.configFileContent === undefined && !existsSync(detected.configFilePath))) {
    return {
      canAutoApply: false,
      reason: 'No capacitor.config.{ts,js,json} found in the target directory.',
      diff: buildConfigSnippetPreview(suggested),
    }
  }

  const filePath = detected.configFilePath
  const kind = detected.configFileKind
  const originalContent = detected.configFileContent ?? await readFile(filePath, 'utf8')
  const fileLabel = filePath.split('/').pop() ?? `capacitor.config.${kind}`

  if (kind === 'json') {
    try {
      const parseSource = originalContent.startsWith('\uFEFF') ? originalContent.slice(1) : originalContent
      const parsedRaw = JSON.parse(parseSource) as unknown
      if (!parsedRaw || typeof parsedRaw !== 'object' || Array.isArray(parsedRaw)) {
        return {
          targetPath: filePath,
          kind,
          canAutoApply: false,
          reason: `Expected ${fileLabel} to contain a top-level JSON object before auto-applying CapacitorUpdater config. Repair ${fileLabel} manually and re-run.`,
          originalContent,
          diff: buildJsonConfigSnippetPreview(suggested),
        }
      }
      const parsed = parsedRaw as Record<string, unknown>
      if (Object.hasOwn(parsed, 'plugins') && parsed.plugins !== undefined && (typeof parsed.plugins !== 'object' || parsed.plugins === null || Array.isArray(parsed.plugins))) {
        return {
          targetPath: filePath,
          kind,
          canAutoApply: false,
          reason: `Expected "plugins" in ${fileLabel} to be a JSON object before auto-applying CapacitorUpdater config. Repair ${fileLabel} manually and re-run.`,
          originalContent,
          diff: buildJsonConfigSnippetPreview(suggested),
        }
      }
      const existingPlugins = parsed.plugins && typeof parsed.plugins === 'object' && !Array.isArray(parsed.plugins)
        ? { ...(parsed.plugins as Record<string, unknown>) }
        : {}
      const hasExistingUpdater = detected.hasExistingCapgoUpdaterConfig
        || Object.hasOwn(existingPlugins, 'CapacitorUpdater')
      if (hasExistingUpdater) {
        const existingUpdater = existingPlugins.CapacitorUpdater && typeof existingPlugins.CapacitorUpdater === 'object' && !Array.isArray(existingPlugins.CapacitorUpdater)
          ? existingPlugins.CapacitorUpdater as Record<string, unknown>
          : undefined
        const conflicts = describeUpdaterConflicts(existingUpdater, suggested)
        const conflictDetail = conflicts.length > 0
          ? ` Conflicting settings: ${conflicts.join('; ')}.`
          : ''
        return {
          targetPath: filePath,
          kind,
          canAutoApply: false,
          reason: `${fileLabel} already contains a CapacitorUpdater block.${conflictDetail} Review and merge the suggested config manually to avoid overwriting existing settings.`,
          originalContent,
          diff: buildJsonConfigSnippetPreview(suggested),
        }
      }
      const edited = insertUpdaterIntoJsonSource(originalContent, suggested)
      if (!edited.ok) {
        return {
          targetPath: filePath,
          kind,
          canAutoApply: false,
          reason: `Could not safely patch ${fileLabel} without altering unrelated JSON values (${edited.reason}). Apply this snippet manually.`,
          originalContent,
          diff: buildJsonConfigSnippetPreview(suggested),
        }
      }
      const { updatedContent } = edited
      return {
        targetPath: filePath,
        kind,
        canAutoApply: true,
        originalContent,
        updatedContent,
        diff: redactSensitiveConfigText(createSimpleUnifiedDiff(fileLabel, originalContent, updatedContent)),
      }
    }
    catch {
      return {
        targetPath: filePath,
        kind,
        canAutoApply: false,
        reason: `Could not parse ${fileLabel} as valid JSON.`,
        originalContent,
        diff: buildJsonConfigSnippetPreview(suggested),
      }
    }
  }

  const withoutComments = maskTsJsCommentsPreserveStrings(originalContent)
  const maskedContent = maskTsJsCommentsAndStrings(originalContent)

  // TypeScript / JavaScript configs: never mangle user code, imports, or dynamic expressions.
  if (detected.hasExistingCapgoUpdaterConfig || /\bCapacitorUpdater\s*:/.test(maskedContent)) {
    const conflicts = describeUpdaterConflicts(detected.existingCapgoUpdaterConfig, suggested)
    const conflictDetail = conflicts.length > 0
      ? ` Conflicting settings: ${conflicts.join('; ')}.`
      : ''
    return {
      targetPath: filePath,
      kind,
      canAutoApply: false,
      reason: `${fileLabel} already contains a CapacitorUpdater block.${conflictDetail} Review and merge the suggested config manually to avoid overwriting existing settings.`,
      originalContent,
      diff: buildConfigSnippetPreview(suggested),
    }
  }

  // Safe surgical insertion only when a plain multi-line `plugins: {` block
  // belongs directly to the statically resolved exported Capacitor config object.
  const insertion = findExportedPluginsInsertionLine(originalContent, withoutComments, maskedContent)
  if (insertion) {
    const { matchEnd, baseIndent } = insertion
    const entryIndent = `${baseIndent}  `
    const eol = originalContent[matchEnd] === '\r' && originalContent[matchEnd + 1] === '\n' ? '\r\n' : '\n'
    const formattedEntries = formatTsUpdaterEntries(suggested, entryIndent)
    const block = eol === '\r\n'
      ? `\r\n${formattedEntries.replace(/\n/g, '\r\n')}`
      : `\n${formattedEntries}`
    const updatedContent = `${originalContent.slice(0, matchEnd)}${block}${originalContent.slice(matchEnd)}`
    return {
      targetPath: filePath,
      kind,
      canAutoApply: true,
      originalContent,
      updatedContent,
      diff: redactSensitiveConfigText(createSimpleUnifiedDiff(fileLabel, originalContent, updatedContent)),
    }
  }

  const allActivePluginsMatches = [...maskedContent.matchAll(/\bplugins\s*:\s*\{/g)]
  if (allActivePluginsMatches.length > 1) {
    return {
      targetPath: filePath,
      kind,
      canAutoApply: false,
      reason: `${fileLabel} contains multiple active plugins blocks and its exported config could not be resolved statically. Apply this snippet manually so the intended config object is updated.`,
      originalContent,
      diff: buildConfigSnippetPreview(suggested),
    }
  }

  // Otherwise keep TS/JS untouched and show an exact snippet preview.
  return {
    targetPath: filePath,
    kind,
    canAutoApply: false,
    reason: `${fileLabel} does not have a statically verifiable plain multi-line plugins block in the exported config. Apply this snippet manually so custom TypeScript/JS code is not altered.`,
    originalContent,
    diff: buildConfigSnippetPreview(suggested),
  }
}

export async function buildAppflowMigrationPlan(params: {
  detected: DetectedAppflowProject
  exportData?: ParsedAppflowExport
  overrideAppId?: string
}): Promise<AppflowMigrationPlan> {
  const { detected, exportData, overrideAppId } = params
  const mappingNotes: string[] = []
  const warnings: string[] = [...detected.warnings, ...(exportData?.warnings ?? [])]

  if (detected.hasUnresolvedApiHost) {
    const detail = detected.unresolvedApiHostReason ? ` (${detected.unresolvedApiHostReason})` : ''
    warnings.push(
      `Could not statically resolve the Capgo API host from capacitor.config${detail}. Pass --api-host <url> or set CAPGO_API_HOST when running --apply.`,
    )
  }

  // Scope multi-app exports to the single matching app before resolving IDs and channels.
  const exportScope = resolveExportAppScope(exportData, detected, overrideAppId)
  if (exportScope.warning)
    warnings.push(exportScope.warning)

  // Resolve Capgo bundle appId (reverse-DNS) vs legacy Appflow hex IDs
  const appflowAppIds = new Set<string>()
  if (detected.appflowAppId)
    appflowAppIds.add(detected.appflowAppId)
  if (exportScope.matchedApp?.id)
    appflowAppIds.add(exportScope.matchedApp.id)
  else if (exportScope.matchedChannelAppId)
    appflowAppIds.add(exportScope.matchedChannelAppId)

  let exportBundleId: string | undefined
  if (exportData && !exportScope.ambiguous) {
    if (exportScope.matchedApp) {
      const matchedLower = exportScope.matchedApp.id.toLowerCase()
      exportBundleId = exportScope.matchedApp.bundleId
        ?? exportData.nativeConfigs.find(cfg => cfg.appId?.toLowerCase() === matchedLower && cfg.bundleId)?.bundleId
    }
    else if (exportData.apps.length === 0) {
      if (exportScope.matchedChannelAppId) {
        const matchedLower = exportScope.matchedChannelAppId.toLowerCase()
        exportBundleId = exportData.nativeConfigs.find(cfg => cfg.appId?.toLowerCase() === matchedLower && cfg.bundleId)?.bundleId
      }
      else {
        const distinctBundleIds = [...new Set(exportData.nativeConfigs.map(cfg => cfg.bundleId).filter(Boolean))]
        if (distinctBundleIds.length === 1)
          exportBundleId = distinctBundleIds[0]
      }
    }
  }

  const existingUpdaterAppId = typeof detected.existingCapgoUpdaterConfig?.appId === 'string'
    && detected.existingCapgoUpdaterConfig.appId.trim()
    ? detected.existingCapgoUpdaterConfig.appId.trim()
    : undefined
  const localCapgoAppId = detected.hasUnresolvedUpdaterAppId
    ? undefined
    : (existingUpdaterAppId || detected.appId)

  const overrideTrimmed = overrideAppId?.trim()
  const matchedExportId = exportScope.matchedApp?.id ?? exportScope.matchedChannelAppId
  const overrideSelectedExportByAppflowIdOnly = Boolean(
    overrideTrimmed
    && matchedExportId
    && matchedExportId.toLowerCase() === overrideTrimmed.toLowerCase()
    && exportBundleId
    && exportBundleId.toLowerCase() !== overrideTrimmed.toLowerCase(),
  )
  const hasExplicitCapgoAppIdOverride = Boolean(overrideTrimmed) && !overrideSelectedExportByAppflowIdOnly
  const unresolvedUpdaterAppId = detected.hasUnresolvedUpdaterAppId && !hasExplicitCapgoAppIdOverride
  const capgoAppId = unresolvedUpdaterAppId
    ? undefined
    : (overrideSelectedExportByAppflowIdOnly
        ? exportBundleId
        : (overrideTrimmed || localCapgoAppId || exportBundleId))

  if (
    overrideSelectedExportByAppflowIdOnly
    && localCapgoAppId
    && exportBundleId
    && localCapgoAppId.toLowerCase() !== exportBundleId.toLowerCase()
  ) {
    warnings.push(
      `--app-id "${overrideTrimmed}" selected exported Appflow app "${matchedExportId}" (${exportBundleId}), which differs from local project appId "${localCapgoAppId}". Targeting "${exportBundleId}" to keep channels aligned with the selected Appflow app.`,
    )
  }

  if (unresolvedUpdaterAppId) {
    const detail = detected.unresolvedUpdaterAppIdReason ? ` (${detected.unresolvedUpdaterAppIdReason})` : ''
    warnings.push(
      `Could not statically resolve CapacitorUpdater.appId from capacitor.config${detail}. Because CapacitorUpdater.appId takes precedence over the native appId, pass --app-id <id> before generating actionable commands or creating channels.`,
    )
  }
  else if (appflowAppIds.size > 0 && capgoAppId) {
    mappingNotes.push(
      `Capgo identifies apps by bundle ID (${capgoAppId}) instead of Appflow's hex appId (${[...appflowAppIds].join(', ')}).`,
    )
  }
  else if (!capgoAppId) {
    warnings.push('Could not determine a Capacitor bundle appId (e.g. com.example.app). Pass --app-id <id> or set appId in capacitor.config.*.')
  }

  // Collect deduplicated channels (preserving order), scoped to the matched exported app.
  // When --app-id explicitly selects a different exported Appflow app than the local
  // project, do not mix the local project's channel into the selected app's channels.
  const selectedDifferentExportApp = Boolean(
    overrideTrimmed
    && matchedExportId
    && (
      (detected.appflowAppId && matchedExportId.toLowerCase() !== detected.appflowAppId.toLowerCase())
      || (localCapgoAppId && exportBundleId && localCapgoAppId.toLowerCase() !== exportBundleId.toLowerCase())
    ),
  )
  const localChannelForSelectedApp = selectedDifferentExportApp ? undefined : detected.channel

  const channelSet = new Set<string>()
  if (localChannelForSelectedApp)
    channelSet.add(localChannelForSelectedApp)
  if (exportData && !exportScope.ambiguous) {
    if (exportScope.matchedApp) {
      const matchedLower = exportScope.matchedApp.id.toLowerCase()
      for (const ch of exportData.channels) {
        if (!ch.name)
          continue
        if (ch.appId) {
          if (ch.appId.toLowerCase() === matchedLower)
            channelSet.add(ch.name)
        }
        else if (exportData.apps.length === 1) {
          channelSet.add(ch.name)
        }
      }
      for (const ch of exportScope.matchedApp.channels) {
        if (ch)
          channelSet.add(ch)
      }
    }
    else if (exportData.apps.length === 0) {
      const matchedLower = exportScope.matchedChannelAppId?.toLowerCase()
      const hasMultipleChannelApps = new Set(
        exportData.channels.map(ch => ch.appId?.toLowerCase()).filter(Boolean),
      ).size > 1
      for (const ch of exportData.channels) {
        if (!ch.name)
          continue
        if (matchedLower) {
          if (ch.appId ? ch.appId.toLowerCase() === matchedLower : !hasMultipleChannelApps)
            channelSet.add(ch.name)
        }
        else {
          channelSet.add(ch.name)
        }
      }
    }
  }
  const channels = [...channelSet]
  const defaultChannel = localChannelForSelectedApp
    ?? channels.find(ch => /^prod(uction)?$/i.test(ch))
    ?? channels[0]

  // Map Appflow update method -> @capgo/capacitor-updater config
  const rawMethod = detected.updateMethod?.trim().toLowerCase()
  const usesV9AutoUpdateMode = detected.capacitorMajor === undefined
    ? LATEST_CAPACITOR_MAJOR >= 9
    : detected.capacitorMajor >= 9
  const suggestedUpdaterConfig: CapgoUpdaterSuggestedConfig = {
    ...(capgoAppId && capgoAppId !== detected.appId ? { appId: capgoAppId } : {}),
    autoUpdate: true,
  }

  if (suggestedUpdaterConfig.appId) {
    mappingNotes.push(
      detected.appId
        ? `Set CapacitorUpdater.appId = "${suggestedUpdaterConfig.appId}" to override project appId "${detected.appId}".`
        : `Set CapacitorUpdater.appId = "${suggestedUpdaterConfig.appId}" because no appId was detected in capacitor.config.`,
    )
  }

  if (rawMethod === 'none') {
    suggestedUpdaterConfig.autoUpdate = false
    mappingNotes.push('Mapped Appflow updateMethod="none" -> CapacitorUpdater.autoUpdate = false (manual JS control via CapacitorUpdater.download/set).')
  }
  else if (rawMethod === 'auto' || rawMethod === 'force') {
    if (usesV9AutoUpdateMode) {
      suggestedUpdaterConfig.autoUpdate = 'atInstall'
      mappingNotes.push(`Mapped Appflow updateMethod="${detected.updateMethod}" -> CapacitorUpdater.autoUpdate = "atInstall" (downloads & applies updates immediately on fresh installs/launches).`)
    }
    else {
      suggestedUpdaterConfig.autoUpdate = true
      suggestedUpdaterConfig.directUpdate = 'atInstall'
      mappingNotes.push(`Mapped Appflow updateMethod="${detected.updateMethod}" -> CapacitorUpdater.autoUpdate = true, directUpdate = "atInstall" (downloads & applies updates immediately on fresh installs/launches).`)
    }
  }
  else if (rawMethod === 'background') {
    suggestedUpdaterConfig.autoUpdate = true
    mappingNotes.push('Mapped Appflow updateMethod="background" -> CapacitorUpdater.autoUpdate = true (downloads in background and applies on next resume/restart).')
  }
  else if (rawMethod) {
    suggestedUpdaterConfig.autoUpdate = true
    warnings.push(`Unrecognized Appflow updateMethod "${detected.updateMethod}"; defaulted CapacitorUpdater.autoUpdate to true.`)
  }

  if (defaultChannel) {
    suggestedUpdaterConfig.defaultChannel = defaultChannel
    mappingNotes.push(`Mapped Appflow channel "${defaultChannel}" -> CapacitorUpdater.defaultChannel = "${defaultChannel}".`)
  }

  if (detected.maxVersions !== undefined) {
    suggestedUpdaterConfig.autoDeleteFailed = true
    suggestedUpdaterConfig.autoDeletePrevious = true
    mappingNotes.push(`Appflow maxVersions=${detected.maxVersions} -> Capgo manages bundle storage automatically with autoDeleteFailed and autoDeletePrevious.`)
  }

  if (detected.minBackgroundDuration !== undefined) {
    mappingNotes.push(`Appflow minBackgroundDuration=${detected.minBackgroundDuration}s -> Capgo applies downloaded updates automatically when the app backgrounds/resumes; call CapacitorUpdater.notifyAppReady() at startup.`)
  }

  if (detected.signingKeyPath) {
    mappingNotes.push(`Appflow signing key (${detected.signingKeyPath}) detected -> Capgo supports end-to-end bundle encryption via "npx @capgo/cli@latest key create" if required.`)
  }

  const removablePackages = detected.detectedPackages.filter(pkg => isRemovableAppflowPackageName(pkg.name))
  const retainedEnterprisePackages = detected.detectedPackages.filter(pkg => !isRemovableAppflowPackageName(pkg.name))
  const hasAppflowSignals = removablePackages.length > 0
    || Boolean(detected.appflowAppId)
    || Boolean(detected.channel)
    || Boolean(detected.updateMethod)
    || Object.keys(detected.cordovaPluginVariables).length > 0
    || Boolean(exportData && (
      exportData.apps.length > 0
      || exportData.channels.length > 0
      || exportData.nativeConfigs.length > 0
      || exportData.destinations.length > 0
      || exportData.environments.length > 0
    ))

  const configPatch: ConfigPatchPlan = hasAppflowSignals
    ? await buildConfigPatchPlan(detected, suggestedUpdaterConfig)
    : {
        targetPath: detected.configFilePath,
        kind: detected.configFileKind,
        canAutoApply: false,
        reason: 'No Ionic Appflow packages, Live Updates configuration, or Appflow export data were detected. No config changes were prepared.',
        diff: '',
      }
  if (!configPatch.canAutoApply && detected.hasExistingCapgoUpdaterConfig && configPatch.reason) {
    warnings.push(configPatch.reason)
  }

  const appIdArg = capgoAppId ? shellQuoteArg(capgoAppId) : '<your-app-id>'
  const uploadChannel = defaultChannel ?? 'production'
  const commaChannels = channels.filter(ch => ch.includes(','))
  const uploadChannelHasComma = uploadChannel.includes(',')
  if (commaChannels.length > 0) {
    warnings.push(
      `Discovered channel name(s) containing a comma (${commaChannels.map(ch => JSON.stringify(ch)).join(', ')}). \`bundle upload --channel\` splits comma-separated names into multiple channels, so rename these channel(s) or upload without \`--channel\` and assign via \`npx @capgo/cli@latest channel set\`.`,
    )
  }
  const channelArg = shellQuoteArg(uploadChannel)
  const uninstallNames = [...new Set(removablePackages.map(pkg => pkg.name))]
  const retainedEnterpriseNames = [...new Set(retainedEnterprisePackages.map(pkg => pkg.name))]

  if (retainedEnterpriseNames.length > 0) {
    mappingNotes.push(
      `Detected non-OTA Ionic Enterprise package(s) (${retainedEnterpriseNames.join(', ')}) — excluded from uninstall commands because @capgo/capacitor-updater only replaces Appflow Live Updates packages.`,
    )
  }

  const isUnsupportedCapacitor = detected.capacitorMajor !== undefined && detected.capacitorMajor < 5
  const updaterVersion = getUpdaterVersionForCapacitorMajor(detected.capacitorMajor)
  const updaterPackageSpec = `${CAPGO_UPDATER_PACKAGE}@${updaterVersion}`
  if (detected.capacitorMajor !== undefined) {
    const versionSuffix = detected.capacitorVersion ? ` (${detected.capacitorVersion})` : ''
    if (isUnsupportedCapacitor) {
      warnings.push(
        `Detected Capacitor v${detected.capacitorMajor}${versionSuffix}. Capgo requires Capacitor v5 or newer (https://capacitorjs.com/docs/updating/5-0). Upgrade Capacitor first before removing Appflow packages or installing ${CAPGO_UPDATER_PACKAGE}.`,
      )
    }
    else if (detected.capacitorMajor < LATEST_CAPACITOR_MAJOR) {
      mappingNotes.push(
        `Detected Capacitor v${detected.capacitorMajor}${versionSuffix} -> selected compatible ${updaterPackageSpec}.`,
      )
    }
    else {
      mappingNotes.push(
        `Detected Capacitor v${detected.capacitorMajor}${versionSuffix} -> selected ${updaterPackageSpec}.`,
      )
    }
  }
  else if (detected.capacitorVersion && detected.capacitorVersion.toLowerCase() !== 'latest') {
    warnings.push(
      `Could not determine a single Capacitor major from "${detected.capacitorVersion}". Verify that ${updaterPackageSpec} matches your project's Capacitor major before installing.`,
    )
  }

  const ciCommands = {
    ...(!isUnsupportedCapacitor ? { installUpdater: `npm install ${updaterPackageSpec} && npx cap sync` } : {}),
    ...(!isUnsupportedCapacitor && uninstallNames.length > 0 ? { uninstallAppflow: `npm uninstall ${uninstallNames.map(shellQuoteArg).join(' ')}` } : {}),
    ...(!uploadChannelHasComma ? { bundleUpload: `npx @capgo/cli@latest bundle upload ${appIdArg} --channel ${channelArg}` } : {}),
    buildIos: `npx @capgo/cli@latest build request ${appIdArg} --platform ios`,
    buildAndroid: `npx @capgo/cli@latest build request ${appIdArg} --platform android`,
    importCredentials: 'npx @capgo/cli@latest build init',
    createChannels: channels.map(ch =>
      `npx @capgo/cli@latest channel add ${shellQuoteArg(ch)} ${appIdArg}${ch === defaultChannel ? ' --default' : ''} --create-only`,
    ),
  }

  const checklist: MigrationChecklistStep[] = []
  if (isUnsupportedCapacitor) {
    checklist.push({
      id: 'upgrade-capacitor',
      title: `Upgrade Capacitor from v${detected.capacitorMajor} to v5 or newer`,
      details: `Detected Capacitor v${detected.capacitorMajor}${detected.capacitorVersion ? ` (${detected.capacitorVersion})` : ''}. Capgo requires Capacitor v5 or newer (https://capacitorjs.com/docs/updating/5-0). Complete the Capacitor upgrade first before removing Appflow packages or installing ${CAPGO_UPDATER_PACKAGE}.`,
    })
  }
  else if (ciCommands.uninstallAppflow) {
    if (detected.hasCapgoUpdaterPackage) {
      checklist.push({
        id: 'swap-packages',
        title: 'Remove legacy Appflow SDK packages and sync native projects',
        details: `Detected ${uninstallNames.join(', ')}. ${CAPGO_UPDATER_PACKAGE} is already declared in package.json; remove legacy Appflow plugins and run cap sync.`,
        command: `${ciCommands.uninstallAppflow} && npx cap sync`,
      })
    }
    else {
      checklist.push({
        id: 'swap-packages',
        title: `Replace Appflow SDK packages with ${CAPGO_UPDATER_PACKAGE}`,
        details: `Detected ${uninstallNames.join(', ')}. Remove legacy Appflow plugins and install ${updaterPackageSpec}.`,
        command: `${ciCommands.uninstallAppflow} && ${ciCommands.installUpdater}`,
      })
    }
  }
  else if (!detected.hasCapgoUpdaterPackage && ciCommands.installUpdater) {
    checklist.push({
      id: 'install-updater',
      title: `Install ${CAPGO_UPDATER_PACKAGE}`,
      details: `Install ${updaterPackageSpec} and sync native projects.`,
      command: ciCommands.installUpdater,
    })
  }

  checklist.push({
    id: 'update-config',
    title: 'Add CapacitorUpdater config to capacitor.config',
    details: configPatch.canAutoApply
      ? 'Run with --apply to write CapacitorUpdater settings automatically, then remove the legacy LiveUpdates block after migrating app code.'
      : (configPatch.reason ?? 'Merge the CapacitorUpdater plugin configuration shown in the diff.'),
  })

  checklist.push({
    id: 'notify-app-ready',
    title: 'Call CapacitorUpdater.notifyAppReady() on startup',
    details: 'Replace LiveUpdates.sync()/reload() calls with `import { CapacitorUpdater } from "@capgo/capacitor-updater"; CapacitorUpdater.notifyAppReady();` so Capgo confirms healthy bundles and never rolls back.',
  })

  if (channels.length > 0) {
    checklist.push({
      id: 'create-channels',
      title: `Create Capgo channel${channels.length > 1 ? 's' : ''} (${channels.join(', ')})`,
      details: 'Re-run with --apply --create-channels while logged in, or run the channel add commands directly.',
      command: ciCommands.createChannels[0],
    })
  }

  if ((exportData?.nativeConfigs.length ?? 0) > 0 || (exportData?.destinations.length ?? 0) > 0 || (exportData?.environments.length ?? 0) > 0) {
    checklist.push({
      id: 'migrate-native-builds',
      title: 'Migrate native signing credentials & CI environments',
      details: 'Use Capgo Cloud Build onboarding to import iOS certificates, provisioning profiles, Android keystores, and store destinations directly from Appflow.',
      command: ciCommands.importCredentials,
    })
  }

  checklist.push({
    id: 'update-cicd',
    title: 'Switch CI/CD pipelines from Ionic CLI to Capgo CLI',
    details: uploadChannelHasComma
      ? `Replace \`ionic deploy\` / \`appflow deploy\` with \`npx @capgo/cli@latest bundle upload\`, and \`appflow build\` with \`npx @capgo/cli@latest build request\`. The upload command was withheld because channel "${uploadChannel}" contains a comma (rename the channel or assign bundles with \`channel set\`).`
      : 'Replace `ionic deploy` / `appflow deploy` with `npx @capgo/cli@latest bundle upload`, and `appflow build` with `npx @capgo/cli@latest build request`.',
    ...(ciCommands.bundleUpload ? { command: ciCommands.bundleUpload } : {}),
  })

  checklist.push({
    id: 'ship-native-binary',
    title: 'Ship a new native binary to App Store and Google Play',
    details: 'Swapping from Appflow Live Updates to @capgo/capacitor-updater changes native code, so users need one store update before receiving Capgo OTA bundles.',
  })

  return {
    detected,
    exportData,
    matchedExportAppId: exportScope.matchedApp?.id ?? exportScope.matchedChannelAppId,
    hasAppflowSignals,
    capgoAppId,
    appflowAppIds: [...appflowAppIds],
    defaultChannel,
    channels,
    suggestedUpdaterConfig,
    mappingNotes,
    configPatch,
    ciCommands,
    checklist,
    warnings,
  }
}
