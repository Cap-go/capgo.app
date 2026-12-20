import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../../utils/hono.ts'
import type { Database } from '../../utils/supabase.types.ts'
import { HTTPException } from 'hono/http-exception'
import { BRES, simpleError } from '../../utils/hono.ts'
import { beginWriteTransaction, checkoutPgClient, closeClient, getPgClient, logPgError, releasePgClient } from '../../utils/pg.ts'
import { apikeyPrincipal, setRequestApikeyHeader, withRlsContext } from '../../utils/pg_rls.ts'
import { checkPermission } from '../../utils/rbac.ts'
import { limit, where } from '../../utils/reylo_clauses.ts'
import { atMostOne } from '../../utils/reylo_rows.ts'
import { lockRbacOrg } from '../../utils/shared_queries/ops.generated.ts'
import { channelsRef } from '../../utils/shared_queries/tenancy.generated.ts'
import { isValidAppId } from '../../utils/utils.ts'
import {
  acquireBundlesAdvisoryXactLocks,
  checkBundlesLinkedElsewhere,
  checkChannelDeletePermissionDirect,
  deleteChannelByIdAndApp,
  deleteChannelByIdAppName,
  findPreviewChannelBindingForKeyShare,
  lockActivePreviewBundles,
  lockAppOwnerOrg,
  lockBundlesForUpdateOrdered,
  lockPreviewChannelByName,
  softDeletePreviewBundles,
} from '../app_queries.generated.ts'

export interface ChannelSet {
  app_id: string
  channel: string
  version?: string
  public?: boolean
  disableAutoUpdateUnderNative?: boolean
  disableAutoUpdate?: Database['public']['Enums']['disable_update']
  ios?: boolean
  android?: boolean
  allow_device_self_set?: boolean
  allow_emulator?: boolean
  allow_device?: boolean
  allow_dev?: boolean
  allow_prod?: boolean
  delete_bundle?: boolean
}

interface PgQueryClient {
  query: <TRow = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<{ rowCount?: number | null, rows: TRow[] }>
}

interface PreviewChannelRow {
  id: number
  app_id: string
  owner_org: string
  rbac_id: string
  version: number | null
  rollout_version: number | null
}

function getEffectiveApikey(c: Context<MiddlewareKeyVariables>, apikey: Database['public']['Tables']['apikeys']['Row']) {
  const effectiveApikey = apikey.key ?? c.get('capgkey')
  if (!effectiveApikey) {
    throw simpleError('cannot_access_app', 'You can\'t access this app')
  }
  return effectiveApikey
}

async function loadPreviewChannelForUpdate(dbClient: PgQueryClient, body: ChannelSet): Promise<PreviewChannelRow | null> {
  const row = await lockPreviewChannelByName.run(dbClient, {
    appId: body.app_id,
    channel: body.channel,
  })
  if (!row)
    return null
  return {
    id: Number(row.id),
    app_id: row.app_id,
    owner_org: row.owner_org,
    rbac_id: row.rbac_id,
    version: row.version !== null ? Number(row.version) : null,
    rollout_version: row.rollout_version !== null ? Number(row.rollout_version) : null,
  }
}

async function loadPreviewChannelOwner(dbClient: PgQueryClient, body: ChannelSet) {
  const channel = atMostOne(await channelsRef.extend(
    where`${channelsRef.$app_id} = ${body.app_id}`,
    where`${channelsRef.$name} = ${body.channel}`,
  ).run(dbClient))
  return channel ? { owner_org: channel.owner_org } : null
}

async function loadPreviewAppForUpdate(dbClient: PgQueryClient, appId: string) {
  return await lockAppOwnerOrg.run(dbClient, { appId })
}

async function lockPreviewBundleLifecycle(dbClient: PgQueryClient, versionIds: number[]) {
  const orderedVersionIds = [...new Set(versionIds)].sort((left, right) => left - right)
  if (orderedVersionIds.length === 0)
    return
  // Match public.lock_channel_bundle_lifecycle: lock app_versions FOR UPDATE in id order
  // before taking pg_advisory_xact_lock so preview deletion cannot deadlock with promotions.
  await lockBundlesForUpdateOrdered.run(dbClient, { versionIds: orderedVersionIds })
  await acquireBundlesAdvisoryXactLocks.run(dbClient, { versionIds: orderedVersionIds })
}

