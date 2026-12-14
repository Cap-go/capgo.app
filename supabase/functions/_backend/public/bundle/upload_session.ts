import type { Context } from 'hono'
import type { TrackEventBody } from '../../private/events.ts'
import type { NativePackage } from '../../utils/bundle_compatibility.ts'
import type { DeltaPackFile, DeltaPackManifest, ZipEntry } from '../../utils/bundle_zip.ts'
import type { MiddlewareKeyVariables } from '../../utils/hono.ts'
import type { ManifestPersistEntry } from '../../utils/manifest_persist.ts'
import type { ManifestUploadRequest } from '../../utils/manifest_upload.ts'
import type { Permission } from '../../utils/rbac.ts'
import type { Database } from '../../utils/supabase.types.ts'
import { createHash, randomUUID } from 'node:crypto'
import { greaterOrEqual, parse as parseSemver } from '@std/semver'
import { getRuntimeKey } from 'hono/adapter'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { ALERT_UPLOAD_SIZE_BYTES, MAX_UPLOAD_LENGTH_BYTES } from '../../files/util.ts'
import { runCliPreflight } from '../../private/cli/index.ts'
import { deleteFailedVersionRow } from '../../private/delete_failed_version.ts'
import { acceptTrackEvent } from '../../private/events.ts'
import { compareNativePackages, summarizeBundleCompatibility } from '../../utils/bundle_compatibility.ts'
import { BundleUploadTokenError, getBundleUploadSessionSecret, signBundleUploadToken, verifyBundleUploadToken } from '../../utils/bundle_upload_token.ts'
import { BundleZipError, checksumAlgorithmForUpdater, isCordovaUpdaterPackage, isExactUpdaterVersion, compressDeltaFile, containsAscii, Crc32, extractDeltaPack, findCentralDirectory, hasRootIndexHtml, inflateEntry, isJsEntry, parseCentralDirectory, selectDeltaEntries, sha256Hex, updaterSupportsDelta, walkZipStream, ZIP_TAIL_READ_SIZE } from '../../utils/bundle_zip.ts'
import { recordCicdDeploy } from '../../utils/cicdDetection.ts'
import { BRES, quickError, simpleError } from '../../utils/hono.ts'
import { cloudlog, cloudlogErr } from '../../utils/logging.ts'
import { MAX_MANIFEST_ENTRIES } from '../../utils/manifest_limits.ts'
import { persistVersionManifestEntries } from '../../utils/manifest_persist.ts'
import { ManifestUploadRequestError, resolveManifestUploadPaths, validateManifestUploadRequest } from '../../utils/manifest_upload.ts'
import { checkPermission } from '../../utils/rbac.ts'
import type { StoredObjectInfo } from '../../utils/s3.ts'
import { s3, StorageObjectChangedError } from '../../utils/s3.ts'
import { bundleStorage, getDirectR2Bucket } from '../../utils/bundle_storage.ts'
import { safeParseSchema } from '../../utils/schema_validation.ts'
import { apikeyPrincipal, queryJson, queryJsonOne, servicePrincipal, withRlsContext } from '../../utils/pg_rls.ts'
import { backgroundTask, isValidAppId, isValidSemver } from '../../utils/utils.ts'
import { post as postChannel } from '../channel/post.ts'
import { getCurrentBundle } from '../channel/current_bundle.ts'
import { deleteBundle } from './delete.ts'
import { setChannel } from './set_channel.ts'
import { insertBundle } from './upsert.ts'

/**
 * Bundle upload through presigned URLs, with the checks and side effects of
 * `capgo bundle upload` (cli/src/bundle/upload.ts) run server-side:
 *   POST /bundle/upload/prepare  -> checks, creates the r2-direct version, returns PUT URL(s) + token
 *   POST /bundle/upload/complete -> verifies the uploaded zip, delta manifest, finalizes, links channels
 *   POST /bundle/upload/abort    -> removes an unfinished upload
 *
 * Clients PUT to an unguessable staging key, never to the bundle path: complete verifies the
 * staged object (pinned by ETag), then copies it server-side to the bundle path, so a leaked
 * or replayed signed URL can never touch the live bundle.
 *
 * Complete claims the version before doing any work by moving r2_path from the bundle path
 * to NULL while storage_provider stays 'r2-direct' (readers keep treating the row as an
 * unfinished upload; the r2_path guard trigger allows NULL). Finalize, release and cleanup
 * are all conditional on that state, so concurrent complete/abort calls cannot delete or
 * recreate a finalized bundle.
 */

type ApikeyRow = Database['public']['Tables']['apikeys']['Row']
type UploadContext = Context<MiddlewareKeyVariables>

/** Same lifetime as the CLI's /private/upload_link URLs. */
export const UPLOAD_URL_TTL_SECONDS = 20 * 60
/** A complete claim older than this belongs to a dead request and may be taken over. */
export const UPLOAD_CLAIM_STALE_MS = 15 * 60 * 1000
/** Server-side delta bounds: Workers allow 10k subrequests (<= 2 per file) and 128 MB of memory. */
export const MAX_SERVER_DELTA_FILES = 4000
export const MAX_SERVER_DELTA_BYTES = 48 * 1024 * 1024
export const MAX_DELTA_PACK_BYTES = 64 * 1024 * 1024
const MAX_NOTIFY_SCAN_FILE_BYTES = 32 * 1024 * 1024
const STORAGE_CONCURRENCY = 6
/** Cloudflare Workers caps simultaneous open connections (including R2 bindings) at 6 per request. */
export const R2_DELTA_STORAGE_CONCURRENCY = 6
/** Match manifest_upload_reuse.ts: use direct R2 head() for small uploads instead of scanning a large app prefix. */
export const R2_DELTA_LIST_MIN_FILES = 256
const R2_DELTA_LIST_PAGE_LIMIT = 1_000
export const R2_DELTA_LIST_MAX_PAGES = 50
const R2_DELTA_LIST_TIMEOUT_MS = 15_000
const R2_DELTA_HEAD_TIMEOUT_MS = 15_000
const R2_DELTA_PUT_TIMEOUT_MS = 60_000
const CLI_HINT = 'Use `npx @capgo/cli@latest bundle upload` for this bundle instead.'

const nativePackageSchema = z.object({
  name: z.string().min(1).max(512),
  version: z.string().min(1).max(256),
  requested_version: z.string().max(256).optional(),
  ios_checksum: z.string().max(256).optional(),
  android_checksum: z.string().max(256).optional(),
  native_fingerprint: z.string().max(256).optional(),
})

const prepareSchema = z.object({
  app_id: z.string().min(1),
  version: z.string().min(1).max(256),
  channel: z.union([z.string(), z.array(z.string()).max(50)]).optional(),
  comment: z.string().max(4096).nullish(),
  link: z.string().max(2048).nullish(),
  min_update_version: z.string().max(256).optional(),
  auto_min_update_version: z.boolean().optional(),
  native_packages: z.array(nativePackageSchema).max(1000).optional(),
  updater_version: z.string().min(1).max(256).optional(),
  updater_package: z.string().max(256).optional(),
  checksum_algorithm: z.enum(['sha256', 'crc32']).optional(),
  checksum: z.string().min(1).max(1024).optional(),
  session_key: z.string().min(1).max(4096).optional(),
  key_id: z.string().max(256).optional(),
  size_bytes: z.number().int().nonnegative().optional(),
  delta: z.boolean().optional(),
  delta_pack: z.boolean().optional(),
  version_exists_ok: z.boolean().optional(),
  ignore_checksum_check: z.boolean().optional(),
  ignore_metadata_check: z.boolean().optional(),
  fail_on_incompatible: z.boolean().optional(),
  accept_incompatible: z.boolean().optional(),
  self_assign: z.boolean().optional(),
  rollout_percentage: z.number().min(0).max(100).optional(),
  rollout_percentage_bps: z.number().int().min(0).max(10000).optional(),
  advance_rollout: z.boolean().optional(),
  rollout_paused: z.boolean().optional(),
  rollout_cache_ttl_seconds: z.number().int().min(60).max(31536000).optional(),
  delete_linked_bundle_on_upload: z.boolean().optional(),
  code_check: z.boolean().optional(),
  ignore_notify_app_ready: z.boolean().optional(),
  cli_version: z.string().max(64).optional(),
}).strict()

export type PrepareUploadBody = z.infer<typeof prepareSchema>

const tokenBodySchema = z.object({ upload_token: z.string().min(1) }).strict()

type CompatibilityResult = 'compatible' | 'incompatible' | 'skipped'

interface SessionChannel {
  name: string
  compatibility: CompatibilityResult
  incompatible_count: number
  /** Channel bundle the compatibility check ran against at prepare (absent: new or empty channel). */
  version_old_id?: string
  version_old_name?: string
  /** Channel disable_auto_update seen at prepare (absent: channel did not exist). */
  disable_auto_update?: string
}

/** Options complete needs to re-run the compatibility check when a channel moved. */
interface CompatibilityOptions {
  version: string
  native_packages?: Parameters<typeof compareNativePackages>[0]
  ignore_metadata_check?: boolean
  auto_min_update_version?: boolean
  min_update_version?: string
}

export interface UploadSessionClaims {
  v: 1
  apikey_id: number
  user_id: string
  app_id: string
  owner_org: string
  version_id: number
  version: string
  /** Final object key, written only by complete (server-side copy). */
  bundle_path: string
  /** Unguessable staging key the client PUTs the zip to. */
  upload_path: string
  /** Unguessable staging key for the CLI delta pack. */
  delta_pack_path?: string
  encrypted: boolean
  checksum?: string
  checksum_algorithm: 'sha256' | 'crc32'
  delta: 'none' | 'server' | 'pack'
  index_check: boolean
  notify_check: boolean
  checksum_check: boolean
  channels: SessionChannel[]
  rollout?: { bps?: number, advance: boolean, paused?: boolean, cache_ttl_seconds?: number }
  self_assign: boolean
  delete_linked_bundle: boolean
  accept_incompatible: boolean
  compat: {
    ignore_metadata_check: boolean
    auto_min_update_version: boolean
    min_update_version?: string
    fail_on_incompatible: boolean
  }
}

interface ChannelContext {
  disable_auto_update: string
  checksum: string | null
  version: { id: number, name: string, min_update_version: string | null, native_packages: NativePackage[] } | null
}

interface UploadTargetChannel {
  id: number
  public: boolean
  version: number | null
  rollout_version: number | null
  rollout_enabled: boolean
  rollout_percentage_bps: number | null
}

