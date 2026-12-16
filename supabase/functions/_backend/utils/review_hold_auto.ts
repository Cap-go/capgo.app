import type { Context } from 'hono'
import { normalizeReviewHoldVersion } from '../plugin_runtime/utils/review_hold.ts'
import { cloudlog, cloudlogErr } from './logging.ts'
import { closeClient, getPgClient } from './pg.ts'
import {
  getBuildRequestConfig,
  holdNativeVersionOnIosProdChannels,
} from './queries.generated.ts'

export interface AutoHoldBuildInput {
  jobId?: string | null
  appId: string
  platform: string
  buildMode: string
  previousStatus: string
  effectiveStatus: string
  buildConfig?: unknown
}

/**
 * Extracts a validated native marketing version eligible for automatic App Store
 * review hold from a succeeded iOS release build configuration.
 * Ad-hoc and unsigned iOS distributions are never auto-held.
 */
export function extractAutoHoldNativeVersion(input: {
  platform: string
  buildMode: string
  buildConfig: unknown
}): string | null {
  if (input.platform !== 'ios' || input.buildMode !== 'release')
    return null
  if (!input.buildConfig || typeof input.buildConfig !== 'object' || Array.isArray(input.buildConfig))
    return null
  const cfg = input.buildConfig as Record<string, unknown>
  const dist = typeof cfg.iosDistribution === 'string' ? cfg.iosDistribution.trim().toLowerCase() : ''
  if (dist === 'ad_hoc' || dist === 'unsigned')
    return null
  const rawVersion = cfg.nativeVersion ?? cfg.native_version
  return normalizeReviewHoldVersion(rawVersion)
}

/**
 * Automatically adds the built iOS App Store release version to `review_hold_versions`
 * on the app's active iOS production channels once a build transitions to `succeeded`.
 * Best-effort: never throws into the caller, always closes its DB client.
 */
export async function autoHoldChannelsForSucceededBuild(
  c: Context,
  input: AutoHoldBuildInput,
): Promise<{ heldVersion: string | null, updatedChannelCount: number }> {
  if (
    input.previousStatus === 'succeeded'
    || input.effectiveStatus !== 'succeeded'
    || input.platform !== 'ios'
    || input.buildMode !== 'release'
  ) {
    return { heldVersion: null, updatedChannelCount: 0 }
  }

  let pg: Awaited<ReturnType<typeof getPgClient>> | null = null
  try {
    pg = await getPgClient(c)
    let buildConfig = input.buildConfig
    if (buildConfig === undefined && input.jobId) {
      const row = await getBuildRequestConfig.run(pg, {
        jobId: input.jobId,
        appId: input.appId,
      })
      buildConfig = row?.build_config ?? null
    }
    const nativeVersion = extractAutoHoldNativeVersion({
      platform: input.platform,
      buildMode: input.buildMode,
      buildConfig,
    })
    if (!nativeVersion)
      return { heldVersion: null, updatedChannelCount: 0 }

    const updated = await holdNativeVersionOnIosProdChannels.run(pg, {
      appId: input.appId,
      nativeVersion,
    })
    if (updated.length > 0) {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'Auto-held iOS release native version on production channels',
        app_id: input.appId,
        job_id: input.jobId ?? null,
        native_version: nativeVersion,
        channels: updated.map(ch => ch.name),
      })
    }
    return { heldVersion: nativeVersion, updatedChannelCount: updated.length }
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Failed to auto-hold iOS native version after build succeeded',
      app_id: input.appId,
      job_id: input.jobId ?? null,
      error: error instanceof Error ? error.message : String(error),
    })
    return { heldVersion: null, updatedChannelCount: 0 }
  }
  finally {
    if (pg)
      closeClient(c, pg)
  }
}
