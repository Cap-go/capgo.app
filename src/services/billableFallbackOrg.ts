import { checkPermissions } from '~/services/permissions'

export interface BillableFallbackOrgCandidate {
  gid: string
  app_count: number
}

/**
 * Pick the organization with the most apps where the signed-in user can view
 * billing (`org.read_billing`). All candidates are checked in parallel so
 * permissions.ts coalesces them into one rbac_check_permissions RPC while
 * preserving exact app_count-descending priority order (and input order on ties).
 */
export async function findBillableFallbackOrg<T extends BillableFallbackOrgCandidate>(
  orgs: Iterable<T>,
): Promise<T | undefined> {
  const candidates = [...orgs].sort((a, b) => b.app_count - a.app_count)
  if (candidates.length === 0)
    return undefined

  const allowedFlags = await Promise.all(
    candidates.map(org => checkPermissions('org.read_billing', { orgId: org.gid })),
  )
  const matchIndex = allowedFlags.findIndex(Boolean)
  return matchIndex >= 0 ? candidates[matchIndex] : undefined
}