type DeltaFile = DeltaPackFile

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

function errorCode(error: unknown): string | undefined {
  if (error instanceof HTTPException)
    return (error.cause as { error?: string } | undefined)?.error
  return undefined
}

/**
 * Rejections of the uploaded content (or of the upload against the channels) that would fail
 * the same way on every retry: complete deletes the unfinished upload for these. Anything else
 * (missing upload, storage/DB hiccups, permission or channel lookups)
 * keeps the upload so complete can be retried or the session aborted.
 */
const DETERMINISTIC_REJECTIONS = new Set([
  'bundle_too_large',
  'checksum_mismatch',
  'invalid_zip',
  'zip_entry_encrypted',
  'zip_method_unsupported',
  'zip_entry_too_large',
  'zip_directory_too_large',
  'index_html_missing',
  'notify_app_ready_missing',
  'delta_file_name_invalid',
  'delta_manifest_empty',
  'delta_too_large_for_server',
  'delta_pack_invalid',
  'error_manifest_too_large',
  'error_manifest_upload_request_invalid',
  'error_manifest_entry_invalid',
  'error_delta_encryption_invalid',
  'same_checksum',
  'incompatible_bundle',
  'min_update_version_required',
  'invalid_min_update_version',
  'invalid_remote_min_update_version',
])

export function isUploadRejection(error: unknown): boolean {
  return error instanceof HTTPException && error.status >= 400 && error.status < 500 && DETERMINISTIC_REJECTIONS.has(errorCode(error) ?? '')
}

function parseUploadChannels(channel: string | string[] | undefined): string[] {
  const values = Array.isArray(channel) ? channel : (channel ?? '').split(',')
  return [...new Set(values.map(value => value.trim()).filter(Boolean))]
}

function rolloutBps(body: PrepareUploadBody): number | undefined {
  if (body.rollout_percentage_bps != null)
    return body.rollout_percentage_bps
  if (body.rollout_percentage != null)
    return Math.round(body.rollout_percentage * 100)
  return undefined
}

function pickHighestMinUpdateVersion(values: Array<string | undefined>): string | undefined {
  let selected: string | undefined
  for (const value of values) {
    if (!value)
      continue
    if (!selected || greaterOrEqual(parseSemver(value), parseSemver(selected)))
      selected = value
  }
  return selected
}

async function mapWithConcurrency<T, U>(values: T[], concurrency: number, mapper: (value: T, index: number) => Promise<U>): Promise<U[]> {
  const output: U[] = []
  let next = 0
  await Promise.all(Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    while (next < values.length) {
      const index = next++
      output[index] = await mapper(values[index]!, index)
    }
  }))
  return output
}

/** Same event pipeline as POST /private/events (what the CLI calls); never fails the upload. */
function emitEvent(c: UploadContext, event: TrackEventBody) {
  const work = acceptTrackEvent(c, {
    tracking_version: 2,
    ...event,
    nonPersonTags: { upload_flow: 'api_upload_session', ...event.nonPersonTags },
  }).catch((error) => {
    cloudlog({ requestId: c.get('requestId'), message: 'bundle upload event failed', event: event.event, error })
  })
  return backgroundTask(c, work)
}

function cliStyleEvent(c: UploadContext, orgId: string, appId: string, channel: string, event: string, tags: Record<string, string | number | boolean> = {}, notifyConsole = false) {
  return emitEvent(c, {
    channel,
    event,
    org_id: orgId,
    tags: { 'app-id': appId, ...tags },
    ...(notifyConsole ? { notifyConsole: true } : {}),
  } as TrackEventBody)
}

function trackStyleEvent(c: UploadContext, orgId: string, appId: string, event: string, tags: Record<string, string | number | boolean>) {
  return emitEvent(c, {
    channel: 'bundle',
    event,
    org_id: orgId,
    tags: { app_id: appId, ...tags },
  } as TrackEventBody)
}

async function loadChannelContext(c: UploadContext, apikey: ApikeyRow, appId: string, channel: string): Promise<ChannelContext | null> {
  try {
    const data = await (await getCurrentBundle(c, { app_id: appId, channel }, apikey)).json() as {
      bundle_name: string | null
      bundle_id: number | null
      min_update_version: string | null
      checksum: string | null
      native_packages: NativePackage[] | null
      disable_auto_update: string
    }
    return {
      disable_auto_update: data.disable_auto_update ?? 'none',
      checksum: data.bundle_name ? data.checksum : null,
      version: data.bundle_name && data.bundle_id != null
        ? { id: data.bundle_id, name: data.bundle_name, min_update_version: data.min_update_version, native_packages: Array.isArray(data.native_packages) ? data.native_packages : [] }
        : null,
    }
  }
  catch (error) {
    if (errorCode(error) === 'cannot_find_channel')
      return null
    throw error
  }
}

/** Mirrors getChannelsToAssignAfterChecksumCheck: drop channels already serving this checksum. */
async function channelsAfterChecksumCheck(c: UploadContext, apikey: ApikeyRow, appId: string, channels: string[], checksum: string, contexts?: Map<string, ChannelContext | null>) {
  const alreadyCurrent: string[] = []
  const toAssign: string[] = []
  for (const channel of channels) {
    let remote: string | null = null
    try {
      const context = contexts?.has(channel) ? contexts.get(channel)! : await loadChannelContext(c, apikey, appId, channel)
      contexts?.set(channel, context)
      remote = context?.checksum ?? null
    }
    catch {
      // The CLI ignores checksum lookup failures; compatibility loading reports them.
    }
    if (remote && remote === checksum)
      alreadyCurrent.push(channel)
    else
      toAssign.push(channel)
  }
  if (toAssign.length === 0) {
    throw simpleError('same_checksum', `Cannot upload the same bundle content: the bundle checksum matches the bundle already on channel${channels.length > 1 ? 's' : ''} ${channels.join(', ')}. Did you build your app before uploading? Set ignore_checksum_check to skip this check.`, { channels, checksum })
  }
  return { alreadyCurrent, toAssign }
}

async function findUploadTargetChannel(c: UploadContext, appId: string, channel: string): Promise<UploadTargetChannel | null> {
  // Caller-key read, like the CLI: hidden channels behave as missing.
  let data: Partial<UploadTargetChannel> | null = null
  try {
    // LIMIT 2 + length check keeps maybeSingle(): (app_id, name) is not unique, and a duplicate
    // name must stop the upload rather than promote onto an arbitrary one of the channels.
    const rows = await withRlsContext(c, apikeyPrincipal(c, c.get('capgkey')), client => queryJson<Partial<UploadTargetChannel>>(
      client,
      'SELECT id, public, version, rollout_version, rollout_enabled, rollout_percentage_bps FROM public.channels WHERE app_id = $1 AND name = $2 LIMIT 2',
      [appId, channel],
    ))
    if (rows.length > 1)
      throw new Error('JSON object requested, multiple (or no) rows returned')
    data = rows[0] ?? null
  }
  catch (error) {
    throw simpleError('cannot_check_channel', `Cannot check channel ${channel}`, { error })
  }
  if (!data?.id)
    return null
  return {
    id: data.id,
    public: data.public ?? false,
    version: data.version ?? null,
    rollout_version: data.rollout_version ?? null,
    rollout_enabled: data.rollout_enabled ?? false,
    rollout_percentage_bps: data.rollout_percentage_bps ?? null,
  }
}

/** Mirrors preflightRequiredChannelAssignments. */
async function preflightChannelAssignments(
  c: UploadContext,
  appId: string,
  channels: string[],
  selfAssign: boolean,
  rollout: UploadSessionClaims['rollout'],
): Promise<Map<string, UploadTargetChannel | null>> {
  const targets = new Map<string, UploadTargetChannel | null>()
  const assignsRollout = !!rollout && (rollout.bps != null || rollout.advance)
  const can = (permission: Permission, channelId?: number) => checkPermission(c, permission, channelId ? { appId, channelId } : { appId })
  for (const channel of channels) {
    const target = await findUploadTargetChannel(c, appId, channel)
    if (target) {
      targets.set(channel, target)
      if (!(await can('channel.promote_bundle', target.id)))
        throw quickError(403, 'permission_denied', 'Cannot set channel because this API key lacks channel.promote_bundle for the target channel', { channel, permission: 'channel.promote_bundle' })
      if ((selfAssign || assignsRollout) && !(await can('channel.update_settings', target.id))) {
        throw quickError(403, 'permission_denied', selfAssign
          ? 'Cannot enable device self-assign because this API key lacks channel.update_settings'
          : 'Cannot set rollout because this API key lacks channel.update_settings for the target channel', { channel, permission: 'channel.update_settings' })
      }
      if (assignsRollout && !target.version)
        throw simpleError('rollout_requires_stable_bundle', `Cannot set rollout, channel ${channel} needs a stable bundle before using progressive rollout`, { channel })
      if (rollout?.advance && target.rollout_version == null)
        throw simpleError('rollout_advance_unavailable', `Cannot advance rollout, channel ${channel} has no rollout target to promote to stable`, { channel })
      if (rollout?.advance && rollout.bps == null && !((target.rollout_percentage_bps ?? 0) > 0))
        throw simpleError('rollout_advance_unavailable', `Cannot advance rollout, channel ${channel} has no rollout percentage to reuse. Pass rollout_percentage or rollout_percentage_bps`, { channel })
      continue
    }
    if (assignsRollout)
      throw simpleError('rollout_requires_stable_bundle', `Cannot set rollout, channel ${channel} must already exist with a stable bundle`, { channel })
    if (!(await can('app.create_channel')))
      throw quickError(403, 'permission_denied', 'Cannot create target channel because this API key lacks app.create_channel', { channel, permission: 'app.create_channel' })
    targets.set(channel, null)
  }
  return targets
}

function versionPath(ownerOrg: string, appId: string, version: string) {
  return `orgs/${ownerOrg}/apps/${appId}/${version}.zip`
}

/**
 * Staged uploads live under their own top-level prefix so an R2 lifecycle rule can expire
 * the ones a client abandoned (no complete/abort). Keep aligned with
 * cloudflare_workers/r2/lifecycle.capgo.json.
 */
export const UPLOAD_STAGING_PREFIX = 'upload-sessions-expire-after-1-day/'

function stagingPath(ownerOrg: string, appId: string, versionId: number, kind: 'bundle' | 'delta-pack') {
  return `${UPLOAD_STAGING_PREFIX}orgs/${ownerOrg}/apps/${appId}/${versionId}/${randomUUID()}-${kind}.zip`
}

