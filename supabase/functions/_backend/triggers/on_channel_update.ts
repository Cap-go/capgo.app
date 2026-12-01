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
import { purgeUpdatesCache } from '../utils/purgeUpdatesCache.ts'
import { backgroundTask } from '../utils/utils.ts'
import { cloudlog, cloudlogErr } from '../utils/logging.ts'
import { closeClient, getPgClient, withPgTransaction } from '../utils/pg.ts'
import { queryJson, queryJsonOne } from '../utils/pg_rls.ts'
import { retryWithBackoff } from '../utils/retry.ts'
import {
  COMPATIBILITY_PLATFORMS,
  decideAutoResolves,
  decideCompatibilityEvents,
  findExposedBaselines,
} from './compatibility_events.ts'

export const app = new Hono<MiddlewareKeyVariables>()

const UPDATE_RETRY_ATTEMPTS = 3
const UPDATE_RETRY_DELAY_MS = 300
const COMPATIBILITY_DEDUP_CONFLICT = 'app_id, channel_id, platform, current_version_id, previous_version_id, change_occurred_at'
// Upper bound on unresolved events scanned per auto-resolve pass: bounds the
// in-memory result set and the per-row UPDATE blast radius for busy apps. Far
// above any realistic count of distinct unresolved (version × platform) events;
// anything beyond is revisited on the next channel update.
const COMPATIBILITY_AUTO_RESOLVE_SCAN_LIMIT = 200
type ChannelRow = Database['public']['Tables']['channels']['Row']
type ChannelPlatformScope = 'ios' | 'android' | 'electron'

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

async function getCurrentChannel(
  c: Context<MiddlewareKeyVariables>,
  pg: PgClient,
  channelId: number,
): Promise<Pick<ChannelRow, 'id' | 'app_id' | 'public' | 'ios' | 'android' | 'electron' | 'updated_at' | 'created_at'> | null> {
  try {
    return await queryJsonOne<Pick<ChannelRow, 'id' | 'app_id' | 'public' | 'ios' | 'android' | 'electron' | 'updated_at' | 'created_at'>>(
      pg,
      'SELECT id, app_id, public, ios, android, electron, updated_at, created_at FROM public.channels WHERE id = $1',
      [channelId],
    )
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Failed to reload current channel state',
      error,
      channelId,
    })
    return null
  }
}

async function getCurrentPublicWinner(
  c: Context<MiddlewareKeyVariables>,
  pg: PgClient,
  record: Pick<ChannelRow, 'id' | 'app_id'>,
  scope: ChannelPlatformScope,
) {
  const currentRecord = await getCurrentChannel(c, pg, record.id)
  if (!currentRecord?.public || !currentRecord[scope])
    return null

  let winner: { id: number } | null
  try {
    // scope is one of the fixed platform column names, never request input.
    winner = await queryJsonOne<{ id: number }>(
      pg,
      `SELECT id FROM public.channels
      WHERE app_id = $1 AND public = true AND ${scope} = true
      ORDER BY updated_at DESC, created_at DESC, id DESC
      LIMIT 1`,
      [currentRecord.app_id],
    )
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Failed to resolve current public channel winner',
      error,
      app_id: currentRecord.app_id,
      channelId: currentRecord.id,
      scope,
    })
    return null
  }

  return winner?.id === currentRecord.id ? currentRecord : null
}

/**
 * Load a bundle's compatibility metadata (`native_packages`, name and
 * `min_update_version`) by version
 * id. Returns null when the id is missing or the row cannot be loaded; the
 * decision layer treats a null/empty bundle as an exclusion. We do NOT filter on
 * `deleted`: a soft-deleted baseline is still a valid installed-on-device
 * baseline as long as its metadata survives.
 */
