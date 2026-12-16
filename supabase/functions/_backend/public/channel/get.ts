import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../../utils/hono.ts'
import type { Database } from '../../utils/supabase.types.ts'
import { simpleError } from '../../utils/hono.ts'
import { apikeyPrincipal, withRlsContext } from '../../utils/pg_rls.ts'
import { checkPermission } from '../../utils/rbac.ts'
import { fetchLimit, isValidAppId } from '../../utils/utils.ts'
import {
  getChannelWithVersionsByName,
  listChannelsWithVersions,
} from '../app_queries.generated.ts'

interface GetDevice {
  app_id: string
  channel?: string
  page?: number
}

type ChannelRow = Omit<Database['public']['Tables']['channels']['Row'], 'version'> & {
  rollout_version_info: { name: string, id: number } | null
  version: { name: string, id: number } | null
}

function normalizeChannelRow(row: listChannelsWithVersions.Row): ChannelRow {
  return {
    ...row,
    id: Number(row.id),
    rollout_version: row.rollout_version !== null ? Number(row.rollout_version) : null,
    auto_pause_confidence: Number(row.auto_pause_confidence),
  } as unknown as ChannelRow
}

async function getAll(c: Context, body: GetDevice, apikey: Database['public']['Tables']['apikeys']['Row']) {
  // GET callers send page as a query string; coerce so (page + 1) is not string concatenation.
  const requestedPage = Math.trunc(Number(body.page ?? 0))
  const fetchOffset = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 0
  const from = fetchOffset * fetchLimit
  const to = (fetchOffset + 1) * fetchLimit - 1
  const principal = apikeyPrincipal(c, apikey.key)
  let dataChannels: ChannelRow[] | null = null
  let dbError: unknown = null
  try {
    const rows = await withRlsContext(c, principal, client =>
      listChannelsWithVersions.run(client, { appId: body.app_id, limit: to - from + 1, offset: from }))
    dataChannels = rows.map(normalizeChannelRow)
  }
  catch (error) {
    dbError = error
  }
  if (dbError || !dataChannels) {
    throw simpleError('cannot_find_channels', 'Cannot find channels', { supabaseError: dbError })
  }
  return c.json(dataChannels.map((o) => {
    const { disable_auto_update_under_native, disable_auto_update, update_package, rollout_percentage_bps, rollout_enabled, rollout_paused_at, rollout_pause_reason, rollout_cache_ttl_seconds, paused_at, review_hold_versions, auto_pause_enabled, auto_pause_window_minutes, auto_pause_failure_rate_bps, auto_pause_confidence, auto_pause_min_attempts, auto_pause_min_failures, auto_pause_action, auto_pause_cooldown_minutes, auto_pause_last_triggered_at, auto_pause_last_checked_at, ...rest } = o
    return {
      ...rest,
      disableAutoUpdateUnderNative: disable_auto_update_under_native,
      disableAutoUpdate: disable_auto_update,
      updatePackage: update_package,
      rolloutPercentageBps: rollout_percentage_bps,
      rolloutEnabled: rollout_enabled,
      rolloutPausedAt: rollout_paused_at,
      rolloutPauseReason: rollout_pause_reason,
      rolloutCacheTtlSeconds: rollout_cache_ttl_seconds,
      pausedAt: paused_at,
      reviewHoldVersions: Array.isArray(review_hold_versions) ? review_hold_versions : [],
      autoPauseEnabled: auto_pause_enabled,
      autoPauseWindowMinutes: auto_pause_window_minutes,
      autoPauseFailureRateBps: auto_pause_failure_rate_bps,
      autoPauseConfidence: auto_pause_confidence,
      autoPauseMinAttempts: auto_pause_min_attempts,
      autoPauseMinFailures: auto_pause_min_failures,
      autoPauseAction: auto_pause_action,
      autoPauseCooldownMinutes: auto_pause_cooldown_minutes,
      autoPauseLastTriggeredAt: auto_pause_last_triggered_at,
      autoPauseLastCheckedAt: auto_pause_last_checked_at,
    }
  }))
}

async function getOne(c: Context, body: GetDevice, apikey: Database['public']['Tables']['apikeys']['Row']) {
  const principal = apikeyPrincipal(c, apikey.key)
  let dataChannel: ChannelRow | null = null
  let dbError: unknown = null
  try {
    const row = await withRlsContext(c, principal, client =>
      getChannelWithVersionsByName.run(client, { appId: body.app_id, name: body.channel! }))
    dataChannel = row ? normalizeChannelRow(row) : null
  }
  catch (error) {
    dbError = error
  }
  if (dbError || !dataChannel) {
    throw simpleError('cannot_find_version', 'Cannot find version', { supabaseError: dbError })
  }

  const { disable_auto_update_under_native, disable_auto_update, update_package, rollout_percentage_bps, rollout_enabled, rollout_paused_at, rollout_pause_reason, rollout_cache_ttl_seconds, paused_at, review_hold_versions, auto_pause_enabled, auto_pause_window_minutes, auto_pause_failure_rate_bps, auto_pause_confidence, auto_pause_min_attempts, auto_pause_min_failures, auto_pause_action, auto_pause_cooldown_minutes, auto_pause_last_triggered_at, auto_pause_last_checked_at, ...rest } = dataChannel
  const newObject = {
    ...rest,
    disableAutoUpdateUnderNative: disable_auto_update_under_native,
    disableAutoUpdate: disable_auto_update,
    updatePackage: update_package,
    rolloutPercentageBps: rollout_percentage_bps,
    rolloutEnabled: rollout_enabled,
    rolloutPausedAt: rollout_paused_at,
    rolloutPauseReason: rollout_pause_reason,
    rolloutCacheTtlSeconds: rollout_cache_ttl_seconds,
    pausedAt: paused_at,
    reviewHoldVersions: Array.isArray(review_hold_versions) ? review_hold_versions : [],
    autoPauseEnabled: auto_pause_enabled,
    autoPauseWindowMinutes: auto_pause_window_minutes,
    autoPauseFailureRateBps: auto_pause_failure_rate_bps,
    autoPauseConfidence: auto_pause_confidence,
    autoPauseMinAttempts: auto_pause_min_attempts,
    autoPauseMinFailures: auto_pause_min_failures,
    autoPauseAction: auto_pause_action,
    autoPauseCooldownMinutes: auto_pause_cooldown_minutes,
    autoPauseLastTriggeredAt: auto_pause_last_triggered_at,
    autoPauseLastCheckedAt: auto_pause_last_checked_at,
  }

  return c.json(newObject)
}

export async function get(c: Context<MiddlewareKeyVariables>, body: GetDevice, apikey: Database['public']['Tables']['apikeys']['Row']): Promise<Response> {
  if (!body.app_id) {
    throw simpleError('missing_app_id', 'Missing app_id', { body })
  }
  if (!isValidAppId(body.app_id)) {
    throw simpleError('invalid_app_id', 'App ID must be a reverse domain string', { app_id: body.app_id })
  }
  // Auth context is already set by middlewareKey
  if (!(await checkPermission(c, 'app.read_channels', { appId: body.app_id }))) {
    throw simpleError('cannot_access_app', 'You can\'t access this app', { app_id: body.app_id })
  }

  // get one channel or all channels
  if (body.channel) {
    return getOne(c, body, apikey)
  }
  return getAll(c, body, apikey)
}
