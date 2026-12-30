import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import process from 'node:process'
import { intro, log, outro } from '@clack/prompts'
import { getActiveChannels } from '../api/channels'
import { withCwd } from '../build/cwd'
import { addChannelInternal } from '../channel/add'
import { migrateAppflowOptionsSchema } from '../schemas/migrate'
import type { MigrateAppflowOptions } from '../schemas/migrate'
import { parseSchema } from '../schemas/schema_validation'
import { runWorkerPool } from '../shared/worker-pool'
import { findSavedKey, findSavedKeySilent, formatError, getExplicitCapgoApiHostOverride, getRemoteConfig, isCapgoCloudApiHost, resolveLocalApiHostFromValues } from '../utils'
import { detectAppflowProject, isRemovableAppflowPackageName } from './detect'
import { parseAppflowExport } from './export-parser'
import { buildAppflowMigrationPlan, redactSensitiveConfigText, redactSensitiveObject } from './plan'
import type {
  ChannelCreationOutcome,
  MigrateAppflowResult,
} from './types'

export interface MigrateAppflowDeps {
  addChannel?: typeof addChannelInternal
  listChannels?: (appId: string, options: { apikey: string, apiHost?: string, signal?: AbortSignal, timeoutMs?: number }) => Promise<Array<{ name: string }>>
  findSavedKey?: (quiet?: boolean) => string | undefined
  checkRemoteConfig?: (options: { silent: boolean, apikey?: string, apiHost?: string, timeoutMs?: number }) => Promise<unknown>
  remoteConfigTimeoutMs?: number
  listChannelsTimeoutMs?: number
}

const DEFAULT_REMOTE_CONFIG_TIMEOUT_MS = 10_000
const DEFAULT_LIST_CHANNELS_TIMEOUT_MS = 15_000
const APPFLOW_CHANNEL_CONCURRENCY = 10

const ALLOWED_REPORT_CORDOVA_VARIABLES = new Set([
  'APP_ID',
  'CHANNEL_NAME',
  'UPDATE_METHOD',
  'MAX_STORE',
  'MIN_BACKGROUND_DURATION',
  'UPDATE_API',
])

function defaultLookupSavedKey(quiet = false): string | undefined {
  if (quiet)
    return findSavedKeySilent()
  return findSavedKeySilent() ? findSavedKey(false) : undefined
}

async function defaultCheckRemoteConfig(options: { silent: boolean, apikey?: string, apiHost?: string, timeoutMs?: number }): Promise<void> {
  await getRemoteConfig(
    options.silent,
    undefined,
    options.apikey,
    {
      ...(options.apiHost ? { apiHost: options.apiHost } : {}),
      fresh: true,
      strict: true,
      timeoutMs: options.timeoutMs ?? DEFAULT_REMOTE_CONFIG_TIMEOUT_MS,
    },
  )
}

function buildUnresolvedApiHostError(reason?: string): string {
  const detail = reason ? ` (${reason})` : ''
  return `Could not statically resolve the Capgo API host from capacitor.config${detail}. Pass --api-host <url> or set CAPGO_API_HOST to confirm the target Capgo backend before running --apply.`
}

export function hasMigrateAppflowApplyFailure(result: MigrateAppflowResult): boolean {
  if (result.mode !== 'apply')
    return false
  if (result.applyError)
    return true
  return result.channelResults.some(outcome => outcome.status === 'failed' || outcome.status === 'skipped')
}

function sanitizeCordovaPluginVariables(variables: Record<string, string>): Record<string, string> {
  const sanitized: Record<string, string> = {}
  for (const [key, value] of Object.entries(variables)) {
    if (ALLOWED_REPORT_CORDOVA_VARIABLES.has(key))
      sanitized[key] = redactSensitiveConfigText(value)
  }
  return sanitized
}

function isPathInsideRoot(root: string, candidate: string): boolean {
  const realRoot = realpathSync(root)
  const realCandidate = realpathSync(candidate)
  const rel = relative(realRoot, realCandidate)
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
}

function readSafeProjectLocalKey(projectDir: string): string | undefined {
  const localKeyPath = join(projectDir, '.capgo')
  if (!existsSync(localKeyPath))
    return undefined
  try {
    const lstat = lstatSync(localKeyPath)
    if (lstat.isSymbolicLink() && !isPathInsideRoot(projectDir, localKeyPath))
      return undefined
    if (!statSync(localKeyPath).isFile() || !isPathInsideRoot(projectDir, localKeyPath))
      return undefined
    const globalKeyPath = join(homedir(), '.capgo')
    if (existsSync(globalKeyPath) && realpathSync(localKeyPath) === realpathSync(globalKeyPath))
      return undefined
    const value = readFileSync(localKeyPath, 'utf8').trim()
    return value || undefined
  }
  catch {
    return undefined
  }
}

