// Read-only frontend helpers for the `compatibility_events` history surface.
//
// The backend (`on_channel_update`) is the single site that computes and writes
// these rows.
// The frontend never computes a compatibility verdict and never writes here — it
// only renders the snapshotted rows and offers the manual-accept RPC elsewhere.
// It does decide, from each channel's current update strategy, whether an open
// event is expected (the strategy keeps the bundle off the older store builds)
// rather than a problem: that answer follows the live channel settings.

import type { useConsole } from '~/services/console'
import type { Database } from '~/types/database.types'
import { isBreakingChangeGatedByChannelStrategy } from '../../backend/functions/_backend/utils/bundle_compatibility_recovery'

type GeneratedCompatibilityEventRow = Database['public']['Tables']['compatibility_events']['Row']

/**
 * Generated row with `offenders` narrowed from `Json` to `string[]`: the backend
 * handler (`on_channel_update`) is the sole writer and always persists the
 * offending package names as a string array.
 */
export type CompatibilityEventRow = Omit<GeneratedCompatibilityEventRow, 'offenders'> & {
  offenders: string[]
}

const PLATFORM_LABELS: Record<string, string> = {
  ios: 'iOS',
  android: 'Android',
  electron: 'Electron',
}

/**
 * Human-friendly platform name. Falls back to the raw value for any future
 * platform the table may carry that this map does not yet know about.
 */
export function platformLabel(platform: string): string {
  return PLATFORM_LABELS[platform] ?? platform
}

/**
 * True once the event has been resolved (auto-compatible revert or a manual
 * accept). The banner counts only unresolved events.
 */
export function isResolved(row: Pick<CompatibilityEventRow, 'resolved_at'>): boolean {
  return row.resolved_at != null
}

// History links need every surviving ID. Only the checksum tip needs packages,
// and only for an open pair. Strategy gates are still loading in parallel.
export function compatibilityVersionLookup(events: readonly CompatibilityEventRow[]) {
  const ids = new Set<number>()
  let includePackages = false
  for (const event of events) {
    const { current_version_id: current, previous_version_id: previous } = event
    if (current != null)
      ids.add(current)
    if (previous != null)
      ids.add(previous)
    if (current != null && previous != null && !isResolved(event))
      includePackages = true
  }
  return { versionIds: [...ids], includePackages }
}

type StrategyGateEvent = Pick<CompatibilityEventRow, 'id' | 'channel_id' | 'current_version_id' | 'current_version_name' | 'previous_version_name' | 'resolved_at'>

/**
 * Does the channel's current update strategy keep this event's bundle away from
 * store builds made for its previous bundle? Then the native change is expected,
 * not a problem. Same rule as the incompatible-bundle email and the channel
 * change dialog. Fails closed: an unknown strategy or minimum is not gated.
 */
export function isEventGatedByChannelStrategy(
  event: Pick<CompatibilityEventRow, 'current_version_name' | 'previous_version_name'>,
  strategy: string | null | undefined,
  minUpdateVersion: string | null | undefined,
): boolean {
  return isBreakingChangeGatedByChannelStrategy({
    strategy,
    versionOldName: event.previous_version_name,
    versionNewName: event.current_version_name,
    minUpdateVersion,
  })
}

/** Channel strategies and bundle minimums the expected-event check reads. */
export interface StrategyGateContext {
  strategyByChannel: ReadonlyMap<number, string | null>
  minUpdateVersionByBundle: ReadonlyMap<number, string | null>
}

/** Ids of the open events the channel's current strategy makes expected. */
export function expectedEventIds(events: readonly StrategyGateEvent[], context: StrategyGateContext): Set<number> {
  const ids = new Set<number>()
  for (const event of events) {
    if (isResolved(event) || event.channel_id === null)
      continue
    const strategy = context.strategyByChannel.get(event.channel_id)
    const minUpdateVersion = event.current_version_id === null ? null : context.minUpdateVersionByBundle.get(event.current_version_id)
    if (isEventGatedByChannelStrategy(event, strategy, minUpdateVersion))
      ids.add(event.id)
  }
  return ids
}

