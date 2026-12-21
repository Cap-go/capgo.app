// register vue composition api globally
import type { RouteLocationNormalized, Router } from 'vue-router'
import { Capacitor } from '@capacitor/core'
import { setupLayouts } from 'virtual:generated-layouts'
import { createApp } from 'vue'
import { createRouter, createWebHistory } from 'vue-router'
import { routes } from 'vue-router/auto-routes'
import { isGuestRoutePath } from '~/constants/guestRoutes'
import selectChevron from '~/icons/chevron-down.svg?raw'
import { i18n } from '~/modules/i18n'
import { prefetchSsoEnforcement } from '~/modules/sso-enforcement'
import { createChunkErrorRecovery } from '~/services/chunkErrorRecovery'
import { getLocalConfig } from '~/services/console'
import { installDeepLinkHandler } from '~/services/deepLinks'
import { isDocumentNavigationPending, replaceDocument } from '~/services/documentNavigation'
import { getNativeExternalPurchaseRedirect, isNativeAppStoreContext, isNativeExternalPurchaseRestrictedPath } from '~/services/nativeCompliance'
import { posthogLoader } from '~/services/posthog'
import { captureConsoleAttributionFromLocation } from '~/services/signupAttribution'
import { consumeChunkReloadToastPending, getErrorMessage, hasChunkReloadToastPending, isComponentResolutionErrorMessage, isKnownCrawlerNoiseErrorMessage, isStaleAssetErrorMessage } from '~/services/staleAssetErrors'
import { installConsoleImageFallback } from '~/services/storage'
import { getAllowedConfirmationHosts, resolveConfirmationUrl } from '~/utils/safeRedirect'
import App from './App.vue'
import { getConsoleApiHost, getRemoteConfig } from './services/console'
import { resolveConsoleApiBase } from './services/consoleAuth'
import '@fontsource-variable/inter'
// your custom styles here
import './styles/style.css'

// Handle chunk load errors (stale chunks after deployment)
// When a new version is deployed, old chunk URLs return 404/HTML instead of JS
let appMounted = false

const chunkErrorRecovery = createChunkErrorRecovery({
  storage: () => sessionStorage,
  now: () => Date.now(),
  locationHref: () => window.location.href,
  assign: path => window.location.assign(path),
  reload: () => window.location.reload(),
  isDocumentNavigationPending,
  isAppMounted: () => appMounted,
  notifyRepeatedFailure: () => {
    // Toast.vue is async: appMounted can be true before Toaster subscribes, and
    // vue-sonner does not replay earlier toasts, so wait for it first.
    void whenToasterMounted().then(() => showChunkLoadFailedToast())
  },
  leaveBrokenPage: () => {
    // Back to the console page the user came from when there is one, otherwise the dashboard.
    const cameFromConsole = !!document.referrer && new URL(document.referrer, window.location.href).origin === window.location.origin
    if (cameFromConsole && window.history.length > 1)
      window.history.back()
    else
      window.location.replace('/dashboard')
  },
})

const TOASTER_WAIT_MS = 10_000

function isToasterMounted() {
  return Boolean(document.querySelector('[data-test="toast"], section[aria-label^="Notifications"]'))
}

// Resolves once vue-sonner's Toaster is in the DOM (or after TOASTER_WAIT_MS),
// so a toast emitted afterwards is not lost to a Toaster that has not subscribed.
function whenToasterMounted(deadline = Date.now() + TOASTER_WAIT_MS): Promise<void> {
  return new Promise((resolve) => {
    const check = () => {
      if (isToasterMounted() || Date.now() >= deadline) {
        resolve()
        return
      }
      setTimeout(check, 100)
    }
    check()
  })
}

// The automatic reload already ran and the chunk still fails, so the browser
// most likely holds a broken cached copy. Tell the user how to get out.
function showChunkLoadFailedToast() {
  return chunkErrorRecovery.showToastSafely(async () => {
    const { toast } = await import('vue-sonner')
    toast.error(i18n.global.t('chunk-load-failed-clear-cache'), { id: 'chunk-load-failed', duration: 15_000 })
  })
}

const { handleChunkError } = chunkErrorRecovery

// history.back() from a broken page can restore the previous page from the
// back/forward cache: no new mount, and the heap still holds the latch set when
// that page started its own recovery navigation.
window.addEventListener('pageshow', (event) => {
  if (!event.persisted)
    return
  chunkErrorRecovery.resetAfterPageRestore()
  if (appMounted && chunkErrorRecovery.consumeFailedToastPending()) {
    chunkErrorRecovery.clearReloadToastPending()
    void showChunkLoadFailedToast()
  }
})

