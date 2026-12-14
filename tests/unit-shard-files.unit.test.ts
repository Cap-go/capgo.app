import { readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { defaultWeightMs, unitFileWeight, unitShards } from '../scripts/unit-shard-files.ts'

describe('unit test sharding', () => {
  it.each([1, 2, 3, 4])('covers every file exactly once across %i balanced shards', (total) => {
    const expected = readdirSync('tests')
      .filter(name => name.endsWith('.unit.test.ts'))
      .map(name => `tests/${name}`)
      .sort()
    const shards = unitShards(total)
    expect(shards).toHaveLength(total)
    const files = shards.flat()
    expect(new Set(files).size).toBe(files.length)
    expect(files.sort()).toEqual(expected)
    const weights = shards.map(shard => shard.reduce((sum, file) => sum + unitFileWeight(file), 0))
    expect(Math.max(...weights) - Math.min(...weights)).toBeLessThanOrEqual(defaultWeightMs)
  })

  it('distributes expensive migration tests across both CI runners', () => {
    const migrations = [
      'read-replica-manifest-exclusion', 'read-replica-release-workflow', 'restore-pg-net-migration',
      'private-table-rls-policies', 'read-replica-commit-marker-privileges', 'restore-edge-queue-wakeups-migration',
    ].map(name => `tests/${name}.unit.test.ts`)
    for (const file of migrations)
      expect(unitFileWeight(file)).toBeGreaterThan(defaultWeightMs)
    for (const shard of unitShards(2))
      expect(shard.filter(file => migrations.includes(file)).length).toBeGreaterThanOrEqual(2)
  })

  it('rejects invalid counts instead of running an empty shard', () => {
    for (const count of [0, -1, 1.5, Number.MAX_SAFE_INTEGER])
      expect(() => unitShards(count)).toThrow()
  })
})