async function loadCompatibilityBundle(
  c: Context<MiddlewareKeyVariables>,
  pg: PgClient,
  versionId: number | null | undefined,
): Promise<CompatibilityBundle | null> {
  if (versionId == null)
    return null

  let data: { id: number, name: string, native_packages: unknown, min_update_version: string | null } | null
  try {
    data = await queryJsonOne<{ id: number, name: string, native_packages: unknown, min_update_version: string | null }>(
      pg,
      'SELECT id, name, native_packages, min_update_version FROM public.app_versions WHERE id = $1',
      [versionId],
    )
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Failed to load bundle for compatibility event',
      error,
      versionId,
    })
    return null
  }
  if (!data)
    return null

  return {
    id: data.id,
    name: data.name,
    nativePackages: sanitizeNativePackages(data.native_packages),
    minUpdateVersion: data.min_update_version,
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

/**
 * Find the channel this update is about to demote for a platform — a different
 * channel that is still public for that platform right now — and return its id +
 * version. Must be called BEFORE the demotion update runs. The decision layer
 * only consumes this as the Case A baseline when the record NEWLY became the
 * public default for the platform (a real switch); on a non-switch edit the value
 * is ignored, so the prior `updated_at`-ordered baseline can no longer misfire.
 * The ordering here is only a tiebreaker; in practice a single other channel is
 * public per platform.
 */
/** The public default a channel update demotes, with the strategy it used. */
interface DemotedDefaultChannel {
  id: number
  version: number | null
  disable_auto_update: ChannelRow['disable_auto_update']
}

async function getPreviousDefaultChannel(
  c: Context<MiddlewareKeyVariables>,
  pg: PgClient,
  appId: string,
  scope: ChannelPlatformScope,
  excludeChannelId: number,
): Promise<DemotedDefaultChannel | null> {
  try {
    return await queryJsonOne<DemotedDefaultChannel>(
      pg,
      `SELECT id, version, disable_auto_update FROM public.channels
      WHERE app_id = $1 AND public = true AND ${scope} = true AND id <> $2
      ORDER BY updated_at DESC, created_at DESC, id DESC
      LIMIT 1`,
      [appId, excludeChannelId],
    )
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Failed to resolve previous default channel for compatibility event',
      error,
      app_id: appId,
      scope,
    })
    return null
  }
}

/** Gated baselines read per page; pages continue until none are left. */
const GATED_BASELINE_PAGE_SIZE = 100
/** Safety stop for one recheck: far above any real app's distinct baselines. */
const GATED_BASELINE_MAX_PAGES = 50

interface GatedBaseline {
  platform: CompatibilityPlatform
  bundle: CompatibilityBundle
}

/**
 * Previous bundles of this app's `strategy_gated` events, newest first (one per
 * platform and bundle). A strategy kept the default bundle away from their
 * store builds, so a later change may expose them. App-wide, not per channel:
 * those store builds belong to default-channel users, whichever channel is
 * the default now (a default switch hands them over).
 */
