import { z } from 'zod'
import { CLI_PROJECT_MODES } from '../framework/mode'
import { buildCacheKeyOptionSchema, buildCacheOptionSchema, buildCredentialsSchema } from './build'
import { localizedReleaseNotesSchema, rejectConflictingBooleanGroup } from './common'
import { deviceDataCollectionOptionsSchema } from './deviceDataCollection'

export const capacitorConfigOptionSchema = z.string().min(1).describe('Capacitor config source to update')

// ============================================================================
// SDK Result Schema
// ============================================================================

// Note: SDKResult<T> is generic and kept as interface for generic parameter support
export interface SDKResult<T = void> {
  success: boolean
  data?: T
  error?: string
  errorContext?: Record<string, unknown>
  securityPolicyMessage?: string
  isSecurityPolicyError?: boolean
  warnings?: string[]
}

// ============================================================================
// SDK App Schemas
// ============================================================================

export const addAppOptionsSchema = z.object({
  appId: z.string(),
  name: z.string().optional(),
  icon: z.string().optional(),
  apikey: z.string().optional(),
  apiHost: z.string().optional(),
  filesHost: z.string().optional(),
})

export type AddAppOptions = z.infer<typeof addAppOptionsSchema>

export const updateAppOptionsSchema = z.object({
  appId: z.string(),
  name: z.string().optional(),
  icon: z.string().optional(),
  retention: z.number().optional().describe('Days to keep unused bundles (0 = infinite)'),
  exposeMetadata: z.boolean().optional().describe('Expose bundle link and comment to the updater plugin'),
  preview: z.boolean().optional().describe('Enable bundle and channel preview QR codes'),
  allowDeviceCustomId: z.boolean().optional().describe('Let devices set a custom device ID'),
  blockProviderInfraRequests: z.boolean().optional().describe('Block requests coming from cloud provider infrastructure'),
  buildTimeoutMinutes: z.number().int().min(5).max(360).optional().describe('Native build timeout in minutes'),
  iosStoreUrl: z.string().optional().describe('App Store URL (empty string clears it)'),
  androidStoreUrl: z.string().optional().describe('Google Play URL (empty string clears it)'),
  defaultUploadChannel: z.string().optional().describe('Channel new bundles are uploaded to by default'),
  defaultDownloadChannel: z.string().optional().describe('Channel devices download from by default'),
  disableDownloadChannels: z.boolean().optional().describe('Unset every default download channel'),
  apikey: z.string().optional(),
  apiHost: z.string().optional(),
  filesHost: z.string().optional(),
}).merge(deviceDataCollectionOptionsSchema)

export type UpdateAppOptions = z.infer<typeof updateAppOptionsSchema>

export const appInfoSchema = z.object({
  appId: z.string(),
  name: z.string(),
  iconUrl: z.string().optional(),
  createdAt: z.date(),
})

export type AppInfo = z.infer<typeof appInfoSchema>

export const starRepoOptionsSchema = z.object({
  repository: z.string().optional(),
})

export type StarRepoOptions = z.infer<typeof starRepoOptionsSchema>

export const starAllRepositoriesOptionsSchema = z.object({
  repositories: z.array(z.string().min(1)).optional(),
  minDelayMs: z.number().int().min(0).optional(),
  maxDelayMs: z.number().int().min(0).optional(),
  maxConcurrency: z.number().int().min(1).max(16).optional(),
})

export type StarAllRepositoriesOptions = z.infer<typeof starAllRepositoriesOptionsSchema>

// ============================================================================
// SDK Bundle Schemas
// ============================================================================

