import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useConsole } from '~/services/console'

/**
 * Checks GoTrue's `/settings` endpoint so GitHub OAuth buttons stay hidden on
 * deployments where the GitHub provider is explicitly disabled (e.g. self-host
 * installs without OAuth credentials or production before secrets are added).
 */
export function useGitHubAuthEnabled() {
  const capgo = useConsole()
  const isGitHubAuthEnabled = ref(true)
  let active = true

  onMounted(async () => {
    try {
      const result = await capgo.auth.getSettings?.()
      if (!active || !result || result.error || !result.data?.external)
        return
      if (result.data.external.github === false)
        isGitHubAuthEnabled.value = false
    }
    catch {
      // Preserve default visibility when auth settings cannot be fetched.
    }
  })

  onBeforeUnmount(() => {
    active = false
  })

  return { isGitHubAuthEnabled }
}
