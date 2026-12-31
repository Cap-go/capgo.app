import { describe, expect, it } from 'vitest'
import { assertRoleBindingWritten, hasConcurrentGroupBindingDrift, RoleBindingConflictError, shouldMarkGroupBindingsStale, syncGroupAppBindingChanges } from '../src/services/groupAppBindingSync'

describe('syncGroupAppBindingChanges', () => {
  it('passes the first match to each grant and removes every cleared row in order', async () => {
    const calls: string[] = []
    await syncGroupAppBindingChanges(
      [
        { id: 'old-1', app_id: 'old' },
        { id: 'first', app_id: 'keep' },
        { id: 'no-app', app_id: null },
        { id: 'old-2', app_id: 'old' },
        { id: 'second', app_id: 'keep' },
      ],
      { keep: 'app_admin', old: '', new: 'app_viewer' },
      {
        upsert: async (appId, role, binding) => { calls.push(`${appId}:${role}:${binding?.id ?? 'insert'}`) },
        remove: async (binding) => { calls.push(`remove:${binding.id}`) },
      },
    )
    expect(calls).toEqual(['keep:app_admin:first', 'new:app_viewer:insert', 'remove:old-1', 'remove:old-2'])
  })

  it('uses the refreshed snapshot on retry after a partial grant failure', async () => {
    const snapshot = [{ id: 'original', app_id: 'old', role_name: 'app_viewer' }]
    const refreshed = [...snapshot, { id: 'granted', app_id: 'a', role_name: 'app_admin' }]
    const pending = { a: 'app_admin', b: 'app_viewer' }
    const writes: string[] = []
    const save = (rows: typeof snapshot) => syncGroupAppBindingChanges(rows, pending, {
      upsert: async (appId, role, binding) => {
        if (binding?.role_name === role)
          return
        writes.push(appId)
        if (appId === 'b' && rows === snapshot)
          throw new Error('dropped')
      },
      remove: async (binding) => { writes.push(`remove:${binding.id}`) },
    })

    await expect(save(snapshot)).rejects.toThrow('dropped')
    expect(writes).toEqual(['a', 'b'])
    await save(refreshed)
    expect(writes).toEqual(['a', 'b', 'b', 'remove:original'])
  })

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

  it('removes bindings cleared with an empty role selection', async () => {
    const removed: string[] = []
    await syncGroupAppBindingChanges(
      [{ id: 'b-a', app_id: 'app-a' }],
      { 'app-a': '' },
      {
        upsert: async () => { throw new Error('upsert must not run') },
        remove: async (binding) => { removed.push(binding.id) },
      },
    )
    expect(removed).toEqual(['b-a'])
  })

  it('does not touch bindings without an app id', async () => {
    const calls: string[] = []
    await syncGroupAppBindingChanges(
      [{ id: 'b-null', app_id: null }],
      { 'app-empty': '' },
      {
        upsert: async (appId) => { calls.push(`upsert:${appId}`) },
        remove: async (binding) => { calls.push(`remove:${binding.id}`) },
      },
    )
    expect(calls).toEqual([])
  })

  it('treats a conditional write that matched no row as a conflict', () => {
    expect(() => assertRoleBindingWritten([])).toThrow(RoleBindingConflictError)
    expect(() => assertRoleBindingWritten(null)).toThrow(RoleBindingConflictError)
    expect(() => assertRoleBindingWritten([{ id: 'b-1' }])).not.toThrow()
  })
})

describe('shouldMarkGroupBindingsStale', () => {
  const targetGroupId = '11111111-1111-1111-1111-111111111111'

  it('is true when route, viewed group, and load generation still match the refresh', () => {
    expect(shouldMarkGroupBindingsStale({
      targetGroupId,
      viewedGroupId: targetGroupId,
      routeGroupId: targetGroupId,
      refreshGeneration: 4,
      loadGeneration: 4,
    })).toBe(true)
  })

  it('is false when a newer page load finished after the refresh started', () => {
    expect(shouldMarkGroupBindingsStale({
      targetGroupId,
      viewedGroupId: targetGroupId,
      routeGroupId: targetGroupId,
      refreshGeneration: 3,
      loadGeneration: 4,
    })).toBe(false)
  })
})

