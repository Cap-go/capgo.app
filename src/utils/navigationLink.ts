import type {
  RouteLocationAsPathGeneric,
  RouteLocationRaw,
  Router,
} from 'vue-router'
import { getCurrentInstance } from 'vue'

export type NavigationTarget = string | RouteLocationAsPathGeneric

export interface OptionalNavigationRouter {
  resolve?: (to: RouteLocationRaw) => { href?: string }
  push?: Router['push']
  replace?: Router['replace']
}

/**
 * Returns true for unmodified primary-button clicks that should stay inside
 * the SPA router; modifier clicks, middle clicks, and secondary/context clicks
 * fall through to the browser's native anchor handling.
 */
export function isPlainNavigationClick(event: MouseEvent): boolean {
  return !event.defaultPrevented
    && !event.metaKey
    && !event.altKey
    && !event.ctrlKey
    && !event.shiftKey
    && (event.button === undefined || event.button === 0)
}

/** True when a navigation key represents an internal app route path. */
export function isRoutePath(key: string | null | undefined): key is `/${string}` {
  return typeof key === 'string' && key.startsWith('/')
}

/**
 * Reads the installed Vue Router instance from global properties without
 * requiring `useRouter()`, so shared primitives stay safe in unit tests that
 * mount without a router plugin.
 */
export function getOptionalRouter(): OptionalNavigationRouter | undefined {
  const router = getCurrentInstance()?.appContext.config.globalProperties.$router
  return router as OptionalNavigationRouter | undefined
}

function serializeQuery(query: Record<string, unknown>): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item !== undefined && item !== null)
          params.append(key, String(item))
      }
    }
    else if (value !== undefined && value !== null) {
      params.set(key, String(value))
    }
  }
  return params.toString()
}

/**
 * Resolves a Vue Router `NavigationTarget` to a browser `href` string, falling
 * back to deterministic path/query/hash serialization when `router.resolve` is
 * unavailable (e.g., partial router mocks in unit tests).
 */
export function resolveRouterHref(
  router: Pick<OptionalNavigationRouter, 'resolve'> | null | undefined,
  to: NavigationTarget,
): string {
  if (typeof router?.resolve === 'function') {
    try {
      const resolved = router.resolve(to as RouteLocationRaw)
      if (typeof resolved?.href === 'string' && resolved.href.length > 0)
        return resolved.href
    }
    catch {
      // Fall back to direct string serialization when a mock router cannot resolve.
    }
  }

  if (typeof to === 'string')
    return to

  if (to && typeof to === 'object') {
    const path = 'path' in to && typeof to.path === 'string' ? to.path : ''
    const query = 'query' in to && to.query && typeof to.query === 'object'
      ? serializeQuery(to.query as Record<string, unknown>)
      : ''
    const rawHash = 'hash' in to && typeof to.hash === 'string' ? to.hash : ''
    const hash = rawHash ? (rawHash.startsWith('#') ? rawHash : `#${rawHash}`) : ''
    return `${path}${query ? `?${query}` : ''}${hash}`
  }

  return '#'
}

/** Pushes a `NavigationTarget` through an optional Vue Router instance. */
export function pushNavigationTarget(
  router: Pick<OptionalNavigationRouter, 'push'> | null | undefined,
  to: NavigationTarget,
): void {
  void router?.push?.(to as RouteLocationRaw)
}

/** Middle-click `auxclick` timeStamp; paired `click` (button 1) shares it and must not re-fire intent. */
let middleNavigationAuxIntentStamp = -1

/**
 * Tracks middle-click intent when `@click` does not run or is not wired on the anchor.
 */
export function handleNavigationAuxClick(event: MouseEvent, onIntent?: () => void): void {
  if (event.button !== 1)
    return
  middleNavigationAuxIntentStamp = event.timeStamp
  onIntent?.()
}

/**
 * Intercepts unmodified primary clicks on real `<a href>` links so left-click
 * keeps SPA routing and side effects, while right-click / middle-click /
 * Cmd-click / Ctrl-click keep native browser link behavior.
 */
export function handleNavigationClick(
  event: MouseEvent,
  navigate: () => void,
  onIntent?: () => void,
): void {
  if (event.button === 1) {
    if (event.timeStamp !== middleNavigationAuxIntentStamp)
      onIntent?.()
  }
  else {
    onIntent?.()
  }
  middleNavigationAuxIntentStamp = -1
  if (!isPlainNavigationClick(event))
    return
  event.preventDefault()
  navigate()
}
