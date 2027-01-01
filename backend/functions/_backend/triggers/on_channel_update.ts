import type { Context } from 'hono'
import type { NativePackage } from '../utils/bundle_compatibility.ts'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import type { PgClient } from '../utils/pg.ts'
import type { Database } from '../utils/supabase.types.ts'
import type {
  CompatibilityBundle,
  CompatibilityEventInsert,
  CompatibilityPlatform,
  CurrentDefaultForPlatform,
  PreviousDefault,
  UnresolvedCompatibilityEvent,
} from './compatibility_events.ts'
import { Hono } from 'hono/tiny'
import { BRES, middlewareAPISecret, simpleError, triggerValidator } from '../utils/hono.ts'
import { cloudlog, cloudlogErr } from '../utils/logging.ts'
import { closeClient, getPgClient } from '../utils/pg.ts'
import { purgeUpdatesCache } from '../utils/purgeUpdatesCache.ts'
import { retryWithBackoff } from '../utils/retry.ts'
import { backgroundTask } from '../utils/utils.ts'
import {
  COMPATIBILITY_PLATFORMS,
  decideAutoResolves,
  decideCompatibilityEvents,
} from './compatibility_events.ts'
import {
  autoResolveCompatibilityEventsBatch,
  demoteCompetingPublicChannels,
  getCompatibilityBundlesByIds,
  listAppPublicAndTargetChannels,
  listUnresolvedCompatibilityEventsForApp,
  listUnresolvedCompatibilityEventsForChannel,
  upsertCompatibilityEventsBatch,
} from './queries.generated.ts'

export const app = new Hono<MiddlewareKeyVariables>()

const UPDATE_RETRY_ATTEMPTS = 3
const UPDATE_RETRY_DELAY_MS = 300
// Upper bound on unresolved events scanned per auto-resolve pass: bounds the
// in-memory result set and the batch UPDATE size for busy apps. Far above any
// realistic count of distinct unresolved (version × platform) events; anything
// beyond is revisited on the next channel update.
const COMPATIBILITY_AUTO_RESOLVE_SCAN_LIMIT = 200
type ChannelRow = Database['public']['Tables']['channels']['Row']
type ChannelPlatformScope = 'ios' | 'android' | 'electron'
type PreviousDefaultChannelMap = Partial<Record<CompatibilityPlatform, { id: number, version: number | null } | null>>

async function updateChannelsWithRetry(
  c: Context<MiddlewareKeyVariables>,
  operation: () => Promise<unknown>,
  context: Record<string, unknown>,
) {
  const { lastError } = await retryWithBackoff(operation, {
    attempts: UPDATE_RETRY_ATTEMPTS,
    baseDelayMs: UPDATE_RETRY_DELAY_MS,
  })
  if (lastError) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'on_channel_update failed after retries',
      error: lastError,
      ...context,
    })
  }
}

/**
 * Load the current channel and every currently-public channel for the app in a
 * single query, determine on which requested platforms this channel is the
 * current public winner, capture the prior default per platform BEFORE demotion
 * (Case A baseline), and demote competing public channels in a single UPDATE.
 */
async function reconcilePublicChannelDefaults(
  c: Context<MiddlewareKeyVariables>,
  pg: PgClient,
  record: Pick<ChannelRow, 'id' | 'app_id' | 'public' | 'ios' | 'android' | 'electron'>,
  activeScopes: readonly ChannelPlatformScope[],
): Promise<PreviousDefaultChannelMap> {
  const previousDefaultChannelByPlatform: PreviousDefaultChannelMap = {}
  const recordId = Number(record.id)

  let rows: listAppPublicAndTargetChannels.Row[]
  try {
    rows = await listAppPublicAndTargetChannels.run(pg, {
      appId: record.app_id,
      channelId: recordId,
    })
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Failed to reload current channel state',
      error,
      app_id: record.app_id,
      channelId: record.id,
    })
    return previousDefaultChannelByPlatform
  }

  const currentRecord = rows.find(row => Number(row.id) === recordId)
  if (!currentRecord?.public)
    return previousDefaultChannelByPlatform

  const demoteScopes: Record<ChannelPlatformScope, boolean> = {
    ios: false,
    android: false,
    electron: false,
  }
  let hasCompetingPublicChannel = false

  for (const scope of activeScopes) {
    if (!currentRecord[scope])
      continue

    // Rows are ordered by updated_at DESC, created_at DESC, id DESC in SQL,
    // so the first public row for `scope` is the current public winner and the
    // first other public row for `scope` is the prior default being demoted.
    const winner = rows.find(row => row.public && row[scope])
    if (!winner || Number(winner.id) !== recordId)
      continue

    const previousDefault = rows.find(row => row.public && row[scope] && Number(row.id) !== recordId)
    previousDefaultChannelByPlatform[scope] = previousDefault
      ? { id: Number(previousDefault.id), version: previousDefault.version === null ? null : Number(previousDefault.version) }
      : null

    if (previousDefault) {
      demoteScopes[scope] = true
      hasCompetingPublicChannel = true
    }
  }

  if (hasCompetingPublicChannel) {
    await updateChannelsWithRetry(
      c,
      async () => await demoteCompetingPublicChannels.run(pg, {
        appId: currentRecord.app_id,
        channelId: recordId,
        demoteIos: demoteScopes.ios,
        demoteAndroid: demoteScopes.android,
        demoteElectron: demoteScopes.electron,
      }),
      {
        app_id: currentRecord.app_id,
        record_id: record.id,
        scopes: activeScopes.filter(scope => demoteScopes[scope]),
      },
    )
  }

  return previousDefaultChannelByPlatform
}

