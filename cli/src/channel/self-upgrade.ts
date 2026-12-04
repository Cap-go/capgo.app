import { spawnSync } from 'node:child_process'
import { dirname } from 'node:path'
import { cwd } from 'node:process'
import { log, outro } from '@clack/prompts'
import { canParse, lessThan, parse } from '@std/semver'
import { CliUserError } from '../shared/cli-user-error'
import { formatError, getInstalledVersion, getPMAndCommand } from '../utils'

// Same floors as CHANNEL_SELF_STORE_MIN_V* in plugin_compatibility.ts.
// A same-major install at or above the floor leaves the legacy channel self-store.
const CHANNEL_SELF_MINIMUM: Record<number, string> = {
  5: '5.34.0',
  6: '6.34.0',
  7: '7.34.0',
  8: '8.0.0',
}

const UPDATER_PACKAGE = '@capgo/capacitor-updater'

export type ChannelSelfUpgradePlan
  = | { kind: 'current', version: string }
    | { kind: 'upgrade', from: string, minimum: string, range: string }
    | { kind: 'major-required', version: string }
    | { kind: 'missing' }
    | { kind: 'unparsed', version: string }

export function planChannelSelfUpgrade(installed: string | null): ChannelSelfUpgradePlan {
  if (!installed)
    return { kind: 'missing' }
  if (!canParse(installed))
    return { kind: 'unparsed', version: installed }

  const parsed = parse(installed)
  if (parsed.major < 5)
    return { kind: 'major-required', version: installed }
  if (parsed.major > 8)
    return { kind: 'current', version: installed }

  const minimum = CHANNEL_SELF_MINIMUM[parsed.major]
  if (!minimum || !lessThan(parsed, parse(minimum)))
    return { kind: 'current', version: installed }

  return { kind: 'upgrade', from: installed, minimum, range: `^${minimum}` }
}

export function channelSelfInstallSpec(range: string) {
  return `${UPDATER_PACKAGE}@${range}`
}

export interface ChannelSelfUpgradeOptions {
  packageJson?: string
  dryRun?: boolean
}

export async function channelSelfUpgradeCommand(options: ChannelSelfUpgradeOptions = {}) {
  const packageJson = options.packageJson
  const installed = await getInstalledVersion(UPDATER_PACKAGE, cwd(), packageJson)
  const plan = planChannelSelfUpgrade(installed)

  if (plan.kind === 'missing')
    throw new CliUserError(`${UPDATER_PACKAGE} is not installed in this project.`)

  if (plan.kind === 'unparsed')
    throw new CliUserError(`Cannot read ${UPDATER_PACKAGE} version "${plan.version}".`)

  if (plan.kind === 'major-required') {
    throw new CliUserError(
      `${UPDATER_PACKAGE} ${plan.version} is older than major 5. This command stays on the current major and will not jump it.`,
    )
  }

  if (plan.kind === 'current') {
    log.success(`${UPDATER_PACKAGE} ${plan.version} already uses the current channel override.`)
    outro('Nothing to install.')
    return
  }

  const spec = channelSelfInstallSpec(plan.range)
  const pm = getPMAndCommand()
  const [command, ...args] = pm.installCommand.split(/\s+/).filter(Boolean)
  if (!command)
    throw new CliUserError('Cannot determine the package manager install command.')

  if (options.dryRun) {
    log.info(`${command} ${[...args, spec].join(' ')}`)
    outro(`Would move ${plan.from} to ${plan.range} on major ${plan.from.split('.')[0]}. No files changed.`)
    return
  }

  log.info(`Installing ${spec}. Staying on major ${plan.from.split('.')[0]}.`)
  const result = spawnSync(command, [...args, spec], {
    cwd: packageJson ? dirname(packageJson) : cwd(),
    stdio: 'inherit',
  })
  if (result.error || result.status !== 0)
    throw new CliUserError(formatError(result.error ?? new Error(`Install exited with code ${result.status ?? 'unknown'}`)))

  log.success(`${UPDATER_PACKAGE} moved from ${plan.from} to ${plan.range}.`)
  log.info('Ship a new store build. A live update cannot change the native plugin.')
  log.info('Run npx cap sync, then publish the iOS and Android binaries.')
  outro('Channel override upgrade is ready to ship.')
}