export const uploadOptionsSchema = z.object({
  appId: z.string(),
  path: z.string(),
  mode: z.enum(CLI_PROJECT_MODES).optional(),
  bundle: z.string().optional(),
  channel: z.string().optional(),
  rollout: z.number().min(0).max(100).optional(),
  rolloutPercentageBps: z.number().int().min(0).max(10000).optional(),
  rolloutCacheTtlSeconds: z.number().int().min(60).max(31536000).optional(),
  apikey: z.string().optional(),
  external: z.string().optional(),
  encrypt: z.boolean().optional(),
  encryptionKey: z.string().optional(),
  // Sign with the OTA private key stored in the Capgo key vault (needs CAPGO_KEY_VAULT_SECRET or vaultSecretFile).
  useKeyVault: z.boolean().optional(),
  vaultSecretFile: z.string().optional(),
  apiHost: z.string().optional(),
  filesHost: z.string().optional(),
  timeout: z.number().optional(),
  useTus: z.boolean().optional(),
  comment: z.string().optional(),
  minUpdateVersion: z.string().optional(),
  autoMinUpdateVersion: z.boolean().optional(),
  autoSetBundle: z.boolean().optional(),
  autoBump: z.union([
    z.boolean(),
    z.enum(['major', 'minor', 'patch', 'fix', 'metadata', 'ai']),
  ]).optional(),
  selfAssign: z.boolean().optional(),
  packageJsonPaths: z.string().optional(),
  ignoreCompatibilityCheck: z.boolean().optional(),
  acceptIncompatible: z.boolean().optional(),
  disableCodeCheck: z.boolean().optional(),
  useZip: z.boolean().optional(),
  delta: z.boolean().optional(),
  deltaOnly: z.boolean().optional(),
  encryptDelta: z.boolean().optional(),
  capacitorConfig: capacitorConfigOptionSchema.optional(),
}).superRefine((value, ctx) => {
  rejectConflictingBooleanGroup(value, ctx, ['acceptIncompatible', 'ignoreCompatibilityCheck'])
})

export type UploadOptions = z.infer<typeof uploadOptionsSchema>

export const uploadResultSchema = z.object({
  success: z.boolean(),
  bundleId: z.string().optional(),
  bundleUrl: z.string().optional(),
  checksum: z.string().nullable().optional(),
  encryptionMethod: z.enum(['none', 'v1', 'v2']).optional(),
  sessionKey: z.string().optional(),
  ivSessionKey: z.string().nullable().optional(),
  storageProvider: z.string().optional(),
  skipped: z.boolean().optional(),
  reason: z.string().optional(),
  error: z.string().optional(),
  warnings: z.array(z.string()).optional(),
})

export type UploadResult = z.infer<typeof uploadResultSchema>

export const bundleInfoSchema = z.object({
  id: z.string(),
  version: z.string(),
  channel: z.string().optional(),
  uploadedAt: z.date(),
  size: z.number(),
  encrypted: z.boolean(),
})

export type BundleInfo = z.infer<typeof bundleInfoSchema>

export const cleanupOptionsSchema = z.object({
  appId: z.string(),
  keep: z.number().optional(),
  bundle: z.string().optional(),
  force: z.boolean().optional(),
  ignoreChannel: z.boolean().optional(),
  apikey: z.string().optional(),
  apiHost: z.string().optional(),
  filesHost: z.string().optional(),
})

export type CleanupOptions = z.infer<typeof cleanupOptionsSchema>

// ============================================================================
// SDK Key Schemas
// ============================================================================

export const generateKeyOptionsSchema = z.object({
  force: z.boolean().optional().describe('Overwrite existing keys if they exist'),
  setupChannel: z.boolean().optional(),
  capacitorConfig: capacitorConfigOptionSchema.optional(),
})

export type GenerateKeyOptions = z.infer<typeof generateKeyOptionsSchema>

export const saveKeyOptionsSchema = z.object({
  keyPath: z.string().optional(),
  keyData: z.string().optional(),
  setupChannel: z.boolean().optional(),
  capacitorConfig: capacitorConfigOptionSchema.optional(),
})

export type SaveKeyOptions = z.infer<typeof saveKeyOptionsSchema>

export const deleteOldKeyOptionsSchema = z.object({
  force: z.boolean().optional(),
  setupChannel: z.boolean().optional(),
  capacitorConfig: capacitorConfigOptionSchema.optional(),
})

export type DeleteOldKeyOptions = z.infer<typeof deleteOldKeyOptionsSchema>

// ============================================================================
// SDK Channel Schemas
// ============================================================================

export const addChannelOptionsSchema = z.object({
  channelId: z.string().describe('Channel name'),
  appId: z.string(),
  default: z.boolean().optional(),
  selfAssign: z.boolean().optional(),
  createOnly: z.boolean().optional(),
  apikey: z.string().optional(),
  apiHost: z.string().optional(),
  filesHost: z.string().optional(),
})

export type AddChannelOptions = z.infer<typeof addChannelOptionsSchema>

