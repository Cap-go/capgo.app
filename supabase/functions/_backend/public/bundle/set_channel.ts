import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../../utils/hono.ts'
import type { Database } from '../../utils/supabase.types.ts'
import { HTTPException } from 'hono/http-exception'
import { throwIfChannelUpdatePackageMismatch } from '../../utils/channel_update_package.ts'
import { simpleError } from '../../utils/hono.ts'
import { beginWriteTransaction, checkoutPgClient, closeClient, getPgExecutor, getPgClient, logPgError, releasePgClient } from '../../utils/pg.ts'
import { checkPermissionPg } from '../../utils/rbac.ts'
import { advisoryXactLockById, setLocalConfig } from '../../utils/shared_queries/ops.generated.ts'
import { isValidAppId } from '../../utils/utils.ts'
import {
  lockActiveBundleName,
  lockChannelForBundleSet,
  updateChannelVersion as updateChannelVersionQuery,
} from '../app_queries.generated.ts'

export interface SetChannelBody {
  app_id: string
  version_id: number
  channel_id: number
}

export interface PgQueryClient {
  query: <TRow = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<{ rowCount?: number | null, rows: TRow[] }>
}

export interface SetChannelResult {
  channelName: string
  versionName: string
}

type PgSession = ReturnType<typeof getPgExecutor>

function validateSetChannelBody(body: SetChannelBody) {
  if (!body.app_id || !body.version_id || !body.channel_id) {
    throw simpleError('missing_required_fields', 'Missing required fields', { app_id: body.app_id, version_id: body.version_id, channel_id: body.channel_id })
  }

  if (!isValidAppId(body.app_id)) {
    throw simpleError('invalid_app_id', 'App ID must be a reverse domain string', { app_id: body.app_id })
  }
}

function getEffectiveApikey(c: Context<MiddlewareKeyVariables>, apikey: Database['public']['Tables']['apikeys']['Row']) {
  const effectiveApikey = apikey.key ?? c.get('capgkey')
  if (!effectiveApikey) {
    throw simpleError('cannot_set_bundle_to_channel', 'Cannot set bundle to channel', { error: 'Missing API key context for audit logging' })
  }
  return effectiveApikey
}

async function fetchTargetChannel(dbClient: PgQueryClient, body: SetChannelBody) {
  return await lockChannelForBundleSet.run(dbClient, {
    channelId: body.channel_id,
    appId: body.app_id,
  })
}

async function fetchVersionName(dbClient: PgQueryClient, body: SetChannelBody) {
  const version = await lockActiveBundleName.run(dbClient, {
    versionId: body.version_id,
    appId: body.app_id,
  })

  if (!version) {
    throw simpleError('cannot_find_version', 'Cannot find version')
  }
  return version.name
}

async function updateChannelVersion(dbClient: PgQueryClient, body: SetChannelBody, channelOwnerOrg: string) {
  const updated = await updateChannelVersionQuery.run(dbClient, {
    versionId: body.version_id,
    channelId: body.channel_id,
    appId: body.app_id,
    ownerOrg: channelOwnerOrg,
  })

  if (!updated) {
    throw new Error('Channel update affected 0 rows')
  }
}

export async function assertCanPromoteChannelInTransaction(
  c: Context<MiddlewareKeyVariables>,
  body: SetChannelBody,
  apikey: Database['public']['Tables']['apikeys']['Row'],
  dbClient: PgQueryClient,
  checkAppScope = false,
) {
  const pgSession = getPgExecutor(dbClient as unknown as Awaited<ReturnType<typeof getPgClient>>) as PgSession
  const canPromote = await checkPermissionPg(
    c,
    'channel.promote_bundle',
    checkAppScope ? { appId: body.app_id } : { appId: body.app_id, channelId: body.channel_id },
    pgSession,
    apikey.user_id,
    getEffectiveApikey(c, apikey),
  )

  if (!canPromote) {
    throw simpleError('cannot_access_app', 'You can\'t access this app', { app_id: body.app_id, channel_id: body.channel_id })
  }
}

export async function setChannelInTransaction(
  c: Context<MiddlewareKeyVariables>,
  body: SetChannelBody,
  apikey: Database['public']['Tables']['apikeys']['Row'],
  dbClient: PgQueryClient,
): Promise<SetChannelResult> {
  validateSetChannelBody(body)

  const channel = await fetchTargetChannel(dbClient, body)
  await assertCanPromoteChannelInTransaction(c, body, apikey, dbClient, channel === null)

  // Lock app_versions FOR UPDATE before pg_advisory_xact_lock to match
  // public.lock_channel_bundle_lifecycle and prevent lock-order deadlocks with deletes/cleanup.
  const versionName = await fetchVersionName(dbClient, body)
  await advisoryXactLockById.run(dbClient, { lockId: body.version_id })

  if (!channel) {
    throw simpleError('cannot_find_channel', 'Cannot find channel')
  }

  await setLocalConfig.run(dbClient, {
    name: 'request.headers',
    value: JSON.stringify({ capgkey: getEffectiveApikey(c, apikey) }),
  })
  await updateChannelVersion(dbClient, body, channel.owner_org)
  return { channelName: channel.name, versionName }
}

export async function setChannel(c: Context<MiddlewareKeyVariables>, body: SetChannelBody, apikey: Database['public']['Tables']['apikeys']['Row']): Promise<Response> {
  const pgClient = await getPgClient(c)
  let dbClient: PgQueryClient | null = null
  let transactionStarted = false
  let result: SetChannelResult | null = null
  try {
    dbClient = await checkoutPgClient(pgClient)
    await beginWriteTransaction(dbClient)
    transactionStarted = true
    result = await setChannelInTransaction(c, body, apikey, dbClient)
    await dbClient.query('COMMIT')
  }
  catch (error) {
    if (dbClient && transactionStarted) {
      try {
        await dbClient.query('ROLLBACK')
      }
      catch {
        // Ignore rollback failures to preserve the original database error.
      }
    }
    if (error instanceof HTTPException)
      throw error
    throwIfChannelUpdatePackageMismatch(error)
    logPgError(c, 'set_channel_update', error)
    throw simpleError('cannot_set_bundle_to_channel', 'Cannot set bundle to channel', { error: (error as Error)?.message })
  }
  finally {
    releasePgClient(pgClient, dbClient)
    await closeClient(c, pgClient)
  }

  return c.json({
    status: 'success',
    message: `Bundle ${result!.versionName} set to channel ${result!.channelName}`,
  })
}
