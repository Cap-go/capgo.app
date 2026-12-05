import type { MaybeRefOrGetter } from 'vue'
import { computed, onUnmounted, ref, toValue } from 'vue'
import { useI18n } from 'vue-i18n'
import { createDefaultApiKey, findUsablePlainApiKey } from '~/services/apikeys'
import { useConsole } from '~/services/console'
import { useMainStore } from '~/stores/main'
import { useOrganizationStore } from '~/stores/organization'

export function useOnboardingStepApiKey(appId: MaybeRefOrGetter<string>, options?: { placeholder?: string }) {
  const placeholder = options?.placeholder ?? ''
  const capgo = useConsole()
  const main = useMainStore()
  const organizationStore = useOrganizationStore()
  const { t } = useI18n()

  const apiKey = ref<string>(placeholder)
  const isLoading = ref(false)
  const apiKeyError = ref(false)
  const copiedStep = ref<number | null>(null)
  let copiedStepTimer: ReturnType<typeof setTimeout> | undefined

  const apiKeyReady = computed(() =>
    !isLoading.value
    && !apiKeyError.value
    && !!apiKey.value
    && apiKey.value !== placeholder,
  )

  async function addNewApiKey(currentAppId: string) {
    const { data: claimsData } = await capgo.auth.getClaims()
    const userId = claimsData?.claims?.sub
    if (!userId)
      return null
    const { data, error } = await createDefaultApiKey(capgo, t('api-key'), {
      orgId: organizationStore.currentOrganization?.gid,
      appId: currentAppId,
    })
    if (error)
      throw error
    return typeof data?.key === 'string' ? data.key : null
  }

  async function getKey(retry = true): Promise<void> {
    isLoading.value = true
    apiKeyError.value = false
    try {
      const userId = main?.user?.id
      if (!userId)
        return
      const currentAppId = toValue(appId)
      const orgId = organizationStore.currentOrganization?.gid
      const existingKey = await findUsablePlainApiKey(capgo, userId, orgId, currentAppId)
      if (existingKey) {
        apiKey.value = existingKey
      }
      else if (retry) {
        const createdKey = await addNewApiKey(currentAppId)
        if (createdKey)
          apiKey.value = createdKey
        else
          await getKey(false)
      }
      else {
        apiKeyError.value = true
      }
    }
    catch (error) {
      console.error('Cannot load API key for onboarding steps', error)
      apiKeyError.value = true
    }
    finally {
      isLoading.value = false
    }
  }

  function markCopiedStep(stepIndex: number) {
    copiedStep.value = stepIndex
    if (copiedStepTimer)
      clearTimeout(copiedStepTimer)
    copiedStepTimer = setTimeout(() => {
      if (copiedStep.value === stepIndex)
        copiedStep.value = null
    }, 2000)
  }

  onUnmounted(() => {
    if (copiedStepTimer)
      clearTimeout(copiedStepTimer)
  })

  return {
    apiKey,
    apiKeyReady,
    apiKeyError,
    isLoading,
    copiedStep,
    getKey,
    markCopiedStep,
  }
}