/**
 * Read the channel strategies and bundle minimums for these events. Throws on a
 * read error: callers keep every event a problem rather than hide one.
 */
export async function loadStrategyGateContext(
  client: ReturnType<typeof useConsole>,
  appId: string,
  events: readonly StrategyGateEvent[],
): Promise<StrategyGateContext> {
  const open = events.filter(event => !isResolved(event))
  const channelIds = [...new Set(open.map(event => event.channel_id).filter((value): value is number => value !== null))]
  const bundleIds = [...new Set(open.map(event => event.current_version_id).filter((value): value is number => value !== null))]
  const [channels, bundles] = await Promise.all([
    channelIds.length
      ? client.from('channels').select('id, disable_auto_update').eq('app_id', appId).in('id', channelIds)
      : Promise.resolve({ data: [] as { id: number, disable_auto_update: string | null }[], error: null }),
    bundleIds.length
      ? client.from('app_versions').select('id, min_update_version').eq('app_id', appId).in('id', bundleIds)
      : Promise.resolve({ data: [] as { id: number, min_update_version: string | null }[], error: null }),
  ])
  if (channels.error)
    throw channels.error
  if (bundles.error)
    throw bundles.error
  return {
    strategyByChannel: new Map((channels.data ?? []).map(channel => [channel.id, channel.disable_auto_update])),
    minUpdateVersionByBundle: new Map((bundles.data ?? []).map(bundle => [bundle.id, bundle.min_update_version])),
  }
}

/**
 * Describe how (and why) an event was resolved, for the history row.
 *
 * - `auto_compatible`: the default became compatible again on its own. The
 *   generated note already reads as a full sentence, so it is surfaced verbatim.
 * - `accepted`: a human acknowledged an intended native release. Rendered as
 *   `Accepted by <user> — <note>` (the user label is resolved by the caller from
 *   `resolved_by`; pass it in, or omit for a generic "a team member").
 *
 * Returns `null` for an unresolved event (nothing to describe yet).
 */
export function reasonLabel(
  row: Pick<CompatibilityEventRow, 'resolved_at' | 'resolution_kind' | 'resolution_note'>,
  acceptedByLabel?: string | null,
): string | null {
  if (!isResolved(row))
    return null

  const note = row.resolution_note?.trim() ?? ''

  if (row.resolution_kind === 'auto_compatible')
    return note.length > 0 ? note : 'Resolved automatically — the default became compatible again.'

  if (row.resolution_kind === 'accepted') {
    const who = acceptedByLabel?.trim() || 'a team member'
    return note.length > 0 ? `Accepted by ${who} — ${note}` : `Accepted by ${who}`
  }

  // Resolved with an unexpected kind: surface the note if present.
  return note.length > 0 ? note : null
}

/**
 * Link to the existing bundle dependency-diff view for this event, comparing the
 * current default bundle against the previous one:
 * `/app/:app/bundle/:current/dependencies?compare=:previous`.
 *
 * Returns `null` when either bundle id has been purged (the diff page needs both
 * concrete ids to render a comparison).
 */
export function dependencyDiffPath(
  appId: string,
  row: Pick<CompatibilityEventRow, 'current_version_id' | 'previous_version_id'>,
): string | null {
  if (row.current_version_id == null || row.previous_version_id == null)
    return null

  return `/app/${encodeURIComponent(appId)}/bundle/${row.current_version_id}/dependencies?compare=${row.previous_version_id}`
}

/**
 * Minimal fields the occurrence grouping needs, kept narrow so lightweight
 * callers like the banner can pass a reduced row selection.
 */
type GroupableEvent = Pick<
  CompatibilityEventRow,
  'id' | 'platform' | 'channel_id' | 'current_version_id' | 'previous_version_id' | 'source' | 'change_occurred_at' | 'created_at' | 'resolved_at'
>

export interface CompatibilityEventGroup<T extends GroupableEvent = CompatibilityEventRow> {
  key: string
  events: T[]
  platforms: string[]
  unresolvedEvents: T[]
  representative: T
  resolved: boolean
}

