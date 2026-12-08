<script setup lang="ts">
import type { BundleSummaryRow } from '~/services/bundleColumns'
import { onBeforeUnmount, ref, watchEffect } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import IconAlertCircle from '~icons/lucide/alert-circle'
import EmptyState from '~/components/EmptyState.vue'
import { BUNDLE_SUMMARY_COLUMNS } from '~/services/bundleColumns'
import { useConsole } from '~/services/console'
import { useDisplayStore } from '~/stores/display'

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

async function getVersion(appId: string, bundleId: number, generation: number) {
  if (!Number.isSafeInteger(bundleId) || bundleId <= 0)
    return

  try {
    const { data, error } = await capgo
      .from('app_versions')
      .select(BUNDLE_SUMMARY_COLUMNS)
      .eq('app_id', appId)
      .eq('id', bundleId)
      .single()

    if (generation !== loadGeneration)
      return

    if (error || !data) {
      console.error('no version', error)
      version.value = undefined
      return
    }

    version.value = data

    if (version.value?.name)
      displayStore.setBundleName(String(version.value.id), version.value.name)
    displayStore.NavTitle = version.value?.name ?? t('bundle')
  }
  catch (error) {
    if (generation !== loadGeneration)
      return
    version.value = undefined
    console.error(error)
  }
}

watchEffect(async () => {
  if (route.path.includes('/bundle/') && route.path.includes('/history')) {
    const generation = ++loadGeneration
    loading.value = true
    version.value = undefined
    const nextAppId = String(route.params.app ?? '')
    const nextBundleId = Number(route.params.bundle)
    packageId.value = nextAppId
    id.value = Number.isSafeInteger(nextBundleId) && nextBundleId > 0 ? nextBundleId : 0
    displayStore.NavTitle = t('bundle')
    try {
      await getVersion(nextAppId, id.value, generation)
      if (generation !== loadGeneration)
        return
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
      <div class="w-full h-full px-0 pt-0 mx-auto mb-8 overflow-y-auto sm:px-6 md:pt-8 lg:px-8 max-w-9xl max-h-fit">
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
        <button type="button" class="mt-4 text-white d-btn d-btn-primary" @click="router.push(`/app/${packageId}/bundles`)">
          {{ t('back-to-bundles') }}
        </button>
      </template>
    </EmptyState>
  </div>
</template>

<route lang="yaml">
meta:
  layout: app
</route>
