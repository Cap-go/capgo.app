/**
 * One shared instant splits file download bandwidth between its two writers,
 * so each download is counted by exactly one of them:
 * - the files worker handler counts the reads it serves before the instant
 *   (files/files.ts, `Date.now()`)
 * - the Logpush replay counts the log lines whose EdgeStartTimestamp is at or
 *   after it (filesBandwidthReplay.ts)
 *
 * `FILES_BANDWIDTH_LOGPUSH_FROM` holds it, ISO 8601 or unix seconds, with the
 * same value on the files worker and the plugin worker. Unset (or invalid):
 * the handler counts everything and the replay counts nothing, the behavior
 * before Logpush. See docs/files-bandwidth-logpush.md.
 *
 * The edge start of a request is always before the handler's clock, so a
 * download can be missed in the milliseconds around the instant but never
 * counted twice.
 */
export const FILES_BANDWIDTH_LOGPUSH_FROM = 'FILES_BANDWIDTH_LOGPUSH_FROM'

/** Unix ms of the cutover, or null when unset or invalid. */
export function parseFilesBandwidthCutover(value: string | null | undefined): number | null {
  const raw = value?.trim()
  if (!raw)
    return null
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const seconds = Number(raw)
    return Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds * 1000) : null
  }
  // Only full ISO dates with a time zone: a local-time string would shift with the runtime.
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/i.test(raw))
    return null
  const ms = Date.parse(raw)
  return Number.isFinite(ms) ? ms : null
}

/** The handler counts a read served at `nowMs`. */
export function requestCountsFileBandwidth(cutoverMs: number | null, nowMs: number) {
  return cutoverMs === null || nowMs < cutoverMs
}

/** The replay counts a log line whose edge start is `eventMs`. */
export function replayCountsFileBandwidth(cutoverMs: number | null, eventMs: number) {
  return cutoverMs !== null && eventMs >= cutoverMs
}