// One channel change produces one row per platform. Those rows share
// change_occurred_at exactly (live rows, set from the channel's updated_at) or
// within a couple of seconds (historical rows backfilled from per-platform
// created_at), while a genuine re-occurrence of the same transition is far
// apart in time. Group by the transition, then split into occurrences by that
// small time gap — one change is one group regardless of data vintage.
const OCCURRENCE_GAP_MS = 5000

function buildEventGroup<T extends GroupableEvent>(members: T[]): CompatibilityEventGroup<T> {
  const sorted = [...members].sort((a, b) => a.platform.localeCompare(b.platform))
  const unresolvedEvents = sorted.filter(event => !isResolved(event))
  return {
    key: String(sorted[0].id),
    events: sorted,
    platforms: sorted.map(event => event.platform),
    unresolvedEvents,
    representative: sorted[0],
    resolved: unresolvedEvents.length === 0,
  }
}

function transitionKey(event: GroupableEvent) {
  return `${event.channel_id}|${event.current_version_id}|${event.previous_version_id}|${event.source}`
}

/**
 * Identity of one occurrence: its channel transition and the earliest
 * change_occurred_at of its rows ("transition@ms"). It does not list row ids,
 * so it stays the same when another platform row joins or some rows resolve.
 */
export function occurrenceId(group: Pick<CompatibilityEventGroup<GroupableEvent>, 'events'>) {
  const first = group.events.reduce((min, event) => Math.min(min, Date.parse(event.change_occurred_at)), Number.POSITIVE_INFINITY)
  return `${transitionKey(group.events[0])}@${first}`
}

/**
 * Two occurrence ids name the same occurrence when they share the transition
 * and their times fall within the grouping gap (backfilled platform rows can
 * be a few seconds apart, so the earliest open row may shift).
 */
export function isSameOccurrence(a: string, b: string) {
  if (a === b)
    return true
  const splitA = a.lastIndexOf('@')
  const splitB = b.lastIndexOf('@')
  if (splitA < 0 || splitB < 0 || a.slice(0, splitA) !== b.slice(0, splitB))
    return false
  const timeA = Number(a.slice(splitA + 1))
  const timeB = Number(b.slice(splitB + 1))
  return Number.isFinite(timeA) && Number.isFinite(timeB) && Math.abs(timeA - timeB) <= OCCURRENCE_GAP_MS
}

function groupByTransition<T extends GroupableEvent>(events: readonly T[]) {
  const byTransition = new Map<string, Array<{ event: T, occurredAtMs: number }>>()
  for (const event of events) {
    const key = transitionKey(event)
    const entry = { event, occurredAtMs: Date.parse(event.change_occurred_at) }
    const members = byTransition.get(key)
    if (members)
      members.push(entry)
    else
      byTransition.set(key, [entry])
  }
  return byTransition
}

/**
 * Group per-platform compatibility rows into one entry per channel change.
 * Shared by the history page and the dashboard banner so both count and render
 * occurrences identically.
 */
export function groupCompatibilityEvents<T extends GroupableEvent>(events: readonly T[]): CompatibilityEventGroup<T>[] {
  const byTransition = groupByTransition(events)
  const sortableGroups: Array<{ group: CompatibilityEventGroup<T>, createdAtMs: number }> = []
  for (const members of byTransition.values()) {
    // Oldest-first so each occurrence is detected by its gap from the cluster start.
    if (members.length > 1)
      members.sort((a, b) => a.occurredAtMs - b.occurredAtMs)
    let cluster: T[] = []
    let clusterStart = 0
    for (const { event, occurredAtMs } of members) {
      if (cluster.length === 0) {
        cluster = [event]
        clusterStart = occurredAtMs
      }
      else if (occurredAtMs - clusterStart <= OCCURRENCE_GAP_MS) {
        cluster.push(event)
      }
      else {
        const group = buildEventGroup(cluster)
        sortableGroups.push({ group, createdAtMs: Date.parse(group.representative.created_at) })
        cluster = [event]
        clusterStart = occurredAtMs
      }
    }
    if (cluster.length > 0) {
      const group = buildEventGroup(cluster)
      sortableGroups.push({ group, createdAtMs: Date.parse(group.representative.created_at) })
    }
  }

  // Newest occurrence first (matches the Date column ordering).
  sortableGroups.sort((a, b) => b.createdAtMs - a.createdAtMs)
  return sortableGroups.map(entry => entry.group)
}

