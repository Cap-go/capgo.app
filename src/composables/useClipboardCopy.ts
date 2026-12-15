import { onBeforeUnmount, ref } from 'vue'

export function useClipboardCopy(resetDelayMs = 2500) {
  const copied = ref(false)
  let resetTimer: ReturnType<typeof setTimeout> | undefined

  function clearTimer() {
    if (resetTimer) {
      clearTimeout(resetTimer)
      resetTimer = undefined
    }
  }

  onBeforeUnmount(clearTimer)

  async function copy(text: string): Promise<boolean> {
    try {
      await navigator.clipboard.writeText(text)
      copied.value = true
      clearTimer()
      if (resetDelayMs > 0) {
        resetTimer = setTimeout(() => {
          copied.value = false
          resetTimer = undefined
        }, resetDelayMs)
      }
      return true
    }
    catch {
      return false
    }
  }

  return { copied, copy }
}
