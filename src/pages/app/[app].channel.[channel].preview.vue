<script setup lang="ts">
import type { Database } from '~/types/database.types'
import { computed, onBeforeUnmount, ref, watchEffect } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import IconAlertCircle from '~icons/lucide/alert-circle'
import IconSettings from '~icons/lucide/settings'
import AppPageNotFound from '~/components/dashboard/AppPageNotFound.vue'
import EmptyState from '~/components/EmptyState.vue'
import { useConsole } from '~/services/console'
import { useDisplayStore } from '~/stores/display'

interface ChannelPreview {
  version: Pick<Database['public']['Tables']['app_versions']['Row'], 'id' | 'manifest_count' | 'name' | 'session_key'> | null
}

const route = useRoute('/app/[app].channel.[channel].preview')
const router = useRouter()
const displayStore = useDisplayStore()
const { t } = useI18n()
const capgo = useConsole()
const packageId = ref<string>('')
const id = ref<number>(0)
const loading = ref(true)
const channel = ref<Database['public']['Tables']['channels']['Row'] & ChannelPreview>()
const app = ref<Database['public']['Tables']['apps']['Row']>()
let loadGeneration = 0

onBeforeUnmount(() => {
  loadGeneration++
})

type PreviewState = 'loading' | 'no-app' | 'preview-disabled' | 'ready'
const previewState = ref<PreviewState>('loading')
const browserPreviewUnavailableReason = computed<'missing-manifest' | 'encrypted' | null>(() => {
  const currentVersion = channel.value?.version
  if (!currentVersion)
    return null
  // Encryption blocks all Capgo preview paths; check it before missing-manifest so
  // promotion QR layout does not treat encrypted+no-manifest as QR-eligible.
  if (currentVersion.session_key)
    return 'encrypted'
  if (!currentVersion.manifest_count)
    return 'missing-manifest'
  return null
})
const browserPreviewAvailable = computed(() => {
  const currentVersion = channel.value?.version
  return !browserPreviewUnavailableReason.value && !!currentVersion
})
const promotionQrLayout = computed(() => route.query.appStoreQr === '1')
const frameBrowserPreview = computed(() => !promotionQrLayout.value && browserPreviewAvailable.value)
// Promotion QR layout hides browser iframe and can still use native QR when only
// the manifest is missing. Encrypted bundles must keep the unavailable reason so
// QR/start stay disabled (Capgo Preview cannot decrypt customer keys).
const frameBrowserPreviewUnavailableReason = computed(() => {
  if (!promotionQrLayout.value)
    return browserPreviewUnavailableReason.value
  return browserPreviewUnavailableReason.value === 'encrypted'
    ? 'encrypted'
    : null
})

async function getChannel(appId: string, channelId: number, generation: number) {
  if (!Number.isSafeInteger(channelId) || channelId <= 0)
    return

  try {
    const { data, error } = await capgo
      .from('channels')
      .select(`
        id,
        app_id,
        name,
        version:app_versions!channels_version_fkey(
          id,
          name,
          manifest_count,
          session_key
        )
      `)
      .eq('app_id', appId)
      .eq('id', channelId)
      .single()

    if (generation !== loadGeneration)
      return

    if (error || !data) {
      console.error('no channel', error)
      channel.value = undefined
      displayStore.NavTitle = t('channel')
      return
    }

    channel.value = data as unknown as Database['public']['Tables']['channels']['Row'] & ChannelPreview

    if (channel.value?.name)
      displayStore.setChannelName(String(channel.value.id), channel.value.name)
    displayStore.NavTitle = channel.value?.name ?? t('channel')
  }
  catch (error) {
    if (generation !== loadGeneration)
      return
    channel.value = undefined
    displayStore.NavTitle = t('channel')
    console.error(error)
  }
}

async function getApp(appId: string, generation: number) {
  if (!appId)
    return

  try {
    const { data, error } = await capgo
      .from('apps')
      .select()
      .eq('app_id', appId)
      .single()

    if (generation !== loadGeneration)
      return

    if (error || !data) {
      console.error('no app', error)
      app.value = undefined
      return
    }

    app.value = data
  }
  catch (error) {
    if (generation !== loadGeneration)
      return
    app.value = undefined
    console.error(error)
  }
}

function determinePreviewState() {
  if (!channel.value) {
    previewState.value = 'loading'
    return
  }

  if (!app.value) {
    previewState.value = 'no-app'
    return
  }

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
  if (route.name !== '/app/[app].channel.[channel].preview')
    return
  const generation = ++loadGeneration
  loading.value = true
  previewState.value = 'loading'
  channel.value = undefined
  app.value = undefined
  displayStore.NavTitle = t('channel')
  const nextAppId = String(route.params.app ?? '')
  const nextChannelId = Number(route.params.channel)
  packageId.value = nextAppId
  id.value = Number.isSafeInteger(nextChannelId) && nextChannelId > 0 ? nextChannelId : 0
  try {
    await Promise.all([getChannel(nextAppId, id.value, generation), getApp(nextAppId, generation)])
    if (generation !== loadGeneration)
      return
    determinePreviewState()
    displayStore.defaultBack = `/app/${encodeURIComponent(nextAppId)}/channel/${id.value}`
  }
  finally {
    if (generation === loadGeneration)
      loading.value = false
  }
})
</script>

<template>
  <div>
    <PageLoader v-if="loading" />

    <EmptyState
      v-else-if="!channel"
      :icon="IconAlertCircle"
      icon-class="text-red-500"
      :title="t('channel-not-found')"
      :description="t('channel-not-found-description')"
    >
      <template #action>
        <button type="button" class="mt-4 text-white d-btn d-btn-primary" @click="router.push(`/app/${packageId}/channels`)">
          {{ t('back-to-channels') }}
        </button>
      </template>
    </EmptyState>

    <AppPageNotFound v-else-if="previewState === 'no-app'" />

    <EmptyState
      v-else-if="previewState === 'preview-disabled'"
      :icon="IconSettings"
      :title="t('preview-disabled')"
      :description="t('preview-disabled-description')"
    >
      <template #action>
        <button type="button" class="mt-4 text-white d-btn d-btn-primary" @click="goToAppSettings">
          {{ t('preview-enable-settings') }}
        </button>
      </template>
    </EmptyState>

    <div v-else-if="previewState === 'ready'" data-native-scroll class="h-full min-h-0 w-full overflow-y-auto">
      <BundlePreviewFrame
        :app-id="packageId"
        :channel-id="id"
        :channel-name="channel.name"
        :browser-preview="frameBrowserPreview"
        :browser-preview-unavailable-reason="frameBrowserPreviewUnavailableReason"
        :native-style-preview="promotionQrLayout"
      />
    </div>
  </div>
</template>

<route lang="yaml">
meta:
  layout: app
</route>
