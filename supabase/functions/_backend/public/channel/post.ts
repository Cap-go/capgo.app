import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../../utils/hono.ts'
import type { Database } from '../../utils/supabase.types.ts'
import type { PgQueryClient, SetChannelBody } from '../bundle/set_channel.ts'
import { HTTPException } from 'hono/http-exception'
import type { ExistingChannel } from '../../utils/channel_insert.ts'
import { buildChannelInsertOrExistingSql, ChannelAlreadyExistsError, resolveChannelInsert } from '../../utils/channel_insert.ts'
import { throwIfChannelUpdatePackageMismatch } from '../../utils/channel_update_package.ts'
import { BRES, quickError, simpleError } from '../../utils/hono.ts'
import type { PgClient } from '../../utils/pg.ts'
import { beginWriteTransaction, checkoutPgClient, closeClient, getPgExecutor, getPgClient, logPgError, releasePgClient } from '../../utils/pg.ts'
import { setRequestApikeyHeader } from '../../utils/pg_rls.ts'
import { checkPermission, checkPermissionPg } from '../../utils/rbac.ts'
import { limit, where } from '../../utils/reylo_clauses.ts'
import { atMostOne } from '../../utils/reylo_rows.ts'
import { getAppOwnerOrg } from '../../utils/shared_queries/lookups.ts'
import { channelsRef } from '../../utils/shared_queries/tenancy.generated.ts'
import { updateOrCreateChannel } from '../../utils/supabase.ts'
import { isInternalVersionName, isValidAppId } from '../../utils/utils.ts'
import {
  listActiveVersionByIdAndOrg,
  listActiveVersionByNameAndOrg,
} from '../app_queries.generated.ts'
import { assertCanPromoteChannelInTransaction, setChannelInTransaction } from '../bundle/set_channel.ts'
import { isNativeVersionOnReviewHold, MAX_REVIEW_HOLD_VERSIONS, normalizeReviewHoldVersion, normalizeReviewHoldVersions } from '../../plugin_runtime/utils/review_hold.ts'

interface ChannelSet {
  app_id: string
  channel: string
  version?: string | null
  public?: boolean
  disableAutoUpdateUnderNative?: boolean
  disableAutoUpdate?: Database['public']['Enums']['disable_update']
  updatePackage?: Database['public']['Enums']['channel_update_package']
  update_package?: Database['public']['Enums']['channel_update_package']
  ios?: boolean
  android?: boolean
  electron?: boolean
  allow_device_self_set?: boolean
  allow_emulator?: boolean
  allow_device?: boolean
  allow_dev?: boolean
  allow_prod?: boolean
  /** Channel-level pause: true stops serving new bundles on this channel, false resumes. */
  paused?: boolean
  /** Native version_build strings held on their store builtin binary for every caller. */
  reviewHoldVersions?: string[]
  review_hold_versions?: string[]
  /** Convenience action: add one native version_build to review_hold_versions. */
  holdNativeVersion?: string
  hold_native_version?: string
  /** Convenience action: remove one native version_build from review_hold_versions. */
  releaseNativeVersion?: string
  release_native_version?: string
  rolloutVersion?: string | number | null
  rollout_version?: string | number | null
  rolloutPercentage?: number
  rollout_percentage?: number
  rolloutPercentageBps?: number
  rollout_percentage_bps?: number
  rolloutEnabled?: boolean
  rollout_enabled?: boolean
  rolloutPaused?: boolean
  rollout_paused?: boolean
  rolloutPausedAt?: string | null
  rollout_paused_at?: string | null
  rolloutPauseReason?: string | null
  rollout_pause_reason?: string | null
  rolloutCacheTtlSeconds?: number
  rollout_cache_ttl_seconds?: number
  rollback?: boolean
  promoteToStable?: boolean
  promote_to_stable?: boolean
  advanceRollout?: boolean
  advance_rollout?: boolean
  autoPauseEnabled?: boolean
  auto_pause_enabled?: boolean
  autoPauseWindowMinutes?: number
  auto_pause_window_minutes?: number
  autoPauseFailureRateBps?: number | null
  auto_pause_failure_rate_bps?: number | null
  autoPauseConfidence?: number
  auto_pause_confidence?: number
  autoPauseMinAttempts?: number | null
  auto_pause_min_attempts?: number | null
  autoPauseMinFailures?: number | null
  auto_pause_min_failures?: number | null
  autoPauseAction?: 'pause' | 'rollback' | 'notify'
  auto_pause_action?: 'pause' | 'rollback' | 'notify'
  autoPauseCooldownMinutes?: number
  auto_pause_cooldown_minutes?: number
  create_only?: boolean
  createOnly?: boolean
}