window.addEventListener('error', (event) => {
  if (isStaleAssetErrorMessage(event.message)) {
    event.preventDefault()
    event.stopImmediatePropagation()
    handleChunkError(event.message)
    return
  }

  if (isKnownCrawlerNoiseErrorMessage(event.message)) {
    event.preventDefault()
    event.stopImmediatePropagation()
  }
}, true)

// Also handle unhandled promise rejections for dynamic imports
window.addEventListener('unhandledrejection', (event) => {
  const message = getErrorMessage(event.reason) ?? String(event.reason)
  if (isStaleAssetErrorMessage(message)) {
    event.preventDefault()
    event.stopImmediatePropagation()
    handleChunkError(message)
    return
  }

  if (isKnownCrawlerNoiseErrorMessage(message)) {
    event.preventDefault()
    event.stopImmediatePropagation()
  }
})

window.addEventListener('vite:preloadError', (event) => {
  const preloadEvent = event as Event & { payload?: unknown, detail?: unknown }
  const message = getErrorMessage(preloadEvent.payload)
    ?? getErrorMessage(preloadEvent.detail)
    ?? 'Vite preload error'
  if (!isStaleAssetErrorMessage(message))
    return
  // Deliberately do NOT call event.preventDefault(): Vite's preload helper only
  // rethrows the underlying import failure when the default is not prevented.
  // Preventing it makes `__vitePreload` resolve with `undefined`, so a lazy route
  // resolves to a falsy component and vue-router throws "Couldn't resolve
  // component" instead of the real chunk error. Letting it rethrow keeps the
  // rejection matching STALE_ASSET_ERROR_PATTERNS, so it still gets the reload
  // (below) and the PostHog suppression this handler was written to provide.
  handleChunkError(message)
})

function redirectAppPath(suffix: string) {
  return (to: RouteLocationNormalized) => ({
    path: `/app/${encodeURIComponent(String((to.params as { app: string }).app))}${suffix}`,
    query: to.query,
    hash: to.hash,
  })
}

getRemoteConfig()
const app = createApp(App)
installConsoleImageFallback()
// The updater only does work inside the native shell; keep it out of the web entry chunk.
async function notifyNativeAppReady() {
  const { CapacitorUpdater } = await import('@capgo/capacitor-updater')
  await CapacitorUpdater.notifyAppReady()
}
if (Capacitor.isNativePlatform())
  notifyNativeAppReady().catch(error => console.error('Cannot notify the updater that the app is ready', error))
