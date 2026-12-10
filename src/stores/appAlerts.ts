import type { ReleaseLiveDeployment, ReleaseLiveRollout } from '~/composables/useReleaseLive'
import { defineStore } from 'pinia'
import { ref } from 'vue'
import { useAppDetailStore } from '~/stores/appDetail'

export interface AppLiveAlertState {
  appId: string
  release: ReleaseLiveDeployment | null
  adoptionPercent: number | null
  rollout: ReleaseLiveRollout | null
  onDeployed?: () => void
}

/**
 * Shares the active app's live release/rollout alert context from
 * LiveReleaseDashboard to the global top-bar AlertsMenu in Navbar.vue.
 */
export const useAppAlertsStore = defineStore('app-alerts', () => {
  const appDetailStore = useAppDetailStore()
  const liveState = ref<AppLiveAlertState | null>(null)
  const deployedVersion = ref(0)
  const lastDeployedAppId = ref<string | null>(null)

  function setLiveState(next: AppLiveAlertState) {
    liveState.value = next
  }

  function clearLiveState(appId?: string) {
    if (!appId || liveState.value?.appId === appId)
      liveState.value = null
  }

  function notifyDeployed(appId: string) {
    if (appDetailStore.currentChannel?.app_id === appId)
      appDetailStore.clearChannel()
    lastDeployedAppId.value = appId
    deployedVersion.value += 1
    if (liveState.value?.appId === appId)
      liveState.value.onDeployed?.()
  }

  return {
    liveState,
    deployedVersion,
    lastDeployedAppId,
    setLiveState,
    clearLiveState,
    notifyDeployed,
  }
})