function definedOrAlias<T>(value: T | undefined, alias: T | undefined): T | undefined {
  return value === undefined ? alias : value
}

function normalizeChannelSet(body: ChannelSet): ChannelSet {
  return {
    ...body,
    rolloutVersion: definedOrAlias(body.rolloutVersion, body.rollout_version),
    rolloutPercentage: definedOrAlias(body.rolloutPercentage, body.rollout_percentage),
    rolloutPercentageBps: definedOrAlias(body.rolloutPercentageBps, body.rollout_percentage_bps),
    rolloutEnabled: definedOrAlias(body.rolloutEnabled, body.rollout_enabled),
    rolloutPaused: definedOrAlias(body.rolloutPaused, body.rollout_paused),
    rolloutPausedAt: definedOrAlias(body.rolloutPausedAt, body.rollout_paused_at),
    rolloutPauseReason: definedOrAlias(body.rolloutPauseReason, body.rollout_pause_reason),
    rolloutCacheTtlSeconds: definedOrAlias(body.rolloutCacheTtlSeconds, body.rollout_cache_ttl_seconds),
    promoteToStable: definedOrAlias(body.promoteToStable, body.promote_to_stable),
    advanceRollout: definedOrAlias(body.advanceRollout, body.advance_rollout),
    autoPauseEnabled: definedOrAlias(body.autoPauseEnabled, body.auto_pause_enabled),
    autoPauseWindowMinutes: definedOrAlias(body.autoPauseWindowMinutes, body.auto_pause_window_minutes),
    autoPauseFailureRateBps: definedOrAlias(body.autoPauseFailureRateBps, body.auto_pause_failure_rate_bps),
    autoPauseConfidence: definedOrAlias(body.autoPauseConfidence, body.auto_pause_confidence),
    autoPauseMinAttempts: definedOrAlias(body.autoPauseMinAttempts, body.auto_pause_min_attempts),
    autoPauseMinFailures: definedOrAlias(body.autoPauseMinFailures, body.auto_pause_min_failures),
    autoPauseAction: definedOrAlias(body.autoPauseAction, body.auto_pause_action),
    autoPauseCooldownMinutes: definedOrAlias(body.autoPauseCooldownMinutes, body.auto_pause_cooldown_minutes),
    updatePackage: definedOrAlias(body.updatePackage, body.update_package),
    reviewHoldVersions: definedOrAlias(body.reviewHoldVersions, body.review_hold_versions),
    holdNativeVersion: definedOrAlias(body.holdNativeVersion, body.hold_native_version),
    releaseNativeVersion: definedOrAlias(body.releaseNativeVersion, body.release_native_version),
    create_only: definedOrAlias(body.create_only, body.createOnly),
  }
}

function validateIntegerRange(value: number | null | undefined, field: string, min: number, max: number) {
  if (value == null)
    return
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < min || value > max) {
    throw simpleError('invalid_rollout_config', `${field} must be an integer between ${min} and ${max}`, { field, value, min, max })
  }
}

function validateConfidence(value: number | undefined) {
  if (value == null)
    return
  if (!Number.isFinite(value) || value <= 0 || value >= 1) {
    throw simpleError('invalid_auto_pause_confidence', 'Auto-pause confidence must be greater than 0 and less than 1', { autoPauseConfidence: value })
  }
}

async function findActiveVersionId(
  c: Context,
  pg: PgClient,
  appID: string,
  ownerOrg: string,
  filter: { name: string } | { id: number },
) {
  const row = await ('name' in filter
    ? listActiveVersionByNameAndOrg.run(pg, { appId: appID, name: filter.name, ownerOrg })
    : listActiveVersionByIdAndOrg.run(pg, { appId: appID, versionId: filter.id, ownerOrg })
  ).catch((error: unknown) => {
    logPgError(c, 'name' in filter ? 'channel_post_find_version' : 'channel_post_find_version_by_id', error)
    throw error
  })
  if (!row)
    throw simpleError('cannot_find_version', 'Cannot find version')
  return Number(row.id)
}

async function findVersion(c: Context, pg: PgClient, appID: string, version: string, ownerOrg: string) {
  if (typeof version !== 'string')
    throw simpleError('cannot_find_version', 'Cannot find version')
  return findActiveVersionId(c, pg, appID, ownerOrg, { name: version })
}

async function findVersionId(c: Context, pg: PgClient, appID: string, versionId: number, ownerOrg: string) {
  if (!Number.isSafeInteger(versionId) || versionId <= 0)
    throw simpleError('cannot_find_version', 'Cannot find version')
  return findActiveVersionId(c, pg, appID, ownerOrg, { id: versionId })
}

