import type { UploadReporter } from '../../src/bundle/reporter'
import { describe, expect, it } from 'bun:test'
import { runWithUploadReporter } from '../../src/bundle/reporter'
import { findFreeAutoBumpCandidate } from '../../src/bundle/upload'

function silentReporter(): UploadReporter {
  return {
    info: () => {},
    warn: () => {},
    error: () => {},
    success: () => {},
    intro: () => {},
    outro: () => {},
    spinner: () => ({
      start: () => {},
      message: () => {},
      stop: () => {},
      error: () => {},
    }),
  }
}

describe('findFreeAutoBumpCandidate batched probing', () => {
  it('uses a single probe (1 RTT) when startCandidate is free', async () => {
    const probed: string[] = []
    const selected = await runWithUploadReporter(silentReporter(), () => findFreeAutoBumpCandidate(
      'api-key',
      'com.example.app',
      '1.1.0',
      'minor',
      '1.0.0',
      undefined,
      async (candidate) => {
        probed.push(candidate)
        return false
      },
    ))

    expect(selected).toBe('1.1.0')
    expect(probed).toEqual(['1.1.0'])
  })

  it('batches up to 16 candidates after first collision and returns the lowest free version regardless of response order', async () => {
    const probed: string[] = []
    const occupied = new Set(['1.0.1', '1.0.2', '1.0.3'])
    let active = 0
    let maxActive = 0

    const selected = await runWithUploadReporter(silentReporter(), () => findFreeAutoBumpCandidate(
      'api-key',
      'com.example.app',
      '1.0.1',
      'patch',
      '1.0.0',
      undefined,
      async (candidate) => {
        probed.push(candidate)
        active++
        maxActive = Math.max(maxActive, active)
        // Make lower versions slower than higher versions to verify ascending-order selection.
        const patch = Number(candidate.split('.')[2])
        await new Promise(resolve => setTimeout(resolve, Math.max(1, 20 - patch)))
        active--
        return occupied.has(candidate)
      },
    ))

    expect(selected).toBe('1.0.4')
    expect(maxActive).toBe(16)
    expect(probed.length).toBe(17)
    expect(probed[0]).toBe('1.0.1')
    expect(probed.slice(1)).toEqual(Array.from({ length: 16 }, (_, idx) => `1.0.${idx + 2}`))
  })

  it('advances across multiple batches of 16 and honors the exact 100-attempt cap', async () => {
    // 99 collisions (1.0.1 .. 1.0.99 occupied), 100th candidate (1.0.100) is free.
    const probed99: string[] = []
    const selected99 = await runWithUploadReporter(silentReporter(), () => findFreeAutoBumpCandidate(
      'api-key',
      'com.example.app',
      '1.0.1',
      'patch',
      '1.0.0',
      undefined,
      async (candidate) => {
        probed99.push(candidate)
        const patch = Number(candidate.split('.')[2])
        return patch <= 99
      },
    ))
    expect(selected99).toBe('1.0.100')
    expect(probed99.length).toBe(100)

    // 100 collisions (1.0.1 .. 1.0.100 all occupied): must stop at exactly 100 probes and fail.
    const probed100: string[] = []
    await expect(runWithUploadReporter(silentReporter(), () => findFreeAutoBumpCandidate(
      'api-key',
      'com.example.app',
      '1.0.1',
      'patch',
      '1.0.0',
      undefined,
      async (candidate) => {
        probed100.push(candidate)
        return true
      },
    ))).rejects.toThrow('Could not find a free patch-bumped version after 100 attempts (started from 1.0.0)')
    expect(probed100.length).toBe(100)
    expect(probed100[0]).toBe('1.0.1')
    expect(probed100[99]).toBe('1.0.100')
  })

  it('ignores speculative probe errors after the first free candidate in ascending order', async () => {
    const probed: string[] = []
    const selected = await runWithUploadReporter(silentReporter(), () => findFreeAutoBumpCandidate(
      'api-key',
      'com.example.app',
      '1.0.1',
      'patch',
      '1.0.0',
      undefined,
      async (candidate) => {
        probed.push(candidate)
        if (candidate === '1.0.1')
          return true
        if (candidate === '1.0.2')
          return false
        if (candidate === '1.0.17')
          throw new Error('transport error on 1.0.17')
        return false
      },
    ))

    expect(selected).toBe('1.0.2')
    expect(probed[0]).toBe('1.0.1')
    expect(probed).toContain('1.0.2')
    expect(probed).toContain('1.0.17')
  })

  it('propagates probe errors that occur before the first free candidate', async () => {
    // Error on the initial startCandidate (1.0.1) when 1.0.2 would be free.
    const probedInitial: string[] = []
    await expect(runWithUploadReporter(silentReporter(), () => findFreeAutoBumpCandidate(
      'api-key',
      'com.example.app',
      '1.0.1',
      'patch',
      '1.0.0',
      undefined,
      async (candidate) => {
        probedInitial.push(candidate)
        if (candidate === '1.0.1')
          throw new Error('transport error on 1.0.1')
        return false
      },
    ))).rejects.toThrow('transport error on 1.0.1')
    expect(probedInitial).toEqual(['1.0.1'])

    // Error on an earlier candidate inside a speculative batch (1.0.3) when 1.0.4 is free.
    const probedBatch: string[] = []
    await expect(runWithUploadReporter(silentReporter(), () => findFreeAutoBumpCandidate(
      'api-key',
      'com.example.app',
      '1.0.1',
      'patch',
      '1.0.0',
      undefined,
      async (candidate) => {
        probedBatch.push(candidate)
        if (candidate === '1.0.1' || candidate === '1.0.2')
          return true
        if (candidate === '1.0.3')
          throw new Error('transport error on 1.0.3')
        return false
      },
    ))).rejects.toThrow('transport error on 1.0.3')
    expect(probedBatch[0]).toBe('1.0.1')
    expect(probedBatch).toContain('1.0.3')
    expect(probedBatch).toContain('1.0.4')
  })
})