export const updateChannelOptionsBaseSchema = z.object({
  channelId: z.string().describe('Channel name'),
  appId: z.string(),
  bundle: z.string().optional(),
  state: z.string().optional(),
  downgrade: z.boolean().optional(),
  ios: z.boolean().optional(),
  android: z.boolean().optional(),
  electron: z.boolean().optional(),
  pause: z.boolean().optional().describe('Pause every update on this channel'),
  resume: z.boolean().optional().describe('Resume updates on a paused channel'),
  selfAssign: z.boolean().optional(),
  disableAutoUpdate: z.string().optional(),
  updatePackage: z.enum(['all', 'zip', 'delta', 'zip_from_builtin', 'delta_from_builtin']).optional(),
  dev: z.boolean().optional(),
  emulator: z.boolean().optional(),
  device: z.boolean().optional(),
  prod: z.boolean().optional(),
  rolloutBundle: z.string().optional(),
  rolloutPercentage: z.number().min(0).max(100).optional(),
  rolloutPercentageBps: z.number().int().min(0).max(10000).optional(),
  rolloutEnable: z.boolean().optional(),
  rolloutDisable: z.boolean().optional(),
  rolloutPause: z.boolean().optional(),
  rolloutResume: z.boolean().optional(),
  rolloutRollback: z.boolean().optional(),
  rolloutPromote: z.boolean().optional(),
  rolloutCacheTtlSeconds: z.number().int().min(60).max(31536000).optional(),
  autoPauseEnabled: z.boolean().optional(),
  autoPauseDisabled: z.boolean().optional(),
  autoPauseWindowMinutes: z.number().int().min(1).max(10080).optional(),
  autoPauseFailureRateBps: z.number().int().min(0).max(10000).nullable().optional(),
  autoPauseConfidence: z.number().gt(0).lt(1).optional(),
  autoPauseMinAttempts: z.number().int().min(0).nullable().optional(),
  autoPauseMinFailures: z.number().int().min(0).nullable().optional(),
  autoPauseAction: z.enum(['pause', 'rollback', 'notify']).optional(),
  autoPauseCooldownMinutes: z.number().int().min(0).max(10080).optional(),
  acceptIncompatible: z.boolean().optional(),
  apikey: z.string().optional(),
  apiHost: z.string().optional(),
  filesHost: z.string().optional(),
})

export const updateChannelOptionsSchema = updateChannelOptionsBaseSchema.superRefine((value, ctx) => {
  rejectConflictingBooleanGroup(value, ctx, ['rolloutEnable', 'rolloutDisable'])
  rejectConflictingBooleanGroup(value, ctx, ['rolloutPause', 'rolloutResume', 'rolloutRollback', 'rolloutPromote'])
  rejectConflictingBooleanGroup(value, ctx, ['autoPauseEnabled', 'autoPauseDisabled'])
  rejectConflictingBooleanGroup(value, ctx, ['pause', 'resume'])
})

export type UpdateChannelOptions = z.infer<typeof updateChannelOptionsSchema>

export const promoteChannelOptionsSchema = z.object({
  appId: z.string(),
  fromChannel: z.string().min(1).describe('Channel to copy the current bundle from'),
  toChannel: z.string().min(1).describe('Channel to link the bundle to'),
  ignoreMetadataCheck: z.boolean().optional(),
  acceptIncompatible: z.boolean().optional(),
  sendUpdateNotification: z.boolean().optional(),
  apikey: z.string().optional(),
  apiHost: z.string().optional(),
  filesHost: z.string().optional(),
}).superRefine((value, ctx) => {
  rejectConflictingBooleanGroup(value, ctx, ['acceptIncompatible', 'ignoreMetadataCheck'])
  if (value.fromChannel === value.toChannel)
    ctx.addIssue({ code: 'custom', path: ['toChannel'], message: 'Source and target channels must be different' })
})

export type PromoteChannelOptions = z.infer<typeof promoteChannelOptionsSchema>

// ============================================================================
// SDK Organization Schemas
// ============================================================================

export const accountIdOptionsSchema = z.object({
  apikey: z.string().optional(),
  apiHost: z.string().optional(),
  filesHost: z.string().optional(),
})

export type AccountIdOptions = z.infer<typeof accountIdOptionsSchema>

export const listOrganizationsOptionsSchema = accountIdOptionsSchema

export type ListOrganizationsOptions = z.infer<typeof listOrganizationsOptionsSchema>

export const addOrganizationOptionsSchema = accountIdOptionsSchema.extend({
  name: z.string(),
  email: z.string(),
})

export type AddOrganizationOptions = z.infer<typeof addOrganizationOptionsSchema>

