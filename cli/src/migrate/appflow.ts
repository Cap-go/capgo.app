import { writeFile } from 'node:fs/promises'
import { cwd } from 'node:process'
import { intro, log, outro } from '@clack/prompts'
import { getActiveChannels } from '../api/channels'
import { addChannelInternal } from '../channel/add'
import { findSavedKey, findSavedKeySilent, formatError } from '../utils'
import { detectAppflowProject, isRemovableAppflowPackageName } from './detect'
import { parseAppflowExport } from './export-parser'
import { buildAppflowMigrationPlan } from './plan'
import type {
  ChannelCreationOutcome,
  MigrateAppflowOptions,
  MigrateAppflowResult,
} from './types'

export interface MigrateAppflowDeps {
  addChannel?: typeof addChannelInternal
  listChannels?: (appId: string, options: { apikey: string, apiHost?: string }) => Promise<Array<{ name: string }>>
  findSavedKey?: (quiet?: boolean) => string | undefined
}

function defaultLookupSavedKey(quiet = false): string | undefined {
  if (quiet)
    return findSavedKeySilent()
  return findSavedKeySilent() ? findSavedKey(false) : undefined
}

export async function runMigrateAppflow(
  options: MigrateAppflowOptions = {},
  deps: MigrateAppflowDeps = {},
): Promise<MigrateAppflowResult> {
  const projectDir = options.dir ? options.dir : cwd()
  const isApply = Boolean(options.apply) && !options.dryRun
  const mode: 'dry-run' | 'apply' = isApply ? 'apply' : 'dry-run'

  const detected = await detectAppflowProject(projectDir)
  const exportData = options.export ? await parseAppflowExport(options.export) : undefined
  const plan = await buildAppflowMigrationPlan({
    detected,
    exportData,
    overrideAppId: options.appId,
  })

  let configWritten = false
  let configWrittenPath: string | undefined

  if (mode === 'apply' && plan.configPatch.canAutoApply && plan.configPatch.targetPath && plan.configPatch.updatedContent) {
    if (plan.configPatch.updatedContent !== plan.configPatch.originalContent) {
      await writeFile(plan.configPatch.targetPath, plan.configPatch.updatedContent, 'utf8')
      configWritten = true
      configWrittenPath = plan.configPatch.targetPath
    }
  }

  const channelResults: ChannelCreationOutcome[] = []
  if (options.createChannels && plan.channels.length > 0) {
    if (mode === 'dry-run') {
      for (const channel of plan.channels) {
        channelResults.push({
          channel,
          status: 'skipped',
          reason: 'dry-run mode (pass --apply --create-channels to create in Capgo)',
        })
      }
    }
    else {
      const apikey = options.apikey || (deps.findSavedKey ?? defaultLookupSavedKey)(Boolean(options.json))
      if (!apikey) {
        for (const channel of plan.channels) {
          channelResults.push({
            channel,
            status: 'skipped',
            reason: 'not logged in (run `npx @capgo/cli@latest login` or pass --apikey)',
          })
        }
      }
      else if (!plan.capgoAppId) {
        for (const channel of plan.channels) {
          channelResults.push({
            channel,
            status: 'skipped',
            reason: 'missing Capgo appId (pass --app-id <com.example.app>)',
          })
        }
      }
      else {
        const listChannelsFn = deps.listChannels
          ?? ((appId: string, opts: { apikey: string, apiHost?: string }) =>
            getActiveChannels({ apikey: opts.apikey, apiHost: opts.apiHost, silent: true }, appId))
        const createChannelFn = deps.addChannel ?? addChannelInternal

        let existingChannelNames: Set<string> | undefined
        let listChannelsError: string | undefined
        try {
          const existingChannels = await listChannelsFn(plan.capgoAppId, {
            apikey,
            apiHost: options.apiHost,
          })
          existingChannelNames = new Set(existingChannels.map(ch => ch.name))
        }
        catch (error) {
          listChannelsError = formatError(error)
        }

        if (listChannelsError || !existingChannelNames) {
          const reason = `Could not verify existing Capgo channels (aborted to preserve existing channel configuration): ${listChannelsError ?? 'unknown error'}`
          for (const channel of plan.channels) {
            channelResults.push({
              channel,
              status: 'failed',
              reason,
            })
          }
        }
        else {
          for (const channel of plan.channels) {
            if (existingChannelNames.has(channel)) {
              channelResults.push({
                channel,
                status: 'exists',
                reason: 'already exists in Capgo (preserved existing configuration)',
              })
              continue
            }
            try {
              await createChannelFn(channel, plan.capgoAppId, {
                apikey,
                apiHost: options.apiHost,
                default: channel === plan.defaultChannel,
              }, true)
              existingChannelNames.add(channel)
              channelResults.push({ channel, status: 'created' })
            }
            catch (error) {
              channelResults.push({
                channel,
                status: 'failed',
                reason: formatError(error),
              })
            }
          }
        }
      }
    }
  }

  return {
    mode,
    plan,
    configWritten,
    configWrittenPath,
    channelResults,
  }
}

