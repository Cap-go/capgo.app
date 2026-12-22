import type { useDialogV2Store } from '~/stores/dialogv2'

export const BANK_TRANSFER_CONFIRM_BUTTON_ID = 'bank-transfer-confirm'

export interface BankTransferConfirmCopy {
  title: string
  description: string
  confirmText: string
  cancelText: string
}

// The bank transfer replaces the card subscription and emails an invoice, so it asks first.
// Resolves true only when this call's own confirm button was pressed: a dialog opened later
// replaces this one, and its confirm never counts for this call.
export async function confirmBankTransfer(dialogStore: ReturnType<typeof useDialogV2Store>, copy: BankTransferConfirmCopy) {
  let confirmed = false
  dialogStore.openDialog({
    id: 'bank-transfer-confirm-dialog',
    title: copy.title,
    description: copy.description,
    buttons: [
      { text: copy.cancelText, role: 'cancel' },
      {
        text: copy.confirmText,
        role: 'primary',
        id: BANK_TRANSFER_CONFIRM_BUTTON_ID,
        handler: () => {
          confirmed = true
        },
      },
    ],
  })
  await dialogStore.onDialogDismiss()
  return confirmed
}

// The currency the bank transfer would bill in: a locked currency wins over the USD fallback
// shown when the plan has no price in the locked currency.
export function bankTransferBillingCurrency(lockedCurrency: string | null | undefined, displayedCurrency: string) {
  return lockedCurrency || displayedCurrency
}

// After the confirmation dialog closes, the organization, the plan options or the prices may have changed.
export function bankTransferStillAllowed(input: { confirmed: boolean, startOrgId: string, currentOrgId: string | null | undefined, offered: boolean, disabled: boolean }) {
  return input.confirmed && input.currentOrgId === input.startOrgId && input.offered && !input.disabled
}
