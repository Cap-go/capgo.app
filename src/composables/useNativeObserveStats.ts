import type { MaybeRefOrGetter, Ref } from 'vue'
import { ref, toValue } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { getConsoleApiHost, useConsole } from '~/services/console'

export function useNativeObserveStats<T>(
  appId: MaybeRefOrGetter<string>,
  params: () => Record<string, unknown>,
  logContext: string,
) {
  const capgo = useConsole()
  const { t } = useI18n()
  const stats = ref<T | null>(null) as Ref<T | null>
  const statsLoading = ref(false)
  const statsError = ref<string | null>(null)
  let latestRequest = 0
  let loadedAppId: string | null = null

  async function fetchStats() {
    const currentAppId = toValue(appId)
    if (!currentAppId) {
      latestRequest += 1
      loadedAppId = null
      stats.value = null
      statsError.value = null
      statsLoading.value = false
      return
    }

    if (currentAppId !== loadedAppId) {
      stats.value = null
      loadedAppId = null
    }

    const requestId = ++latestRequest
    statsError.value = null
    statsLoading.value = true
    try {
      const { data: sessionData } = await capgo.auth.getSession()
      if (requestId !== latestRequest)
        return
      if (!sessionData.session) {
        const message = t('not-authenticated')
        statsError.value = message
        toast.error(message)
        return
      }

      const response = await fetch(`${getConsoleApiHost()}/private/native_observe_stats`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'authorization': `Bearer ${sessionData.session.access_token}`,
        },
        body: JSON.stringify({
          app_id: currentAppId,
          ...params(),
        }),
      })

      if (requestId !== latestRequest)
        return

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}))
        if (requestId !== latestRequest)
          return
        console.error(`Failed to fetch ${logContext}:`, errorData)
        const message = t('failed-to-fetch-native-observe-stats')
        statsError.value = message
        toast.error(message)
        return
      }

      const payload = await response.json() as T
      if (requestId !== latestRequest)
        return
      stats.value = payload
      loadedAppId = currentAppId
      statsError.value = null
    }
    catch (error) {
      if (requestId !== latestRequest)
        return
      console.error(`Error fetching ${logContext}:`, error)
      const message = t('failed-to-fetch-native-observe-stats')
      statsError.value = message
      toast.error(message)
    }
    finally {
      if (requestId === latestRequest)
        statsLoading.value = false
    }
  }

  return { stats, statsLoading, statsError, fetchStats }
}
