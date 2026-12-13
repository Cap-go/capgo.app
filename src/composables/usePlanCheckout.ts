import type { TrialPlan, TrialPlanResponse } from '~/services/stripe'
import type { useDialogV2Store } from '~/stores/dialogv2'
import { computed, ref } from 'vue'
import { getCapgoApiErrorName } from '~/services/capgoApi'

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

// Dismissal belongs to the shared dialog, which another action can replace.
// Only this quote's own primary button grants consent to schedule a charge.
export async function confirmTrialQuote(
  dialog: ReturnType<typeof useDialogV2Store>,
  labels: { title: string, description: string, cancel: string, confirm: string },
  signal: AbortSignal,
) {
  if (signal.aborted)
    return false
  const id = crypto.randomUUID()
  dialog.openDialog({
    id,
    title: labels.title,
    description: labels.description,
    buttons: [
      { text: labels.cancel, role: 'cancel' },
      { text: labels.confirm, role: 'primary', id },
    ],
  })
  const dismiss = () => {
    if (dialog.dialogOptions.id === id)
      void dialog.closeDialog()
  }
  signal.addEventListener('abort', dismiss, { once: true })
  try {
    const canceled = await dialog.onDialogDismiss()
    return !signal.aborted && !canceled && dialog.dialogOptions.id === id && dialog.lastButtonRole === id
  }
  finally {
    signal.removeEventListener('abort', dismiss)
  }
}

// Activation may have committed before the response was lost. Only read back
// the schedule, never resubmit the customer's authorization.
export async function activateTrialOnce(
  start: () => Promise<{ plan: TrialPlan, trialEndsAt: string }>,
  read: () => Promise<TrialPlanResponse>,
) {
  try {
    return await start()
  }
  catch (error) {
    const refusal = await getCapgoApiErrorName(error)
    if (refusal === 'trial_price_changed' || refusal === 'billing_currency_quote_changed' || refusal === 'invalid_currency')
      return 'price_changed' as const
    if (refusal && ['missing_payment_method', 'invalid_trial_plan', 'trial_card_ineligible', 'not_authorized'].includes(refusal))
      return 'declined' as const
    const state = await read().catch(() => null)
    if (state?.cardTrialActive === true && state.requiresCardForTrial === false && state.plan?.scheduled)
      return { plan: state.plan, trialEndsAt: state.plan.startsAt }
    return null
  }
}
