import { describe, expect, it, vi } from 'vitest'
import {
  computeRetryDelayMs,
  MAX_BACKEND_RETRY_ATTEMPTS,
  normalizeRetryAttempts,
  retryWithBackoff,
} from '../supabase/functions/_backend/utils/retry.ts'

describe('retry backoff helpers', () => {
  it('caps configured attempts at the backend retry ceiling', () => {
    expect(normalizeRetryAttempts(12)).toBe(MAX_BACKEND_RETRY_ATTEMPTS)
    expect(normalizeRetryAttempts(0)).toBe(1)
    expect(normalizeRetryAttempts(3)).toBe(3)
  })

  it('uses exponential delay with jitter instead of a linear ramp', () => {
    expect(computeRetryDelayMs(100, 0, 0)).toBe(90)
    expect(computeRetryDelayMs(100, 1, 0)).toBe(180)
    expect(computeRetryDelayMs(100, 2, 1)).toBe(441)
  })

  it('stops after the configured attempt budget with growing delays', async () => {
    const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0)
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
      handler: TimerHandler,
    ) => {
      if (typeof handler === 'function')
        handler()
      return 0 as unknown as ReturnType<typeof setTimeout>
    }) as unknown as typeof setTimeout)

    let runs = 0
    const outcome = await retryWithBackoff(async () => {
    runs += 1
    throw new Error(`attempt ${runs}`)
  }, {
    attempts: 3,
    baseDelayMs: 50,
  })

    expect(runs).toBe(3)
    expect(outcome.attempts).toBe(3)
    expect(outcome.lastError).toBeInstanceOf(Error)
    expect(setTimeoutSpy).toHaveBeenCalledTimes(2)
    expect(setTimeoutSpy.mock.calls[0]?.[1]).toBe(computeRetryDelayMs(50, 0))
    expect(setTimeoutSpy.mock.calls[1]?.[1]).toBe(computeRetryDelayMs(50, 1))

    setTimeoutSpy.mockRestore()
    randomSpy.mockRestore()
  })
})