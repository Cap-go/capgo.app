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

/**
 * Update brace/paren nesting depth for a single line while ignoring delimiters
 * inside double-quoted strings and `/* ... *\/` comments.
 */
function updateNestingDepth(line: string, state: { braceDepth: number, parenDepth: number }): void {
  let inQuote = false
  let escaped = false
  const len = line.length
  for (let i = 0; i < len; i++) {
    const ch = line.charCodeAt(i)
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
      continue
    }
    if (ch === 47 /* '/' */ && i + 1 < len) {
      const next = line.charCodeAt(i + 1)
      if (next === 42 /* '*' */) {
        const end = line.indexOf('*/', i + 2)
        if (end === -1)
          return
        i = end + 1
        continue
      }
      if (next === 47 /* '/' */)
        return
    }
    if (ch === 34 /* '"' */) {
      inQuote = true
    }
    else if (ch === 123 /* '{' */) {
      state.braceDepth++
    }
    else if (ch === 125 /* '}' */) {
      if (state.braceDepth > 0)
        state.braceDepth--
    }
    else if (ch === 40 /* '(' */) {
      state.parenDepth++
    }
    else if (ch === 41 /* ')' */) {
      if (state.parenDepth > 0)
        state.parenDepth--
    }
  }
}

/** Parse single-line `KEY = "?VALUE"?;` scalar pairs; skip array/paren/nested-dict values. */
function parseScalarSettings(settingsText: string): Record<string, string> {
  const out: Record<string, string> = {}
  if (!settingsText)
    return out
  const depth = { braceDepth: 0, parenDepth: 0 }
  for (const line of settingsText.split('\n')) {
    const wasTopLevel = depth.braceDepth === 0 && depth.parenDepth === 0
    updateNestingDepth(line, depth)
    if (!wasTopLevel)
      continue
    const m = line.match(/^\s*([A-Z0-9_]+(?:\[[^\]]*\])?)\s*=\s*(.+?);\s*$/i)
    if (!m)
      continue
    const key = m[1]
    let value = m[2].trim()
    // Skip array-valued (`( ... )`) and dict-valued (`{ ... }`) settings —
    // never treat a collection as a scalar.
    if (value.startsWith('(') || value.startsWith('{'))
      continue
    // Strip a single pair of surrounding double quotes.
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"'))
      value = value.slice(1, -1)
    out[key] = value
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