async function assertPreviewChannelDeletePermission(
  c: Context<MiddlewareKeyVariables>,
  dbClient: PgQueryClient,
  body: ChannelSet,
  apikey: Database['public']['Tables']['apikeys']['Row'],
  effectiveApikey: string,
  channel: PreviewChannelRow,
) {
  if (!(await checkPermission(c, 'channel.delete', { appId: body.app_id, channelId: channel.id }))) {
    throw simpleError('cannot_access_app', 'You can\'t access this app', { app_id: body.app_id, channel_id: channel.id })
  }

  const permission = await checkChannelDeletePermissionDirect.run(dbClient, {
    userId: apikey.user_id,
    ownerOrg: channel.owner_org,
    appId: body.app_id,
    channelId: channel.id,
    effectiveApikey,
  })
  if (permission.allowed !== true) {
    throw simpleError('cannot_access_app', 'You can\'t access this app', { app_id: body.app_id, channel_id: channel.id })
  }

  const binding = apikey.rbac_id
    ? await findPreviewChannelBindingForKeyShare.run(dbClient, {
        apikeyRbacId: apikey.rbac_id,
        ownerOrg: channel.owner_org,
        channelRbacId: channel.rbac_id,
      })
    : null
  if (!binding) {
    throw simpleError('cannot_access_app', 'You can\'t access this app', { app_id: body.app_id, channel_id: channel.id })
  }
}

async function deletePreviewChannelAndBundle(
  c: Context<MiddlewareKeyVariables>,
  body: ChannelSet,
  apikey: Database['public']['Tables']['apikeys']['Row'],
) {
  const effectiveApikey = getEffectiveApikey(c, apikey)
  const pgClient = await getPgClient(c)
  let dbClient: PgQueryClient | null = null
  let transactionStarted = false

  try {
    dbClient = await checkoutPgClient(pgClient)
    await beginWriteTransaction(dbClient)
    transactionStarted = true

    const expectedChannel = await loadPreviewChannelOwner(dbClient, body)
    if (!expectedChannel) {
      throw simpleError('cannot_find_channel', 'Cannot find channel')
    }

    // Keep the organization, app, channel, then bundle lock order. Org deletion
    // takes the org lock before its cascades, and app transfers update the app
    // before versions and channels. The initial lookup stays unlocked to avoid a cycle.
    await lockRbacOrg.run(dbClient, { orgId: expectedChannel.owner_org })

    const app = await loadPreviewAppForUpdate(dbClient, body.app_id)
    if (!app) {
      throw simpleError('cannot_find_channel', 'Cannot find channel')
    }
    if (app.owner_org !== expectedChannel.owner_org) {
      throw simpleError('cannot_access_app', 'You can\'t access this app', { app_id: body.app_id })
    }

    const channel = await loadPreviewChannelForUpdate(dbClient, body)
    if (!channel) {
      throw simpleError('cannot_find_channel', 'Cannot find channel')
    }
    if (channel.owner_org !== app.owner_org) {
      throw simpleError('cannot_access_app', 'You can\'t access this app', { app_id: body.app_id, channel_id: channel.id })
    }

    await assertPreviewChannelDeletePermission(c, dbClient, body, apikey, effectiveApikey, channel)

    const versionIds = [...new Set([channel.version, channel.rollout_version].filter((version): version is number => version !== null))]
    await lockPreviewBundleLifecycle(dbClient, versionIds)
    const versions = versionIds.length === 0
      ? []
      : await lockActivePreviewBundles.run(dbClient, {
          versionIds,
          appId: channel.app_id,
          ownerOrg: channel.owner_org,
        })

    if (versions.some(version => version.created_by_apikey_rbac_id !== apikey.rbac_id)) {
      throw simpleError('cannot_delete_preview_bundle', 'This API key can only delete its own preview bundle')
    }

    const activeVersionIds = versions.map(version => Number(version.id))
    if (activeVersionIds.length > 0) {
      const linkedElsewhere = await checkBundlesLinkedElsewhere.run(dbClient, {
        versionIds: activeVersionIds,
        appId: channel.app_id,
        excludeChannelId: channel.id,
      })
      if (linkedElsewhere) {
        throw simpleError('cannot_delete_linked_version', 'Cannot delete a bundle linked to another channel')
      }
    }

    await setRequestApikeyHeader(dbClient, effectiveApikey)

    const deletedChannel = await deleteChannelByIdAndApp.run(dbClient, {
      channelId: channel.id,
      appId: channel.app_id,
    })
    if (!deletedChannel) {
      throw new Error('Preview channel deletion affected 0 rows')
    }

    if (activeVersionIds.length > 0) {
      const deletedVersions = await softDeletePreviewBundles.run(dbClient, {
        versionIds: activeVersionIds,
        appId: channel.app_id,
        ownerOrg: channel.owner_org,
        apikeyRbacId: apikey.rbac_id!,
      })
      if (deletedVersions.length !== activeVersionIds.length) {
        throw new Error('Preview bundle deletion affected an unexpected number of rows')
      }
    }

    await dbClient.query('COMMIT')
  }
  catch (error) {
    if (dbClient && transactionStarted) {
      try {
        await dbClient.query('ROLLBACK')
      }
      catch {
        // Preserve the original error when rollback itself fails.
      }
    }
    if (error instanceof HTTPException)
      throw error
    logPgError(c, 'delete_preview_channel_and_bundle', error)
    throw simpleError('cannot_delete_preview_bundle', 'Cannot delete this preview channel and bundle')
  }
  finally {
    releasePgClient(pgClient, dbClient)
    await closeClient(c, pgClient)
  }
}

