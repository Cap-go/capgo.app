import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../../utils/hono.ts'
import type { RlsPrincipal } from '../../utils/pg_rls.ts'
import type { Database } from '../../utils/supabase.types.ts'
import type { DeviceLink } from './delete.ts'
import { syncLegacyChannelSelfOverrideForDevice } from '../../utils/channelSelfStore.ts'
import { BRES, quickError, simpleError } from '../../utils/hono.ts'
import { isTransientDatabaseError, readPgErrorCode } from '../../utils/pg_errors.ts'
import { apikeyPrincipal, queryJson, withRlsContext } from '../../utils/pg_rls.ts'
import { checkPermission } from '../../utils/rbac.ts'
import { updateOrCreateChannelDevice } from '../../utils/supabase.ts'
import { isValidAppId } from '../../utils/utils.ts'

const LEGACY_CHANNEL_DEVICE_WHERE = `app_id = $1 AND device_id <> $2 AND (device_id = $3 OR LOWER(BTRIM(device_id, E' \\t\\r\\n')) = $2)`

async function ensureCanReconcileLegacyOverrides(
  c: Context<MiddlewareKeyVariables, any, object>,
  principal: RlsPrincipal,
  params: { appId: string, targetChannelId: number, targetChannelName: string, rawDeviceId: string, normalizedDeviceId: string },
) {
  let legacyChannelIds: number[] = []
  try {
    const legacyRows = await withRlsContext(c, principal, client => queryJson<{ channel_id: number }>(
      client,
      `SELECT DISTINCT channel_id FROM public.channel_devices WHERE ${LEGACY_CHANNEL_DEVICE_WHERE}`,
      [params.appId, params.normalizedDeviceId, params.rawDeviceId],
    ))
    legacyChannelIds = legacyRows
      .map(row => row.channel_id)
      .filter(channelId => typeof channelId === 'number' && channelId !== params.targetChannelId)
  }
  catch (error) {
    throw quickError(500, 'channel_device_error', 'Error checking legacy channel override', {}, error)
  }

  for (const legacyChannelId of legacyChannelIds) {
    if (!(await checkPermission(c, 'channel.manage_forced_devices', { appId: params.appId, channelId: legacyChannelId }))) {
      throw quickError(403, 'cannot_access_channel', 'You can\'t manage forced devices for the device\'s existing channel', {
        app_id: params.appId,
        channel: params.targetChannelName,
      })
    }
  }
}

async function reconcileLegacyOverrides(
  c: Context<MiddlewareKeyVariables, any, object>,
  principal: RlsPrincipal,
  params: { appId: string, targetChannelName: string, rawDeviceId: string, normalizedDeviceId: string },
) {
  let hasRemainingLegacyRows = false
  try {
    hasRemainingLegacyRows = await withRlsContext(c, principal, async (client) => {
      await client.query(
        `DELETE FROM public.channel_devices WHERE ${LEGACY_CHANNEL_DEVICE_WHERE}`,
        [params.appId, params.normalizedDeviceId, params.rawDeviceId],
      )
      const remaining = await client.query(
        `SELECT 1 FROM public.channel_devices WHERE ${LEGACY_CHANNEL_DEVICE_WHERE} LIMIT 1`,
        [params.appId, params.normalizedDeviceId, params.rawDeviceId],
      )
      return (remaining.rows?.length ?? 0) > 0
    })
  }
  catch (error) {
    throw quickError(500, 'channel_device_error', 'Error reconciling legacy channel override', {}, error)
  }
  if (hasRemainingLegacyRows) {
    throw quickError(403, 'cannot_access_channel', 'You can\'t manage forced devices for the device\'s existing channel', {
      app_id: params.appId,
      channel: params.targetChannelName,
    })
  }
}

