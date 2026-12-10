<script setup lang="ts">
import type { Database } from '~/types/database.types'
import { onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import IconAlertCircle from '~icons/lucide/alert-circle'
import EmptyState from '~/components/EmptyState.vue'
import PageHeader from '~/components/PageHeader.vue'
import { getConsoleApiHost, useConsole } from '~/services/console'
import { useAppDetailStore } from '~/stores/appDetail'
import { useDisplayStore } from '~/stores/display'

const displayStore = useDisplayStore()
const { t } = useI18n()
const router = useRouter()
const route = useRoute('/app/[app].device.[device].deployments')
const capgo = useConsole()
const packageId = ref<string>('')
const id = ref<string>()
const isLoading = ref(true)
const loadError = ref(false)
const appDetailStore = useAppDetailStore()

const device = ref<Database['public']['Tables']['devices']['Row']>()
let activeLoadGeneration = 0
let isUnmounted = false

function applyDeviceDisplay(resolved: Database['public']['Tables']['devices']['Row'] | undefined, deviceId: string, persistCache: boolean) {
  device.value = resolved
  if (!resolved)
    return
  if (persistCache)
    appDetailStore.setDevice(deviceId, resolved)
  const pretty = resolved.device_id
  if (pretty)
    displayStore.setDeviceName(resolved.device_id, pretty)
  displayStore.NavTitle = pretty || t('device')
}

async function getDevice(appId = packageId.value, deviceId = id.value, loadGen = activeLoadGeneration) {
  if (!deviceId)
    return
  const isCurrent = () => !isUnmounted && loadGen === activeLoadGeneration && packageId.value === appId && id.value === deviceId

  // Check if we already have this device in the store for the same app
  if (
    appDetailStore.currentDeviceId === deviceId
    && appDetailStore.currentDevice
    && appDetailStore.currentDevice.app_id === appId
  ) {
    applyDeviceDisplay(appDetailStore.currentDevice, deviceId, false)
    return
  }

  try {
    const { data: currentSession } = await capgo.auth.getSession()!
    if (!isCurrent())
      return
    if (!currentSession.session) {
      loadError.value = true
      return
    }
    const currentJwt = currentSession.session.access_token

    const response = await fetch(`${getConsoleApiHost()}/private/devices`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'authorization': `Bearer ${currentJwt ?? ''}`,
      },
      body: JSON.stringify({
        appId,
        deviceIds: [deviceId],
        limit: 1,
      }),
    })
    if (!isCurrent())
      return

    if (!response.ok) {
      console.log('Cannot get device', response.status)
      loadError.value = true
      return
    }

    const dataD = await response.json() as { data: Database['public']['Tables']['devices']['Row'][], nextCursor?: string, hasMore: boolean }
    if (!isCurrent())
      return
    applyDeviceDisplay(dataD.data?.[0], deviceId, true)
  }
  catch (error) {
    if (!isCurrent())
      return
    console.error('no devices', error)
    loadError.value = true
  }
}

async function loadDevice(appId = packageId.value, deviceId = id.value) {
  const loadGen = ++activeLoadGeneration
  isLoading.value = true
  device.value = undefined
  loadError.value = false

  try {
    await getDevice(appId, deviceId, loadGen)
    if (isUnmounted || loadGen !== activeLoadGeneration || packageId.value !== appId || id.value !== deviceId)
      return
    if (!displayStore.NavTitle)
      displayStore.NavTitle = t('device')
    displayStore.defaultBack = `/app/${appId}/devices`
  }
  finally {
    if (loadGen === activeLoadGeneration && !isUnmounted)
      isLoading.value = false
  }
}

watch(
  () => [route.path, route.params.app, route.params.device] as const,
  async ([path, appParam, deviceParam]) => {
    if (path.includes('/device/') && path.includes('/deployments')) {
      const nextAppId = typeof appParam === 'string' ? appParam : ''
      const nextDeviceId = typeof deviceParam === 'string' ? deviceParam.toLowerCase() : ''
      packageId.value = nextAppId
      id.value = nextDeviceId
      await loadDevice(nextAppId, nextDeviceId)
    }
    else {
      activeLoadGeneration += 1
    }
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  isUnmounted = true
  activeLoadGeneration += 1
})
</script>

<template>
  <div>
    <PageLoader v-if="isLoading" />
    <div v-else-if="device" id="deployments">
      <div class="w-full h-full px-4 pt-4 mx-auto mb-8 space-y-5 overflow-y-auto sm:px-6 lg:px-8 max-w-9xl max-h-fit">
        <PageHeader
          :title="t('deployments')"
          :help="t('deployment-history-description')"
          :help-label="t('section-intro-question-history')"
          docs-url="https://capgo.app/docs/webapp/devices/"
        />
        <div class="flex flex-col overflow-hidden overflow-y-auto bg-white border shadow-sm md:rounded-xl border-slate-200 dark:bg-slate-800/60 dark:border-white/10">
          <DeploymentTable
            class="p-3"
            :device-id="id"
            :app-id="packageId"
          />
        </div>
      </div>
    </div>
    <EmptyState
      v-else-if="loadError"
      :icon="IconAlertCircle"
      icon-class="text-red-500"
      :title="t('error-loading-data')"
      :description="t('something-went-wrong-try-again-later')"
    >
      <template #action>
        <div class="mt-4 flex flex-wrap items-center justify-center gap-2">
          <button type="button" class="text-white d-btn d-btn-primary" @click="loadDevice()">
            {{ t('retry') }}
          </button>
          <button type="button" class="d-btn d-btn-outline" @click="router.push(`/app/${packageId}/devices`)">
            {{ t('back-to-devices') }}
          </button>
        </div>
      </template>
    </EmptyState>
    <EmptyState
      v-else
      :icon="IconAlertCircle"
      icon-class="text-red-500"
      :title="t('device-not-found')"
      :description="t('device-not-found-description')"
    >
      <template #action>
        <button type="button" class="mt-4 text-white d-btn d-btn-primary" @click="router.push(`/app/${packageId}/devices`)">
          {{ t('back-to-devices') }}
        </button>
      </template>
    </EmptyState>
  </div>
</template>

<route lang="yaml">
meta:
  layout: app
</route>
