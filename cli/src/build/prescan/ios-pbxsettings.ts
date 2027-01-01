// src/build/prescan/ios-pbxsettings.ts
//
// pbxproj scalar build-setting readers + the Info.plist `$(VAR)` resolver.
// Implemented standalone (not by mutating pbxproj-parser) so the existing
// signing pipeline stays untouched; reuses findSignableTargets/PbxTarget for the
// target shape.
//
// CRITICAL parser caveat: the block capture allows ONE level of nested braces
// (the `buildSettings = { ... }` dict), mirroring resolveBundleId. Array-valued
// settings (`LD_RUNPATH_SEARCH_PATHS = ( ... )`, `GCC_PREPROCESSOR_DEFINITIONS`)
// span parentheses/lines and are deliberately NOT captured — only single-line
// SCALAR keys are returned. Build-setting inheritance / xcconfig is not
// resolved: an ABSENT scalar means "unknown/inherited", which callers treat as
// "skip". Every function is pure and returns null/[]/{} on malformed input.

import type { ParsedPbxproj, PbxTarget } from '../pbxproj-parser'
import { getParsedPbxproj } from '../pbxproj-parser'

const APPLICATION_PRODUCT_TYPE = 'com.apple.product-type.application'

export interface BuildConfig {
  name: string
  settings: Record<string, string>
  isProjectLevel: boolean
}

export interface TargetConfigs {
  target: PbxTarget
  configs: { name: string, settings: Record<string, string> }[]
}

interface ParsedPbxSettings {
  configs: BuildConfig[]
  releasePreferredSettings: Map<string, string>
  targetConfigs: TargetConfigs[]
  minIosDeploymentTarget: number | null
}

const parsedSettingsCache = new WeakMap<ParsedPbxproj, ParsedPbxSettings>()

function isSpace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12
}

/** Strip leading whitespace and `/* ... *\/` or `// ...` comments from a setting entry. */
function stripLeadingComments(raw: string): string {
  let entry = raw.trim()
  while (entry) {
    if (entry.startsWith('/*')) {
      const end = entry.indexOf('*/', 2)
      if (end === -1)
        return ''
      entry = entry.slice(end + 2).trimStart()
    }
    else if (entry.startsWith('//')) {
      const eol = entry.indexOf('\n', 2)
      if (eol === -1)
        return ''
      entry = entry.slice(eol + 1).trimStart()
    }
    else {
      break
    }
  }
  return entry
}

/** Strip any trailing `/* ... *\/` or `// ...` comment outside double-quoted strings. */
function stripTrailingComment(value: string): string {
  if (!value.includes('/*') && !value.includes('//'))
    return value
  let inQuote = false
  let escaped = false
  for (let i = 0; i < value.length; i++) {
    const ch = value.charCodeAt(i)
    if (inQuote) {
      if (escaped)
        escaped = false
      else if (ch === 92 /* '\\' */)
        escaped = true
      else if (ch === 34 /* '"' */)
        inQuote = false
      continue
    }
    if (ch === 34 /* '"' */) {
      inQuote = true
    }
    else if (ch === 47 /* '/' */ && i + 1 < value.length) {
      const next = value.charCodeAt(i + 1)
      if (next === 42 /* '*' */ || (next === 47 /* '/' */ && (i === 0 || isSpace(value.charCodeAt(i - 1)))))
        return value.slice(0, i).trimEnd()
    }
  }
  return value
}

/**
 * Parse top-level `KEY = "?VALUE"?;` scalar pairs from a `buildSettings` body
 * (supporting both multi-line and single-line `{ A = 1; B = 2; }` forms);
 * skip array/paren/nested-dict values.
 */
