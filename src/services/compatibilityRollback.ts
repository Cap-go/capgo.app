import { checkPermissions } from '~/services/permissions'

export interface CompatibilityRollbackTarget {
  channelId: number
  channelName: string
  versionId: number
  versionName: string
}

export interface CompatibilityRollbackResult {
  rolledBackChannels: string[]
  failedChannels: string[]
}

/**
 * Resolve which rollback targets the signed-in user may promote on.
 * All channel checks are dispatched in parallel so permissions.ts coalesces
 * them into a single rbac_check_permissions RPC.
 */
export async function getPermittedRollbackChannelIds(
  targets: readonly Pick<CompatibilityRollbackTarget, 'channelId'>[],
): Promise<Set<number>> {
  if (targets.length === 0)
    return new Set()

  const allowedFlags = await Promise.all(
    targets.map(target => checkPermissions('channel.promote_bundle', { channelId: target.channelId })),
  )

  const permitted = new Set<number>()
  targets.forEach((target, index) => {
    if (allowedFlags[index])
      permitted.add(target.channelId)
  })
  return permitted
}

/**
 * Re-check channel.promote_bundle in parallel (coalesced into one batched RPC)
 * and roll back every permitted channel concurrently, preserving target order
 * in the outcome lists and isolating per-channel failures.
 */
export async function executeCompatibilityRollbacks(
  targets: readonly CompatibilityRollbackTarget[],
  updateChannelVersion: (target: CompatibilityRollbackTarget) => Promise<{ error: unknown }>,
): Promise<CompatibilityRollbackResult> {
  if (targets.length === 0)
    return { rolledBackChannels: [], failedChannels: [] }

  // Targets are permission-filtered before the dialog opens; this re-check
  // only catches a revocation in between. Skip just that channel (it is
  // named in the outcome toast) instead of aborting the whole batch.
  const allowedFlags = await Promise.all(
    targets.map(target => checkPermissions('channel.promote_bundle', { channelId: target.channelId })),
  )

  const outcomes = await Promise.all(targets.map(async (target, index) => {
    if (!allowedFlags[index]) {
      console.error('[Compatibility] No permission to roll back channel', target.channelName)
      return { ok: false as const, channelName: target.channelName }
    }
    try {
      const { error } = await updateChannelVersion(target)
      if (error) {
        console.error('[Compatibility] Error rolling back channel', target.channelName, error)
        return { ok: false as const, channelName: target.channelName }
      }
      return { ok: true as const, channelName: target.channelName }
    }
    catch (error) {
      console.error('[Compatibility] Error rolling back channel', target.channelName, error)
      return { ok: false as const, channelName: target.channelName }
    }
  }))

  const rolledBackChannels: string[] = []
  const failedChannels: string[] = []
  for (const outcome of outcomes) {
    if (outcome.ok)
      rolledBackChannels.push(outcome.channelName)
    else
      failedChannels.push(outcome.channelName)
  }

  return { rolledBackChannels, failedChannels }
}
