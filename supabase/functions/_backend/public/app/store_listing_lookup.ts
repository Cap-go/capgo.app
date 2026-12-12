import type { ReyloRows } from '../../reylo.generated.ts'
import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../../utils/hono.ts'
import { quickError } from '../../utils/hono.ts'
import { cloudlog, serializeError } from '../../utils/logging.ts'
import { closeClient, getPgClient, logPgError } from '../../utils/pg.ts'
import { checkPermission } from '../../utils/rbac.ts'
import { isValidAppId } from '../../utils/utils.ts'
import { extractMetaTag, extractTitle, normalizeStoreName } from './store_metadata.ts'

export interface StoreListing {
  url: string
  name: string | null
  icon_url: string | null
}

export interface StoreListings {
  ios: StoreListing | null
  android: StoreListing | null
}

interface AppleLookupResult {
  bundleId?: string
  trackName?: string
  trackViewUrl?: string
  artworkUrl512?: string
  artworkUrl100?: string
}

const STORE_LOOKUP_TIMEOUT_MS = 5_000
const STORE_LOOKUP_HEADERS = {
  'user-agent': 'Mozilla/5.0 (compatible; CapgoStoreLookup/1.0)',
  'accept-language': 'en-US,en;q=0.9',
}
// Lookup by bundle ID only finds apps sold in the queried storefront. US
// (Apple's default) covers most apps; the rest are only tried on a US miss.
const APPLE_FALLBACK_COUNTRIES = ['gb', 'fr', 'de', 'jp', 'br', 'in', 'cn']

function nonEmpty(value: string | undefined | null) {
  const trimmed = value?.trim()
  return trimmed || null
}

// App Store URLs from the lookup API carry tracking params (?uo=4) and the
// storefront country; keep the canonical path so the saved link stays stable.
export function normalizeAppleTrackUrl(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl)
    if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== 'apps.apple.com')
      return null
    const match = /\/id(\d+)(?:[/?#]|$)/i.exec(url.pathname)
    if (!match)
      return null
    return `https://apps.apple.com/app/id${match[1]}`
  }
  catch {
    return null
  }
}

async function lookupAppleCountry(c: Context, appId: string, country: string | null): Promise<StoreListing | null> {
  const lookupUrl = new URL('https://itunes.apple.com/lookup')
  lookupUrl.searchParams.set('bundleId', appId)
  if (country)
    lookupUrl.searchParams.set('country', country)

  const response = await fetch(lookupUrl.toString(), {
    headers: STORE_LOOKUP_HEADERS,
    signal: AbortSignal.timeout(STORE_LOOKUP_TIMEOUT_MS),
  })
  if (!response.ok) {
    cloudlog({ requestId: c.get('requestId'), message: 'Store lookup: Apple lookup failed', appId, country: country ?? 'default', status: response.status })
    return null
  }

  const data = await response.json() as { results?: AppleLookupResult[] }
  // The lookup matches bundle IDs exactly, but never trust a result for another app.
  const result = data.results?.find(item => item.bundleId?.trim().toLowerCase() === appId.toLowerCase())
  const url = result?.trackViewUrl ? normalizeAppleTrackUrl(result.trackViewUrl) : null
  if (!result || !url)
    return null

  return {
    url,
    name: nonEmpty(result.trackName),
    icon_url: nonEmpty(result.artworkUrl512) ?? nonEmpty(result.artworkUrl100),
  }
}

async function lookupApple(c: Context, appId: string): Promise<StoreListing | null> {
  const defaultResult = await lookupAppleCountry(c, appId, null)
  if (defaultResult)
    return defaultResult

  const results = await Promise.all(APPLE_FALLBACK_COUNTRIES.map(country =>
    lookupAppleCountry(c, appId, country).catch(() => null),
  ))
  return results.find(Boolean) ?? null
}

export function googlePlayUrl(appId: string) {
  return `https://play.google.com/store/apps/details?id=${encodeURIComponent(appId)}`
}

async function lookupGooglePlay(c: Context, appId: string): Promise<StoreListing | null> {
  const url = googlePlayUrl(appId)
  const response = await fetch(`${url}&hl=en&gl=US`, {
    headers: STORE_LOOKUP_HEADERS,
    signal: AbortSignal.timeout(STORE_LOOKUP_TIMEOUT_MS),
  })
  // Google Play answers 404 for package names that have no public listing.
  if (response.status === 404)
    return null
  if (!response.ok) {
    cloudlog({ requestId: c.get('requestId'), message: 'Store lookup: Google Play lookup failed', appId, status: response.status })
    return null
  }

  const html = await response.text()
  const scrapedName = extractMetaTag(html, 'og:title') || extractMetaTag(html, 'twitter:title') || extractTitle(html)
  return {
    url,
    name: nonEmpty(normalizeStoreName(scrapedName, new URL(url))),
    icon_url: nonEmpty(extractMetaTag(html, 'og:image')),
  }
}

/**
 * Finds the public App Store and Google Play listings whose bundle ID / package
 * name is exactly `appId`. Store IDs are globally unique, so a hit is the same
 * app ID the customer registered in Capgo. Errors count as "not found".
 */
