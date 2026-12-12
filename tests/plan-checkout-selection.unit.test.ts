import { expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { usePlanCheckout } from '../src/composables/usePlanCheckout'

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
