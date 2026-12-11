import { existsSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename, extname, posix, resolve } from 'node:path'
import AdmZip from 'adm-zip'
import type {
  AppflowExportApp,
  AppflowExportChannel,
  AppflowExportDestination,
  AppflowExportEnvironment,
  AppflowExportNativeConfig,
  ParsedAppflowExport,
} from './types'

const MAX_ZIP_ENTRIES = 500
const MAX_SINGLE_ENTRY_BYTES = 10 * 1024 * 1024 // 10 MiB
const MAX_TOTAL_UNCOMPRESSED_BYTES = 25 * 1024 * 1024 // 25 MiB
const MAX_ZIP_FILE_BYTES = 25 * 1024 * 1024 // 25 MiB
const MAX_JSON_FILE_BYTES = 25 * 1024 * 1024 // 25 MiB

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function isSymlinkZipEntry(entry: AdmZip.IZipEntry): boolean {
  const mode = (entry.header.attr >>> 16) & 0o170000
  return mode === 0o120000
}

function validateZipEntryName(entryName: string): void {
  if (!entryName || entryName.includes('\0'))
    throw new Error(`Unsafe zip entry name: ${JSON.stringify(entryName)}`)
  const normalized = entryName.replace(/\\/g, '/')
  if (normalized.startsWith('/') || /^[a-z]:/i.test(normalized))
    throw new Error(`Unsafe absolute path in Appflow export archive: ${entryName}`)
  const segments = normalized.split('/')
  if (segments.some(segment => segment === '..'))
    throw new Error(`Unsafe path traversal in Appflow export archive: ${entryName}`)
  const clean = posix.normalize(normalized)
  if (clean === '..' || clean.startsWith('../'))
    throw new Error(`Unsafe path traversal in Appflow export archive: ${entryName}`)
}

function extractKeyNames(container: unknown): string[] {
  if (Array.isArray(container)) {
    const keys: string[] = []
    for (const item of container) {
      if (typeof item === 'string' && item.trim()) {
        keys.push(item.trim())
      }
      else {
        const rec = asRecord(item)
        const key = asNonEmptyString(rec?.name) ?? asNonEmptyString(rec?.key)
        if (key)
          keys.push(key)
      }
    }
    return keys
  }
  const rec = asRecord(container)
  if (!rec)
    return []
  return Object.keys(rec).map(k => k.trim()).filter(Boolean)
}

interface Accumulator {
  orgName?: string
  appsById: Map<string, AppflowExportApp>
  appChannelsByLowerId: Map<string, Set<string>>
  channelsByKey: Map<string, AppflowExportChannel>
  environmentsByKey: Map<string, AppflowExportEnvironment>
  nativeConfigsByKey: Map<string, AppflowExportNativeConfig>
  destinationsByKey: Map<string, AppflowExportDestination>
  warnings: string[]
}

function recordAppChannel(acc: Accumulator, appId: string | undefined, name: string) {
  if (!appId)
    return
  const lowerId = appId.toLowerCase()
  let set = acc.appChannelsByLowerId.get(lowerId)
  if (!set) {
    set = new Set<string>()
    acc.appChannelsByLowerId.set(lowerId, set)
  }
  set.add(name)
}

function addChannel(acc: Accumulator, item: unknown, fallbackAppId?: string) {
  if (typeof item === 'string') {
    const name = item.trim()
    if (!name)
      return
    const key = `${fallbackAppId ?? ''}:${name}`
    if (!acc.channelsByKey.has(key))
      acc.channelsByKey.set(key, { name, appId: fallbackAppId })
    recordAppChannel(acc, fallbackAppId, name)
    return
  }
  const rec = asRecord(item)
  if (!rec)
    return
  const name = asNonEmptyString(rec.name) ?? asNonEmptyString(rec.channel) ?? asNonEmptyString(rec.channel_name)
  if (!name)
    return
  const appId = asNonEmptyString(rec.app_id) ?? asNonEmptyString(rec.appId) ?? fallbackAppId
  const key = `${appId ?? ''}:${name}`
  if (!acc.channelsByKey.has(key)) {
    acc.channelsByKey.set(key, {
      name,
      appId,
      platform: asNonEmptyString(rec.platform),
      public: typeof rec.public === 'boolean' ? rec.public : undefined,
      automation: asNonEmptyString(rec.automation) ?? asNonEmptyString(rec.automation_name),
    })
  }
  recordAppChannel(acc, appId, name)
}

