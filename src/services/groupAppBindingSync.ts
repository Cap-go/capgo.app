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