async function presignedPut(c: UploadContext, path: string) {
  const url = await s3.getUploadUrl(c, path, UPLOAD_URL_TTL_SECONDS)
  if (!url)
    throw simpleError('cannot_get_upload_link', 'Cannot get upload link')
  return {
    url,
    method: 'PUT' as const,
    headers: { 'Content-Type': 'application/zip' },
    expires_at: new Date(Date.now() + UPLOAD_URL_TTL_SECONDS * 1000).toISOString(),
  }
}

// ---------------------------------------------------------------------------
// prepare
// ---------------------------------------------------------------------------

/**
 * The packer's `checksum_algorithm` (e.g. from --force-crc32-checksum) wins, like the CLI flag,
 * but never sha256 for an updater that can only verify CRC32.
 */
function resolveChecksumAlgorithm(body: PrepareUploadBody): 'sha256' | 'crc32' {
  const supported = checksumAlgorithmForUpdater(body.updater_version!, body.updater_package)
  if (body.checksum_algorithm === 'sha256' && supported === 'crc32')
    throw simpleError('invalid_options', `@capgo/capacitor-updater ${body.updater_version} only verifies CRC32 checksums; upgrade it or drop checksum_algorithm`)
  return body.checksum_algorithm ?? supported
}

function validateOptionConflicts(body: PrepareUploadBody) {
  const hasRollout = body.rollout_percentage != null || body.rollout_percentage_bps != null || body.advance_rollout === true
  if (body.min_update_version && body.auto_min_update_version)
    throw simpleError('invalid_options', 'You cannot set both min_update_version and auto_min_update_version, use only one of them')
  if (hasRollout && body.delete_linked_bundle_on_upload)
    throw simpleError('invalid_options', 'You cannot use rollout options with delete_linked_bundle_on_upload because rollout needs the stable channel bundle as fallback')
  if (body.fail_on_incompatible && body.ignore_metadata_check)
    throw simpleError('invalid_options', 'You cannot use fail_on_incompatible together with ignore_metadata_check')
  if (body.accept_incompatible && body.fail_on_incompatible)
    throw simpleError('invalid_options', 'You cannot use accept_incompatible together with fail_on_incompatible')
  if (body.accept_incompatible && body.ignore_metadata_check)
    throw simpleError('invalid_options', 'You cannot use accept_incompatible together with ignore_metadata_check')
  if (body.session_key && !body.checksum)
    throw simpleError('missing_checksum', 'Encrypted bundles need the client-side encrypted checksum (checksum)')
  if (body.session_key && body.checksum_algorithm === 'crc32')
    throw simpleError('invalid_options', 'You cannot force a CRC32 checksum on an encrypted bundle')
  if (!body.session_key && !body.updater_version)
    throw simpleError('missing_updater_version', 'updater_version (installed @capgo/capacitor-updater version) is required to pick the bundle checksum algorithm')
  if (body.updater_version && !isCordovaUpdaterPackage(body.updater_package) && !isExactUpdaterVersion(body.updater_version))
    throw simpleError('invalid_updater_version', `updater_version must be the exact installed @capgo/capacitor-updater version (e.g. 7.40.0), not a range: got "${body.updater_version}". Use the updater_version printed by bundle zip --for-upload --json.`)
  if (!body.ignore_metadata_check && !body.native_packages)
    throw simpleError('missing_native_packages', 'native_packages is required for the native compatibility check (pass ignore_metadata_check to skip it)')
}

async function resolveChannels(c: UploadContext, body: PrepareUploadBody): Promise<string[]> {
  if (body.channel !== undefined) {
    const channels = parseUploadChannels(body.channel)
    if (channels.length === 0)
      throw simpleError('missing_channel', 'Missing channel name, pass one channel or a list of channels')
    return channels
  }
  let data: { default_upload_channel: string | null } | null = null
  try {
    data = await withRlsContext(c, apikeyPrincipal(c, c.get('capgkey')), client => queryJsonOne<{ default_upload_channel: string | null }>(
      client,
      'SELECT default_upload_channel FROM public.apps WHERE app_id = $1',
      [body.app_id],
    ))
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'default upload channel lookup failed', app_id: body.app_id, error })
  }
  if (!data?.default_upload_channel)
    throw simpleError('missing_default_upload_channel', 'Cannot find default upload channel, pass channel or set it in the app settings', { app_id: body.app_id })
  return parseUploadChannels(data.default_upload_channel)
}

interface CompatibilityOutcome {
  channel: string
  result: CompatibilityResult
  incompatibleCount: number
  reasons: string[]
  minUpdateVersion?: string
  versionOldId?: string
  versionOldName?: string
  disableAutoUpdate?: string
}

/** Mirrors verifyCompatibility for one channel. */
function verifyChannelCompatibility(body: CompatibilityOptions, channel: string, context: ChannelContext | null, warnings: string[]): CompatibilityOutcome {
  const ignore = !!body.ignore_metadata_check
  let minUpdateVersion = body.min_update_version
  let result: CompatibilityResult = 'skipped'
  let incompatibleCount = 0
  let reasons: string[] = []

  if (context?.version && !ignore) {
    const comparisons = compareNativePackages(body.native_packages ?? [], context.version.native_packages)
    const summary = summarizeBundleCompatibility(comparisons)
    result = summary.compatible ? 'compatible' : 'incompatible'
    incompatibleCount = summary.incompatibleCount
    reasons = [...new Set(comparisons.filter(entry => !entry.compatible).flatMap(entry => entry.reasons))]
    if (!summary.compatible) {
      warnings.push(`Bundle NOT compatible with channel ${channel} (${summary.offenders.join(', ')}). An app store update may be required for these changes to take effect.`)
      if (body.auto_min_update_version)
        minUpdateVersion = body.version
    }
    else if (body.auto_min_update_version) {
      const last = context.version.min_update_version
      if (!last || !isValidSemver(last))
        throw simpleError('invalid_remote_min_update_version', `Cannot auto set min_update_version: channel ${channel} bundle has no valid min_update_version`, { channel })
      minUpdateVersion = last
    }
  }
  else if (!ignore) {
    warnings.push(`Channel ${channel} is new or it's your first upload with compatibility check, it will be ignored this time`)
    if (body.auto_min_update_version)
      minUpdateVersion = body.version
  }

  if (context?.disable_auto_update === 'version_number' && !minUpdateVersion && !ignore)
    throw simpleError('min_update_version_required', `You need to provide a min_update_version to upload a bundle to channel ${channel}`, { channel })
  if (minUpdateVersion && !isValidSemver(minUpdateVersion))
    throw simpleError('invalid_min_update_version', `Your minimal version update ${minUpdateVersion} is not valid semver`, { min_update_version: minUpdateVersion })

  return {
    channel,
    result,
    incompatibleCount,
    reasons,
    minUpdateVersion,
    versionOldId: context?.version?.id != null ? String(context.version.id) : undefined,
    versionOldName: context?.version?.name,
    disableAutoUpdate: context?.disable_auto_update,
  }
}

