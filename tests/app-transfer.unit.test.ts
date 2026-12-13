import { describe, expect, it } from 'vitest'
import { appTransferAvailableAt } from '../src/utils/appTransfer'

describe('app transfer cooldown', () => {
  it('uses the latest valid transfer without reordering the app history', () => {
    const history = Object.freeze([
      { transferred_at: '2026-02-01T15:00:00+02:00' },
      null,
      { transferred_at: 'invalid' },
      { transferred_at: '2026-01-01T00:00:00Z' },
    ])
    expect(appTransferAvailableAt(history)?.toISOString()).toBe('2026-03-05T13:00:00.000Z')
  })

  it('returns no date without a transfer', () => {
    expect(appTransferAvailableAt(null)).toBeNull()
    expect(appTransferAvailableAt([])).toBeNull()
  })
})
