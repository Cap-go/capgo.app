// Per-isolate guard so one repeating error cannot flood PostHog with $exception
// events (2026-11-28: ~364k identical "Decompression failed." events from one worker).
// ponytail: per-isolate only; a storm spread across many isolates still sends LIMIT per isolate per window.
const WINDOW_MS = 60_000
const LIMIT_PER_WINDOW = 5
const MAX_KEYS = 1_000

const windows = new Map<string, { start: number, sent: number, suppressed: number }>()

/**
 * Returns null when the exception must be dropped, otherwise the number of
 * events suppressed for this key in the previous window (to attach to the event).
 * When the map is full, expired windows are reclaimed first; live windows are never
 * evicted, so a new key is dropped while MAX_KEYS distinct errors are still live.
 */
export function takePosthogExceptionSlot(key: string, now = Date.now()): number | null {
  const entry = windows.get(key)
  if (entry && now - entry.start < WINDOW_MS) {
    if (entry.sent >= LIMIT_PER_WINDOW) {
      entry.suppressed++
      return null
    }
    entry.sent++
    return 0
  }
  if (!entry && windows.size >= MAX_KEYS) {
    for (const [k, w] of windows) {
      if (now - w.start >= WINDOW_MS)
        windows.delete(k)
    }
    if (windows.size >= MAX_KEYS)
      return null
  }
  windows.set(key, { start: now, sent: 1, suppressed: 0 })
  return entry?.suppressed ?? 0
}
