<script setup lang="ts">
import type { BundleSummaryRow } from '~/services/bundleColumns'
import type { Database } from '~/types/database.types'
import { computed, onBeforeUnmount, ref, watchEffect } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import AppPageNotFound from '~/components/dashboard/AppPageNotFound.vue'
import EmptyState from '~/components/EmptyState.vue'
import IconAlertCircle from '~/icons/alert-circle.svg?component'
import IconSettings from '~/icons/settings.svg?component'
import { fetchAppById, fetchBundleSummaryById, parsePositiveIntParam } from '~/services/appResourceFetch'
import { useConsole } from '~/services/console'
import { useDisplayStore } from '~/stores/display'
import { handleNavigationClick, resolveRouterHref } from '~/utils/navigationLink'

const route = useRoute()
const router = useRouter()
const displayStore = useDisplayStore()
const { t } = useI18n()
const capgo = useConsole()
const packageId = ref<string>('')
const id = ref<number>(0)
const loading = ref(true)
const version = ref<BundleSummaryRow>()
const app = ref<Database['public']['Tables']['apps']['Row']>()
let loadGeneration = 0

onBeforeUnmount(() => {
  loadGeneration++
})

type PreviewState = 'loading' | 'no-app' | 'preview-disabled' | 'ready'
const previewState = ref<PreviewState>('loading')
const browserPreviewUnavailableReason = computed<'missing-manifest' | 'encrypted' | null>(() => {
  const currentVersion = version.value
  if (!currentVersion)
    return null
  // Encryption blocks all Capgo preview paths; check it before missing-manifest.
  if (currentVersion.session_key)
    return 'encrypted'
  if (!currentVersion.manifest_count)
    return 'missing-manifest'
  return null
})
const browserPreviewAvailable = computed(() => {
  const currentVersion = version.value
  return !browserPreviewUnavailableReason.value && !!currentVersion
})

function determinePreviewState() {
  if (!version.value) {
    previewState.value = 'loading'
    return
  }

  if (!app.value) {
    previewState.value = 'no-app'
    return
  }

  // Check if preview is disabled for the app
  if (!app.value.allow_preview) {
    previewState.value = 'preview-disabled'
    return
  }

  previewState.value = 'ready'
}

function goToAppSettings() {
  router.push(`/app/${encodeURIComponent(packageId.value)}/settings`)
}

watchEffect(async () => {
  // Use route.name for more specific matching instead of path.includes()
  if (route.name === '/app/[app].bundle.[bundle].preview') {
    const generation = ++loadGeneration
    loading.value = true
    previewState.value = 'loading'
    version.value = undefined
    app.value = undefined
    const nextAppId = String(route.params.app ?? '')
    const nextBundleId = parsePositiveIntParam(route.params.bundle)
    packageId.value = nextAppId
    id.value = nextBundleId
    displayStore.NavTitle = t('bundle')
    try {
      const [loadedVersion, loadedApp] = await Promise.all([
        fetchBundleSummaryById(capgo, nextAppId, nextBundleId),
        fetchAppById(capgo, nextAppId),
      ])
      if (generation !== loadGeneration)
        return
      version.value = loadedVersion
      app.value = loadedApp
      if (loadedVersion?.name)
        displayStore.setBundleName(String(loadedVersion.id), loadedVersion.name)
      displayStore.NavTitle = loadedVersion?.name ?? t('bundle')
      determinePreviewState()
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
    <!-- Loading State -->
    <PageLoader v-if="loading" />

    <!-- Version Not Found -->
    <EmptyState
      v-else-if="!version"
      :icon="IconAlertCircle"
      icon-class="text-red-500"
      :title="t('bundle-not-found')"
      :description="t('bundle-not-found-description')"
    >
      <template #action>
        <a
          :href="resolveRouterHref(router, `/app/${encodeURIComponent(packageId)}/bundles`)"
          class="mt-4 text-white d-btn d-btn-primary"
          @click="handleNavigationClick($event, () => router.push(`/app/${encodeURIComponent(packageId)}/bundles`))"
        >
          {{ t('back-to-bundles') }}
        </a>
      </template>
    </EmptyState>

    <!-- App Not Found -->
    <AppPageNotFound v-else-if="previewState === 'no-app'" />

    <!-- Preview Disabled State -->
    <EmptyState
      v-else-if="previewState === 'preview-disabled'"
      :icon="IconSettings"
      :title="t('preview-disabled')"
      :description="t('preview-disabled-description')"
    >
      <template #action>
        <a
          :href="resolveRouterHref(router, `/app/${encodeURIComponent(packageId)}/settings`)"
          class="mt-4 text-white d-btn d-btn-primary"
          @click="handleNavigationClick($event, goToAppSettings)"
        >
          {{ t('preview-enable-settings') }}
        </a>
      </template>
    </EmptyState>

    <!-- Ready State - Show Preview -->
    <div v-else-if="previewState === 'ready'" data-native-scroll class="h-full min-h-0 w-full overflow-y-auto">
      <BundlePreviewFrame
        :app-id="packageId"
        :version-id="id"
        :browser-preview="browserPreviewAvailable"
        :browser-preview-unavailable-reason="browserPreviewUnavailableReason"
      />
    </div>
  </div>
</template>

<route lang="yaml">
meta:
  layout: app
</route>
