import type { PluginStateChannelRow } from './pluginStateFormat.ts'
import type { PgExecutor, PgTransaction } from './pg_executor.ts'
import type { SQL } from './pg_sql.ts'
import { listPluginStateChannelIds } from '../queries.generated.ts'
import { sql } from './pg_sql.ts'
import { versionManifestJsonSql } from './version_manifest_sql.ts'

type Reader = Pick<PgExecutor, 'execute'>
type Lookup =
  | { kind: 'device', deviceId: string }
  | { kind: 'id', channelId: number }
  | { kind: 'default', platform: string, name: string }
  | { kind: 'snapshot' }

export function platformFilter(platform: string) {
  switch (platform) {
    case 'android': return sql`c.android`
    case 'electron': return sql`c.electron`
    default: return sql`c.ios`
  }
}

export function defaultFilter(platform: string, name: string | null) {
  const visibility = name ? sql`c.name = ${name} AND (c.public OR c.allow_device_self_set)` : sql`c.public`
  return sql`${platformFilter(platform)} AND ${visibility}`
}

// Keep the nested wire shape shared by replica reads and KV snapshots. A null
// channel version means builtin. A dangling/deleted version is not builtin.
function versionFields(rollout: boolean, metadata: boolean) {
  const v = rollout ? sql`rv` : sql`v`
  const name = rollout ? sql`rv.name` : sql`CASE WHEN c.version IS NULL THEN 'builtin' ELSE v.name END`
  const extra = metadata ? sql`, 'link', ${v}.link, 'comment', ${v}.comment` : sql``
  return sql`json_build_object(
    'id', ${v}.id::text, 'name', ${name}, 'checksum', ${v}.checksum,
    'session_key', ${v}.session_key, 'key_id', ${v}.key_id,
    'storage_provider', COALESCE(${v}.storage_provider, 'r2'), 'external_url', ${v}.external_url,
    'min_update_version', ${v}.min_update_version, 'manifest_count', ${v}.manifest_count,
    'manifest_checksum', ${v}.manifest_checksum,
    'r2_path', ${v}.r2_path, 'deleted', COALESCE(${v}.deleted, false),
    'deleted_at', ${v}.deleted_at::text${extra})`
}

const channelFields = sql`json_build_object(
  'id', c.id, 'name', c.name, 'app_id', c.app_id, 'allow_dev', c.allow_dev,
  'allow_prod', c.allow_prod, 'allow_emulator', c.allow_emulator, 'allow_device', c.allow_device,
  'disable_auto_update_under_native', c.disable_auto_update_under_native,
  'disable_auto_update', c.disable_auto_update, 'update_package', c.update_package,
  'ios', c.ios, 'android', c.android, 'electron', c.electron,
  'allow_device_self_set', c.allow_device_self_set, 'public', c.public,
  'rollout_version', c.rollout_version, 'rollout_percentage_bps', c.rollout_percentage_bps,
  'rollout_enabled', c.rollout_enabled, 'rollout_id', c.rollout_id,
  'rollout_paused_at', c.rollout_paused_at, 'rollout_pause_reason', c.rollout_pause_reason,
  'rollout_cache_ttl_seconds', c.rollout_cache_ttl_seconds, 'paused_at', c.paused_at)`

function channelFilter(appId: string, lookup: Lookup) {
  switch (lookup.kind) {
    case 'device': return sql`d.app_id = ${appId} AND d.device_id = ${lookup.deviceId}`
    case 'id': return sql`c.app_id = ${appId} AND c.id = ${lookup.channelId}`
    case 'default': return sql`c.app_id = ${appId} AND ${defaultFilter(lookup.platform, lookup.name)}`
    case 'snapshot': return sql`c.app_id = ${appId}`
  }
}

const manifestEntries = versionManifestJsonSql(sql`v.id`)
const manifestFields = sql`, ${manifestEntries} AS "manifestEntries"`

export function channelSql(appId: string, lookup: Lookup, rollout: boolean, metadata: boolean, manifest: boolean) {
  const snapshot = lookup.kind === 'snapshot'
  const device = lookup.kind === 'device'
  const filter = channelFilter(appId, lookup)
  const order = snapshot || lookup.kind === 'default' ? sql`ORDER BY c.name, c.id` : sql``
  const limit = snapshot ? sql`` : sql`LIMIT 1`
  const active = lookup.kind === 'id' && !rollout
    ? sql`AND v.id IS NOT NULL`
    : sql`AND (c.version IS NULL OR v.id IS NOT NULL)`
  return sql`SELECT ${channelFields} AS channels, ${versionFields(false, metadata)} AS version
      ${rollout ? sql`, ${versionFields(true, metadata)} AS "rolloutVersion"` : sql``}
      ${snapshot ? sql`, c.version AS version_ref, c.owner_org` : sql``}
      ${device && !rollout ? sql`, json_build_object('device_id', d.device_id, 'app_id', d.app_id) AS channel_devices` : sql``}
      ${manifest ? manifestFields : sql``}
    FROM public.channels c
    ${device ? sql`JOIN public.channel_devices d ON d.channel_id = c.id` : sql``}
    LEFT JOIN public.app_versions v ON c.version = v.id
      AND ((v.deleted = false AND v.deleted_at IS NULL) OR v.name = 'builtin')
    ${rollout ? sql`LEFT JOIN public.app_versions rv ON c.rollout_version = rv.id AND rv.app_id = c.app_id
      AND ((rv.deleted = false AND rv.deleted_at IS NULL) OR rv.name = 'builtin')` : sql``}
    WHERE ${filter} ${snapshot ? sql`` : active}
    ${order}
    ${limit}`
}