async function verifyConfigSnapshotUnchanged(
  projectDir: string,
  configFilePath: string,
  expectedContent: string,
): Promise<string | undefined> {
  const fileLabel = basename(configFilePath)
  try {
    if (!existsSync(configFilePath))
      return `${fileLabel} was removed while preparing the migration. Re-run migrate appflow to inspect the current project state and retry.`
    const lstat = lstatSync(configFilePath)
    if (lstat.isSymbolicLink() && !isPathInsideRoot(projectDir, configFilePath))
      return `${fileLabel} changed into an unsafe symlink outside the project directory while preparing the migration. Refusing to write.`
    if (!statSync(configFilePath).isFile() || !isPathInsideRoot(projectDir, configFilePath))
      return `${fileLabel} is no longer a regular file inside the project directory. Refusing to write.`
    const currentContent = await readFile(configFilePath, 'utf8')
    if (currentContent !== expectedContent)
      return `${fileLabel} changed on disk while preparing the migration. Re-run migrate appflow to inspect the updated file and retry.`
    return undefined
  }
  catch {
    return `Could not verify ${fileLabel} on disk before applying changes. Re-run migrate appflow and retry.`
  }
}

async function listChannelsWithDeadline(
  listChannelsFn: (appId: string, options: { apikey: string, apiHost?: string, signal?: AbortSignal, timeoutMs?: number }) => Promise<Array<{ name: string }>>,
  appId: string,
  options: { apikey: string, apiHost?: string, timeoutMs: number },
): Promise<Array<{ name: string }>> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  let rejectTimeout: ((error: Error) => void) | undefined
  const timeoutPromise = new Promise<never>((_, reject) => {
    rejectTimeout = reject
  })

  timer = setTimeout(() => {
    const timeoutError = new Error(`Timed out listing existing Capgo channels after ${options.timeoutMs}ms`)
    controller.abort(timeoutError)
    rejectTimeout?.(timeoutError)
  }, options.timeoutMs)

  try {
    const requestPromise = listChannelsFn(appId, {
      apikey: options.apikey,
      apiHost: options.apiHost,
      signal: controller.signal,
      timeoutMs: options.timeoutMs,
    })
    // Prevent unhandled rejection if the underlying request rejects after timeout wins the race.
    requestPromise.catch(() => {})
    return await Promise.race([requestPromise, timeoutPromise])
  }
  finally {
    if (timer)
      clearTimeout(timer)
  }
}

function sanitizeResultForReport(result: MigrateAppflowResult): MigrateAppflowResult {
  const { originalContent: _orig, updatedContent: _upd, ...restPatch } = result.plan.configPatch
  const { configFileContent: _configContent, ...restDetected } = result.plan.detected
  const sanitizedExistingUpdater = restDetected.existingCapgoUpdaterConfig
    ? redactSensitiveObject(restDetected.existingCapgoUpdaterConfig) as Record<string, unknown>
    : undefined
  return {
    ...result,
    plan: {
      ...result.plan,
      detected: {
        ...restDetected,
        cordovaPluginVariables: sanitizeCordovaPluginVariables(restDetected.cordovaPluginVariables),
        ...(sanitizedExistingUpdater ? { existingCapgoUpdaterConfig: sanitizedExistingUpdater } : {}),
      },
      configPatch: {
        ...restPatch,
        diff: redactSensitiveConfigText(restPatch.diff),
      },
    },
  }
}

