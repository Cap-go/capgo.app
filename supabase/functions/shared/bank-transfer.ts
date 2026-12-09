// Stripe bank transfers (the customer_balance payment method) are presented in these
// currencies only: https://docs.stripe.com/payments/bank-transfers. The plans page and the
// bank-transfer subscription both read this list, so the button and the server agree.
export const BANK_TRANSFER_CURRENCIES = ['eur', 'gbp', 'jpy', 'mxn', 'usd'] as const

export const BANK_TRANSFER_DAYS_UNTIL_DUE = 30

export function isBankTransferCurrency(currency: string | null | undefined) {
  if (!currency)
    return false
  return (BANK_TRANSFER_CURRENCIES as readonly string[]).includes(currency.toLowerCase())
}