export async function prepareBundleUpload(c: UploadContext, rawBody: unknown, apikey: ApikeyRow): Promise<Response> {
  const parsed = safeParseSchema(prepareSchema, rawBody)
  if (!parsed.success)
    throw simpleError('invalid_body', 'Invalid body', { error: parsed.error })
  const body = parsed.data
  if (!isValidAppId(body.app_id))
    throw simpleError('invalid_app_id', 'App ID must be a reverse domain string', { app_id: body.app_id })
  if (!isValidSemver(body.version))
    throw simpleError('invalid_version_format', `Your bundle name ${body.version} is not valid, it should follow semver convention: https://semver.org/`, { version: body.version })
  validateOptionConflicts(body)

  // Same gate the CLI runs first: 2FA, app.upload_bundle, storage plan, org CLI warnings.
  const preflight = await runCliPreflight(c, {
    app_id: body.app_id,
    permission: 'app.upload_bundle',
    plan: 'upload',
    ...(body.cli_version ? { cli_version: body.cli_version } : {}),
  })
  const orgId = preflight.org_id!
  const warnings: string[] = []
  const channels = await resolveChannels(c, body)

  let existing: { id: number, deleted: boolean } | null = null
  try {
    existing = await withRlsContext(c, servicePrincipal, client => queryJsonOne<{ id: number, deleted: boolean }>(
      client,
      'SELECT id, deleted FROM public.app_versions WHERE app_id = $1 AND name = $2',
      [body.app_id, body.version],
    ))
  }
  catch (existingError) {
    throw simpleError('cannot_check_version', 'Cannot check bundle version', { error: existingError })
  }
  if (existing) {
    if (body.version_exists_ok)
      return c.json({ ...BRES, skipped: true, reason: 'VERSION_EXISTS', app_id: body.app_id, version: body.version })
    throw quickError(409, 'version_already_exists', `Version ${body.version} already exists${existing.deleted ? ' (a deleted bundle still occupies the name)' : ''}. Pick a new version or set version_exists_ok.`, { version: body.version })
  }

  if (body.size_bytes != null && body.size_bytes > MAX_UPLOAD_LENGTH_BYTES) {
    throw simpleError('bundle_too_large', `The bundle size is ${Math.floor(body.size_bytes / 1024 / 1024)} Mb, this is greater than the maximum upload length ${Math.floor(MAX_UPLOAD_LENGTH_BYTES / 1024 / 1024)} Mb`, { max_size_bytes: MAX_UPLOAD_LENGTH_BYTES })
  }

  const encrypted = !!body.session_key
  const checksumAlgorithm = encrypted ? 'sha256' : resolveChecksumAlgorithm(body)
  const bps = rolloutBps(body)
  const rollout = bps != null || body.advance_rollout
    ? { bps, advance: !!body.advance_rollout, paused: body.rollout_paused, cache_ttl_seconds: body.rollout_cache_ttl_seconds }
    : undefined
  const checksumCheck = !body.ignore_checksum_check && !rollout

  // Delta mode: the files config disables delta outside Workers, so does the CLI.
  let delta: UploadSessionClaims['delta'] = 'none'
  if (body.delta || body.delta_pack) {
    if (getRuntimeKey() !== 'workerd') {
      warnings.push('Delta updates are not available on this server; only the full bundle will be uploaded')
    }
    else {
      if (encrypted && !body.delta_pack)
        throw simpleError('delta_pack_required', 'Encrypted delta updates must be packed locally by the Capgo CLI (the server never sees your private key). Upload the delta pack (delta_pack: true) or disable delta.')
      if (!updaterSupportsDelta(body.updater_version)) {
        throw simpleError('delta_updater_unsupported', `Your project is using an older version of @capgo/capacitor-updater (${body.updater_version ?? 'unknown'}). To use Delta updates, please upgrade to version 5.10.0 (v5), 6.25.0 (v6) or 7.0.30 (v7) or higher.`)
      }
      delta = body.delta_pack ? 'pack' : 'server'
    }
  }

  const contexts = new Map<string, ChannelContext | null>()
  let channelsToAssign = channels
  if (checksumCheck && body.checksum) {
    const filtered = await channelsAfterChecksumCheck(c, apikey, body.app_id, channels, body.checksum, contexts)
    channelsToAssign = filtered.toAssign
    if (filtered.alreadyCurrent.length)
      warnings.push(`Skipping channel${filtered.alreadyCurrent.length > 1 ? 's' : ''} ${filtered.alreadyCurrent.join(', ')} because they already have this bundle content.`)
  }

  const outcomes: CompatibilityOutcome[] = []
  for (const channel of channelsToAssign) {
    let context: ChannelContext | null
    try {
      context = contexts.has(channel) ? contexts.get(channel)! : await loadChannelContext(c, apikey, body.app_id, channel)
    }
    catch (error) {
      if (error instanceof HTTPException)
        throw error
      throw simpleError('cannot_load_channel', `Cannot load channel ${channel} for compatibility checks`, { channel })
    }
    const outcome = verifyChannelCompatibility(body, channel, context, warnings)
    outcomes.push(outcome)
    trackStyleEvent(c, orgId, body.app_id, 'Bundle Upload Compatibility Checked', {
      result: outcome.result,
      incompatible_count: outcome.incompatibleCount,
      channel,
      channel_name: channel,
      ...(outcome.reasons.length ? { reasons: outcome.reasons.join(',') } : {}),
      ...(outcome.result === 'skipped' ? { skip_reason: body.ignore_metadata_check ? 'ignore_metadata_check' : 'no_remote_metadata' } : {}),
    })
  }

  const incompatible = outcomes.filter(outcome => outcome.result === 'incompatible')
  if (incompatible.length && body.fail_on_incompatible && !body.accept_incompatible) {
    const label = incompatible.map(outcome => outcome.channel).join(', ')
    const incompatibleCount = incompatible.reduce((max, outcome) => Math.max(max, outcome.incompatibleCount), 0)
    trackStyleEvent(c, orgId, body.app_id, 'Bundle Upload Blocked', { reason: 'incompatible', channel: label, channel_name: label, channel_names: label, channel_count: incompatible.length, incompatible_count: incompatibleCount, interactive: false })
    throw simpleError('incompatible_bundle', `Upload aborted: bundle is incompatible with channel${incompatible.length > 1 ? 's' : ''} "${label}" (${incompatibleCount} native package(s) changed). A native build / app-store update is required, or remove fail_on_incompatible to upload anyway.`, { channels: incompatible.map(outcome => outcome.channel) })
  }
  if (incompatible.length && body.accept_incompatible)
    warnings.push('Proceeding because accept_incompatible was set. The incompatible-bundle crash warning will not be emailed.')

  await preflightChannelAssignments(c, body.app_id, channelsToAssign, !!body.self_assign, rollout)

  const bundlePath = versionPath(orgId, body.app_id, body.version)
  if (await bundleStorage.statObject(c, bundlePath))
    throw simpleError('error_already_exist', 'A bundle file already exists for this version', { version: body.version })

  const minUpdateVersion = pickHighestMinUpdateVersion(outcomes.map(outcome => outcome.minUpdateVersion))
  const sessionSecret = getBundleUploadSessionSecret(c)
  // Insert-only: a concurrent prepare of the same version gets 409 instead of overwriting it.
  const upserted = await insertBundle(c, {
    app_id: body.app_id,
    name: body.version,
    session_key: body.session_key ?? undefined,
    storage_provider: 'r2-direct',
    min_update_version: minUpdateVersion ?? undefined,
    native_packages: body.ignore_metadata_check ? undefined : (body.native_packages ?? []) as unknown as Database['public']['Tables']['app_versions']['Insert']['native_packages'],
    checksum: body.checksum ?? undefined,
    link: body.link || null,
    comment: body.comment || null,
    key_id: body.key_id || undefined,
    cli_version: body.cli_version ?? undefined,
    r2_path: bundlePath,
  }, apikey)

  const claims: UploadSessionClaims = {
    v: 1,
    apikey_id: apikey.id,
    user_id: apikey.user_id,
    app_id: body.app_id,
    owner_org: orgId,
    version_id: upserted.id,
    version: body.version,
    bundle_path: bundlePath,
    upload_path: stagingPath(orgId, body.app_id, upserted.id, 'bundle'),
    ...(delta === 'pack' ? { delta_pack_path: stagingPath(orgId, body.app_id, upserted.id, 'delta-pack') } : {}),
    encrypted,
    ...(body.checksum ? { checksum: body.checksum } : {}),
    checksum_algorithm: checksumAlgorithm,
    delta,
    index_check: body.code_check !== false && !encrypted,
    notify_check: body.code_check !== false && !body.ignore_notify_app_ready && !encrypted,
    checksum_check: checksumCheck,
    channels: outcomes.map(outcome => ({
      name: outcome.channel,
      compatibility: outcome.result,
      incompatible_count: outcome.incompatibleCount,
      ...(outcome.versionOldId ? { version_old_id: outcome.versionOldId } : {}),
      ...(outcome.versionOldName ? { version_old_name: outcome.versionOldName } : {}),
      ...(outcome.disableAutoUpdate ? { disable_auto_update: outcome.disableAutoUpdate } : {}),
    })),
    ...(rollout ? { rollout } : {}),
    self_assign: !!body.self_assign,
    delete_linked_bundle: !!body.delete_linked_bundle_on_upload,
    accept_incompatible: !!body.accept_incompatible,
    compat: {
      ignore_metadata_check: !!body.ignore_metadata_check,
      auto_min_update_version: !!body.auto_min_update_version,
      ...(body.min_update_version ? { min_update_version: body.min_update_version } : {}),
      fail_on_incompatible: !!body.fail_on_incompatible,
    },
  }
  if (encrypted && claims.index_check === false && body.code_check !== false)
    warnings.push('Encrypted bundles cannot be inspected server-side: run the notifyAppReady/index.html check locally before zipping.')

  let signed: Awaited<ReturnType<typeof signBundleUploadToken>>
  let bundleUpload: Awaited<ReturnType<typeof presignedPut>>
  let deltaPackUpload: Awaited<ReturnType<typeof presignedPut>> | undefined
  try {
    signed = await signBundleUploadToken(sessionSecret, claims)
    bundleUpload = await presignedPut(c, claims.upload_path)
    deltaPackUpload = claims.delta_pack_path ? await presignedPut(c, claims.delta_pack_path) : undefined
  }
  catch (error) {
    // Without a token the client cannot abort: free the version name now.
    await deleteFailedVersionRow(c, { id: upserted.id, r2_path: bundlePath, owner_org: orgId }, { skipObjectCheck: true }).catch(() => false)
    throw error
  }
  const { token, expiresAt } = signed

  for (const warning of preflight.warnings) {
    const message = (warning as { message?: unknown })?.message
    if (typeof message === 'string')
      warnings.push(message)
  }

  return c.json({
    upload_token: token,
    expires_at: new Date(expiresAt * 1000).toISOString(),
    app_id: body.app_id,
    version: body.version,
    version_id: upserted.id,
    encrypted,
    checksum_algorithm: claims.checksum_algorithm,
    min_update_version: minUpdateVersion ?? null,
    delta: claims.delta,
    bundle_upload: { ...bundleUpload, max_size_bytes: MAX_UPLOAD_LENGTH_BYTES },
    ...(deltaPackUpload ? { delta_pack_upload: { ...deltaPackUpload, max_size_bytes: MAX_DELTA_PACK_BYTES } } : {}),
    channels: outcomes.map(outcome => ({
      name: outcome.channel,
      compatibility: outcome.result,
      incompatible_count: outcome.incompatibleCount,
      reasons: outcome.reasons,
      current_version: outcome.versionOldName ?? null,
    })),
    channels_skipped_same_checksum: channels.filter(channel => !channelsToAssign.includes(channel)),
    warnings,
    next_step: `PUT the zip to bundle_upload.url with header Content-Type: application/zip${deltaPackUpload ? ', PUT the delta pack to delta_pack_upload.url' : ''}, then call POST /bundle/upload/complete with { upload_token } before ${new Date(expiresAt * 1000).toISOString()}.`,
  })
}

// ---------------------------------------------------------------------------
// complete
// ---------------------------------------------------------------------------

async function readClaims(c: UploadContext, rawBody: unknown, apikey: ApikeyRow, allowExpired = false): Promise<UploadSessionClaims> {
  const parsed = safeParseSchema(tokenBodySchema, rawBody)
  if (!parsed.success)
    throw simpleError('invalid_body', 'Invalid body', { error: parsed.error })
  let claims: UploadSessionClaims
  try {
    // Abort accepts expired (still authentic) tokens so stale uploads can always be cleaned up.
    claims = await verifyBundleUploadToken<UploadSessionClaims>(getBundleUploadSessionSecret(c), parsed.data.upload_token, allowExpired ? 0 : undefined)
  }
  catch (error) {
    if (error instanceof BundleUploadTokenError) {
      if (error.reason === 'expired')
        throw quickError(410, 'upload_token_expired', 'The upload session expired. Call POST /bundle/upload/abort with the same token to clean it up, then run prepare again.')
      throw quickError(401, 'invalid_upload_token', 'Invalid upload token')
    }
    throw error
  }
  if (claims.v !== 1 || claims.apikey_id !== apikey.id)
    throw quickError(403, 'upload_token_mismatch', 'This upload token was issued to another API key')
  if (!(await checkPermission(c, 'app.upload_bundle', { appId: claims.app_id })))
    throw quickError(403, 'permission_denied', 'Missing permission app.upload_bundle', { app_id: claims.app_id })
  return claims
}

