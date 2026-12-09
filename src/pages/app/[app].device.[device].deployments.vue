<script setup lang="ts">
import type { Database } from '~/types/database.types'
import { ref, watchEffect } from 'vue'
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
const appDetailStore = useAppDetailStore()

const device = ref<Database['public']['Tables']['devices']['Row']>()

async function getDevice() {
  if (!id.value)
    return

  // Check if we already have this device in the store
  if (appDetailStore.currentDeviceId === id.value && appDetailStore.currentDevice) {
    device.value = appDetailStore.currentDevice
    if (device.value) {
      const pretty = device.value.device_id
      if (pretty)
        displayStore.setDeviceName(device.value.device_id, pretty)
      displayStore.NavTitle = pretty || t('device')
    }
    return
  }

  try {
    const { data: currentSession } = await capgo.auth.getSession()!
    if (!currentSession.session)
      return
    const currentJwt = currentSession.session.access_token

    try {
      const response = await fetch(`${getConsoleApiHost()}/private/devices`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'authorization': `Bearer ${currentJwt ?? ''}`,
        },
        body: JSON.stringify({
          appId: packageId.value,
          deviceIds: [id.value],
          limit: 1,
        }),
      })

      if (!response.ok) {
        console.log('Cannot get device', response.status)
        return
      }

      const dataD = await response.json() as { data: Database['public']['Tables']['devices']['Row'][], nextCursor?: string, hasMore: boolean }
      const data = dataD.data?.[0]
      device.value = data

      // Store in appDetailStore
      if (device.value) {
        appDetailStore.setDevice(id.value, device.value)

        const pretty = device.value.device_id
        if (pretty)
          displayStore.setDeviceName(device.value.device_id, pretty)
        displayStore.NavTitle = pretty || t('device')
      }
    }
    catch (err) {
      console.log('Cannot get device', err)
    }
  }
  catch (error) {
    console.error('no devices', error)
  }
}

watchEffect(async () => {
  if (route.path.includes('/device/') && route.path.includes('/deployments')) {
    isLoading.value = true
    packageId.value = route.params.app as string
    id.value = route.params.device as string
    id.value = id.value!.toLowerCase()
    await getDevice()
    isLoading.value = false
    if (!displayStore.NavTitle)
      displayStore.NavTitle = t('device')
    displayStore.defaultBack = `/app/${route.params.app}/devices`
  }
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