async function loadGatedBaselines(
  c: Context<MiddlewareKeyVariables>,
  pg: PgClient,
  record: ChannelRow,
  platforms: readonly CompatibilityPlatform[],
): Promise<GatedBaseline[]> {
  type GatedBaselineRow = { platform: CompatibilityPlatform, last_id: number, previous_version_id: number, bundle_name: string | null, snapshot_name: string, bundle_native_packages: unknown, snapshot_native_packages: unknown, min_update_version: string | null }
  const baselines: GatedBaseline[] = []
  // Keyset pages over (platform, baseline) pairs, newest first: every gated
  // baseline is checked, without one unbounded read.
  let cursor: number | null = null
  for (let page = 0; page < GATED_BASELINE_MAX_PAGES; page++) {
    const pageCursor: number | null = cursor
    // The newest gated row of each pair carries a snapshot of the baseline
    // (name, native packages): a purged bundle is still checked, from it.
    // LEFT JOIN keeps every pair in the page, so a short page is the last.
    // Read in a transaction: this low-volume trigger must see gated rows a
    // concurrent pass just committed, never a Hyperdrive-cached page.
    const outcome: { result?: GatedBaselineRow[], lastError?: unknown } = await retryWithBackoff((): Promise<GatedBaselineRow[]> => withPgTransaction(pg, tx => queryJson<GatedBaselineRow>(
      tx,
      `SELECT gated.platform, gated.last_id, gated.previous_version_id,
        av.name AS bundle_name, ce.previous_version_name AS snapshot_name,
        av.native_packages AS bundle_native_packages, ce.previous_native_packages AS snapshot_native_packages,
        av.min_update_version
      FROM (
        SELECT platform, previous_version_id, max(id) AS last_id
        FROM public.compatibility_events
        WHERE app_id = $1 AND resolution_kind = 'strategy_gated' AND previous_version_id IS NOT NULL
          AND platform = ANY($2::text[])
        GROUP BY platform, previous_version_id
        HAVING $3::bigint IS NULL OR max(id) < $3::bigint
        ORDER BY max(id) DESC
        LIMIT $4
      ) gated
      JOIN public.compatibility_events ce ON ce.id = gated.last_id
      LEFT JOIN public.app_versions av ON av.id = gated.previous_version_id
      ORDER BY gated.last_id DESC`,
      [record.app_id, platforms, pageCursor, GATED_BASELINE_PAGE_SIZE],
    )), { attempts: UPDATE_RETRY_ATTEMPTS, baseDelayMs: UPDATE_RETRY_DELAY_MS })
    const rows = outcome.result
    // A page that cannot be read fails the whole recheck: a partial scan must
    // never pass for a complete one (a baseline on the missing page would
    // silently lose its warning).
    if (outcome.lastError || !rows)
      throw outcome.lastError ?? new Error('Failed to read gated compatibility baselines')
    for (const row of rows) {
      const nativePackages = sanitizeNativePackages(row.bundle_native_packages) ?? sanitizeNativePackages(row.snapshot_native_packages)
      if (!nativePackages)
        continue
      baselines.push({
        platform: row.platform,
        bundle: {
          id: row.previous_version_id,
          name: row.bundle_name ?? row.snapshot_name,
          nativePackages,
          minUpdateVersion: row.min_update_version,
        },
      })
    }
    if (rows.length < GATED_BASELINE_PAGE_SIZE)
      return baselines
    cursor = rows[rows.length - 1].last_id
  }
  cloudlogErr({ requestId: c.get('requestId'), message: 'Gated compatibility baselines exceed the recheck bound; older ones were skipped', app_id: record.app_id, channelId: record.id })
  return baselines
}

/**
 * Compute and persist `compatibility_events` for one channel update. Fully
 * guarded: any failure here is logged and swallowed so it can never break the
 * channel winner reconciliation that already ran. `previousDefaultChannelByPlatform`
 * carries the Case A baseline channel captured before demotion.
 */
