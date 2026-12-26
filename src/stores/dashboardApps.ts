import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { useConsole } from '~/services/console'
import { readAllConsoleRows } from '~/services/consoleRows'
import { CHART_REFRESH_TIMEOUT_MS } from '~/services/dashboardRefresh'
import { useDisplayStore } from '~/stores/display'
import { useOrganizationStore } from './organization'

/** Reuse the organization store's app catalog only while it is this recent. */
const ORG_STORE_APPS_MAX_AGE_MS = 5 * 60_000

/** Same order as the apps query (`order('app_id')`). */
function compareAppIds(a: { app_id: string }, b: { app_id: string }) {
  if (a.app_id === b.app_id)
    return 0
  return a.app_id < b.app_id ? -1 : 1
}

export const useDashboardAppsStore = defineStore('dashboardApps', () => {
  const apps = ref<{ app_id: string, name: string | null }[]>([])
  const isLoading = ref(false)
  const isLoaded = ref(false)
  const currentOrgId = ref<string | null>(null)
  let activeLoad: { promise: Promise<boolean>, forced: boolean } | null = null
  let loadGeneration = 0

  const appNames = computed(() => {
    const names: { [appId: string]: string } = {}
    apps.value.forEach((app) => {
      names[app.app_id] = app.name || app.app_id
    })
    return names
  })

  const appIds = computed(() => apps.value.map(app => app.app_id))

  async function fetchApps(force = false) {
    const organizationStore = useOrganizationStore()
    const targetOrgId = organizationStore.currentOrganization?.gid

    // Quick check: if already loaded for the SAME org and not forcing, return immediately
    if (!force && isLoaded.value && currentOrgId.value === targetOrgId) {
      return true
    }

    try {
      await organizationStore.dedupFetchOrganizations()
    }
    catch (error) {
      console.error('Error preparing organization data for apps fetch:', error)
      return false
    }
    const orgId = organizationStore.currentOrganization?.gid

    if (!orgId) {
      reset()
      isLoaded.value = true
      return false
    }

    return loadCatalog(orgId, force)
  }

  async function loadCatalog(orgId: string, force: boolean) {
    const organizationStore = useOrganizationStore()
    const previous = currentOrgId.value === orgId ? activeLoad : null
    if (previous && (!force || previous.forced))
      return previous.promise

    if (!force && isLoaded.value && currentOrgId.value === orgId)
      return true

    // Reset if organization changed
    if (currentOrgId.value !== orgId) {
      reset()
      currentOrgId.value = orgId
    }

    // The organization store already holds this organization's apps (same
    // columns): reuse them instead of querying the apps table again.
    // Bounded age: a rename elsewhere does not change app_count.
    const storeApps = force ? undefined : organizationStore.getFreshOrgApps(orgId, ORG_STORE_APPS_MAX_AGE_MS)
    if (storeApps) {
      apps.value = storeApps
        .map(app => ({ app_id: app.app_id, name: app.name }))
        .sort(compareAppIds)
      isLoaded.value = true
      const display = useDisplayStore()
      display.setAppNameResolver(appId => appNames.value[appId])
      return true
    }

    isLoading.value = true

    const capgo = useConsole()
    const controller = new AbortController()
    const generation = loadGeneration
    const isCurrent = () => !controller.signal.aborted && generation === loadGeneration && organizationStore.currentOrganization?.gid === orgId
    const request = (async () => {
      // Publish the queued forced load before waiting so other callers join it.
      if (previous) {
        await previous.promise
        if (!isCurrent())
          return false
      }
      // Bound the entire paginated read, including transports that ignore abort.
      let timer: ReturnType<typeof setTimeout> | undefined
      const timeout = new Promise<null>((resolve) => {
        timer = setTimeout(() => {
          controller.abort()
          resolve(null)
        }, CHART_REFRESH_TIMEOUT_MS)
      })
      try {
        const rows = readAllConsoleRows<{ app_id: string, name: string | null }>((from, to) => {
          if (!isCurrent())
            return Promise.resolve({ data: [], error: null })
          return capgo
            .from('apps')
            .select('app_id, name')
            .eq('owner_org', orgId)
            .order('app_id')
            .abortSignal(controller.signal)
            .range(from, to)
        })

        const result = await Promise.race([rows, timeout])
        if (!result || !isCurrent())
          return false
        const { data, error } = result
        if (error)
          throw error

        apps.value = data || []
        isLoaded.value = true
        const display = useDisplayStore()
        display.setAppNameResolver(appId => appNames.value[appId])
        return true
      }
      catch (error) {
        if (isCurrent())
          console.error('Error fetching apps:', error)
        return false
      }
      finally {
        clearTimeout(timer)
      }
    })()

    activeLoad = { promise: request, forced: force }
    try {
      return await request
    }
    finally {
      if (activeLoad?.promise === request) {
        isLoading.value = false
        activeLoad = null
      }
    }
  }

  function upsertApp(app: { app_id: string, name: string | null, ownerOrgId?: string | null }) {
    const organizationStore = useOrganizationStore()
    const ownerOrgId = app.ownerOrgId ?? organizationStore.currentOrganization?.gid ?? null
    if (ownerOrgId && currentOrgId.value && ownerOrgId !== currentOrgId.value)
      return
    if (ownerOrgId && !currentOrgId.value)
      currentOrgId.value = ownerOrgId

    const nextApp = { app_id: app.app_id, name: app.name }
    const existingIndex = apps.value.findIndex(item => item.app_id === nextApp.app_id)
    if (existingIndex >= 0) {
      apps.value[existingIndex] = { ...apps.value[existingIndex], ...nextApp }
      return
    }

    apps.value = [...apps.value, nextApp]
  }

  function reset() {
    loadGeneration += 1
    activeLoad = null
    apps.value = []
    isLoaded.value = false
    isLoading.value = false
    currentOrgId.value = null
  }

  return {
    // State
    apps,
    isLoading,
    isLoaded,
    currentOrgId,

    // Getters
    appNames,
    appIds,

    // Actions
    fetchApps,
    upsertApp,
    reset,
  }
})