const pendingOccurrences = new WeakMap<ReturnType<typeof useConsole>, Map<string, ReturnType<typeof fetchProblemOccurrences>>>()

// Only overlap the banner and live dashboard reads. A later refresh must
// observe newly resolved events, even when it follows immediately.
export function loadProblemOccurrences(client: ReturnType<typeof useConsole>, appId: string, authGeneration: number) {
  let pending = pendingOccurrences.get(client)
  if (!pending) {
    pending = new Map()
    pendingOccurrences.set(client, pending)
  }
  const key = `${authGeneration}:${appId}`
  const existing = pending.get(key)
  if (existing)
    return existing

  const request = fetchProblemOccurrences(client, appId).finally(() => pending.delete(key))
  pending.set(key, request)
  return request
}

/**
 * Open occurrences that are real problems (the channel's current strategy does
 * not make them expected), grouped like the Compatibility tab. Shared by the
 * dashboard banner and the live release dashboard so their counts match it.
 * Throws only when the events themselves cannot be read; if the channel
 * settings cannot be read, every open event counts.
 */
async function fetchProblemOccurrences(client: ReturnType<typeof useConsole>, appId: string) {
  const { data, error } = await client
    .from('compatibility_events')
    .select('id, platform, channel_id, current_version_id, current_version_name, previous_version_id, previous_version_name, source, change_occurred_at, created_at, resolved_at')
    .eq('app_id', appId)
    .is('resolved_at', null)
  if (error)
    throw error
  const events = data ?? []
  let expected = new Set<number>()
  try {
    expected = expectedEventIds(events, await loadStrategyGateContext(client, appId, events))
  }
  catch (lookupError) {
    // Never hide a known problem because the channel settings could not be
    // read: count every open event.
    console.error('[compatibility] Cannot read channel strategies, counting every open event', lookupError)
  }
  return groupCompatibilityEvents(events.filter(event => !expected.has(event.id)))
}

export interface OrgCompatibilityAlert {
  appId: string
  count: number
  latestAt: string
  /** occurrenceId() of each open problem occurrence, so a cleared alert can tell new ones apart. */
  occurrenceIds: string[]
}

const ORG_COMPATIBILITY_PAGE_SIZE = 200
const ORG_COMPATIBILITY_MAX_PAGES = 25

interface PendingOrgClientState {
  pending: Map<string, Promise<OrgCompatibilityAlert[]>>
  generation: number
  epoch: number
}

const pendingOrgStates = new WeakMap<ReturnType<typeof useConsole>, PendingOrgClientState>()
let orgCacheEpoch = 0

/**
 * Drop all in-flight org compatibility alert lookups across all clients (for
 * example on logout or account switch) so a new sign-in never shares a pending
 * request started under the previous session and any superseded result is
 * discarded.
 */
export function clearOrgProblemOccurrencesCache() {
  orgCacheEpoch += 1
}

function getPendingOrgClientState(client: ReturnType<typeof useConsole>): PendingOrgClientState {
  let state = pendingOrgStates.get(client)
  if (!state) {
    const nextState: PendingOrgClientState = {
      pending: new Map(),
      generation: 0,
      epoch: orgCacheEpoch,
    }
    pendingOrgStates.set(client, nextState)
    if (typeof client.auth?.onAuthStateChange === 'function') {
      let userId: string | undefined
      client.auth.onAuthStateChange((event, session) => {
        const previousId = userId
        userId = session?.user?.id
        // Password changes also emit SIGNED_IN for the current account.
        if (event === 'SIGNED_OUT' || (event === 'SIGNED_IN' && (!userId || userId !== previousId))) {
          nextState.generation += 1
          nextState.pending.clear()
        }
      })
    }
    state = nextState
  }
  else if (state.epoch !== orgCacheEpoch) {
    state.pending.clear()
    state.generation += 1
    state.epoch = orgCacheEpoch
  }
  return state
}