console.log(`Capgo Version : "${import.meta.env.VITE_APP_VERSION}"`)
// setup up pages with layouts
const newRoutes = routes.map((route) => {
  if (isGuestRoutePath(route.path)) {
    route.meta ??= {}
    route.meta.layout = 'naked'
  }
  else {
    route.meta ??= {}
    route.meta.middleware = 'auth'
  }
  // A page folder (src/pages/oauth/, src/pages/agent/) becomes a parent route with no
  // component, and setupLayouts wraps that parent in the default dashboard layout. A child's
  // `layout: naked` then renders inside the dashboard shell, with its sidebar, trial offer and
  // update dialog on top of the MCP consent page. Give the folder the layout its pages declare.
  const children = route.children ?? []
  if (!route.meta.layout && !route.component && children.length > 0 && children.every(child => child.meta?.layout === 'naked')) {
    route.meta.layout = 'naked'
    for (const child of children)
      delete child.meta!.layout
  }
  return route
})
const router = createRouter({
  scrollBehavior(to, from, savedPosition) {
    if (savedPosition)
      return savedPosition
    if (to.hash)
      return { el: to.hash, top: 0 }
    if (from && to.path === from.path && (to.hash || '') === (from.hash || ''))
      return false
    return { top: 0 }
  },
  routes: [
    { path: '/', redirect: '/login' },
    // Canonical apps list route
    { path: '/app', redirect: '/apps' },
    { path: '/settings/plans', redirect: '/settings/organization/plans' },
    { path: '/settings/usage', redirect: '/settings/organization/usage' },
    { path: '/.well-known/change-password', redirect: '/settings/account/change-password' },
    { path: '/settings/change-password', redirect: '/settings/account/change-password' },
    { path: '/settings/changepassword', redirect: '/settings/account/change-password' },
    { path: '/settings/notifications', redirect: '/settings/account/notifications' },
    { path: '/dashboard/settings/organization/plans', redirect: '/settings/organization/plans' },
    { path: '/dashboard/settings/organization/usage', redirect: '/settings/organization/usage' },
    { path: '/p/:package', redirect: to => `/app/${(to.params as { package: string }).package}` },
    {
      path: '/p/:package/logs',
      redirect: (to) => {
        const { tab: _, ...query } = to.query
        return {
          path: `/app/${encodeURIComponent(String((to.params as { package: string }).package))}/observe/logs`,
          query,
          hash: to.hash,
        }
      },
    },
    { path: '/dashboard/apikeys', redirect: '/apikeys' },
    { path: '/dashboard/settings/account', redirect: '/settings/account' },
    { path: '/dashboard/settings/change-password', redirect: '/settings/account/change-password' },
    { path: '/dashboard/settings/notifications', redirect: '/settings/notifications' },
    { path: '/dashboard/settings/organization/general', redirect: '/settings/organization/' },
    { path: '/dashboard/settings/organization/members', redirect: '/settings/organization/members' },
    { path: '/dashboard/settings/organization/plans', redirect: '/settings/organization/plans' },
    { path: '/dashboard/settings/organization/usage', redirect: '/settings/organization/usage' },
    { path: '/app/p/:package', redirect: to => `/app/${(to.params as { package: string }).package}` },
    { path: '/app/p/:package/bundles', redirect: to => `/app/${(to.params as { package: string }).package}` },
    { path: '/app/p/:package/channels', redirect: to => `/app/${(to.params as { package: string }).package}` },
    { path: '/app/p/:package/devices', redirect: to => `/app/${(to.params as { package: string }).package}` },
    {
      path: '/app/p/:package/logs',
      redirect: (to) => {
        const { tab: _, ...query } = to.query
        return {
          path: `/app/${encodeURIComponent(String((to.params as { package: string }).package))}/observe/logs`,
          query,
          hash: to.hash,
        }
      },
    },
    {
      path: '/app/package/:package',
      redirect: to => ({
        path: `/app/${encodeURIComponent(String((to.params as { package: string }).package))}`,
        query: to.query,
        hash: to.hash,
      }),
    },
    {
      path: '/app/package/:package/settings',
      redirect: to => ({
        path: `/app/${encodeURIComponent(String((to.params as { package: string }).package))}/settings`,
        query: to.query,
        hash: to.hash,
      }),
    },
    // Removed mobile modules / plugins pages
    { path: '/app/modules', redirect: '/apps' },
    { path: '/app/modules_test', redirect: '/apps' },
    { path: '/app/plugins', redirect: '/apps' },
    // Legacy app tab URLs after settings/observe revamp
    { path: '/app/:app/info', redirect: redirectAppPath('/settings') },
    { path: '/app/:app/access', redirect: redirectAppPath('/settings/access') },
    { path: '/app/:app/logs/insights', redirect: redirectAppPath('/observe/errors') },
    { path: '/app/:app/logs', redirect: redirectAppPath('/observe/logs') },
    { path: '/app/:app/compatibility', redirect: redirectAppPath('/observe/compatibility') },
    { path: '/app/:app/observe', redirect: redirectAppPath('') },
    // Legacy overview sub-tabs and Observe tabs after the overview/observe regrouping
    { path: '/app/:app/live', redirect: redirectAppPath('') },
    { path: '/app/:app/installs', redirect: redirectAppPath('') },
    { path: '/app/:app/active-bundle', redirect: redirectAppPath('') },
    { path: '/app/:app/native', redirect: redirectAppPath('/observe/native') },
    { path: '/app/:app/observe/releases', redirect: redirectAppPath('') },
    { path: '/app/:app/observe/updater', redirect: redirectAppPath('/observe/errors') },
    { path: '/app/:app/observe/plugins', redirect: to => ({ ...redirectAppPath('/observe/compatibility')(to), query: { ...to.query, view: 'plugins' } }) },
    ...setupLayouts(newRoutes),
  ],
  history: createWebHistory(import.meta.env.BASE_URL),
})

// Recover from lazy-route load failures that slip past the vite:preloadError
// handler (e.g. a navigation that races the reload). vue-router surfaces these
// as "Couldn't resolve component" once a stale chunk fails to import, so treat
// them as chunk errors and trigger the same reload instead of leaving the user
// on a dead route.
router.onError((error, to) => {
  try {
    const message = getErrorMessage(error) ?? String(error)
    if (isStaleAssetErrorMessage(message) || isComponentResolutionErrorMessage(message))
      handleChunkError(message, to?.fullPath)
  }
  finally {
    // afterEach does not run when the navigation fails (e.g. its lazy route
    // chunk cannot load), so forget its target here. Owner check keeps a newer
    // navigation's target.
    if (to)
      chunkErrorRecovery.clearPendingNavigationTarget(to)
  }
})

