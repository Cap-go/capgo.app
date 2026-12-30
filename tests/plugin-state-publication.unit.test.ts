import { describe, expect, it } from 'vitest'
import { pluginStateImmutableKey } from '../backend/functions/_backend/plugin_runtime/utils/pluginStateFormat.ts'
import { collectPluginStateGarbage, createPluginStateSyncStore, pluginStateCleanupListLimit } from '../backend/functions/_backend/triggers/plugin_state_sync.ts'
import { publicationProviders } from './plugin-state-publication-fixture.ts'

const KEY = 'ps1:v:com.test.publication:1.0.0'

describe('plugin state fenced publication', () => {
  it.concurrent('rejects an old publisher that resumes after its replacement commits', async () => {
    const provider = publicationProviders()
    const oldImmutable = await pluginStateImmutableKey(KEY, '1')
    const oldWriteStarted = Promise.withResolvers<void>()
    const resumeOldWrite = Promise.withResolvers<void>()
    const write = provider.namespace.put.getMockImplementation()!
    provider.namespace.put.mockImplementation(async (key, value, options) => {
      if (key === oldImmutable) {
        oldWriteStarted.resolve()
        await resumeOldWrite.promise
      }
      await write(key, value, options)
    })
    const old = createPluginStateSyncStore(provider.namespace, provider.pointers, '1')
    const replacement = createPluginStateSyncStore(provider.namespace, provider.pointers, '2')
    const late = old.putJson(KEY, { id: 1 })
    await oldWriteStarted.promise
    await replacement.putJson(KEY, { id: 2 })
    resumeOldWrite.resolve()
    await late
    expect(provider.publishedValue(KEY)).toEqual({ id: 2 })
    expect(provider.values.has(oldImmutable)).toBe(true)
  })

  it.concurrent('keeps deletion tombstones fenced against delayed older writes', async () => {
    const provider = publicationProviders()
    await createPluginStateSyncStore(provider.namespace, provider.pointers, '2').delete(KEY)
    await createPluginStateSyncStore(provider.namespace, provider.pointers, '1').putJson(KEY, { id: 1 })
    expect(JSON.parse(provider.objects.get(KEY)!.body)).toMatchObject({ generation: '2', kvKey: null })
    expect(provider.namespace.put).not.toHaveBeenCalled()
  })

  it.concurrent('counts KV and R2 operations against one shared budget', async () => {
    const provider = publicationProviders()
    const budget = { remaining: 3 }
    const store = createPluginStateSyncStore(provider.namespace, provider.pointers, '1', budget)
    await store.putJson(KEY, { id: 1 })
    expect(budget.remaining).toBe(0)
    await expect(store.putJson(`${KEY}-other`, { id: 2 })).rejects.toThrow('operation budget exhausted')
    expect(provider.pointers.get).toHaveBeenCalledTimes(1)
    expect(provider.namespace.put).toHaveBeenCalledTimes(1)
    expect(provider.pointers.put).toHaveBeenCalledTimes(1)
  })

  it.concurrent('stops compare-and-set retries after five failed attempts', async () => {
    const provider = publicationProviders()
    provider.pointers.put.mockResolvedValue(null)
    const store = createPluginStateSyncStore(provider.namespace, provider.pointers, '1')
    await expect(store.putJson(KEY, { id: 1 })).rejects.toThrow('exceeded 5 attempts')
    expect(provider.pointers.put).toHaveBeenCalledTimes(5)
  })
})

