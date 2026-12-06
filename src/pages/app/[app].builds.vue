<script setup lang="ts">
import type { Database } from '~/types/database.types'
import { computed, ref, watchEffect } from 'vue'
import { useRoute } from 'vue-router'
import AppPageNotFound from '~/components/dashboard/AppPageNotFound.vue'
import BuildChartControls from '~/components/dashboard/BuildChartControls.vue'
import BuildStatsCard from '~/components/dashboard/BuildStatsCard.vue'
import BuildSuccessRateCard from '~/components/dashboard/BuildSuccessRateCard.vue'
import BuildTimeCard from '~/components/dashboard/BuildTimeCard.vue'
import { useConsole } from '~/services/console'
import { useDisplayStore } from '~/stores/display'

const id = ref('')
const route = useRoute('/app/[app].builds')
const lastPath = ref('')
const isLoading = ref(false)
const capgo = useConsole()
const displayStore = useDisplayStore()
const app = ref<Database['public']['Tables']['apps']['Row']>()

// Build chart controls + window state
const useBillingPeriod = ref(route.query.billingPeriod === 'true')
const showCumulative = ref(route.query.cumulative === 'true')
const reloadTrigger = ref(0)
const accumulated = computed(() => useBillingPeriod.value && showCumulative.value)

// Reload-button spinner reflects either chart card fetching.
const statsLoading = ref(false)
const successLoading = ref(false)
const timeLoading = ref(false)
const chartsRefreshing = computed(() => statsLoading.value || successLoading.value || timeLoading.value)

async function loadAppInfo() {
  try {
    const { data: dataApp } = await capgo
      .from('apps')
      .select()
      .eq('app_id', id.value)
      .single()
    app.value = dataApp || app.value
  }
  catch (error) {
    console.error(error)
  }
}

// An app without any build gets the Builder introduction and setup flow (from
// BuildTable) instead of empty charts; the history table has its own sub-tab.
const hasBuilds = ref<boolean | null>(null)

async function loadHasBuilds() {
  const appId = id.value
  const { count, error } = await capgo
    .from('build_requests')
    .select('id', { count: 'exact', head: true })
    .eq('app_id', appId)
  if (appId !== id.value)
    return
  // On a lookup error keep the charts: they show their own empty state.
  hasBuilds.value = error ? true : (count ?? 0) > 0
}

async function refreshData() {
  isLoading.value = true
  hasBuilds.value = null
  try {
    await Promise.all([loadAppInfo(), loadHasBuilds()])
  }
  catch (error) {
    console.error(error)
  }
  isLoading.value = false
}

watchEffect(async () => {
  if (route.params.app && lastPath.value !== route.path) {
    lastPath.value = route.path
    id.value = route.params.app as string
    await refreshData()
    displayStore.NavTitle = ''
    displayStore.defaultBack = '/apps'
  }
})
</script>

<template>
  <div>
    <div v-if="app || isLoading">
      <div class="mt-0">
        <div class="w-full h-full px-0 pt-6 mx-auto mb-8 overflow-y-auto sm:px-6 md:pt-8 lg:px-8 max-w-9xl max-h-fit">
          <BuildTable v-if="hasBuilds === false" :app-id="id" />
          <template v-else>
            <SectionIntro section="builds">
              <template #actions>
                <BuildChartControls
                  v-model:use-billing-period="useBillingPeriod"
                  v-model:show-cumulative="showCumulative"
                  :is-refreshing="chartsRefreshing"
                  @reload="reloadTrigger++"
                />
              </template>
            </SectionIntro>
            <div class="grid grid-cols-1 gap-6 mb-6 sm:grid-cols-2 xl:grid-cols-3">
              <BuildStatsCard
                :app-id="id"
                :use-billing-period="useBillingPeriod"
                :accumulated="accumulated"
                :reload-trigger="reloadTrigger"
                class="sm:col-span-1"
                @update:loading="statsLoading = $event"
              />
              <BuildSuccessRateCard
                :app-id="id"
                :use-billing-period="useBillingPeriod"
                :accumulated="accumulated"
                :reload-trigger="reloadTrigger"
                class="sm:col-span-1"
                @update:loading="successLoading = $event"
              />
              <BuildTimeCard
                :app-id="id"
                :use-billing-period="useBillingPeriod"
                :accumulated="accumulated"
                :reload-trigger="reloadTrigger"
                class="sm:col-span-1"
                @update:loading="timeLoading = $event"
              />
            </div>
          </template>
        </div>
      </div>
    </div>
    <AppPageNotFound v-else />
  </div>
</template>

<route lang="yaml">
meta:
  layout: app
</route>