export async function findStoreListingsByAppId(c: Context, appId: string): Promise<StoreListings> {
  if (!isValidAppId(appId))
    return { ios: null, android: null }

  const [ios, android] = await Promise.all([
    lookupApple(c, appId).catch((error) => {
      cloudlog({ requestId: c.get('requestId'), message: 'Store lookup: Apple lookup errored', appId, error: serializeError(error) })
      return null
    }),
    lookupGooglePlay(c, appId).catch((error) => {
      cloudlog({ requestId: c.get('requestId'), message: 'Store lookup: Google Play lookup errored', appId, error: serializeError(error) })
      return null
    }),
  ])
  return { ios, android }
}

/**
 * Fills the store URL columns that are still empty, in one statement, so a
 * link saved meanwhile (dashboard, CLI flag) is never replaced. Returns the
 * stored values after the write, or null when nothing was updated.
 */
async function fillEmptyStoreUrls(c: Context<MiddlewareKeyVariables>, appId: string, iosUrl: string | null, androidUrl: string | null) {
  let pgClient
  try {
    pgClient = await getPgClient(c)
    const result = await pgClient.query<ReyloRows['fillEmptyStoreUrls']>(
      `UPDATE public.apps
       SET ios_store_url = COALESCE(NULLIF(ios_store_url, ''), $2),
           android_store_url = COALESCE(NULLIF(android_store_url, ''), $3)
       WHERE app_id = $1
         AND (($2::text IS NOT NULL AND NULLIF(ios_store_url, '') IS NULL) OR ($3::text IS NOT NULL AND NULLIF(android_store_url, '') IS NULL))
       RETURNING ios_store_url, android_store_url`,
      [appId, iosUrl, androidUrl],
    )
    return result.rows[0] ?? null
  }
  finally {
    if (pgClient)
      await closeClient(c, pgClient)
  }
}

/**
 * Saves detected listings without overwriting a URL the user already set.
 * Runs after app creation, so it must never throw.
 */
export async function autoSaveStoreListings(c: Context<MiddlewareKeyVariables>, appId: string) {
  const listings = await findStoreListingsByAppId(c, appId)
  cloudlog({
    requestId: c.get('requestId'),
    message: 'Store lookup: auto-detect completed',
    appId,
    ios: listings.ios?.url ?? null,
    android: listings.android?.url ?? null,
  })
  if (!listings.ios && !listings.android)
    return

  try {
    await fillEmptyStoreUrls(c, appId, listings.ios?.url ?? null, listings.android?.url ?? null)
  }
  catch (error) {
    logPgError(c, 'store_lookup_auto_save', error)
  }
}

export interface SaveStoreListingsBody {
  ios_store_url?: string | null
  android_store_url?: string | null
}

function parseStoreUrl(rawUrl: string | null | undefined, expectedHost: 'apps.apple.com' | 'play.google.com', field: string) {
  if (rawUrl == null || rawUrl === '')
    return null
  try {
    const url = new URL(rawUrl)
    if (url.protocol === 'https:' && url.hostname.toLowerCase() === expectedHost)
      return url.toString()
  }
  catch {}
  throw quickError(400, 'invalid_store_url', `${field} must be an https://${expectedHost} URL`, { [field]: rawUrl })
}

/**
 * Saves confirmed store links only into columns that are still empty, so a
 * client confirming a detected listing cannot overwrite a link set meanwhile.
 */
export async function saveStoreListings(c: Context<MiddlewareKeyVariables>, appId: string, body: SaveStoreListingsBody): Promise<Response> {
  if (!isValidAppId(appId))
    throw quickError(400, 'invalid_app_id', 'App ID must be a reverse domain string', { app_id: appId })
  const iosUrl = parseStoreUrl(body.ios_store_url, 'apps.apple.com', 'ios_store_url')
  const androidUrl = parseStoreUrl(body.android_store_url, 'play.google.com', 'android_store_url')
  if (!iosUrl && !androidUrl)
    throw quickError(400, 'missing_store_url', 'Provide ios_store_url or android_store_url')
  if (!(await checkPermission(c, 'app.update_settings', { appId })))
    throw quickError(403, 'cannot_access_app', 'You can\'t access this app', { app_id: appId })

  let stored
  try {
    stored = await fillEmptyStoreUrls(c, appId, iosUrl, androidUrl)
  }
  catch (error) {
    logPgError(c, 'store_listing_save', error)
    throw quickError(500, 'cannot_save_store_url', 'Cannot save store URL', { app_id: appId })
  }
  return c.json({
    status: 'ok',
    app_id: appId,
    ios_store_url: stored && iosUrl && stored.ios_store_url === iosUrl ? iosUrl : null,
    android_store_url: stored && androidUrl && stored.android_store_url === androidUrl ? androidUrl : null,
  })
}

export async function getStoreListings(c: Context<MiddlewareKeyVariables>, appId: string): Promise<Response> {
  if (!isValidAppId(appId))
    throw quickError(400, 'invalid_app_id', 'App ID must be a reverse domain string', { app_id: appId })
  if (!(await checkPermission(c, 'app.read', { appId })))
    throw quickError(403, 'cannot_access_app', 'You can\'t access this app', { app_id: appId })

  const listings = await findStoreListingsByAppId(c, appId)
  return c.json({ status: 'ok', app_id: appId, ...listings })
}
