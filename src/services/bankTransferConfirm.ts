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
