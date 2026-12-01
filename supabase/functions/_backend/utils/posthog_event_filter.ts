/**
 * Accepted tracking events that are not forwarded to PostHog.
 *
 * Every other side effect (Bento, onboarding checklists, realtime console
 * notifications, user Bento events) still runs for these events. Only the
 * PostHog capture is skipped, because they were high volume and either
 * duplicated another event or were never read.
 *
 * The filter lives on the backend because published CLI versions pinned in CI
 * keep sending these events long after a CLI release stops emitting them.
 */
const POSTHOG_SKIPPED_EVENTS: ReadonlySet<string> = new Set([
  // Background onboarding scans. CLI 8.109.0 stopped sending them, but older
  // CLIs still send two per scan, about a fifth of all events.
  'scan_started',
  'scan_ended',
  'background_checks_wait_started',
  // Polled by CI pipelines; no analysis reads it.
  'Channel Current Bundle Viewed',
  // Legacy per-request performance event from older CLIs. Current CLIs send
  // `API Call` only for slow or failed requests.
  'Supabase Call',
  // `CLI Command Invoked` and `CLI Command Failed` already give command counts
  // and failures. Bento user events still read this event on the backend.
  'CLI Command Succeeded',
  // Per-step bundle upload events. `App Uploaded` carries the upload method,
  // timings, delta and encryption details instead.
  'App TUS upload',
  'App TUS done',
  'TUS upload zip performance',
  'Upload zip performance',
  'Partial upload performance',
  'Generate manifest',
  'App Partial TUS done',
  'App Partial TUS done with .br extension',
  'App encryption v2',
])

/** Whether an accepted event should skip PostHog capture (other side effects still run). */
export function isPostHogSkippedEvent(event: string): boolean {
  return POSTHOG_SKIPPED_EVENTS.has(event)
}
