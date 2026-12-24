export interface GroupAppBindingRow {
  id: string
  app_id: string | null
  role_id?: string
  role_name?: string
}

interface GroupAppBindingState extends GroupAppBindingRow {
  role_id: string
  stale: boolean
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

function pendingRoleForApp(appId: string, pending: Readonly<Record<string, string>>): string {
  return appId in pending ? pending[appId] : ''
}

function snapshotRoleForApp(
  appId: string,
  snapshot: readonly GroupAppBindingRow[],
): string {
  return snapshot.find(binding => binding.app_id === appId)?.role_name ?? ''
}

function intendedAppRoleChange(
  appId: string,
  snapshot: readonly GroupAppBindingRow[],
  pending: Readonly<Record<string, string>>,
): boolean {
  return pendingRoleForApp(appId, pending) !== snapshotRoleForApp(appId, snapshot)
}

/**
 * After a partial app sync failure, bindings were reloaded with keepPending so
 * the form still shows this save's selections. Another operator may have changed
 * org or app bindings this save did not touch; retrying would overwrite them.
 * A stale grant of the snapshot that is live again is the same grant, not a new one.
 */
export function hasConcurrentGroupBindingDrift(params: {
  snapshotOrgRole: string
  selectedOrgRole: string
  refreshedOrgRole: string
  snapshotApps: readonly GroupAppBindingRow[]
  snapshotStaleApps?: readonly GroupAppBindingRow[]
  refreshedApps: readonly GroupAppBindingRow[]
  pending: Readonly<Record<string, string>>
}): boolean {
  const {
    snapshotOrgRole,
    selectedOrgRole,
    refreshedOrgRole,
    snapshotApps,
    snapshotStaleApps = [],
    refreshedApps,
    pending,
  } = params

  const intendedOrgChange = selectedOrgRole !== snapshotOrgRole
  if (!intendedOrgChange && refreshedOrgRole !== snapshotOrgRole)
    return true

  const snapshotAppIds = new Set(
    snapshotApps.map(binding => binding.app_id).filter((appId): appId is string => appId !== null),
  )
  const refreshedAppIds = new Set(
    refreshedApps.map(binding => binding.app_id).filter((appId): appId is string => appId !== null),
  )

  for (const snapshotAppId of snapshotAppIds) {
    if (intendedAppRoleChange(snapshotAppId, snapshotApps, pending))
      continue
    if (!refreshedAppIds.has(snapshotAppId))
      return true
  }

  for (const binding of refreshedApps) {
    if (!binding.app_id)
      continue
    const appId = binding.app_id
    if (snapshotStaleApps.some(row => row.id === binding.id && row.app_id === appId && row.role_id === binding.role_id && row.role_name === binding.role_name))
      continue
    if (!intendedAppRoleChange(appId, snapshotApps, pending)) {
      const original = snapshotApps.find(row => row.app_id === appId)
      if (!original || original.id !== binding.id || original.role_id !== binding.role_id || original.role_name !== binding.role_name)
        return true
    }
    if (appId in pending)
      continue
    if (snapshotAppIds.has(appId))
      continue
    return true
  }

  return false
}

/** The same binding still granting the same role on the same app. */
export function isSameAppGrant(
  a: Pick<GroupAppBindingState, 'id' | 'app_id' | 'role_id'>,
  b: Pick<GroupAppBindingState, 'id' | 'app_id' | 'role_id'>,
): boolean {
  return a.id === b.id && a.app_id === b.app_id && a.role_id === b.role_id
}

/**
 * Strict comparison for reloads that follow no app write: any other operator's
 * change counts, also under a pending edit. A binding that only became stale or
 * live again is the same grant, and a stale one that is gone was not editable.
 */
export function groupAppBindingsReplaced(
  before: readonly GroupAppBindingState[],
  after: readonly GroupAppBindingState[],
): boolean {
  const missingFrom = (rows: readonly GroupAppBindingState[]) => (binding: GroupAppBindingState) =>
    !binding.stale && !rows.some(row => isSameAppGrant(row, binding))
  return before.some(missingFrom(after)) || after.some(missingFrom(before))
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
  for (const [appId, roleName] of Object.entries(pending)) {
    if (roleName)
      await ops.upsert(appId, roleName)
  }
  for (const binding of existing) {
    if (!binding.app_id)
      continue
    if (!pendingRoleForApp(binding.app_id, pending))
      await ops.remove(binding)
  }
}