function parseScalarSettings(settingsText: string): Record<string, string> {
  const out: Record<string, string> = {}
  if (!settingsText)
    return out

  const len = settingsText.length
  let braceDepth = 0
  let parenDepth = 0
  let inQuote = false
  let escaped = false
  let entryStart = 0

  const recordEntry = (rawEntry: string): void => {
    const entry = stripLeadingComments(rawEntry)
    if (!entry)
      return
    const m = entry.match(/^([A-Z0-9_]+(?:\[[^\]]*\])?)\s*=\s*([\s\S]+)$/i)
    if (!m)
      return
    const key = m[1]
    let value = stripTrailingComment(m[2].trim())
    // Skip array-valued (`( ... )`) and dict-valued (`{ ... }`) settings —
    // never treat a collection as a scalar.
    if (!value || value.startsWith('(') || value.startsWith('{'))
      return
    // Strip a single pair of surrounding double quotes.
    const isQuoted = value.length >= 2 && value.startsWith('"') && value.endsWith('"')
    if (isQuoted)
      value = value.slice(1, -1)
    else if (value.includes('\n'))
      return
    out[key] = value
  }

  for (let i = 0; i < len; i++) {
    const ch = settingsText.charCodeAt(i)
    if (inQuote) {
      if (escaped) {
        escaped = false
      }
      else if (ch === 92 /* '\\' */) {
        escaped = true
      }
      else if (ch === 34 /* '"' */) {
        inQuote = false
      }
      else if (ch === 10 /* '\n' */ && braceDepth === 0 && parenDepth === 0) {
        // Recover at EOL from an unterminated quote so subsequent settings parse cleanly.
        inQuote = false
        escaped = false
        entryStart = i + 1
      }
      continue
    }

    if (ch === 10 /* '\n' */ && braceDepth === 0 && parenDepth === 0) {
      // Top-level scalar settings terminate with `;`; a bare line break means
      // the previous line was incomplete/missing `;`, so resync here instead of
      // merging two lines into one corrupt value.
      entryStart = i + 1
      continue
    }

    if (ch === 47 /* '/' */ && i + 1 < len) {
      const next = settingsText.charCodeAt(i + 1)
      if (next === 42 /* '*' */) {
        const end = settingsText.indexOf('*/', i + 2)
        if (end === -1)
          break
        i = end + 1
        continue
      }
      if (next === 47 /* '/' */ && (i === 0 || isSpace(settingsText.charCodeAt(i - 1)) || settingsText.charCodeAt(i - 1) === 59 /* ';' */)) {
        const eol = settingsText.indexOf('\n', i + 2)
        if (eol === -1)
          break
        if (braceDepth === 0 && parenDepth === 0)
          entryStart = eol + 1
        i = eol
        continue
      }
    }

    if (ch === 34 /* '"' */) {
      inQuote = true
    }
    else if (ch === 123 /* '{' */) {
      braceDepth++
    }
    else if (ch === 125 /* '}' */) {
      if (braceDepth > 0)
        braceDepth--
    }
    else if (ch === 40 /* '(' */) {
      parenDepth++
    }
    else if (ch === 41 /* ')' */) {
      if (parenDepth > 0)
        parenDepth--
    }
    else if (ch === 59 /* ';' */ && braceDepth === 0 && parenDepth === 0) {
      recordEntry(settingsText.slice(entryStart, i))
      entryStart = i + 1
    }
  }

  return out
}

