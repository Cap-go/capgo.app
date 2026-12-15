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

function stringifyQueryValue(value: unknown): string | null {
  if (typeof value === 'string')
    return value
  if (typeof value === 'number' || typeof value === 'boolean')
    return String(value)
  return null
}

function appendQueryEntry(params: URLSearchParams, key: string, value: unknown): void {
  const serialized = stringifyQueryValue(value)
  if (serialized !== null)
    params.append(key, serialized)
}

function serializeQuery(query: Record<string, unknown>): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (Array.isArray(value)) {
      for (const item of value)
        appendQueryEntry(params, key, item)
    }
    else {
      appendQueryEntry(params, key, value)
    }
  }
  return params.toString()
}

function normalizeHash(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length === 0)
    return ''
  return raw.startsWith('#') ? raw : `#${raw}`
}

function serializeNavigationObject(to: RouteLocationAsPathGeneric): string {
  const path = typeof to.path === 'string' ? to.path : ''
  const query = to.query && typeof to.query === 'object'
    ? serializeQuery(to.query as Record<string, unknown>)
    : ''
  const queryPart = query ? `?${query}` : ''
  const hashPart = normalizeHash(to.hash)
  return `${path}${queryPart}${hashPart}`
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
  if (to && typeof to === 'object')
    return serializeNavigationObject(to)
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

interface TableLinkColumn<T = any> {
  to?: (item: T) => NavigationTarget | null | undefined
  onClick?: (item: T) => void
}

function resolveTableColumnTarget<T>(col: TableLinkColumn<T>, elem: T): NavigationTarget | null {
  return col.to ? (col.to(elem) ?? null) : null
}

/** Precomputes resolved hrefs for every linked cell in a table once per render. */
export function buildTableColumnLinkMap<T>(
  router: Pick<OptionalNavigationRouter, 'resolve'> | null | undefined,
  rows: readonly T[],
  columns: readonly TableLinkColumn<T>[],
): Map<string, string> {
  const map = new Map<string, string>()
  rows.forEach((elem, rowIndex) => {
    columns.forEach((col, colIndex) => {
      const target = resolveTableColumnTarget(col, elem)
      if (target)
        map.set(`${rowIndex}:${colIndex}`, resolveRouterHref(router, target))
    })
  })
  return map
}

/** Runs a table column's explicit `onClick` handler or navigates to its `to` target. */
export function triggerTableColumn<T>(
  router: Pick<OptionalNavigationRouter, 'push'> | null | undefined,
  col: TableLinkColumn<T>,
  elem: T,
): void {
  if (col.onClick) {
    col.onClick(elem)
    return
  }
  const target = resolveTableColumnTarget(col, elem)
  if (target)
    pushNavigationTarget(router, target)
}

/**
 * Activates a focused `role="menuitem"` anchor on Space, preventing page scroll
 * while leaving `<button>` and `<input>` elements untouched.
 * Returns `true` when the key was Space (handled or ignored).
 */
export function handleMenuLinkSpaceKeydown(
  event: KeyboardEvent,
  container: HTMLElement | null | undefined,
): boolean {
  if (event.key !== ' ' && event.key !== 'Spacebar')
    return false
  if (event.repeat)
    return true
  const active = document.activeElement
  if (
    active instanceof HTMLAnchorElement
    && active.getAttribute('role') === 'menuitem'
    && container?.contains(active)
  ) {
    event.preventDefault()
    active.click()
  }
  return true
}
