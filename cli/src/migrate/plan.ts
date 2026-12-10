import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { isRemovableAppflowPackageName } from './detect'
import type {
  AppflowExportApp,
  AppflowMigrationPlan,
  CapgoUpdaterSuggestedConfig,
  ConfigPatchPlan,
  DetectedAppflowProject,
  MigrationChecklistStep,
  ParsedAppflowExport,
} from './types'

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
    lines.push(`${inner}appId: '${config.appId.replace(/\\/g, '\\\\').replace(/'/g, '\\\'')}',`)
  lines.push(`${inner}autoUpdate: ${String(config.autoUpdate)},`)
  if (config.defaultChannel)
    lines.push(`${inner}defaultChannel: '${config.defaultChannel.replace(/\\/g, '\\\\').replace(/'/g, '\\\'')}',`)
  if (config.directUpdate !== undefined) {
    const rendered = typeof config.directUpdate === 'string'
      ? `'${config.directUpdate}'`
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
      conflicts.push(`${key} (existing: ${JSON.stringify(existing[key])}, suggested: ${JSON.stringify(suggestedVal)})`)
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

function getExportAppBundleIds(exportData: ParsedAppflowExport, app: AppflowExportApp): Set<string> {
  const ids = new Set<string>()
  if (app.bundleId)
    ids.add(app.bundleId.toLowerCase())
  const lowerId = app.id.toLowerCase()
  for (const cfg of exportData.nativeConfigs) {
    if (cfg.appId && cfg.appId.toLowerCase() === lowerId && cfg.bundleId)
      ids.add(cfg.bundleId.toLowerCase())
  }
  return ids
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

  if (exportData.apps.length === 1) {
    const onlyApp = exportData.apps[0]
    return {
      matchedApp: onlyApp,
      matchedChannelAppId: onlyApp.id,
      ambiguous: false,
    }
  }

  if (exportData.apps.length > 1) {
    const overrideTrimmed = overrideAppId?.trim()
    if (overrideTrimmed) {
      const needle = overrideTrimmed.toLowerCase()
      const matches = exportData.apps.filter(
        app => app.id.toLowerCase() === needle || getExportAppBundleIds(exportData, app).has(needle),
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

    const detectedAppflowId = detected.appflowAppId?.trim()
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

    const detectedBundleId = detected.appId?.trim()
    if (detectedBundleId) {
      const needle = detectedBundleId.toLowerCase()
      const matches = exportData.apps.filter(app => getExportAppBundleIds(exportData, app).has(needle))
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

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return',
  'throw',
  'case',
  'default',
  'delete',
  'void',
  'typeof',
  'in',
  'instanceof',
  'new',
  'of',
  'yield',
  'await',
  'else',
  'do',
])

const REGEX_PRECEDING_PUNCTUATION = new Set([
  '(',
  '[',
  '{',
  ',',
  ';',
  ':',
  '=',
  '?',
  '!',
  '&',
  '|',
  '^',
  '~',
  '+',
  '-',
  '*',
  '%',
  '<',
  '>',
])

function isIdentifierPart(ch: string): boolean {
  return /[\w$]/.test(ch)
}

/**
 * Masks TS/JS comments, string/template literals, and regex literals with spaces
 * while preserving exact string length and newline offsets (`\r`, `\n`).
 */
export function maskTsJsCommentsAndStrings(source: string): string {
  const out: string[] = []
  const templateExprBraceStack: number[] = []
  let inTemplateText = false
  let canStartRegex = true
  let i = 0

  const pushMasked = (ch: string) => {
    out.push(ch === '\n' || ch === '\r' ? ch : ' ')
  }

  while (i < source.length) {
    if (inTemplateText) {
      const ch = source[i]
      if (ch === '\\') {
        pushMasked(ch)
        i += 1
        if (i < source.length) {
          pushMasked(source[i])
          i += 1
        }
        continue
      }
      if (ch === '$' && source[i + 1] === '{') {
        pushMasked('$')
        pushMasked('{')
        i += 2
        inTemplateText = false
        templateExprBraceStack.push(1)
        canStartRegex = true
        continue
      }
      if (ch === '`') {
        pushMasked(ch)
        i += 1
        inTemplateText = false
        canStartRegex = false
        continue
      }
      pushMasked(ch)
      i += 1
      continue
    }

    const ch = source[i]
    const next = source[i + 1]

    // Single-line comment: // ...
    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n' && source[i] !== '\r') {
        pushMasked(source[i])
        i += 1
      }
      continue
    }

    // Multi-line block comment: /* ... */
    if (ch === '/' && next === '*') {
      pushMasked(ch)
      pushMasked(next)
      i += 2
      while (i < source.length) {
        if (source[i] === '*' && source[i + 1] === '/') {
          pushMasked('*')
          pushMasked('/')
          i += 2
          break
        }
        pushMasked(source[i])
        i += 1
      }
      continue
    }

    // Single-quoted or double-quoted string literal
    if (ch === '\'' || ch === '"') {
      const quote = ch
      pushMasked(ch)
      i += 1
      while (i < source.length) {
        const cur = source[i]
        if (cur === '\\') {
          pushMasked(cur)
          i += 1
          if (i < source.length) {
            pushMasked(source[i])
            i += 1
          }
          continue
        }
        pushMasked(cur)
        i += 1
        if (cur === quote)
          break
      }
      canStartRegex = false
      continue
    }

    // Template literal start
    if (ch === '`') {
      pushMasked(ch)
      i += 1
      inTemplateText = true
      continue
    }

    // Regex literal: /pattern/flags
    if (ch === '/' && canStartRegex) {
      let j = i + 1
      let inCharClass = false
      let closed = false
      while (j < source.length) {
        const cur = source[j]
        if (cur === '\n' || cur === '\r')
          break
        if (cur === '\\') {
          if (j + 1 >= source.length || source[j + 1] === '\n' || source[j + 1] === '\r')
            break
          j += 2
          continue
        }
        if (cur === '[') {
          inCharClass = true
          j += 1
          continue
        }
        if (cur === ']' && inCharClass) {
          inCharClass = false
          j += 1
          continue
        }
        if (cur === '/' && !inCharClass) {
          closed = true
          j += 1
          while (j < source.length && /[a-z]/i.test(source[j]))
            j += 1
          break
        }
        j += 1
      }
      if (closed) {
        while (i < j) {
          pushMasked(source[i])
          i += 1
        }
        canStartRegex = false
        continue
      }
    }

    // Track brace depth inside template literal `${ ... }` expressions
    if (templateExprBraceStack.length > 0) {
      if (ch === '{') {
        templateExprBraceStack[templateExprBraceStack.length - 1] += 1
      }
      else if (ch === '}') {
        templateExprBraceStack[templateExprBraceStack.length - 1] -= 1
        if (templateExprBraceStack[templateExprBraceStack.length - 1] === 0) {
          templateExprBraceStack.pop()
          pushMasked(ch)
          i += 1
          inTemplateText = true
          continue
        }
      }
    }

    // Identifier / keyword token
    if (/[a-z_$]/i.test(ch)) {
      const start = i
      while (i < source.length && isIdentifierPart(source[i])) {
        out.push(source[i])
        i += 1
      }
      const word = source.slice(start, i)
      canStartRegex = REGEX_PRECEDING_KEYWORDS.has(word)
      continue
    }

    // Numeric literal
    if (/\d/.test(ch)) {
      while (i < source.length && /[\w.]/.test(source[i])) {
        out.push(source[i])
        i += 1
      }
      canStartRegex = false
      continue
    }

    out.push(ch)
    if (!/\s/.test(ch)) {
      if ((ch === '+' && next === '+') || (ch === '-' && next === '-')) {
        out.push(next)
        i += 2
        canStartRegex = false
        continue
      }
      canStartRegex = REGEX_PRECEDING_PUNCTUATION.has(ch) || ch === '/'
    }
    i += 1
  }

  return out.join('')
}

export async function buildConfigPatchPlan(
  detected: DetectedAppflowProject,
  suggested: CapgoUpdaterSuggestedConfig,
): Promise<ConfigPatchPlan> {
  if (!detected.configFilePath || !detected.configFileKind || !existsSync(detected.configFilePath)) {
    return {
      canAutoApply: false,
      reason: 'No capacitor.config.{ts,js,json} found in the target directory.',
      diff: buildConfigSnippetPreview(suggested),
    }
  }

  const filePath = detected.configFilePath
  const kind = detected.configFileKind
  const originalContent = await readFile(filePath, 'utf8')
  const fileLabel = filePath.split('/').pop() ?? `capacitor.config.${kind}`

  if (kind === 'json') {
    try {
      const parsed = JSON.parse(originalContent) as Record<string, unknown>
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
      existingPlugins.CapacitorUpdater = {
        ...suggested,
      }
      const updatedObj = {
        ...parsed,
        plugins: existingPlugins,
      }
      const updatedContent = `${JSON.stringify(updatedObj, null, 2)}\n`
      return {
        targetPath: filePath,
        kind,
        canAutoApply: true,
        originalContent,
        updatedContent,
        diff: createSimpleUnifiedDiff(fileLabel, originalContent, updatedContent),
      }
    }
    catch (error) {
      return {
        targetPath: filePath,
        kind,
        canAutoApply: false,
        reason: `Could not parse ${fileLabel} as JSON: ${error instanceof Error ? error.message : String(error)}`,
        originalContent,
        diff: buildJsonConfigSnippetPreview(suggested),
      }
    }
  }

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

  // Safe surgical insertion when exactly one active `plugins: {` block exists
  // outside comments/strings and sits on a plain multi-line `plugins: {` line.
  const allActivePluginsMatches = [...maskedContent.matchAll(/\bplugins\s*:\s*\{/g)]
  if (allActivePluginsMatches.length > 1) {
    return {
      targetPath: filePath,
      kind,
      canAutoApply: false,
      reason: `${fileLabel} contains multiple active plugins blocks. Apply this snippet manually so the intended config object is updated.`,
      originalContent,
      diff: buildConfigSnippetPreview(suggested),
    }
  }

  const pluginsMatches = [...maskedContent.matchAll(/^[ \t]*plugins\s*:\s*\{[ \t]*(?=\r?$)/gm)]
  if (allActivePluginsMatches.length === 1 && pluginsMatches.length === 1 && pluginsMatches[0].index !== undefined) {
    const pluginsMatch = pluginsMatches[0]
    const matchStart = pluginsMatch.index
    const matchEnd = matchStart + pluginsMatch[0].length
    const originalLine = originalContent.slice(matchStart, matchEnd)
    const originalLineMatch = /^([ \t]*)plugins\s*:\s*\{[ \t]*(?:\/\/[^\r\n]*)?$/.exec(originalLine)
    if (originalLineMatch) {
      const baseIndent = originalLineMatch[1]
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
        diff: createSimpleUnifiedDiff(fileLabel, originalContent, updatedContent),
      }
    }
  }

  // Otherwise keep TS/JS untouched and show an exact snippet preview.
  return {
    targetPath: filePath,
    kind,
    canAutoApply: false,
    reason: `${fileLabel} does not have a plain multi-line plugins block. Apply this snippet manually so custom TypeScript/JS code is not altered.`,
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

  const overrideTrimmed = overrideAppId?.trim()
  const overrideSelectedExportByAppflowIdOnly = Boolean(
    overrideTrimmed
    && exportScope.matchedApp
    && exportScope.matchedApp.id.toLowerCase() === overrideTrimmed.toLowerCase()
    && exportBundleId
    && exportBundleId.toLowerCase() !== overrideTrimmed.toLowerCase(),
  )
  const capgoAppId = (overrideSelectedExportByAppflowIdOnly ? undefined : overrideTrimmed)
    || detected.appId
    || exportBundleId

  if (appflowAppIds.size > 0 && capgoAppId) {
    mappingNotes.push(
      `Capgo identifies apps by bundle ID (${capgoAppId}) instead of Appflow's hex appId (${[...appflowAppIds].join(', ')}).`,
    )
  }
  else if (!capgoAppId) {
    warnings.push('Could not determine a Capacitor bundle appId (e.g. com.example.app). Pass --app-id <id> or set appId in capacitor.config.*.')
  }

  // Collect deduplicated channels (preserving order), scoped to the matched exported app
  const channelSet = new Set<string>()
  if (detected.channel)
    channelSet.add(detected.channel)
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
  const defaultChannel = detected.channel
    ?? channels.find(ch => /^prod(uction)?$/i.test(ch))
    ?? channels[0]

  // Map Appflow update method -> @capgo/capacitor-updater config
  const rawMethod = detected.updateMethod?.trim().toLowerCase()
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
    suggestedUpdaterConfig.autoUpdate = true
    suggestedUpdaterConfig.directUpdate = 'atInstall'
    mappingNotes.push(`Mapped Appflow updateMethod="${detected.updateMethod}" -> CapacitorUpdater.autoUpdate = true, directUpdate = "atInstall" (downloads & applies updates immediately on fresh installs/launches).`)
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

  const configPatch = await buildConfigPatchPlan(detected, suggestedUpdaterConfig)
  if (!configPatch.canAutoApply && detected.hasExistingCapgoUpdaterConfig && configPatch.reason) {
    warnings.push(configPatch.reason)
  }

  const appIdArg = capgoAppId ?? '<your-app-id>'
  const channelArg = defaultChannel ?? 'production'
  const removablePackages = detected.detectedPackages.filter(pkg => isRemovableAppflowPackageName(pkg.name))
  const retainedEnterprisePackages = detected.detectedPackages.filter(pkg => !isRemovableAppflowPackageName(pkg.name))
  const uninstallNames = [...new Set(removablePackages.map(pkg => pkg.name))]
  const retainedEnterpriseNames = [...new Set(retainedEnterprisePackages.map(pkg => pkg.name))]

  if (retainedEnterpriseNames.length > 0) {
    mappingNotes.push(
      `Detected non-OTA Ionic Enterprise package(s) (${retainedEnterpriseNames.join(', ')}) — excluded from uninstall commands because @capgo/capacitor-updater only replaces Appflow Live Updates packages.`,
    )
  }

  const ciCommands = {
    installUpdater: 'npm install @capgo/capacitor-updater && npx cap sync',
    ...(uninstallNames.length > 0 ? { uninstallAppflow: `npm uninstall ${uninstallNames.join(' ')}` } : {}),
    bundleUpload: `npx @capgo/cli@latest bundle upload ${appIdArg} --channel ${channelArg}`,
    buildIos: `npx @capgo/cli@latest build request ${appIdArg} --platform ios`,
    buildAndroid: `npx @capgo/cli@latest build request ${appIdArg} --platform android`,
    importCredentials: 'npx @capgo/cli@latest build init',
    createChannels: channels.map(ch =>
      `npx @capgo/cli@latest channel add ${ch} ${appIdArg}${ch === defaultChannel ? ' --default' : ''}`,
    ),
  }

  const checklist: MigrationChecklistStep[] = []
  if (ciCommands.uninstallAppflow) {
    checklist.push({
      id: 'swap-packages',
      title: 'Replace Appflow SDK packages with @capgo/capacitor-updater',
      details: `Detected ${uninstallNames.join(', ')}. Remove legacy Appflow plugins and install @capgo/capacitor-updater.`,
      command: `${ciCommands.uninstallAppflow} && ${ciCommands.installUpdater}`,
    })
  }
  else if (!detected.hasCapgoUpdaterPackage) {
    checklist.push({
      id: 'install-updater',
      title: 'Install @capgo/capacitor-updater',
      details: 'Install the Capgo Capacitor updater plugin and sync native projects.',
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
    details: 'Replace `ionic deploy` / `appflow deploy` with `npx @capgo/cli@latest bundle upload`, and `appflow build` with `npx @capgo/cli@latest build request`.',
    command: ciCommands.bundleUpload,
  })

  checklist.push({
    id: 'ship-native-binary',
    title: 'Ship a new native binary to App Store and Google Play',
    details: 'Swapping from Appflow Live Updates to @capgo/capacitor-updater changes native code, so users need one store update before receiving Capgo OTA bundles.',
  })

  const hasAppflowSignals = removablePackages.length > 0
    || Boolean(detected.appflowAppId)
    || Boolean(detected.channel)
    || Boolean(detected.updateMethod)
    || Object.keys(detected.cordovaPluginVariables).length > 0
    || Boolean(exportData && (exportData.apps.length > 0 || exportData.channels.length > 0 || exportData.nativeConfigs.length > 0 || exportData.destinations.length > 0))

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
