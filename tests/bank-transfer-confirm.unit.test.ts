// @vitest-environment happy-dom

import type { App } from 'vue'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick } from 'vue'
import { createI18n, useI18n } from 'vue-i18n'
import en from '../messages/en.json'
import DialogV2 from '../src/components/DialogV2.vue'
import { BANK_TRANSFER_CONFIRM_BUTTON_ID, bankTransferBillingCurrency, bankTransferStillAllowed, confirmBankTransfer } from '../src/services/bankTransferConfirm'
import { useDialogV2Store } from '../src/stores/dialogv2'
import { BANK_TRANSFER_DAYS_UNTIL_DUE } from '../supabase/functions/shared/bank-transfer'

const startBankTransfer = vi.fn()
let app: App | undefined

// The same flow as the plans page button: ask first, start the bank transfer only on confirm.
const PayByBankTransfer = defineComponent({
  setup() {
    const { t } = useI18n()
    const dialogStore = useDialogV2Store()
    async function onClick() {
      const confirmed = await confirmBankTransfer(dialogStore, {
        title: t('billing-bank-transfer-confirm-title', { plan: 'Team' }),
        description: t('billing-bank-transfer-confirm-description', { plan: 'Team', days: BANK_TRANSFER_DAYS_UNTIL_DUE }),
        confirmText: t('billing-bank-transfer-confirm'),
        cancelText: t('button-cancel'),
      })
      if (confirmed)
        startBankTransfer()
    }
    return () => h('button', { 'type': 'button', 'data-test': 'plan-bank-transfer', 'onClick': onClick }, t('billing-bank-transfer'))
  },
})

async function flush() {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve()
    await nextTick()
  }
}

function element<Kind extends HTMLElement = HTMLElement>(selector: string) {
  const found = document.querySelector<Kind>(selector)
  expect(found, selector).not.toBeNull()
  return found!
}

function dialogButton(text: string) {
  const found = [...document.querySelectorAll<HTMLButtonElement>('dialog button')].find(button => button.textContent?.trim() === text)
  expect(found, text).toBeDefined()
  return found!
}

async function openConfirm() {
  app = createApp({ render: () => [h(DialogV2), h(PayByBankTransfer)] })
  app.use(createPinia())
  app.use(createI18n({ legacy: false, locale: 'en', messages: { en } }))
  const container = document.createElement('div')
  document.body.appendChild(container)
  app.mount(container)
  element('[data-test="plan-bank-transfer"]').click()
  await flush()
}

beforeEach(() => {
  startBankTransfer.mockReset()
  vi.stubGlobal('useRoute', () => ({ path: '/settings/organization/plans', fullPath: '/settings/organization/plans' }))
})

afterEach(() => {
  app?.unmount()
  app = undefined
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('pay by bank transfer confirm step', () => {
  it('asks before starting the bank transfer', async () => {
    await openConfirm()

    expect(document.body.textContent).toContain('Pay Team by bank transfer?')
    expect(document.body.textContent).toContain(`due within ${BANK_TRANSFER_DAYS_UNTIL_DUE} days`)
    expect(startBankTransfer).not.toHaveBeenCalled()
  })

  it('starts the bank transfer once confirmed', async () => {
    await openConfirm()
    element(`[data-test="${BANK_TRANSFER_CONFIRM_BUTTON_ID}"]`).click()
    await flush()

    expect(startBankTransfer).toHaveBeenCalledTimes(1)
  })

  it('does nothing when canceled', async () => {
    await openConfirm()
    dialogButton('Cancel').click()
    await flush()

    expect(startBankTransfer).not.toHaveBeenCalled()
  })

  it('does nothing when the dialog is dismissed without a button', async () => {
    await openConfirm()
    useDialogV2Store().closeDialog()
    await flush()

    expect(startBankTransfer).not.toHaveBeenCalled()
  })

  it('counts a confirm only for the dialog it belongs to', async () => {
    await openConfirm()
    const store = useDialogV2Store()
    const copy = { title: 'Pay Maker by bank transfer?', description: 'Maker', confirmText: 'Switch to bank transfer', cancelText: 'Cancel' }
    const first = confirmBankTransfer(store, { ...copy, title: 'Pay Solo by bank transfer?' })
    const second = confirmBankTransfer(store, copy)
    await flush()
    expect(document.body.textContent).toContain('Pay Maker by bank transfer?')

    element(`[data-test="${BANK_TRANSFER_CONFIRM_BUTTON_ID}"]`).click()
    await flush()

    await expect(second).resolves.toBe(true)
    await expect(first).resolves.toBe(false)
  })
})

describe('bank transfer eligibility helpers', () => {
  it('checks the locked currency, not the USD fallback, for bank-transfer support', () => {
    expect(bankTransferBillingCurrency('brl', 'usd')).toBe('brl')
    expect(bankTransferBillingCurrency(null, 'eur')).toBe('eur')
    expect(bankTransferBillingCurrency(undefined, 'usd')).toBe('usd')
  })

  it('rechecks that bank transfer is still offered after the dialog closes', () => {
    const base = { confirmed: true, startOrgId: 'org_a', currentOrgId: 'org_a', offered: true, disabled: false }
    expect(bankTransferStillAllowed(base)).toBe(true)
    expect(bankTransferStillAllowed({ ...base, confirmed: false })).toBe(false)
    expect(bankTransferStillAllowed({ ...base, currentOrgId: 'org_b' })).toBe(false)
    expect(bankTransferStillAllowed({ ...base, offered: false })).toBe(false)
    expect(bankTransferStillAllowed({ ...base, disabled: true })).toBe(false)
  })
})
