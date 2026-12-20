import type { Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { createHono, parseBody, quickError, simpleError, useCors } from '../utils/hono.ts'
import { middlewareAuth } from '../utils/hono_jwt.ts'
import { cloudlogErr, serializeError } from '../utils/logging.ts'
import { closeClient, getPgExecutor, getPgClient, releasePgClient } from '../utils/pg.ts'
import { waitAuthPgRetryJitter } from '../utils/pg_auth_retry.ts'
import { isFreshPgClientRetryError } from '../utils/pg_errors.ts'
import { isLegacyChannelSelfStorePluginVersion } from '../utils/plugin_compatibility.ts'
import { checkPermission, checkPermissionsBatch } from '../utils/rbac.ts'
import { version } from '../utils/version.ts'
import { findLegacyPluginVersionsForApps, listSelfSetChannelsForOrg } from './queries.generated.ts'

// Majors whose channel self-store cutoff is x.34.0 (5, 6, 7; minors 0-33) are queried
// in find_legacy_plugin_versions_for_apps.sql, each seek using one index range on
// (app_id, plugin_version) and stopping at the first matching row.
const MAX_APPS = 100

export interface LegacyChannelSelfNoticeApp {
  app_id: string
  name: string | null
  channels: string[]
  plugin_versions: string[]
}

interface ChannelRow {
  app_id: string
  name: string | null
  channel_id: number
  channel_name: string
}

interface VersionRow {
  app_id: string
  plugin_version: string
}

function text(row: Record<string, unknown>, key: string): string {
  const value = row[key]
  return typeof value === 'string' ? value : ''
}

function channelId(value: unknown): number | null {
  if (typeof value !== 'bigint' && typeof value !== 'number' && (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)))
    return null
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
}

export function readableLegacyChannels<T extends { app_id: string, channel_id: number }>(
  rows: T[],
  allowedApps: ReadonlySet<string>,
  allowedChannelIds: ReadonlySet<number>,
): T[] {
  return rows.filter(row => allowedApps.has(row.app_id) && allowedChannelIds.has(row.channel_id))
}

export function pickLegacyChannelSelfApps(apps: LegacyChannelSelfNoticeApp[]): LegacyChannelSelfNoticeApp[] {
  return apps.flatMap((app) => {
    const pluginVersions = [...new Set(app.plugin_versions.filter(pluginVersion =>
      pluginVersion
      && pluginVersion !== '0.0.0'
      && isLegacyChannelSelfStorePluginVersion(pluginVersion),
    ))]
    if (!pluginVersions.length)
      return []
    return [{
      app_id: app.app_id,
      name: app.name,
      channels: app.channels,
      plugin_versions: pluginVersions,
    }]
  })
}

async function runLegacyChannelSelfRead<T>(
  c: Context,
  run: (pgSession: ReturnType<typeof getPgExecutor>) => Promise<T>,
): Promise<T> {
  const executeOnce = async () => {
    const pg = await getPgClient(c, true)
    try {
      return await run(getPgExecutor(pg, { logger: false }))
    }
    catch (error) {
      if (isFreshPgClientRetryError(error))
        releasePgClient(pg, pg, error instanceof Error ? error : true)
      throw error
    }
    finally {
      closeClient(c, pg)
    }
  }

  try {
    return await executeOnce()
  }
  catch (firstError) {
    if (!isFreshPgClientRetryError(firstError))
      throw firstError
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'legacy_channel_self retrying on fresh pg client',
      error: serializeError(firstError),
    })
    await waitAuthPgRetryJitter()
    return await executeOnce()
  }
}

function parseChannelRows(rows: Record<string, unknown>[]): ChannelRow[] {
  return rows.flatMap((row) => {
    const appId = text(row, 'app_id')
    const channelName = text(row, 'channel_name')
    const id = channelId(row.channel_id)
    if (!appId || !channelName || id === null)
      return []
    const name = text(row, 'name')
    return [{ app_id: appId, name: name || null, channel_id: id, channel_name: channelName }]
  })
}

