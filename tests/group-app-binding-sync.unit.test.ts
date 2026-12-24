import { describe, expect, it } from 'vitest'
import { assertRoleBindingWritten, groupAppBindingsReplaced, hasConcurrentGroupBindingDrift, RoleBindingConflictError, shouldMarkGroupBindingsStale, syncGroupAppBindingChanges } from '../src/services/groupAppBindingSync'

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

  it.each([
    ['ignores a stale grant that is live again', {}, false],
    ['detects a recovered grant whose role changed', { role_name: 'app_admin' }, true],
    ['detects a different role with the same name', { role_id: 'r-new' }, true],
    ['detects a recovered grant that was replaced', { id: 'b-c' }, true],
    ['detects a grant on another app', { app_id: 'app-c' }, true],
  ])('%s', (_name, change, expected) => {
    const stale = { id: 'b-b', app_id: 'app-b', role_id: 'r-old', role_name: 'app_developer' }
    expect(hasConcurrentGroupBindingDrift({
      snapshotOrgRole: 'org_member',
      selectedOrgRole: 'org_member',
      refreshedOrgRole: 'org_member',
      snapshotApps: [],
      snapshotStaleApps: [stale],
      refreshedApps: [{ ...stale, ...change }],
      pending: {},
    })).toBe(expected)
  })
})

describe('groupAppBindingsReplaced', () => {
  const live = { id: 'b-a', app_id: 'app-a', role_id: 'r-1', stale: false }
  const stale = { ...live, stale: true }

  it.each([
    ['same grant', [live], [live], false],
    ['became stale', [live], [stale], false],
    ['live again', [stale], [live], false],
    ['stale binding gone', [stale], [], false],
    ['role changed', [live], [{ ...live, role_id: 'r-2' }], true],
    ['binding recreated', [live], [{ ...live, id: 'b-b' }], true],
    ['moved to another app', [live], [{ ...live, app_id: 'app-b' }], true],
    ['removed', [live], [], true],
    ['added', [], [live], true],
  ])('%s', (_name, before, after, expected) => {
    expect(groupAppBindingsReplaced(before, after)).toBe(expected)
  })
})
