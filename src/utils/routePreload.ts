// Vite embeds this function in the classic preload script. Keep it self-contained.
// This is only a download hint. The router still runs every guard and imports
// the matched page normally if navigation succeeds.
export function shouldDeferRoutePreload(path: string, hash: string): boolean {
  // Only dashboard routes we know require a session. A hash can restore one.
  if (hash || !/^\/(?:app\/|settings\/|(?:apps|dashboard)\/?$)/i.test(path))
    return false

  try {
    const store = globalThis.localStorage
    if ('capgo.console.auth' in store)
      return false
    // The auth client may still adopt a legacy session. Only inspect key names.
    for (let i = 0; i < store.length; i++) {
      if (/^sb-[\w-]+-auth-token$/.test(store.key(i) ?? ''))
        return false
    }
    return true
  }
  catch {
    // When storage is unavailable, preserve the normal speculative downloads.
    return false
  }
}