// A cancelled navigation can settle after a newer one recorded its target, even
// one to the same path; only clear the target this navigation (same `to`) set.
router.afterEach((to) => {
  chunkErrorRecovery.clearPendingNavigationTarget(to)
})

// vue-router only fetches lazy route chunks after every beforeEach guard resolved, and the auth
// guard waits on the API. Start the chunk downloads and the SSO enforcement request now so they
// run in parallel with it; the router's own import() later reuses the same module request.
router.beforeEach((to) => {
  // A chunk error raised while this navigation loads its route reloads into it,
  // not back into the page the user is leaving.
  chunkErrorRecovery.setPendingNavigationTarget(to.fullPath, to)
  prefetchSsoEnforcement(to.path)
  for (const record of to.matched) {
    for (const component of Object.values(record.components ?? {})) {
      if (typeof component === 'function' && !('displayName' in component) && !('props' in component))
        void (component as () => Promise<unknown>)()?.catch?.(() => {})
    }
  }
})

router.beforeEach((to, from, next) => {
  if (to.path === '/confirm-signup' || to.path === '/confirm-signup/') {
    try {
      const confirmationUrl = resolveConfirmationUrl(to.query, {
        allowedHosts: getAllowedConfirmationHosts(),
        allowLocalDev: import.meta.env.DEV,
        apiHost: resolveConsoleApiBase(getConsoleApiHost()),
      })
      if (confirmationUrl) {
        replaceDocument(confirmationUrl)
        return next(false)
      }
    }
    catch {
      // Let the confirmation page display a navigation error.
    }
  }

  if (isNativeAppStoreContext() && isNativeExternalPurchaseRestrictedPath(to.path)) {
    return next(getNativeExternalPurchaseRedirect(to.path))
  }

  if (to.path.startsWith('/app/') && to.query.tab) {
    const tab = to.query.tab as string
    const newPath = to.path.endsWith('/') ? `${to.path}${tab}` : `${to.path}/${tab}`
    const { tab: _, ...newQuery } = to.query
    return next({ path: newPath, query: newQuery, hash: to.hash })
  }
  next()
})

const config = getLocalConfig()
posthogLoader(config.apiHost)
captureConsoleAttributionFromLocation()

// install all modules under `modules/`
type UserModule = (ctx: { app: typeof app, router: Router }) => void | Promise<void>

// Modules may return a promise (i18n loads the user's locale) that must settle before mount.
// allSettled: a failing module must never keep the app from mounting.
const moduleSetup = Promise.allSettled(Object.values(import.meta.glob<{ install: UserModule }>('./modules/*.ts', { eager: true }))
  .map(i => i.install?.({ app, router })))

app.use(router)
void installDeepLinkHandler(router)

void Promise.all([router.isReady(), moduleSetup]).then(() => {
  if (isDocumentNavigationPending())
    return

  // A native select cannot contain a Vue component. Its background SVG
  // has no inherited color, so give the same chevron a neutral stroke.
  const chevron = selectChevron.replaceAll('currentColor', '#78889f')
  document.documentElement.style.setProperty('--select-chevron', `url("data:image/svg+xml,${encodeURIComponent(chevron)}")`)
  app.mount('#app')
  appMounted = true

  // A page left because its own chunk kept failing shows the clear cache toast
  // instead of the "App updated!" one.
  const failedToastPending = chunkErrorRecovery.consumeFailedToastPending()
  if (failedToastPending)
    chunkErrorRecovery.clearReloadToastPending()
  else if (!hasChunkReloadToastPending())
    return

  // Toast.vue is loaded via defineAsyncComponent; wait until vue-sonner's
  // Toaster element is in the DOM instead of using a fixed 500ms timeout
  // that can fire before Toaster subscribes under slow CPU/network load.
  const deadline = Date.now() + TOASTER_WAIT_MS
  const flushChunkReloadToast = async () => {
    if (isDocumentNavigationPending())
      return
    if (!isToasterMounted() && Date.now() < deadline) {
      setTimeout(() => {
        void flushChunkReloadToast()
      }, 100)
      return
    }
    if (failedToastPending) {
      await showChunkLoadFailedToast()
      return
    }
    if (!consumeChunkReloadToastPending())
      return
    await chunkErrorRecovery.showToastSafely(async () => {
      const { toast } = await import('vue-sonner')
      toast.info('App updated! Page was refreshed to load the latest version.')
    })
  }
  setTimeout(() => {
    void flushChunkReloadToast()
  }, 50)
})
