import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useConsole } from '~/services/console'

/**
 * Checks GoTrue's `/settings` endpoint so GitHub OAuth buttons stay hidden on
 * deployments where the GitHub provider is explicitly disabled (e.g. self-host
 * installs without OAuth credentials or production before secrets are added).
 */
export function useGitHubAuthEnabled() {
  const capgo = useConsole()
  const isGitHubAuthEnabled = ref(false)
  let active = true

  onMounted(async () => {
    if (typeof capgo.auth.getSettings !== 'function') {
      isGitHubAuthEnabled.value = true
      return
    }
    try {
      const result = await capgo.auth.getSettings()
      if (!active)
        return
      if (!result || result.error || !result.data?.external) {
        isGitHubAuthEnabled.value = true
        return
      }
      isGitHubAuthEnabled.value = result.data.external.github !== false
    }
    catch {
      // Fail open when auth settings cannot be fetched.
      if (active)
        isGitHubAuthEnabled.value = true
    }
  })

  onBeforeUnmount(() => {
    active = false
  })

  return { isGitHubAuthEnabled }
}
