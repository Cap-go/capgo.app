import type { CapgoClient } from '../utils'
import type { AppVersionRow } from '../types/api'
import process from 'node:process'
import { confirm as confirmC, intro, log, outro, spinner } from '@clack/prompts'
import { CliUserError } from '../shared/cli-user-error'
import { runWorkerPool } from '../shared/worker-pool'
import { formatTable, visibleWidth } from '../terminal-table'
import type { NativePackage } from '../schemas/common'
import { fetchCliChannels } from './cli-data'
import { formatCapgoCliInvokeError, formatError, getCapgoCliHttpStatus, invokeCapgoCliApi, readCapgoCliApiErrorPayload } from '../utils'

const CHANNEL_UNLINK_CONCURRENCY = 10

interface CheckVersionOptions {
  silent?: boolean
  autoUnlink?: boolean
  channelName?: string
  requireMatch?: boolean
  apikey?: string
  apiHost?: string
}

interface CapgoHttpOptions {
  apikey: string
  silent?: boolean
  apiHost?: string
  signal?: AbortSignal
  timeoutMs?: number
  maxPages?: number
}

interface HttpChannel {
  id: number
  name: string
  public?: boolean
  ios?: boolean
  android?: boolean
  allow_device_self_set?: boolean
  allow_emulator?: boolean
  allow_device?: boolean
  allow_dev?: boolean
  allow_prod?: boolean
  disableAutoUpdate?: string
  disable_auto_update?: string
  disableAutoUpdateUnderNative?: boolean
  disable_auto_update_under_native?: boolean
  created_at?: string
  created_by?: string
  app_id?: string
  version?: { id?: number, name?: string } | null
  rollout_version?: number | null
  rollout_version_info?: { id?: number, name?: string } | null
}

function normalizeHttpChannel(row: HttpChannel): Channel {
  return {
    id: row.id,
    name: row.name,
    public: !!row.public,
    ios: row.ios ?? false,
    android: row.android ?? false,
    disable_auto_update: String(row.disableAutoUpdate ?? row.disable_auto_update ?? ''),
    disable_auto_update_under_native: !!(row.disableAutoUpdateUnderNative ?? row.disable_auto_update_under_native),
    allow_device_self_set: !!row.allow_device_self_set,
    allow_emulator: !!row.allow_emulator,
    allow_device: !!row.allow_device,
    allow_dev: !!row.allow_dev,
    allow_prod: !!row.allow_prod,
    version: row.version ?? undefined,
  }
}

async function fetchChannelsPage(appid: string, page: number, options: CapgoHttpOptions, channel?: string, signal?: AbortSignal) {
  const params = new URLSearchParams({ app_id: appid, page: String(page) })
  if (channel)
    params.set('channel', channel)
  return invokeCapgoCliApi<HttpChannel | HttpChannel[]>(`channel?${params.toString()}`, {
    apikey: options.apikey,
    method: 'GET',
    body: undefined,
    apiHost: options.apiHost,
    ...(signal ? { signal } : {}),
  })
}

