import { z } from 'zod'
import { optionsBaseSchema } from './base'
import { rejectConflictingBooleanGroup } from './common'

// ============================================================================
// Channel Data Schema
// ============================================================================

export const channelSchema = z.object({
  id: z.number(),
  name: z.string(),
  public: z.boolean(),
  ios: z.boolean(),
  android: z.boolean(),
  disable_auto_update: z.string(),
  disable_auto_update_under_native: z.boolean(),
  allow_device_self_set: z.boolean(),
  allow_emulator: z.boolean(),
  allow_device: z.boolean(),
  allow_dev: z.boolean(),
  allow_prod: z.boolean(),
  review_hold_versions: z.array(z.string()).optional(),
  version: z.object({
    name: z.string().optional(),
  }).catchall(z.unknown()).optional(),
})

export type Channel = z.infer<typeof channelSchema>

// ============================================================================
// Channel Command Options Schemas
// ============================================================================

export const channelAddOptionsSchema = optionsBaseSchema.extend({
  default: z.boolean().optional(),
  selfAssign: z.boolean().optional(),
  createOnly: z.boolean().optional(),
})

export type ChannelAddOptions = z.infer<typeof channelAddOptionsSchema>

export const channelDeleteOptionsSchema = optionsBaseSchema.extend({
  deleteBundle: z.boolean(),
  successIfNotFound: z.boolean(),
})

export type ChannelDeleteOptions = z.infer<typeof channelDeleteOptionsSchema>

export const channelCurrentBundleOptionsSchema = optionsBaseSchema.extend({
  channel: z.string().optional(),
  quiet: z.boolean().optional(),
})

export type ChannelCurrentBundleOptions = z.infer<typeof channelCurrentBundleOptionsSchema>

export const channelPromoteOptionsSchema = optionsBaseSchema.extend({
  ignoreMetadataCheck: z.boolean().optional(),
  acceptIncompatible: z.boolean().optional(),
  sendUpdateNotification: z.boolean().optional(),
}).superRefine((value, ctx) => {
  rejectConflictingBooleanGroup(value, ctx, ['acceptIncompatible', 'ignoreMetadataCheck'])
})

export type ChannelPromoteOptions = z.infer<typeof channelPromoteOptionsSchema>

export const optionsSetChannelSchema = optionsBaseSchema.extend({
  bundle: z.string().optional(),
  state: z.string().optional(),
  downgrade: z.boolean().optional(),
  latest: z.boolean().optional(),
  latestRemote: z.boolean().optional(),
  ios: z.boolean().optional(),
  android: z.boolean().optional(),
  electron: z.boolean().optional(),
  pause: z.boolean().optional(),
  resume: z.boolean().optional(),
  holdNativeVersion: z.string().optional(),
  releaseNativeVersion: z.string().optional(),
  selfAssign: z.boolean().optional(),
  disableAutoUpdate: z.string().optional(),
  updatePackage: z.enum(['all', 'zip', 'delta', 'zip_from_builtin', 'delta_from_builtin']).optional(),
  dev: z.boolean().optional(),
  emulator: z.boolean().optional(),
  device: z.boolean().optional(),
  prod: z.boolean().optional(),
  packageJson: z.string().optional(),
  ignoreMetadataCheck: z.boolean().optional(),
  acceptIncompatible: z.boolean().optional(),
  qrPreview: z.boolean().optional(),
  sendUpdateNotification: z.boolean().optional(),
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
}).superRefine((value, ctx) => {
  rejectConflictingBooleanGroup(value, ctx, ['rolloutEnable', 'rolloutDisable'])
  rejectConflictingBooleanGroup(value, ctx, ['rolloutPause', 'rolloutResume', 'rolloutRollback', 'rolloutPromote'])
  rejectConflictingBooleanGroup(value, ctx, ['autoPauseEnabled', 'autoPauseDisabled'])
  rejectConflictingBooleanGroup(value, ctx, ['acceptIncompatible', 'ignoreMetadataCheck'])
  rejectConflictingBooleanGroup(value, ctx, ['pause', 'resume'])
})

export type OptionsSetChannel = z.infer<typeof optionsSetChannelSchema>