export async function runMigrateAppflow(
  options: MigrateAppflowOptions = {},
  deps: MigrateAppflowDeps = {},
): Promise<MigrateAppflowResult> {
  const parsedOptions = parseSchema(migrateAppflowOptionsSchema, options)
  const projectDir = resolve(parsedOptions.dir ?? process.cwd())
  const exportPath = parsedOptions.export ? resolve(parsedOptions.export) : undefined
  const isApply = Boolean(parsedOptions.apply) && !parsedOptions.dryRun
  const mode: 'dry-run' | 'apply' = isApply ? 'apply' : 'dry-run'

  const execute = async (): Promise<MigrateAppflowResult> => {
    const detected = await detectAppflowProject(projectDir)
    const explicitApiHost = mode === 'apply'
      ? getExplicitCapgoApiHostOverride(parsedOptions.apiHost)
      : parsedOptions.apiHost
    const unresolvedApiHostError = mode === 'apply' && detected.hasUnresolvedApiHost && !explicitApiHost
      ? buildUnresolvedApiHostError(detected.unresolvedApiHostReason)
      : undefined
    const resolvedApiHost = mode === 'apply' && !unresolvedApiHostError
      ? (explicitApiHost
          ?? resolveLocalApiHostFromValues({
            localApi: detected.existingCapgoUpdaterConfig?.localApi,
            localSupa: detected.existingCapgoUpdaterConfig?.localSupa,
          }))
      : explicitApiHost

    // Enforce API-published minCliVersion before any --apply side effects
    // (including local config writes when --create-channels is not passed).
    // Refuse all network operations when static host resolution was inconclusive
    // and no explicit --api-host or CAPGO_API_HOST override was supplied.
    if (mode === 'apply' && !unresolvedApiHostError) {
      await (deps.checkRemoteConfig ?? defaultCheckRemoteConfig)({
        silent: Boolean(parsedOptions.json),
        apikey: parsedOptions.apikey,
        apiHost: resolvedApiHost,
        ...(deps.remoteConfigTimeoutMs !== undefined ? { timeoutMs: deps.remoteConfigTimeoutMs } : {}),
      })
    }

    const exportData = exportPath ? await parseAppflowExport(exportPath) : undefined
    const plan = await buildAppflowMigrationPlan({
      detected,
      exportData,
      overrideAppId: parsedOptions.appId,
    })

    let configWritten = false
    let configWrittenPath: string | undefined
    let applyError = unresolvedApiHostError

    // Verify that the inspected capacitor.config.* snapshot has not changed on disk
    // (e.g. while the remote-config probe was in flight) before applying any local
    // write or creating channels derived from that snapshot.
    if (mode === 'apply' && !applyError && detected.configFilePath && detected.configFileContent !== undefined) {
      const snapshotError = await verifyConfigSnapshotUnchanged(
        projectDir,
        detected.configFilePath,
        detected.configFileContent,
      )
      if (snapshotError)
        applyError = snapshotError
    }

    if (mode === 'apply' && !applyError && plan.configPatch.canAutoApply && plan.configPatch.targetPath && plan.configPatch.updatedContent) {
      if (plan.configPatch.updatedContent !== plan.configPatch.originalContent) {
        await writeFile(plan.configPatch.targetPath, plan.configPatch.updatedContent, 'utf8')
        configWritten = true
        configWrittenPath = plan.configPatch.targetPath
      }
    }

    const channelResults: ChannelCreationOutcome[] = []
    if (parsedOptions.createChannels && plan.channels.length > 0) {
      if (mode === 'dry-run') {
        for (const channel of plan.channels) {
          channelResults.push({
            channel,
            status: 'skipped',
            reason: 'dry-run mode (pass --apply --create-channels to create in Capgo)',
          })
        }
      }
      else if (applyError) {
        for (const channel of plan.channels) {
          channelResults.push({
            channel,
            status: 'failed',
            reason: applyError,
          })
        }
      }
      else if (detected.hasUnresolvedUpdaterAppId && !plan.capgoAppId) {
        const detail = detected.unresolvedUpdaterAppIdReason ? ` (${detected.unresolvedUpdaterAppIdReason})` : ''
        const reason = `Could not statically resolve CapacitorUpdater.appId from capacitor.config${detail}. Pass --app-id <com.example.app> before creating channels.`
        for (const channel of plan.channels) {
          channelResults.push({
            channel,
            status: 'failed',
            reason,
          })
        }
      }
      else {
        // Keep unscoped ambient credentials (~/.capgo, CAPGO_TOKEN) bound to trusted
        // origins: allow normal saved-key lookup for Capgo Cloud or an operator-confirmed
        // --api-host / CAPGO_API_HOST, but never send ambient credentials to a custom
        // origin derived solely from untrusted project config (capacitor.config localApi).
        const isCustomProjectOrigin = Boolean(
          resolvedApiHost
          && !explicitApiHost
          && !isCapgoCloudApiHost(resolvedApiHost),
        )
        const apikey = isCustomProjectOrigin
          ? (parsedOptions.apikey?.trim() || readSafeProjectLocalKey(projectDir))
          : (parsedOptions.apikey?.trim() || (deps.findSavedKey ?? defaultLookupSavedKey)(Boolean(parsedOptions.json)))
        if (!apikey) {
          const missingKeyReason = isCustomProjectOrigin
            ? `refused to send ambient saved credentials (~/.capgo or CAPGO_TOKEN) to custom API host ${resolvedApiHost} from capacitor.config (pass --apikey, save a project-local .capgo key, or confirm the host with --api-host / CAPGO_API_HOST)`
            : 'not logged in (run `npx @capgo/cli@latest login` or pass --apikey)'
          for (const channel of plan.channels) {
            channelResults.push({
              channel,
              status: isCustomProjectOrigin ? 'failed' : 'skipped',
              reason: missingKeyReason,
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
          const listChannelsTimeoutMs = deps.listChannelsTimeoutMs ?? DEFAULT_LIST_CHANNELS_TIMEOUT_MS
          const listChannelsFn = deps.listChannels
            ?? ((appId: string, opts: { apikey: string, apiHost?: string, signal?: AbortSignal, timeoutMs?: number }) =>
              getActiveChannels({
                apikey: opts.apikey,
                apiHost: opts.apiHost,
                silent: true,
                signal: opts.signal,
                timeoutMs: opts.timeoutMs,
              }, appId))
          const createChannelFn = deps.addChannel ?? addChannelInternal

          let existingChannelNames: Set<string> | undefined
          let listChannelsError: string | undefined
          try {
            const existingChannels = await listChannelsWithDeadline(listChannelsFn, plan.capgoAppId, {
              apikey,
              apiHost: resolvedApiHost,
              timeoutMs: listChannelsTimeoutMs,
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
            const capgoAppId = plan.capgoAppId
            const existingNames = existingChannelNames
            const outcomes = await runWorkerPool<ChannelCreationOutcome>(
              plan.channels.length,
              APPFLOW_CHANNEL_CONCURRENCY,
              async (index) => {
                const channel = plan.channels[index]
                if (existingNames.has(channel)) {
                  return {
                    channel,
                    status: 'exists',
                    reason: 'already exists in Capgo (preserved existing configuration)',
                  }
                }
                try {
                  const created = await createChannelFn(channel, capgoAppId, {
                    apikey,
                    apiHost: resolvedApiHost,
                    default: channel === plan.defaultChannel,
                    createOnly: true,
                  }, true)
                  if (created && typeof created === 'object' && 'outcome' in created && created.outcome === 'exists') {
                    return {
                      channel,
                      status: 'exists',
                      reason: 'already exists in Capgo (preserved existing configuration)',
                    }
                  }
                  return { channel, status: 'created' }
                }
                catch (error) {
                  return {
                    channel,
                    status: 'failed',
                    reason: formatError(error),
                  }
                }
              },
            )
            channelResults.push(...outcomes)
          }
        }
      }
    }

    return sanitizeResultForReport({
      mode,
      plan,
      configWritten,
      configWrittenPath,
      channelResults,
      ...(applyError ? { applyError } : {}),
    })
  }

  // Scope --apply API, remote-config, and project-local credential lookups to
  // the selected project directory while keeping dry-run strictly read-only.
  if (mode === 'apply') {
    if (!existsSync(projectDir) || !statSync(projectDir).isDirectory())
      throw new Error(`Project directory does not exist: ${projectDir}`)
    return withCwd(projectDir, execute)
  }

  return execute()
}

export async function migrateAppflowCommand(
  options: MigrateAppflowOptions = {},
  deps: MigrateAppflowDeps = {},
): Promise<MigrateAppflowResult> {
  const result = await runMigrateAppflow(options, deps)
  const sanitized = sanitizeResultForReport(result)

  if (options.json) {
    console.log(JSON.stringify(sanitized, null, 2))
    if (hasMigrateAppflowApplyFailure(sanitized))
      process.exitCode = 1
    return sanitized
  }

  const { plan } = sanitized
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
    log.step(sanitized.configWritten ? `Updated ${plan.configPatch.targetPath}` : 'Proposed CapacitorUpdater config diff')
    log.message(redactSensitiveConfigText(plan.configPatch.diff))
  }

  if (sanitized.mode === 'apply' && !sanitized.configWritten && plan.configPatch.reason && !plan.warnings.includes(plan.configPatch.reason)) {
    log.warn(plan.configPatch.reason)
  }

  if (sanitized.channelResults.length > 0) {
    log.step('Capgo channels')
    for (const outcome of sanitized.channelResults) {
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
    ...(plan.ciCommands.bundleUpload
      ? [`Live updates:       ${plan.ciCommands.bundleUpload}`]
      : ['Live updates:       (withheld — channel name contains a comma; rename channel or use bundle upload + channel set)']),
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

  if (sanitized.applyError)
    log.error(sanitized.applyError)

  const hasApplyFailure = hasMigrateAppflowApplyFailure(sanitized)
  if (hasApplyFailure)
    process.exitCode = 1

  outro(
    sanitized.mode === 'dry-run'
      ? 'Dry run complete. Re-run with --apply to write safe config changes.'
      : hasApplyFailure
        ? 'Migration apply finished with errors. Review the warnings and channel outcomes above.'
        : 'Migration step complete. Review the checklist above to finish switching to Capgo.',
  )

  return sanitized
}