function compareAppIds(a: string, b: string) {
  if (a === b)
    return 0
  return a < b ? -1 : 1
}

/**
 * Bounded org-wide lookup of unresolved compatibility problem counts grouped by
 * app. Paginates by primary key (`id` desc) while caching channel/bundle
 * strategy metadata across pages so expected (strategy-gated) events do not
 * truncate older genuine problems. Runs 1 query when no open events exist and
 * 3 queries total for the common case (< 200 open rows).
 *
 * Only overlaps concurrent in-flight lookups for the same client and set of app
 * ids (order- and duplicate-insensitive). A later refresh always fetches fresh
 * data so newly resolved events or rollbacks are observed immediately.
 */
export function loadOrgProblemOccurrences(
  client: ReturnType<typeof useConsole>,
  appIds: readonly string[],
): Promise<OrgCompatibilityAlert[]> {
  const uniqueAppIds = [...new Set(appIds.filter(Boolean))]
  if (uniqueAppIds.length === 0)
    return Promise.resolve([])

  const state = getPendingOrgClientState(client)
  const key = [...uniqueAppIds].sort(compareAppIds).join('\0')
  const existing = state.pending.get(key)
  if (existing)
    return existing

  const startGeneration = state.generation
  const startEpoch = orgCacheEpoch
  const isSuperseded = () => state.generation !== startGeneration || orgCacheEpoch !== startEpoch

  const request = fetchOrgProblemOccurrences(client, uniqueAppIds, isSuperseded)
    .then(alerts => (isSuperseded() ? [] : alerts))
    .catch((error) => {
      if (isSuperseded())
        return []
      throw error
    })
    .finally(() => {
      if (state.pending.get(key) === request)
        state.pending.delete(key)
    })
  state.pending.set(key, request)
  return request
}

type OrgEvent = GroupableEvent & StrategyGateEvent & { app_id: string | null }
type OrgEventsByApp = Map<string, OrgEvent[]>

function orgEventsPage(client: ReturnType<typeof useConsole>, appIds: readonly string[], cursorId: number | null) {
  let query = client
    .from('compatibility_events')
    .select('id, app_id, platform, channel_id, current_version_id, current_version_name, previous_version_id, previous_version_name, source, change_occurred_at, created_at, resolved_at')
    .in('app_id', appIds)
    .is('resolved_at', null)
    .order('id', { ascending: false })
    .limit(ORG_COMPATIBILITY_PAGE_SIZE)
  if (cursorId !== null)
    query = query.lt('id', cursorId)
  return query
}

function createOrgStrategyCache() {
  const strategyByChannel = new Map<number, string | null>()
  const minUpdateVersionByBundle = new Map<number, string | null>()
  const loadedChannelIds = new Set<number>()
  const loadedBundleIds = new Set<number>()
  return { strategyByChannel, minUpdateVersionByBundle, loadedChannelIds, loadedBundleIds }
}