function addEnvironment(acc: Accumulator, item: unknown, fallbackAppId?: string) {
  const rec = asRecord(item)
  if (!rec)
    return
  const name = asNonEmptyString(rec.name) ?? asNonEmptyString(rec.environment)
  if (!name)
    return
  const appId = asNonEmptyString(rec.app_id) ?? asNonEmptyString(rec.appId) ?? fallbackAppId
  const key = `${appId ?? ''}:${name}`
  // Never store secret values — capture key names only.
  const variableKeys = extractKeyNames(rec.variables ?? rec.vars ?? rec.env)
  const secretKeys = extractKeyNames(rec.secrets)
  if (!acc.environmentsByKey.has(key)) {
    acc.environmentsByKey.set(key, { name, appId, variableKeys, secretKeys })
  }
}

function addNativeConfig(acc: Accumulator, item: unknown, fallbackAppId?: string) {
  const rec = asRecord(item)
  if (!rec)
    return
  const recordId = asNonEmptyString(rec.id)
    ?? (typeof rec.id === 'number' && Number.isFinite(rec.id) ? String(rec.id) : undefined)
  const name = asNonEmptyString(rec.name) ?? recordId
  if (!name)
    return
  const appId = asNonEmptyString(rec.app_id) ?? asNonEmptyString(rec.appId) ?? fallbackAppId
  const bundleId = asNonEmptyString(rec.bundle_id) ?? asNonEmptyString(rec.bundleId) ?? asNonEmptyString(rec.package_name)
  const platform = asNonEmptyString(rec.platform)
  const key = recordId
    ? `id:${appId ?? ''}:${recordId}`
    : `name:${appId ?? ''}:${name}:${(platform ?? '').toLowerCase()}:${(bundleId ?? '').toLowerCase()}`
  if (!acc.nativeConfigsByKey.has(key)) {
    acc.nativeConfigsByKey.set(key, {
      name,
      appId,
      bundleId,
      platform,
    })
  }
}

function addDestination(acc: Accumulator, item: unknown, fallbackAppId?: string) {
  const rec = asRecord(item)
  if (!rec)
    return
  const name = asNonEmptyString(rec.name) ?? asNonEmptyString(rec.destination) ?? asNonEmptyString(rec.id)
  if (!name)
    return
  const appId = asNonEmptyString(rec.app_id) ?? asNonEmptyString(rec.appId) ?? fallbackAppId
  const key = `${appId ?? ''}:${name}`
  if (!acc.destinationsByKey.has(key)) {
    acc.destinationsByKey.set(key, {
      name,
      appId,
      platform: asNonEmptyString(rec.platform) ?? asNonEmptyString(rec.store),
      type: asNonEmptyString(rec.type) ?? asNonEmptyString(rec.destination_type),
    })
  }
}

function ingestAppRecord(acc: Accumulator, rawApp: unknown, fallbackOrgId?: string) {
  const rec = asRecord(rawApp)
  if (!rec)
    return
  const id = asNonEmptyString(rec.id) ?? asNonEmptyString(rec.app_id) ?? asNonEmptyString(rec.appId)
  const name = asNonEmptyString(rec.name) ?? asNonEmptyString(rec.slug)
  const bundleId = asNonEmptyString(rec.bundle_id)
    ?? asNonEmptyString(rec.bundleId)
    ?? asNonEmptyString(rec.package_name)
    ?? asNonEmptyString(rec.identifier)
  const orgId = asNonEmptyString(rec.org_id) ?? asNonEmptyString(rec.orgId) ?? fallbackOrgId

  for (const rawChannel of asArray(rec.channels ?? rec.deploy_channels))
    addChannel(acc, rawChannel, id)

  for (const rawEnv of asArray(rec.environments))
    addEnvironment(acc, rawEnv, id)
  for (const rawNative of asArray(rec.native_configs ?? rec.nativeConfigs))
    addNativeConfig(acc, rawNative, id)
  for (const rawDest of asArray(rec.destinations ?? rec.store_destinations))
    addDestination(acc, rawDest, id)

  if (id) {
    const existing = acc.appsById.get(id)
    if (existing) {
      existing.name = existing.name ?? name
      existing.bundleId = existing.bundleId ?? bundleId
      existing.orgId = existing.orgId ?? orgId
    }
    else {
      acc.appsById.set(id, {
        id,
        name,
        bundleId,
        orgId,
        channels: [],
      })
    }
  }
}

