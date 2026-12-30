export const LEGACY_CHANNEL_UPGRADE_EVENT = 'plugin:legacy_channel_upgrade'
export const LEGACY_CHANNEL_SHUTDOWN_MIN_DEVICE_SHARE_PCT = 70

const LEGACY_CHANNEL_STAGE_UNIQ_ID_RE = /^(legacy-channel-shutdown:\d{4}-\d{2}-\d{2}:(?:90d|60d|30d|14d|7d|2d|past))(?::.+)?$/

export function buildLegacyChannelShutdownQueueUniqId(stageUniqId: string, appId: string): string {
  const trimmedAppId = appId.trim()
  return trimmedAppId ? `${stageUniqId}:${trimmedAppId}` : stageUniqId
}

export function extractLegacyChannelShutdownOrgClaimUniqId(queueUniqId: string): string {
  const match = LEGACY_CHANNEL_STAGE_UNIQ_ID_RE.exec(queueUniqId)
  return match ? match[1]! : queueUniqId
}