describe('semantic publication invalidation', () => {
  it.concurrent('advances the generation fence without marking an unchanged timestamp-only refresh dirty', async () => {
    const provider = publicationProviders()
    const first = createPluginStateSyncStore(provider.namespace, provider.pointers, '1')
    await first.putJson(KEY, { id: 1, built_at: 100 })
    expect(first.changed).toBe(true)
    const refresh = createPluginStateSyncStore(provider.namespace, provider.pointers, '3')
    await refresh.putJson(KEY, { id: 1, built_at: 200 })
    expect(refresh.changed).toBe(false)
    expect(JSON.parse(provider.objects.get(KEY)!.body)).toMatchObject({ generation: '3' })
    await createPluginStateSyncStore(provider.namespace, provider.pointers, '2').putJson(KEY, { id: 2, built_at: 150 })
    expect(provider.publishedValue(KEY)).toEqual({ id: 1, built_at: 200 })
    const change = createPluginStateSyncStore(provider.namespace, provider.pointers, '4')
    await change.putJson(KEY, { id: 2, built_at: 200 })
    expect(change.changed).toBe(true)
  })

  it.concurrent('treats legacy digest metadata as dirty while refreshing its fence', async () => {
    const provider = publicationProviders()
    await createPluginStateSyncStore(provider.namespace, provider.pointers, '1').putJson(KEY, { id: 1 })
    const pointer = provider.objects.get(KEY)!
    provider.objects.set(KEY, { ...pointer, customMetadata: { generation: '1' } })
    const refresh = createPluginStateSyncStore(provider.namespace, provider.pointers, '2')
    await refresh.putJson(KEY, { id: 1 })
    expect(refresh.changed).toBe(true)
  })
})

describe('cleanup listing preconditions', () => {
  it.concurrent('refreshes a tombstone fence from listing metadata without another GET', async () => {
    const provider = publicationProviders()
    await createPluginStateSyncStore(provider.namespace, provider.pointers, '1').delete(KEY)
    provider.pointers.get.mockClear()
    provider.pointers.put.mockClear()
    const budget = { remaining: 3 }
    const cleanup = createPluginStateSyncStore(provider.namespace, provider.pointers, '3', budget)
    const listed = await cleanup.list({ prefix: 'ps1:v:', limit: 48 })
    await cleanup.deleteListed(listed.keys[0])
    expect(provider.pointers.list).toHaveBeenCalledWith({ prefix: 'ps1:v:', limit: 48, include: ['customMetadata'] })
    expect(provider.pointers.get).not.toHaveBeenCalled()
    expect(provider.pointers.put).toHaveBeenCalledTimes(1)
    expect(budget.remaining).toBe(1)
    const pointer = provider.objects.get(KEY)!
    expect(JSON.parse(pointer.body)).toMatchObject({ generation: '3', kvKey: null })
    expect(pointer.customMetadata).toMatchObject({ generation: '3', digest: expect.stringMatching(/^[0-9a-f]{64}$/) })
  })

  it.concurrent('fences a paused generation newer than the old tombstone after cleanup', async () => {
    const provider = publicationProviders()
    await createPluginStateSyncStore(provider.namespace, provider.pointers, '1').delete(KEY)
    const oldImmutable = await pluginStateImmutableKey(KEY, '2')
    const oldWriteStarted = Promise.withResolvers<void>()
    const resumeOldWrite = Promise.withResolvers<void>()
    const write = provider.namespace.put.getMockImplementation()!
    provider.namespace.put.mockImplementation(async (key, value, options) => {
      if (key === oldImmutable) {
        oldWriteStarted.resolve()
        await resumeOldWrite.promise
      }
      await write(key, value, options)
    })
    const late = createPluginStateSyncStore(provider.namespace, provider.pointers, '2').putJson(KEY, { id: 2 })
    await oldWriteStarted.promise
    const cleanup = createPluginStateSyncStore(provider.namespace, provider.pointers, '3')
    const listed = await cleanup.list({ prefix: 'ps1:v:', limit: 48 })
    await cleanup.deleteListed(listed.keys[0])
    resumeOldWrite.resolve()
    await late
    expect(JSON.parse(provider.objects.get(KEY)!.body)).toMatchObject({ generation: '3', kvKey: null })
    expect(provider.publishedValue(KEY)).toBeNull()
  })

  it.concurrent.each([undefined, 'invalid', '0', '9223372036854775808'])('reads legacy or invalid generation metadata before deleting: %s', async (generation) => {
    const provider = publicationProviders()
    await createPluginStateSyncStore(provider.namespace, provider.pointers, '1').delete(KEY)
    const previous = provider.objects.get(KEY)!
    provider.objects.set(KEY, { ...previous, customMetadata: generation === undefined ? undefined : { generation } })
    provider.pointers.get.mockClear()
    const cleanup = createPluginStateSyncStore(provider.namespace, provider.pointers, '3')
    const listed = await cleanup.list({ prefix: 'ps1:v:', limit: 48 })
    await cleanup.deleteListed(listed.keys[0])
    expect(provider.pointers.get).toHaveBeenCalledTimes(1)
    expect(JSON.parse(provider.objects.get(KEY)!.body)).toMatchObject({ generation: '3', kvKey: null })
  })

  it.concurrent('refreshes a stale listing precondition and preserves a newer winner', async () => {
    const provider = publicationProviders()
    await createPluginStateSyncStore(provider.namespace, provider.pointers, '1').delete(KEY)
    const cleanup = createPluginStateSyncStore(provider.namespace, provider.pointers, '3')
    const listed = await cleanup.list({ prefix: 'ps1:v:', limit: 48 })
    await createPluginStateSyncStore(provider.namespace, provider.pointers, '4').putJson(KEY, { id: 4 })
    provider.pointers.get.mockClear()
    provider.pointers.put.mockClear()
    await cleanup.deleteListed(listed.keys[0])
    expect(provider.pointers.get).toHaveBeenCalledTimes(1)
    expect(provider.pointers.put).toHaveBeenCalledTimes(1)
    expect(provider.publishedValue(KEY)).toEqual({ id: 4 })
  })

  it.concurrent('retries a stale listing ETag when the competing generation is older than cleanup', async () => {
    const provider = publicationProviders()
    await createPluginStateSyncStore(provider.namespace, provider.pointers, '1').delete(KEY)
    const cleanup = createPluginStateSyncStore(provider.namespace, provider.pointers, '3')
    const listed = await cleanup.list({ prefix: 'ps1:v:', limit: 48 })
    await createPluginStateSyncStore(provider.namespace, provider.pointers, '2').putJson(KEY, { id: 2 })
    provider.pointers.get.mockClear()
    provider.pointers.put.mockClear()
    await cleanup.deleteListed(listed.keys[0])
    expect(provider.pointers.get).toHaveBeenCalledTimes(1)
    expect(provider.pointers.put).toHaveBeenCalledTimes(2)
    expect(JSON.parse(provider.objects.get(KEY)!.body)).toMatchObject({ generation: '3', kvKey: null })
  })
})

