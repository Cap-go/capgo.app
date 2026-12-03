import type { Context } from 'hono'
import { APPLE_TEST_NETWORKS } from './appleTestNetworks.generated.ts'
import { cloudlog } from './logging.ts'

/**
 * The Apple networks of App Review and Apple's test devices, as networkKey()
 * writes them. The cron_apple_test_networks job refreshes them every day into
 * PLUGIN_STATE (utils/appleTestNetworksRefresh.ts); the list bundled at release
 * (appleTestNetworks.generated.ts) is the fallback when that key is missing,
 * expired or unreadable.
 *
 * Read only for requests from Apple's ASNs of apps that block provider
 * infrastructure: once per isolate every MEMORY_TTL_MS, and KV keeps it at the
 * edge for KV_CACHE_TTL_SECONDS.
 */
export const APPLE_TEST_NETWORKS_KV_KEY = 'provider-infra:apple-test-networks'
/** Two weeks: a refresh that keeps failing falls back to the bundled list. */
export const APPLE_TEST_NETWORKS_KV_TTL_SECONDS = 60 * 60 * 24 * 14
const KV_CACHE_TTL_SECONDS = 60 * 60
const MEMORY_TTL_MS = 10 * 60 * 1000
const MAX_NETWORKS = 5_000
const NETWORK_KEY_PATTERN = /^(?:\d{1,3}(?:\.\d{1,3}){2}|[\da-f]{1,4}(?::[\da-f]{1,4}){2})$/

export interface StoredAppleTestNetworks {
  generatedAt: string
  networks: string[]
}

const BUNDLED_KEYS: ReadonlySet<string> = new Set(APPLE_TEST_NETWORKS)
let memo: { keys: ReadonlySet<string>, until: number } | null = null

/** The networks of a stored value, or null when it is not a usable list. */
export function parseStoredAppleTestNetworks(value: unknown): string[] | null {
  const networks = (value as Partial<StoredAppleTestNetworks> | null)?.networks
  if (!Array.isArray(networks) || networks.length === 0 || networks.length > MAX_NETWORKS)
    return null
  return networks.every(network => typeof network === 'string' && NETWORK_KEY_PATTERN.test(network)) ? networks : null
}

export async function appleTestNetworkKeys(context: Context | undefined): Promise<ReadonlySet<string>> {
  if (memo && memo.until > Date.now())
    return memo.keys
  const store = (context?.env as { PLUGIN_STATE?: KVNamespace } | undefined)?.PLUGIN_STATE
  if (!store)
    return BUNDLED_KEYS

  let keys = BUNDLED_KEYS
  try {
    const networks = parseStoredAppleTestNetworks(await store.get(APPLE_TEST_NETWORKS_KV_KEY, { type: 'json', cacheTtl: KV_CACHE_TTL_SECONDS }))
    if (networks)
      keys = new Set(networks)
  }
  catch (error) {
    cloudlog({ requestId: context?.get('requestId'), message: 'Apple test networks KV read failed, using the bundled list', error })
  }
  memo = { keys, until: Date.now() + MEMORY_TTL_MS }
  return keys
}

/** Tests only: forget the list read from KV. */
export function resetAppleTestNetworkKeys() {
  memo = null
}