export async function checkVersionNotUsedInChannel(
  client: CapgoClient,
  appid: string,
  versionData: Pick<AppVersionRow, 'id' | 'name'>,
  options: CheckVersionOptions = {},
) {
  const { silent = false, autoUnlink = false, channelName, requireMatch = false, apikey, apiHost } = options
  if (!apikey) {
    // TODO(cli-http): callers must pass apikey for HTTP unlink
    throw new Error('Missing API key for channel version check')
  }

  // Channel link reads run with the caller key so preview keys (no app.read_channels) still work.
  // The API returns only channels linked to this version (stable or rollout).
  let data: Awaited<ReturnType<typeof fetchCliChannels>>
  try {
    data = await fetchCliChannels(client, appid, channelName, { linkedVersionId: versionData.id })
  }
  catch (error) {
    if (!silent)
      log.error(`Cannot check Version ${appid}@${versionData.name}: ${formatError(error)}`)
    throw new Error(`Cannot check version ${appid}@${versionData.name}: ${formatError(error)}`)
  }

  const channelFound = (data ?? []).filter((channel) => {
    return channel.version === versionData.id || channel.rollout_version === versionData.id
  })

  if (!channelFound.length) {
    if (channelName && requireMatch) {
      const message = `Version ${appid}@${versionData.name} is not linked to channel ${channelName}`
      if (!silent)
        log.error(message)
      throw new Error(message)
    }
    return
  }

  if (silent && !autoUnlink)
    throw new Error(`Version ${appid}@${versionData.name} is used in ${channelFound.length} channel(s)`) // No interactivity allowed

  if (!silent)
    intro(`❌ Version ${appid}@${versionData.name} is used in ${channelFound.length} channel${channelFound.length > 1 ? 's' : ''}`)

  let shouldUnlink = autoUnlink
  if (!autoUnlink) {
    const response = await confirmC({ message: 'unlink it?' })
    shouldUnlink = response === true
  }

  if (!shouldUnlink) {
    log.error('Unlink it first')
    throw new Error(`Version ${appid}@${versionData.name} is still linked to channel(s)`) // Stop command
  }

  const singleChannel = channelFound.length === 1
  const batchSpinner = !silent && !singleChannel ? spinner() : null
  batchSpinner?.start(`Unlinking ${channelFound.length} channels`)

  try {
    await runWorkerPool(channelFound.length, CHANNEL_UNLINK_CONCURRENCY, async (index) => {
      const channel = channelFound[index]
      const s = !silent && singleChannel ? spinner() : null
      s?.start(`Unlinking channel ${channel.name}`)

      const body: Record<string, unknown> = {
        app_id: appid,
        channel: channel.name,
      }
      if (channel.version === versionData.id)
        body.version = null
      if (channel.rollout_version === versionData.id) {
        body.rollout_version = null
        body.rollout_enabled = false
        body.rollout_percentage_bps = 0
        body.rollout_paused_at = null
        body.rollout_pause_reason = null
      }

      const { error: errorChannelUpdate } = await invokeCapgoCliApi('channel', {
        apikey,
        method: 'POST',
        body,
        apiHost,
      })

      if (errorChannelUpdate) {
        s?.stop(`Cannot update channel ${channel.name} ${formatError(errorChannelUpdate)}`)
        throw new Error(`Cannot update channel ${channel.name}: ${formatError(errorChannelUpdate)}`)
      }

      s?.stop(`✅ Channel ${channel.name} unlinked`)
    })
    batchSpinner?.stop(`✅ Unlinked ${channelFound.length} channels`)
  }
  catch (error) {
    batchSpinner?.stop(formatError(error))
    throw error
  }

  if (!silent)
    outro(`Version unlinked from ${channelFound.length} channel${channelFound.length > 1 ? 's' : ''}`)
}

export function createChannel(
  options: CapgoHttpOptions,
  update: {
    app_id: string
    channel: string
    version?: string | null
    public?: boolean
    allow_device_self_set?: boolean
    [key: string]: unknown
  },
) {
  return invokeCapgoCliApi('channel', {
    apikey: options.apikey,
    method: 'POST',
    body: update,
    apiHost: options.apiHost,
  })
}

export function delChannel(options: CapgoHttpOptions, name: string, appId: string, deleteBundle = false) {
  return invokeCapgoCliApi('channel', {
    apikey: options.apikey,
    method: 'DELETE',
    body: {
      app_id: appId,
      channel: name,
      delete_bundle: deleteBundle,
    },
    apiHost: options.apiHost,
  })
}

// Channel reads run with the caller key so access matches console and preview-key
// behavior. HTTP GET /channel requires app.read_channels, which preview keys lack.
export async function findChannel(client: CapgoClient, appId: string, name: string) {
  try {
    const rows = await fetchCliChannels(client, appId, name)
    const row = rows.find(channel => channel.name === name) ?? null
    return { data: row, error: null }
  }
  catch (error) {
    return { data: null, error: error as Error }
  }
}

export interface ChannelLinkedVersion { id: number, name: string }