const emailPreferencesSchema = z.record(z.string(), z.boolean())

export const updateOrganizationOptionsSchema = accountIdOptionsSchema.extend({
  orgId: z.string(),
  name: z.string().optional(),
  email: z.string().optional().describe('Management email'),
  website: z.string().nullable().optional(),
  enforce2fa: z.boolean().optional(),
  passwordPolicy: z.boolean().optional(),
  minLength: z.number().int().min(6).max(128).optional(),
  requireUppercase: z.boolean().optional(),
  requireNumber: z.boolean().optional(),
  requireSpecial: z.boolean().optional(),
  requireApikeyExpiration: z.boolean().optional(),
  maxApikeyExpirationDays: z.number().int().min(1).max(365).nullable().optional(),
  enforceHashedApiKeys: z.boolean().optional(),
  enforceEncryptedBundles: z.boolean().optional(),
  requiredEncryptionKey: z.string().nullable().optional(),
  emailPreferences: emailPreferencesSchema.optional().describe('Org email notification toggles, e.g. { weekly_stats: false }'),
})

export type UpdateOrganizationOptions = z.infer<typeof updateOrganizationOptionsSchema>

export const organizationMemberSdkOptionsSchema = accountIdOptionsSchema.extend({
  orgId: z.string(),
  email: z.string().email(),
})

export type RemoveOrganizationMemberOptions = z.infer<typeof organizationMemberSdkOptionsSchema>

export const organizationMemberRoleOptionsSchema = organizationMemberSdkOptionsSchema.extend({
  role: z.enum(['org_member', 'org_billing_admin', 'org_admin', 'org_super_admin']),
})

export type InviteOrganizationMemberOptions = z.infer<typeof organizationMemberRoleOptionsSchema>
export type UpdateOrganizationMemberRoleOptions = z.infer<typeof organizationMemberRoleOptionsSchema>

export const getAccountOptionsSchema = accountIdOptionsSchema

export type GetAccountOptions = z.infer<typeof getAccountOptionsSchema>

export const updateAccountOptionsSchema = accountIdOptionsSchema.extend({
  firstName: z.string().optional(),
  lastName: z.string().optional(),
  country: z.string().optional(),
  discordUsername: z.string().nullable().optional(),
  formatLocale: z.string().nullable().optional(),
  notifications: z.boolean().optional().describe('Master switch for email notifications'),
  newsletter: z.boolean().optional(),
  emailPreferences: emailPreferencesSchema.optional().describe('Account email notification toggles, e.g. { weekly_stats: false }'),
})

export type UpdateAccountOptions = z.infer<typeof updateAccountOptionsSchema>

export const organizationInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  role: z.string().optional(),
  appCount: z.number().optional(),
  email: z.string().optional(),
  createdAt: z.date().optional(),
})

export type OrganizationInfo = z.infer<typeof organizationInfoSchema>

export const deleteOrganizationOptionsSchema = accountIdOptionsSchema.extend({
  autoConfirm: z.boolean().optional(),
})

export type DeleteOrganizationOptions = z.infer<typeof deleteOrganizationOptionsSchema>

// ============================================================================
// SDK Login & Doctor Schemas
// ============================================================================

export const loginOptionsSchema = z.object({
  apikey: z.string(),
  local: z.boolean().optional(),
  apiHost: z.string().optional(),
  filesHost: z.string().optional(),
})

export type LoginOptions = z.infer<typeof loginOptionsSchema>

export const doctorOptionsSchema = z.object({
  packageJson: z.string().optional(),
})

export type DoctorOptions = z.infer<typeof doctorOptionsSchema>

// ============================================================================
// SDK Bundle Compatibility Schemas
// ============================================================================

export const bundleCompatibilityOptionsSchema = z.object({
  appId: z.string(),
  channel: z.string(),
  packageJson: z.string().optional(),
  nodeModules: z.string().optional(),
  textOutput: z.boolean().optional(),
  apikey: z.string().optional(),
  apiHost: z.string().optional(),
  filesHost: z.string().optional(),
})

export type BundleCompatibilityOptions = z.infer<typeof bundleCompatibilityOptionsSchema>

// ============================================================================
// SDK Encrypt/Decrypt/Zip Schemas
// ============================================================================

