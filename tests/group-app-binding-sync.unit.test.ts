import { describe, expect, it } from 'vitest'
import { assertRoleBindingWritten, hasUnaccountedConcurrentAppBindings, RoleBindingConflictError, syncGroupAppBindingChanges } from '../src/services/groupAppBindingSync'

describe('syncGroupAppBindingChanges', () => {
  it('runs grants before removals', async () => {
    const calls: string[] = []
    await syncGroupAppBindingChanges(
      [{ id: 'b-old', app_id: 'app-old' }, { id: 'b-keep', app_id: 'app-keep' }],
      { 'app-keep': 'app_developer', 'app-new': 'app_admin' },
      {
        upsert: async (appId, roleName) => { calls.push(`upsert:${appId}:${roleName}`) },
        remove: async (binding) => { calls.push(`remove:${binding.id}`) },
      },
    )
    expect(calls).toEqual(['upsert:app-keep:app_developer', 'upsert:app-new:app_admin', 'remove:b-old'])
  })

  it('removes nothing when a grant is refused', async () => {
    const removed: string[] = []
    const refused = Object.assign(new Error('Cannot assign a role whose permissions exceed your own'), { code: '42501' })
    await expect(syncGroupAppBindingChanges(
      [{ id: 'b-old', app_id: 'app-old' }],
      { 'app-new': 'test_app_transfer' },
      {
        upsert: async () => { throw refused },
        remove: async (binding) => { removed.push(binding.id) },
      },
    )).rejects.toBe(refused)
    expect(removed).toEqual([])
  })

  it('skips empty role selections and removes bindings without an app', async () => {
    const calls: string[] = []
    await syncGroupAppBindingChanges(
      [{ id: 'b-null', app_id: null }],
      { 'app-empty': '' },
      {
        upsert: async (appId) => { calls.push(`upsert:${appId}`) },
        remove: async (binding) => { calls.push(`remove:${binding.id}`) },
      },
    )
    expect(calls).toEqual(['remove:b-null'])
  })

  it('treats a conditional write that matched no row as a conflict', () => {
    expect(() => assertRoleBindingWritten([])).toThrow(RoleBindingConflictError)
    expect(() => assertRoleBindingWritten(null)).toThrow(RoleBindingConflictError)
    expect(() => assertRoleBindingWritten([{ id: 'b-1' }])).not.toThrow()
  })
})

describe('hasUnaccountedConcurrentAppBindings', () => {
  it('detects a concurrent app grant missing from the save snapshot and pending edits', () => {
    expect(hasUnaccountedConcurrentAppBindings(
      [{ id: 'b-a', app_id: 'app-a' }],
      [{ id: 'b-a', app_id: 'app-a' }, { id: 'b-c', app_id: 'app-c' }],
      { 'app-a': 'app_admin' },
    )).toBe(true)
  })

  it('ignores bindings that were already in the snapshot', () => {
    expect(hasUnaccountedConcurrentAppBindings(
      [{ id: 'b-a', app_id: 'app-a' }],
      [{ id: 'b-a', app_id: 'app-a' }],
      {},
    )).toBe(false)
  })
})