/**
 * Batch-load bundle compatibility metadata (`native_packages` + name) for all
 * uncached version ids in one query. Missing / hard-deleted ids are cached as
 * `null` so they are never re-queried in this pass. We do NOT filter on
 * `deleted`: a soft-deleted baseline is still a valid installed-on-device
 * baseline as long as its metadata survives.
 */
async function loadCompatibilityBundlesByIds(
  c: Context<MiddlewareKeyVariables>,
  pg: PgClient,
  versionIds: Iterable<number | null | undefined>,
  cache: Map<number, CompatibilityBundle | null>,
): Promise<void> {
  const missingIds: number[] = []
  const queued = new Set<number>()
  for (const rawId of versionIds) {
    if (rawId == null)
      continue
    const id = Number(rawId)
    if (!Number.isFinite(id) || cache.has(id) || queued.has(id))
      continue
    queued.add(id)
    missingIds.push(id)
  }
  if (missingIds.length === 0)
    return

  for (const id of missingIds)
    cache.set(id, null)

  try {
    const rows = await getCompatibilityBundlesByIds.run(pg, { versionIds: missingIds })
    for (const row of rows) {
      const id = Number(row.id)
      cache.set(id, {
        id,
        name: row.name,
        nativePackages: sanitizeNativePackages(row.native_packages),
      })
    }
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Failed to load bundles for compatibility event',
      error,
      versionIds: missingIds,
    })
  }
}

/**
 * Keep only entries that satisfy the CLI's `nativePackageSchema` shape — a
 * non-empty string `name` AND `version`. Malformed entries are dropped rather
 * than fed into `comparePackages`. When nothing usable survives we return null so
 * the decision layer treats the bundle as "cannot compute" (an exclusion) instead
 * of comparing against garbage.
 */
function sanitizeNativePackages(raw: unknown): NativePackage[] | null {
  if (!Array.isArray(raw))
    return null

  const usable = raw.filter((pkg): pkg is NativePackage =>
    Boolean(pkg)
    && typeof (pkg as NativePackage).name === 'string'
    && (pkg as NativePackage).name.length > 0
    && typeof (pkg as NativePackage).version === 'string'
    && (pkg as NativePackage).version.length > 0,
  )

  return usable.length > 0 ? usable : null
}

function mapUnresolvedRows(
  rows: readonly {
    id: bigint | number | string
    platform: string
    channel_id: bigint | number | string | null
    previous_version_id: bigint | number | string | null
    previous_version_name: string
    current_version_id: bigint | number | string | null
  }[],
): UnresolvedCompatibilityEvent[] {
  return rows.map(row => ({
    ...row,
    id: Number(row.id),
    channel_id: row.channel_id === null ? null : Number(row.channel_id),
    previous_version_id: row.previous_version_id === null ? null : Number(row.previous_version_id),
    current_version_id: row.current_version_id === null ? null : Number(row.current_version_id),
  })) as UnresolvedCompatibilityEvent[]
}

/**
 * Compute and persist `compatibility_events` for one channel update, then
 * auto-resolve any unresolved events that are now OTA-compatible with the
 * updated default. Fully guarded: any failure here is logged and swallowed so
 * it can never break the channel winner reconciliation that already ran.
 * `previousDefaultChannelByPlatform` carries the Case A baseline channel
 * captured before demotion.
 */
