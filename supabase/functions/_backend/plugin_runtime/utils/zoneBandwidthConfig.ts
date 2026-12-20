import type { Context } from 'hono'
import { getEnv } from './utils.ts'

/**
 * Where file download bandwidth comes from (docs/files-bandwidth.md).
 *
 * `FILES_BANDWIDTH_ZONE_TAGS` lists the Cloudflare zones (comma-separated zone
 * tags) whose HTTP analytics hold the downloads. When it is set (hosted
 * production), no request counts bandwidth: the files worker and the plugin
 * write nothing, cron_stat_app leaves daily_bandwidth alone, and the
 * cron_bandwidth_zone trigger fills daily_bandwidth from the zone analytics.
 * Unset (self-hosted, Supabase functions, preprod, local): requests count it
 * through createStatsBandwidth and cron_stat_app copies it, as before.
 */
export const FILES_BANDWIDTH_ZONE_TAGS = 'FILES_BANDWIDTH_ZONE_TAGS'

/** Zone tags are 32 hex characters; anything else is ignored (it goes into a GraphQL string). */
const ZONE_TAG_RE = /^[0-9a-f]{32}$/i

export function parseZoneBandwidthTags(value: string | null | undefined): string[] {
  return [...new Set((value ?? '').split(',').map(tag => tag.trim().toLowerCase()).filter(tag => ZONE_TAG_RE.test(tag)))]
}

export function zoneBandwidthTags(c: Context): string[] {
  return parseZoneBandwidthTags(getEnv(c, FILES_BANDWIDTH_ZONE_TAGS))
}

/** True when bandwidth is read from zone analytics: requests must not count it. */
export function usesZoneBandwidth(c: Context): boolean {
  return zoneBandwidthTags(c).length > 0
}