function resolveVersion(c: Context, pg: PgClient, appID: string, version: string | number, ownerOrg: string) {
  return typeof version === 'number'
    ? findVersionId(c, pg, appID, version, ownerOrg)
    : findVersion(c, pg, appID, version, ownerOrg)
}

type PgSession = ReturnType<typeof getPgExecutor>

const channelInsertColumns = [
  'owner_org',
  'app_id',
  'name',
  'created_by',
  'version',
  'public',
  'disable_auto_update_under_native',
  'disable_auto_update',
  'update_package',
  'ios',
  'android',
  'electron',
  'allow_device_self_set',
  'allow_emulator',
  'allow_device',
  'allow_dev',
  'allow_prod',
  'paused_at',
  'review_hold_versions',
  'rollout_version',
  'rollout_percentage_bps',
  'rollout_enabled',
  'rollout_paused_at',
  'rollout_pause_reason',
  'rollout_cache_ttl_seconds',
  'auto_pause_enabled',
  'auto_pause_window_minutes',
  'auto_pause_failure_rate_bps',
  'auto_pause_confidence',
  'auto_pause_min_attempts',
  'auto_pause_min_failures',
  'auto_pause_action',
  'auto_pause_cooldown_minutes',
] as const

type ChannelInsertColumn = typeof channelInsertColumns[number]

interface CreatedChannel {
  id: number
  public: boolean
}

/** Inserts the channel in the caller's transaction; throws ChannelAlreadyExistsError when it already exists. */
async function insertChannelInTransaction(
  dbClient: PgQueryClient,
  channel: Database['public']['Tables']['channels']['Insert'],
): Promise<CreatedChannel> {
  const channelValues: Record<ChannelInsertColumn, unknown> = {
    owner_org: channel.owner_org,
    app_id: channel.app_id,
    name: channel.name,
    created_by: channel.created_by,
    version: channel.version,
    public: channel.public,
    disable_auto_update_under_native: channel.disable_auto_update_under_native,
    disable_auto_update: channel.disable_auto_update,
    update_package: channel.update_package,
    ios: channel.ios,
    android: channel.android,
    electron: channel.electron,
    allow_device_self_set: channel.allow_device_self_set,
    allow_emulator: channel.allow_emulator,
    allow_device: channel.allow_device,
    allow_dev: channel.allow_dev,
    allow_prod: channel.allow_prod,
    paused_at: channel.paused_at,
    review_hold_versions: channel.review_hold_versions,
    rollout_version: channel.rollout_version,
    rollout_percentage_bps: channel.rollout_percentage_bps,
    rollout_enabled: channel.rollout_enabled,
    rollout_paused_at: channel.rollout_paused_at,
    rollout_pause_reason: channel.rollout_pause_reason,
    rollout_cache_ttl_seconds: channel.rollout_cache_ttl_seconds,
    auto_pause_enabled: channel.auto_pause_enabled,
    auto_pause_window_minutes: channel.auto_pause_window_minutes,
    auto_pause_failure_rate_bps: channel.auto_pause_failure_rate_bps,
    auto_pause_confidence: channel.auto_pause_confidence,
    auto_pause_min_attempts: channel.auto_pause_min_attempts,
    auto_pause_min_failures: channel.auto_pause_min_failures,
    auto_pause_action: channel.auto_pause_action,
    auto_pause_cooldown_minutes: channel.auto_pause_cooldown_minutes,
  }
  // Column names are from the closed list above; request data is always a value.
  const columns = channelInsertColumns.filter(column => channelValues[column] !== undefined)
  const insert = buildChannelInsertOrExistingSql(
    columns,
    columns.map(column => channelValues[column]),
    channel.app_id,
    channel.name,
  )
  const result = await dbClient.query(insert.text, insert.values)
  const createdChannel = resolveChannelInsert(result.rows as Parameters<typeof resolveChannelInsert>[0])
  return { id: createdChannel.id, public: createdChannel.public }
}

async function findVersionInTransaction(dbClient: PgQueryClient, appId: string, version: string, ownerOrg: string) {
  if (typeof version !== 'string') {
    throw simpleError('cannot_find_version', 'Cannot find version')
  }
  const row = await listActiveVersionByNameAndOrg.run(dbClient, {
    appId,
    name: version,
    ownerOrg,
  })
  if (!row) {
    throw simpleError('cannot_find_version', 'Cannot find version')
  }
  return Number(row.id)
}

