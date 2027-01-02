export interface GroupAppBindingRow {
  id: string
  app_id: string | null
  role_id?: string
  role_name?: string
}

interface GroupAppBindingState extends GroupAppBindingRow {
  role_id: string
  stale: boolean
  suspendedRole?: string | null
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

function snapshotRoleForApp(
  appId: string,
  snapshot: readonly GroupAppBindingRow[],
): string {
  return snapshot.find(binding => binding.app_id === appId)?.role_name ?? ''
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
 * org or app bindings meanwhile; retrying would overwrite them. The next Save uses
 * the reloaded rows as its baseline, so an app this save meant to change must
 * still hold its original grant, or already be in the requested state.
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

  const appIds = new Set([...snapshotApps, ...refreshedApps].flatMap(binding => binding.app_id ? [binding.app_id] : []))
  for (const appId of appIds) {
    const onApp = (binding: GroupAppBindingRow) => binding.app_id === appId
    const original = snapshotApps.find(onApp) ?? snapshotStaleApps.find(onApp)
    const current = refreshedApps.find(onApp)
    const requestedRole = pendingRoleForApp(appId, pending)
    const intendedChange = requestedRole !== snapshotRoleForApp(appId, snapshotApps)
    if (original && current && isSameAppGrant(original, current) && original.role_name === current.role_name) {
      // Every duplicate row counts on an app this save leaves unchanged.
      if (!intendedChange && refreshedApps.some(row => onApp(row) && row.role_name !== original.role_name))
        return true
      continue
    }

    if (intendedChange && (current?.role_name ?? '') === requestedRole)
      continue
    return true
  }

  return false
}

/** The same binding still granting the same role on the same app. */
export function isSameAppGrant(
  a: Pick<GroupAppBindingRow, 'id' | 'app_id' | 'role_id'>,
  b: Pick<GroupAppBindingRow, 'id' | 'app_id' | 'role_id'>,
): boolean {
  return a.id === b.id && a.app_id === b.app_id && a.role_id === b.role_id
}

/** The selection suspended with a stale binding differs from the role the server holds. */
export function hasSuspendedEdit(binding: Pick<GroupAppBindingState, 'role_name' | 'suspendedRole'>): boolean {
  return binding.suspendedRole !== undefined && binding.suspendedRole !== binding.role_name
}

/**
 * A reload no longer holds the grant a suspended edit was made on, so the edit cannot be kept.
 * Only a stale binding suspends its edit. Once live again the edit is an ordinary pending
 * selection that Save can write, so its new role or removal is not a lost edit.
 */
export function suspendedAppEditLost(
  before: readonly GroupAppBindingState[],
  after: readonly GroupAppBindingState[],
): boolean {
  return before.some(binding => binding.stale && hasSuspendedEdit(binding) && !after.some(row => isSameAppGrant(row, binding)))
}

/**
 * Strict comparison for reloads that follow no app write: any other operator's
 * change counts, also under a pending edit. A binding that only became stale or
 * live again is the same grant, and a stale one that is gone was not editable.
 * A new stale binding counts when its app has a pending selection: that selection
 * was not made on this grant and must not be applied to it once it is live.
 */
export function groupAppBindingsReplaced(
  before: readonly GroupAppBindingState[],
  after: readonly GroupAppBindingState[],
  pending: Readonly<Record<string, string>> = {},
): boolean {
  const missingFrom = (rows: readonly GroupAppBindingState[], binding: GroupAppBindingState) =>
    !rows.some(row => isSameAppGrant(row, binding))
  return before.some(binding => !binding.stale && missingFrom(after, binding))
    || after.some(binding => (!binding.stale || (!!binding.app_id && binding.app_id in pending)) && missingFrom(before, binding))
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
