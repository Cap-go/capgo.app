import type { MaybeRefOrGetter, Ref } from 'vue'
import { ref, toValue } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { getConsoleApiHost, useConsole } from '~/services/console'

export function useNativeObserveStats<T>(
  appId: MaybeRefOrGetter<string>,
  params: () => Record<string, unknown>,
  logContext: string,
  // Sent instead when the API is older than the console and rejects the view.
  olderApiParams?: () => Record<string, unknown>,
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

      const accessToken = sessionData.session.access_token
      const send = (body: Record<string, unknown>) => fetch(`${getConsoleApiHost()}/private/native_observe_stats`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'authorization': `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          app_id: currentAppId,
          ...body,
        }),
      })

      const readError = async (failed: Response) => await failed.json().catch(() => ({})) as { error?: string }
      let response = await send(params())
      if (requestId !== latestRequest)
        return

      let errorData = response.ok ? null : await readError(response)
      if (requestId !== latestRequest)
        return

      if (olderApiParams && errorData?.error === 'invalid_view') {
        response = await send(olderApiParams())
        if (requestId !== latestRequest)
          return
        errorData = response.ok ? null : await readError(response)
        if (requestId !== latestRequest)
          return
      }

      if (!response.ok) {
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
