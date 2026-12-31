/**
 * Bounded insertion-order cache helper for derived crypto keys and secrets.
 * Keeps per-isolate key caches small so secret rotation cannot grow memory
 * without bound.
 */
export function getOrSetBoundedCache<K, V>(
  cache: Map<K, V>,
  key: K,
  maxEntries: number,
  compute: () => V,
): V {
  const cached = cache.get(key)
  if (cached !== undefined)
    return cached
  const value = compute()
  if (cache.size >= maxEntries) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined)
      cache.delete(oldest)
  }
  cache.set(key, value)
  return value
}
