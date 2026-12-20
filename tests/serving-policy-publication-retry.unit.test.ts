import { describe, expect, it } from 'vitest'
import { createServingPolicyPublisher } from '../supabase/functions/_backend/triggers/plugin_state_sync.ts'

const ALL = ['EU', 'NA', 'SA', 'OC', 'AS_INDIA', 'AS_JAPAN', 'HK', 'AF', 'ME']

function memoryPointers() {
  const objects = new Map<string, { value: string, etag: string }>()
  let version = 0
  return {
    objects,
    get: async (key: string) => {
      const object = objects.get(key)
      return object ? { etag: object.etag, json: async () => JSON.parse(object.value) as unknown } : null
    },
    put: async (key: string, value: string, options: { onlyIf: { etagMatches?: string, etagDoesNotMatch?: string } }) => {
      const current = objects.get(key)
      if (options.onlyIf.etagDoesNotMatch === '*' && current)
        return null
      if (options.onlyIf.etagMatches && current?.etag !== options.onlyIf.etagMatches)
        return null
      objects.set(key, { value, etag: `e${++version}` })
      return { key }
    },
    list: async () => ({ objects: [], truncated: false }),
  }
}

describe('serving policy publication retries', () => {
  it('purges again when a retry finds its own generation already published', async () => {
    const pointers = memoryPointers()
    const publish = (generation: string) => createServingPolicyPublisher(pointers as any, generation, { remaining: 100 })
    // First attempt writes the change, then its ACK is lost.
    expect(await publish('2')('com.demo.app', ALL, 'route')).toBe(false)
    // A retry of the same job cannot know whether the lost attempt changed the policy.
    expect(await publish('2')('com.demo.app', ALL, 'route')).toBe(true)
  })

  it('leaves the purge to a newer generation', async () => {
    const pointers = memoryPointers()
    const publish = (generation: string) => createServingPolicyPublisher(pointers as any, generation, { remaining: 100 })
    await publish('3')('com.demo.app', ALL, 'route')
    expect(await publish('2')('com.demo.app', ALL, 'route')).toBe(false)
  })
})
