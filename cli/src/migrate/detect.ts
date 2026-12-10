import { existsSync, realpathSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import type {
  CapacitorConfigKind,
  DetectedAppflowProject,
  PackageDependencySection,
} from './types'
import { loadConfigTarget } from '../config'
import { maskTsJsCommentsAndStrings, maskTsJsCommentsPreserveStrings } from './ts-scanner'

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

interface BalancedBlockMatch {
  openIndex: number
  closeIndex: number
  source: string
  masked: string
}

function extractBalancedBlock(
  withoutComments: string,
  masked: string,
  keyPattern: RegExp,
): BalancedBlockMatch | undefined {
  const flags = keyPattern.flags.includes('g') ? keyPattern.flags : `${keyPattern.flags}g`
  const pattern = new RegExp(keyPattern.source, flags)
  let match = pattern.exec(withoutComments)
  while (match) {
    const openIndex = withoutComments.indexOf('{', match.index + match[0].length - 1)
    if (openIndex >= 0 && masked[openIndex] === '{') {
      let depth = 0
      for (let i = openIndex; i < masked.length; i++) {
        if (masked[i] === '{') {
          depth += 1
        }
        else if (masked[i] === '}') {
          depth -= 1
          if (depth === 0) {
            return {
              openIndex,
              closeIndex: i,
              source: withoutComments.slice(openIndex, i + 1),
              masked: masked.slice(openIndex, i + 1),
            }
          }
        }
      }
      return undefined
    }
    match = pattern.exec(withoutComments)
  }
  return undefined
}

function extractStringProp(withoutComments: string, masked: string, propName: string): string | undefined {
  const pattern = new RegExp(
    `(?:^|[\\s,{])['"]?${propName}['"]?\\s*:\\s*(?:'((?:\\\\.|[^'\\\\\\n\\r])+)'|"((?:\\\\.|[^"\\\\\\n\\r])+)")`,
    'g',
  )
  let match = pattern.exec(withoutComments)
  while (match) {
    const colonOffset = match.index + match[0].indexOf(':')
    if (masked[colonOffset] === ':') {
      const value = (match[1] ?? match[2])?.trim()
      if (value)
        return value
    }
    match = pattern.exec(withoutComments)
  }
  return undefined
}

function extractNumberProp(withoutComments: string, masked: string, propName: string): number | undefined {
  const pattern = new RegExp(`(?:^|[\\s,{])['"]?${propName}['"]?\\s*:\\s*(\\d+(?:\\.\\d+)?)`, 'g')
  let match = pattern.exec(withoutComments)
  while (match) {
    const colonOffset = match.index + match[0].indexOf(':')
    if (masked[colonOffset] === ':')
      return parseOptionalNumber(match[1])
    match = pattern.exec(withoutComments)
  }
  return undefined
}

function extractBooleanProp(withoutComments: string, masked: string, propName: string): boolean | undefined {
  const pattern = new RegExp(`(?:^|[\\s,{])['"]?${propName}['"]?\\s*:\\s*(true|false)\\b`, 'g')
  let match = pattern.exec(withoutComments)
  while (match) {
    const colonOffset = match.index + match[0].indexOf(':')
    if (masked[colonOffset] === ':')
      return match[1] === 'true'
    match = pattern.exec(withoutComments)
  }
  return undefined
}

export interface StaticCapacitorConfigExtract {
  appId?: string
  appName?: string
  webDir?: string
  liveUpdates?: Record<string, unknown>
  capacitorUpdater?: Record<string, unknown>
}

export function extractStaticCapacitorConfig(source: string): StaticCapacitorConfigExtract {
  // Mask single-line (`//`) and block (`/* ... */`) comments with spaces while
  // preserving string/template literals (such as `https://...`) and exact offsets.
  const withoutComments = maskTsJsCommentsPreserveStrings(source)
  const masked = maskTsJsCommentsAndStrings(source)
  const pluginsBlock = extractBalancedBlock(
    withoutComments,
    masked,
    /(?:^|[\s,{])['"]?plugins['"]?\s*:\s*\{/,
  )
  const blankPluginsBody = pluginsBlock
    ? `{${' '.repeat(Math.max(0, pluginsBlock.closeIndex - pluginsBlock.openIndex - 1))}}`
    : ''
  const topLevelSource = pluginsBlock
    ? `${withoutComments.slice(0, pluginsBlock.openIndex)}${blankPluginsBody}${withoutComments.slice(pluginsBlock.closeIndex + 1)}`
    : withoutComments
  const topLevelMasked = pluginsBlock
    ? `${masked.slice(0, pluginsBlock.openIndex)}${blankPluginsBody}${masked.slice(pluginsBlock.closeIndex + 1)}`
    : masked

  const result: StaticCapacitorConfigExtract = {
    appId: extractStringProp(topLevelSource, topLevelMasked, 'appId'),
    appName: extractStringProp(topLevelSource, topLevelMasked, 'appName'),
    webDir: extractStringProp(topLevelSource, topLevelMasked, 'webDir'),
  }

  if (pluginsBlock) {
    const liveUpdatesBlock = extractBalancedBlock(
      pluginsBlock.source,
      pluginsBlock.masked,
      /(?:^|[\s,{])(?:['"]?LiveUpdates['"]?|['"]?IonicDeploy['"]?|['"]?Deploy['"]?)\s*:\s*\{/,
    )
    if (liveUpdatesBlock) {
      const liveUpdates: Record<string, unknown> = {}
      for (const key of ['appId', 'channel', 'autoUpdateMethod', 'updateMethod', 'strategy', 'key']) {
        const val = extractStringProp(liveUpdatesBlock.source, liveUpdatesBlock.masked, key)
        if (val !== undefined)
          liveUpdates[key] = val
      }
      for (const key of ['maxVersions', 'minBackgroundDuration']) {
        const val = extractNumberProp(liveUpdatesBlock.source, liveUpdatesBlock.masked, key)
        if (val !== undefined)
          liveUpdates[key] = val
      }
      const enabled = extractBooleanProp(liveUpdatesBlock.source, liveUpdatesBlock.masked, 'enabled')
      if (enabled !== undefined)
        liveUpdates.enabled = enabled
      if (Object.keys(liveUpdates).length > 0)
        result.liveUpdates = liveUpdates
    }

    const updaterBlock = extractBalancedBlock(
      pluginsBlock.source,
      pluginsBlock.masked,
      /(?:^|[\s,{])['"]?CapacitorUpdater['"]?\s*:\s*\{/,
    )
    if (updaterBlock) {
      const updater: Record<string, unknown> = {}
      const appId = extractStringProp(updaterBlock.source, updaterBlock.masked, 'appId')
      if (appId !== undefined)
        updater.appId = appId
      const autoUpdateBool = extractBooleanProp(updaterBlock.source, updaterBlock.masked, 'autoUpdate')
      const autoUpdateStr = extractStringProp(updaterBlock.source, updaterBlock.masked, 'autoUpdate')
      if (autoUpdateBool !== undefined)
        updater.autoUpdate = autoUpdateBool
      else if (autoUpdateStr !== undefined)
        updater.autoUpdate = autoUpdateStr
      const defaultChannel = extractStringProp(updaterBlock.source, updaterBlock.masked, 'defaultChannel')
      if (defaultChannel !== undefined)
        updater.defaultChannel = defaultChannel
      result.capacitorUpdater = updater
    }
  }

  return result
}

function parseCordovaConfigXml(xml: string): { widgetId?: string, variables: Record<string, string> } {
  const variables: Record<string, string> = {}
  const widgetMatch = /<widget\b[^>]*\bid\s*=\s*["']([^"']+)["']/i.exec(xml)
  const widgetId = widgetMatch?.[1]?.trim()

  const pluginMatch = /<plugin\b[^>]*\bname\s*=\s*["']cordova-plugin-ionic["'][^>]*>([\s\S]*?)<\/plugin>/i.exec(xml)
  if (pluginMatch) {
    const block = pluginMatch[1]
    const varRegex = /<variable\b[^>]*\bname\s*=\s*["']([^"']+)["'][^>]*\bvalue\s*=\s*["']([^"']*)["'][^>]*\/?>/gi
    let match = varRegex.exec(block)
    while (match) {
      const key = match[1].trim()
      const value = match[2].trim()
      if (key)
        variables[key] = value
      match = varRegex.exec(block)
    }
    const reverseRegex = /<variable\b[^>]*\bvalue\s*=\s*["']([^"']*)["'][^>]*\bname\s*=\s*["']([^"']+)["'][^>]*\/?>/gi
    match = reverseRegex.exec(block)
    while (match) {
      const value = match[1].trim()
      const key = match[2].trim()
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
    detectedPackages: [],
    cordovaPluginVariables: {},
    warnings: [],
  }

  // 1. package.json
  const packageJsonPath = readSafeExistingFile(projectDir, join(projectDir, 'package.json'))
  if (packageJsonPath) {
    detected.packageJsonPath = packageJsonPath
    try {
      const pkg = JSON.parse(await readFile(packageJsonPath, 'utf8')) as Record<string, unknown>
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

  // 2. capacitor.config.{ts,js,json}
  for (const candidate of CAPACITOR_CONFIG_CANDIDATES) {
    const configPath = readSafeExistingFile(projectDir, join(projectDir, candidate.filename))
    if (!configPath)
      continue

    detected.configFilePath = configPath
    detected.configFileKind = candidate.kind

    let loadedConfig: Record<string, unknown> | undefined
    try {
      loadedConfig = await loadConfigTarget(configPath) as Record<string, unknown>
      detected.configParseMode = 'runtime'
    }
    catch (error) {
      detected.configParseMode = 'static'
      detected.warnings.push(
        `Loaded ${candidate.filename} using static fallback (${error instanceof Error ? error.message : String(error)})`,
      )
      try {
        const rawSource = await readFile(configPath, 'utf8')
        const staticExtract = extractStaticCapacitorConfig(rawSource)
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
      catch (readError) {
        detected.warnings.push(`Could not read ${candidate.filename}: ${readError instanceof Error ? readError.message : String(readError)}`)
      }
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