export async function findVersionsLinkedToChannel(
  client: CapgoClient,
  appId: string,
  name: string,
): Promise<{ stable: ChannelLinkedVersion | null, rollout: ChannelLinkedVersion | null }> {
  const { data, error } = await findChannel(client, appId, name)
  if (error)
    throw error
  if (!data)
    return { stable: null, rollout: null }

  const stable = data.version_info ? { id: data.version_info.id, name: data.version_info.name } : null
  const rollout = data.rollout_version_info ? { id: data.rollout_version_info.id, name: data.rollout_version_info.name } : null
  return { stable, rollout }
}

export async function isVersionLinkedToOtherChannel(
  client: CapgoClient,
  appId: string,
  versionId: number,
  excludeChannelName: string,
): Promise<boolean> {
  const rows = await fetchCliChannels(client, appId, undefined, { linkedVersionId: versionId })
  return rows.some(channel => channel.name !== excludeChannelName)
}

export type { Channel } from '../schemas/channel'
type Channel = import('../schemas/channel').Channel

function wrapChannelValue(value: string, width: number): string[] {
  const lines: string[] = []
  let line = ''
  for (const character of value) {
    if (character === '\n') {
      lines.push(line)
      line = ''
      continue
    }
    if (line && visibleWidth(line + character) > width) {
      lines.push(line)
      line = ''
    }
    line += character
  }
  lines.push(line)
  return lines
}

export function formatChannels(data: Channel[], columns = (process.stdout.columns ?? 120) - 2): string {
  if (!data.length)
    return 'No channels found.'

  const headers = ['Name', 'Version', 'Public', 'iOS', 'Android', 'Auto Update', 'Updates Under Native', 'Device Self Set', 'Emulator', 'Device', 'Dev', 'Prod']
  const yesNo = (value: boolean) => value ? 'Yes' : 'No'
  const rows = data.toReversed().map(row => [
    row.name,
    row.version?.name || 'Unlinked',
    yesNo(row.public),
    yesNo(row.ios),
    yesNo(row.android),
    row.disable_auto_update || 'none',
    yesNo(!row.disable_auto_update_under_native),
    yesNo(row.allow_device_self_set),
    yesNo(row.allow_emulator),
    yesNo(row.allow_device),
    yesNo(row.allow_dev),
    yesNo(row.allow_prod),
  ])
  const table = formatTable({ headers, rows })
  if (visibleWidth(table.split('\n')[0] ?? '') <= columns)
    return table

  const valueWidth = Math.max(2, columns - Math.max(...headers.map(visibleWidth)) - 7)
  return rows.map(row => formatTable({
    headers: ['Setting', 'Value'],
    rows: headers.flatMap((header, index) =>
      wrapChannelValue(row[index] ?? '', valueWidth).map((line, lineIndex) => [lineIndex ? '' : header, line]),
    ),
  })).join('\n\n')
}

export function displayChannels(data: Channel[], silent = false) {
  if (silent)
    return

  log.success('Channels')
  log.message(formatChannels(data))
}

export interface ChannelCompatibilityContext {
  disable_auto_update: string
  version: {
    id: number
    name: string
    min_update_version: string | null
    native_packages: NativePackage[]
  } | null
}

export interface CurrentBundleResponse {
  bundle_name?: string | null
  bundle_id?: number | null
  checksum?: string | null
  min_update_version?: string | null
  native_packages?: NativePackage[]
  disable_auto_update?: string
}

/** `known` is a `channel/current-bundle` answer the caller already holds; without it the channel is read now. */
export async function fetchChannelCompatibilityContext(
  options: CapgoHttpOptions,
  appId: string,
  channel: string,
  known?: CurrentBundleResponse,
): Promise<ChannelCompatibilityContext | null> {
  const params = new URLSearchParams({
    app_id: appId,
    channel,
  })
  const { data, error } = known ? { data: known, error: null } : await invokeCapgoCliApi<CurrentBundleResponse>(`channel/current-bundle?${params.toString()}`, {
    apikey: options.apikey,
    method: 'GET',
    body: undefined,
    apiHost: options.apiHost,
  })

  if (error) {
    const payload = await readCapgoCliApiErrorPayload(error)
    if (payload?.error === 'cannot_find_channel')
      return null
    throw error
  }

  if (data?.disable_auto_update === undefined)
    return null

  if (!data.bundle_name || data.bundle_id == null) {
    return {
      disable_auto_update: data.disable_auto_update ?? 'none',
      version: null,
    }
  }

  return {
    disable_auto_update: data.disable_auto_update ?? 'none',
    version: {
      id: data.bundle_id,
      name: data.bundle_name,
      min_update_version: data.min_update_version ?? null,
      native_packages: Array.isArray(data.native_packages) ? data.native_packages : [],
    },
  }
}