async function expectedOrgPageIds(
  client: ReturnType<typeof useConsole>,
  events: readonly StrategyGateEvent[],
  cache: ReturnType<typeof createOrgStrategyCache>,
  isSuperseded: () => boolean,
): Promise<Set<number>> {
  const { strategyByChannel, minUpdateVersionByBundle, loadedChannelIds, loadedBundleIds } = cache
  const missingChannelIds = [...new Set(
    events
      .map(event => event.channel_id)
      .filter((value): value is number => value !== null && !loadedChannelIds.has(value)),
  )]
  const missingBundleIds = [...new Set(
    events
      .map(event => event.current_version_id)
      .filter((value): value is number => value !== null && !loadedBundleIds.has(value)),
  )]

  if (!missingChannelIds.length && !missingBundleIds.length)
    return expectedEventIds(events, cache)

  try {
    const [channels, bundles] = await Promise.all([
      missingChannelIds.length
        ? client.from('channels').select('id, disable_auto_update').in('id', missingChannelIds)
        : Promise.resolve({ data: [] as { id: number, disable_auto_update: string | null }[], error: null }),
      missingBundleIds.length
        ? client.from('app_versions').select('id, min_update_version').in('id', missingBundleIds)
        : Promise.resolve({ data: [] as { id: number, min_update_version: string | null }[], error: null }),
    ])
    if (isSuperseded())
      return new Set()
    if (channels.error)
      throw channels.error
    if (bundles.error)
      throw bundles.error
    for (const id of missingChannelIds)
      loadedChannelIds.add(id)
    for (const id of missingBundleIds)
      loadedBundleIds.add(id)
    for (const channel of channels.data ?? [])
      strategyByChannel.set(channel.id, channel.disable_auto_update)
    for (const bundle of bundles.data ?? [])
      minUpdateVersionByBundle.set(bundle.id, bundle.min_update_version)
  }
  catch (lookupError) {
    if (!isSuperseded())
      console.error('[compatibility] Cannot read org channel strategies, counting every open event on page', lookupError)
    return new Set()
  }
  return expectedEventIds(events, cache)
}

function collectOrgProblems(byApp: OrgEventsByApp, events: readonly OrgEvent[], expected: ReadonlySet<number>) {
  for (const event of events) {
    if (expected.has(event.id) || !event.app_id)
      continue
    const list = byApp.get(event.app_id)
    if (list)
      list.push(event)
    else
      byApp.set(event.app_id, [event])
  }
}

function buildOrgAlerts(byApp: OrgEventsByApp): OrgCompatibilityAlert[] {
  const sortableAlerts: Array<{ alert: OrgCompatibilityAlert, latestAtMs: number }> = []
  for (const [appId, appEvents] of byApp.entries()) {
    const groups = groupCompatibilityEvents(appEvents)
    if (groups.length > 0) {
      const latestAt = groups[0].representative.created_at
      sortableAlerts.push({
        alert: {
          appId,
          count: groups.length,
          latestAt,
          occurrenceIds: groups.map(occurrenceId),
        },
        latestAtMs: Date.parse(latestAt),
      })
    }
  }
  sortableAlerts.sort((a, b) => b.latestAtMs - a.latestAtMs)
  return sortableAlerts.map(entry => entry.alert)
}

function nextOrgCursor(events: readonly OrgEvent[], cursorId: number | null) {
  if (events.length < ORG_COMPATIBILITY_PAGE_SIZE)
    return null
  const nextCursor = events.at(-1)?.id
  if (nextCursor === undefined)
    return null
  if (cursorId !== null && nextCursor >= cursorId)
    return null
  return nextCursor
}

async function fetchOrgProblemOccurrences(
  client: ReturnType<typeof useConsole>,
  uniqueAppIds: readonly string[],
  isSuperseded: () => boolean,
): Promise<OrgCompatibilityAlert[]> {
  const cache = createOrgStrategyCache()
  const byApp: OrgEventsByApp = new Map()
  let cursorId: number | null = null

  for (let pageIndex = 0; pageIndex < ORG_COMPATIBILITY_MAX_PAGES; pageIndex++) {
    if (isSuperseded())
      return []

    const { data, error } = await orgEventsPage(client, uniqueAppIds, cursorId)
    if (isSuperseded())
      return []
    if (error)
      throw error

    const events = data ?? []
    if (events.length === 0)
      break

    const expected = await expectedOrgPageIds(client, events, cache, isSuperseded)
    if (isSuperseded())
      return []
    collectOrgProblems(byApp, events, expected)

    cursorId = nextOrgCursor(events, cursorId)
    if (cursorId === null)
      break
  }

  if (isSuperseded())
    return []

  return buildOrgAlerts(byApp)
}