function parseVersionRows(rows: Record<string, unknown>[]): VersionRow[] {
  const versionRows: VersionRow[] = []
  for (const row of rows) {
    const appId = text(row, 'app_id')
    const pluginVersion = text(row, 'plugin_version')
    if (!appId || !pluginVersion)
      continue
    versionRows.push({ app_id: appId, plugin_version: pluginVersion })
  }
  return versionRows
}

function buildLegacyChannelSelfApps(readableChannels: ChannelRow[], versionRows: VersionRow[]): LegacyChannelSelfNoticeApp[] {
  const byApp = new Map<string, LegacyChannelSelfNoticeApp>()
  for (const row of readableChannels) {
    const current = byApp.get(row.app_id) ?? {
      app_id: row.app_id,
      name: row.name,
      channels: [],
      plugin_versions: [],
    }
    if (!current.channels.includes(row.channel_name))
      current.channels.push(row.channel_name)
    byApp.set(row.app_id, current)
  }
  for (const row of versionRows) {
    const current = byApp.get(row.app_id)
    if (!current || current.plugin_versions.includes(row.plugin_version))
      continue
    current.plugin_versions.push(row.plugin_version)
  }
  return pickLegacyChannelSelfApps([...byApp.values()])
}

export const app = createHono('private/legacy_channel_self', version)
app.use('*', useCors)

app.post('/', middlewareAuth, async (c) => {
  const body = await parseBody<{ org_id?: string }>(c)
  const orgId = typeof body.org_id === 'string' ? body.org_id.trim() : ''
  if (!orgId)
    throw simpleError('missing_params', 'org_id is required')
  if (!z.uuid().safeParse(orgId).success)
    throw simpleError('invalid_body', 'Invalid body', { field: 'org_id' })
  if (!(await checkPermission(c, 'org.read', { orgId })))
    throw quickError(403, 'org_access_denied', 'You can\'t access this organization', { org_id: orgId })

  try {
    // Plain read-only queries stay Hyperdrive-cacheable and do not pin a
    // BEGIN READ ONLY transaction across the separate checkPermissionsBatch call.
    const channels = await runLegacyChannelSelfRead(c, pgSession => listSelfSetChannelsForOrg.run(pgSession, {
      orgId,
      limit: MAX_APPS * 20,
    }))
    const channelRows = parseChannelRows(channels)
    const appIds = [...new Set(channelRows.map(row => row.app_id))].slice(0, MAX_APPS)
    if (!appIds.length)
      return c.json({ apps: [] })

    const candidateChannels = channelRows.filter(row => appIds.includes(row.app_id))
    const allowed = await checkPermissionsBatch(c, [
      ...appIds.map(appId => ({
        permission: 'app.read_devices' as const,
        scope: { orgId, appId },
      })),
      ...candidateChannels.map(row => ({
        permission: 'channel.read' as const,
        scope: { orgId, appId: row.app_id, channelId: row.channel_id },
      })),
    ])
    const allowedApps = new Set(appIds.filter((_, index) => allowed[index]))
    const allowedChannelIds = new Set(candidateChannels.flatMap((row, index) =>
      allowed[appIds.length + index] ? [row.channel_id] : [],
    ))
    const readableChannels = readableLegacyChannels(candidateChannels, allowedApps, allowedChannelIds)
    const readableAppIds = [...new Set(readableChannels.map(row => row.app_id))]
    if (!readableAppIds.length)
      return c.json({ apps: [] })

    // One bounded index seek per app and legacy minor. Minors 0–33 are below
    // the x.34.0 cutoff, so a current 5.40.x fleet is never scanned.
    const versions = await runLegacyChannelSelfRead(c, pgSession => findLegacyPluginVersionsForApps.run(pgSession, {
      appIds: readableAppIds,
    }))
    const versionRows = parseVersionRows(versions)
    return c.json({ apps: buildLegacyChannelSelfApps(readableChannels, versionRows) })
  }
  catch (error) {
    if (error instanceof HTTPException)
      throw error
    cloudlogErr({ requestId: c.get('requestId'), message: 'legacy_channel_self failed', error: serializeError(error) })
    throw quickError(503, 'legacy_channel_self_unavailable', 'Failed to check channel override versions', {}, error)
  }
})
