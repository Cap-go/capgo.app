import { assertExpirationMatchesOrgPolicies } from '../../utils/supabase.ts'
import { listOrgApikeyExpirationPolicies } from '../app_queries.generated.ts'

/** Checks an API-key expiry against the orgs' policies on the caller's transaction. */
export async function assertExpirationMatchesOrgPoliciesPg(
  db: Parameters<typeof listOrgApikeyExpirationPolicies.run>[0],
  orgIds: string[],
  expiresAt: string | null,
): Promise<void> {
  if (orgIds.length === 0) {
    return
  }

  const rows = await listOrgApikeyExpirationPolicies.run(db, { orgIds })

  assertExpirationMatchesOrgPolicies(rows, expiresAt)
}