export const encryptBundleOptionsSchema = z.object({
  zipPath: z.string(),
  checksum: z.string(),
  keyPath: z.string().optional(),
  keyData: z.string().optional(),
  json: z.boolean().optional(),
  packageJson: z.string().optional(),
})

export type EncryptBundleOptions = z.infer<typeof encryptBundleOptionsSchema>

export const decryptBundleOptionsSchema = z.object({
  zipPath: z.string(),
  ivSessionKey: z.string(),
  keyPath: z.string().optional(),
  keyData: z.string().optional(),
  checksum: z.string().optional(),
  packageJson: z.string().optional(),
})

export type DecryptBundleOptions = z.infer<typeof decryptBundleOptionsSchema>

export const zipBundleOptionsSchema = z.object({
  appId: z.string(),
  path: z.string(),
  bundle: z.string().optional(),
  name: z.string().optional(),
  codeCheck: z.boolean().optional(),
  json: z.boolean().optional(),
  // `true` or a private key path (path only applies with forUpload).
  keyV2: z.union([z.string(), z.boolean()]).optional(),
  keyDataV2: z.string().optional(),
  // With forUpload: sign with the OTA private key stored in the Capgo key vault.
  keyVault: z.boolean().optional(),
  vaultSecretFile: z.string().optional(),
  // Set to false to skip encryption (CLI --no-key).
  key: z.boolean().optional(),
  packageJson: z.string().optional(),
  nodeModules: z.string().optional(),
  // Produce exactly what `bundle upload` would send (encryption, checksum, native packages).
  forUpload: z.boolean().optional(),
  // Also write a delta pack zip at this path (implies forUpload).
  deltaPack: z.string().optional(),
  encryptDelta: z.boolean().optional(),
  disableBrotli: z.boolean().optional(),
  forceCrc32Checksum: z.boolean().optional(),
})

export type ZipBundleOptions = z.infer<typeof zipBundleOptionsSchema>

export const zipBuildOptionsSchema = z.object({
  appId: z.string().optional(),
  platform: z.enum(['ios', 'android']),
  path: z.string().optional(),
  nodeModules: z.string().optional(),
  syncIosVersion: z.boolean().optional(),
  syncAndroidVersion: z.boolean().optional(),
  output: z.string().optional(),
})

export type ZipBuildOptions = z.infer<typeof zipBuildOptionsSchema>

// ============================================================================
// SDK Build Schemas
// ============================================================================

export const requestBuildOptionsSchema = z.object({
  appId: z.string(),
  path: z.string().optional(),
  nodeModules: z.string().optional(),
  platform: z.enum(['ios', 'android']),
  credentials: buildCredentialsSchema.optional(),
  /**
   * Signing credentials stored on Capgo (`build credentials push`, needs app admin rights).
   * Unset: used automatically when neither `credentials` nor env vars give a signing credential,
   * falling back to the local saved file when none are stored or the key lacks the right.
   * true: require them. false: never use them (local saved file only).
   * Precedence per key: `credentials` > env vars > stored > local saved file.
   */
  useStoredCredentials: z.boolean().optional(),
  /** iOS: build on a machine with this Xcode version (e.g. 26, 26.0.1). */
  xcodeVersion: z.string().min(1).optional(),
  androidTrack: z.enum(['internal', 'alpha', 'beta', 'production']).optional(),
  androidReleaseStatus: z.enum(['draft', 'completed', 'inProgress', 'halted']).optional(),
  submitToStoreReview: z.boolean().optional(),
  storeReleaseName: z.string().min(1).optional(),
  storeReleaseNotes: z.string().min(1).optional(),
  storeReleaseNotesLocalized: localizedReleaseNotesSchema.optional(),
  iosTestflightGroups: z.string().min(1).optional(),
  iosAutomaticRelease: z.boolean().optional(),
  userId: z.string().optional(),
  apikey: z.string().optional(),
  apiHost: z.string().optional(),
  filesHost: z.string().optional(),
  prescan: z.boolean().optional(),
  prescanIgnoreFatal: z.boolean().optional(),
  prescanSkip: z.array(z.string()).optional(),
  prescanWarn: z.array(z.string()).optional(),
  cache: buildCacheOptionSchema,
  cacheKey: buildCacheKeyOptionSchema,
})

export type RequestBuildOptions = z.infer<typeof requestBuildOptionsSchema>

export const currentBundleOptionsSchema = accountIdOptionsSchema

export type CurrentBundleOptions = z.infer<typeof currentBundleOptionsSchema>