async function persistCompatibilityEvents(
  c: Context<MiddlewareKeyVariables>,
  record: ChannelRow,
  oldRecord: ChannelRow | undefined,
  previousDefaultChannelByPlatform: Partial<Record<CompatibilityPlatform, DemotedDefaultChannel | null>>,
  /**
   * An edit of the current bundle itself (no channel change): its
   * `min_update_version` before the edit, to recheck the gated baselines it
   * may expose, and the edit's timestamp as the occurrence identity (the
   * channel row's `updated_at` did not move, and would collide with the
   * gated row of the original transition).
   */
  bundleEdit?: { previousMinUpdateVersion: string | null, occurredAt: string },
): Promise<void> {
  let pg: PgClient | undefined
  try {
    const db = await getPgClient(c)
    pg = db
    // The new default's current bundle (candidate shipped OTA).
    const currentBundle = await loadCompatibilityBundle(c, db, record.version)

    // Resolve a previous-default candidate per platform the channel is default on.
    // Switch-aware: a platform only contributes when the record is the CURRENT
    // public default for it, and we distinguish a same-channel version bump
    // (Case B) from a genuine default switch (Case A). A non-switch edit on an
    // already-public winner (name/flag toggle, or no version delta) emits nothing.
    const previousDefaults: PreviousDefault[] = []
    const changeOccurredAt = bundleEdit?.occurredAt ?? record.updated_at ?? new Date().toISOString()
    const defaultPlatforms = COMPATIBILITY_PLATFORMS.filter(platform => Boolean(record.public && record[platform]))
    const stillDefault = (platform: CompatibilityPlatform) => Boolean(oldRecord?.public && oldRecord[platform])
    const versionChanged = oldRecord?.version != null && oldRecord.version !== record.version
    const minUpdateChanged = bundleEdit !== undefined
    // Same bundle, but what it may reach changed: a new strategy, or a new
    // minimum update version on the bundle.
    const strategyChanged = !!oldRecord && oldRecord.version === record.version
      && (oldRecord.disable_auto_update !== record.disable_auto_update || minUpdateChanged)
    const sameChannelChange = (versionChanged || strategyChanged) && defaultPlatforms.some(stillDefault)
    const defaultSwitch = defaultPlatforms.some(platform => !stillDefault(platform) && previousDefaultChannelByPlatform[platform])

    // Load every bundle the comparisons below need up front, in parallel.
    const [previousBundle, gatedBaselines, demotedBundles] = await Promise.all([
      versionChanged && sameChannelChange ? loadCompatibilityBundle(c, db, oldRecord?.version) : null,
      // A failed baseline scan (after its retries) skips only the exposure
      // rechecks, never the direct events of this change: they are still
      // stored, and the failure is logged.
      sameChannelChange || defaultSwitch
        ? loadGatedBaselines(c, db, record, defaultPlatforms).catch((error: unknown) => {
            cloudlogErr({ requestId: c.get('requestId'), message: 'Gated compatibility baseline scan failed; exposure rechecks skipped for this change', error, app_id: record.app_id, channelId: record.id })
            return [] as GatedBaseline[]
          })
        : [],
      Promise.all(defaultPlatforms.map(async (platform) => {
        const demotedChannel = stillDefault(platform) ? null : previousDefaultChannelByPlatform[platform]
        return demotedChannel ? await loadCompatibilityBundle(c, db, demotedChannel.version) : undefined
      })),
    ])

    const gatedFor = (platform: CompatibilityPlatform) => gatedBaselines.filter(baseline => baseline.platform === platform).map(baseline => baseline.bundle)

    defaultPlatforms.forEach((platform, index) => {
      if (stillDefault(platform)) {
        // Case B — same-channel version change. Only fires on an actual version
        // delta; an identical version (pure name/flag edit) yields no event.
        if (versionChanged) {
          previousDefaults.push({ platform, source: 'default_channel_version_changed', bundle: previousBundle })
          // The previous bundle can hide a break the strategy kept off older
          // store builds: recheck those too, even when it raises its own.
        }
        // Same bundle, new update strategy: a break the old strategy kept off
        // older store builds may now reach them.
        else if (!strategyChanged) {
          return
        }
        for (const exposed of findExposedBaselines({
          newChannel: record,
          currentBundle,
          platform,
          candidates: gatedFor(platform),
          before: {
            strategy: oldRecord?.disable_auto_update ?? record.disable_auto_update,
            bundle: versionChanged
              ? previousBundle
              : currentBundle && minUpdateChanged ? { ...currentBundle, minUpdateVersion: bundleEdit.previousMinUpdateVersion } : currentBundle,
          },
          changeOccurredAt,
        })) {
          previousDefaults.push({ platform, source: 'default_channel_version_changed', bundle: exposed })
        }
        return
      }
      // Case A — default-channel switch: record NEWLY became the public default
      // for this platform. The baseline is the channel this update demotes,
      // captured before the demotion update ran.
      const demotedBundle = demotedBundles[index]
      const demotedChannel = previousDefaultChannelByPlatform[platform]
      if (demotedBundle === undefined || !demotedChannel)
        return
      previousDefaults.push({ platform, source: 'default_channel_changed', bundle: demotedBundle })
      // The demoted bundle can hide a break its channel's strategy kept off
      // older store builds: those users now follow this channel.
      for (const exposed of findExposedBaselines({
        newChannel: record,
        currentBundle,
        platform,
        candidates: gatedFor(platform),
        before: { strategy: demotedChannel.disable_auto_update, bundle: demotedBundle },
        changeOccurredAt,
      })) {
        previousDefaults.push({ platform, source: 'default_channel_changed', bundle: exposed })
      }
    })

    // Open and strategy-gated events for this channel. Both let the decision
    // layer recognize a revert to a known baseline and skip raising a mirror
    // event for it (a rollback after a gated change is just as safe). Only the
    // open ones dedupe new events: an exposed gated transition must be raised.
    let channelEvents: (UnresolvedCompatibilityEvent & { resolution_kind: string | null })[] | null = null
    try {
      channelEvents = await queryJson<UnresolvedCompatibilityEvent & { resolution_kind: string | null }>(
        db,
        `SELECT id, platform, channel_id, previous_version_id, previous_version_name, current_version_id, resolution_kind
        FROM public.compatibility_events
        WHERE app_id = $1 AND channel_id = $2 AND (resolved_at IS NULL OR resolution_kind = 'strategy_gated')
        ORDER BY id DESC
        LIMIT $3`,
        [record.app_id, record.id, COMPATIBILITY_AUTO_RESOLVE_SCAN_LIMIT],
      )
    }
    catch (channelEventsError) {
      cloudlogErr({
        requestId: c.get('requestId'),
        message: 'Failed to load compatibility events for revert detection',
        error: channelEventsError,
        app_id: record.app_id,
        channel_id: record.id,
      })
    }
    // Open transitions into the current bundle, read on their own: the revert
    // history above is bounded and can be filled by newer gated rows.
    let channelOpen: { platform: CompatibilityPlatform, previous_version_id: number | null }[] = []
    if (currentBundle) {
      try {
        channelOpen = await queryJson<{ platform: CompatibilityPlatform, previous_version_id: number | null }>(
          db,
          `SELECT DISTINCT platform, previous_version_id
          FROM public.compatibility_events
          WHERE app_id = $1 AND channel_id = $2 AND current_version_id = $3 AND resolved_at IS NULL`,
          [record.app_id, record.id, currentBundle.id],
        )
      }
      catch (openError) {
        cloudlogErr({ requestId: c.get('requestId'), message: 'Failed to load open compatibility events for dedup', error: openError, app_id: record.app_id, channel_id: record.id })
        throw openError
      }
    }

    const events = decideCompatibilityEvents({
      newChannel: record,
      currentBundle,
      previousDefaults,
      changeOccurredAt,
      unresolvedEvents: channelEvents ?? [],
    })
      // A strategy change rechecks a transition that may already be on file
      // (raised before, still unresolved): never raise it twice.
      .filter(event => event.strategy_gated || !channelOpen.some(open =>
        open.platform === event.platform
        && open.previous_version_id === event.previous_version_id,
      ))

    for (const event of events) {
      await updateChannelsWithRetry(
        c,
        async () => await upsertCompatibilityEvent(db, event),
        { app_id: event.app_id, channel_id: event.channel_id, platform: event.platform, op: 'compatibility_event_upsert' },
      )
    }

    await autoResolveCompatibilityEvents(c, db, record, currentBundle, previousDefaults)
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

function upsertCompatibilityEvent(pg: PgClient, event: CompatibilityEventInsert) {
  const params = [
    event.org_id,
    event.app_id,
    event.source,
    event.platform,
    event.channel_id,
    event.channel_name,
    event.current_version_id,
    event.current_version_name,
    event.previous_version_id,
    event.previous_version_name,
    JSON.stringify(event.offenders),
    event.change_occurred_at,
    JSON.stringify(event.previous_native_packages),
  ]
  // Expected change: stored already resolved, only kept as a baseline a later
  // change can recheck. A redelivery leaves the stored row untouched.
  const gatedOn = event.gated_on
  if (event.strategy_gated && gatedOn) {
    // The verdict rests on the channel's strategy and the bundle's minimum.
    // Lock both rows FOR SHARE and re-read them in the same transaction as the
    // insert: a concurrent strategy or minimum edit either committed first
    // (seen here: the event is stored open, so it still warns) or waits for
    // this commit, and its own trigger pass then finds this gated row.
    return withPgTransaction(pg, async (tx) => {
      const locked = await tx.query<{ disable_auto_update: ChannelRow['disable_auto_update'], min_update_version: string | null }>(
        `SELECT ch.disable_auto_update, av.min_update_version
        FROM public.channels ch, public.app_versions av
        WHERE ch.id = $1 AND av.id = $2
        FOR SHARE OF ch, av`,
        [event.channel_id, event.current_version_id],
      )
      const row = locked.rows[0]
      const stillGated = Boolean(row)
        && row.disable_auto_update === gatedOn.strategy
        && (gatedOn.strategy !== 'version_number' || (row.min_update_version ?? null) === gatedOn.minUpdateVersion)
      return tx.query(
        `INSERT INTO public.compatibility_events (
          org_id, app_id, source, platform, channel_id, channel_name, current_version_id, current_version_name,
          previous_version_id, previous_version_name, offenders, change_occurred_at, previous_native_packages,
          resolved_at, resolution_kind, resolution_note
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, $13::jsonb,
          CASE WHEN $15::boolean THEN now() END,
          CASE WHEN $15::boolean THEN 'strategy_gated' END,
          CASE WHEN $15::boolean THEN $14 END)
        ON CONFLICT (${COMPATIBILITY_DEDUP_CONFLICT}) DO NOTHING`,
        [...params, `Expected: the update strategy keeps ${event.current_version_name} away from store builds made for ${event.previous_version_name}.`, stillGated],
      )
    })
  }
  return pg.query(
    `INSERT INTO public.compatibility_events (
      org_id, app_id, source, platform, channel_id, channel_name, current_version_id, current_version_name,
      previous_version_id, previous_version_name, offenders, change_occurred_at, previous_native_packages
    )
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, $13::jsonb)
    ON CONFLICT (${COMPATIBILITY_DEDUP_CONFLICT}) DO UPDATE SET
      org_id = EXCLUDED.org_id,
      source = EXCLUDED.source,
      channel_name = EXCLUDED.channel_name,
      current_version_name = EXCLUDED.current_version_name,
      previous_version_name = EXCLUDED.previous_version_name,
      offenders = EXCLUDED.offenders,
      previous_native_packages = EXCLUDED.previous_native_packages`,
    params,
  )
}

/**
 * Auto-resolve unresolved events for this app whose platform's current default is
 * now OTA-compatible with the event's previous (baseline) bundle. Writes a
 * generated note and `resolution_kind = 'auto_compatible'` (`resolved_by = null`).
 */
async function autoResolveCompatibilityEvents(
  c: Context<MiddlewareKeyVariables>,
  pg: PgClient,
  record: ChannelRow,
  currentBundle: CompatibilityBundle | null,
  previousDefaults: readonly PreviousDefault[],
): Promise<void> {
  // Compute the current default bundle per platform FIRST. If the record is not a
  // current public default on any platform, nothing here can auto-resolve, so we
  // skip the unresolved-events SELECT entirely.
  const currentDefaultByPlatform: CurrentDefaultForPlatform[] = []
  for (const platform of COMPATIBILITY_PLATFORMS) {
    if (record.public && record[platform])
      currentDefaultByPlatform.push({ platform, bundle: currentBundle })
  }
  if (currentDefaultByPlatform.length === 0)
    return

  let unresolved: (UnresolvedCompatibilityEvent & { previous_native_packages: unknown })[]
  try {
    unresolved = await queryJson<UnresolvedCompatibilityEvent & { previous_native_packages: unknown }>(
      pg,
      `SELECT id, platform, channel_id, previous_version_id, previous_version_name, current_version_id, previous_native_packages
      FROM public.compatibility_events
      WHERE app_id = $1 AND resolved_at IS NULL
      ORDER BY id DESC
      LIMIT $2`,
      [record.app_id, COMPATIBILITY_AUTO_RESOLVE_SCAN_LIMIT],
    )
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Failed to load unresolved compatibility events for auto-resolve',
      error,
      app_id: record.app_id,
    })
    return
  }
  if (unresolved.length === 0)
    return

  // Resolve baseline bundles referenced by the unresolved events.
  const bundlesById = new Map<number, CompatibilityBundle>()
  if (currentBundle)
    bundlesById.set(currentBundle.id, currentBundle)
  for (const previous of previousDefaults) {
    if (previous.bundle)
      bundlesById.set(previous.bundle.id, previous.bundle)
  }
  const events = unresolved
  for (const event of events) {
    if (event.previous_version_id != null && !bundlesById.has(event.previous_version_id)) {
      const loaded = await loadCompatibilityBundle(c, pg, event.previous_version_id)
      // A purged baseline is judged from the event's snapshot of it.
      const snapshotPackages = sanitizeNativePackages(event.previous_native_packages)
      if (loaded)
        bundlesById.set(loaded.id, loaded)
      else if (snapshotPackages)
        bundlesById.set(event.previous_version_id, { id: event.previous_version_id, name: event.previous_version_name, nativePackages: snapshotPackages })
    }
  }

  const resolves = decideAutoResolves(events, currentDefaultByPlatform, bundlesById)

  for (const resolve of resolves) {
    await updateChannelsWithRetry(
      c,
      async () => await pg.query(
        `UPDATE public.compatibility_events
        SET resolved_at = $1, resolved_by = NULL, resolution_kind = 'auto_compatible', resolution_note = $2
        WHERE id = $3 AND resolved_at IS NULL`,
        [new Date().toISOString(), resolve.note, resolve.id],
      ),
      { event_id: resolve.id, op: 'compatibility_event_auto_resolve' },
    )
  }
}

