export interface GroupAppBindingRow {
  id: string
  app_id: string | null
}

export interface GroupAppBindingOps {
  upsert: (appId: string, roleName: string) => Promise<void>
  remove: (bindingId: string) => Promise<void>
}

/**
 * Apply the Groups page app access changes. Grants and role changes run first,
 * removals last: the database refuses a grant whose permissions the operator
 * does not hold, and a refused grant must not leave the group with app access
 * already revoked. Removals only target apps that are no longer pending, so the
 * two steps never touch the same binding.
 */
export async function syncGroupAppBindingChanges(
  existing: readonly GroupAppBindingRow[],
  pending: Readonly<Record<string, string>>,
  ops: GroupAppBindingOps,
): Promise<void> {
  for (const [appId, roleName] of Object.entries(pending)) {
    if (roleName)
      await ops.upsert(appId, roleName)
  }
  for (const binding of existing) {
    if (!binding.app_id || !(binding.app_id in pending))
      await ops.remove(binding.id)
  }
}
