import type { Database } from '~/types/database.types'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { getConsoleApiHost, useConsole } from '~/services/console'
import { useAppDetailStore } from '~/stores/appDetail'
import { useDisplayStore } from '~/stores/display'

type DeviceRow = Database['public']['Tables']['devices']['Row']

export function useDeviceSubpage(subpathSegment: '/deployments' | '/logs') {
  const displayStore = useDisplayStore()
  const { t } = useI18n()
  const router = useRouter()
  const route = useRoute()
  const capgo = useConsole()
  const appDetailStore = useAppDetailStore()

  const packageId = ref<string>('')
  const id = ref<string>()
  const isLoading = ref(true)
  const loadError = ref(false)
  const device = ref<DeviceRow>()

  let activeLoadGeneration = 0
  let isUnmounted = false

  function applyDeviceDisplay(resolved: DeviceRow | undefined, deviceId: string, persistCache: boolean) {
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

  function isCurrentRequest(appId: string, deviceId: string, loadGen: number) {
    const params = route.params as { app?: string, device?: string }
    const routeAppId = typeof params.app === 'string' ? params.app : ''
    const routeDeviceId = typeof params.device === 'string' ? params.device.toLowerCase() : ''
    return !isUnmounted
      && loadGen === activeLoadGeneration
      && packageId.value === appId
      && id.value === deviceId
      && route.path.includes('/device/')
      && route.path.includes(subpathSegment)
      && routeAppId === appId
      && routeDeviceId === deviceId
  }

  async function getDevice(appId = packageId.value, deviceId = id.value, loadGen = activeLoadGeneration) {
    if (!deviceId)
      return
    const isCurrent = () => isCurrentRequest(appId, deviceId, loadGen)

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

      const dataD = await response.json() as { data: DeviceRow[], nextCursor?: string, hasMore: boolean }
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
      if (!deviceId || !isCurrentRequest(appId, deviceId, loadGen))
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

  function backToDevices() {
    return router.push(`/app/${packageId.value}/devices`)
  }

  const emptyStateTitle = computed(() => (loadError.value ? t('error-loading-data') : t('device-not-found')))
  const emptyStateDescription = computed(() => (
    loadError.value ? t('something-went-wrong-try-again-later') : t('device-not-found-description')
  ))

  watch(
    () => {
      const params = route.params as { app?: string, device?: string }
      return [route.path, params.app, params.device] as const
    },
    async ([path, appParam, deviceParam]) => {
      if (path.includes('/device/') && path.includes(subpathSegment)) {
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

  return {
    packageId,
    id,
    device,
    isLoading,
    loadError,
    loadDevice,
    backToDevices,
    emptyStateTitle,
    emptyStateDescription,
  }
}