/**
 * A bundle's `min_update_version` changed (no channel row changed): on the
 * `version_number` default channels that serve it, a lower minimum can expose
 * store builds the old one kept away. Recheck their gated baselines.
 */
export async function recheckCompatibilityAfterMinUpdateChange(
  c: Context<MiddlewareKeyVariables>,
  version: { id: number, app_id: string, min_update_version: string | null, updated_at: string | null },
  previousMinUpdateVersion: string | null,
): Promise<void> {
  let channels: ChannelRow[]
  let pg: PgClient | undefined
  try {
    pg = await getPgClient(c)
    // Uncached read (transaction): the strategy may have just changed.
    const db = pg
    channels = await withPgTransaction(db, tx => queryJson<ChannelRow>(
      tx,
      `SELECT * FROM public.channels
      WHERE app_id = $1 AND version = $2 AND public = true AND disable_auto_update = 'version_number'`,
      [version.app_id, version.id],
    ))
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Failed to load channels for a minimum update version recheck', error, app_id: version.app_id, versionId: version.id })
    return
  }
  finally {
    if (pg)
      closeClient(c, pg)
  }
  // The bundle edit's own timestamp: stable across redeliveries, distinct
  // from the channel change that stored the gated transition.
  const occurredAt = version.updated_at ?? new Date().toISOString()
  for (const channel of channels)
    await persistCompatibilityEvents(c, channel, channel, {}, { previousMinUpdateVersion, occurredAt })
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
  // Capture the demoted prior default per platform (Case A baseline) BEFORE the
  // demotion update runs. After demotion it would no longer be `public = true`.
  const previousDefaultChannelByPlatform: Partial<Record<CompatibilityPlatform, DemotedDefaultChannel | null>> = {}

  const pg = await getPgClient(c)
  try {
    for (const scope of ['ios', 'android', 'electron'] as const) {
      if (!record.public || !record[scope])
        continue
      const currentWinner = await getCurrentPublicWinner(c, pg, record, scope)
      if (currentWinner) {
        previousDefaultChannelByPlatform[scope] = await getPreviousDefaultChannel(c, pg, currentWinner.app_id, scope, record.id)
        await updateChannelsWithRetry(
          c,
          async () => await pg.query(
            `UPDATE public.channels SET public = false WHERE app_id = $1 AND ${scope} = true AND id <> $2`,
            [currentWinner.app_id, record.id],
          ),
          { app_id: currentWinner.app_id, record_id: record.id, scope },
        )
      }
    }
  }
  finally {
    closeClient(c, pg)
  }

  // Compatibility work can scan hundreds of rows; run after the demotion updates
  // so queue HTTP posts return before the 15s consumer abort.
  await backgroundTask(c, persistCompatibilityEvents(c, record, oldRecord, previousDefaultChannelByPlatform))
  await backgroundTask(c, purgeUpdatesCache(c, record.app_id))

  return c.json(BRES)
})