export async function post(c: Context<MiddlewareKeyVariables, any, object>, body: DeviceLink, apikey: Database['public']['Tables']['apikeys']['Row']) {
  if (!body.device_id || !body.app_id) {
    throw simpleError('missing_device_id_or_app_id', 'Missing device_id or app_id', { body })
  }

  if (typeof body.device_id !== 'string' || !body.device_id.trim() || body.device_id.includes('\0')) {
    throw simpleError('invalid_device_id', 'Invalid device_id')
  }
  const normalizedDeviceId = body.device_id.trim().toLowerCase()

  if (typeof body.app_id !== 'string' || !isValidAppId(body.app_id)) {
    throw simpleError('invalid_app_id', 'App ID must be a reverse domain string', { app_id: body.app_id })
  }

  if ((body as any).version_id) {
    throw simpleError('invalid_version_id', 'Cannot set version to device, use channel instead')
  }

  if (body.channel !== undefined && body.channel !== null && (typeof body.channel !== 'string' || body.channel.includes('\0'))) {
    throw simpleError('invalid_channel', 'Invalid channel')
  }

  const effectiveApikey = apikey.key ?? (c.get('capgkey') as string)
  const principal = apikeyPrincipal(c, effectiveApikey)

  // if channel set channel_override to it
  if (body.channel) {
    // get channel by name through the caller's RBAC-visible scope
    let dataChannel: { id: number, public: boolean, owner_org: string } | null = null
    let dbError: unknown = null
    try {
      const rows = await withRlsContext(c, principal, client => queryJson<{ id: number, public: boolean, owner_org: string }>(
        client,
        'SELECT id, public, owner_org FROM public.channels WHERE app_id = $1 AND name = $2 LIMIT 2',
        [body.app_id, body.channel],
      ))
      dataChannel = rows.length === 1 ? rows[0] : null
    }
    catch (error) {
      dbError = error
    }
    if (dbError && isTransientDatabaseError(dbError)) {
      throw quickError(500, 'channel_lookup_error', 'Error loading channel', {}, dbError)
    }
    if (dbError || !dataChannel) {
      throw quickError(404, 'channel_not_found', 'Cannot find channel')
    }

    if (!(await checkPermission(c, 'channel.manage_forced_devices', { appId: body.app_id, channelId: dataChannel.id }))) {
      throw simpleError('cannot_access_channel', 'You can\'t manage forced devices for this channel', { app_id: body.app_id, channel: body.channel })
    }

    if (dataChannel.public) {
      throw simpleError('public_channel_override', 'Cannot set channel override for public channel')
    }
    await ensureCanReconcileLegacyOverrides(c, principal, {
      appId: body.app_id,
      targetChannelId: dataChannel.id,
      targetChannelName: body.channel,
      rawDeviceId: body.device_id,
      normalizedDeviceId,
    })
    const { error: channelDeviceError } = await updateOrCreateChannelDevice(c, {
      device_id: normalizedDeviceId,
      channel_id: dataChannel.id,
      app_id: body.app_id,
      owner_org: dataChannel.owner_org,
      // Public API override: never expires (only /channel_self rows are self-set).
      is_self_set: false,
    })
    if (channelDeviceError) {
      if (readPgErrorCode(channelDeviceError) === '23503')
        throw quickError(404, 'channel_not_found', 'Cannot find channel')
      throw quickError(500, 'channel_device_error', 'Error setting channel override', {}, channelDeviceError)
    }
    await reconcileLegacyOverrides(c, principal, {
      appId: body.app_id,
      targetChannelName: body.channel,
      rawDeviceId: body.device_id,
      normalizedDeviceId,
    })
    if (!(await syncLegacyChannelSelfOverrideForDevice(c, principal, {
      device_id: normalizedDeviceId,
      channel_id: dataChannel.id,
      app_id: body.app_id,
    }))) {
      throw quickError(500, 'channel_self_store_error', 'Error syncing channel override store')
    }
    return c.json(BRES)
  }

  // Auth context is already set by middlewareKey
  if (!(await checkPermission(c, 'app.manage_devices', { appId: body.app_id }))) {
    throw simpleError('cannot_access_app', 'You can\'t access this app', { app_id: body.app_id })
  }

  return c.json(BRES)
}