describe('hasConcurrentGroupBindingDrift', () => {
  it('compares every refreshed duplicate against the first snapshot role, even if it is missing', () => {
    const first = { id: 'first', app_id: 'a' }
    const second = { id: 'second', app_id: 'a', role_name: 'app_admin' }
    const params = {
      snapshotOrgRole: '',
      selectedOrgRole: '',
      refreshedOrgRole: '',
      snapshotApps: [first, second, { id: 'no-app', app_id: null }],
      pending: {},
    }
    expect(hasConcurrentGroupBindingDrift({ ...params, refreshedApps: [first] })).toBe(false)
    expect(hasConcurrentGroupBindingDrift({ ...params, refreshedApps: [first, second] })).toBe(true)
    expect(hasConcurrentGroupBindingDrift({ ...params, refreshedApps: [] })).toBe(true)
  })

  it('detects a concurrent app grant missing from the save snapshot and pending edits', () => {
    expect(hasConcurrentGroupBindingDrift({
      snapshotOrgRole: 'org_member',
      selectedOrgRole: 'org_member',
      refreshedOrgRole: 'org_member',
      snapshotApps: [{ id: 'b-a', app_id: 'app-a', role_name: 'app_admin' }],
      refreshedApps: [
        { id: 'b-a', app_id: 'app-a', role_name: 'app_admin' },
        { id: 'b-c', app_id: 'app-c', role_name: 'app_developer' },
      ],
      pending: { 'app-a': 'app_admin' },
    })).toBe(true)
  })

  it('detects a concurrent org role change when this save did not change org role', () => {
    expect(hasConcurrentGroupBindingDrift({
      snapshotOrgRole: 'org_member',
      selectedOrgRole: 'org_member',
      refreshedOrgRole: 'org_billing_admin',
      snapshotApps: [],
      refreshedApps: [],
      pending: {},
    })).toBe(true)
  })

  it('detects a concurrent app role change when this save left that app unchanged', () => {
    expect(hasConcurrentGroupBindingDrift({
      snapshotOrgRole: 'org_member',
      selectedOrgRole: 'org_member',
      refreshedOrgRole: 'org_member',
      snapshotApps: [{ id: 'b-a', app_id: 'app-a', role_name: 'app_admin' }],
      refreshedApps: [{ id: 'b-a', app_id: 'app-a', role_name: 'app_developer' }],
      pending: { 'app-a': 'app_admin' },
    })).toBe(true)
  })

  it('ignores org and app roles this save intended to change', () => {
    expect(hasConcurrentGroupBindingDrift({
      snapshotOrgRole: 'org_member',
      selectedOrgRole: 'org_billing_admin',
      refreshedOrgRole: 'org_super_admin',
      snapshotApps: [{ id: 'b-a', app_id: 'app-a', role_name: 'app_admin' }],
      refreshedApps: [{ id: 'b-a', app_id: 'app-a', role_name: 'app_viewer' }],
      pending: { 'app-a': 'app_developer' },
    })).toBe(false)
  })

  it('detects when a concurrent operator removed an unchanged app binding', () => {
    expect(hasConcurrentGroupBindingDrift({
      snapshotOrgRole: 'org_member',
      selectedOrgRole: 'org_member',
      refreshedOrgRole: 'org_member',
      snapshotApps: [{ id: 'b-a', app_id: 'app-a', role_name: 'app_admin' }],
      refreshedApps: [],
      pending: { 'app-a': 'app_admin' },
    })).toBe(true)
  })

  it('ignores bindings that were already in the snapshot and unchanged on this save', () => {
    expect(hasConcurrentGroupBindingDrift({
      snapshotOrgRole: 'org_member',
      selectedOrgRole: 'org_member',
      refreshedOrgRole: 'org_member',
      snapshotApps: [{ id: 'b-a', app_id: 'app-a', role_name: 'app_admin' }],
      refreshedApps: [{ id: 'b-a', app_id: 'app-a', role_name: 'app_admin' }],
      pending: {},
    })).toBe(false)
  })
})