async function persistCompatibilityEvents(
  c: Context<MiddlewareKeyVariables>,
  record: ChannelRow,
  oldRecord: ChannelRow | undefined,
  previousDefaultChannelByPlatform: PreviousDefaultChannelMap,
): Promise<void> {
  const activePlatforms = COMPATIBILITY_PLATFORMS.filter(platform => Boolean(record.public && record[platform]))
  // Neither event emission nor auto-resolve can act if this channel is not a
  // current public default on any platform or has no assigned bundle version.
  if (activePlatforms.length === 0 || record.version == null)
    return

  let pg: PgClient | undefined
  try {
    const db = await getPgClient(c)
    pg = db

    // Load unresolved events for the app once: reused for both revert detection
    // (filtered to this channel) and auto-resolve.
    let appUnresolved: UnresolvedCompatibilityEvent[] | null = null
    try {
      const rows = await listUnresolvedCompatibilityEventsForApp.run(db, {
        appId: record.app_id,
        scanLimit: COMPATIBILITY_AUTO_RESOLVE_SCAN_LIMIT,
      })
      appUnresolved = mapUnresolvedRows(rows)
    }
    catch (error) {
      cloudlogErr({
        requestId: c.get('requestId'),
        message: 'Failed to load unresolved compatibility events',
        error,
        app_id: record.app_id,
        channel_id: record.id,
      })
    }

    // Resolve a previous-default candidate per platform the channel is default on.
    // Switch-aware: a platform only contributes when the record is the CURRENT
    // public default for it, and we distinguish a same-channel version bump
    // (Case B) from a genuine default switch (Case A). A non-switch edit on an
    // already-public winner (name/flag toggle, or no version delta) emits nothing.
    const previousDefaultSpecs: {
      platform: CompatibilityPlatform
      source: PreviousDefault['source']
      versionId: number | null
    }[] = []
    for (const platform of activePlatforms) {
      const oldWasDefault = Boolean(oldRecord && oldRecord.public && oldRecord[platform])

      if (oldWasDefault) {
        // Case B — same-channel version change. Only fires on an actual version
        // delta; an identical version (pure name/flag edit) yields no event.
        if (oldRecord?.version != null && oldRecord.version !== record.version) {
          previousDefaultSpecs.push({
            platform,
            source: 'default_channel_version_changed',
            versionId: oldRecord.version,
          })
        }
      }
      else {
        // Case A — default-channel switch: record NEWLY became the public default
        // for this platform. The baseline is the channel this update demotes,
        // captured before the demotion update ran.
        const demotedChannel = previousDefaultChannelByPlatform[platform]
        if (demotedChannel) {
          previousDefaultSpecs.push({
            platform,
            source: 'default_channel_changed',
            versionId: demotedChannel.version,
          })
        }
      }
    }

    // Load the new default bundle, all distinct previous-default bundles, and
    // every unresolved event baseline bundle in ONE batched query.
    const bundlesById = new Map<number, CompatibilityBundle | null>()
    const versionIdsToLoad: (number | null | undefined)[] = [
      record.version,
      ...previousDefaultSpecs.map(spec => spec.versionId),
    ]
    if (appUnresolved) {
      for (const event of appUnresolved)
        versionIdsToLoad.push(event.previous_version_id)
    }
    await loadCompatibilityBundlesByIds(c, db, versionIdsToLoad, bundlesById)

    const currentBundle = bundlesById.get(Number(record.version)) ?? null
    const previousDefaults: PreviousDefault[] = previousDefaultSpecs.map(spec => ({
      platform: spec.platform,
      source: spec.source,
      bundle: spec.versionId == null ? null : (bundlesById.get(Number(spec.versionId)) ?? null),
    }))

    // Unresolved events for this channel, so the decision layer can recognize a
    // revert to a known baseline and skip raising a mirror event for it.
    const recordId = Number(record.id)
    let channelUnresolved: UnresolvedCompatibilityEvent[] = []
    if (appUnresolved) {
      channelUnresolved = appUnresolved.filter(event => event.channel_id === recordId)
      // Both queries use ORDER BY id DESC LIMIT 200. Only when the app-wide
      // scan saturated its cap AND included rows from other channels could an
      // older event for this channel fall outside `appUnresolved`.
      const appScanMayTruncateChannel = appUnresolved.length >= COMPATIBILITY_AUTO_RESOLVE_SCAN_LIMIT
        && channelUnresolved.length < appUnresolved.length
      if (appScanMayTruncateChannel && record.disable_auto_update_under_native && previousDefaults.length > 0) {
        try {
          const rows = await listUnresolvedCompatibilityEventsForChannel.run(db, {
            appId: record.app_id,
            channelId: recordId,
            scanLimit: COMPATIBILITY_AUTO_RESOLVE_SCAN_LIMIT,
          })
          channelUnresolved = mapUnresolvedRows(rows)
        }
        catch (channelUnresolvedError) {
          cloudlogErr({
            requestId: c.get('requestId'),
            message: 'Failed to load unresolved compatibility events for revert detection',
            error: channelUnresolvedError,
            app_id: record.app_id,
            channel_id: record.id,
          })
        }
      }
    }

    const events = decideCompatibilityEvents({
      newChannel: record,
      currentBundle,
      previousDefaults,
      changeOccurredAt: record.updated_at ?? new Date().toISOString(),
      unresolvedEvents: channelUnresolved,
    })

    if (events.length > 0) {
      await updateChannelsWithRetry(
        c,
        async () => await upsertCompatibilityEvents(db, events),
        {
          app_id: record.app_id,
          channel_id: record.id,
          platforms: events.map(event => event.platform),
          op: 'compatibility_event_upsert',
        },
      )
    }

    await autoResolveCompatibilityEvents(c, db, record, activePlatforms, currentBundle, appUnresolved, bundlesById)
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Failed to persist compatibility events',
      error,
      app_id: record.app_id,
      channel_id: record.id,
    })
  }
  finally {
    if (pg)
      closeClient(c, pg)
  }
}

