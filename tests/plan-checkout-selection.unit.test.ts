import { createPinia } from 'pinia'
import { expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { activateTrialOnce, confirmTrialQuote, usePlanCheckout } from '../src/composables/usePlanCheckout'
import { FunctionsHttpError } from '../src/services/consoleClient'
import { useDialogV2Store } from '../src/stores/dialogv2'

it('accepts only the first selection through lookup and confirmation', async () => {
  const { checkoutBusy, checkoutIndex, runCheckout } = usePlanCheckout(() => false)
  const quote = Promise.withResolvers<void>()
  const confirm = Promise.withResolvers<void>()
  const activate = vi.fn()
  const select = (index: number) => runCheckout(index, async () => {
    await quote.promise
    await confirm.promise
    activate(index)
  })
  const solo = select(0)
  await select(1)
  expect(checkoutIndex.value).toBe(0)
  quote.resolve()
  await select(1)
  expect(checkoutBusy.value).toBe(true)
  confirm.resolve()
  await solo
  expect(activate.mock.calls).toEqual([[0]])
  expect(checkoutBusy.value).toBe(false)
})

it('blocks other plans during card setup and unlocks after a failed confirmation', async () => {
  const form = ref(true)
  const { runCheckout } = usePlanCheckout(() => form.value)
  const otherPlan = vi.fn(async () => {})
  await runCheckout(1, otherPlan)
  form.value = false
  const saved = runCheckout('saved', async () => {
    await runCheckout(1, otherPlan)
    throw new Error('quote failed')
  })
  await expect(saved).rejects.toThrow('quote failed')
  expect(otherPlan).not.toHaveBeenCalled()
  await runCheckout(1, otherPlan)
  expect(otherPlan).toHaveBeenCalledOnce()
})

it.each(['confirm', 'cancel', 'replace', 'switch', 'dismiss'])('requires the trial quote button for consent (%s)', async (action) => {
  const dialog = useDialogV2Store(createPinia())
  const scope = new AbortController()
  const result = confirmTrialQuote(dialog, { title: 'Trial', description: 'Solo', cancel: 'Cancel', confirm: 'Start' }, scope.signal)
  if (action === 'replace')
    dialog.openDialog({ buttons: [{ text: 'OK', role: 'primary' }] })
  if (action === 'switch')
    scope.abort()
  else if (action === 'dismiss')
    await dialog.closeDialog()
  else
    await dialog.closeDialog(dialog.dialogOptions.buttons!.find(button => button.role === (action === 'cancel' ? 'cancel' : 'primary')))
  expect(await result).toBe(action === 'confirm')
})

it.each(['scheduled', 'standard', 'pending', 'missing', 'unavailable'])('checks billing once after a lost activation response (%s)', async (status) => {
  const start = vi.fn().mockRejectedValue(new Error('response lost'))
  const plan = { scheduled: true, planName: 'Solo', startsAt: '2027-01-01T00:00:00Z' }
  const read = vi.fn().mockResolvedValue({ cardTrialActive: status === 'scheduled', requiresCardForTrial: status === 'pending', plan: status === 'missing' ? null : plan })
  if (status === 'unavailable')
    read.mockRejectedValue(new Error('offline'))
  const result = await activateTrialOnce(start, read)
  expect(start).toHaveBeenCalledOnce()
  expect(read).toHaveBeenCalledOnce()
  expect(result).toEqual(status === 'scheduled' ? { plan, trialEndsAt: plan.startsAt } : null)
})

it.each(['trial_price_changed', 'billing_currency_quote_changed', 'invalid_currency', 'missing_payment_method'])('preserves a definitive %s refusal', async (error) => {
  const start = vi.fn().mockRejectedValue(new FunctionsHttpError(Response.json({ error }, { status: 400 })))
  const read = vi.fn()
  expect(await activateTrialOnce(start, read)).toBe(error === 'missing_payment_method' ? 'declined' : 'price_changed')
  expect(read).not.toHaveBeenCalled()
})
