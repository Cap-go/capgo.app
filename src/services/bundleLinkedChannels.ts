import type { Database } from '~/types/database.types'
import { useConsole } from '~/services/console'
import { readAllConsoleRows } from '~/services/consoleRows'

export interface LinkedChannel {
  id: number
  name: string
  version?: number | null
  rollout_version?: number | null
  stable_linked?: boolean
  rollout_linked?: boolean
  version_info?: { name: string } | null
  rollout_version_info?: { name: string } | null
}

export function formatLinkedChannel(channel: LinkedChannel) {
  const names = [
    channel.version_info?.name,
    channel.rollout_version_info?.name,
  ].filter(Boolean)
  return `${channel.name} (${names.join(', ')})`
}

function mergeLinkedChannels(stableChannels: LinkedChannel[] = [], rolloutChannels: LinkedChannel[] = []) {
  const byId = new Map<number, LinkedChannel>()
  for (const channel of stableChannels)
    byId.set(channel.id, { ...channel, stable_linked: true })
  for (const channel of rolloutChannels) {
    const existing = byId.get(channel.id)
    byId.set(channel.id, {
      ...existing,
      ...channel,
      stable_linked: existing?.stable_linked,
      rollout_linked: true,
    })
  }
  return [...byId.values()]
}

const linkedChannelColumns = 'id, name, version, rollout_version, version_info:app_versions!channels_version_fkey(name), rollout_version_info:app_versions!channels_rollout_version_fkey(name)'

type SelectedBundle = Pick<Database['public']['Tables']['app_versions']['Row'], 'app_id' | 'id'>

function validVersionInfo(info: LinkedChannel['version_info']) {
  return info === null || typeof info?.name === 'string'
}

export async function fetchLinkedChannelsForVersions(appId: string, bundles: readonly SelectedBundle[]): Promise<LinkedChannel[][]> {
  if (!bundles.length)
    return []
  if (!appId.trim() || bundles.some(bundle => bundle.app_id !== appId || !Number.isSafeInteger(bundle.id)))
    throw new Error('Invalid bundle selection')

  const ids = bundles.map(bundle => bundle.id)
  const selected = new Set(ids)
  const list = [...selected].join(',')
  const capgo = useConsole()
  // The console caps each page. Verify the total and unique rows before allowing any unlink.
  let total: number | undefined
  const { data, error } = await readAllConsoleRows<LinkedChannel>(async (from, to) => {
    if (from === total)
      return { data: [], error: null }
    const result = await capgo.from('channels')
      .select(linkedChannelColumns, { count: 'exact' })
      .eq('app_id', appId)
      .or(`version.in.(${list}),rollout_version.in.(${list})`)
      .order('id')
      .range(from, to)
    if (result.error)
      throw result.error
    const { count, data } = result
    if (result.status !== 200 || count === null || !Number.isSafeInteger(count) || count < from)
      throw new Error('Invalid linked channel count')
    total ??= count
    if (count !== total || !Array.isArray(data) || data.length !== Math.min(to + 1, count) - from)
      throw new Error('Incomplete linked channels')
    return result
  })
  if (error || !data || new Set(data.map(channel => channel.id)).size !== total)
    throw new Error('Incomplete linked channels')
  for (const channel of data) {
    const { id, name, version, rollout_version: rollout } = channel
    if (!Number.isSafeInteger(id) || typeof name !== 'string'
      || !validVersionInfo(channel.version_info) || !validVersionInfo(channel.rollout_version_info)
      || (version !== null && !Number.isSafeInteger(version)) || (rollout !== null && !Number.isSafeInteger(rollout))) {
      throw new Error('Invalid linked channel')
    }
    const matchesStable = version != null && selected.has(version)
    const matchesRollout = rollout != null && selected.has(rollout)
    if (!matchesStable && !matchesRollout)
      throw new Error('Unexpected linked channel')
  }

  // A channel can appear under two selected bundles, or once with both links under one.
  return ids.map(id => mergeLinkedChannels(
    data.filter(channel => channel.version === id),
    data.filter(channel => channel.rollout_version === id),
  ))
}

export async function fetchLinkedChannelsForVersion(appId: string, versionId: number) {
  const capgo = useConsole()
  const [stableResult, rolloutResult] = await Promise.all([
    capgo
      .from('channels')
      .select(linkedChannelColumns)
      .eq('app_id', appId)
      .eq('version', versionId),
    capgo
      .from('channels')
      .select(linkedChannelColumns)
      .eq('app_id', appId)
      .eq('rollout_version', versionId),
  ])

  if (stableResult.error)
    return { data: null, error: stableResult.error }
  if (rolloutResult.error)
    return { data: null, error: rolloutResult.error }

  return {
    data: mergeLinkedChannels(stableResult.data as LinkedChannel[], rolloutResult.data as LinkedChannel[]),
    error: null,
  }
}

export async function unlinkLinkedChannels(unlink: LinkedChannel[]) {
  if (unlink.length === 0)
    return null

  const capgo = useConsole()
  const results = await Promise.all(unlink.map(async (channel) => {
    const update: Database['public']['Tables']['channels']['Update'] = {}
    if (channel.stable_linked)
      update.version = null
    if (channel.rollout_linked) {
      update.rollout_version = null
      update.rollout_enabled = false
      update.rollout_percentage_bps = 0
      update.rollout_paused_at = null
      update.rollout_pause_reason = null
    }
    if (Object.keys(update).length === 0)
      return { data: null, error: new Error(`Channel ${channel.name} has no linked bundle fields to clear`) }
    const result = await capgo
      .from('channels')
      .update(update)
      .eq('id', channel.id)
      .select('id')
    if (result.error)
      return result
    if (!result.data?.length)
      return { data: null, error: new Error(`Channel ${channel.name} could not be unlinked`) }
    return result
  }))

  return results.find(({ error }) => error)?.error ?? null
}

export interface BundleListChannel {
  id: number
  name: string
}

/** Dedupe + stable name sort for bundle-list channel chips. */
export function mergeBundleListChannels(channels: BundleListChannel[]): BundleListChannel[] {
  const byId = new Map<number, BundleListChannel>()
  for (const channel of channels) {
    if (channel?.id == null || !channel.name)
      continue
    byId.set(channel.id, { id: channel.id, name: channel.name })
  }
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * Compact label for the bundles table Channel column.
 * One or two channels → full comma list; three+ → `first +N`.
 * Full clickable list lives in BundleChannelsPopover (metadata-style).
 */
export function formatBundleListChannels(channels: BundleListChannel[], compactAfter = 2): { label: string, title: string } {
  const merged = mergeBundleListChannels(channels)
  if (merged.length === 0)
    return { label: '', title: '' }
  const names = merged.map(channel => channel.name)
  const title = names.join(', ')
  if (names.length <= compactAfter)
    return { label: title, title }
  return { label: `${names[0]} +${names.length - 1}`, title }
}
