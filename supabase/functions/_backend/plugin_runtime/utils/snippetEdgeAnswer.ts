import type { Context } from 'hono'
import { ALLOWED_STATS_ACTIONS } from '../plugins/stats_actions.ts'
import { isPluginStateServed, isPluginStateShared, PLUGIN_STATE_FILL_MAX_TTL_SECONDS, pluginStateShareBps } from './pluginStateSwitch.ts'
import { PROVIDER_INFRA_ASNS } from './providerAsns.ts'
import { edgeCacheTtlForReplicaLag } from './replicaFreshness.ts'
import { pluginStateAppCacheTag, pluginStateSnippetAppCacheTag, updatesAppCacheTag, updatesVersionsCacheTag } from './updatesCacheTag.ts'
import { hasUpdatesPurgeTarget, parseEdgeShareBps } from './updatesEdgeCache.ts'
import { getEnv, isListedLimitedApp } from './utils.ts'

/**
 * Snippet edge answers: the Cloudflare Snippet in front of the plugin workers
 * (cloudflare_workers/snippet) answers the most common plugin requests itself,
 * so they never invoke, and never bill, a worker:
 * - /updates when the device already runs the bundle its channel serves
 *   (`no_new_version_available`)
 * - /updates when the channel serves `builtin` and the device runs its store
 *   binary (`already_on_builtin`, v5 fill): its replay writes the MAU only
 * - both of these for an app with a few device overrides (v6 fill: every
 *   device but the overridden ones; capped at 60 seconds on the DB path, or
 *   full fill TTL on shared KV where override changes purge the app tag)
 * - /updates when the channel's auto-update strategy blocks the device's
 *   native version (`disable_auto_update_to_major|minor|patch|metadata`, v7
 *   fill), stored per native version, plugin version and store-binary state:
 *   the snippet repeats the worker's own answer, it never compares versions.
 *   Its replay writes the MAU and the blocked stat; the weekly blocked-device
 *   notification still comes from the worker answers that teach the snippet
 * - the /updates `semver_error` 400 of a native version the parser refuses,
 *   per app and version (`X-Capgo-Edge-Invalid`): nothing to replay
 * - PUT /channel_self (get channel) of plugins x.34.0+ (v8 fill): the worker
 *   answer only echoes the request body (the plugin keeps its override
 *   locally), so the snippet builds it itself; its replay writes the
 *   `getChannel` stat (recordSnippetChannelSelf). Separate worker switch
 *   `SNIPPET_EDGE_CHANNEL_SELF` (default on, bounded by `SNIPPET_EDGE_ANSWER`;
 *   set `off` or `N%` to throttle). Requires the Logpush job to ship
 *   `/channel_self` (`setup-snippet-edge-stats.ts` `PLUGIN_PATHS`)
 * - /stats of any app: the replay runs the full handler, so plan, on-prem,
 *   provider network and LIMITED_APPS checks still apply. A 1% learning share
 *   of requests without a fill keeps reaching the worker, so on-prem /
 *   plan-upgrade 429s and stats fills are still learned.
 *
 * The worker teaches the snippet. An answer the snippet may repeat carries
 * `X-Capgo-Edge-Fill`; the snippet stores it in the cache of its own data
 * center (the worker runs in a placed region, so the worker's Cache API is not
 * the snippet's) under the app's purge tags, so the existing purge pipeline
 * evicts it on any channel / app / bundle / plan change. The TTL is only the
 * backstop for a lost purge and the delay of the off switch.
 *
 * Stats of answered requests come back through Logpush: every snippet answer
 * carries `X-Capgo-Edge-Stat`, Logpush ships it to R2 and the plugin worker's
 * queue consumer replays it (snippetEdgeReplay.ts).
 *
 * Switch: worker secret `SNIPPET_EDGE_ANSWER` (off | on | N% of devices,
 * unset = SNIPPET_EDGE_ANSWER_DEFAULT_SHARE). Keep it off until the Logpush
 * -> R2 -> queue pipeline runs, otherwise the stats of answered requests are
 * lost. The secret does not stop the /stats answers of STATS_ANSWER_ALL
 * (the snippet constants do), and it only stops new fills:
 * `bun run snippet-edge-answer:set` also purges SNIPPET_EDGE_ANSWERS_TAG, and
 * so must a LIMITED_APPS change (`bun run snippet-edge-answer:purge`).
 */
