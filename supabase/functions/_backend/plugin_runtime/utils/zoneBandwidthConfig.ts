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

export const FILES_BANDWIDTH_NEVER_LOWER_THROUGH = 'FILES_BANDWIDTH_NEVER_LOWER_THROUGH'

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/**
 * Inclusive UTC date (YYYY-MM-DD) through which stored daily_bandwidth must not
 * be lowered (e.g. after retiring a zone). Empty/unset returns null; any
 * malformed non-empty value throws so a typo never silently allows overwrites.
 */
export function parseZoneBandwidthNeverLowerThrough(value: string | null | undefined): string | null {
  const trimmed = (value ?? '').trim()
  if (!trimmed)
    return null
  if (!ISO_DATE_RE.test(trimmed))
    throw new Error(`Invalid ${FILES_BANDWIDTH_NEVER_LOWER_THROUGH} date: ${trimmed}`)
  const parsed = new Date(`${trimmed}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== trimmed)
    throw new Error(`Invalid ${FILES_BANDWIDTH_NEVER_LOWER_THROUGH} date: ${trimmed}`)
  return trimmed
}

export function zoneBandwidthNeverLowerThrough(c: Context): string | null {
  return parseZoneBandwidthNeverLowerThrough(getEnv(c, FILES_BANDWIDTH_NEVER_LOWER_THROUGH))
}
