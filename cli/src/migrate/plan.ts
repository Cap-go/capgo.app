import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import type {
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
      const existingUpdater = existingPlugins.CapacitorUpdater && typeof existingPlugins.CapacitorUpdater === 'object' && !Array.isArray(existingPlugins.CapacitorUpdater)
        ? { ...(existingPlugins.CapacitorUpdater as Record<string, unknown>) }
        : {}
      existingPlugins.CapacitorUpdater = {
        ...existingUpdater,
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
        diff: buildConfigSnippetPreview(suggested),
      }
    }
  }

  // TypeScript / JavaScript configs: never mangle user code, imports, or dynamic expressions.
  if (detected.hasExistingCapgoUpdaterConfig || /\bCapacitorUpdater\s*:/.test(originalContent)) {
    return {
      targetPath: filePath,
      kind,
      canAutoApply: false,
      reason: `${fileLabel} already contains a CapacitorUpdater block. Review and merge the suggested config manually to avoid overwriting existing settings.`,
      originalContent,
      diff: buildConfigSnippetPreview(suggested),
    }
  }

  // Safe surgical insertion when an explicit `plugins: {` block exists.
  const pluginsMatch = /^([ \t]*)plugins\s*:\s*\{[ \t]*$/m.exec(originalContent)
  if (pluginsMatch && pluginsMatch.index !== undefined) {
    const baseIndent = pluginsMatch[1]
    const entryIndent = `${baseIndent}  `
    const insertPos = pluginsMatch.index + pluginsMatch[0].length
    const block = `\n${formatTsUpdaterEntries(suggested, entryIndent)}`
    const updatedContent = `${originalContent.slice(0, insertPos)}${block}${originalContent.slice(insertPos)}`
    return {
      targetPath: filePath,
      kind,
      canAutoApply: true,
      originalContent,
      updatedContent,
      diff: createSimpleUnifiedDiff(fileLabel, originalContent, updatedContent),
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

  // Resolve Capgo bundle appId (reverse-DNS) vs legacy Appflow hex IDs
  const appflowAppIds = new Set<string>()
  if (detected.appflowAppId)
    appflowAppIds.add(detected.appflowAppId)
  for (const app of exportData?.apps ?? []) {
    if (app.id)
      appflowAppIds.add(app.id)
  }

  const exportBundleId = exportData?.apps.find(app => app.bundleId)?.bundleId
    ?? exportData?.nativeConfigs.find(cfg => cfg.bundleId)?.bundleId
  const capgoAppId = overrideAppId?.trim() || detected.appId || exportBundleId

  if (appflowAppIds.size > 0 && capgoAppId) {
    mappingNotes.push(
      `Capgo identifies apps by bundle ID (${capgoAppId}) instead of Appflow's hex appId (${[...appflowAppIds].join(', ')}).`,
    )
  }
  else if (!capgoAppId) {
    warnings.push('Could not determine a Capacitor bundle appId (e.g. com.example.app). Pass --app-id <id> or set appId in capacitor.config.*.')
  }

  // Collect deduplicated channels (preserving order)
  const channelSet = new Set<string>()
  if (detected.channel)
    channelSet.add(detected.channel)
  for (const ch of exportData?.channels ?? []) {
    if (ch.name)
      channelSet.add(ch.name)
  }
  for (const app of exportData?.apps ?? []) {
    for (const ch of app.channels) {
      if (ch)
        channelSet.add(ch)
    }
  }
  const channels = [...channelSet]
  const defaultChannel = detected.channel
    ?? channels.find(ch => /^prod(uction)?$/i.test(ch))
    ?? channels[0]

  // Map Appflow update method -> @capgo/capacitor-updater config
  const rawMethod = detected.updateMethod?.trim().toLowerCase()
  const suggestedUpdaterConfig: CapgoUpdaterSuggestedConfig = {
    autoUpdate: true,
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

  const appIdArg = capgoAppId ?? '<your-app-id>'
  const channelArg = defaultChannel ?? 'production'
  const uninstallNames = detected.detectedPackages.map(pkg => pkg.name)
  const ciCommands = {
    installUpdater: 'npm install @capgo/capacitor-updater && npx cap sync',
    ...(uninstallNames.length > 0 ? { uninstallAppflow: `npm uninstall ${uninstallNames.join(' ')}` } : {}),
    bundleUpload: `npx @capgo/cli@latest bundle upload ${appIdArg} --channel ${channelArg}`,
    buildIos: `npx @capgo/cli@latest build request ${appIdArg} --platform ios`,
    buildAndroid: `npx @capgo/cli@latest build request ${appIdArg} --platform android`,
    importCredentials: 'npx @capgo/cli@latest build init',
    createChannels: channels.map((ch, index) =>
      `npx @capgo/cli@latest channel add ${ch} ${appIdArg}${index === 0 && ch === defaultChannel ? ' --default' : ''}`,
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

  const hasAppflowSignals = detected.detectedPackages.length > 0
    || Boolean(detected.appflowAppId)
    || Boolean(detected.channel)
    || Boolean(detected.updateMethod)
    || Object.keys(detected.cordovaPluginVariables).length > 0
    || Boolean(exportData && (exportData.apps.length > 0 || exportData.channels.length > 0 || exportData.nativeConfigs.length > 0 || exportData.destinations.length > 0))

  return {
    detected,
    exportData,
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