export const SNIPPET_EDGE_FILL_HEADER = 'X-Capgo-Edge-Fill'
/** On an update enumeration limit answer: unix seconds until the IP limit resets. */
export const SNIPPET_EDGE_IP_LIMIT_HEADER = 'X-Capgo-Edge-Ip-Limit'
/** On a /updates `semver_error` 400 the snippet may repeat: `{ v: 1, ttl, tags }`. */
export const SNIPPET_EDGE_INVALID_HEADER = 'X-Capgo-Edge-Invalid'
export const SNIPPET_EDGE_ANSWER_DEFAULT_TTL_SECONDS = 3600
/** Share of devices answered by the snippet when the secret is unset. */
export const SNIPPET_EDGE_ANSWER_DEFAULT_SHARE = '10%'
/** Share of devices whose positive /updates offer the snippet may cache and replay. */
export const SNIPPET_EDGE_OFFER_ANSWER_DEFAULT_SHARE = 'off'
const SNIPPET_EDGE_ANSWER_MIN_TTL_SECONDS = 10
const SNIPPET_EDGE_ANSWER_MAX_TTL_SECONDS = 3600
/** On every snippet entry: one purge drops them all. */
export const SNIPPET_EDGE_ANSWERS_TAG = 'capgo-snippet-edge-answers'
/**
 * Apps with at most this many device overrides still teach the snippet,
 * listing the overridden devices (`xd`). More overrides: worker only.
 */
export const SNIPPET_EDGE_MAX_EXCLUDED_DEVICES = 64
/**
 * Longest fill of an app with device overrides. A new override changes
 * channel_device_count without crossing zero, so no purge evicts the fill:
 * the same window the worker read cache accepts for new overrides.
 */
export const SNIPPET_EDGE_EXCLUDED_TTL_SECONDS = 60

