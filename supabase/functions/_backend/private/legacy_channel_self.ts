import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { createHono, parseBody, quickError, simpleError, useCors } from '../utils/hono.ts'
import { middlewareAuth } from '../utils/hono_jwt.ts'
import { cloudlogErr, serializeError } from '../utils/logging.ts'
import { closeClient, getDrizzleClient, getPgClient, withPgTransaction } from '../utils/pg.ts'
import { isLegacyChannelSelfStorePluginVersion } from '../utils/plugin_compatibility.ts'
import { checkPermission, checkPermissionsBatch } from '../utils/rbac.ts'
import { version } from '../utils/version.ts'

// One console open. The walk uses idx_devices_app_id_plugin_version_production
// and stops after this many distinct versions per app. Text order puts 5.x
// before 6/7/8, so an old plugin shows up before a long tail of new majors.
const MAX_VERSIONS_PER_APP = 80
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

  const pg = await getPgClient(c, true)
  try {
    const rows = await withPgTransaction(pg, async (client) => {
      const drizzle = getDrizzleClient(client, { logger: false })
      const channels = await drizzle.execute(sql`
        SELECT a.app_id, a.name, c.name AS channel_name
        FROM public.apps a
        JOIN public.channels c ON c.app_id = a.app_id AND c.allow_device_self_set
        WHERE a.owner_org = ${orgId}
        ORDER BY a.app_id, c.name
        LIMIT ${MAX_APPS * 20}
      `)
      const channelRows: ChannelRow[] = (channels.rows ?? []).flatMap((row) => {
        const appId = text(row, 'app_id')
        const channelName = text(row, 'channel_name')
        if (!appId || !channelName)
          return []
        const name = text(row, 'name')
        return [{ app_id: appId, name: name || null, channel_name: channelName }]
      })
      const appIds = [...new Set(channelRows.map(row => row.app_id))].slice(0, MAX_APPS)
      const allowed = await checkPermissionsBatch(c, appIds.map(appId => ({
        permission: 'app.read_devices' as const,
        scope: { orgId, appId },
      })))
      const readableAppIds = appIds.filter((_, index) => allowed[index])
      const readableChannels = channelRows.filter(row => readableAppIds.includes(row.app_id))
      if (!readableAppIds.length)
        return { channelRows: readableChannels, versionRows: [] as VersionRow[] }

      // One grouped index read for every readable app. The partial index is
      // (app_id, plugin_version) WHERE is_prod AND is_emulator IS NOT TRUE.
      const idList = sql.join(readableAppIds.map(appId => sql`${appId}`), sql`, `)
      const versions = await drizzle.execute(sql`
        SELECT d.app_id, d.plugin_version
        FROM public.devices d
        WHERE d.app_id IN (${idList})
          AND d.is_prod IS TRUE
          AND d.is_emulator IS NOT TRUE
          AND d.plugin_version <> ''
          AND d.plugin_version <> '0.0.0'
        GROUP BY d.app_id, d.plugin_version
      `)
      const versionRows: VersionRow[] = []
      const seen = new Map<string, number>()
      for (const row of versions.rows ?? []) {
        const appId = text(row, 'app_id')
        const pluginVersion = text(row, 'plugin_version')
        if (!appId || !pluginVersion)
          continue
        const count = seen.get(appId) ?? 0
        if (count >= MAX_VERSIONS_PER_APP)
          continue
        seen.set(appId, count + 1)
        versionRows.push({ app_id: appId, plugin_version: pluginVersion })
      }
      return { channelRows: readableChannels, versionRows }
    })

    const byApp = new Map<string, LegacyChannelSelfNoticeApp>()
    for (const row of rows.channelRows) {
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
    for (const row of rows.versionRows) {
      const current = byApp.get(row.app_id)
      if (!current || current.plugin_versions.includes(row.plugin_version))
        continue
      current.plugin_versions.push(row.plugin_version)
    }

    return c.json({ apps: pickLegacyChannelSelfApps([...byApp.values()]) })
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'legacy_channel_self failed', error: serializeError(error) })
    throw quickError(503, 'legacy_channel_self_unavailable', 'Failed to check channel override versions')
  }
  finally {
    closeClient(c, pg)
  }
})
