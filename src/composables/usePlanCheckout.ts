import { computed, ref } from 'vue'

// The confirmation dialog is shared by all plan cards. Only one selection may
// wait on its dismissal, including while the quote or permissions are loading.
export function usePlanCheckout(hasCardForm: () => boolean) {
  const checkoutIndex = ref<number | 'saved' | null>(null)
  const checkoutBusy = computed(() => checkoutIndex.value !== null || hasCardForm())

  async function runCheckout(index: number | 'saved', run: () => Promise<void>) {
    if (checkoutBusy.value)
      return
    checkoutIndex.value = index
    try {
      await run()
    }
    finally {
      checkoutIndex.value = null
    }
  }

  return { checkoutIndex, checkoutBusy, runCheckout }
}
