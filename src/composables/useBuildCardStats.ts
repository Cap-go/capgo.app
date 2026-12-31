import type { Ref } from 'vue'
import type { BuildChartWindow } from '~/services/buildCharts'
import { inject, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { buildChartRequests } from '~/services/buildChartRequests'
import { fetchAllRows, getBuildChartWindow } from '~/services/buildCharts'
import { useConsole } from '~/services/console'
import { useOrganizationStore } from '~/stores/organization'

// Props every build chart card takes.
export const buildCardProps = {
  appId: { type: String, default: '' },
  // When set, aggregate across every app of the organization instead of one app.
  orgId: { type: String, default: '' },
  useBillingPeriod: { type: Boolean, default: false },
  accumulated: { type: Boolean, default: false },
  reloadTrigger: { type: Number, default: 0 },
}

export interface BuildRequestRow { created_at: string | null, platform: string | null, status: string | null }

// What a card's load() gets besides the window: the console client and the
// build requests of the app (or org) created inside that window.
export interface BuildCardLoadContext {
  capgo: ReturnType<typeof useConsole>
  fetchBuildRequests: () => Promise<BuildRequestRow[]>
}

interface BuildCardProps {
  appId: string
  orgId?: string
  useBillingPeriod: boolean
  reloadTrigger: number
}

// Shared data lifecycle for the build chart cards: resolves the target org +
// billing window, guards overlapping requests, and
// re-fetches on app / mode / org / reload changes. The card supplies how to load
// and what an empty result looks like.
export function useBuildCardStats<R>(
  props: BuildCardProps,
  emit: (event: 'update:loading', value: boolean) => void,
  options: { empty: () => R, load: (window: BuildChartWindow, context: BuildCardLoadContext) => Promise<R> },
) {
  const organizationStore = useOrganizationStore()
  const capgo = useConsole()
  const shareRows = inject(buildChartRequests, null)
  let latestRequestToken = 0
  const isLoading = ref(true)
  const error = ref(false)
  const result = ref(options.empty()) as Ref<R>

  watch(isLoading, value => emit('update:loading', value), { immediate: true })

  async function calculateStats() {
    const requestToken = ++latestRequestToken
    error.value = false

    const orgId = props.orgId?.trim() ?? ''
    const appId = props.appId?.trim() ?? ''
    if (!orgId && !appId) {
      result.value = options.empty()
      isLoading.value = false
      return
    }

    isLoading.value = true

    try {
      if (!organizationStore.currentOrganization)
        await organizationStore.awaitInitialLoad()
      if (requestToken !== latestRequestToken)
        return

      const targetOrg = (orgId ? organizationStore.organizations.find(org => org.gid === orgId) : organizationStore.getOrgByAppId(appId))
        ?? organizationStore.currentOrganization
      const window = getBuildChartWindow(props.useBillingPeriod, targetOrg?.subscription_start)
      const readRows = () => fetchAllRows<BuildRequestRow>((from, to) => capgo
        .from('build_requests')
        .select('created_at, platform, status')
        .eq(orgId ? 'owner_org' : 'app_id', orgId || appId)
        .gte('created_at', window.startISO)
        .lte('created_at', window.endISO)
        .order('created_at')
        .range(from, to))
      const loaded = await options.load(window, {
        capgo,
        fetchBuildRequests: () => shareRows
          ? shareRows(JSON.stringify([orgId, appId, window.startISO, props.reloadTrigger]), readRows)
          : readRows(),
      })

      if (requestToken !== latestRequestToken)
        return
      result.value = loaded
    }
    catch (err) {
      console.error('Error fetching build chart data:', err)
      if (requestToken === latestRequestToken) {
        error.value = true
        result.value = options.empty()
      }
    }
    finally {
      if (requestToken === latestRequestToken)
        isLoading.value = false
    }
  }

  watch(() => props.appId, calculateStats)
  watch(() => props.orgId, calculateStats)
  watch(() => props.useBillingPeriod, calculateStats)
  watch(() => organizationStore.currentOrganization?.gid, (newOrgId, oldOrgId) => {
    if (newOrgId && oldOrgId && newOrgId !== oldOrgId)
      calculateStats()
  })
  watch(() => props.reloadTrigger, (value) => {
    if (value > 0)
      calculateStats()
  })
  onMounted(calculateStats)
  onBeforeUnmount(() => {
    latestRequestToken += 1
  })

  return { isLoading, result, error }
}