function ingestDocument(acc: Accumulator, payload: unknown, hintPath = '') {
  const lowerHint = posix.basename(hintPath.replace(/\\/g, '/')).toLowerCase()

  if (Array.isArray(payload)) {
    if (lowerHint.includes('channel')) {
      for (const item of payload)
        addChannel(acc, item)
      return
    }
    if (lowerHint.includes('environment') || lowerHint.includes('env')) {
      for (const item of payload)
        addEnvironment(acc, item)
      return
    }
    if (lowerHint.includes('native')) {
      for (const item of payload)
        addNativeConfig(acc, item)
      return
    }
    if (lowerHint.includes('destination')) {
      for (const item of payload)
        addDestination(acc, item)
      return
    }
    for (const item of payload)
      ingestAppRecord(acc, item)
    return
  }

  const rec = asRecord(payload)
  if (!rec)
    return

  const orgObj = asRecord(rec.organization ?? rec.org)
  const appsList = asArray(rec.apps)
  const singleApp = asRecord(rec.app)

  const hasAppIdField = Boolean(asNonEmptyString(rec.id) || asNonEmptyString(rec.app_id) || asNonEmptyString(rec.appId))
  const hasExplicitBundleMetadata = Boolean(
    asNonEmptyString(rec.bundle_id)
    || asNonEmptyString(rec.bundleId)
    || asNonEmptyString(rec.package_name)
    || asNonEmptyString(rec.identifier),
  )
  const hasExplicitAppCollections = Array.isArray(rec.channels)
    || Array.isArray(rec.deploy_channels)
    || Array.isArray(rec.deployments)
    || Array.isArray(rec.environments)
    || Array.isArray(rec.native_configs)
    || Array.isArray(rec.nativeConfigs)
    || Array.isArray(rec.destinations)
    || Array.isArray(rec.store_destinations)
  // Recognize a standalone app export object by explicit app metadata before
  // falling back to filename hints (e.g. a single app saved as org-export.json).
  const isStandaloneAppByContent = appsList.length === 0
    && !singleApp
    && !orgObj
    && hasAppIdField
    && (
      (hasExplicitBundleMetadata && (hasExplicitAppCollections || !lowerHint.includes('native')))
      || (Boolean(asNonEmptyString(rec.app_id) || asNonEmptyString(rec.appId)) && hasExplicitAppCollections)
    )

  const orgName = asNonEmptyString(orgObj?.name)
    ?? (lowerHint.includes('org') && !isStandaloneAppByContent ? asNonEmptyString(rec.name) : undefined)
  const orgId = asNonEmptyString(orgObj?.id) ?? asNonEmptyString(rec.org_id) ?? asNonEmptyString(rec.orgId)
  if (orgName && !acc.orgName)
    acc.orgName = orgName

  // Wrapper object with top-level collections
  if (appsList.length > 0) {
    for (const app of appsList)
      ingestAppRecord(acc, app, orgId)
  }

  if (singleApp)
    ingestAppRecord(acc, singleApp, orgId)

  const appIdHint = asNonEmptyString(rec.app_id) ?? asNonEmptyString(rec.appId)
    ?? (appsList.length === 0 && !orgObj && (isStandaloneAppByContent || !lowerHint.includes('org')) ? asNonEmptyString(rec.id) : undefined)

  for (const item of asArray(rec.channels ?? rec.deploy_channels))
    addChannel(acc, item, appIdHint)
  for (const item of asArray(rec.environments))
    addEnvironment(acc, item, appIdHint)
  for (const item of asArray(rec.native_configs ?? rec.nativeConfigs))
    addNativeConfig(acc, item, appIdHint)
  for (const item of asArray(rec.destinations ?? rec.store_destinations))
    addDestination(acc, item, appIdHint)

  // Standalone app JSON object (e.g. { id: "a1b2c3d4", name: "MyApp", bundle_id: "com.example.app", ... })
  if (
    isStandaloneAppByContent
    || (
      appsList.length === 0
      && !singleApp
      && !orgObj
      && !lowerHint.includes('org')
      && !lowerHint.includes('channel')
      && !lowerHint.includes('environment')
      && !lowerHint.includes('native')
      && !lowerHint.includes('destination')
      && hasAppIdField
    )
  ) {
    ingestAppRecord(acc, rec, orgId)
  }
}