export async function migrateAppflowCommand(options: MigrateAppflowOptions = {}): Promise<MigrateAppflowResult> {
  const result = await runMigrateAppflow(options)

  if (options.json) {
    console.log(JSON.stringify(result, null, 2))
    return result
  }

  const { plan } = result
  intro(`Ionic Appflow -> Capgo migration (${result.mode})`)

  if (!plan.hasAppflowSignals) {
    log.warn(`No Ionic Appflow packages or Live Updates configuration detected in ${plan.detected.projectDir}.`)
    log.info('Tip: pass --dir <project-path> or --export <appflow-export.zip|json> to inspect an Appflow export archive.')
  }
  else {
    const summaryLines: string[] = []
    if (plan.capgoAppId)
      summaryLines.push(`Capgo App ID: ${plan.capgoAppId}`)
    if (plan.appflowAppIds.length > 0)
      summaryLines.push(`Appflow App ID(s): ${plan.appflowAppIds.join(', ')}`)
    const removablePackages = plan.detected.detectedPackages.filter(p => isRemovableAppflowPackageName(p.name))
    const retainedEnterprisePackages = plan.detected.detectedPackages.filter(p => !isRemovableAppflowPackageName(p.name))
    if (removablePackages.length > 0)
      summaryLines.push(`Detected Appflow packages: ${removablePackages.map(p => `${p.name}@${p.version}`).join(', ')}`)
    if (retainedEnterprisePackages.length > 0)
      summaryLines.push(`Detected Ionic Enterprise packages (kept): ${retainedEnterprisePackages.map(p => `${p.name}@${p.version}`).join(', ')}`)
    if (plan.detected.configFilePath)
      summaryLines.push(`Capacitor config: ${plan.detected.configFilePath}`)
    if (plan.detected.capacitorVersion)
      summaryLines.push(`Capacitor version: ${plan.detected.capacitorVersion}${plan.detected.capacitorMajor !== undefined ? ` (v${plan.detected.capacitorMajor})` : ''}`)
    if (plan.channels.length > 0)
      summaryLines.push(`Channels: ${plan.channels.join(', ')}${plan.defaultChannel ? ` (default: ${plan.defaultChannel})` : ''}`)
    if (plan.detected.updateMethod)
      summaryLines.push(`Appflow update method: ${plan.detected.updateMethod}`)
    if (plan.exportData) {
      summaryLines.push(
        `Appflow export (${plan.exportData.sourceType}): ${plan.exportData.apps.length} app(s), ${plan.exportData.channels.length} channel(s), ${plan.exportData.environments.length} environment(s), ${plan.exportData.nativeConfigs.length} native config(s), ${plan.exportData.destinations.length} destination(s)`,
      )
    }
    log.info(summaryLines.join('\n'))
  }

  if (plan.mappingNotes.length > 0) {
    log.step('Configuration mapping')
    for (const note of plan.mappingNotes)
      log.message(`- ${note}`)
  }

  if (plan.exportData) {
    if (plan.exportData.environments.length > 0) {
      log.step('Discovered Appflow environments (key names only)')
      for (const env of plan.exportData.environments) {
        const keys = [...env.variableKeys, ...env.secretKeys.map(k => `${k} (secret)`)]
        log.message(`- ${env.name}${keys.length > 0 ? `: ${keys.join(', ')}` : ''}`)
      }
    }
    if (plan.exportData.nativeConfigs.length > 0) {
      log.step('Discovered Appflow native configs')
      for (const cfg of plan.exportData.nativeConfigs) {
        const extras = [cfg.platform, cfg.bundleId].filter(Boolean).join(', ')
        log.message(`- ${cfg.name}${extras ? ` (${extras})` : ''}`)
      }
    }
    if (plan.exportData.destinations.length > 0) {
      log.step('Discovered Appflow store destinations')
      for (const dest of plan.exportData.destinations) {
        const extras = [dest.platform, dest.type].filter(Boolean).join(', ')
        log.message(`- ${dest.name}${extras ? ` (${extras})` : ''}`)
      }
    }
  }

  if (plan.configPatch.diff) {
    log.step(result.configWritten ? `Updated ${plan.configPatch.targetPath}` : 'Proposed CapacitorUpdater config diff')
    log.message(plan.configPatch.diff)
  }

  if (result.mode === 'apply' && !result.configWritten && plan.configPatch.reason && !plan.warnings.includes(plan.configPatch.reason)) {
    log.warn(plan.configPatch.reason)
  }

  if (result.channelResults.length > 0) {
    log.step('Capgo channels')
    for (const outcome of result.channelResults) {
      if (outcome.status === 'created')
        log.success(`Channel "${outcome.channel}" created in Capgo`)
      else if (outcome.status === 'exists')
        log.info(`Channel "${outcome.channel}" already exists in Capgo (preserved)`)
      else if (outcome.status === 'skipped')
        log.info(`Channel "${outcome.channel}" skipped: ${outcome.reason}`)
      else
        log.warn(`Channel "${outcome.channel}" failed: ${outcome.reason}`)
    }
  }

  log.step('Replacement CI/CD commands')
  log.message([
    `Live updates:       ${plan.ciCommands.bundleUpload}`,
    `iOS cloud build:    ${plan.ciCommands.buildIos}`,
    `Android build:      ${plan.ciCommands.buildAndroid}`,
    `Import signing:     ${plan.ciCommands.importCredentials}`,
    ...plan.ciCommands.createChannels.map(cmd => `Create channel:     ${cmd}`),
  ].join('\n'))

  log.step('Migration checklist')
  for (const [index, step] of plan.checklist.entries()) {
    log.message(`${index + 1}. ${step.title}\n   ${step.details}${step.command ? `\n   $ ${step.command}` : ''}`)
  }

  if (plan.warnings.length > 0) {
    for (const warning of plan.warnings)
      log.warn(warning)
  }

  outro(
    result.mode === 'dry-run'
      ? 'Dry run complete. Re-run with --apply to write safe config changes.'
      : 'Migration step complete. Review the checklist above to finish switching to Capgo.',
  )

  return result
}