// ============================================================================
// SDK Settings Schemas
// ============================================================================

export const setSettingOptionsSchema = z.object({
  apikey: z.string().optional(),
  bool: z.string().optional(),
  string: z.string().optional(),
  capacitorConfig: capacitorConfigOptionSchema.optional(),
})

export type SetSettingOptions = z.infer<typeof setSettingOptionsSchema>

// ============================================================================
// SDK Stats Schemas
// ============================================================================

export const statsOrderSchema = z.object({
  key: z.string(),
  sortable: z.enum(['asc', 'desc']).optional(),
})

export type StatsOrder = z.infer<typeof statsOrderSchema>

export const getStatsOptionsSchema = z.object({
  appId: z.string(),
  deviceIds: z.array(z.string()).optional(),
  search: z.string().optional(),
  order: z.array(statsOrderSchema).optional(),
  rangeStart: z.string().optional(),
  rangeEnd: z.string().optional(),
  limit: z.number().optional(),
  after: z.string().nullable().optional(),
  apikey: z.string().optional(),
  apiHost: z.string().optional(),
  filesHost: z.string().optional(),
})

export type GetStatsOptions = z.infer<typeof getStatsOptionsSchema>

export const deviceStatsSchema = z.object({
  appId: z.string(),
  deviceId: z.string(),
  action: z.string(),
  versionId: z.number(),
  version: z.number().optional(),
  createdAt: z.string(),
})

export type DeviceStats = z.infer<typeof deviceStatsSchema>

export const buildMonitorOptionsSchema = z.object({
  appId: z.string().min(1).describe('App ID owning the cloud build'),
  jobId: z.string().min(1).max(256).describe('Cloud job ID from the build request, not a local onboarding job ID'),
  cursor: z.number().int().nonnegative().optional().describe('For build logs: previous snapshot cursor; omit for the current live-stream backlog'),
  apikey: z.string().optional(),
  apiHost: z.string().optional(),
  filesHost: z.string().optional(),
})
export type BuildMonitorOptions = z.infer<typeof buildMonitorOptionsSchema>

export const observeViewSchema = z.enum(['summary', 'metrics', 'events', 'device', 'versions', 'routes', 'logs', 'errors', 'release'])
export const observeSortSchema = z.enum(['slowest', 'fastest', 'newest', 'oldest'])
export const observeDaysSchema = z.union([z.literal(1), z.literal(3), z.literal(7), z.literal(30)])

export const observeOptionsObjectSchema = z.object({
  appId: z.string().describe('App ID'),
  source: z.enum(['native', 'updater', 'all']).optional().describe('For logs, errors, and device: filter native health or updater events (default all)'),
  channelId: z.number().int().positive().optional().describe('For release: channel ID, default the app default channel'),
  view: observeViewSchema.optional().describe('Start with summary, then follow findings.next. device is the session timeline.'),
  days: observeDaysSchema.optional().describe('Lookback window: 1, 3, 7, or 30 (default 7)'),
  action: z.string().optional().describe('Filter by stats action, e.g. app_launch_ready or app_nav'),
  deviceId: z.string().optional().describe('Required for view=device. Device timeline substitutes for a session id.'),
  versionName: z.string().optional().describe('Filter by bundle version name'),
  sort: observeSortSchema.optional().describe('Sort samples: slowest, fastest, newest, oldest'),
  limit: z.number().int().min(1).max(100).optional().describe('Max rows to return (default 20, max 100)'),
  apikey: z.string().optional(),
  apiHost: z.string().optional(),
  filesHost: z.string().optional(),
})

export function refineObserveDeviceId(
  value: { view?: z.infer<typeof observeViewSchema>, deviceId?: string },
  ctx: z.RefinementCtx,
) {
  if (value.view === 'device' && !value.deviceId?.trim()) {
    ctx.addIssue({
      code: 'custom',
      path: ['deviceId'],
      message: 'deviceId is required for view=device',
    })
  }
}

export const observeOptionsSchema = observeOptionsObjectSchema.superRefine(refineObserveDeviceId)

export type ObserveOptions = z.infer<typeof observeOptionsSchema>
export type ObserveView = z.infer<typeof observeViewSchema>

// ============================================================================
// SDK Probe Schemas
// ============================================================================

export const probeOptionsSchema = z.object({
  platform: z.enum(['ios', 'android']),
})

export type ProbeOptions = z.infer<typeof probeOptionsSchema>