describe('plugin immutable state garbage collection', () => {
  it.concurrent('deletes obsolete generations after the grace period and retains the current value', async () => {
    const provider = publicationProviders()
    await createPluginStateSyncStore(provider.namespace, provider.pointers, '1').putJson(KEY, { id: 1 })
    await createPluginStateSyncStore(provider.namespace, provider.pointers, '2').putJson(KEY, { id: 2 })
    const budget = { remaining: 800 }
    const progress = await collectPluginStateGarbage(provider.namespace, provider.pointers, {
      budget, cursor: null, deadline: Date.now() + 1000, now: Date.now() + 2 * 24 * 60 * 60 * 1000,
    })
    expect(progress).toEqual({ cursor: null, complete: true, deleted: 1 })
    expect(provider.values.has(await pluginStateImmutableKey(KEY, '1'))).toBe(false)
    expect(provider.values.has(await pluginStateImmutableKey(KEY, '2'))).toBe(true)
    expect(provider.publishedValue(KEY)).toEqual({ id: 2 })
    expect(budget.remaining).toBeGreaterThanOrEqual(796)
  })

  it.concurrent('retains an unpublished future generation until a newer pointer fences its publisher', async () => {
    const provider = publicationProviders()
    await createPluginStateSyncStore(provider.namespace, provider.pointers, '1').putJson(KEY, { id: 1 })
    const futureKey = await pluginStateImmutableKey(KEY, '2')
    provider.values.set(futureKey, {
      body: JSON.stringify({ id: 2 }),
      metadata: { logical_key: KEY, generation: '2', written_at: Date.now() },
    })
    const options = { budget: { remaining: 800 }, cursor: null, deadline: Date.now() + 1000, now: Date.now() + 2 * 24 * 60 * 60 * 1000 }
    const first = await collectPluginStateGarbage(provider.namespace, provider.pointers, options)
    expect(first.deleted).toBe(0)
    expect(provider.values.has(futureKey)).toBe(true)
    await createPluginStateSyncStore(provider.namespace, provider.pointers, '3').putJson(KEY, { id: 3 })
    const next = await collectPluginStateGarbage(provider.namespace, provider.pointers, { ...options, budget: { remaining: 800 } })
    expect(next.deleted).toBe(2)
    expect(provider.values.has(futureKey)).toBe(false)
    expect(provider.publishedValue(KEY)).toEqual({ id: 3 })
  })

  it.concurrent('replays an interrupted listing page instead of skipping unvisited keys', async () => {
    const provider = publicationProviders()
    await createPluginStateSyncStore(provider.namespace, provider.pointers, '1').putJson(KEY, { id: 1 })
    const progress = await collectPluginStateGarbage(provider.namespace, provider.pointers, {
      budget: { remaining: 800 }, cursor: null, deadline: Date.now() - 1, now: Date.now() + 2 * 24 * 60 * 60 * 1000,
    })
    expect(progress).toEqual({ cursor: null, complete: false, deleted: 0 })
    expect(provider.namespace.delete).not.toHaveBeenCalled()
  })

  it.concurrent('deduplicates R2 pointer reads across expired immutable keys sharing a logical key', async () => {
    const provider = publicationProviders()
    const now = Date.now() + 2 * 24 * 60 * 60 * 1000
    const logicalKeys = Array.from({ length: 5 }, (_, index) => `ps1:v:com.test.gc-dedup:1.0.${index}`)
    for (const logicalKey of logicalKeys) {
      for (let gen = 1; gen <= 10; gen++)
        await createPluginStateSyncStore(provider.namespace, provider.pointers, String(gen)).putJson(logicalKey, { id: gen })
    }
    provider.pointers.get.mockClear()
    provider.namespace.delete.mockClear()

    const budget = { remaining: 800 }
    const progress = await collectPluginStateGarbage(provider.namespace, provider.pointers, {
      budget,
      cursor: null,
      deadline: Date.now() + 5000,
      now,
    })

    expect(progress).toEqual({ cursor: null, complete: true, deleted: 45 })
    expect(provider.pointers.get).toHaveBeenCalledTimes(5)
    expect(provider.namespace.delete).toHaveBeenCalledTimes(45)
    // 1 KV list + 5 R2 gets + 45 KV deletes = 51 ops (saves 45 redundant R2 GETs)
    expect(budget.remaining).toBe(800 - 1 - 5 - 45)
    for (const logicalKey of logicalKeys)
      expect(provider.publishedValue(logicalKey)).toEqual({ id: 10 })
  })

  it.concurrent('deduplicates missing-pointer reads without deleting any immutable keys', async () => {
    const provider = publicationProviders()
    const logicalKey = 'ps1:v:com.test.gc-missing:1.0.0'
    for (let gen = 1; gen <= 6; gen++) {
      const immKey = await pluginStateImmutableKey(logicalKey, String(gen))
      provider.values.set(immKey, {
        body: JSON.stringify({ id: gen }),
        metadata: { logical_key: logicalKey, generation: String(gen), written_at: 1000 },
      })
    }
    const budget = { remaining: 800 }
    const progress = await collectPluginStateGarbage(provider.namespace, provider.pointers, {
      budget,
      cursor: null,
      deadline: Date.now() + 5000,
      now: Date.now() + 2 * 24 * 60 * 60 * 1000,
    })
    expect(progress).toEqual({ cursor: null, complete: true, deleted: 0 })
    expect(provider.pointers.get).toHaveBeenCalledTimes(1)
    expect(provider.namespace.delete).not.toHaveBeenCalled()
    expect(budget.remaining).toBe(800 - 1 - 1)
  })

  it.concurrent('propagates transient R2 pointer GET errors once per logical key without deleting', async () => {
    const provider = publicationProviders()
    const logicalKey = 'ps1:v:com.test.gc-error:1.0.0'
    for (let gen = 1; gen <= 8; gen++)
      await createPluginStateSyncStore(provider.namespace, provider.pointers, String(gen)).putJson(logicalKey, { id: gen })
    provider.pointers.get.mockReset()
    provider.pointers.get.mockRejectedValue(new Error('transient R2 get error'))
    provider.namespace.delete.mockClear()

    const budget = { remaining: 800 }
    await expect(collectPluginStateGarbage(provider.namespace, provider.pointers, {
      budget,
      cursor: null,
      deadline: Date.now() + 5000,
      now: Date.now() + 2 * 24 * 60 * 60 * 1000,
    })).rejects.toThrow(/transient R2 get error|concurrent work failed/)

    expect(provider.pointers.get).toHaveBeenCalledTimes(1)
    expect(provider.namespace.delete).not.toHaveBeenCalled()
    expect(budget.remaining).toBe(800 - 1 - 1)
  })
})