async function loadSessionVersion(c: UploadContext, claims: UploadSessionClaims) {
  type VersionRow = Pick<Database['public']['Tables']['app_versions']['Row'], 'id' | 'name' | 'app_id' | 'owner_org' | 'storage_provider' | 'deleted' | 'r2_path' | 'session_key' | 'checksum' | 'native_packages' | 'min_update_version' | 'updated_at'>
  let version: VersionRow | null = null
  try {
    // JSON rows keep updated_at in PostgREST's text form; claimSession matches on it.
    version = await withRlsContext(c, servicePrincipal, client => queryJsonOne<VersionRow>(
      client,
      'SELECT id, name, app_id, owner_org, storage_provider, deleted, r2_path, session_key, checksum, native_packages, min_update_version, updated_at FROM public.app_versions WHERE id = $1',
      [claims.version_id],
    ))
  }
  catch (error) {
    throw quickError(503, 'upstream_unavailable', 'Cannot load the upload session version', { error })
  }
  if (!version || version.app_id !== claims.app_id || version.name !== claims.version || version.owner_org !== claims.owner_org)
    throw quickError(404, 'upload_session_not_found', 'The bundle version for this upload session no longer exists')
  return version
}

type SessionVersion = Awaited<ReturnType<typeof loadSessionVersion>>

/**
 * open: uploadable (r2_path = bundle path). claimed: a complete call is finalizing it
 * (r2_path NULL). stale: claimed by a request that died (claim older than UPLOAD_CLAIM_STALE_MS).
 */
function sessionState(version: SessionVersion, claims: UploadSessionClaims, abort = false): 'open' | 'claimed' | 'stale' {
  if (version.storage_provider === 'r2') {
    throw quickError(409, 'upload_already_completed', abort
      ? 'This upload session was already completed; delete the bundle instead'
      : 'This upload session was already completed', { version: claims.version })
  }
  if (version.deleted || version.storage_provider !== 'r2-direct')
    throw quickError(409, 'upload_session_invalid', 'The bundle version is no longer uploadable', { storage_provider: version.storage_provider })
  if (version.r2_path === claims.bundle_path)
    return 'open'
  if (version.r2_path != null)
    throw quickError(409, 'upload_session_invalid', 'The bundle version is no longer uploadable', { storage_provider: version.storage_provider })
  const claimedAt = Date.parse(version.updated_at ?? '')
  if (Number.isFinite(claimedAt) && Date.now() - claimedAt < UPLOAD_CLAIM_STALE_MS) {
    throw quickError(409, 'upload_in_progress', abort
      ? 'A complete call is finalizing this upload, it cannot be aborted now. Check the bundle once it returns.'
      : 'Another complete call is finalizing this upload. Wait for it to return, then check the bundle.', { version: claims.version })
  }
  return 'stale'
}

/** Atomically take the upload for this complete call; losers get 409 upload_in_progress. */
async function claimSession(c: UploadContext, claims: UploadSessionClaims, version: SessionVersion) {
  const state = sessionState(version, claims)
  let claimed = false
  try {
    claimed = await withRlsContext(c, servicePrincipal, async (client) => {
      const result = state === 'open'
        ? await client.query(
            `UPDATE public.app_versions SET r2_path = NULL
            WHERE id = $1 AND storage_provider = 'r2-direct' AND deleted = false AND r2_path = $2
            RETURNING id`,
            [claims.version_id, claims.bundle_path],
          )
        : await client.query(
            `UPDATE public.app_versions SET r2_path = NULL
            WHERE id = $1 AND storage_provider = 'r2-direct' AND deleted = false AND r2_path IS NULL AND updated_at = $2::timestamptz
            RETURNING id`,
            [claims.version_id, version.updated_at!],
          )
      return result.rows.length === 1
    })
  }
  catch (error) {
    throw quickError(503, 'upstream_unavailable', 'Cannot claim the upload session, retry complete', { error })
  }
  if (!claimed)
    throw quickError(409, 'upload_in_progress', 'Another call changed this upload session. Wait for it to return, then check the bundle.', { version: claims.version })
}

/** Give the claim back after a retryable failure so complete (or abort) can run again. */
async function releaseClaim(c: UploadContext, claims: UploadSessionClaims) {
  try {
    await withRlsContext(c, servicePrincipal, client => client.query(
      `UPDATE public.app_versions SET r2_path = $2
      WHERE id = $1 AND storage_provider = 'r2-direct' AND deleted = false AND r2_path IS NULL`,
      [claims.version_id, claims.bundle_path],
    ))
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'bundle upload claim release failed', version_id: claims.version_id, error })
  }
}

async function removeSessionObjects(c: UploadContext, claims: UploadSessionClaims, includeBundle: boolean) {
  const paths = [claims.upload_path, claims.delta_pack_path, includeBundle ? claims.bundle_path : undefined]
  for (const path of paths) {
    if (path)
      await bundleStorage.removeObject(c, path).catch(error => cloudlog({ requestId: c.get('requestId'), message: 'bundle upload cleanup delete failed', path, error }))
  }
}

/**
 * Delete the unfinished version, then its objects. The row delete is conditional on the
 * session state the caller holds; objects are only removed once that delete matched, so a
 * finalized bundle (storage_provider 'r2') is never touched.
 */
async function discardSession(c: UploadContext, claims: UploadSessionClaims, state: 'open' | 'claimed' | 'stale', claimedAt?: string | null) {
  const deleted = await deleteFailedVersionRow(
    c,
    { id: claims.version_id, r2_path: state === 'open' ? claims.bundle_path : null, owner_org: claims.owner_org },
    { skipObjectCheck: true, ...(state === 'stale' && claimedAt ? { expectedUpdatedAt: claimedAt } : {}) },
  )
  if (deleted)
    await removeSessionObjects(c, claims, true)
  return deleted
}

interface InspectionResult {
  checksum: string
  deltaFiles: DeltaFile[] | null
}

/** One streamed pass over the uploaded zip: archive checksum, CLI code checks and, for server delta, file extraction. */
async function inspectBundle(c: UploadContext, claims: UploadSessionClaims, staged: StoredObjectInfo): Promise<InspectionResult> {
  // Every read is pinned to the ETag seen at stat, so the bytes checked are the bytes copied.
  const { size, etag } = staged
  const tailSize = Math.min(size, ZIP_TAIL_READ_SIZE)
  let entries: ZipEntry[]
  try {
    const tail = await bundleStorage.getObjectRange(c, claims.upload_path, size - tailSize, tailSize, etag)
    const location = findCentralDirectory(tail, size)
    const tailStart = size - tailSize
    const directory = location.centralDirectoryOffset >= tailStart
      ? tail.subarray(location.centralDirectoryOffset - tailStart, location.centralDirectoryOffset - tailStart + location.centralDirectorySize)
      : await bundleStorage.getObjectRange(c, claims.upload_path, location.centralDirectoryOffset, location.centralDirectorySize, etag)
    entries = parseCentralDirectory(directory, location.entryCount)
  }
  catch (error) {
    if (error instanceof BundleZipError)
      throw simpleError(error.code, error.message, error.moreInfo)
    throw error
  }

  if (claims.index_check && !hasRootIndexHtml(entries))
    throw simpleError('index_html_missing', 'index.html is missing at the root of the zip. Zip the content of your build folder (webDir), not the folder itself.')

  let deltaEntries: Set<ZipEntry> | null = null
  if (claims.delta === 'server') {
    const selected = selectDeltaEntries(entries)
    const withSpaces = selected.filter(entry => entry.name.includes(' '))
    if (withSpaces.length)
      throw simpleError('delta_file_name_invalid', `Files with spaces in their names (${withSpaces.slice(0, 20).map(entry => entry.name).join(', ')}). Please rename the files.`)
    if (selected.length === 0)
      throw simpleError('delta_manifest_empty', 'Cannot request a manifest upload for an empty manifest')
    if (selected.length > MAX_MANIFEST_ENTRIES)
      throw simpleError('error_manifest_too_large', `Delta manifests are limited to ${MAX_MANIFEST_ENTRIES} files (got ${selected.length}). Upload without delta or reduce files in the web build.`, { max: MAX_MANIFEST_ENTRIES, count: selected.length })
    const totalBytes = selected.reduce((sum, entry) => sum + entry.uncompressedSize, 0)
    if (selected.length > MAX_SERVER_DELTA_FILES || totalBytes > MAX_SERVER_DELTA_BYTES)
      throw simpleError('delta_too_large_for_server', `This bundle (${selected.length} files, ${Math.ceil(totalBytes / 1024 / 1024)} MB) exceeds the server-side delta limits (${MAX_SERVER_DELTA_FILES} files, ${MAX_SERVER_DELTA_BYTES / 1024 / 1024} MB). Upload without delta, or send a CLI delta pack. ${CLI_HINT}`, { files: selected.length, bytes: totalBytes })
    deltaEntries = new Set(selected)
  }

  const sha256 = claims.checksum_algorithm === 'sha256' ? createHash('sha256') : null
  const crc32 = claims.checksum_algorithm === 'crc32' ? new Crc32() : null
  let notifyFound = !claims.notify_check
  const deltaFiles: DeltaFile[] = []

  let deltaBytes = 0
  const wants = (entry: ZipEntry) => (claims.notify_check && isJsEntry(entry) && entry.uncompressedSize <= MAX_NOTIFY_SCAN_FILE_BYTES) || !!deltaEntries?.has(entry)
  const stream = (await bundleStorage.readObjectStream(c, claims.upload_path, etag))?.body
  if (!stream)
    throw quickError(409, 'upload_missing', 'The uploaded bundle disappeared during complete. PUT it to bundle_upload.url again, then retry complete.', { object: 'bundle' })
  try {
    await walkZipStream(stream, entries, wants, async (entry, compressed) => {
      const isDelta = !!deltaEntries?.has(entry)
      if (!isDelta && notifyFound)
        return
      const content = await inflateEntry(entry, compressed)
      if (!notifyFound && isJsEntry(entry) && containsAscii(content, 'notifyAppReady'))
        notifyFound = true
      if (isDelta) {
        // Running budget on real inflated bytes, on top of the declared-size check above.
        deltaBytes += content.byteLength
        if (deltaBytes > MAX_SERVER_DELTA_BYTES)
          throw new BundleZipError('delta_too_large_for_server', `This bundle exceeds the server-side delta limit of ${MAX_SERVER_DELTA_BYTES / 1024 / 1024} MB. Upload without delta, or send a CLI delta pack. ${CLI_HINT}`)
        const { payload, compression } = compressDeltaFile(content)
        deltaFiles.push({
          file_name: compression === 'brotli' ? `${entry.name}.br` : entry.name,
          file_hash: await sha256Hex(content),
          compression,
          payload,
          sha256: payload === content ? await sha256Hex(content) : await sha256Hex(payload),
        })
      }
    }, (bytes) => {
      sha256?.update(bytes)
      crc32?.update(bytes)
    }, Math.max(MAX_NOTIFY_SCAN_FILE_BYTES, MAX_SERVER_DELTA_BYTES))
  }
  catch (error) {
    if (error instanceof BundleZipError)
      throw simpleError(error.code, error.message, error.moreInfo)
    throw error
  }

  if (!notifyFound) {
    throw simpleError('notify_app_ready_missing', 'notifyAppReady() is missing in the build folder of your app. see: https://capgo.app/docs/plugins/updater/notifyappready. If you are sure your app has this code, set code_check: false or ignore_notify_app_ready: true')
  }
  return { checksum: sha256 ? sha256.digest('hex') : crc32!.digestHex(), deltaFiles: deltaEntries ? deltaFiles : null }
}