function upsertCompatibilityEvents(pg: PgClient, events: readonly CompatibilityEventInsert[]) {
  const first = events[0]
  if (!first || first.channel_id == null || first.current_version_id == null)
    return Promise.resolve()

  return upsertCompatibilityEventsBatch.run(pg, {
    orgId: first.org_id,
    appId: first.app_id,
    channelId: first.channel_id,
    channelName: first.channel_name,
    currentVersionId: first.current_version_id,
    currentVersionName: first.current_version_name,
    changeOccurredAt: first.change_occurred_at,
    sources: events.map(event => event.source),
    platforms: events.map(event => event.platform),
    previousVersionIds: events.map(event => event.previous_version_id!),
    previousVersionNames: events.map(event => event.previous_version_name),
    offendersList: events.map(event => JSON.stringify(event.offenders)),
  })
}

/**
 * Auto-resolve unresolved events for this app whose platform's current default is
 * now OTA-compatible with the event's previous (baseline) bundle. Writes a
 * generated note and `resolution_kind = 'auto_compatible'` (`resolved_by = null`)
 * in a single batched UPDATE.
 */
async function autoResolveCompatibilityEvents(
  c: Context<MiddlewareKeyVariables>,
  pg: PgClient,
  record: ChannelRow,
  activePlatforms: readonly CompatibilityPlatform[],
  currentBundle: CompatibilityBundle | null,
  unresolved: readonly UnresolvedCompatibilityEvent[] | null,
  bundlesById: ReadonlyMap<number, CompatibilityBundle | null>,
): Promise<void> {
  if (!unresolved || unresolved.length === 0)
    return

  const currentDefaultByPlatform: CurrentDefaultForPlatform[] = activePlatforms.map(platform => ({
    platform,
    bundle: currentBundle,
  }))

  const resolves = decideAutoResolves(unresolved, currentDefaultByPlatform, bundlesById)
  if (resolves.length === 0)
    return

  // Sort by id ascending for deterministic row-lock ordering across concurrent triggers.
  const orderedResolves = [...resolves].sort((a, b) => a.id - b.id)
  const eventIds = orderedResolves.map(resolve => resolve.id)
  const notes = orderedResolves.map(resolve => resolve.note)

  await updateChannelsWithRetry(
    c,
    async () => await autoResolveCompatibilityEventsBatch.run(pg, {
      resolvedAt: new Date().toISOString(),
      eventIds,
      notes,
    }),
    { app_id: record.app_id, event_count: orderedResolves.length, op: 'compatibility_event_auto_resolve' },
  )
}

app.post('/', middlewareAPISecret, triggerValidator('channels', 'UPDATE'), async (c) => {
  const record = c.get('webhookBody') as Database['public']['Tables']['channels']['Row']
  cloudlog({ requestId: c.get('requestId'), message: 'record', record })

  if (!record.id) {
    cloudlog({ requestId: c.get('requestId'), message: 'No id' })
    throw simpleError('no_id', 'No id', { record })
  }
  if (!record.app_id) {
    cloudlog({ requestId: c.get('requestId'), message: 'No app id included the request' })
    throw simpleError('no_app_id', 'No app id included the request', { record })
  }

  const oldRecord = c.get('oldRecord') as ChannelRow | undefined
  const activeScopes = COMPATIBILITY_PLATFORMS.filter(scope => Boolean(record.public && record[scope]))

  // Capture the demoted prior default per platform (Case A baseline) BEFORE the
  // demotion update runs. After demotion it would no longer be `public = true`.
  let previousDefaultChannelByPlatform: PreviousDefaultChannelMap = {}
  if (activeScopes.length > 0) {
    const pg = await getPgClient(c)
    try {
      previousDefaultChannelByPlatform = await reconcilePublicChannelDefaults(c, pg, record, activeScopes)
    }
    finally {
      closeClient(c, pg)
    }
  }

  // Compatibility work can scan hundreds of rows; run after the demotion updates
  // so queue HTTP posts return before the 15s consumer abort.
  await backgroundTask(c, persistCompatibilityEvents(c, record, oldRecord, previousDefaultChannelByPlatform))
  await backgroundTask(c, purgeUpdatesCache(c, record.app_id))

  return c.json(BRES)
})