describe('plugin state cleanup page sizing', () => {
  it.concurrent('uses 1,000-key pages for existing apps and budget-bounded pages for deleted apps', () => {
    expect(pluginStateCleanupListLimit(true, 800)).toBe(1000)
    expect(pluginStateCleanupListLimit(true, 1)).toBe(1000)
    expect(pluginStateCleanupListLimit(true, 0)).toBe(0)
    expect(pluginStateCleanupListLimit(false, 800)).toBe(399)
    expect(pluginStateCleanupListLimit(false, 2000)).toBe(500)
    expect(pluginStateCleanupListLimit(false, 100)).toBe(49)
    expect(pluginStateCleanupListLimit(false, 3)).toBe(1)
    expect(pluginStateCleanupListLimit(false, 2)).toBe(0)
    expect(pluginStateCleanupListLimit(false, 0)).toBe(0)
  })

  it.concurrent('atomically reserves operations from the shared budget and refunds unused slots on release', async () => {
    const provider = publicationProviders()
    const key = 'ps1:v:com.test.reserved:1.0.0'
    await createPluginStateSyncStore(provider.namespace, provider.pointers, '1').putJson(key, { id: 1 })

    const budget = { remaining: 10 }
    const storeA = createPluginStateSyncStore(provider.namespace, provider.pointers, '2', budget)
    const storeB = createPluginStateSyncStore(provider.namespace, provider.pointers, '2', budget)

    const reservation = storeA.reserveOperations(5)
    expect(reservation).not.toBeNull()
    expect(budget.remaining).toBe(5)
    expect(storeB.reserveOperations(6)).toBeNull()

    // Drain the remaining unreserved shared budget from storeB; storeA's reservation stays isolated.
    const other = storeB.reserveOperations(5)
    expect(other).not.toBeNull()
    expect(budget.remaining).toBe(0)

    const listed = await reservation!.list({ prefix: 'ps1:v:com.test.reserved:', limit: 10 })
    expect(listed.keys).toHaveLength(1)
    await reservation!.deleteListed(listed.keys[0])
    // 1 list + 1 metadata-backed PUT = 2 ops used out of 5 reserved.
    expect(reservation!.remaining).toBe(3)
    expect(budget.remaining).toBe(0)

    reservation!.release()
    reservation!.release() // idempotent
    expect(budget.remaining).toBe(3)
    other!.release()
    expect(budget.remaining).toBe(8)
  })
})
