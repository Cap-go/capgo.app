/** Dependency-free so the purge trigger can build tags without the plugin runtime. */
export const UPDATES_EDGE_CACHE_TAG_PREFIX = 'capgo-updates-'
/**
 * ':' is outside the sanitized app id alphabet, so no app's main tag can
 * equal another app's versions tag (a '-versions' suffix could: an app id may
 * end with it).
 */
const VERSIONS_TAG_SUFFIX = ':versions'

/**
 * Purge scope of a queued purge (`updates_cache_purge_pending.scope`):
 * - `app`: the app's main tag (/updates answers, owner, channel lookups)
 * - `versions`: bundle-name lookups, purged on any app_versions identity
 *   change so uploads never evict the main tag
 */
export type UpdatesCachePurgeScope = 'app' | 'versions' | 'plugin_state' | 'plugin_state_snippet' | 'files'

function sanitizeAppId(appId: string) {
  return appId.toLowerCase().replace(/[^a-z0-9._-]/g, '_')
}

/**
 * Cloudflare tags are case-insensitive, comma separated and cannot contain
 * spaces. Anything outside the app id alphabet collapses to `_` (a collision
 * only over-purges).
 */
export function updatesAppCacheTag(appId: string) {
  return `${UPDATES_EDGE_CACHE_TAG_PREFIX}${sanitizeAppId(appId)}`
}

/** Second tag per app for bundle-name lookups (see UpdatesCachePurgeScope). */
export function updatesVersionsCacheTag(appId: string) {
  return `${UPDATES_EDGE_CACHE_TAG_PREFIX}${sanitizeAppId(appId)}${VERSIONS_TAG_SUFFIX}`
}

/** Snapshot publication must never evict the database or snippet cohorts. */
export function pluginStateAppCacheTag(appId: string) {
  return `capgo-plugin-state-${sanitizeAppId(appId)}`
}

/**
 * Snippet-only companion of `pluginStateAppCacheTag`: purged on follow-up
 * re-purges (+3s / +10s / +30s) after a publication so an in-flight worker
 * response that raced the initial purge cannot leave a stale snippet answer
 * cached, without re-evicting the worker's newly prewarmed document cache.
 */
export function pluginStateSnippetAppCacheTag(appId: string) {
  return `capgo-plugin-state-${sanitizeAppId(appId)}:snippet`
}

/** Every files snippet copy carries this tag: one purge drops them all. */
export const FILES_EDGE_CACHE_TAG = 'capgo-files-v1'

/** Files snippet copies of one app, purged when one of its bundles is deleted. */
export function filesEdgeAppCacheTag(appId: string) {
  return `${FILES_EDGE_CACHE_TAG}-${sanitizeAppId(appId)}`
}

/** Tag to purge for a queued (app, scope) pair; unknown or missing scopes purge the main tag. */
export function updatesCacheTagForScope(appId: string, scope: string | null | undefined) {
  if (scope === 'plugin_state')
    return pluginStateAppCacheTag(appId)
  if (scope === 'plugin_state_snippet')
    return pluginStateSnippetAppCacheTag(appId)
  if (scope === 'files')
    return filesEdgeAppCacheTag(appId)
  return scope === 'versions' ? updatesVersionsCacheTag(appId) : updatesAppCacheTag(appId)
}
