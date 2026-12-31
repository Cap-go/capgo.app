import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  allowAppLogDownloadStart,
  allowAppLogGet,
  allowManifestFileFailLog,
  dedupeDeviceUsageWrite,
  resetAnalyticsWriteDedupForTests,
} from '../backend/functions/_backend/plugin_runtime/utils/analyticsWriteDedup.ts'

const app = 'com.example.app'
const write = async (remember: () => void) => remember()

afterEach(() => {
  resetAnalyticsWriteDedupForTests()
  vi.useRealTimers()
})

describe('analytics write dedup under eviction', () => {
  it('matches an ordered Set across repeated turnovers, hot hits and boundary probes', () => {
    const order = new Set<number>()
    const oldest = order.values()
    function check(id: number) {
      const miss = !order.delete(id)
      order.add(id)
      if (order.size > 50_000)
        order.delete(oldest.next().value!)

      const device = String(id)
      const get = allowAppLogGet(app, device, '1.0', 0)
      const start = allowAppLogDownloadStart(app, device, '1.0', 'attempt', 0)
      if (get !== miss || start !== miss)
        throw new Error(`Unexpected dedup decision for ${id}: expected miss=${miss}, got get=${get}, start=${start}`)
    }

    for (let i = 0; i < 160_000; i++) {
      check(i)
      if (i % 7 === 0)
        check(0)
      if (i >= 50_000 && i % 11 === 0)
        check(i - 49_999)
      if (i % 13 === 0)
        check(Math.floor(i / 2))
    }
    expect(allowAppLogGet(app, '0', '1.0', 0)).toBe(false)
    resetAnalyticsWriteDedupForTests()
    expect(allowAppLogGet(app, '0', '1.0', 0)).toBe(true)
    expect(allowAppLogDownloadStart(app, '0', '1.0', 'attempt', 0)).toBe(true)
  })

  it('skips promoted eviction candidates even when hits drain the whole batch', () => {
    const offer = (id: number) => allowAppLogGet(app, String(id), '1.0', 0)
    for (let i = 0; i <= 50_000; i++)
      offer(i)

    // The first eviction removed 0. Promote 1 and 3, leaving 2 as the oldest.
    expect(offer(1)).toBe(false)
    expect(offer(3)).toBe(false)
    expect(offer(50_001)).toBe(true)
    expect(offer(2)).toBe(true) // evicts 4

    // Move the entire remaining prefix to the tail without another eviction.
    for (let i = 5; i <= 1_000; i++) {
      if (offer(i))
        throw new Error(`Unexpected eviction of ${i}`)
    }
    expect(offer(4)).toBe(true) // evicts 1001
    expect(offer(1_001)).toBe(true)
    expect(offer(1)).toBe(false)
    expect(offer(3)).toBe(false)
    expect(offer(5)).toBe(false)
  })

  it('promotes suppressed manifest failures and replaces the counter at the window boundary', () => {
    const log = (id: number, time = 0) => allowManifestFileFailLog(app, String(id), '1.0:file', time)
    for (const id of [0, 1]) {
      for (let j = 0; j < 3; j++)
        expect(log(id)).toBe(true)
    }
    for (let i = 2; i < 20_000; i++)
      log(i)
    expect(log(0)).toBe(false)
    log(20_000)
    expect(log(1)).toBe(true)
    expect(log(0, 1_799_999)).toBe(false)
    expect(log(0, 1_800_000)).toBe(true)
    expect(log(0, 1_800_001)).toBe(true)
  })

  it('evicts usage by last access and starts the TTL when a slow write is remembered', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(0)
    const gate = Promise.withResolvers<void>()
    const slow = dedupeDeviceUsageWrite('slow', async (remember) => {
      await gate.promise
      remember()
    })
    const joined = dedupeDeviceUsageWrite('slow', write)
    for (let i = 0; i < 50_000; i++)
      await dedupeDeviceUsageWrite(String(i), write)
    expect(await dedupeDeviceUsageWrite('0', write)).toBe(true)
    vi.setSystemTime(500)
    gate.resolve()
    expect(await Promise.all([slow, joined])).toEqual([false, true])
    expect(await dedupeDeviceUsageWrite('1', write)).toBe(false)
    expect(await dedupeDeviceUsageWrite('0', write)).toBe(true)
    vi.setSystemTime(500 + 86_400_000 - 1)
    expect(await dedupeDeviceUsageWrite('slow', write)).toBe(true)
    vi.setSystemTime(500 + 86_400_000)
    expect(await dedupeDeviceUsageWrite('slow', write)).toBe(false)
    expect(await dedupeDeviceUsageWrite('slow', write)).toBe(true)
  })

  it('retries dropped writes and rejected coalesced writes without caching failures', async () => {
    expect(await dedupeDeviceUsageWrite('key', async () => {})).toBe(false)
    const failed = dedupeDeviceUsageWrite('key', async () => { throw new Error('failed') })
    const joined = dedupeDeviceUsageWrite('key', write)
    await expect(failed).rejects.toThrow('failed')
    await expect(joined).rejects.toThrow('failed')
    expect(await dedupeDeviceUsageWrite('key', write)).toBe(false)
    expect(await dedupeDeviceUsageWrite('key', write)).toBe(true)
  })

  it('keeps a confirmed write if a later cache put fails, until reset', async () => {
    await expect(dedupeDeviceUsageWrite('key', async (remember) => {
      remember()
      throw new Error('cache put failed')
    })).rejects.toThrow('cache put failed')
    expect(await dedupeDeviceUsageWrite('key', write)).toBe(true)
    resetAnalyticsWriteDedupForTests()
    expect(await dedupeDeviceUsageWrite('key', write)).toBe(false)
  })
})