type ChannelResult = Pick<PluginStateChannelRow, 'channels' | 'version'> & {
  rolloutVersion?: PluginStateChannelRow['rolloutVersion']
  channel_devices?: { device_id: string, app_id: string }
  manifestEntries?: { file_name: string, file_hash: string, s3_path: string }[]
}

// JSON construction turns timestamptz into strings with microseconds. Live
// reads used Date objects, while the serialized KV document uses UTC milliseconds.
function decodePauseTimes(channel: ChannelResult['channels'], snapshot: boolean) {
  for (const key of ['paused_at', 'rollout_paused_at']) {
    const value = channel[key]
    if (typeof value === 'string') {
      const date = new Date(value)
      channel[key] = snapshot ? date.toISOString() : date
    }
  }
}

export async function readChannel(db: Reader, appId: string, lookup: Exclude<Lookup, { kind: 'snapshot' }>, rollout: boolean, metadata: boolean, manifest = false) {
  const { rows } = await db.execute<ChannelResult>(channelSql(appId, lookup, rollout, metadata, manifest))
  const row = rows.at(0)
  if (row?.channels)
    decodePauseTimes(row.channels, false)
  return row
}

// As in get_app_owner.sql, unqualified region names resolve to src first.
// Only absent columns use the outer defaults. Explicit nulls stay JSON null.
const appsWithRegions = sql`(VALUES (ARRAY['EU','NA','SA','OC','AS_INDIA','AS_JAPAN','HK','AF','ME']::text[], 'route'::text))
  AS legacy(serving_regions, serving_region_mode)
CROSS JOIN LATERAL (
  SELECT src.app_id, src.owner_org, src.channel_device_count, src.manifest_bundle_count,
    src.rollout_channel_count, src.rollout_paused_version_names, src.expose_metadata,
    src.allow_device_custom_id, src.block_provider_infra_requests, src.device_data_collection,
    serving_regions, serving_region_mode
  FROM public.apps AS src
) AS apps`

export function ownerSql(appId: string, plan?: SQL, trial?: SQL, regions = true) {
  return sql`SELECT apps.owner_org,
    apps.channel_device_count::float8, apps.manifest_bundle_count::float8, apps.rollout_channel_count::float8,
    apps.rollout_paused_version_names, apps.expose_metadata, apps.allow_device_custom_id,
    apps.block_provider_infra_requests, apps.device_data_collection,
    CASE WHEN orgs.id IS NULL THEN NULL ELSE json_build_object(
      'created_by', orgs.created_by, 'id', orgs.id, 'management_email', orgs.management_email) END AS orgs
    ${regions ? sql`, COALESCE(to_jsonb(apps.serving_regions), 'null'::jsonb) AS serving_regions,
    COALESCE(to_jsonb(apps.serving_region_mode), 'null'::jsonb) AS serving_region_mode` : sql``}
    ${plan ? sql`, (${plan}) AS plan_valid` : sql``}
    ${trial ? sql`, (${trial})::text AS plan_trial_at` : sql``}
    FROM ${regions ? appsWithRegions : sql`public.apps`}
    LEFT JOIN public.orgs ON apps.owner_org = orgs.id
    WHERE apps.app_id = ${appId} LIMIT 1`
}

export function toPluginStateJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

export async function selectPluginStateChannelListIds(db: PgExecutor | PgTransaction, appId: string): Promise<number[]> {
  // Preserve legacy scan order. Selecting only id can choose an index-only scan.
  const rows = await listPluginStateChannelIds.run(db, { appId })
  return rows.map(row => Number(row.id))
}

export async function selectPluginStateChannels(db: Reader, appId: string): Promise<PluginStateChannelRow[]> {
  const { rows } = await db.execute<Omit<PluginStateChannelRow, 'version_ref'> & { version_ref: string | null }>(
    channelSql(appId, { kind: 'snapshot' }, true, true, false),
  )
  for (const row of rows)
    decodePauseTimes(row.channels, true)
  return rows.map(row => ({ ...row, version_ref: row.version_ref === null ? null : Number(row.version_ref) }))
}

export async function selectPluginStateOwner(db: Reader, appId: string) {
  const { rows } = await db.execute<{ owner_org: string }>(ownerSql(appId))
  return rows[0] ?? null
}