/** FNV-1a of app and lowercased device id, 8 hex digits (the snippet's `xd` check). */
export function snippetDeviceHash(appId: string, deviceId: string) {
  let hash = 0x811C9DC5
  for (const char of `${appId}:${deviceId.toLowerCase()}`) {
    hash ^= char.codePointAt(0) ?? 0
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/**
 * The fill of an answer that holds for every device but the overridden
 * ones: v6 with their hashes (and a 60s cap on the DB path, where a new
 * override that does not cross zero emits no DB purge; shared KV fills keep
 * their full TTL because every `channel_devices` write republishes the app
 * doc and purges `pluginStateAppCacheTag`). null: none can be given (a KV
 * canary cohort keeps its v4 fill, too many overrides).
 */
function withExcludedDevices<T extends SnippetFillBase>(fill: T, appId: string, excludedDevices: string[] | undefined, keepTtl = false): T | null {
  // undefined: the app has no override. On the DB path an empty list still gets
  // the short TTL: channel_device_count was above zero, so no purge comes with the next one.
  if (excludedDevices === undefined)
    return fill
  if (fill.kv || excludedDevices.length > SNIPPET_EDGE_MAX_EXCLUDED_DEVICES)
    return null
  return {
    ...fill,
    // v7 (blocked) and v9 (offer) fills keep their own version: xd is optional on them.
    v: fill.v === 7 || fill.v === 9 ? fill.v : 6,
    ttl: keepTtl ? fill.ttl : Math.min(fill.ttl, SNIPPET_EDGE_EXCLUDED_TTL_SECONDS),
    xd: [...new Set(excludedDevices.map(deviceId => snippetDeviceHash(appId, deviceId)))],
  }
}
/**
 * Actions the snippet may answer: the worker answers them all alike for a
 * cloud app with a valid plan. Installs and failures always reach the worker
 * (rollout auto-pause compares them live).
 */
export const SNIPPET_EDGE_STATS_ACTIONS = ALLOWED_STATS_ACTIONS.filter(action => action !== 'set' && !action.endsWith('_fail'))

interface SnippetFillBase {
  /**
   * 3 when `pa` is set: snippets older than the provider network check
   * reject it, so they never answer an app that blocks provider IPs.
   * 4: answer of the KV canary cohort (`kv`); older snippets reject it, so
   * they never share it with the database cohort.
   * 5: `already_on_builtin` answer (`b`), with or without `pa`; older
   * snippets reject it, so they never give it by bundle name.
   * 6: answer of an app with a few device overrides (`xd`), with or without
   * `pa` / `b`; older snippets reject it, so they never give it to an
   * overridden device.
   * 7: auto-update strategy block (`bl`), with or without `pa` / `xd`, never
   * `kv` or `b`; older snippets reject it, so they never store it.
   * 8: /channel_self get answer, with or without `pa`, never `kv`, `b`, `xd`
   * or `bl`; older snippets reject it, so they never store it.
   * 9: /updates positive offer + up-to-date fill (`of`), with or without
   * `pa` / `xd`, never `kv`, `b`, `bl` or `sb`.
   */
  v: 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9
  /**
   * Share of devices the worker serves from KV (PLUGIN_STATE_KV), basis
   * points. The snippet gives a database answer only to devices outside it
   * and a `kv` answer only to devices inside it (same bucket as the worker).
   */
  ks: number
  /** Answer read from the KV plugin state during its canary. */
  kv?: true
  /** Share of devices the snippet answers, in basis points. */
  bps: number
  ttl: number
  /** Cache-Tag value of the snippet entry. */
  tags: string
  /**
   * The app blocks provider infrastructure: networks (ASNs) the snippet must
   * send to the worker, which runs the IP lookup the snippet cannot.
   */
  pa?: number[]
  /**
   * v6: snippetDeviceHash of every device with a forced override. The
   * snippet sends those devices to the worker; a hash collision only sends
   * one more device there.
   */
  xd?: string[]
}

export interface SnippetUpdatesFill extends SnippetFillBase {
  e: 'updates'
  /** Bundle the channel serves: the snippet answers only devices already on it. */
  n: string
  k: string | null
  /** Legacy channel_self store bound: old plugin versions keep the worker path. */
  cs: boolean
  /**
   * v5 only: the channel serves `builtin` and the answer is
   * `already_on_builtin` (updateWithPG), not an up-to-date bundle. The
   * snippet gives it only to a device on its store binary (version_name
   * `builtin` or equal to its plain version_build), on plugin 6.2.0 or
   * later, that these channel switches let through.
   */
  b?: SnippetBuiltinRule
  /**
   * v7 only: the answer is the channel's auto-update strategy block for this
   * device's native version, not an up-to-date one. The snippet stores it
   * under a key of its own (version_build, plugin_version, store binary) and
   * gives it only to a device not on `n` with these exact values.
   */
  bl?: SnippetBlockedRule
  /**
   * Up-to-date answers only: the channel has an auto-update strategy, so
   * devices off `n` may have a v7 answer. The snippet reads that entry only
   * when this is set (the read costs a circuit breaker read); a strategy
   * change purges the app's entries.
   */
  sb?: true
  /**
   * v9 only: positive offer rule alongside the channel's current bundle `n`,
   * allowing the snippet to serve both `no_new_version_available` and the
   * cached streamed offer response under one `edgeKey`.
   */
  of?: SnippetOfferRule
}

export interface SnippetOfferRolloutRule {
  /** Rollout identity (channels.rollout_id). */
  rid: string
  /** Rollout bundle id (rolloutVersion.id). */
  rvid: number
  /** Rollout bundle name (rolloutVersion.name). */
  rver: string
  /** Active rollout percentage in basis points (1..9999). */
  pct: number
  /** True when `of.ver` is the rollout bundle; false when `of.ver` is the stable bundle. */
  sel: boolean
}

export interface SnippetOfferRule {
  /** Offered bundle version name (`res.version`). */
  ver: string
  /** Resolved update package mode (`all`, `zip`, `delta`). */
  pkg: 'all' | 'zip' | 'delta'
  /** Bundle encryption key_id (null when unencrypted). */
  key: string | null
  prod: boolean
  dev: boolean
  device: boolean
  emulator: boolean
  chId: number
  chName: string
  /** Offer answer share in basis points (`<= fill.bps`). */
  bps?: number
  /** Required store-binary flag when channel `update_package` is `*_from_builtin`. */
  ob?: boolean
  /** Deterministic rollout decision parameters when an unpaused partial rollout is active. */
  ro?: SnippetOfferRolloutRule
}

/** Stats actions of the auto-update strategy blocks the snippet may repeat. */
export const SNIPPET_EDGE_BLOCKED_ACTIONS = ['disableAutoUpdateToMajor', 'disableAutoUpdateToMinor', 'disableAutoUpdateToPatch', 'disableAutoUpdateMetadata', 'disableAutoUpdateUnderNative'] as const
export type SnippetBlockedAction = typeof SNIPPET_EDGE_BLOCKED_ACTIONS[number]

export function isSnippetBlockedAction(value: unknown): value is SnippetBlockedAction {
  return typeof value === 'string' && (SNIPPET_EDGE_BLOCKED_ACTIONS as readonly string[]).includes(value)
}

/** What a blocked answer was taught for: the request values it depends on. */
export interface SnippetBlockedRule {
  /** Stats action the worker wrote, replayed for each snippet answer. */
  a: SnippetBlockedAction
  /** version_build (as sent, a canonical semver the parser keeps). */
  vb: string
  /** plugin_version: it decides whether a delta-only bundle can be served. */
  pv: string
  /** The device runs its store binary (zip_from_builtin / delta_from_builtin). */
  ob: boolean
}

/** Channel switches the worker checks before `already_on_builtin`, for the device's is_prod / is_emulator. */
export interface SnippetBuiltinRule {
  /** allow_prod: devices with is_prod. */
  prod: boolean
  /** allow_dev: devices without is_prod. */
  dev: boolean
  /** allow_device: devices without is_emulator. */
  device: boolean
  /** allow_emulator: devices with is_emulator. */
  emulator: boolean
}

export interface SnippetStatsFill extends SnippetFillBase {
  e: 'stats'
  actions: string[]
}

export interface SnippetChannelSelfFill extends SnippetFillBase {
  v: 8
  e: 'channel_self'
}

export interface SnippetUpdatesAnswer {
  versionName: string
  keyId: string | null
  /** Unix ms when the trial behind plan_valid ends, null when no date bounds it. */
  planValidUntil: number | null
  /** The channel's disable_auto_update is not `none` (SnippetUpdatesFill.sb). */
  autoUpdateStrategy?: boolean
}

/** Stats replay of a snippet-answered request (see snippetEdgeReplay.ts). */
export interface SnippetEdgeReplay {
  endpoint: 'updates' | 'stats' | 'channel_self'
  /** `action`: a v7 blocked answer's stat; `kind: 'offer'`: a v9 positive offer replay. */
  updates?: {
    versionName: string
    action?: SnippetBlockedAction
    kind?: 'offer'
    channelId?: number
    channelName?: string
  }
  /** Unix ms of the snippet answer (Logpush EdgeStartTimestamp). */
  eventTime?: number
}

const replayRequests = new WeakMap<Request, SnippetEdgeReplay>()

/** In-process only: requests built by the replay consumer, never a client request. */
export function markSnippetEdgeReplay(request: Request, replay: SnippetEdgeReplay) {
  replayRequests.set(request, replay)
}

export function getSnippetEdgeReplay(c: Context) {
  return replayRequests.get(c.req.raw)
}

export function getSnippetEdgeAnswerBps(c: Context) {
  // Same interlock as the worker edge cache: without a purge path the
  // snippet entries could only expire with their TTL.
  if (!hasUpdatesPurgeTarget(c))
    return 0
  return parseEdgeShareBps(getEnv(c, 'SNIPPET_EDGE_ANSWER').trim() || SNIPPET_EDGE_ANSWER_DEFAULT_SHARE)
}

export function getSnippetEdgeOfferAnswerBps(c: Context) {
  if (!hasUpdatesPurgeTarget(c))
    return 0
  return parseEdgeShareBps(getEnv(c, 'SNIPPET_EDGE_OFFER_ANSWER').trim() || SNIPPET_EDGE_OFFER_ANSWER_DEFAULT_SHARE)
}

export function getSnippetEdgeAnswerTtlSeconds(c: Context) {
  const raw = Number.parseInt(getEnv(c, 'SNIPPET_EDGE_ANSWER_TTL_SECONDS'), 10)
  if (!Number.isFinite(raw))
    return SNIPPET_EDGE_ANSWER_DEFAULT_TTL_SECONDS
  return Math.min(Math.max(raw, SNIPPET_EDGE_ANSWER_MIN_TTL_SECONDS), SNIPPET_EDGE_ANSWER_MAX_TTL_SECONDS)
}

async function fillBase(c: Context, appId: string, blockProviderInfraRequests: boolean, planValidUntil: number | null, replicaSource?: string | null): Promise<SnippetFillBase | null> {
  // KV answers teach the snippet too. During the canary they are stored as
  // the cohort's own answer (v4 `kv`), never given to database devices.
  const kvServed = isPluginStateServed(c)
  const shared = isPluginStateShared(c)
  const kvCanary = kvServed && !shared
  // A replayed request has no snippet in front of it.
  if (getSnippetEdgeReplay(c))
    return null
  // The snippet cannot run the LIMITED_APPS throttle.
  if (isListedLimitedApp(c, appId))
    return null
  const bps = getSnippetEdgeAnswerBps(c)
  if (bps <= 0)
    return null
  // A trial ends at midnight UTC without a write, so without a purge.
  const planTtl = planValidUntil === null
    ? getSnippetEdgeAnswerTtlSeconds(c)
    : Math.min(getSnippetEdgeAnswerTtlSeconds(c), Math.floor((planValidUntil - Date.now()) / 1000))
  if (planTtl < 1)
    return null
  // Shared authoritative KV answers come from the primary-synced plugin state
  // (reconciled against R2 on fill and purged via pluginStateAppCacheTag on
  // every publication), not a read replica, so they keep the normal fill TTL.
  // Partial/non-authoritative KV canary fills stay tightly bounded.
  let ttl: number
  if (!kvServed)
    ttl = await edgeCacheTtlForReplicaLag(c, planTtl, replicaSource ?? undefined)
  else if (kvCanary)
    ttl = Math.min(planTtl, PLUGIN_STATE_FILL_MAX_TTL_SECONDS)
  else
    ttl = planTtl
  // Both scopes: the answer depends on the channel (main tag) and on the
  // served bundle row (versions tag: deleted, key_id). A KV answer also
  // leaves with its snapshot (plugin_state initial purge) and with its
  // snippet-only follow-up re-purges (+3s/+10s/+30s) in case an in-flight
  // worker read raced the initial purge.
  const tags = [updatesAppCacheTag(appId), updatesVersionsCacheTag(appId), SNIPPET_EDGE_ANSWERS_TAG]
  if (kvServed)
    tags.push(pluginStateAppCacheTag(appId), pluginStateSnippetAppCacheTag(appId))
  const base: SnippetFillBase = {
    v: 2,
    bps,
    ttl,
    // Shared (authoritative at 100%): one answer serves every device.
    ks: shared ? 0 : pluginStateShareBps(c),
    tags: tags.join(','),
  }
  // The snippet cannot look the IP up: it answers only devices outside the
  // provider networks, the worker checks the rest.
  if (blockProviderInfraRequests) {
    base.v = 3
    base.pa = PROVIDER_INFRA_ASNS
  }
  if (kvCanary) {
    base.v = 4
    base.kv = true
  }
  return base
}

function setFillHeader(c: Context, fill: SnippetUpdatesFill | SnippetStatsFill | SnippetChannelSelfFill) {
  // Version names are free text: keep the header value ASCII.
  c.header(SNIPPET_EDGE_FILL_HEADER, encodeURIComponent(JSON.stringify(fill)))
}

/**
 * Call right before returning `no_new_version_available` from an answer
 * that holds for every device of (app, platform, defaultChannel) on that
 * bundle: no override, no rollout, valid plan (the read-cache contract).
 * `replicaSource`: the replica the answer came from when this request read no
 * database (read cache hit); defaults to the request's database source.
 */
export async function setSnippetUpdatesFill(c: Context, appId: string, answer: SnippetUpdatesAnswer, opts: { blockProviderInfraRequests: boolean, legacyChannelSelfStore: boolean, replicaSource?: string | null, excludedDevices?: string[] }) {
  const base = await fillBase(c, appId, opts.blockProviderInfraRequests, answer.planValidUntil, opts.replicaSource)
  if (!base)
    return
  const sharedKv = isPluginStateServed(c) && isPluginStateShared(c)
  const fill = withExcludedDevices<SnippetUpdatesFill>({
    ...base,
    e: 'updates',
    n: answer.versionName,
    k: answer.keyId,
    cs: opts.legacyChannelSelfStore,
    ...(answer.autoUpdateStrategy === true ? { sb: true as const } : {}),
  }, appId, opts.excludedDevices, sharedKv)
  if (fill)
    setFillHeader(c, fill)
}

/**
 * Call right before returning `already_on_builtin`, under the same contract
 * as setSnippetUpdatesFill (`answer` is its read-cache payload, the channel
 * serving `builtin`). `rule`: the channel switches the device just passed;
 * the snippet checks them against each device's is_prod / is_emulator. A KV
 * canary answer teaches nothing here: only v4 fills stay with that cohort.
 */
export async function setSnippetBuiltinFill(c: Context, appId: string, answer: SnippetUpdatesAnswer, opts: { blockProviderInfraRequests: boolean, legacyChannelSelfStore: boolean, rule: SnippetBuiltinRule, excludedDevices?: string[] }) {
  const base = await fillBase(c, appId, opts.blockProviderInfraRequests, answer.planValidUntil)
  if (!base || base.kv)
    return
  const sharedKv = isPluginStateServed(c) && isPluginStateShared(c)
  const fill = withExcludedDevices<SnippetUpdatesFill>({
    ...base,
    v: 5,
    e: 'updates',
    n: answer.versionName,
    k: answer.keyId,
    cs: opts.legacyChannelSelfStore,
    b: { prod: opts.rule.prod, dev: opts.rule.dev, device: opts.rule.device, emulator: opts.rule.emulator },
  }, appId, opts.excludedDevices, sharedKv)
  if (fill)
    setFillHeader(c, fill)
}

/**
 * Call right before returning a `disable_auto_update_to_major|minor|patch|
 * metadata` answer, under the same contract as setSnippetUpdatesFill (`answer`
 * is its payload, the channel's bundle) and without a paused rollout version
 * (the rollout path depends on the device's version_name). `rule`: the values
 * of this request the answer depends on; the snippet keys the answer on them.
 * A KV canary answer teaches nothing here: only v4 fills stay with that cohort.
 */
export async function setSnippetBlockedFill(c: Context, appId: string, answer: SnippetUpdatesAnswer, opts: { blockProviderInfraRequests: boolean, legacyChannelSelfStore: boolean, rule: SnippetBlockedRule, excludedDevices?: string[] }) {
  const base = await fillBase(c, appId, opts.blockProviderInfraRequests, answer.planValidUntil)
  if (!base || base.kv)
    return
  const sharedKv = isPluginStateServed(c) && isPluginStateShared(c)
  const fill = withExcludedDevices<SnippetUpdatesFill>({
    ...base,
    v: 7,
    e: 'updates',
    n: answer.versionName,
    k: answer.keyId,
    cs: opts.legacyChannelSelfStore,
    bl: { a: opts.rule.a, vb: opts.rule.vb, pv: opts.rule.pv, ob: opts.rule.ob },
  }, appId, opts.excludedDevices, sharedKv)
  if (fill)
    setFillHeader(c, fill)
}

/**
 * Call right before returning a positive bundle offer whose payload is device-
 * independent (no `device_id=` in `url` or `manifest`), under `SNIPPET_EDGE_OFFER_ANSWER`.
 * Emits a v9 fill carrying both `n` (up-to-date version) and `of` (offer gate +
 * optional partial rollout rule) so `edgeKey` serves both paths.
 */
export async function setSnippetOfferFill(
  c: Context,
  appId: string,
  answer: SnippetUpdatesAnswer,
  opts: {
    blockProviderInfraRequests: boolean
    legacyChannelSelfStore: boolean
    replicaSource?: string | null
    excludedDevices?: string[]
    offer: Omit<SnippetOfferRule, 'bps'>
  },
) {
  const offerBps = getSnippetEdgeOfferAnswerBps(c)
  if (offerBps <= 0)
    return
  const base = await fillBase(c, appId, opts.blockProviderInfraRequests, answer.planValidUntil, opts.replicaSource)
  if (!base || base.kv)
    return
  const sharedKv = isPluginStateServed(c) && isPluginStateShared(c)
  const fill = withExcludedDevices<SnippetUpdatesFill>({
    ...base,
    v: 9,
    e: 'updates',
    n: answer.versionName,
    k: answer.keyId,
    cs: opts.legacyChannelSelfStore,
    of: {
      ...opts.offer,
      bps: Math.min(base.bps, offerBps),
    },
  }, appId, opts.excludedDevices, sharedKv)
  if (fill) {
    // base.pa already promotes v to 3 for provider-ASN checks; restore v = 9 for offer fills.
    fill.v = 9
    setFillHeader(c, fill)
  }
}

/**
 * Call on an all-ok /stats answer of a cloud app with a valid plan.
 * `replicaSource`: as for setSnippetUpdatesFill (edge cache hits read no database).
 * Provider infrastructure blocking only applies to `/updates` (preventing
 * store reviewers from receiving OTA bundles), so `/stats` fills never restrict
 * provider ASNs.
 */
export async function setSnippetStatsFill(c: Context, appId: string, opts: { planValidUntil: number | null, replicaSource?: string | null }) {
  const base = await fillBase(c, appId, false, opts.planValidUntil, opts.replicaSource)
  if (!base)
    return
  setFillHeader(c, { ...base, e: 'stats', actions: SNIPPET_EDGE_STATS_ACTIONS })
}

/**
 * Share of devices whose PUT /channel_self the snippet may answer (worker
 * secret SNIPPET_EDGE_CHANNEL_SELF, same values as SNIPPET_EDGE_ANSWER).
 * Defaults to `on` now that Logpush ships `/channel_self`, bounded by
 * SNIPPET_EDGE_ANSWER (`Math.min(base.bps, channelSelfBps)`). Set to `off`
 * or `N%` to roll back or throttle independently.
 */
export function getSnippetEdgeChannelSelfBps(c: Context) {
  return parseEdgeShareBps(getEnv(c, 'SNIPPET_EDGE_CHANNEL_SELF').trim() || 'on')
}

/**
 * Call right before returning the PUT /channel_self answer of a plugin that
 * keeps its channel override locally (x.34.0+): the answer echoes the request
 * body and only depends on the app being a cloud app with a valid plan (not
 * LIMITED_APPS), which the purge tags cover. Provider infrastructure blocking
 * only applies to `/updates` (preventing store reviewers from receiving OTA
 * bundles), so `/channel_self` fills never restrict provider ASNs. Every
 * device reads it alike, so no KV cohort (`ks` 0) and a KV canary answer
 * teaches nothing.
 */
export async function setSnippetChannelSelfFill(c: Context, appId: string, opts: { planValidUntil: number | null }) {
  const channelSelfBps = getSnippetEdgeChannelSelfBps(c)
  if (channelSelfBps <= 0)
    return
  const base = await fillBase(c, appId, false, opts.planValidUntil)
  if (!base || base.kv)
    return
  setFillHeader(c, { ...base, v: 8, ks: 0, bps: Math.min(base.bps, channelSelfBps), e: 'channel_self' })
}

/** Replayed answers older than this skip device state: a newer live write may exist. */
export const SNIPPET_EDGE_REPLAY_DEVICE_MAX_AGE_MS = 10 * 60 * 1000

/**
 * Analytics Engine stamps rows at write time, so a replayed device row looks
 * newer than it is. Skip it once it is old enough that the device has likely
 * been seen live since; the next check of the device writes it again.
 */
export function isStaleSnippetEdgeReplay(c: Context, nowMs = Date.now()) {
  const eventTime = getSnippetEdgeReplay(c)?.eventTime
  return typeof eventTime === 'number' && nowMs - eventTime > SNIPPET_EDGE_REPLAY_DEVICE_MAX_AGE_MS
}

/**
 * The /updates `semver_error` 400 depends on the native version alone, so the
 * snippet repeats it to the app's devices that send the same version. Not
 * for LIMITED_APPS apps: their throttle answers before the parser.
 */
export function setSnippetInvalidVersionHint(c: Context, appId: unknown, error: unknown) {
  const code = (error as { cause?: { error?: unknown } } | null)?.cause?.error
  if (code !== 'semver_error' || typeof appId !== 'string' || !appId || isListedLimitedApp(c, appId) || getSnippetEdgeAnswerBps(c) <= 0)
    return
  const hint = { v: 1, ttl: SNIPPET_EDGE_ANSWER_MAX_TTL_SECONDS, tags: [updatesAppCacheTag(appId), SNIPPET_EDGE_ANSWERS_TAG].join(',') }
  c.header(SNIPPET_EDGE_INVALID_HEADER, encodeURIComponent(JSON.stringify(hint)))
}

/**
 * The update enumeration guard lives in the worker's cache. Tell the snippet
 * when an IP is limited, so it stops answering that IP (an up-to-date answer
 * would confirm a guessed bundle name).
 */
export function setSnippetIpLimitHeader(c: Context, resetAtMs: number) {
  if (getSnippetEdgeReplay(c) || getSnippetEdgeAnswerBps(c) <= 0)
    return
  c.header(SNIPPET_EDGE_IP_LIMIT_HEADER, String(Math.ceil(resetAtMs / 1000)))
}