/** Creates a channel and promotes `versionName` to it in one transaction, rolling back on any failure. */
async function createAndPromoteChannelInTransaction(
  c: Context<MiddlewareKeyVariables>,
  channel: Database['public']['Tables']['channels']['Insert'],
  versionName: string,
  apikey: Database['public']['Tables']['apikeys']['Row'],
): Promise<CreatedChannel> {
  const effectiveApikey = apikey.key ?? c.get('capgkey')
  if (!effectiveApikey) {
    throw simpleError('cannot_set_bundle_to_channel', 'Cannot set bundle to channel', { error: 'Missing API key context for audit logging' })
  }

  const pgClient = await getPgClient(c)
  let dbClient: PgQueryClient | null = null
  let transactionStarted = false
  try {
    dbClient = await checkoutPgClient(pgClient)
    await beginWriteTransaction(dbClient)
    transactionStarted = true
    await setRequestApikeyHeader(dbClient, effectiveApikey)

    const pgSession = getPgExecutor(dbClient as unknown as Awaited<ReturnType<typeof getPgClient>>) as PgSession
    const canCreateChannel = await checkPermissionPg(
      c,
      'app.create_channel',
      { appId: channel.app_id },
      pgSession,
      apikey.user_id,
      effectiveApikey,
    )
    if (!canCreateChannel) {
      throw simpleError('cannot_access_app', 'You can\'t access this app', { app_id: channel.app_id })
    }

    const createdChannel = await insertChannelInTransaction(dbClient, channel)
    const setChannelBody: SetChannelBody = {
      app_id: channel.app_id,
      channel_id: createdChannel.id,
      version_id: 0,
    }
    await assertCanPromoteChannelInTransaction(c, setChannelBody, apikey, dbClient)
    setChannelBody.version_id = await findVersionInTransaction(dbClient, channel.app_id, versionName, channel.owner_org)
    await setChannelInTransaction(c, setChannelBody, apikey, dbClient)
    await dbClient.query('COMMIT')
    return createdChannel
  }
  catch (error) {
    if (dbClient && transactionStarted) {
      try {
        await dbClient.query('ROLLBACK')
      }
      catch {
        // Preserve the original database error when rollback itself fails.
      }
    }
    if (error instanceof HTTPException || error instanceof ChannelAlreadyExistsError || isChannelCreationConflict(error))
      throw error
    throwIfChannelUpdatePackageMismatch(error)
    logPgError(c, 'create_and_promote_channel', error)
    throw simpleError('cannot_set_bundle_to_channel', 'Cannot set bundle to channel', { error: (error as Error)?.message })
  }
  finally {
    releasePgClient(pgClient, dbClient)
    await closeClient(c, pgClient)
  }
}

function isChannelCreationConflict(error: unknown): boolean {
  return error instanceof Error
    && 'code' in error && error.code === '23505'
    && 'constraint' in error && error.constraint === 'unique_name_app_id'
}

function validateChannelPostBody(rawBody: ChannelSet): ChannelSet {
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    throw simpleError('invalid_json_parse_body', 'Invalid JSON body')
  }
  const body = normalizeChannelSet(rawBody)
  if (!body.app_id) {
    throw simpleError('missing_app_id', 'Missing app_id', { body })
  }
  if (typeof body.app_id !== 'string' || !isValidAppId(body.app_id)) {
    throw simpleError('invalid_app_id', 'App ID must be a reverse domain string', { app_id: body.app_id })
  }
  if (body.channel === undefined || body.channel === null || (typeof body.channel === 'string' && body.channel.trim() === '')) {
    throw simpleError('missing_channel_name', 'You must provide a channel name')
  }
  if (typeof body.channel !== 'string' || body.channel.includes('\0')) {
    throw simpleError('invalid_channel', 'Invalid channel')
  }
  if (body.create_only != null && typeof body.create_only !== 'boolean') {
    throw simpleError('invalid_create_only', 'create_only must be a boolean', { create_only: body.create_only })
  }
  return body
}

/** POST /channel: creates or updates a channel, retrying once as an update when the channel turns out to exist. */
export async function post(c: Context<MiddlewareKeyVariables>, rawBody: ChannelSet, apikey: Database['public']['Tables']['apikeys']['Row']): Promise<Response> {
  const body = validateChannelPostBody(rawBody)
  const pg = await getPgClient(c)
  try {
    try {
      return await upsertChannel(c, pg, body, apikey)
    }
    catch (error) {
      if (body.create_only && (error instanceof ChannelAlreadyExistsError || isChannelCreationConflict(error))) {
        throw quickError(
          409,
          'channel_exists',
          'Channel already exists',
          { app_id: body.app_id, channel: body.channel, exists: true },
          undefined,
          { alert: false },
        )
      }
      // The lookup read a cached or stale "missing" (Hyperdrive caches reads), and the
      // insert returned the real row instead of failing. Authorize and update that row.
      if (error instanceof ChannelAlreadyExistsError)
        return await upsertChannel(c, pg, body, apikey, error.existing)
      if (!isChannelCreationConflict(error))
        throw error
      // A concurrent creator won. Re-read and authorize the existing channel
      // before applying settings; creation permission alone cannot authorize updates.
      return await upsertChannel(c, pg, body, apikey).catch((retryError: unknown) => {
        // The re-read can hit the same cached "missing"; the insert then returns the row.
        if (retryError instanceof ChannelAlreadyExistsError)
          return upsertChannel(c, pg, body, apikey, retryError.existing)
        throw retryError
      })
    }
  }
  finally {
    closeClient(c, pg)
  }
}