function getParsedSettings(pbxContent: string): ParsedPbxSettings {
  const parsed = getParsedPbxproj(pbxContent)
  const cached = parsedSettingsCache.get(parsed)
  if (cached)
    return cached

  const projectIds = new Set(
    parsed.projectConfigListId ? (parsed.configLists.get(parsed.projectConfigListId) ?? []) : [],
  )

  const configs: BuildConfig[] = []
  const settingsById = new Map<string, { name: string, settings: Record<string, string> }>()
  const releaseSeen = new Set<string>()
  const releasePreferredSettings = new Map<string, string>()

  for (const cfg of parsed.buildConfigs) {
    const settings = parseScalarSettings(cfg.buildSettingsText)
    configs.push({
      name: cfg.name,
      settings,
      isProjectLevel: projectIds.has(cfg.id),
    })
    if (!settingsById.has(cfg.id))
      settingsById.set(cfg.id, { name: cfg.name, settings })

    const isRelease = cfg.name === 'Release'
    for (const [k, v] of Object.entries(settings)) {
      if (isRelease) {
        if (!releaseSeen.has(k)) {
          releaseSeen.add(k)
          releasePreferredSettings.set(k, v)
        }
      }
      else if (!releasePreferredSettings.has(k)) {
        releasePreferredSettings.set(k, v)
      }
    }
  }

  const targetConfigs: TargetConfigs[] = parsed.signableTargets.map(({ target, configListId }) => {
    const ids = new Set(parsed.configLists.get(configListId) ?? [])
    const targetConfigList: { name: string, settings: Record<string, string> }[] = []
    for (const id of ids) {
      const cfg = settingsById.get(id)
      if (cfg)
        targetConfigList.push(cfg)
    }
    return { target, configs: targetConfigList }
  })

  const deploymentTargets: number[] = []
  const addDeploymentTarget = (raw: string | undefined): void => {
    if (raw === undefined)
      return
    const value = Number.parseFloat(raw)
    if (!Number.isNaN(value))
      deploymentTargets.push(value)
  }
  for (const config of configs) {
    if (config.isProjectLevel)
      addDeploymentTarget(config.settings.IPHONEOS_DEPLOYMENT_TARGET)
  }
  for (const { target, configs: tConfigs } of targetConfigs) {
    if (target.productType !== APPLICATION_PRODUCT_TYPE)
      continue
    for (const config of tConfigs)
      addDeploymentTarget(config.settings.IPHONEOS_DEPLOYMENT_TARGET)
  }
  const minIosDeploymentTarget = deploymentTargets.length > 0 ? Math.min(...deploymentTargets) : null

  const result: ParsedPbxSettings = {
    configs,
    releasePreferredSettings,
    targetConfigs,
    minIosDeploymentTarget,
  }
  parsedSettingsCache.set(parsed, result)
  return result
}

/**
 * Per-config build settings (Debug/Release/...) plus an isProjectLevel flag for
 * the configs referenced by the PBXProject configuration list.
 */
export function readBuildConfigs(pbxContent: string): BuildConfig[] {
  if (!pbxContent)
    return []
  return getParsedSettings(pbxContent).configs.map(c => ({
    name: c.name,
    settings: { ...c.settings },
    isProjectLevel: c.isProjectLevel,
  }))
}

/**
 * Release-preferred scalar lookup across every build config. Returns the value
 * from a config named Release if one carries the key, else the first config
 * that carries it (fallback), else null. SCALAR keys only.
 */
export function readBuildSetting(pbxContent: string, name: string): string | null {
  if (!pbxContent)
    return null
  return getParsedSettings(pbxContent).releasePreferredSettings.get(name) ?? null
}

/**
 * If rawValue is EXACTLY one `$(VAR)` or `${VAR}` reference, substitute it via
 * readBuildSetting(VAR); otherwise return rawValue unchanged. When the variable
 * has no pbxproj match the raw `$()` string is returned so callers can treat a
 * still-unresolved reference as "skip / cannot judge". A value that merely
 * contains a `$()` among other text is left untouched (not a clean reference).
 */
export function resolvePlistValue(rawValue: string, pbxContent: string): string {
  const parenthesized = rawValue.match(/^\$\(([A-Z0-9_]+)\)$/i)
  const braced = rawValue.match(/^\$\{([A-Z0-9_]+)\}$/i)
  const variable = parenthesized?.[1] ?? braced?.[1]
  if (!variable)
    return rawValue
  return readBuildSetting(pbxContent, variable) ?? rawValue
}

/**
 * Per signable target, the full scalar settings dict of each of its configs.
 * Reuses the parsed pbxproj index for both target identity and configuration lists.
 */
export function readTargetConfigs(pbxContent: string): TargetConfigs[] {
  if (!pbxContent)
    return []
  return getParsedSettings(pbxContent).targetConfigs.map(({ target, configs }) => ({
    target: { ...target },
    configs: configs.map(c => ({ name: c.name, settings: { ...c.settings } })),
  }))
}

/** Lowest explicit iOS deployment target across linked project and application configs. */
export function readMinimumIosDeploymentTarget(pbxContent: string): number | null {
  if (!pbxContent)
    return null
  return getParsedSettings(pbxContent).minIosDeploymentTarget
}