const DEFAULT_MAX_CHANNEL_PAGES = 200

export async function getActiveChannels(
  options: CapgoHttpOptions,
  appid: string,
) {
  const all: Channel[] = []
  const seenChannelKeys = new Set<string>()
  const maxPages = options.maxPages ?? DEFAULT_MAX_CHANNEL_PAGES
  const timeoutController = options.timeoutMs !== undefined ? new AbortController() : undefined
  let onExternalAbort: (() => void) | undefined
  let effectiveSignal: AbortSignal | undefined = options.signal
  if (timeoutController) {
    if (options.signal) {
      if (options.signal.aborted) {
        timeoutController.abort(options.signal.reason)
      }
      else {
        onExternalAbort = () => timeoutController.abort(options.signal?.reason)
        options.signal.addEventListener('abort', onExternalAbort, { once: true })
      }
    }
    effectiveSignal = timeoutController.signal
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  if (timeoutController && options.timeoutMs !== undefined) {
    timer = setTimeout(() => {
      timeoutController.abort(new Error(`Cannot list channels: request timed out after ${options.timeoutMs}ms`))
    }, options.timeoutMs)
  }

  let page = 0
  try {
    while (true) {
      if (effectiveSignal?.aborted) {
        const reason = effectiveSignal.reason
        throw reason instanceof Error ? reason : new Error('Cannot list channels: request aborted')
      }
      if (page >= maxPages) {
        throw new Error(`Cannot list channels: exceeded maximum pagination limit (${maxPages} pages)`)
      }
      const { data, error: vError } = await fetchChannelsPage(appid, page, options, undefined, effectiveSignal)
      if (vError) {
        if (effectiveSignal?.aborted) {
          const reason = effectiveSignal.reason
          throw reason instanceof Error
            ? reason
            : new Error(timeoutController?.signal.aborted
                ? `Cannot list channels: request timed out after ${options.timeoutMs}ms`
                : 'Cannot list channels: request aborted')
        }
        const status = getCapgoCliHttpStatus(vError)
        const payload = await readCapgoCliApiErrorPayload(vError)
        if (status === 401 || status === 403 || payload?.error === 'cannot_access_app') {
          const message = 'Cannot list channels. Check that your API key is valid and has app.read_channels permission for this app.'
          if (!options.silent)
            log.error(message)
          throw new CliUserError(
            message,
            { appId: appid, requiredPermissionKey: 'app.read_channels' },
          )
        }
        throw new Error(`Cannot list channels: ${await formatCapgoCliInvokeError(vError)}`, { cause: vError })
      }
      const batch = Array.isArray(data) ? data : data ? [data] : []
      if (!batch.length)
        break
      let newEntries = 0
      for (const row of batch) {
        const key = row.id !== undefined && row.id !== null
          ? `id:${row.id}`
          : `name:${row.name}`
        if (!seenChannelKeys.has(key)) {
          seenChannelKeys.add(key)
          newEntries += 1
          all.push(normalizeHttpChannel(row))
        }
      }
      if (newEntries === 0) {
        throw new Error(`Cannot list channels: pagination stalled at page ${page} with no new channels`)
      }
      if (batch.length < 50)
        break
      page += 1
    }
    return all
  }
  finally {
    if (timer)
      clearTimeout(timer)
    if (onExternalAbort && options.signal)
      options.signal.removeEventListener('abort', onExternalAbort)
  }
}