function finalizeAccumulator(acc: Accumulator, sourcePath: string, sourceType: 'json' | 'zip'): ParsedAppflowExport {
  const apps: AppflowExportApp[] = [...acc.appsById.values()].map(app => ({
    ...app,
    channels: [...(acc.appChannelsByLowerId.get(app.id.toLowerCase()) ?? [])],
  }))
  return {
    sourcePath,
    sourceType,
    orgName: acc.orgName,
    apps,
    channels: [...acc.channelsByKey.values()],
    environments: [...acc.environmentsByKey.values()],
    nativeConfigs: [...acc.nativeConfigsByKey.values()],
    destinations: [...acc.destinationsByKey.values()],
    warnings: acc.warnings,
  }
}

export async function parseAppflowExport(exportPathInput: string): Promise<ParsedAppflowExport> {
  const sourcePath = resolve(exportPathInput)
  if (!existsSync(sourcePath) || !statSync(sourcePath).isFile()) {
    throw new Error(`Appflow export file does not exist: ${sourcePath}`)
  }

  const acc: Accumulator = {
    appsById: new Map(),
    appChannelsByLowerId: new Map(),
    channelsByKey: new Map(),
    environmentsByKey: new Map(),
    nativeConfigsByKey: new Map(),
    destinationsByKey: new Map(),
    warnings: [],
  }

  const ext = extname(sourcePath).toLowerCase()
  if (ext === '.json') {
    const size = statSync(sourcePath).size
    if (size > MAX_JSON_FILE_BYTES)
      throw new Error(`Appflow export JSON exceeds maximum supported size (${MAX_JSON_FILE_BYTES} bytes)`)
    const raw = await readFile(sourcePath, 'utf8')
    let parsed: unknown
    try {
      parsed = JSON.parse(raw) as unknown
    }
    catch {
      throw new Error(`Invalid JSON in Appflow export file "${basename(sourcePath)}".`)
    }
    ingestDocument(acc, parsed, sourcePath)
    return finalizeAccumulator(acc, sourcePath, 'json')
  }

  if (ext === '.zip') {
    const size = statSync(sourcePath).size
    if (size > MAX_ZIP_FILE_BYTES)
      throw new Error(`Appflow export archive exceeds maximum supported size (${MAX_ZIP_FILE_BYTES} bytes)`)
    const zip = new AdmZip(sourcePath)
    const entries = zip.getEntries()
    if (entries.length > MAX_ZIP_ENTRIES) {
      throw new Error(`Appflow export archive has too many entries (${entries.length} > ${MAX_ZIP_ENTRIES})`)
    }

    let totalBytes = 0
    for (const entry of entries) {
      validateZipEntryName(entry.entryName)
      if (isSymlinkZipEntry(entry))
        throw new Error(`Unsafe symlink entry in Appflow export archive: ${entry.entryName}`)
      if (entry.isDirectory)
        continue
      if (!entry.entryName.toLowerCase().endsWith('.json'))
        continue
      if (entry.header.size > MAX_SINGLE_ENTRY_BYTES) {
        throw new Error(`Entry ${entry.entryName} exceeds maximum allowed size (${MAX_SINGLE_ENTRY_BYTES} bytes)`)
      }
      totalBytes += entry.header.size
      if (totalBytes > MAX_TOTAL_UNCOMPRESSED_BYTES) {
        throw new Error(`Appflow export archive exceeds maximum allowed total size (${MAX_TOTAL_UNCOMPRESSED_BYTES} bytes)`)
      }

      const content = entry.getData()
      if (content.byteLength > MAX_SINGLE_ENTRY_BYTES) {
        throw new Error(`Entry ${entry.entryName} exceeds maximum allowed size (${MAX_SINGLE_ENTRY_BYTES} bytes)`)
      }

      try {
        const parsed = JSON.parse(content.toString('utf8')) as unknown
        ingestDocument(acc, parsed, entry.entryName)
      }
      catch {
        acc.warnings.push(`Skipped malformed JSON entry "${entry.entryName}" in export archive.`)
      }
    }

    return finalizeAccumulator(acc, sourcePath, 'zip')
  }

  throw new Error(`Unsupported Appflow export format "${ext || 'none'}". Provide a .zip or .json file.`)
}