/** Authorizes and applies a channel create or update; `knownChannel` skips the lookup when the insert already returned the row. */
async function upsertChannel(
  c: Context<MiddlewareKeyVariables>,
  pg: PgClient,
  body: ChannelSet,
  apikey: Database['public']['Tables']['apikeys']['Row'],
  knownChannel?: ExistingChannel,
): Promise<Response> {
  const existingChannel = knownChannel ?? await channelsRef.extend(
    where`${channelsRef.$app_id} = ${body.app_id}`,
    where`${channelsRef.$name} = ${body.channel}`,
    limit(2),
  ).run(pg).then(atMostOne).then(row => row
    ? {
        id: Number(row.id),
        version: row.version !== null ? Number(row.version) : null,
        rollout_version: row.rollout_version !== null ? Number(row.rollout_version) : null,
        public: row.public,
        paused_at: row.paused_at,
        review_hold_versions: Array.isArray(row.review_hold_versions)
          ? row.review_hold_versions.filter((v): v is string => typeof v === 'string')
          : [],
      }
    : null,
  ).catch((error: unknown) => {
    logPgError(c, 'channel_post_existing_channel', error)
    throw error
  })

  if (body.create_only) {
    if (!(await checkPermission(c, 'app.create_channel', { appId: body.app_id }))) {
      throw simpleError('cannot_access_app', 'You can\'t access this app', { app_id: body.app_id })
    }
    if (existingChannel) {
      throw quickError(
        409,
        'channel_exists',
        'Channel already exists',
        { app_id: body.app_id, channel: body.channel, exists: true },
        undefined,
        { alert: false },
      )
    }
  }
  else if (existingChannel) {
    const canUpdateChannel = await checkPermission(c, 'channel.update_settings', { appId: body.app_id, channelId: existingChannel.id })
    if (!canUpdateChannel) {
      throw simpleError('cannot_access_app', 'You can\'t access this app', { app_id: body.app_id, channel: body.channel })
    }
  }
  else if (!(await checkPermission(c, 'app.create_channel', { appId: body.app_id }))) {
    throw simpleError('cannot_access_app', 'You can\'t access this app', { app_id: body.app_id })
  }
  // A public/default channel changes the app's delivery configuration. Preview
  // keys may bootstrap private channels only, so they cannot create or flip one
  // to public without app.update_settings. Retaining an already-public channel
  // stays channel-scoped, matching the UPDATE trigger boundary.
  const isPublicizing = body.public === true && existingChannel?.public !== true
  if (isPublicizing && !(await checkPermission(c, 'app.update_settings', { appId: body.app_id }))) {
    throw simpleError('cannot_access_app', 'Making a channel public (the default channel) requires the app.update_settings permission on this app', { app_id: body.app_id, channel: body.channel, required_permission: 'app.update_settings' })
  }
  const ownerOrg = await getAppOwnerOrg(pg, body.app_id).catch(() => null)
  const org = ownerOrg ? { owner_org: ownerOrg } : null
  if (!org) {
    throw simpleError('invalid_app_id', 'You can\'t access this app', { app_id: body.app_id })
  }

  const existingChannelVersion = existingChannel?.version ?? null
  const existingRolloutVersion = existingChannel?.rollout_version ?? null
  const existingChannelId = existingChannel?.id ?? null
  let requestedVersionId: number | null | undefined
  let requestedVersionName: string | null = null
  if (body.version !== undefined) {
    const requestedVersion = body.version && !isInternalVersionName(body.version) ? body.version : null
    if (existingChannel) {
      // Do not inspect the current or requested bundle until promotion is proven: a
      // settings-only key can lack channel.read and must not gain a bundle oracle.
      if (!(await checkPermission(c, 'channel.promote_bundle', { appId: body.app_id, channelId: existingChannel.id }))) {
        throw simpleError('cannot_access_app', 'You can\'t access this app', { app_id: body.app_id, channel: body.channel })
      }
      requestedVersionId = requestedVersion
        ? await findVersion(c, pg, body.app_id, requestedVersion, org.owner_org)
        : null
    }
    else {
      // A new channel receives its scoped lifecycle binding from the database
      // trigger. Its channel-scoped promotion permission is checked after insert,
      // before the service-role version lookup below.
      requestedVersionName = requestedVersion
    }
  }
  const inferredElectron = body.electron ?? (body.public && body.ios !== body.android ? false : undefined)
  if (body.rolloutPercentage != null && (!Number.isFinite(body.rolloutPercentage) || body.rolloutPercentage < 0 || body.rolloutPercentage > 100)) {
    throw simpleError('invalid_rollout_percentage', 'Rollout percentage must be between 0 and 100', { rolloutPercentage: body.rolloutPercentage })
  }
  const rolloutPercentageBps = body.rolloutPercentageBps ?? (body.rolloutPercentage == null ? undefined : Math.round(body.rolloutPercentage * 100))
  validateIntegerRange(rolloutPercentageBps, 'rolloutPercentageBps', 0, 10000)
  validateIntegerRange(body.rolloutCacheTtlSeconds, 'rolloutCacheTtlSeconds', 60, 31536000)
  validateIntegerRange(body.autoPauseWindowMinutes, 'autoPauseWindowMinutes', 1, 10080)
  validateIntegerRange(body.autoPauseFailureRateBps, 'autoPauseFailureRateBps', 0, 10000)
  validateConfidence(body.autoPauseConfidence)
  validateIntegerRange(body.autoPauseMinAttempts, 'autoPauseMinAttempts', 0, Number.MAX_SAFE_INTEGER)
  validateIntegerRange(body.autoPauseMinFailures, 'autoPauseMinFailures', 0, Number.MAX_SAFE_INTEGER)
  validateIntegerRange(body.autoPauseCooldownMinutes, 'autoPauseCooldownMinutes', 0, 10080)
  if (body.autoPauseAction && !['pause', 'rollback', 'notify'].includes(body.autoPauseAction)) {
    throw simpleError('invalid_auto_pause_action', 'Auto-pause action must be pause, rollback, or notify', { autoPauseAction: body.autoPauseAction })
  }
  const updatePackages = ['all', 'zip', 'delta', 'zip_from_builtin', 'delta_from_builtin'] as const
  if (body.updatePackage != null && !updatePackages.includes(body.updatePackage)) {
    throw simpleError('invalid_update_package', 'Update package must be all, zip, delta, zip_from_builtin, or delta_from_builtin', { updatePackage: body.updatePackage })
  }
  const disableAutoUpdates = ['major', 'minor', 'patch', 'version_number', 'none'] as const
  if (body.disableAutoUpdate != null) {
    // The CLI and docs call the version_number strategy "metadata"; accept that alias here.
    if ((body.disableAutoUpdate as string) === 'metadata')
      body.disableAutoUpdate = 'version_number'
    if (!disableAutoUpdates.includes(body.disableAutoUpdate)) {
      throw simpleError('invalid_disable_auto_update', 'Disable auto update must be major, minor, patch, version_number, metadata, or none', { disableAutoUpdate: body.disableAutoUpdate })
    }
  }
  const disablesRollout = body.rolloutEnabled === false && !body.rollback && !body.promoteToStable && !body.advanceRollout
  // Clearing rollout_version (disable unlink / explicit target / rollback / promote) is gated by the DB trigger with channel.promote_bundle.
  const changesRolloutTarget = body.rolloutVersion !== undefined
    || !!body.rollback
    || !!body.promoteToStable
    || !!body.advanceRollout
    || (disablesRollout && existingRolloutVersion != null)
  if (changesRolloutTarget) {
    if (existingChannelId === null) {
      throw simpleError('cannot_find_channel', 'Cannot find channel', { app_id: body.app_id, channel: body.channel })
    }
    if (!(await checkPermission(c, 'channel.promote_bundle', { appId: body.app_id, channelId: existingChannelId }))) {
      throw simpleError('cannot_promote_bundle', 'You can\'t promote bundles on this channel', { app_id: body.app_id, channel: body.channel, channelId: existingChannelId })
    }
  }
  if (body.rolloutVersion && !body.advanceRollout && (
    (body.version === undefined && existingChannelVersion === null) || body.version === null || body.version === 'unknown'
  )) {
    throw simpleError('missing_stable_version', 'Cannot set rollout target without a stable bundle', { app_id: body.app_id, channel: body.channel })
  }
  const rolloutPausedAt = body.rolloutPausedAt !== undefined
    ? body.rolloutPausedAt
    : body.rolloutPaused == null ? undefined : body.rolloutPaused ? new Date().toISOString() : null

  if (body.paused != null && typeof body.paused !== 'boolean')
    throw simpleError('invalid_paused', 'paused must be a boolean', { paused: body.paused })
  // Keep the original pause timestamp when an already-paused channel is paused again.
  const pausedAt = body.paused == null
    ? undefined
    : body.paused ? (existingChannel?.paused_at ?? new Date().toISOString()) : null

  const hasExplicitHoldList = body.reviewHoldVersions !== undefined
  const hasHoldDelta = body.holdNativeVersion !== undefined || body.releaseNativeVersion !== undefined
  if (hasExplicitHoldList && hasHoldDelta) {
    throw simpleError('invalid_review_hold_versions', 'Cannot combine reviewHoldVersions with holdNativeVersion or releaseNativeVersion')
  }
  let reviewHoldVersions: string[] | undefined
  if (hasExplicitHoldList) {
    if (!Array.isArray(body.reviewHoldVersions)) {
      throw simpleError('invalid_review_hold_versions', 'reviewHoldVersions must be an array of version strings', { reviewHoldVersions: body.reviewHoldVersions })
    }
    for (const raw of body.reviewHoldVersions) {
      if (!normalizeReviewHoldVersion(raw)) {
        throw simpleError('invalid_review_hold_versions', 'Each review hold version must be a non-empty string without whitespace (max 64 chars)', { value: raw })
      }
    }
    reviewHoldVersions = normalizeReviewHoldVersions(body.reviewHoldVersions)
    if (reviewHoldVersions.length > MAX_REVIEW_HOLD_VERSIONS) {
      throw simpleError('invalid_review_hold_versions', `reviewHoldVersions cannot contain more than ${MAX_REVIEW_HOLD_VERSIONS} versions`, { count: reviewHoldVersions.length })
    }
  }
  else if (hasHoldDelta) {
    const holdToAdd = body.holdNativeVersion === undefined ? null : normalizeReviewHoldVersion(body.holdNativeVersion)
    if (body.holdNativeVersion !== undefined && !holdToAdd) {
      throw simpleError('invalid_review_hold_versions', 'holdNativeVersion must be a non-empty string without whitespace (max 64 chars)', { holdNativeVersion: body.holdNativeVersion })
    }
    const holdToRemove = body.releaseNativeVersion === undefined ? null : normalizeReviewHoldVersion(body.releaseNativeVersion)
    if (body.releaseNativeVersion !== undefined && !holdToRemove) {
      throw simpleError('invalid_review_hold_versions', 'releaseNativeVersion must be a non-empty string without whitespace (max 64 chars)', { releaseNativeVersion: body.releaseNativeVersion })
    }
    const currentHolds = normalizeReviewHoldVersions(existingChannel?.review_hold_versions ?? [])
    const afterRelease = holdToRemove
      ? currentHolds.filter(entry => !isNativeVersionOnReviewHold([entry], holdToRemove))
      : currentHolds
    const nextHolds = holdToAdd && !isNativeVersionOnReviewHold(afterRelease, holdToAdd)
      ? [...afterRelease, holdToAdd]
      : afterRelease
    if (nextHolds.length > MAX_REVIEW_HOLD_VERSIONS) {
      throw simpleError('invalid_review_hold_versions', `reviewHoldVersions cannot contain more than ${MAX_REVIEW_HOLD_VERSIONS} versions`, { count: nextHolds.length })
    }
    reviewHoldVersions = nextHolds
  }

  const channel: Database['public']['Tables']['channels']['Insert'] = {
    created_by: apikey.user_id,
    app_id: body.app_id,
    name: body.channel,
    ...(body.public == null ? {} : { public: body.public }),
    ...(body.disableAutoUpdateUnderNative == null ? {} : { disable_auto_update_under_native: body.disableAutoUpdateUnderNative }),
    ...(body.disableAutoUpdate == null ? {} : { disable_auto_update: body.disableAutoUpdate }),
    ...(body.updatePackage == null ? {} : { update_package: body.updatePackage }),
    ...(body.allow_device_self_set == null ? {} : { allow_device_self_set: body.allow_device_self_set }),
    ...(body.allow_emulator == null ? {} : { allow_emulator: body.allow_emulator }),
    ...(body.allow_device == null ? {} : { allow_device: body.allow_device }),
    ...(body.allow_dev == null ? {} : { allow_dev: body.allow_dev }),
    ...(body.allow_prod == null ? {} : { allow_prod: body.allow_prod }),
    ...(pausedAt === undefined ? {} : { paused_at: pausedAt }),
    ...(reviewHoldVersions === undefined ? {} : { review_hold_versions: reviewHoldVersions }),
    ...(body.ios == null ? {} : { ios: body.ios }),
    ...(body.android == null ? {} : { android: body.android }),
    ...(inferredElectron == null ? {} : { electron: inferredElectron }),
    ...(rolloutPercentageBps == null ? {} : { rollout_percentage_bps: rolloutPercentageBps }),
    ...(body.rolloutEnabled == null ? {} : { rollout_enabled: body.rolloutEnabled }),
    ...(body.rolloutCacheTtlSeconds == null ? {} : { rollout_cache_ttl_seconds: body.rolloutCacheTtlSeconds }),
    ...(body.rolloutPauseReason === undefined ? {} : { rollout_pause_reason: body.rolloutPauseReason }),
    ...(rolloutPausedAt === undefined ? {} : { rollout_paused_at: rolloutPausedAt, ...(rolloutPausedAt ? {} : { rollout_pause_reason: null }) }),
    ...(body.autoPauseEnabled == null ? {} : { auto_pause_enabled: body.autoPauseEnabled }),
    ...(body.autoPauseWindowMinutes == null ? {} : { auto_pause_window_minutes: body.autoPauseWindowMinutes }),
    ...(body.autoPauseFailureRateBps === undefined ? {} : { auto_pause_failure_rate_bps: body.autoPauseFailureRateBps }),
    ...(body.autoPauseConfidence == null ? {} : { auto_pause_confidence: body.autoPauseConfidence as any }),
    ...(body.autoPauseMinAttempts === undefined ? {} : { auto_pause_min_attempts: body.autoPauseMinAttempts }),
    ...(body.autoPauseMinFailures === undefined ? {} : { auto_pause_min_failures: body.autoPauseMinFailures }),
    ...(body.autoPauseAction == null ? {} : { auto_pause_action: body.autoPauseAction }),
    ...(body.autoPauseCooldownMinutes == null ? {} : { auto_pause_cooldown_minutes: body.autoPauseCooldownMinutes }),
    version: null,
    owner_org: org.owner_org,
  }
  if (body.version === undefined) {
    channel.version = existingChannelVersion
  }
  else if (existingChannel) {
    channel.version = requestedVersionId ?? null
  }

  if (body.rolloutVersion !== undefined) {
    channel.rollout_version = body.rolloutVersion ? await resolveVersion(c, pg, body.app_id, body.rolloutVersion, org.owner_org) : null
  }

  if (body.rollback) {
    channel.rollout_version = null
    channel.rollout_enabled = false
    channel.rollout_percentage_bps = 0
    channel.rollout_paused_at = null
    channel.rollout_pause_reason = null
  }

  if (body.advanceRollout) {
    const promotedVersion = existingRolloutVersion
    if (!promotedVersion) {
      throw simpleError('missing_rollout_version', 'Cannot advance without a rollout version', { app_id: body.app_id, channel: body.channel })
    }
    if (!channel.rollout_version) {
      throw simpleError('missing_rollout_version', 'Cannot advance without a new rollout target', { app_id: body.app_id, channel: body.channel })
    }
    channel.version = promotedVersion
    if (body.rolloutEnabled == null)
      channel.rollout_enabled = true
    channel.rollout_paused_at = null
    channel.rollout_pause_reason = null
  }
  else if (body.promoteToStable) {
    const promotedVersion = channel.rollout_version ?? existingRolloutVersion
    if (!promotedVersion) {
      throw simpleError('missing_rollout_version', 'Cannot promote without a rollout version', { app_id: body.app_id, channel: body.channel })
    }
    channel.version = promotedVersion
    channel.rollout_version = null
    channel.rollout_enabled = false
    channel.rollout_percentage_bps = 0
    channel.rollout_paused_at = null
    channel.rollout_pause_reason = null
  }

  // Disabling progressive rollout always unlinks the second bundle (ignore any parallel rolloutVersion).
  if (disablesRollout) {
    channel.rollout_version = null
    channel.rollout_paused_at = null
    channel.rollout_pause_reason = null
  }

  if (!existingChannel && requestedVersionName) {
    const createdChannel = await createAndPromoteChannelInTransaction(c, channel, requestedVersionName, apikey)
    return c.json({ ...BRES, ...createdChannel })
  }

  try {
    await updateOrCreateChannel(c, channel, existingChannelId, body.version === undefined && !body.promoteToStable && !body.advanceRollout)
  }
  catch (error) {
    throwIfChannelUpdatePackageMismatch(error)
    throw error
  }
  return c.json(BRES)
}