async function readDeltaPack(c: UploadContext, claims: UploadSessionClaims, sessionKey: string | null): Promise<{ manifest: DeltaPackManifest, files: DeltaFile[] }> {
  const path = claims.delta_pack_path!
  const stat = await bundleStorage.statObject(c, path)
  if (!stat)
    throw quickError(409, 'upload_missing', 'The delta pack was not uploaded yet. PUT it to delta_pack_upload.url, then retry complete.', { object: 'delta_pack' })
  if (stat.size > MAX_DELTA_PACK_BYTES)
    throw simpleError('delta_too_large_for_server', `The delta pack is larger than ${MAX_DELTA_PACK_BYTES / 1024 / 1024} MB. Upload without delta. ${CLI_HINT}`)
  const response = await bundleStorage.readObjectStream(c, path, stat.etag)
  if (!response)
    throw quickError(409, 'upload_missing', 'The delta pack disappeared during complete. PUT it to delta_pack_upload.url again, then retry complete.', { object: 'delta_pack' })
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (bytes.byteLength > MAX_DELTA_PACK_BYTES)
    throw simpleError('delta_too_large_for_server', `The delta pack is larger than ${MAX_DELTA_PACK_BYTES / 1024 / 1024} MB. Upload without delta. ${CLI_HINT}`)
  try {
    return await extractDeltaPack(bytes, {
      hasSessionKey: !!sessionKey,
      maxEntries: Math.min(MAX_MANIFEST_ENTRIES, MAX_SERVER_DELTA_FILES),
      maxPayloadBytes: MAX_SERVER_DELTA_BYTES,
      hint: CLI_HINT,
    })
  }
  catch (error) {
    if (error instanceof BundleZipError)
      throw simpleError(error.code, error.message, error.moreInfo)
    throw error
  }
}

interface DeltaPrefixListing {
  existingSizes: Map<string, number>
  complete: boolean
}

async function withR2Timeout<T>(operation: () => Promise<T>, timeoutMs: number, label: string): Promise<T> {
  if (timeoutMs <= 0)
    return operation()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      operation(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs)
      }),
    ])
  }
  finally {
    if (timer !== undefined)
      clearTimeout(timer)
  }
}

async function listExistingDeltaObjects(
  c: UploadContext,
  r2Bucket: R2Bucket,
  prefix: string,
  wantedPaths: ReadonlySet<string>,
  maxPages: number,
  listTimeoutMs: number,
): Promise<DeltaPrefixListing> {
  const existingSizes = new Map<string, number>()
  if (wantedPaths.size === 0)
    return { existingSizes, complete: true }

  let cursor: string | undefined
  let pages = 0
  try {
    while (pages < maxPages && existingSizes.size < wantedPaths.size) {
      const listed = await withR2Timeout(
        () => r2Bucket.list({ prefix, limit: R2_DELTA_LIST_PAGE_LIMIT, cursor }),
        listTimeoutMs,
        'R2 delta list',
      )
      pages++
      for (const object of listed.objects) {
        if (wantedPaths.has(object.key))
          existingSizes.set(object.key, object.size)
      }
      if (!listed.truncated)
        return { existingSizes, complete: true }
      if (!listed.cursor)
        return { existingSizes, complete: false }
      cursor = listed.cursor
    }
  }
  catch (error) {
    cloudlog({ requestId: c.get('requestId'), message: 'bundle upload delta R2 list failed, falling back to head', prefix, pages, error })
    return { existingSizes, complete: false }
  }

  return { existingSizes, complete: existingSizes.size === wantedPaths.size }
}

/** Reserve manifest paths, write blobs (skipping existing objects) and persist manifest rows like set_manifest. */
export async function writeDeltaManifest(
  c: UploadContext,
  claims: UploadSessionClaims,
  sessionKey: string | null,
  files: DeltaFile[],
  format: ManifestUploadRequest['file_hash_format'],
  encryptionEnabled: boolean,
  options?: {
    maxListPages?: number
    listMinFiles?: number
    listTimeoutMs?: number
    headTimeoutMs?: number
    putTimeoutMs?: number
  },
) {
  let prefix: string
  let paths: string[]
  try {
    const request = validateManifestUploadRequest({
      protocol_version: 1,
      version_id: claims.version_id,
      delta_encryption: { enabled: encryptionEnabled },
      manifest_upload_auto_enabled: false,
      file_hash_format: format,
      entries: files.map((file, index) => ({
        id: index,
        file_name: file.file_name,
        compression: file.compression,
        file_hash: file.file_hash,
        uploaded_bytes_sha256: file.sha256,
        uploaded_bytes_size: file.payload.byteLength,
      })),
    })
    const resolved = await resolveManifestUploadPaths(request, {
      ownerOrg: claims.owner_org,
      appId: claims.app_id,
      sessionKey,
    })
    prefix = resolved.defaultS3PathPrefix
    paths = resolved.paths
  }
  catch (error) {
    if (error instanceof ManifestUploadRequestError)
      throw quickError(error.status, error.code, error.message, error.moreInfo)
    throw error
  }

  let uploaded = 0
  let results: ManifestPersistEntry[]
  const r2Bucket = getDirectR2Bucket(c)
  if (r2Bucket) {
    const wantedPaths = new Set(paths)
    const listMinFiles = options?.listMinFiles ?? R2_DELTA_LIST_MIN_FILES
    const listTimeoutMs = options?.listTimeoutMs ?? R2_DELTA_LIST_TIMEOUT_MS
    const headTimeoutMs = options?.headTimeoutMs ?? R2_DELTA_HEAD_TIMEOUT_MS
    const putTimeoutMs = options?.putTimeoutMs ?? R2_DELTA_PUT_TIMEOUT_MS
    const maxListPages = Math.max(1, options?.maxListPages ?? R2_DELTA_LIST_MAX_PAGES)
    // Skip prefix listing on small uploads (<= R2_DELTA_LIST_MIN_FILES) so apps with
    // tens of thousands of stored delta objects do not paginate 50 list pages for a few files.
    const { existingSizes, complete } = wantedPaths.size > listMinFiles
      ? await listExistingDeltaObjects(c, r2Bucket, prefix, wantedPaths, maxListPages, listTimeoutMs)
      : { existingSizes: new Map<string, number>(), complete: false }
    results = await mapWithConcurrency(files, R2_DELTA_STORAGE_CONCURRENCY, async (file, index) => {
      const path = paths[index]!
      let fileSize = existingSizes.get(path)
      if (fileSize === undefined && !complete) {
        const existing = await withR2Timeout(() => r2Bucket.head(path), headTimeoutMs, 'R2 delta head')
        if (existing)
          fileSize = existing.size
      }
      if (fileSize === undefined) {
        await withR2Timeout(
          () => r2Bucket.put(path, file.payload, {
            httpMetadata: { contentType: 'application/octet-stream' },
          }),
          putTimeoutMs,
          'R2 delta put',
        )
        uploaded++
        fileSize = file.payload.byteLength
      }
      const entry: ManifestPersistEntry = { file_name: file.file_name, file_hash: file.file_hash, s3_path: path, file_size: fileSize }
      return entry
    })
  }
  else {
    results = await mapWithConcurrency(files, STORAGE_CONCURRENCY, async (file, index) => {
      const path = paths[index]!
      let info = await bundleStorage.statObject(c, path)
      if (!info) {
        await bundleStorage.putObject(c, path, file.payload)
        uploaded++
        info = { size: file.payload.byteLength, etag: null, lastModified: null }
      }
      const entry: ManifestPersistEntry = { file_name: file.file_name, file_hash: file.file_hash, s3_path: path, file_size: info.size }
      return entry
    })
  }

  await persistVersionManifestEntries(
    c,
    { id: claims.version_id, app_id: claims.app_id },
    results,
    { s3PathPrefix: `orgs/${claims.owner_org}/apps/${claims.app_id}/`, trustFileSizes: true },
  )
  return { files: files.length, uploaded, reused: files.length - uploaded, brotli: files.filter(file => file.compression === 'brotli').length }
}

async function linkedVersionOf(c: UploadContext, appId: string, versionId: number | null) {
  if (!versionId)
    return null
  let data: { id: number, name: string, deleted: boolean } | null = null
  try {
    data = await withRlsContext(c, servicePrincipal, client => queryJsonOne<{ id: number, name: string, deleted: boolean }>(
      client,
      'SELECT id, name, deleted FROM public.app_versions WHERE app_id = $1 AND id = $2',
      [appId, versionId],
    ))
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'linked version lookup failed', app_id: appId, version_id: versionId, error })
  }
  return data && !data.deleted ? { id: data.id, name: data.name } : null
}

