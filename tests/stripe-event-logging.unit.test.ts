import type Stripe from 'stripe'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { extractDataEvent } from '../backend/functions/_backend/utils/stripe_event.ts'

describe('Stripe event logging', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it.each([1, 100])('logs only correlation fields on each delivery of a %i-line invoice', (count) => {
    vi.stubGlobal('navigator', { userAgent: 'Cloudflare-Workers' })
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const event = {
      id: 'evt_synthetic',
      type: 'invoice.created',
      livemode: false,
      data: {
        object: {
          customer: 'cus_synthetic',
          lines: { data: Array.from({ length: count }, () => ({ description: 'private' })) },
        },
      },
    } as Stripe.InvoiceCreatedEvent

    for (const requestId of ['first', 'retry']) {
      const { data } = extractDataEvent({ get: () => requestId } as any, event)
      expect(data.customer_id).toBe('cus_synthetic')
      expect(data.status).toBe('updated')
      expect(log).toHaveBeenLastCalledWith({
        requestId,
        message: 'event',
        event: JSON.stringify({ id: event.id, type: event.type, livemode: false }),
      })
    }
    expect(log).toHaveBeenCalledTimes(2)
  })

  it('keeps unhandled invoice details out of error logs on delivery and retry', () => {
    vi.stubGlobal('navigator', { userAgent: 'Cloudflare-Workers' })
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const metadata = { id: 'evt_synthetic', type: 'invoice.finalized', livemode: false }
    const event = {
      ...metadata,
      data: { object: { customer: 'cus_synthetic', lines: { data: [{ description: 'private' }] } } },
    } as Stripe.InvoiceFinalizedEvent

    for (const requestId of ['first', 'retry']) {
      extractDataEvent({ get: () => requestId } as any, event)
      expect(log).toHaveBeenLastCalledWith({ requestId, message: 'event', event: JSON.stringify(metadata) })
      expect(error).toHaveBeenLastCalledWith({ requestId, message: 'Other event', event: metadata })
    }
    expect(error).toHaveBeenCalledTimes(2)
  })

  it('bounds malformed metadata and preserves the missing-data fallback', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const context = { get: () => 'test-request-id' } as any
    const event = { id: 'x'.repeat(10000), type: 'y'.repeat(10000), livemode: true }
    expect(extractDataEvent(context, event as any).data.customer_id).toBe('')
    expect(log).toHaveBeenLastCalledWith('requestId', 'test-request-id', 'message', 'event', 'event', JSON.stringify({
      id: 'x'.repeat(255), type: 'y'.repeat(255), livemode: true,
    }))
    expect(extractDataEvent(context, undefined as any).data.customer_id).toBe('')
    expect(log).toHaveBeenLastCalledWith('requestId', 'test-request-id', 'message', 'event', 'event', '{}')
  })
})
