import { greaterOrEqual, tryParse } from '@std/semver'
import { fixSemver, isValidAppId } from './utils.ts'

const ITUNES_LOOKUP_BASE = 'https://itunes.apple.com/lookup'

export interface AppStoreLookupResult {
  liveVersion: string | null
  error?: string
}

/**
 * Fetches the currently live App Store version for an iOS bundle ID via Apple's
 * public iTunes Lookup API. Uses AbortController + clearTimeout in finally
 * (never AbortSignal.timeout) so Durable Objects never retain a pending timer.
 */
export async function fetchAppStoreLiveVersion(
  appId: string,
  options: { timeoutMs?: number, fetchImpl?: typeof fetch } = {},
): Promise<AppStoreLookupResult> {
  if (!isValidAppId(appId))
    return { liveVersion: null, error: 'invalid_app_id' }

  const timeoutMs = options.timeoutMs ?? 4_000
  const fetchFn = options.fetchImpl ?? fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const url = `${ITUNES_LOOKUP_BASE}?bundleId=${encodeURIComponent(appId)}&country=us`
    const response = await fetchFn(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    })
    if (!response.ok) {
      await response.text().catch(() => {})
      return { liveVersion: null, error: `http_${response.status}` }
    }
    const payload = await response.json() as {
      resultCount?: unknown
      results?: Array<{ bundleId?: unknown, version?: unknown }>
    }
    const results = Array.isArray(payload?.results) ? payload.results : []
    const matched = results.find(
      entry => typeof entry?.bundleId === 'string' && entry.bundleId === appId && typeof entry?.version === 'string',
    ) ?? results[0]
    const liveVersion = typeof matched?.version === 'string' ? matched.version.trim() : ''
    if (!liveVersion)
      return { liveVersion: null }
    return { liveVersion }
  }
  catch (error) {
    return {
      liveVersion: null,
      error: error instanceof Error ? error.message : String(error),
    }
  }
  finally {
    clearTimeout(timer)
  }
}

/**
 * Splits a channel's `review_hold_versions` into versions that should now be
 * released (because the App Store live version is `>=` the held version) and
 * versions that must remain on hold.
 */
export function partitionReleasedHoldVersions(
  heldVersions: readonly string[],
  liveStoreVersion: string | null | undefined,
): { released: string[], remaining: string[] } {
  const trimmedLive = typeof liveStoreVersion === 'string' ? liveStoreVersion.trim() : ''
  if (!trimmedLive || heldVersions.length === 0)
    return { released: [], remaining: [...heldVersions] }

  const parsedLive = tryParse(fixSemver(trimmedLive))
  const released: string[] = []
  const remaining: string[] = []

  for (const rawHeld of heldVersions) {
    const trimmedHeld = rawHeld.trim()
    if (!trimmedHeld) {
      released.push(rawHeld)
      continue
    }
    if (trimmedHeld === trimmedLive) {
      released.push(rawHeld)
      continue
    }
    const parsedHeld = tryParse(fixSemver(trimmedHeld))
    if (parsedLive && parsedHeld && greaterOrEqual(parsedLive, parsedHeld)) {
      released.push(rawHeld)
    }
    else {
      remaining.push(rawHeld)
    }
  }

  return { released, remaining }
}
