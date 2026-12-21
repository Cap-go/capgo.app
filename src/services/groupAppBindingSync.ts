export interface GroupAppBindingRow {
  id: string
  app_id: string | null
}

export interface GroupAppBindingOps<T extends GroupAppBindingRow = GroupAppBindingRow> {
  upsert: (appId: string, roleName: string) => Promise<void>
  remove: (binding: T) => Promise<void>
}

/**
 * A role binding write that matched no row: another operator changed or removed
 * the binding after this page loaded it. The caller reloads instead of reporting
 * a save that did not happen.
 */
export class RoleBindingConflictError extends Error {
  constructor() {
    super('Role binding changed since it was loaded')
    this.name = 'RoleBindingConflictError'
  }
}

export function assertRoleBindingWritten(rows: readonly unknown[] | null | undefined): void {
  if (!rows?.length)
    throw new RoleBindingConflictError()
}

/** App binding present after refresh that was neither in the save snapshot nor in pending edits (concurrent grant). */
export function hasUnaccountedConcurrentAppBindings(
  snapshot: readonly GroupAppBindingRow[],
  refreshed: readonly GroupAppBindingRow[],
  pending: Readonly<Record<string, string>>,
): boolean {
  const snapshotAppIds = new Set(
    snapshot.map(binding => binding.app_id).filter((appId): appId is string => appId !== null),
  )
  for (const binding of refreshed) {
    if (!binding.app_id)
      continue
    if (binding.app_id in pending)
      continue
    if (snapshotAppIds.has(binding.app_id))
      continue
    return true
  }
  return false
}

/**
 * Apply the Groups page app access changes. Grants and role changes run first,
 * removals last: the database refuses a grant whose permissions the operator
 * does not hold, and a refused grant must not leave the group with app access
 * already revoked. Removals only target apps that are no longer pending, so the
 * two steps never touch the same binding.
 */
export async function syncGroupAppBindingChanges<T extends GroupAppBindingRow>(
  existing: readonly T[],
  pending: Readonly<Record<string, string>>,
  ops: GroupAppBindingOps<T>,
): Promise<void> {
  for (const [appId, roleName] of Object.entries(pending)) {
    if (roleName)
      await ops.upsert(appId, roleName)
  }
  for (const binding of existing) {
    if (!binding.app_id || !(binding.app_id in pending))
      await ops.remove(binding)
  }
}