export async function deleteChannel(c: Context<MiddlewareKeyVariables>, body: ChannelSet, apikey: Database['public']['Tables']['apikeys']['Row']): Promise<Response> {
  if (!body.app_id) {
    throw simpleError('missing_app_id', 'Missing app_id', { body })
  }
  if (!isValidAppId(body.app_id)) {
    throw simpleError('invalid_app_id', 'App ID must be a reverse domain string', { app_id: body.app_id })
  }
  if (!body.channel) {
    throw simpleError('missing_channel_name', 'You must provide a channel name')
  }

  if (body.delete_bundle === true) {
    await deletePreviewChannelAndBundle(c, body, apikey)
    return c.json(BRES)
  }

  const principal = apikeyPrincipal(c, apikey.key)

  // Search for the exact channel before checking its channel-scoped permission.
  let dataChannel: { id: number } | null = null
  let dbError: unknown = null
  try {
    const row = await withRlsContext(c, principal, async client => atMostOne(await channelsRef.extend(
      where`${channelsRef.$app_id} = ${body.app_id}`,
      where`${channelsRef.$name} = ${body.channel}`,
      limit(2),
    ).run(client)))
    dataChannel = row ? { id: Number(row.id) } : null
  }
  catch (error) {
    dbError = error
  }
  if (dbError || !dataChannel) {
    throw simpleError('cannot_find_channel', 'Cannot find channel', { supabaseError: dbError })
  }
  const channelId = dataChannel.id

  if (!(await checkPermission(c, 'channel.delete', { appId: body.app_id, channelId }))) {
    throw simpleError('cannot_access_app', 'You can\'t access this app', { app_id: body.app_id, channel_id: channelId })
  }

  let deletedChannel: { id: bigint } | null = null
  let deleteError: unknown = null
  try {
    deletedChannel = await withRlsContext(c, principal, client =>
      deleteChannelByIdAppName.run(client, { channelId, appId: body.app_id, name: body.channel }))
  }
  catch (error) {
    deleteError = error
  }

  if (deleteError || !deletedChannel) {
    throw simpleError('cannot_delete_channel', 'Cannot delete channel', { supabaseError: deleteError })
  }

  return c.json(BRES)
}
