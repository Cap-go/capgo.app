import { log, confirm as pConfirm, isCancel as pIsCancel } from '@clack/prompts'
import { isAiAgentEnvironment } from '../init/onboarding-source'
import { canPromptInteractively, formatError, invokeCapgoCliApi } from '../utils'

export interface StoreListing {
  url: string
  name: string | null
  icon_url: string | null
}

export interface StoreListings {
  ios: StoreListing | null
  android: StoreListing | null
}

export interface SavedStoreUrls {
  ios_store_url?: string | null
  android_store_url?: string | null
}

interface StoreListingOptions {
  apikey: string
  appId: string
  apiHost?: string
}

type ConfirmListing = (message: string) => Promise<boolean>

const STORE_LABELS = {
  ios: 'App Store',
  android: 'Google Play',
} as const

/** Whether this run can ask the user to confirm a detected store listing. */
export function canConfirmStoreListings(silent = false) {
  return canPromptInteractively({ silent }) && !isAiAgentEnvironment()
}

/**
 * Looks up the public store listings whose bundle ID / package name equals the
 * app ID. Returns null when the lookup is unavailable (older backend, network).
 */
export async function fetchStoreListings({ apikey, appId, apiHost }: StoreListingOptions): Promise<StoreListings | null> {
  const { data, error } = await invokeCapgoCliApi<Partial<StoreListings>>(`app/${encodeURIComponent(appId)}/store-listings`, {
    apikey,
    method: 'GET',
    apiHost,
  })
  if (error || !data)
    return null
  return { ios: data.ios ?? null, android: data.android ?? null }
}

async function defaultConfirm(message: string) {
  const answer = await pConfirm({ message, initialValue: true })
  return !pIsCancel(answer) && answer === true
}

/**
 * Picks which detected listings to save: only platforms without a saved URL,
 * each confirmed by the user when `confirmListing` is set, otherwise accepted
 * because the store ID matches the app ID exactly.
 */
export async function selectStoreUrlsToSave(
  listings: StoreListings,
  saved: SavedStoreUrls,
  confirmListing?: ConfirmListing,
): Promise<SavedStoreUrls> {
  const toSave: SavedStoreUrls = {}
  const platforms = [
    ['ios', 'ios_store_url'],
    ['android', 'android_store_url'],
  ] as const
  for (const [platform, column] of platforms) {
    const listing = listings[platform]
    if (!listing || saved[column])
      continue
    const label = listing.name ? `"${listing.name}"` : 'an app'
    const accepted = confirmListing
      ? await confirmListing(`We found ${label} on ${STORE_LABELS[platform]} (${listing.url}). Is this your app?`)
      : true
    if (accepted)
      toSave[column] = listing.url
  }
  return toSave
}

/**
 * Detects the app's store listings and saves them, asking the user to confirm
 * each one when the terminal is interactive. Best effort: never throws.
 */
export async function detectAndSaveStoreListings(
  options: StoreListingOptions & {
    saved?: SavedStoreUrls
    interactive: boolean
    confirmListing?: ConfirmListing
  },
): Promise<SavedStoreUrls> {
  try {
    const listings = await fetchStoreListings(options)
    if (!listings)
      return {}

    const toSave = await selectStoreUrlsToSave(
      listings,
      options.saved ?? {},
      options.interactive ? (options.confirmListing ?? defaultConfirm) : undefined,
    )
    if (Object.keys(toSave).length === 0)
      return {}

    // Fill-if-empty on the server: a link saved meanwhile (dashboard, another
    // run) while the lookup or the confirmation prompt ran is never replaced.
    const { data: saved, error } = await invokeCapgoCliApi<SavedStoreUrls>(`app/${encodeURIComponent(options.appId)}/store-listings`, {
      apikey: options.apikey,
      method: 'POST',
      body: toSave,
      apiHost: options.apiHost,
    })
    if (error || !saved) {
      log.warn(`Could not save the store link: ${formatError(error)}`)
      return {}
    }

    const result: SavedStoreUrls = {}
    if (saved.ios_store_url)
      result.ios_store_url = saved.ios_store_url
    if (saved.android_store_url)
      result.android_store_url = saved.android_store_url
    if (result.ios_store_url)
      log.success(`Saved App Store link ${result.ios_store_url}`)
    if (result.android_store_url)
      log.success(`Saved Google Play link ${result.android_store_url}`)
    return result
  }
  catch (error) {
    log.warn(`Could not detect the store link: ${formatError(error)}`)
    return {}
  }
}