async function linkChannels(c: UploadContext, claims: UploadSessionClaims, apikey: ApikeyRow, channels: string[], targets: Map<string, UploadTargetChannel | null>, warnings: string[]) {
  const updated: string[] = []
  const rollout = claims.rollout
  for (const channel of channels) {
    const target = targets.get(channel) ?? null
    try {
      if (rollout) {
        const previous = target?.rollout_percentage_bps
        const next = rollout.bps ?? previous ?? 0
        const resume = target?.rollout_version === claims.version_id && next > 0
        const paused = rollout.paused ?? (resume ? false : undefined)
        await postChannel(c, {
          app_id: claims.app_id,
          channel,
          rolloutVersion: claims.version,
          rolloutPercentageBps: next,
          rolloutEnabled: next > 0,
          ...(rollout.advance ? { advanceRollout: true } : {}),
          ...(paused !== undefined ? { rolloutPaused: paused } : {}),
          ...(rollout.cache_ttl_seconds != null ? { rolloutCacheTtlSeconds: rollout.cache_ttl_seconds } : {}),
          ...(claims.self_assign ? { allow_device_self_set: true } : {}),
        }, apikey)
      }
      else if (target) {
        const canSelfAssign = claims.self_assign && await checkPermission(c, 'channel.update_settings', { appId: claims.app_id, channelId: target.id })
        if (claims.self_assign && !canSelfAssign)
          warnings.push('Cannot enable device self-assign because this API key lacks channel.update_settings')
        if (canSelfAssign)
          await postChannel(c, { app_id: claims.app_id, channel, version: claims.version, allow_device_self_set: true }, apikey)
        else
          await setChannel(c, { app_id: claims.app_id, version_id: claims.version_id, channel_id: target.id }, apikey)
        if (target.rollout_enabled && target.rollout_version != null)
          warnings.push(`Channel ${channel} has an active progressive rollout. Linking this bundle as the stable version resets that rollout.`)
      }
      else {
        await postChannel(c, { app_id: claims.app_id, channel, version: claims.version, ...(claims.self_assign ? { allow_device_self_set: true } : {}) }, apikey)
      }
      updated.push(channel)
    }
    catch (error) {
      const cause = error instanceof HTTPException ? (error.cause as { error?: string, message?: string } | undefined) : undefined
      throw quickError(error instanceof HTTPException ? error.status : 500, 'channel_update_failed', `Bundle ${claims.version} was uploaded but channel ${channel} was not updated: ${cause?.message ?? (error as Error)?.message ?? 'unknown error'}`, {
        channel,
        cause: cause?.error ?? null,
        updated_channels: updated,
        version_id: claims.version_id,
      })
    }
  }
  return updated
}

/**
 * Mirrors the prepare-time compatibility checks for channels whose bundle or
 * disable_auto_update changed since prepare (the CLI checks right before it links).
 * Unchanged channels keep their prepare outcome. Returns the updated session channels and
 * the min_update_version the finalized row must carry.
 */
async function recheckChangedChannels(
  c: UploadContext,
  claims: UploadSessionClaims,
  apikey: ApikeyRow,
  version: SessionVersion,
  channels: string[],
  contexts: Map<string, ChannelContext | null>,
  warnings: string[],
): Promise<{ sessionChannels: SessionChannel[], minUpdateVersion: string | null }> {
  const sessionChannels = claims.channels.map(channel => ({ ...channel }))
  const options: CompatibilityOptions = {
    version: claims.version,
    native_packages: (Array.isArray(version.native_packages) ? version.native_packages : []) as unknown as CompatibilityOptions['native_packages'],
    ignore_metadata_check: claims.compat.ignore_metadata_check,
    auto_min_update_version: claims.compat.auto_min_update_version,
    min_update_version: claims.compat.min_update_version,
  }
  const changed: CompatibilityOutcome[] = []
  for (const channel of channels) {
    const session = sessionChannels.find(entry => entry.name === channel)
    if (!session)
      continue
    let context: ChannelContext | null
    try {
      context = contexts.has(channel) ? contexts.get(channel)! : await loadChannelContext(c, apikey, claims.app_id, channel)
      contexts.set(channel, context)
    }
    catch (error) {
      cloudlog({ requestId: c.get('requestId'), message: 'bundle upload channel recheck failed', channel, error })
      throw quickError(503, 'cannot_load_channel', `Cannot load channel ${channel} for compatibility checks, retry complete`, { channel })
    }
    const currentId = context?.version?.id != null ? String(context.version.id) : undefined
    if (currentId === session.version_old_id && context?.disable_auto_update === session.disable_auto_update)
      continue
    const outcome = verifyChannelCompatibility(options, channel, context, warnings)
    changed.push(outcome)
    session.compatibility = outcome.result
    session.incompatible_count = outcome.incompatibleCount
    session.version_old_id = outcome.versionOldId
    session.version_old_name = outcome.versionOldName
    session.disable_auto_update = outcome.disableAutoUpdate
    warnings.push(`Channel ${channel} changed since prepare; compatibility was checked again against ${outcome.versionOldName ?? 'an empty channel'}.`)
    trackStyleEvent(c, claims.owner_org, claims.app_id, 'Bundle Upload Compatibility Checked', {
      result: outcome.result,
      incompatible_count: outcome.incompatibleCount,
      channel,
      channel_name: channel,
      ...(outcome.reasons.length ? { reasons: outcome.reasons.join(',') } : {}),
      ...(outcome.result === 'skipped' ? { skip_reason: claims.compat.ignore_metadata_check ? 'ignore_metadata_check' : 'no_remote_metadata' } : {}),
    })
  }

  const incompatible = changed.filter(outcome => outcome.result === 'incompatible')
  if (incompatible.length && claims.compat.fail_on_incompatible && !claims.accept_incompatible) {
    const label = incompatible.map(outcome => outcome.channel).join(', ')
    const incompatibleCount = incompatible.reduce((max, outcome) => Math.max(max, outcome.incompatibleCount), 0)
    trackStyleEvent(c, claims.owner_org, claims.app_id, 'Bundle Upload Blocked', { reason: 'incompatible', channel: label, channel_name: label, channel_names: label, channel_count: incompatible.length, incompatible_count: incompatibleCount, interactive: false })
    throw simpleError('incompatible_bundle', `Upload aborted: bundle is incompatible with channel${incompatible.length > 1 ? 's' : ''} "${label}" (${incompatibleCount} native package(s) changed). A native build / app-store update is required, or remove fail_on_incompatible to upload anyway.`, { channels: incompatible.map(outcome => outcome.channel) })
  }
  if (incompatible.length && claims.accept_incompatible)
    warnings.push('Proceeding because accept_incompatible was set. The incompatible-bundle crash warning will not be emailed.')

  const minUpdateVersion = pickHighestMinUpdateVersion([version.min_update_version ?? undefined, ...changed.map(outcome => outcome.minUpdateVersion)]) ?? null
  return { sessionChannels, minUpdateVersion }
}

/** Copy the verified staged zip to the bundle path and check the copy is that object. */
async function promoteStagedBundle(c: UploadContext, claims: UploadSessionClaims, staged: StoredObjectInfo) {
  await bundleStorage.copyObject(c, claims.upload_path, claims.bundle_path, staged.etag)
  const live = await bundleStorage.statObject(c, claims.bundle_path)
  if (!live || live.size !== staged.size || (staged.etag && live.etag && live.etag !== staged.etag)) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'bundle upload copy verification failed', version_id: claims.version_id, staged, live })
    throw quickError(503, 'storage_unavailable', 'Cannot verify the bundle copy, retry complete')
  }
}

interface FinishedUpload {
  checksum: string
  channels: string[]
  skippedSameChecksum: string[]
  deltaStats: Awaited<ReturnType<typeof writeDeltaManifest>> | null
  targets: Map<string, UploadTargetChannel | null>
  sessionChannels: SessionChannel[]
  size: number
}

/** Everything complete does while it holds the claim, ending with the conditional finalize. */
async function finishClaimedUpload(c: UploadContext, claims: UploadSessionClaims, apikey: ApikeyRow, version: SessionVersion, warnings: string[]): Promise<FinishedUpload> {
  const staged = await bundleStorage.statObject(c, claims.upload_path).catch((error: unknown) => {
    throw quickError(503, 'storage_unavailable', 'Cannot check the uploaded bundle, retry complete', { reason: (error as Error)?.message })
  })
  if (!staged || staged.size === 0)
    throw quickError(409, 'upload_missing', 'The bundle zip was not uploaded yet. PUT it to bundle_upload.url, then retry complete.', { object: 'bundle' })

  if (staged.size > MAX_UPLOAD_LENGTH_BYTES)
    throw simpleError('bundle_too_large', `The bundle size is ${Math.floor(staged.size / 1024 / 1024)} Mb, this is greater than the maximum upload length ${Math.floor(MAX_UPLOAD_LENGTH_BYTES / 1024 / 1024)} Mb`, { size_bytes: staged.size })
  if (staged.size > ALERT_UPLOAD_SIZE_BYTES) {
    const sizeMb = Math.floor(staged.size / 1024 / 1024)
    warnings.push(`The bundle size is ${sizeMb} Mb, this may take a while to download for users. Learn how to optimize your assets https://capgo.app/blog/optimise-your-images-for-updates/`)
    cliStyleEvent(c, claims.owner_org, claims.app_id, 'app-error', 'App Too Large', { size_mb: sizeMb, recommended_size_mb: Math.floor(ALERT_UPLOAD_SIZE_BYTES / 1024 / 1024) })
  }

  let checksum: string
  let deltaFiles: DeltaFile[] | null = null
  if (claims.encrypted) {
    checksum = claims.checksum!
  }
  else {
    const inspection = await inspectBundle(c, claims, staged)
    if (claims.checksum && claims.checksum.toLowerCase() !== inspection.checksum)
      throw simpleError('checksum_mismatch', 'The uploaded zip does not match the checksum given to prepare', { expected: claims.checksum, actual: inspection.checksum })
    checksum = inspection.checksum
    deltaFiles = inspection.deltaFiles
  }
  // A checksum set at prepare is identity-locked on the row; keep that exact value.
  if (version.checksum)
    checksum = version.checksum

  let channels = claims.channels.map(channel => channel.name)
  let skippedSameChecksum: string[] = []
  const contexts = new Map<string, ChannelContext | null>()
  if (claims.checksum_check) {
    const filtered = await channelsAfterChecksumCheck(c, apikey, claims.app_id, channels, checksum, contexts)
    channels = filtered.toAssign
    skippedSameChecksum = filtered.alreadyCurrent
    if (skippedSameChecksum.length)
      warnings.push(`Skipping channel${skippedSameChecksum.length > 1 ? 's' : ''} ${skippedSameChecksum.join(', ')} because they already have this bundle content.`)
  }

  const { sessionChannels, minUpdateVersion } = await recheckChangedChannels(c, claims, apikey, version, channels, contexts, warnings)
  const targets = await preflightChannelAssignments(c, claims.app_id, channels, claims.self_assign, claims.rollout)

  let deltaStats: FinishedUpload['deltaStats'] = null
  if (claims.delta === 'server' && deltaFiles) {
    deltaStats = await writeDeltaManifest(c, claims, version.session_key, deltaFiles, 'sha256_hex', false)
  }
  else if (claims.delta === 'pack') {
    const pack = await readDeltaPack(c, claims, version.session_key)
    deltaStats = await writeDeltaManifest(c, claims, version.session_key, pack.files, pack.manifest.file_hash_format, pack.manifest.delta_encryption.enabled)
  }

  await promoteStagedBundle(c, claims, staged)

  // Finalize by id, only while this call still holds the claim; legacy manifest jsonb stays null.
  let finalized = false
  try {
    const setChecksum = !version.checksum
    const setMinUpdateVersion = minUpdateVersion !== (version.min_update_version ?? null)
    finalized = await withRlsContext(c, servicePrincipal, async (client) => {
      const result = await client.query(
        `UPDATE public.app_versions SET
          storage_provider = 'r2',
          r2_path = $2,
          checksum = CASE WHEN $3::boolean THEN $4 ELSE checksum END,
          min_update_version = CASE WHEN $5::boolean THEN $6 ELSE min_update_version END
        WHERE id = $1 AND storage_provider = 'r2-direct' AND deleted = false AND r2_path IS NULL
        RETURNING id, checksum`,
        [claims.version_id, claims.bundle_path, setChecksum, setChecksum ? checksum : null, setMinUpdateVersion, setMinUpdateVersion ? minUpdateVersion : null],
      )
      if (result.rows.length !== 1)
        return false
      if (staged.size > 0) {
        const storedChecksum = (result.rows[0] as { checksum?: string | null }).checksum ?? checksum ?? ''
        await client.query(
          `INSERT INTO public.app_versions_meta (id, app_id, owner_org, size, checksum)
          VALUES ($1, $2, $3, $4, $5)
          ON CONFLICT (id) DO UPDATE SET
            app_id = EXCLUDED.app_id,
            owner_org = EXCLUDED.owner_org,
            size = CASE
              WHEN EXCLUDED.size > 0 THEN EXCLUDED.size
              WHEN public.app_versions_meta.size > 0 THEN public.app_versions_meta.size
              ELSE EXCLUDED.size
            END,
            checksum = COALESCE(NULLIF(EXCLUDED.checksum, ''), public.app_versions_meta.checksum)`,
          [claims.version_id, claims.app_id, claims.owner_org, staged.size, storedChecksum],
        )
      }
      return true
    })
  }
  catch (finalizeError) {
    throw quickError(503, 'upstream_unavailable', 'Cannot finalize the bundle version, retry complete', { error: finalizeError })
  }
  if (!finalized) {
    // The row was removed (or re-claimed) under us: the copied zip has no owner any more.
    let still = false
    try {
      still = await withRlsContext(c, servicePrincipal, async client =>
        (await client.query('SELECT id FROM public.app_versions WHERE id = $1', [claims.version_id])).rows.length === 1)
    }
    catch (error) {
      cloudlogErr({ requestId: c.get('requestId'), message: 'finalize version recheck failed', version_id: claims.version_id, error })
    }
    if (!still)
      await removeSessionObjects(c, claims, true)
    throw quickError(409, 'upload_session_invalid', 'The bundle version changed while complete was running', { version: claims.version })
  }
  await removeSessionObjects(c, claims, false)
  return { checksum, channels, skippedSameChecksum, deltaStats, targets, sessionChannels, size: staged.size }
}

