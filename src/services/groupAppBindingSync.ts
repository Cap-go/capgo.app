export interface GroupAppBindingRow {
  id: string
  app_id: string | null
  role_name?: string
}

export interface GroupAppBindingOps<T extends GroupAppBindingRow = GroupAppBindingRow> {
  upsert: (appId: string, roleName: string, existing: T | undefined) => Promise<void>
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

function pendingRoleForApp(appId: string, pending: Readonly<Record<string, string>>): string {
  return appId in pending ? pending[appId] : ''
}

// Match Array.find on duplicates. Removals still visit every original row.
function firstBindingsByApp<T extends GroupAppBindingRow>(bindings: readonly T[]): Map<string, T> {
  const byApp = new Map<string, T>()
  for (const binding of bindings) {
    const appId = binding.app_id
    if (appId !== null && !byApp.has(appId))
      byApp.set(appId, binding)
  }
  return byApp
}

/**
 * After a partial app sync failure, bindings were reloaded with keepPending so
 * the form still shows this save's selections. Another operator may have changed
 * org or app bindings this save did not touch; retrying would overwrite them.
 */
export function hasConcurrentGroupBindingDrift(params: {
  snapshotOrgRole: string
  selectedOrgRole: string
  refreshedOrgRole: string
  snapshotApps: readonly GroupAppBindingRow[]
  refreshedApps: readonly GroupAppBindingRow[]
  pending: Readonly<Record<string, string>>
}): boolean {
  const {
    snapshotOrgRole,
    selectedOrgRole,
    refreshedOrgRole,
    snapshotApps,
    refreshedApps,
    pending,
  } = params

  const intendedOrgChange = selectedOrgRole !== snapshotOrgRole
  if (!intendedOrgChange && refreshedOrgRole !== snapshotOrgRole)
    return true

  const snapshotByApp = firstBindingsByApp(snapshotApps)
  const refreshedAppIds = new Set(
    refreshedApps.map(binding => binding.app_id).filter((appId): appId is string => appId !== null),
  )

  for (const [appId, binding] of snapshotByApp) {
    if (pendingRoleForApp(appId, pending) !== (binding.role_name ?? ''))
      continue
    if (!refreshedAppIds.has(appId))
      return true
  }

  for (const binding of refreshedApps) {
    if (!binding.app_id)
      continue
    const appId = binding.app_id
    const snapshotRole = snapshotByApp.get(appId)?.role_name ?? ''
    if (pendingRoleForApp(appId, pending) === snapshotRole) {
      const refreshedRole = binding.role_name ?? ''
      if (refreshedRole !== snapshotRole)
        return true
    }
    if (appId in pending)
      continue
    if (snapshotByApp.has(appId))
      continue
    return true
  }

  return false
}

/** True when a failed post-save refresh may still mark the visible group page stale. */
export function shouldMarkGroupBindingsStale(params: {
  targetGroupId: string
  viewedGroupId: string | undefined
  routeGroupId: string
  refreshGeneration: number
  loadGeneration: number
}): boolean {
  return params.viewedGroupId === params.targetGroupId
    && params.routeGroupId === params.targetGroupId
    && params.refreshGeneration === params.loadGeneration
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
  const existingByApp = firstBindingsByApp(existing)
  for (const [appId, roleName] of Object.entries(pending)) {
    if (roleName)
      await ops.upsert(appId, roleName, existingByApp.get(appId))
  }
  for (const binding of existing) {
    if (!binding.app_id)
      continue
    if (!pendingRoleForApp(binding.app_id, pending))
      await ops.remove(binding)
  }
}
