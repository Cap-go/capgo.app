<script setup lang="ts">
import type { BundleSummaryRow } from '~/services/bundleColumns'
import { onBeforeUnmount, ref, watchEffect } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import EmptyState from '~/components/EmptyState.vue'
import PageHeader from '~/components/PageHeader.vue'
import IconAlertCircle from '~/icons/alert-circle.svg?component'
import { fetchBundleSummaryById, parsePositiveIntParam } from '~/services/appResourceFetch'
import { useConsole } from '~/services/console'
import { useDisplayStore } from '~/stores/display'
import { handleNavigationClick, resolveRouterHref } from '~/utils/navigationLink'

const route = useRoute('/app/[app].bundle.[bundle].history')
const router = useRouter()
const displayStore = useDisplayStore()
const { t } = useI18n()
const capgo = useConsole()
const packageId = ref<string>('')
const id = ref<number>(0)
const loading = ref(true)
const version = ref<BundleSummaryRow>()
let loadGeneration = 0

onBeforeUnmount(() => {
  loadGeneration++
})

watchEffect(async () => {
  if (route.path.includes('/bundle/') && route.path.includes('/history')) {
    const generation = ++loadGeneration
    loading.value = true
    version.value = undefined
    const nextAppId = String(route.params.app ?? '')
    const nextBundleId = parsePositiveIntParam(route.params.bundle)
    packageId.value = nextAppId
    id.value = nextBundleId
    displayStore.NavTitle = t('bundle')
    try {
      const loadedVersion = await fetchBundleSummaryById(capgo, nextAppId, nextBundleId)
      if (generation !== loadGeneration)
        return
      version.value = loadedVersion
      if (loadedVersion?.name)
        displayStore.setBundleName(String(loadedVersion.id), loadedVersion.name)
      displayStore.NavTitle = loadedVersion?.name ?? t('bundle')
      displayStore.defaultBack = `/app/${encodeURIComponent(nextAppId)}/bundles`
    }
    finally {
      if (generation === loadGeneration)
        loading.value = false
    }
  }
})
</script>

<template>
  <div>
    <PageLoader v-if="loading" />
    <div v-else-if="version">
      <div class="w-full h-full px-4 pt-4 mx-auto mb-8 space-y-5 overflow-y-auto sm:px-6 lg:px-8 max-w-9xl max-h-fit">
        <PageHeader
          :title="t('history')"
          :help="t('deployment-history-description')"
          :help-label="t('section-intro-question-history')"
          docs-url="https://capgo.app/docs/webapp/bundles/"
        />
        <div class="flex flex-col overflow-hidden overflow-y-auto bg-white border shadow-sm md:rounded-xl border-slate-200 dark:bg-slate-800/60 dark:border-white/10">
          <HistoryTable
            :bundle-id="id"
            :app-id="version.app_id"
          />
        </div>
      </div>
    </div>
    <EmptyState
      v-else
      :icon="IconAlertCircle"
      icon-class="text-red-500"
      :title="t('bundle-not-found')"
      :description="t('bundle-not-found-description')"
    >
      <template #action>
        <a
          :href="resolveRouterHref(router, `/app/${packageId}/bundles`)"
          class="mt-4 text-white d-btn d-btn-primary"
          @click="handleNavigationClick($event, () => router.push(`/app/${packageId}/bundles`))"
        >
          {{ t('back-to-bundles') }}
        </a>
      </template>
    </EmptyState>
  </div>
</template>

<route lang="yaml">
meta:
  layout: app
</route>