/**
 * A retried complete on a session this upload already finalized: the artifact is done, but a
 * channel update may have failed (channel_update_failed). Link only the channels that do not
 * serve this bundle yet; with nothing left it stays upload_already_completed.
 */
async function resumeChannelAssignments(c: UploadContext, claims: UploadSessionClaims, apikey: ApikeyRow, version: SessionVersion): Promise<Response | null> {
  if (version.storage_provider !== 'r2' || version.deleted || version.r2_path !== claims.bundle_path)
    return null
  const requested = claims.channels.map(channel => channel.name)
  const targets = await preflightChannelAssignments(c, claims.app_id, requested, claims.self_assign, claims.rollout)
  // Only channels still on the bundle they had at prepare: never undo a deploy made since.
  let remaining = requested.filter((channel) => {
    const target = targets.get(channel)
    const atPrepare = claims.channels.find(entry => entry.name === channel)?.version_old_id
    const current = target?.version != null ? String(target.version) : undefined
    if (current !== atPrepare)
      return false
    return claims.rollout ? target?.rollout_version !== claims.version_id : target?.version !== claims.version_id
  })
  if (claims.checksum_check && remaining.length && version.checksum)
    remaining = (await channelsAfterChecksumCheck(c, apikey, claims.app_id, remaining, version.checksum, new Map())).toAssign
  if (!remaining.length)
    return null
  const warnings = ['Resumed the channel updates of an already uploaded bundle; the bundle itself was not processed again.']
  const updatedChannels = await linkChannels(c, claims, apikey, remaining, targets, warnings)
  return c.json({
    ...BRES,
    app_id: claims.app_id,
    version: claims.version,
    version_id: claims.version_id,
    checksum: version.checksum,
    encrypted: claims.encrypted,
    storage_provider: 'r2',
    resumed: true,
    channels_updated: updatedChannels,
    channels_skipped_same_checksum: [],
    delta: null,
    deleted_linked_bundles: [],
    warnings,
  })
}

export async function completeBundleUpload(c: UploadContext, rawBody: unknown, apikey: ApikeyRow): Promise<Response> {
  const claims = await readClaims(c, rawBody, apikey)
  const version = await loadSessionVersion(c, claims)
  const resumed = await resumeChannelAssignments(c, claims, apikey, version)
  if (resumed) {
    await recordCicdDeploy(c, { appId: claims.app_id, product: 'ota', apikeyRbacId: apikey.rbac_id })
    return resumed
  }
  await claimSession(c, claims, version)

  const warnings: string[] = []
  let finished: FinishedUpload
  try {
    finished = await finishClaimedUpload(c, claims, apikey, version, warnings)
  }
  catch (rawError) {
    const error = rawError instanceof StorageObjectChangedError
      ? quickError(409, 'upload_changed', 'The uploaded file changed while complete was running. Retry complete.')
      : rawError
    try {
      if (isUploadRejection(error))
        await discardSession(c, claims, 'claimed')
      else
        await releaseClaim(c, claims)
    }
    catch (cleanupError) {
      cloudlogErr({ requestId: c.get('requestId'), message: 'bundle upload cleanup failed', version_id: claims.version_id, error: cleanupError })
    }
    throw error
  }
  const { checksum, channels, skippedSameChecksum, deltaStats, targets, sessionChannels } = finished

  const canDeleteBundle = claims.delete_linked_bundle && await checkPermission(c, 'bundle.delete', { appId: claims.app_id })
  if (claims.delete_linked_bundle && !canDeleteBundle)
    warnings.push('Cannot delete linked bundle on upload because this API key lacks bundle.delete')
  const linkedBundles = canDeleteBundle
    ? await Promise.all(channels.map(async channel => ({ channel, version: await linkedVersionOf(c, claims.app_id, targets.get(channel)?.version ?? null) })))
    : []

  const updatedChannels = await linkChannels(c, claims, apikey, channels, targets, warnings)

  const deletedLinkedBundles: string[] = []
  const deletedIds = new Set<number>()
  for (const linked of linkedBundles) {
    if (!linked.version || !updatedChannels.includes(linked.channel) || deletedIds.has(linked.version.id) || linked.version.id === claims.version_id)
      continue
    try {
      await deleteBundle(c, { app_id: claims.app_id, version: linked.version.name }, apikey)
      deletedIds.add(linked.version.id)
      deletedLinkedBundles.push(linked.version.name)
    }
    catch (error) {
      warnings.push(`Cannot delete linked bundle ${linked.version.name}: ${(error as Error)?.message ?? 'unknown error'}`)
    }
  }

  await recordCicdDeploy(c, { appId: claims.app_id, product: 'ota', apikeyRbacId: apikey.rbac_id })

  // Same event properties as CLI uploads, so upload method, encryption and delta
  // adoption read from one event (the per-step events are not sent to PostHog).
  emitEvent(c, {
    channel: 'app',
    event: 'App Uploaded',
    org_id: claims.owner_org,
    tags: { 'app-id': claims.app_id, 'bundle': claims.version },
    nonPersonTags: {
      encryption: claims.encrypted ? 'v2' : 'none',
      upload_method: 'upload_session',
      delta: claims.delta !== 'none',
    },
  } as TrackEventBody)
  cliStyleEvent(c, claims.owner_org, claims.app_id, 'app', 'Bundle Uploaded', { bundle: claims.version }, true)
  for (const channel of sessionChannels) {
    if (channel.compatibility !== 'incompatible')
      continue
    trackStyleEvent(c, claims.owner_org, claims.app_id, 'Bundle Incompatible', {
      source: 'upload',
      channel: channel.name,
      channel_name: channel.name,
      channel_overwritten: updatedChannels.includes(channel.name),
      version_new_name: claims.version,
      ...(channel.version_old_id ? { version_old_id: channel.version_old_id } : {}),
      ...(channel.version_old_name ? { version_old_name: channel.version_old_name } : {}),
      ...(claims.accept_incompatible ? { incompatibility_accepted: true } : {}),
    })
  }

  return c.json({
    ...BRES,
    app_id: claims.app_id,
    version: claims.version,
    version_id: claims.version_id,
    checksum,
    encrypted: claims.encrypted,
    storage_provider: 'r2',
    size_bytes: finished.size,
    channels_updated: updatedChannels,
    channels_skipped_same_checksum: skippedSameChecksum,
    delta: deltaStats ? { mode: claims.delta, ...deltaStats } : null,
    deleted_linked_bundles: deletedLinkedBundles,
    warnings,
  })
}

// ---------------------------------------------------------------------------
// abort
// ---------------------------------------------------------------------------

export async function abortBundleUpload(c: UploadContext, rawBody: unknown, apikey: ApikeyRow): Promise<Response> {
  const claims = await readClaims(c, rawBody, apikey, true)
  const version = await loadSessionVersion(c, claims)
  const state = sessionState(version, claims, true)
  if (!(await discardSession(c, claims, state, version.updated_at)))
    throw quickError(409, 'upload_in_progress', 'The upload session changed while aborting (a complete call may have finished it). Check the bundle, then retry abort if it is still unfinished.', { version: claims.version })
  return c.json({ ...BRES, app_id: claims.app_id, version: claims.version, aborted: true })
}
